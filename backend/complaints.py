"""
AquaPilot Citizen Complaint Investigation, Clustering, Validation & Priority Service.
Strictly separates:
  - citizen_reported
  - actual_sensor_readings
  - baseline_simulation
  - suspected_components
  - operator_confirmed
Never fabricates sensor measurements, pipe links, pressure values, or repair confirmations.
"""

from __future__ import annotations

from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import json
import math
from pathlib import Path
import secrets
import threading
import time
from typing import Any, Dict, List, Optional, Set, Tuple
import uuid

import networkx as nx
from sqlalchemy.orm import Session

from backend.geo import haversine_m
from backend.models import (
    CitizenComplaint,
    ComplaintCluster,
    ComplaintTimeline,
    CriticalFacility,
    Engineer,
    Incident,
    NotificationLog,
    Sensor,
    SensorReading,
    WorkOrder,
)

COMPLAINT_CATEGORIES: Dict[str, Dict[str, Any]] = {
    "leakage_burst": {
        "label": "Pipeline leakage or visible water burst",
        "base_weight": 38.0,
        "cluster_group": "leak",
    },
    "low_pressure": {
        "label": "Low water pressure at household taps",
        "base_weight": 26.0,
        "cluster_group": "pressure",
    },
    "no_water": {
        "label": "No water supply",
        "base_weight": 34.0,
        "cluster_group": "pressure",
    },
    "intermittent_supply": {
        "label": "Intermittent water supply",
        "base_weight": 22.0,
        "cluster_group": "pressure",
    },
    "water_quality": {
        "label": "Water quality or discoloured water",
        "base_weight": 28.0,
        "cluster_group": "quality",
    },
    "other": {
        "label": "Other water-related problems",
        "base_weight": 15.0,
        "cluster_group": "other",
    },
}

VALID_COMPLAINT_STATUSES = [
    "New",
    "Under Investigation",
    "Assigned",
    "Work in Progress",
    "Awaiting Verification",
    "Resolved",
    "Closed",
]

MAX_UPLOAD_BYTES = 5 * 1024 * 1024  # 5 MB
ALLOWED_IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp"}


class SlidingWindowRateLimiter:
    """Thread-safe in-memory per-key sliding-window rate limiter for public APIs."""

    def __init__(self, max_requests: int = 30, window_seconds: int = 60) -> None:
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self._hits: Dict[str, deque] = defaultdict(deque)
        self._lock = threading.Lock()

    def check(self, key: str) -> Tuple[bool, int]:
        now = time.monotonic()
        cutoff = now - self.window_seconds
        with self._lock:
            q = self._hits[key]
            while q and q[0] < cutoff:
                q.popleft()
            if len(q) >= self.max_requests:
                retry_after = max(1, int(math.ceil(q[0] + self.window_seconds - now)))
                return False, retry_after
            q.append(now)
            return True, 0

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


public_submit_limiter = SlidingWindowRateLimiter(max_requests=25, window_seconds=60)
public_track_limiter = SlidingWindowRateLimiter(max_requests=60, window_seconds=60)


def hash_verification_code(code: str) -> str:
    clean = (code or "").strip().upper().encode("utf-8")
    return hashlib.sha256(clean).hexdigest()


def generate_verification_code() -> str:
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    return "".join(secrets.choice(alphabet) for _ in range(6))


def verify_citizen_access(
    complaint: CitizenComplaint,
    verification_code: Optional[str] = None,
    contact_verify: Optional[str] = None,
) -> bool:
    """Verifies a citizen owns/can track a complaint via PIN OR matching phone/email."""
    if verification_code:
        candidate_hash = hash_verification_code(verification_code)
        if hmac.compare_digest(candidate_hash, complaint.verification_code_hash):
            return True
    if contact_verify:
        cv = contact_verify.strip().lower()
        if cv and complaint.contact_email and cv == complaint.contact_email.strip().lower():
            return True
        norm_cv = "".join(ch for ch in cv if ch.isdigit())
        norm_phone = "".join(ch for ch in (complaint.contact_phone or "") if ch.isdigit())
        if len(norm_cv) >= 6 and norm_phone and (norm_cv == norm_phone or norm_phone.endswith(norm_cv)):
            return True
    return False


def validate_and_save_complaint_photo(
    filename: str,
    raw_bytes: bytes,
    complaints_upload_dir: Path,
) -> str:
    """Validates extension, file size, and magic header before saving photo securely."""
    if not raw_bytes:
        raise ValueError("Uploaded image file is empty.")
    if len(raw_bytes) > MAX_UPLOAD_BYTES:
        raise ValueError("Photograph exceeds maximum allowed size of 5 MB.")

    ext = Path(filename or "").suffix.lower()
    if ext not in ALLOWED_IMAGE_EXTS:
        raise ValueError("Unsupported image format. Allowed formats: JPG, JPEG, PNG, WEBP.")

    is_jpeg = raw_bytes[:3] == b"\xff\xd8\xff"
    is_png = raw_bytes[:8] == b"\x89PNG\r\n\x1a\n"
    is_webp = len(raw_bytes) >= 12 and raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WEBP"
    if not (is_jpeg or is_png or is_webp):
        raise ValueError("File signature does not match a valid JPG, PNG, or WEBP image.")

    complaints_upload_dir.mkdir(parents=True, exist_ok=True)
    safe_name = f"cmp_{uuid.uuid4().hex}{ext}"
    target = complaints_upload_dir / safe_name
    target.write_bytes(raw_bytes)
    return safe_name


def _point_to_segment_m(
    plat: float,
    plon: float,
    lat1: float,
    lon1: float,
    lat2: float,
    lon2: float,
) -> float:
    """Approximate minimum geodesic distance (meters) from a point to segment [(lat1,lon1),(lat2,lon2)]."""
    # Convert locally around plat to meters for exact Euclidean segment projection
    lat_rad = math.radians(plat)
    m_per_deg_lat = 111132.92
    m_per_deg_lon = 111412.84 * max(0.1, math.cos(lat_rad))

    ax, ay = (lon1 - plon) * m_per_deg_lon, (lat1 - plat) * m_per_deg_lat
    bx, by = (lon2 - plon) * m_per_deg_lon, (lat2 - plat) * m_per_deg_lat
    dx, dy = bx - ax, by - ay
    seg_len_sq = dx * dx + dy * dy
    if seg_len_sq <= 1e-9:
        return math.hypot(ax, ay)
    t = max(0.0, min(1.0, -(ax * dx + ay * dy) / seg_len_sq))
    cx, cy = ax + t * dx, ay + t * dy
    return math.hypot(cx, cy)


def _pipe_distance_m(plat: float, plon: float, route_pts: List[List[float]]) -> float:
    if not route_pts:
        return float("inf")
    if len(route_pts) == 1:
        return haversine_m(plat, plon, float(route_pts[0][0]), float(route_pts[0][1]))
    best = float("inf")
    for p1, p2 in zip(route_pts[:-1], route_pts[1:]):
        d = _point_to_segment_m(
            plat, plon, float(p1[0]), float(p1[1]), float(p2[0]), float(p2[1])
        )
        if d < best:
            best = d
    return best


def _collect_actual_sensors(
    db: Session,
    candidate_node_ids: Set[str],
    candidate_pipe_ids: Set[str],
    live_readings: Optional[List[Dict[str, Any]]],
) -> Dict[str, Any]:
    """
    Retrieves actual sensor observations from DB SensorReading or current monitoring stream.
    Never invents readings; explicitly distinguishes stream/CSV readings vs absent telemetry.
    """
    readings_by_node: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    db_rows = (
        db.query(SensorReading)
        .filter(SensorReading.node_or_link_id.in_(list(candidate_node_ids | candidate_pipe_ids)))
        .order_by(SensorReading.timestamp.desc())
        .limit(60)
        .all()
    ) if (candidate_node_ids or candidate_pipe_ids) else []

    seen_keys: Set[Tuple[str, str]] = set()
    for r in db_rows:
        nid = r.node_or_link_id
        ts_str = r.timestamp.isoformat() if r.timestamp else ""
        if (nid, ts_str) in seen_keys:
            continue
        seen_keys.add((nid, ts_str))
        readings_by_node[nid].append({
            "node_or_link_id": nid,
            "value": round(float(r.value), 3),
            "unit": r.unit,
            "timestamp": ts_str,
            "source": r.source,
            "data_quality": r.data_quality,
        })

    if live_readings:
        for item in live_readings:
            nid = str(item.get("node_id") or "")
            if nid not in candidate_node_ids:
                continue
            ts_str = str(item.get("timestamp") or "")
            if (nid, ts_str) in seen_keys:
                continue
            seen_keys.add((nid, ts_str))
            readings_by_node[nid].append({
                "node_or_link_id": nid,
                "value": round(float(item.get("pressure", 0.0)), 3),
                "unit": item.get("unit", "m"),
                "timestamp": ts_str,
                "source": item.get("source", "live_monitoring"),
                "flow": item.get("flow"),
                "data_quality": item.get("status", "good"),
            })

    registered_sensors = [
        {
            "sensor_code": s.sensor_code,
            "node_id": s.node_id,
            "sensor_type": s.sensor_type,
            "status": s.status,
            "is_virtual": bool(s.is_virtual),
        }
        for s in db.query(Sensor).filter(Sensor.node_id.in_(list(candidate_node_ids))).all()
    ] if candidate_node_ids else []

    latest_list = []
    for nid, obs_list in readings_by_node.items():
        if obs_list:
            latest_list.append(obs_list[0])

    has_live_or_csv = len(latest_list) > 0
    return {
        "sensor_data_available": has_live_or_csv,
        "registered_sensors": registered_sensors,
        "latest_readings": latest_list,
        "source_types": sorted({item["source"] for item in latest_list}),
        "limitation_notice": (
            None
            if has_live_or_csv
            else "No live or CSV telemetry readings exist at nearby junctions. Hydraulic findings rely on simulated baseline pressure/flow from the active .inp model (Suspected / Simulation-Based only)."
        ),
    }


def investigate_complaint_hydraulics(
    db: Session,
    engine_instance: Any,
    complaint: CitizenComplaint,
    monitoring_state: Dict[str, Any],
    custom_facilities: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """
    Performs real topological + hydraulic complaint investigation against the active .inp model.
    Explicitly avoids declaring the geographically nearest pipe as confirmed culprit.
    """
    wn = getattr(engine_instance, "active_wn", None)
    if not wn:
        return {
            "network_loaded": False,
            "limitation_notice": "No EPANET .inp hydraulic model is currently loaded. Load a network model to perform topological and hydraulic investigation.",
            "citizen_reported": {
                "complaint_code": complaint.complaint_code,
                "category": complaint.category,
                "category_label": COMPLAINT_CATEGORIES.get(complaint.category, {}).get("label", complaint.category),
                "latitude": complaint.latitude,
                "longitude": complaint.longitude,
                "address_text": complaint.address_text,
                "description": complaint.description,
                "started_at": complaint.started_at,
                "household_scope": complaint.household_scope,
                "affected_households_est": complaint.affected_households_est,
            },
            "candidate_junctions": [],
            "candidate_pipes": [],
            "relevant_valves": [],
            "nearby_pumps_and_sources": [],
            "nearby_facilities": [],
            "actual_sensor_readings": {"sensor_data_available": False, "latest_readings": []},
            "baseline_simulation": {"baseline_available": False, "junctions": {}},
            "hydraulic_corridor_nodes": [],
            "supply_paths": [],
            "diagnostic_summary": "Awaiting active .inp network model.",
            "operator_confirmed": complaint.operator_notes or None,
        }

    elems = engine_instance.extract_detailed_elements(wn, custom_facilities=custom_facilities)
    lat = float(complaint.latitude)
    lon = float(complaint.longitude)

    junc_coords: Dict[str, Tuple[float, float]] = {}
    candidate_junctions: List[Dict[str, Any]] = []
    for j in elems.get("junctions", []):
        jlat, jlon = float(j["lat"]), float(j["lon"])
        junc_coords[j["id"]] = (jlat, jlon)
        dist_m = round(haversine_m(lat, lon, jlat, jlon), 1)
        candidate_junctions.append({
            "node_id": j["id"],
            "distance_m": dist_m,
            "lat": jlat,
            "lon": jlon,
            "elevation": j.get("elevation"),
            "base_demand": j.get("base_demand"),
            "baseline_pressure_m": j.get("baseline_pressure"),
            "current_pressure_m": j.get("current_pressure"),
            "pressure_diff_m": j.get("pressure_diff"),
            "connected_pipes": j.get("connected_pipes", []),
            "connected_buildings": j.get("connected_buildings", []),
            "provenance": "suspected_candidate_by_proximity",
        })
    candidate_junctions.sort(key=lambda x: x["distance_m"])
    top_junctions = candidate_junctions[:6]
    top_junc_ids = {j["node_id"] for j in top_junctions[:3]}

    # Trace actual NetworkX topology around top candidate junctions (2-hop hydraulic corridor + source paths)
    G = wn.to_graph().to_undirected()
    corridor_nodes: Set[str] = set()
    corridor_pipes: Set[str] = set()
    supply_paths: List[Dict[str, Any]] = []
    sources = [s for s in (list(wn.reservoir_name_list) + list(wn.tank_name_list)) if s in G]

    for jid in list(top_junc_ids):
        if jid not in G:
            continue
        ego = nx.ego_graph(G, jid, radius=2)
        corridor_nodes.update(ego.nodes())
        for u, v, keys_dict in ego.edges(data=True):
            # WNTR MultiGraph edges store link names as keys
            pass
        for u, v, k in ego.edges(keys=True):
            corridor_pipes.add(k)

        for src in sources:
            try:
                p_nodes = nx.shortest_path(G, src, jid)
                path_links = []
                for a, b in zip(p_nodes[:-1], p_nodes[1:]):
                    ed = G.get_edge_data(a, b) or {}
                    if ed:
                        path_links.append(next(iter(ed.keys())))
                supply_paths.append({
                    "source": src,
                    "target_junction": jid,
                    "hops": len(p_nodes) - 1,
                    "node_path": p_nodes[:12],
                    "link_path": path_links[:12],
                })
            except Exception:
                pass

    # Candidate pipes: ranked by geodesic segment distance AND topological corridor overlap (NOT assuming nearest pipe!)
    candidate_pipes: List[Dict[str, Any]] = []
    for p in elems.get("pipes", []):
        pts = p.get("route_latlngs") or []
        dist_m = round(_pipe_distance_m(lat, lon, pts), 1)
        in_corridor = (p["id"] in corridor_pipes) or (p["start_node"] in top_junc_ids) or (p["end_node"] in top_junc_ids)
        # Composite candidate rank score (lower = stronger candidate, combining spatial proximity & topology)
        topo_bonus = 0.0 if in_corridor else 250.0
        candidate_pipes.append({
            "pipe_id": p["id"],
            "start_node": p["start_node"],
            "end_node": p["end_node"],
            "distance_m": dist_m,
            "in_hydraulic_corridor": in_corridor,
            "diameter_mm": p.get("diameter_mm"),
            "length_m": p.get("length"),
            "material": p.get("material"),
            "baseline_flow_lps": p.get("baseline_flow_lps"),
            "current_flow_lps": p.get("current_flow_lps"),
            "status": p.get("status"),
            "provenance": "suspected_candidate_requires_verification",
            "_rank_key": dist_m + topo_bonus,
        })
    candidate_pipes.sort(key=lambda x: x["_rank_key"])
    for item in candidate_pipes:
        item.pop("_rank_key", None)
    top_pipes = candidate_pipes[:8]
    top_pipe_ids = {p["pipe_id"] for p in top_pipes}

    # Relevant valves (explicit [VALVES] + distance & supply-path relevance)
    relevant_valves: List[Dict[str, Any]] = []
    path_link_set = {lnk for sp in supply_paths for lnk in sp["link_path"]}
    for v in elems.get("valves", []):
        vlat, vlon = v.get("lat"), v.get("lon")
        if vlat is None or vlon is None:
            s_c = junc_coords.get(v["start_node"])
            e_c = junc_coords.get(v["end_node"])
            if s_c and e_c:
                vlat, vlon = (s_c[0] + e_c[0]) / 2.0, (s_c[1] + e_c[1]) / 2.0
        dist_m = round(haversine_m(lat, lon, float(vlat), float(vlon)), 1) if (vlat is not None and vlon is not None) else None
        on_supply = v["id"] in path_link_set
        in_corr = (v["start_node"] in corridor_nodes) or (v["end_node"] in corridor_nodes)
        relevant_valves.append({
            "valve_id": v["id"],
            "valve_type": v.get("valve_type"),
            "start_node": v["start_node"],
            "end_node": v["end_node"],
            "status": v.get("status"),
            "distance_m": dist_m,
            "on_supply_path": on_supply,
            "in_hydraulic_corridor": in_corr,
        })
    relevant_valves.sort(key=lambda x: (0 if (x["on_supply_path"] or x["in_hydraulic_corridor"]) else 1, x["distance_m"] if x["distance_m"] is not None else 1e9))

    # Nearby pumps, reservoirs, tanks
    nearby_sources_pumps: List[Dict[str, Any]] = []
    for r in elems.get("reservoirs", []):
        nearby_sources_pumps.append({
            "id": r["id"],
            "type": "Reservoir",
            "distance_m": round(haversine_m(lat, lon, float(r["lat"]), float(r["lon"])), 1),
            "detail": f"Head {r.get('base_head')} m",
        })
    for t in elems.get("tanks", []):
        nearby_sources_pumps.append({
            "id": t["id"],
            "type": "Overhead Tank",
            "distance_m": round(haversine_m(lat, lon, float(t["lat"]), float(t["lon"])), 1),
            "detail": f"Elev {t.get('elevation')} m · Init Level {t.get('init_level')} m",
        })
    for pu in elems.get("pumps", []):
        s_c = junc_coords.get(pu["start_node"])
        e_c = junc_coords.get(pu["end_node"])
        d_m = round(haversine_m(lat, lon, (s_c[0] + e_c[0]) / 2.0, (s_c[1] + e_c[1]) / 2.0), 1) if (s_c and e_c) else None
        nearby_sources_pumps.append({
            "id": pu["id"],
            "type": "Pump",
            "distance_m": d_m,
            "detail": f"{pu['start_node']} -> {pu['end_node']} ({pu.get('status')})",
        })
    nearby_sources_pumps.sort(key=lambda x: x["distance_m"] if x["distance_m"] is not None else 1e9)

    # Nearby Critical Facilities & Buildings within 650m or connected to top corridor junctions
    nearby_facilities: List[Dict[str, Any]] = []
    fac_rows = db.query(CriticalFacility).all()
    for f in fac_rows:
        fc = junc_coords.get(f.connected_junction)
        if not fc:
            continue
        d_m = round(haversine_m(lat, lon, fc[0], fc[1]), 1)
        if d_m <= 750.0 or f.connected_junction in corridor_nodes:
            nearby_facilities.append({
                "id": f.id,
                "name": f.name,
                "facility_type": f.facility_type,
                "connected_junction": f.connected_junction,
                "required_pressure_m": f.required_pressure,
                "priority": f.priority,
                "distance_m": d_m,
                "is_verified": bool(getattr(f, "is_verified", False)),
            })
    nearby_facilities.sort(key=lambda x: x["distance_m"])

    # Retrieve real sensor observations (never fabricated)
    sensor_info = _collect_actual_sensors(
        db=db,
        candidate_node_ids=corridor_nodes | {j["node_id"] for j in top_junctions},
        candidate_pipe_ids=top_pipe_ids,
        live_readings=monitoring_state.get("last_readings"),
    )

    # Compare actual sensor readings (when available) against baseline hydraulic values
    baseline_res = getattr(engine_instance, "baseline_results", None) or {}
    base_junc_summary = baseline_res.get("junction_summary", {})
    nom_pressures = getattr(engine_instance, "active_nominal_pressures", {}) or {}

    sensor_vs_baseline: List[Dict[str, Any]] = []
    obs_pressure_map: Dict[str, float] = {}
    for obs in sensor_info["latest_readings"]:
        nid = obs["node_or_link_id"]
        obs_p = float(obs["value"])
        obs_pressure_map[nid] = obs_p
        base_p = (
            float(base_junc_summary[nid]["avg"])
            if nid in base_junc_summary
            else float(nom_pressures.get(nid, 0.0))
        )
        delta_p = round(obs_p - base_p, 2)
        sensor_vs_baseline.append({
            "node_id": nid,
            "observed_value": obs_p,
            "unit": obs["unit"],
            "baseline_pressure_m": round(base_p, 2),
            "deviation_m": delta_p,
            "anomaly_flag": (delta_p <= -2.0) and obs.get("unit") == "m",
            "source": obs["source"],
            "timestamp": obs["timestamp"],
        })

    # Optional candidate localisation ONLY when live anomaly evidence exists (no burst auto-injection!)
    localisation_candidates_from_sensors: List[Dict[str, Any]] = []
    abnormal_obs_drops = [s for s in sensor_vs_baseline if s["anomaly_flag"]]
    if abnormal_obs_drops and len(obs_pressure_map) >= 2 and complaint.category == "leakage_burst":
        try:
            loc = engine_instance.run_candidate_localisation(observed_pressures=obs_pressure_map, top_k=3)
            localisation_candidates_from_sensors = loc.get("top_candidates", [])
        except Exception:
            pass

    # Build category-specific diagnostic summary without overclaiming
    limitation_reasons = []
    if not sensor_info["sensor_data_available"]:
        limitation_reasons.append(sensor_info["limitation_notice"])
    if not baseline_res:
        limitation_reasons.append("Full 24h baseline simulation has not been run yet; displaying instantaneous EPANET nominal pressures.")

    low_baseline_nodes = [
        j["node_id"] for j in top_junctions if (j.get("baseline_pressure_m") is not None and j["baseline_pressure_m"] < 15.0)
    ]

    if complaint.category == "leakage_burst":
        if abnormal_obs_drops:
            diag = (
                f"Live/uploaded sensor readings show pressure drops at {[a['node_id'] for a in abnormal_obs_drops]} "
                f"within the hydraulic corridor of {[p['pipe_id'] for p in top_pipes[:3]]}. "
                f"These pipes are SUSPECTED candidates requiring operator verification or field inspection — do not assume the nearest pipe is leaking without verification."
            )
        else:
            diag = (
                f"No live sensor pressure drop confirmed near ({lat:.5f}, {lon:.5f}). "
                f"Topologically connected candidate pipes in this hydraulic zone include {[p['pipe_id'] for p in top_pipes[:4]]} "
                f"(status: Suspected / Awaiting Field Inspection)."
            )
    elif complaint.category in ("low_pressure", "no_water", "intermittent_supply"):
        if abnormal_obs_drops:
            diag = (
                f"Observed sensor pressures are below baseline at {[a['node_id'] for a in abnormal_obs_drops]} "
                f"(max deviation {min(a['deviation_m'] for a in abnormal_obs_drops):.2f} m), supporting the citizen's supply/pressure report."
            )
        elif low_baseline_nodes:
            diag = (
                f"Simulated EPANET nominal/baseline pressures at candidate junctions {low_baseline_nodes} are already low (< 15.0 m), "
                f"consistent with reported low pressure / intermittent supply. Live SCADA confirmation is unavailable."
            )
        else:
            diag = (
                f"Baseline hydraulic simulation shows normal nominal head near {[j['node_id'] for j in top_junctions[:3]]}; "
                f"if no live sensor reading is present, localized service valve throttling or local branch obstruction is suspected."
            )
    elif complaint.category == "water_quality":
        diag = (
            f"Discoloured / quality complaint mapped to hydraulic supply paths from {[sp['source'] for sp in supply_paths[:2]]} "
            f"through junctions {[j['node_id'] for j in top_junctions[:3]]}. Water quality sensors are not active in current EPANET stream; field flushing / sampling recommended."
        )
    else:
        diag = (
            f"General water complaint mapped near junctions {[j['node_id'] for j in top_junctions[:3]]} "
            f"and candidate pipes {[p['pipe_id'] for p in top_pipes[:3]]} (requires operator verification)."
        )

    return {
        "network_loaded": True,
        "network_name": getattr(engine_instance, "active_network_file", None),
        "investigated_at": datetime.now(timezone.utc).isoformat(),
        "citizen_reported": {
            "complaint_code": complaint.complaint_code,
            "category": complaint.category,
            "category_label": COMPLAINT_CATEGORIES.get(complaint.category, {}).get("label", complaint.category),
            "latitude": lat,
            "longitude": lon,
            "address_text": complaint.address_text,
            "description": complaint.description,
            "started_at": complaint.started_at,
            "household_scope": complaint.household_scope,
            "affected_households_est": complaint.affected_households_est,
        },
        "candidate_junctions": top_junctions,
        "candidate_pipes": top_pipes,
        "relevant_valves": relevant_valves[:8],
        "nearby_pumps_and_sources": nearby_sources_pumps[:6],
        "nearby_facilities": nearby_facilities[:10],
        "hydraulic_corridor_nodes": sorted(list(corridor_nodes))[:24],
        "supply_paths": supply_paths[:4],
        "actual_sensor_readings": sensor_info,
        "sensor_vs_baseline": sensor_vs_baseline,
        "baseline_simulation": {
            "baseline_available": bool(baseline_res),
            "nominal_pressures": {j["node_id"]: j.get("baseline_pressure_m") for j in top_junctions},
            "low_baseline_nodes": low_baseline_nodes,
        },
        "sensor_localisation_candidates": localisation_candidates_from_sensors,
        "suspected_components": {
            "note": "Suspected candidates derived from real coordinates & .inp network topology; NOT confirmed until verified by telemetry or engineer inspection.",
            "top_candidate_pipes": [p["pipe_id"] for p in top_pipes[:3]],
            "top_candidate_junctions": [j["node_id"] for j in top_junctions[:3]],
            "top_relevant_valves": [v["valve_id"] for v in relevant_valves[:4]],
        },
        "operator_confirmed": complaint.operator_notes or None,
        "diagnostic_summary": diag,
        "limitation_notice": " | ".join(limitation_reasons) if limitation_reasons else None,
    }


def compute_complaint_priority(
    category: str,
    household_scope: str,
    affected_households_est: int,
    cluster_count: int,
    nearby_critical_facilities: int,
    has_hydraulic_evidence: bool,
) -> Tuple[str, float]:
    """Computes configurable dynamic priority (High / Medium / Normal) and 0-100 score."""
    cat_weight = float(COMPLAINT_CATEGORIES.get(category, COMPLAINT_CATEGORIES["other"])["base_weight"])
    hh_bonus = 18.0 if household_scope == "multiple" else 0.0
    hh_scale = min(15.0, max(0, affected_households_est - 1) * 2.5)
    cluster_bonus = min(22.0, max(0, cluster_count - 1) * 10.0)
    crit_bonus = min(15.0, nearby_critical_facilities * 5.0)
    hyd_bonus = 14.0 if has_hydraulic_evidence else 0.0

    score = round(min(100.0, cat_weight + hh_bonus + hh_scale + cluster_bonus + crit_bonus + hyd_bonus), 1)
    if score >= 62.0 or (category == "leakage_burst" and (household_scope == "multiple" or cluster_count >= 2)):
        level = "High"
    elif score >= 40.0:
        level = "Medium"
    else:
        level = "Normal"
    return level, score


def recompute_clusters_and_priority(
    db: Session,
    complaint: CitizenComplaint,
    investigation: Dict[str, Any],
    cluster_radius_m: float = 450.0,
    cluster_window_hours: float = 24.0,
) -> Optional[ComplaintCluster]:
    """
    Groups open complaints that are spatially close, temporally close, in the same/compatible
    category, or share hydraulic corridor junctions. Updates priority and common-incident alerts
    WITHOUT creating duplicate incidents or auto-declaring bursts.
    """
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(hours=cluster_window_hours)
    cat_group = COMPLAINT_CATEGORIES.get(complaint.category, {}).get("cluster_group", "other")
    comp_corridor = set(investigation.get("hydraulic_corridor_nodes") or [])
    comp_top_j = {j["node_id"] for j in (investigation.get("candidate_junctions") or [])[:2]}

    open_statuses = {"New", "Under Investigation", "Assigned", "Work in Progress", "Awaiting Verification"}
    peers = (
        db.query(CitizenComplaint)
        .filter(CitizenComplaint.status.in_(list(open_statuses)))
        .filter(CitizenComplaint.created_at >= cutoff)
        .filter(CitizenComplaint.id != complaint.id)
        .all()
    )

    matched_cluster: Optional[ComplaintCluster] = None
    matched_peers: List[CitizenComplaint] = []

    for peer in peers:
        peer_group = COMPLAINT_CATEGORIES.get(peer.category, {}).get("cluster_group", "other")
        if peer.category != complaint.category and peer_group != cat_group:
            continue
        dist = haversine_m(complaint.latitude, complaint.longitude, peer.latitude, peer.longitude)
        peer_corr: Set[str] = set()
        if peer.candidate_components_json:
            try:
                pc = json.loads(peer.candidate_components_json)
                peer_corr = set(pc.get("corridor_nodes") or []) | set(pc.get("top_junctions") or [])
            except Exception:
                pass
        hydraulic_overlap = bool((comp_top_j & peer_corr) or (comp_corridor & peer_corr and dist <= cluster_radius_m * 1.5))

        if dist <= cluster_radius_m or hydraulic_overlap:
            matched_peers.append(peer)
            if peer.cluster_id and matched_cluster is None:
                matched_cluster = db.query(ComplaintCluster).filter(ComplaintCluster.id == peer.cluster_id).first()

    total_count = 1 + len(matched_peers)
    total_households = max(1, complaint.affected_households_est or 1) + sum(
        max(1, p.affected_households_est or 1) for p in matched_peers
    )

    nearby_crit_count = len([
        f for f in (investigation.get("nearby_facilities") or [])
        if f.get("facility_type") in ("Hospital", "Clinic", "Fire Station", "Police Station", "Water Treatment Plant")
    ])
    has_hyd_ev = bool([s for s in (investigation.get("sensor_vs_baseline") or []) if s.get("anomaly_flag")]) or bool(
        (investigation.get("baseline_simulation") or {}).get("low_baseline_nodes")
    )

    prio, score = compute_complaint_priority(
        category=complaint.category,
        household_scope=complaint.household_scope,
        affected_households_est=complaint.affected_households_est or 1,
        cluster_count=total_count,
        nearby_critical_facilities=nearby_crit_count,
        has_hydraulic_evidence=has_hyd_ev,
    )
    complaint.priority = prio
    complaint.priority_score = score

    if total_count >= 2:
        if matched_cluster is None:
            matched_cluster = ComplaintCluster(
                cluster_code=f"CLU-{int(now.timestamp()) % 100000}-{secrets.randbelow(900) + 100}",
                network_id=complaint.network_id,
                category=complaint.category,
                center_lat=complaint.latitude,
                center_lon=complaint.longitude,
                complaint_count=total_count,
                affected_households_total=total_households,
                hydraulic_zone_nodes_json=json.dumps(sorted(list(comp_corridor))[:20]),
                common_incident_alert=True,
                alert_message=(
                    f"Possible Common Incident: {total_count} clustered {COMPLAINT_CATEGORIES.get(complaint.category, {}).get('label', complaint.category)} "
                    f"complaints (~{total_households} households) in shared zone. Operator hydraulic verification recommended (burst not yet confirmed)."
                ),
                priority=prio,
                first_report_at=min(
                    [
                        (p.created_at.replace(tzinfo=timezone.utc) if p.created_at.tzinfo is None else p.created_at.astimezone(timezone.utc))
                        for p in matched_peers if p.created_at
                    ] + [now]
                ),
                last_report_at=now,
            )
            db.add(matched_cluster)
            db.flush()
        else:
            all_members = matched_peers + [complaint]
            matched_cluster.center_lat = round(sum(m.latitude for m in all_members) / len(all_members), 6)
            matched_cluster.center_lon = round(sum(m.longitude for m in all_members) / len(all_members), 6)
            matched_cluster.complaint_count = total_count
            matched_cluster.affected_households_total = total_households
            matched_cluster.common_incident_alert = True
            matched_cluster.priority = "High" if (prio == "High" or matched_cluster.priority == "High") else prio
            matched_cluster.last_report_at = now
            matched_cluster.alert_message = (
                f"Possible Common Incident: {total_count} clustered {COMPLAINT_CATEGORIES.get(complaint.category, {}).get('label', complaint.category)} "
                f"reports (~{total_households} households) sharing hydraulic zone. Requires operator verification."
            )

        complaint.cluster_id = matched_cluster.id
        if matched_cluster.linked_incident_id and not complaint.incident_id:
            complaint.incident_id = matched_cluster.linked_incident_id

        for peer in matched_peers:
            peer.cluster_id = matched_cluster.id
            if matched_cluster.linked_incident_id and not peer.incident_id:
                peer.incident_id = matched_cluster.linked_incident_id
            # Elevate peer priority when cluster grows
            p_prio, p_score = compute_complaint_priority(
                category=peer.category,
                household_scope=peer.household_scope,
                affected_households_est=peer.affected_households_est or 1,
                cluster_count=total_count,
                nearby_critical_facilities=nearby_crit_count,
                has_hydraulic_evidence=has_hyd_ev,
            )
            peer.priority = p_prio
            peer.priority_score = max(peer.priority_score or 0.0, p_score)

    return matched_cluster


def serialize_complaint_admin(
    db: Session,
    c: CitizenComplaint,
    include_investigation: bool = True,
) -> Dict[str, Any]:
    cluster = db.query(ComplaintCluster).filter(ComplaintCluster.id == c.cluster_id).first() if c.cluster_id else None
    eng = db.query(Engineer).filter(Engineer.id == c.assigned_engineer_id).first() if c.assigned_engineer_id else None
    inc = db.query(Incident).filter(Incident.id == c.incident_id).first() if c.incident_id else None
    wo = db.query(WorkOrder).filter(WorkOrder.id == c.work_order_id).first() if c.work_order_id else None
    timeline_rows = (
        db.query(ComplaintTimeline)
        .filter(ComplaintTimeline.complaint_id == c.id)
        .order_by(ComplaintTimeline.created_at.asc(), ComplaintTimeline.id.asc())
        .all()
    )
    notif_rows = (
        db.query(NotificationLog)
        .filter(NotificationLog.complaint_id == c.id)
        .order_by(NotificationLog.created_at.desc(), NotificationLog.id.desc())
        .all()
    )

    cand_comp = {}
    if c.candidate_components_json:
        try:
            cand_comp = json.loads(c.candidate_components_json)
        except Exception:
            cand_comp = {}

    inv_data = None
    nearby_complaints: List[Dict[str, Any]] = []
    if include_investigation:
        if c.investigation_json:
            try:
                inv_data = json.loads(c.investigation_json)
            except Exception:
                inv_data = None
        for peer in db.query(CitizenComplaint).filter(CitizenComplaint.id != c.id).all():
            d_m = haversine_m(c.latitude, c.longitude, peer.latitude, peer.longitude)
            if d_m <= 750.0:
                nearby_complaints.append({
                    "id": peer.id,
                    "complaint_code": peer.complaint_code,
                    "category": peer.category,
                    "category_label": COMPLAINT_CATEGORIES.get(peer.category, {}).get("label", peer.category),
                    "status": peer.status,
                    "priority": peer.priority,
                    "latitude": peer.latitude,
                    "longitude": peer.longitude,
                    "distance_m": round(d_m, 1),
                    "cluster_id": peer.cluster_id,
                    "created_at": peer.created_at.isoformat() if peer.created_at else None,
                })
        nearby_complaints.sort(key=lambda x: x["distance_m"])

    return {
        "id": c.id,
        "complaint_code": c.complaint_code,
        "category": c.category,
        "category_label": COMPLAINT_CATEGORIES.get(c.category, {}).get("label", c.category),
        "description": c.description,
        "address_text": c.address_text,
        "latitude": c.latitude,
        "longitude": c.longitude,
        "started_at": c.started_at,
        "household_scope": c.household_scope,
        "affected_households_est": c.affected_households_est,
        "contact_name": c.contact_name,
        "contact_phone": c.contact_phone,
        "contact_email": c.contact_email,
        "network_id": c.network_id,
        "status": c.status,
        "priority": c.priority,
        "priority_score": c.priority_score,
        "cluster_id": c.cluster_id,
        "cluster": {
            "id": cluster.id,
            "cluster_code": cluster.cluster_code,
            "complaint_count": cluster.complaint_count,
            "affected_households_total": cluster.affected_households_total,
            "common_incident_alert": cluster.common_incident_alert,
            "alert_message": cluster.alert_message,
            "priority": cluster.priority,
        } if cluster else None,
        "incident_id": c.incident_id,
        "incident_code": inc.incident_code if inc else None,
        "work_order_id": c.work_order_id,
        "work_order_code": wo.order_code if wo else None,
        "work_order_status": wo.status if wo else None,
        "assigned_engineer_id": c.assigned_engineer_id,
        "assigned_engineer_name": eng.name if eng else None,
        "has_photo": bool(c.photo_path),
        "photo_url": f"/api/admin/complaints/{c.id}/photo" if c.photo_path else None,
        "candidate_summary": cand_comp,
        "investigation": inv_data,
        "nearby_complaints": nearby_complaints,
        "operator_notes": c.operator_notes,
        "resolution_summary": c.resolution_summary,
        "timeline": [
            {
                "id": t.id,
                "event_type": t.event_type,
                "old_status": t.old_status,
                "new_status": t.new_status,
                "actor": t.actor,
                "note": t.note,
                "created_at": t.created_at.isoformat() if t.created_at else None,
            }
            for t in timeline_rows
        ],
        "notifications": [
            {
                "id": n.id,
                "channel": n.channel,
                "event_name": n.event_name,
                "delivery_status": n.delivery_status,
                "provider_message": n.provider_message,
                "created_at": n.created_at.isoformat() if n.created_at else None,
            }
            for n in notif_rows
        ],
        "created_at": c.created_at.isoformat() if c.created_at else None,
        "updated_at": c.updated_at.isoformat() if c.updated_at else None,
        "resolved_at": c.resolved_at.isoformat() if c.resolved_at else None,
        "closed_at": c.closed_at.isoformat() if c.closed_at else None,
    }


def serialize_complaint_public(db: Session, c: CitizenComplaint) -> Dict[str, Any]:
    """Sanitized public status view: hides internal operator topology/engineering secrets."""
    eng = db.query(Engineer).filter(Engineer.id == c.assigned_engineer_id).first() if c.assigned_engineer_id else None
    wo = db.query(WorkOrder).filter(WorkOrder.id == c.work_order_id).first() if c.work_order_id else None
    timeline_rows = (
        db.query(ComplaintTimeline)
        .filter(ComplaintTimeline.complaint_id == c.id)
        .order_by(ComplaintTimeline.created_at.asc(), ComplaintTimeline.id.asc())
        .all()
    )
    notif_rows = (
        db.query(NotificationLog)
        .filter(NotificationLog.complaint_id == c.id)
        .order_by(NotificationLog.created_at.desc(), NotificationLog.id.desc())
        .all()
    )
    return {
        "complaint_code": c.complaint_code,
        "category": c.category,
        "category_label": COMPLAINT_CATEGORIES.get(c.category, {}).get("label", c.category),
        "description": c.description,
        "address_text": c.address_text,
        "latitude": c.latitude,
        "longitude": c.longitude,
        "started_at": c.started_at,
        "household_scope": c.household_scope,
        "affected_households_est": c.affected_households_est,
        "status": c.status,
        "priority": c.priority,
        "engineer_assigned": bool(c.assigned_engineer_id),
        "assigned_engineer_first_name": eng.name.split()[0] if eng and eng.name else None,
        "work_order_status": wo.status if wo else None,
        "resolution_summary": c.resolution_summary,
        "timeline": [
            {
                "event_type": t.event_type,
                "status": t.new_status or c.status,
                "note": t.note,
                "created_at": t.created_at.isoformat() if t.created_at else None,
            }
            for t in timeline_rows
        ],
        "notifications": [
            {
                "channel": n.channel,
                "event_name": n.event_name,
                "delivery_status": n.delivery_status,
                "provider_message": n.provider_message,
                "created_at": n.created_at.isoformat() if n.created_at else None,
            }
            for n in notif_rows
        ],
        "created_at": c.created_at.isoformat() if c.created_at else None,
        "updated_at": c.updated_at.isoformat() if c.updated_at else None,
        "resolved_at": c.resolved_at.isoformat() if c.resolved_at else None,
        "closed_at": c.closed_at.isoformat() if c.closed_at else None,
    }
