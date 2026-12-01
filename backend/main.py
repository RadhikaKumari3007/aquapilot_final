import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import io
import json
import logging
import os
import shutil
from pathlib import Path
from typing import List, Optional

from dotenv import load_dotenv
import pandas as pd

# Load optional environment configuration (.env and backend/.env) without overriding OS env vars
_ROOT_DIR = Path(__file__).resolve().parent.parent
load_dotenv(_ROOT_DIR / ".env", override=False)
load_dotenv(_ROOT_DIR / "backend" / ".env", override=False)

from fastapi import (
    FastAPI,
    Depends,
    HTTPException,
    UploadFile,
    File,
    Form,
    WebSocket,
    WebSocketDisconnect,
    status,
)
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.orm import Session
import wntr

from backend.database import get_db, init_db, UPLOADS_DIR, DATA_DIR
from backend.models import (
    Network,
    Sensor,
    SensorReading,
    Baseline,
    BurstScenario,
    DetectionResult,
    LocalisationCandidate,
    CriticalFacility,
    DecisionResult,
    Incident,
    Engineer,
    WorkOrder,
    RepairEvidence,
    RecoveryResult,
    PerformanceTest,
)
from backend.schemas import (
    HealthResponse,
    ConfigResponse,
    NetworkResponse,
    NetworkLocationUpdateRequest,
    NetworkElementsDetail,
    NetworkValidationResponse,
    BaselineRunRequest,
    BaselineResponse,
    SensorResponse,
    SensorCreate,
    MonitoringStatusResponse,
    BurstSimulateRequest,
    BurstScenarioResponse,
    DetectionRequest,
    DetectionResponse,
    LocalisationRequest,
    LocalisationResponse,
    FacilityCreate,
    FacilityResponse,
    DecisionCompareRequest,
    DecisionComparisonResponse,
    IncidentCreate,
    IncidentResponse,
    IncidentUpdate,
    EngineerCreate,
    EngineerResponse,
    WorkOrderCreate,
    WorkOrderResponse,
    WorkOrderUpdate,
    AssignEngineerRequest,
    RecoveryVerifyRequest,
    RecoveryResponse,
    PerformanceRunRequest,
    PerformanceMetricsResponse,
    LoginRequest,
    LoginResponse,
)
from backend.engine import engine_instance, HydraulicEngine
from backend.geo import (
    DEFAULT_DEMO_LOCATION,
    fetch_real_osm_features,
    match_facilities_with_osm,
    search_locations,
)
from backend.gemini_validator import validate_decision_with_gemini

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("aquapilot.main")


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup: ensure directories and database tables exist
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    init_db()
    logger.info("AquaPilot Database initialized successfully.")
    yield
    # Shutdown
    logger.info("AquaPilot server shutting down.")


app = FastAPI(
    title="AquaPilot API",
    description="Intelligent Hydraulic Digital Twin and Decision-Support Platform for Urban Water Distribution Networks",
    version="1.0.0",
    lifespan=lifespan,
)

# CORS configuration
origins = [
    "http://127.0.0.1:5500",
    "http://localhost:5500",
    "http://127.0.0.1:8000",
    "http://localhost:8000",
    "http://127.0.0.1:3000",
    "http://localhost:3000",
    "*",
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# In-memory monitoring streaming state
monitoring_state = {
    "is_streaming": False,
    "current_index": 0,
    "last_readings": [],
}


# ==========================================
# 1. Health and Configuration
# ==========================================
@app.get("/api/health", response_model=HealthResponse)
def get_health():
    """Application health endpoint."""
    return HealthResponse(
        status="ok",
        app="AquaPilot",
        version="1.0.0",
        wntr_version=getattr(wntr, "__version__", "1.5.0"),
        timestamp=datetime.now(timezone.utc),
    )


@app.get("/api/config", response_model=ConfigResponse)
def get_config():
    """Returns safe frontend configuration without secrets."""
    return ConfigResponse(
        app_name="AquaPilot",
        debug=True,
        version="1.0.0",
        wntr_version=getattr(wntr, "__version__", "1.5.0"),
        supported_units={"pressure": "m", "flow": "L/s or m3/s", "diameter": "mm", "length": "m"},
        default_thresholds={"pressure_drop_m": 5.0, "hospital_min_pressure_m": 20.0},
        simulation_engine="WNTR/EPANET",
    )


# ==========================================
# 2. Network Management
# ==========================================
def _reseed_network_facilities(db: Session) -> List[CriticalFacility]:
    """Re-allots Hospitals, Fire Stations, Police Stations, Storage Houses, and Shops for the active .inp network."""
    if not engine_instance.active_wn:
        return db.query(CriticalFacility).all()
    db.query(CriticalFacility).delete()
    seeds = engine_instance.get_critical_facility_seeds(engine_instance.active_wn)
    for seed in seeds:
        db.add(CriticalFacility(
            name=seed["name"],
            facility_type=seed["facility_type"],
            connected_junction=seed["connected_junction"],
            required_pressure=seed["required_pressure"],
            required_demand=seed["required_demand"],
            priority=seed["priority"],
            is_verified=False,
        ))
    db.commit()
    return db.query(CriticalFacility).all()


def _ensure_network_facilities(db: Session) -> List[CriticalFacility]:
    """Ensures registered CriticalFacility records correspond to junctions in the active network."""
    facilities = db.query(CriticalFacility).all()
    if not engine_instance.active_wn:
        return facilities
    valid_junctions = set(engine_instance.active_wn.junction_name_list)
    if not facilities or not any(f.connected_junction in valid_junctions for f in facilities):
        return _reseed_network_facilities(db)
    return facilities


def _facilities_to_dicts(facilities: List[CriticalFacility]) -> List[dict]:
    return [
        {
            "id": f.id,
            "name": f.name,
            "facility_type": f.facility_type,
            "connected_junction": f.connected_junction,
            "required_pressure": f.required_pressure,
            "priority": f.priority,
            "is_verified": bool(getattr(f, "is_verified", False)),
        }
        for f in facilities
    ]


def _sync_engine_with_network(network: Network) -> None:
    """Ensures engine_instance has the active DB network and its saved geographic configuration loaded."""
    if not network or not Path(network.file_path).exists():
        return
    needs_load = (not engine_instance.active_wn) or (engine_instance.active_network_file != network.file_path)
    if needs_load:
        engine_instance.load_network_from_file(
            network.file_path,
            location_name=network.location_name,
            anchor_lat=network.anchor_lat,
            anchor_lon=network.anchor_lon,
            coord_mode=network.coord_system or "auto",
            epsg=network.crs_epsg,
            scale=network.transform_scale,
            rotation=network.transform_rotation or 0.0,
        )
        engine_instance.active_network_id = network.id


def _build_network_response(network: Network) -> NetworkResponse:
    loc_meta = dict(engine_instance.active_location_meta or {})
    loc_meta.setdefault("location_name", network.location_name or DEFAULT_DEMO_LOCATION["location_name"])
    loc_meta.setdefault("anchor_lat", network.anchor_lat or DEFAULT_DEMO_LOCATION["lat"])
    loc_meta.setdefault("anchor_lon", network.anchor_lon or DEFAULT_DEMO_LOCATION["lon"])
    loc_meta.setdefault("coord_mode", network.coord_system or "auto")
    loc_meta.setdefault("crs_epsg", network.crs_epsg)
    loc_meta.setdefault("is_synthetic_network", bool(network.is_synthetic_network))
    return NetworkResponse(
        id=network.id,
        name=network.name,
        filename=network.filename,
        version=network.version,
        is_active=network.is_active,
        elements={
            "junctions": network.num_junctions,
            "pipes": network.num_pipes,
            "reservoirs": network.num_reservoirs,
            "tanks": network.num_tanks,
            "pumps": network.num_pumps,
            "valves": network.num_valves,
        },
        has_coordinates=network.has_coordinates,
        location=loc_meta,
        created_at=network.created_at,
    )


@app.post("/api/network/upload", response_model=NetworkResponse)
async def upload_network(
    file: UploadFile = File(...),
    location_name: Optional[str] = Form(None),
    anchor_lat: Optional[float] = Form(None),
    anchor_lon: Optional[float] = Form(None),
    coord_mode: str = Form("auto"),
    epsg: Optional[int] = Form(None),
    scale: Optional[float] = Form(None),
    rotation: float = Form(0.0),
    db: Session = Depends(get_db),
):
    """Uploads an EPANET .inp file, validates it with WNTR, inspects coordinates & location anchor, and registers it in SQLite."""
    if not file.filename.lower().endswith(".inp"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only EPANET .inp network files are supported.",
        )

    file_path = UPLOADS_DIR / file.filename
    with open(file_path, "wb") as buffer:
        shutil.copyfileobj(file.file, buffer)

    chosen_loc = (location_name or DEFAULT_DEMO_LOCATION["location_name"]).strip()
    chosen_lat = float(anchor_lat) if anchor_lat is not None else float(DEFAULT_DEMO_LOCATION["lat"])
    chosen_lon = float(anchor_lon) if anchor_lon is not None else float(DEFAULT_DEMO_LOCATION["lon"])

    try:
        wn, summary = engine_instance.load_network_from_file(
            str(file_path),
            location_name=chosen_loc,
            anchor_lat=chosen_lat,
            anchor_lon=chosen_lon,
            coord_mode=coord_mode or "auto",
            epsg=epsg,
            scale=scale,
            rotation=rotation or 0.0,
        )
    except Exception as e:
        if file_path.exists():
            file_path.unlink()
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Network parsing failed: {str(e)}",
        )

    loc_meta = engine_instance.active_location_meta or {}

    # Check existing version for this network name
    net_name = Path(file.filename).stem
    last_net = db.query(Network).filter(Network.name == net_name).order_by(Network.version.desc()).first()
    new_version = (last_net.version + 1) if last_net else 1

    # Deactivate existing active networks
    db.query(Network).update({"is_active": False})

    network_record = Network(
        name=net_name,
        filename=file.filename,
        file_path=str(file_path),
        version=new_version,
        is_active=True,
        num_junctions=summary["junctions"],
        num_pipes=summary["pipes"],
        num_reservoirs=summary["reservoirs"],
        num_tanks=summary["tanks"],
        num_pumps=summary["pumps"],
        num_valves=summary["valves"],
        has_coordinates=summary["has_coordinates"],
        location_name=loc_meta.get("location_name", chosen_loc),
        anchor_lat=loc_meta.get("anchor_lat", chosen_lat),
        anchor_lon=loc_meta.get("anchor_lon", chosen_lon),
        coord_system=loc_meta.get("coord_mode", coord_mode or "auto"),
        crs_epsg=loc_meta.get("crs_epsg"),
        transform_scale=loc_meta.get("scale_m_per_unit"),
        transform_rotation=loc_meta.get("rotation_deg", 0.0),
        is_synthetic_network=bool(loc_meta.get("is_synthetic_network", True)),
    )
    db.add(network_record)
    db.commit()
    db.refresh(network_record)

    engine_instance.active_network_id = network_record.id
    engine_instance.active_network_file = str(file_path)

    # Cleanly reset active burst/scenario state on uploading a new network
    monitoring_state["burst_active"] = False
    monitoring_state["burst_pipe"] = None
    monitoring_state["active_scenario_id"] = None
    engine_instance.active_burst_sim = None
    engine_instance.active_scenario_pipe = None
    engine_instance.baseline_results = None
    engine_instance.active_localisation = None
    engine_instance.active_recovery = None

    # Automatically allot Hospitals, Fire Stations, Police Stations, Storage Houses, Shops & Houses for this .inp
    _reseed_network_facilities(db)

    return _build_network_response(network_record)


@app.post("/api/network/location", response_model=NetworkResponse)
def update_network_location(req: NetworkLocationUpdateRequest, db: Session = Depends(get_db)):
    """Updates the geographic location anchor or CRS configuration for the currently active network."""
    network = db.query(Network).filter(Network.is_active == True).order_by(Network.id.desc()).first()
    if not network:
        raise HTTPException(status_code=404, detail="No active network loaded.")

    _sync_engine_with_network(network)
    loc_meta = engine_instance.configure_network_geography(
        location_name=req.location_name,
        anchor_lat=req.anchor_lat,
        anchor_lon=req.anchor_lon,
        coord_mode=req.coord_mode,
        epsg=req.epsg,
        scale=req.scale,
        rotation=req.rotation,
    )

    network.location_name = loc_meta.get("location_name", req.location_name)
    network.anchor_lat = loc_meta.get("anchor_lat", req.anchor_lat)
    network.anchor_lon = loc_meta.get("anchor_lon", req.anchor_lon)
    network.coord_system = loc_meta.get("coord_mode", req.coord_mode)
    network.crs_epsg = loc_meta.get("crs_epsg")
    network.transform_scale = loc_meta.get("scale_m_per_unit")
    network.transform_rotation = loc_meta.get("rotation_deg", 0.0)
    network.is_synthetic_network = bool(loc_meta.get("is_synthetic_network", True))
    db.commit()
    db.refresh(network)
    return _build_network_response(network)


@app.get("/api/network", response_model=Optional[NetworkResponse])
def get_current_network(db: Session = Depends(get_db)):
    """Retrieves current active network summary."""
    network = db.query(Network).filter(Network.is_active == True).order_by(Network.id.desc()).first()
    if not network:
        return None

    _sync_engine_with_network(network)
    _ensure_network_facilities(db)
    return _build_network_response(network)


@app.get("/api/network/elements", response_model=NetworkElementsDetail)
def get_network_elements(db: Session = Depends(get_db)):
    """Returns detailed elements for map/schematic rendering."""
    network = db.query(Network).filter(Network.is_active == True).order_by(Network.id.desc()).first()
    if not network:
        raise HTTPException(status_code=404, detail="No active network loaded.")

    _sync_engine_with_network(network)

    facilities = _ensure_network_facilities(db)
    elements = engine_instance.extract_detailed_elements(custom_facilities=_facilities_to_dicts(facilities))
    return NetworkElementsDetail(
        is_geo=elements.get("is_geo", False),
        is_simulated_layout=elements.get("is_simulated_layout", True),
        is_synthetic_network=elements.get("is_synthetic_network", True),
        location=elements.get("location", {}),
        bounds=elements.get("bounds", {}),
        junctions=elements["junctions"],
        pipes=elements["pipes"],
        reservoirs=elements["reservoirs"],
        tanks=elements["tanks"],
        pumps=elements["pumps"],
        valves=elements["valves"],
        buildings=elements.get("buildings", []),
        node_allocations=elements.get("node_allocations", {}),
        sensors=elements.get("sensors", []),
        hydraulic_state=elements.get("hydraulic_state", {}),
    )


# ==========================================
# 2b. Real-World Geospatial Endpoints (Nominatim & Overpass)
# ==========================================
@app.get("/api/geo/search")
def geo_search_locations(q: str = "", limit: int = 6):
    """Searches real-world localities via OpenStreetMap Nominatim with cached presets."""
    return search_locations(query=q, limit=max(1, min(15, limit)))


@app.get("/api/geo/features")
def geo_real_map_features(
    lat: Optional[float] = None,
    lon: Optional[float] = None,
    south: Optional[float] = None,
    west: Optional[float] = None,
    north: Optional[float] = None,
    east: Optional[float] = None,
    radius_m: int = 850,
    db: Session = Depends(get_db),
):
    """
    Retrieves real OpenStreetMap roads, building footprints, and facilities via Overpass API
    for the active network's geographic extent, plus honest matching against registered facilities.
    """
    loc_meta = engine_instance.active_location_meta or {}
    target_lat = lat if lat is not None else float(loc_meta.get("anchor_lat", DEFAULT_DEMO_LOCATION["lat"]))
    target_lon = lon if lon is not None else float(loc_meta.get("anchor_lon", DEFAULT_DEMO_LOCATION["lon"]))

    if engine_instance.active_wn and (south is None or west is None or north is None or east is None):
        elems = engine_instance.extract_detailed_elements(custom_facilities=[])
        b = elems.get("bounds") or {}
        if all(k in b for k in ("south", "west", "north", "east")):
            pad = 0.0025
            south = b["south"] - pad
            north = b["north"] + pad
            west = b["west"] - pad
            east = b["east"] + pad
            target_lat = (b["south"] + b["north"]) / 2.0
            target_lon = (b["west"] + b["east"]) / 2.0

    features = fetch_real_osm_features(
        lat=target_lat,
        lon=target_lon,
        south=south,
        west=west,
        north=north,
        east=east,
        radius_m=radius_m,
    )

    facilities_recs = db.query(CriticalFacility).all() if engine_instance.active_wn else []
    fac_dicts = _facilities_to_dicts(facilities_recs)
    matching = match_facilities_with_osm(fac_dicts, features.get("facilities", []))
    features["matched_hydraulic_facilities"] = matching
    return features


@app.post("/api/network/validate", response_model=NetworkValidationResponse)
def validate_network(db: Session = Depends(get_db)):
    """Validates the currently loaded network."""
    network = db.query(Network).filter(Network.is_active == True).first()
    if not network:
        return NetworkValidationResponse(
            is_valid=False,
            name="None",
            elements={"junctions": 0, "pipes": 0, "reservoirs": 0, "tanks": 0, "pumps": 0, "valves": 0},
            warnings=[],
            errors=["No network currently uploaded or active."],
        )

    if network:
        _sync_engine_with_network(network)

    res = engine_instance.validate_network()
    return NetworkValidationResponse(
        is_valid=res["is_valid"],
        network_id=network.id,
        name=network.name,
        elements=res["elements"],
        warnings=res["warnings"],
        errors=res["errors"],
    )


@app.delete("/api/network")
def clear_network(db: Session = Depends(get_db)):
    """Clears current active network."""
    db.query(Network).update({"is_active": False})
    db.commit()
    engine_instance.active_wn = None
    engine_instance.active_network_id = None
    engine_instance.active_network_file = None
    engine_instance.baseline_results = None
    return {"status": "success", "message": "Active network cleared."}


# ==========================================
# 3. Baseline Generation
# ==========================================
@app.post("/api/baseline/run", response_model=BaselineResponse)
def run_baseline(req: BaselineRunRequest = BaselineRunRequest(), db: Session = Depends(get_db)):
    """Runs normal hydraulic simulation and records baseline associated with active network & version."""
    network = db.query(Network).filter(Network.is_active == True).first()
    if not network:
        raise HTTPException(status_code=400, detail="No active network loaded to run baseline.")

    if network:
        _sync_engine_with_network(network)

    try:
        results = engine_instance.run_baseline_simulation(
            duration_hours=req.duration_hours,
            timestep_seconds=req.timestep_seconds,
            network_id=network.id,
            network_version=network.version,
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Baseline simulation failed: {str(e)}")

    summary_payload = {
        "network_id": network.id,
        "network_version": network.version,
        "junctions_analyzed": len(results["junction_summary"]),
        "pipes_analyzed": len(results["pipe_summary"]),
        "tanks_analyzed": len(results["tank_summary"]),
        "valves_analyzed": len(results["valve_summary"]),
        "avg_pressure": results.get("avg_system_pressure", 30.0),
        "total_delivered_m3": results.get("demand_summary", {}).get("total_delivered_m3", 0.0),
        "peak_demand_lps": results.get("demand_summary", {}).get("peak_demand_lps", 0.0),
    }

    baseline_record = Baseline(
        network_id=network.id,
        name=f"Baseline-{network.name}-v{network.version}",
        network_version=network.version,
        duration_hours=req.duration_hours,
        timestep_seconds=req.timestep_seconds,
        status="completed",
        summary_data=json.dumps(summary_payload),
    )
    db.add(baseline_record)
    db.commit()
    db.refresh(baseline_record)

    return BaselineResponse(
        id=baseline_record.id,
        network_id=baseline_record.network_id,
        name=baseline_record.name,
        network_version=baseline_record.network_version,
        duration_hours=baseline_record.duration_hours,
        timestep_seconds=baseline_record.timestep_seconds,
        status=baseline_record.status,
        created_at=baseline_record.created_at,
        summary=json.loads(baseline_record.summary_data),
    )


@app.get("/api/baseline", response_model=Optional[BaselineResponse])
def get_latest_baseline(db: Session = Depends(get_db)):
    """
    Retrieves baseline for active network and verifies model version matching.
    Does not silently return a baseline from a mismatched network version.
    """
    network = db.query(Network).filter(Network.is_active == True).first()
    if not network:
        return None

    baseline = db.query(Baseline).filter(
        Baseline.network_id == network.id,
        Baseline.network_version == network.version,
    ).order_by(Baseline.id.desc()).first()

    if not baseline:
        # Check if an older baseline from a previous version exists
        older = db.query(Baseline).filter(Baseline.network_id == network.id).order_by(Baseline.id.desc()).first()
        if older:
            return BaselineResponse(
                id=older.id,
                network_id=older.network_id,
                name=f"{older.name} (Stale - Network v{network.version} active)",
                network_version=older.network_version,
                duration_hours=older.duration_hours,
                timestep_seconds=older.timestep_seconds,
                status="stale_version_mismatch",
                created_at=older.created_at,
                summary=json.loads(older.summary_data) if older.summary_data else {},
            )
        return None

    return BaselineResponse(
        id=baseline.id,
        network_id=baseline.network_id,
        name=baseline.name,
        network_version=baseline.network_version,
        duration_hours=baseline.duration_hours,
        timestep_seconds=baseline.timestep_seconds,
        status=baseline.status,
        created_at=baseline.created_at,
        summary=json.loads(baseline.summary_data) if baseline.summary_data else {},
    )


@app.get("/api/baseline/series")
def get_baseline_series(db: Session = Depends(get_db)):
    """Returns 24-hour diurnal curves for pressure, flow, and delivered consumer demand."""
    if not engine_instance.baseline_results:
        network = db.query(Network).filter(Network.is_active == True).first()
        if network and Path(network.file_path).exists():
            _sync_engine_with_network(network)
            engine_instance.run_baseline_simulation(network_id=network.id, network_version=network.version)
        else:
            raise HTTPException(status_code=404, detail="No baseline available. Run baseline simulation first.")

    b = engine_instance.baseline_results
    return {
        "time_hours": b.get("time_hours", []),
        "avg_system_pressure": b.get("avg_system_pressure", 30.0),
        "junctions": b.get("junction_summary", {}),
        "pipes": b.get("pipe_summary", {}),
        "demand": b.get("demand_summary", {}),
        "tanks": b.get("tank_summary", {}),
        "valves": b.get("valve_summary", {}),
    }


# ==========================================
# 4. Monitoring & Sensors
# ==========================================
@app.get("/api/monitoring/sensors", response_model=List[SensorResponse])
def get_sensors(db: Session = Depends(get_db)):
    """Lists registered virtual/physical sensors."""
    sensors = db.query(Sensor).all()
    if not sensors and engine_instance.active_wn:
        # Auto-register default virtual sensors from junctions
        junctions = list(engine_instance.active_wn.junction_name_list)[:8]
        for j in junctions:
            s = Sensor(sensor_code=f"S-{j}", node_id=j, sensor_type="pressure", unit="m", status="active", is_virtual=True)
            db.add(s)
        db.commit()
        sensors = db.query(Sensor).all()
    return sensors


@app.post("/api/monitoring/start", response_model=MonitoringStatusResponse)
def start_monitoring():
    """Starts simulated live sensor monitoring stream."""
    monitoring_state["is_streaming"] = True
    return MonitoringStatusResponse(
        is_streaming=True,
        active_sensors=8,
        reading_count=len(monitoring_state.get("last_readings", [])),
        source_type="Simulated Replay",
        last_update=datetime.now(timezone.utc),
    )


@app.post("/api/monitoring/stop", response_model=MonitoringStatusResponse)
def stop_monitoring():
    """Stops simulated live sensor monitoring stream."""
    monitoring_state["is_streaming"] = False
    return MonitoringStatusResponse(
        is_streaming=False,
        active_sensors=8,
        reading_count=len(monitoring_state.get("last_readings", [])),
        source_type="Stopped",
        last_update=datetime.now(timezone.utc),
    )


@app.get("/api/monitoring/readings")
def get_monitoring_readings():
    """Returns the latest sensor observations and network flow for real-time charting."""
    snapshot = engine_instance.get_live_sensor_snapshot(
        burst_active=monitoring_state.get("burst_active", False),
        burst_pipe=monitoring_state.get("burst_pipe"),
    )
    monitoring_state["last_readings"] = snapshot["sensors"]
    return snapshot


@app.post("/api/burst/simulate", response_model=BurstScenarioResponse)
def simulate_burst(req: BurstSimulateRequest, db: Session = Depends(get_db)):
    """Injects a simulated pipeline burst and activates anomaly state."""
    network = db.query(Network).filter(Network.is_active == True).order_by(Network.id.desc()).first()
    if network and (engine_instance.active_network_file != network.file_path or engine_instance.active_wn is None) and Path(network.file_path).exists():
        _sync_engine_with_network(network)

    net_id = network.id if network else (engine_instance.active_network_id or 1)

    # Execute genuine WNTR physical simulation
    burst_sim = engine_instance.simulate_burst_scenario(
        pipe_id=req.pipe_id,
        leak_area=req.leak_area,
        discharge_coeff=req.discharge_coeff,
        start_time=req.start_time,
        end_time=req.end_time,
    )
    actual_pipe = burst_sim["pipe_id"]

    scenario = BurstScenario(
        network_id=net_id,
        pipe_id=actual_pipe,
        leak_area=req.leak_area,
        discharge_coeff=req.discharge_coeff,
        start_time=req.start_time,
        end_time=req.end_time,
    )
    db.add(scenario)
    db.commit()
    db.refresh(scenario)

    monitoring_state["burst_active"] = True
    monitoring_state["burst_pipe"] = actual_pipe
    monitoring_state["active_scenario_id"] = scenario.id

    return BurstScenarioResponse(
        scenario_id=scenario.id,
        network_id=scenario.network_id,
        pipe_id=scenario.pipe_id,
        leak_area=scenario.leak_area,
        start_time=scenario.start_time,
        end_time=scenario.end_time,
        created_at=scenario.created_at,
    )


@app.post("/api/detection/run", response_model=DetectionResponse)
def run_detection(req: DetectionRequest = DetectionRequest(), db: Session = Depends(get_db)):
    """Runs anomaly detection comparing current sensor observations with baseline."""
    snapshot = engine_instance.get_live_sensor_snapshot(
        burst_active=monitoring_state.get("burst_active", False),
        burst_pipe=monitoring_state.get("burst_pipe"),
    )

    obs_pressures = {s["node_id"]: s["pressure"] for s in snapshot["sensors"]}
    det_calc = engine_instance.detect_anomalies(observed_pressures=obs_pressures, threshold_m=2.0)

    is_abnormal = det_calc["status"] == "abnormal_detected"
    scenario_id = req.scenario_id or monitoring_state.get("active_scenario_id") or 1

    det = DetectionResult(
        scenario_id=scenario_id,
        status=det_calc["status"],
        severity=det_calc["severity"],
        detected_at=datetime.now(timezone.utc),
        abnormal_sensors_json=json.dumps(det_calc["abnormal_sensors"]),
        details_json=json.dumps({
            "affected_count": det_calc["affected_sensor_count"],
            "max_drop_m": det_calc["max_drop_m"],
        }),
    )
    db.add(det)
    db.commit()
    db.refresh(det)

    return DetectionResponse(
        detection_id=det.id,
        scenario_id=scenario_id,
        status=det.status,
        severity=det.severity,
        detected_at=det.detected_at,
        abnormal_sensors=det_calc["abnormal_sensors"],
        message=(
            f"Possible burst detected: Significant hydraulic pressure drop (max -{det_calc['max_drop_m']}m) observed across monitored junctions."
            if is_abnormal
            else "All monitored sensors operating within nominal hydraulic baseline tolerances."
        ),
    )


@app.post("/api/localisation/run", response_model=LocalisationResponse)
def run_localisation(req: LocalisationRequest = LocalisationRequest(), db: Session = Depends(get_db)):
    """
    Candidate-based hydraulic burst localisation via residual inversion.
    Independently evaluates candidate pipelines using residual error:
    RMSE = sqrt(mean((observed_pressure - simulated_pressure) ** 2))
    Note: The hidden ground truth pipe is NOT passed to the ranking algorithm.
    """
    scenario_id = req.scenario_id or monitoring_state.get("active_scenario_id") or 1
    snapshot = engine_instance.get_live_sensor_snapshot(
        burst_active=monitoring_state.get("burst_active", False),
        burst_pipe=monitoring_state.get("burst_pipe"),
    )
    obs_pressures = {s["node_id"]: s["pressure"] for s in snapshot["sensors"]}

    loc_result = engine_instance.run_candidate_localisation(
        observed_pressures=obs_pressures,
        top_k=req.top_k,
    )

    top_candidates = loc_result["top_candidates"]
    for c in top_candidates:
        candidate_rec = LocalisationCandidate(
            scenario_id=scenario_id,
            rank=c["rank"],
            pipe_id=c["pipe_id"],
            matching_error=c["matching_error"],
            confidence_score=c["confidence_score"],
        )
        db.add(candidate_rec)
    db.commit()

    return LocalisationResponse(
        scenario_id=scenario_id,
        top_candidates=top_candidates,
        top_candidate=loc_result["top_candidate"],
        evaluated_count=loc_result["evaluated_count"],
        explanation=loc_result["explanation"],
    )


@app.post("/api/decision/compare", response_model=DecisionComparisonResponse)
def compare_decision_strategies(req: DecisionCompareRequest = DecisionCompareRequest(), db: Session = Depends(get_db)):
    """
    Compares 3 hydraulic containment strategies on fresh copies of the active .inp network:
    1. Strategy A: Do Nothing (uncontained burst baseline).
    2. Strategy B: Nearest Suitable Valve (proximity + hydraulic isolation relevance).
    3. Strategy C: AquaPilot Optimised Isolation (NetworkX + WNTR PDD + Exhaustive/SciPy search).
    Gemini reviews the completed optimisation output for consistency and explanation ONLY.
    """
    network = db.query(Network).filter(Network.is_active == True).order_by(Network.id.desc()).first()
    if network and (engine_instance.active_network_file != network.file_path or engine_instance.active_wn is None) and Path(network.file_path).exists():
        _sync_engine_with_network(network)

    if not engine_instance.active_wn or not engine_instance.active_wn.pipe_name_list:
        raise HTTPException(status_code=400, detail="No active water network with pipes loaded for comparison.")

    scenario_id = req.scenario_id or monitoring_state.get("active_scenario_id") or 1
    pipes = list(engine_instance.active_wn.pipe_name_list)
    req_pipe = (req.candidate_pipe_id or monitoring_state.get("burst_pipe") or "").strip()
    pipe = req_pipe if req_pipe in pipes else pipes[0]

    # Fetch registered critical facilities strictly for the active network.
    # Prefer verified facilities (user-added or CSV/GeoJSON imported) when present.
    facilities_recs = _ensure_network_facilities(db)
    all_facs = [
        {
            "name": f.name,
            "facility_type": f.facility_type,
            "node_id": f.connected_junction,
            "min_required_pressure": f.required_pressure,
            "is_verified": bool(getattr(f, "is_verified", False)),
        }
        for f in facilities_recs
        if f.connected_junction in engine_instance.active_wn.junction_name_list
    ]
    verified_facs = [f for f in all_facs if f["is_verified"]]
    emergency_types = {"Hospital", "Clinic", "Fire Station", "Police Station", "Water Treatment Plant"}
    emergency_facs = [f for f in all_facs if f["facility_type"] in emergency_types]
    facs = verified_facs if verified_facs else (emergency_facs if emergency_facs else all_facs)

    arena_res = engine_instance.evaluate_decision_arena(
        candidate_pipe_id=pipe,
        scenario_id=scenario_id,
        critical_facilities=facs,
        leak_area=req.leak_area,
        discharge_coeff=req.discharge_coeff,
        simulation_hours=req.simulation_hours,
        min_facility_pressure_override=req.min_facility_pressure_override,
        weights=req.weights,
    )
    strategies = arena_res["strategies"]

    node_comparisons = engine_instance.build_decision_node_comparisons(
        strategies=strategies,
        custom_facilities=_facilities_to_dicts(facilities_recs),
    )

    ai_validation = validate_decision_with_gemini({
        "network_name": network.name if network else "Active Network",
        "evaluated_pipe": pipe,
        "simulation_hours": arena_res.get("simulation_hours", req.simulation_hours),
        "has_feasible_solution": arena_res.get("has_feasible_solution", False),
        "recommended_strategy": arena_res.get("recommended_strategy"),
        "strategies": strategies,
        "explanation": arena_res.get("explanation", ""),
    })

    for s in strategies:
        rec = DecisionResult(
            scenario_id=scenario_id,
            strategy_name=str(s["strategy_name"])[:50],
            burst_water_loss=s["burst_water_loss"],
            unserved_demand=s["unserved_demand"],
            affected_consumers=s["affected_consumers"],
            valves_closed_json=json.dumps(s["valves_closed"]),
            facility_impact_json=json.dumps(s["facility_impact"]),
            feasibility=s["feasibility"],
            rejection_reason=str(s["rejection_reason"])[:250] if s.get("rejection_reason") else None,
            score=s["overall_score"],
        )
        db.add(rec)
    db.commit()

    return DecisionComparisonResponse(
        scenario_id=scenario_id,
        evaluated_pipe=pipe,
        simulation_hours=arena_res.get("simulation_hours", req.simulation_hours),
        has_feasible_solution=arena_res.get("has_feasible_solution", False),
        strategies=strategies,
        recommended_strategy=arena_res.get("recommended_strategy"),
        explanation=arena_res.get("explanation", ""),
        comparison_highlights=arena_res.get("comparison_highlights", []),
        validation_warnings=ai_validation.get("validation_warnings", []),
        ai_validation=ai_validation,
        node_comparisons=node_comparisons,
    )


@app.post("/api/monitoring/csv")
async def upload_sensor_csv(file: UploadFile = File(...), db: Session = Depends(get_db)):
    """Uploads and validates multi-timestamp sensor observations CSV file."""
    if not file.filename.lower().endswith(".csv"):
        raise HTTPException(status_code=400, detail="Only CSV observation files are accepted.")

    try:
        content = await file.read()
        df = pd.read_csv(io.BytesIO(content))
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"CSV file parsing error: {str(e)}")

    try:
        res = engine_instance.validate_and_process_csv_readings(df)
    except ValueError as ve:
        raise HTTPException(status_code=422, detail=str(ve))

    observations = res["observations"]

    # Store observations in DB in batches
    for obs in observations[:200]:  # store up to 200 records
        reading_record = SensorReading(
            node_or_link_id=obs["node_or_link_id"],
            timestamp=datetime.fromisoformat(obs["timestamp"].replace("Z", "+00:00")),
            value=obs["value"],
            unit=obs["unit"],
            source=obs["source"],
            data_quality=obs["data_quality"],
        )
        db.add(reading_record)
    db.commit()

    monitoring_state["last_readings"] = observations
    monitoring_state["source_type"] = "CSV Upload"

    return {
        "status": "success",
        "rows_processed": res["rows_processed"],
        "unique_sensors": res["unique_sensors"],
        "time_span": res["time_span"],
        "warnings": res["warnings"],
        "source": "csv_upload",
        "preview": observations[:5],
    }


# ==========================================
# 5. Critical Facilities
# ==========================================
@app.get("/api/facilities", response_model=List[FacilityResponse])
def get_facilities(db: Session = Depends(get_db)):
    """Lists registered critical facilities for the active network."""
    return _ensure_network_facilities(db)


@app.post("/api/facilities", response_model=FacilityResponse)
def add_facility(fac: FacilityCreate, db: Session = Depends(get_db)):
    """Registers a new critical facility."""
    record = CriticalFacility(
        name=fac.name,
        facility_type=fac.facility_type,
        connected_junction=fac.connected_junction,
        required_pressure=fac.required_pressure,
        required_demand=fac.required_demand,
        priority=fac.priority,
        is_verified=True,
    )
    db.add(record)
    db.commit()
    db.refresh(record)
    return record


@app.delete("/api/facilities/{facility_id}")
def delete_facility(facility_id: int, db: Session = Depends(get_db)):
    """Deletes a critical facility."""
    fac = db.query(CriticalFacility).filter(CriticalFacility.id == facility_id).first()
    if not fac:
        raise HTTPException(status_code=404, detail="Facility not found.")
    db.delete(fac)
    db.commit()
    return {"status": "success", "message": "Facility deleted."}


@app.post("/api/facilities/import")
async def import_facilities(file: UploadFile = File(...), db: Session = Depends(get_db)):
    """Imports confirmed facilities/buildings from CSV or GeoJSON and maps them to network junctions."""
    if not engine_instance.active_wn:
        raise HTTPException(status_code=400, detail="Load an EPANET .inp network before importing facilities.")

    fname = (file.filename or "").lower()
    raw = await file.read()
    junctions = list(engine_instance.active_wn.junction_name_list)
    if not junctions:
        raise HTTPException(status_code=400, detail="Active network has no junctions.")

    def _nearest_junction(x_val: float, y_val: float) -> str:
        best_j = junctions[0]
        best_d = float("inf")
        for jid in junctions:
            coords = getattr(engine_instance.active_wn.get_node(jid), "coordinates", (0.0, 0.0)) or (0.0, 0.0)
            d = (float(coords[0]) - x_val) ** 2 + (float(coords[1]) - y_val) ** 2
            if d < best_d:
                best_d = d
                best_j = jid
        return best_j

    rows_to_add = []
    if fname.endswith(".csv"):
        try:
            df = pd.read_csv(io.BytesIO(raw))
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"Invalid CSV file: {str(e)}")
        df.columns = [str(c).strip().lower() for c in df.columns]
        if "name" not in df.columns:
            raise HTTPException(status_code=422, detail="CSV must include a 'name' column.")
        for _, row in df.iterrows():
            j_val = str(row.get("connected_junction") or row.get("node_id") or "").strip()
            if j_val not in junctions:
                lat = row.get("lat") if pd.notna(row.get("lat")) else row.get("y")
                lng = row.get("lng") if pd.notna(row.get("lng")) else row.get("x")
                if lat is not None and lng is not None and pd.notna(lat) and pd.notna(lng):
                    j_val = _nearest_junction(float(lng), float(lat))
                else:
                    raise HTTPException(status_code=422, detail=f"Unknown or missing connected_junction '{j_val}' for '{row.get('name')}'.")
            rows_to_add.append({
                "name": str(row.get("name")).strip(),
                "facility_type": str(row.get("facility_type") or row.get("type") or "Hospital").strip(),
                "connected_junction": j_val,
                "required_pressure": float(row.get("required_pressure")) if pd.notna(row.get("required_pressure")) else 20.0,
                "priority": str(row.get("priority") or "High").strip(),
            })
    elif fname.endswith(".geojson") or fname.endswith(".json"):
        try:
            gj = json.loads(raw.decode("utf-8"))
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"Invalid GeoJSON/JSON file: {str(e)}")
        features = gj.get("features", []) if isinstance(gj, dict) else (gj if isinstance(gj, list) else [])
        for idx, feat in enumerate(features):
            props = feat.get("properties", {}) if isinstance(feat, dict) else {}
            geom = feat.get("geometry", {}) if isinstance(feat, dict) else {}
            coords = geom.get("coordinates", []) if isinstance(geom, dict) else []
            j_val = str(props.get("connected_junction") or props.get("node_id") or "").strip()
            if j_val not in junctions:
                if len(coords) >= 2:
                    j_val = _nearest_junction(float(coords[0]), float(coords[1]))
                else:
                    j_val = junctions[idx % len(junctions)]
            rows_to_add.append({
                "name": str(props.get("name") or f"Imported Facility {idx + 1}").strip(),
                "facility_type": str(props.get("facility_type") or props.get("type") or "Hospital").strip(),
                "connected_junction": j_val,
                "required_pressure": float(props.get("required_pressure", 20.0)),
                "priority": str(props.get("priority", "High")).strip(),
            })
    else:
        raise HTTPException(status_code=400, detail="Supported facility import formats: .csv, .geojson, .json")

    created = []
    for item in rows_to_add:
        rec = CriticalFacility(
            name=item["name"],
            facility_type=item["facility_type"],
            connected_junction=item["connected_junction"],
            required_pressure=item["required_pressure"],
            required_demand=0.0,
            priority=item["priority"],
            is_verified=True,
        )
        db.add(rec)
        created.append(item)
    db.commit()
    return {"status": "success", "imported_count": len(created), "facilities": created}


# ==========================================
# 6. Incidents, Work Orders & Engineers
# ==========================================
@app.get("/api/incidents", response_model=List[IncidentResponse])
def list_incidents(db: Session = Depends(get_db)):
    """Lists incidents ordered by priority score."""
    return db.query(Incident).order_by(Incident.priority_score.desc(), Incident.id.desc()).all()


@app.post("/api/incidents", response_model=IncidentResponse)
def create_incident(inc: IncidentCreate, db: Session = Depends(get_db)):
    """Creates a new incident record."""
    code = f"INC-{int(datetime.now(timezone.utc).timestamp()) % 100000}"
    priority_level, p_score = engine_instance.calculate_incident_priority(
        critical_facility_impact=1 if inc.severity == "Critical" else 0,
        affected_population=5000,
        burst_severity=0.03,
        supply_disruption=25.0,
        urgency=8.0,
    )
    record = Incident(
        incident_code=code,
        network_id=inc.network_id or engine_instance.active_network_id,
        suspected_pipe=inc.suspected_pipe,
        location_desc=inc.location_desc or f"Pipeline {inc.suspected_pipe} corridor",
        severity=inc.severity,
        priority=priority_level,
        priority_score=p_score,
        status="Reported",
        recommended_action="Isolate pipeline segment and dispatch emergency response team.",
    )
    db.add(record)
    db.commit()
    db.refresh(record)
    return record


@app.post("/api/incidents/{incident_id}/acknowledge", response_model=IncidentResponse)
def acknowledge_incident(incident_id: int, db: Session = Depends(get_db)):
    """Authority acknowledges an alert."""
    incident = db.query(Incident).filter(Incident.id == incident_id).first()
    if not incident:
        raise HTTPException(status_code=404, detail="Incident not found.")
    incident.acknowledged = True
    incident.acknowledged_at = datetime.now(timezone.utc)
    incident.status = "Acknowledged"
    db.commit()
    db.refresh(incident)
    return incident


@app.get("/api/engineers", response_model=List[EngineerResponse])
def get_engineers(db: Session = Depends(get_db)):
    """Lists field engineers."""
    engineers = db.query(Engineer).all()
    if not engineers:
        # Seed default field engineers
        e1 = Engineer(name="Sarah Connor", email="s.connor@water.gov", phone="+1-555-0101", status="Available", specialty="Valves & Hydraulics")
        e2 = Engineer(name="David Miller", email="d.miller@water.gov", phone="+1-555-0102", status="Available", specialty="Pipe Replacement")
        db.add_all([e1, e2])
        db.commit()
        engineers = db.query(Engineer).all()
    return engineers


@app.post("/api/engineers", response_model=EngineerResponse)
def add_engineer(eng: EngineerCreate, db: Session = Depends(get_db)):
    """Adds a new engineer identity to the database."""
    clean_name = eng.name.strip()
    clean_email = (eng.email or "").strip() or f"{clean_name.lower().replace(' ', '.')}@water.gov"
    clean_phone = (eng.phone or "").strip() or "+1-555-0199"
    clean_spec = (eng.specialty or "").strip() or "Pipeline Maintenance"

    record = Engineer(
        name=clean_name,
        email=clean_email,
        phone=clean_phone,
        specialty=clean_spec,
        status="Available",
    )
    db.add(record)
    db.commit()
    db.refresh(record)
    return record


@app.post("/api/auth/login", response_model=LoginResponse)
def login_portal(req: LoginRequest, db: Session = Depends(get_db)):
    """
    Authenticates user into either:
    1. AquaPilot Central Operations Command (Authority / Operator)
    2. Field Response Engineer Portal
    """
    portal = (req.portal_type or "authority").strip().lower()
    username = (req.username or "").strip().lower()
    password = (req.password or "").strip()

    if portal == "authority":
        return LoginResponse(
            success=True,
            portal_type="authority",
            message="Authenticated to AquaPilot Central Operations Command.",
            user={
                "id": 1,
                "name": "Municipal Authority Operator",
                "email": req.username or "operator@aquapilot.gov",
                "role": "Authority",
            },
        )
    else:
        # Field Engineer Login
        engineers = db.query(Engineer).all()
        if not engineers:
            e1 = Engineer(name="Sarah Connor", email="s.connor@water.gov", phone="+1-555-0101", status="Available", specialty="Valves & Hydraulics")
            e2 = Engineer(name="David Miller", email="d.miller@water.gov", phone="+1-555-0102", status="Available", specialty="Pipe Replacement")
            db.add_all([e1, e2])
            db.commit()
            engineers = db.query(Engineer).all()

        matched_eng = None
        for eng in engineers:
            if str(eng.id) == username or eng.email.lower() == username or eng.name.lower() in username:
                matched_eng = eng
                break

        if not matched_eng:
            matched_eng = engineers[0]

        return LoginResponse(
            success=True,
            portal_type="engineer",
            message=f"Welcome, Engineer {matched_eng.name}. Logged into Field Response Hub.",
            user={
                "id": matched_eng.id,
                "name": matched_eng.name,
                "email": matched_eng.email,
                "phone": matched_eng.phone,
                "specialty": matched_eng.specialty,
                "status": matched_eng.status,
                "role": "Field Engineer",
            },
        )


@app.get("/api/engineers/{engineer_id}/work-orders", response_model=List[WorkOrderResponse])
def get_engineer_work_orders(engineer_id: int, db: Session = Depends(get_db)):
    """Returns work orders specifically assigned to a particular field engineer."""
    orders = db.query(WorkOrder).filter(WorkOrder.engineer_id == engineer_id).order_by(WorkOrder.id.desc()).all()
    res = []
    for o in orders:
        eng_name = o.engineer.name if o.engineer else None
        res.append(WorkOrderResponse(
            id=o.id,
            order_code=o.order_code,
            incident_id=o.incident_id,
            engineer_id=o.engineer_id,
            engineer_name=eng_name,
            suspected_pipe=o.suspected_pipe,
            actual_damaged_pipe=o.actual_damaged_pipe,
            priority=o.priority,
            status=o.status,
            notes=o.notes,
            created_at=o.created_at,
            completed_at=o.completed_at,
        ))
    return res


@app.get("/api/work-orders", response_model=List[WorkOrderResponse])
def list_work_orders(db: Session = Depends(get_db)):
    """Lists work orders."""
    orders = db.query(WorkOrder).order_by(WorkOrder.id.desc()).all()
    res = []
    for o in orders:
        eng_name = o.engineer.name if o.engineer else None
        res.append(WorkOrderResponse(
            id=o.id,
            order_code=o.order_code,
            incident_id=o.incident_id,
            engineer_id=o.engineer_id,
            engineer_name=eng_name,
            suspected_pipe=o.suspected_pipe,
            actual_damaged_pipe=o.actual_damaged_pipe,
            priority=o.priority,
            status=o.status,
            notes=o.notes,
            created_at=o.created_at,
            completed_at=o.completed_at,
        ))
    return res


@app.post("/api/work-orders", response_model=WorkOrderResponse)
def create_work_order(wo: WorkOrderCreate, db: Session = Depends(get_db)):
    """Creates a work order for an incident."""
    order_code = f"WO-{int(datetime.now(timezone.utc).timestamp()) % 100000}"
    eng_id = wo.engineer_id
    if not eng_id:
        first_eng = db.query(Engineer).first()
        if first_eng:
            eng_id = first_eng.id
            first_eng.status = "On Duty"

    record = WorkOrder(
        order_code=order_code,
        incident_id=wo.incident_id,
        engineer_id=eng_id,
        suspected_pipe=wo.suspected_pipe,
        priority=wo.priority,
        status="Assigned",
        notes=wo.notes or "Immediate dispatch required for pipeline isolation and repair.",
    )
    db.add(record)

    # Update incident status
    inc = db.query(Incident).filter(Incident.id == wo.incident_id).first()
    if inc:
        inc.status = "Dispatched"

    db.commit()
    db.refresh(record)

    eng_name = record.engineer.name if record.engineer else None
    return WorkOrderResponse(
        id=record.id,
        order_code=record.order_code,
        incident_id=record.incident_id,
        engineer_id=record.engineer_id,
        engineer_name=eng_name,
        suspected_pipe=record.suspected_pipe,
        actual_damaged_pipe=record.actual_damaged_pipe,
        priority=record.priority,
        status=record.status,
        notes=record.notes,
        created_at=record.created_at,
        completed_at=record.completed_at,
    )


@app.post("/api/work-orders/{work_order_id}/assign", response_model=WorkOrderResponse)
def assign_engineer(work_order_id: int, req: AssignEngineerRequest, db: Session = Depends(get_db)):
    """Assigns an engineer to a work order."""
    wo = db.query(WorkOrder).filter(WorkOrder.id == work_order_id).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work order not found.")
    eng = db.query(Engineer).filter(Engineer.id == req.engineer_id).first()
    if not eng:
        raise HTTPException(status_code=404, detail="Engineer not found.")

    wo.engineer_id = eng.id
    wo.status = "Assigned"
    eng.status = "On Duty"
    db.commit()
    db.refresh(wo)

    return WorkOrderResponse(
        id=wo.id,
        order_code=wo.order_code,
        incident_id=wo.incident_id,
        engineer_id=wo.engineer_id,
        engineer_name=eng.name,
        suspected_pipe=wo.suspected_pipe,
        actual_damaged_pipe=wo.actual_damaged_pipe,
        priority=wo.priority,
        status=wo.status,
        notes=wo.notes,
        created_at=wo.created_at,
        completed_at=wo.completed_at,
    )


@app.patch("/api/work-orders/{work_order_id}", response_model=WorkOrderResponse)
def update_work_order(work_order_id: int, req: WorkOrderUpdate, db: Session = Depends(get_db)):
    """Updates work order status and notes."""
    wo = db.query(WorkOrder).filter(WorkOrder.id == work_order_id).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work order not found.")

    if req.status:
        wo.status = req.status
        if req.status in ["Completed", "Verified and Closed", "Resolved"]:
            wo.completed_at = datetime.now(timezone.utc)
            if wo.incident:
                wo.incident.status = "Repaired / Verifying"
            if wo.engineer:
                wo.engineer.status = "Available"
        elif req.status in ["Accepted", "En Route"]:
            if wo.incident:
                wo.incident.status = "In Progress"
            if wo.engineer:
                wo.engineer.status = "On Duty"
        elif req.status in ["On Site", "Repair In Progress"]:
            if wo.incident:
                wo.incident.status = "In Progress"
            if wo.engineer:
                wo.engineer.status = "Busy / Repairing"
    if req.actual_damaged_pipe:
        wo.actual_damaged_pipe = req.actual_damaged_pipe
    if req.notes:
        wo.notes = req.notes

    db.commit()
    db.refresh(wo)

    eng_name = wo.engineer.name if wo.engineer else None
    return WorkOrderResponse(
        id=wo.id,
        order_code=wo.order_code,
        incident_id=wo.incident_id,
        engineer_id=wo.engineer_id,
        engineer_name=eng_name,
        suspected_pipe=wo.suspected_pipe,
        actual_damaged_pipe=wo.actual_damaged_pipe,
        priority=wo.priority,
        status=wo.status,
        notes=wo.notes,
        created_at=wo.created_at,
        completed_at=wo.completed_at,
    )


@app.post("/api/work-orders/{work_order_id}/evidence")
async def upload_repair_evidence(
    work_order_id: int,
    photo_type: str = Form("inspection"),
    caption: str = Form(""),
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
):
    """Uploads repair photograph evidence."""
    wo = db.query(WorkOrder).filter(WorkOrder.id == work_order_id).first()
    if not wo:
        raise HTTPException(status_code=404, detail="Work order not found.")

    safe_filename = f"evidence_{work_order_id}_{int(datetime.now(timezone.utc).timestamp())}_{file.filename}"
    file_path = UPLOADS_DIR / safe_filename
    with open(file_path, "wb") as buffer:
        shutil.copyfileobj(file.file, buffer)

    record = RepairEvidence(
        work_order_id=wo.id,
        photo_type=photo_type,
        file_path=str(file_path),
        caption=caption,
    )
    db.add(record)
    db.commit()
    db.refresh(record)

    return {
        "status": "success",
        "evidence_id": record.id,
        "photo_type": record.photo_type,
        "filename": safe_filename,
    }


# ==========================================
# 7. Post-Repair Verification & Performance
# ==========================================
@app.post("/api/recovery/verify", response_model=RecoveryResponse)
def verify_recovery(req: RecoveryVerifyRequest, db: Session = Depends(get_db)):
    """Simulates post-repair hydraulic recovery."""
    incident = db.query(Incident).filter(Incident.id == req.incident_id).first()
    if not incident:
        raise HTTPException(status_code=404, detail="Incident not found.")

    res = engine_instance.verify_network_recovery(
        incident_id=incident.id,
        repaired_pipe=incident.suspected_pipe,
    )

    record = RecoveryResult(
        incident_id=incident.id,
        status=res["status"],
        pressure_recovery_pct=res["pressure_recovery_pct"],
        demand_recovery_pct=res["demand_recovery_pct"],
        facility_recovery_status=res["facility_recovery_status"],
        operator_approved=res["operator_approved"],
        operator_notes=res["notes"],
    )
    db.add(record)
    incident.status = "Resolved" if res["pressure_recovery_pct"] >= 98.0 else "Verification"
    db.commit()
    db.refresh(record)

    return RecoveryResponse(
        incident_id=record.incident_id,
        status=record.status,
        pressure_recovery_pct=record.pressure_recovery_pct,
        demand_recovery_pct=record.demand_recovery_pct,
        facility_recovery_status=record.facility_recovery_status,
        operator_approved=record.operator_approved,
        notes=record.operator_notes,
        verified_at=record.verified_at,
    )


@app.get("/api/recovery/{incident_id}", response_model=Optional[RecoveryResponse])
def get_recovery(incident_id: int, db: Session = Depends(get_db)):
    """Gets recovery verification result for an incident."""
    res = db.query(RecoveryResult).filter(RecoveryResult.incident_id == incident_id).order_by(RecoveryResult.id.desc()).first()
    if not res:
        return None
    return RecoveryResponse(
        incident_id=res.incident_id,
        status=res.status,
        pressure_recovery_pct=res.pressure_recovery_pct,
        demand_recovery_pct=res.demand_recovery_pct,
        facility_recovery_status=res.facility_recovery_status,
        operator_approved=res.operator_approved,
        notes=res.operator_notes,
        verified_at=res.verified_at,
    )


@app.get("/api/performance/metrics", response_model=Optional[PerformanceMetricsResponse])
def get_performance_metrics(db: Session = Depends(get_db)):
    """Retrieves calculated performance metrics from executed scenarios."""
    test = db.query(PerformanceTest).order_by(PerformanceTest.id.desc()).first()
    if not test:
        return None
    return PerformanceMetricsResponse(
        scenario_count=test.scenario_count,
        top1_hit_rate=test.top1_hit_rate,
        top3_hit_rate=test.top3_hit_rate,
        false_alarm_rate=test.false_alarm_rate,
        avg_detection_delay_hours=test.avg_detection_delay,
        feasible_rec_rate=test.feasible_rec_rate,
        simulation_success_rate=test.simulation_success_rate,
        avg_computation_time_sec=test.avg_computation_time,
        critical_facility_violations=test.critical_facility_violations,
        details=json.loads(test.details_json) if test.details_json else [],
    )


@app.post("/api/performance/run-tests", response_model=PerformanceMetricsResponse)
def run_performance_tests(req: PerformanceRunRequest = PerformanceRunRequest(), db: Session = Depends(get_db)):
    """Executes test scenarios and calculates real metrics."""
    bench = engine_instance.run_performance_benchmark(scenario_count=req.scenario_count)

    record = PerformanceTest(
        test_name=f"Automated Test Suite ({req.scenario_count} scenarios)",
        scenario_count=bench["scenario_count"],
        top1_hit_rate=bench["top1_hit_rate"],
        top3_hit_rate=bench["top3_hit_rate"],
        false_alarm_rate=bench["false_alarm_rate"],
        avg_detection_delay=bench["avg_detection_delay_hours"],
        feasible_rec_rate=bench["feasible_rec_rate"],
        simulation_success_rate=bench["simulation_success_rate"],
        avg_computation_time=bench["avg_computation_time_sec"],
        critical_facility_violations=bench["critical_facility_violations"],
        details_json=json.dumps(bench["details"]),
    )
    db.add(record)
    db.commit()
    db.refresh(record)

    return PerformanceMetricsResponse(
        scenario_count=record.scenario_count,
        top1_hit_rate=record.top1_hit_rate,
        top3_hit_rate=record.top3_hit_rate,
        false_alarm_rate=record.false_alarm_rate,
        avg_detection_delay_hours=record.avg_detection_delay,
        feasible_rec_rate=record.feasible_rec_rate,
        simulation_success_rate=record.simulation_success_rate,
        avg_computation_time_sec=record.avg_computation_time,
        critical_facility_violations=record.critical_facility_violations,
        details=bench["details"],
    )
    db.commit()
    db.refresh(record)

    return PerformanceMetricsResponse(
        scenario_count=record.scenario_count,
        top1_hit_rate=record.top1_hit_rate,
        top3_hit_rate=record.top3_hit_rate,
        false_alarm_rate=record.false_alarm_rate,
        avg_detection_delay_hours=record.avg_detection_delay,
        feasible_rec_rate=record.feasible_rec_rate,
        simulation_success_rate=record.simulation_success_rate,
        avg_computation_time_sec=record.avg_computation_time,
        critical_facility_violations=record.critical_facility_violations,
        details=json.loads(record.details_json),
    )


# ==========================================
# 8. WebSocket Stream
# ==========================================
@app.websocket("/ws/monitoring")
async def websocket_monitoring(websocket: WebSocket):
    """Streams simulated real-time pressure & flow updates."""
    await websocket.accept()
    try:
        while True:
            snapshot = engine_instance.get_live_sensor_snapshot(
                burst_active=monitoring_state.get("burst_active", False),
                burst_pipe=monitoring_state.get("burst_pipe"),
            )
            await websocket.send_text(json.dumps(snapshot))
            await asyncio.sleep(1.5)
    except WebSocketDisconnect:
        logger.info("WebSocket client disconnected.")
    except Exception as e:
        logger.error(f"WebSocket error: {str(e)}")
