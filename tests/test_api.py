import pytest
from fastapi.testclient import TestClient
from backend.main import app
from backend.database import init_db, SessionLocal
from backend.engine import HydraulicEngine

client = TestClient(app)


def setup_module(module):
    """Initialize database tables before running tests."""
    init_db()


def test_health_endpoint():
    """Verify application health and WNTR version."""
    response = client.get("/api/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert data["app"] == "AquaPilot"
    assert "version" in data
    assert "wntr_version" in data
    assert "timestamp" in data


def test_config_endpoint():
    """Verify safe configuration endpoint does not expose credentials."""
    response = client.get("/api/config")
    assert response.status_code == 200
    data = response.json()
    assert data["app_name"] == "AquaPilot"
    assert "supported_units" in data
    assert "default_thresholds" in data
    assert "password" not in data
    assert "secret" not in data


def test_network_empty_state():
    """Verify behavior when no network has been uploaded."""
    response = client.get("/api/network")
    assert response.status_code == 200
    # None or active network
    assert response.json() is None or isinstance(response.json(), dict)


def test_incident_priority_formula():
    """Verify transparent priority calculation formula."""
    engine = HydraulicEngine()
    # High impact test
    level, score = engine.calculate_incident_priority(
        critical_facility_impact=1,
        affected_population=10000,
        burst_severity=0.05,
        supply_disruption=50.0,
        urgency=10.0,
    )
    assert level == "Critical"
    assert score >= 75.0

    # Low impact test
    level_low, score_low = engine.calculate_incident_priority(
        critical_facility_impact=0,
        affected_population=500,
        burst_severity=0.002,
        supply_disruption=2.0,
        urgency=1.0,
    )
    assert level_low in ["Low", "Medium"]
    assert score_low < 50.0


def test_monitoring_start_stop():
    """Verify monitoring stream toggles."""
    res_start = client.post("/api/monitoring/start")
    assert res_start.status_code == 200
    assert res_start.json()["is_streaming"] is True

    res_stop = client.post("/api/monitoring/stop")
    assert res_stop.status_code == 200
    assert res_stop.json()["is_streaming"] is False


def test_network_upload_invalid_extension():
    """Verify non-.inp files are rejected with 400 Bad Request."""
    files = {"file": ("test.txt", b"invalid data", "text/plain")}
    response = client.post("/api/network/upload", files=files)
    assert response.status_code == 400
    assert "Only EPANET .inp" in response.json()["detail"]


def test_network_upload_corrupted_inp():
    """Verify corrupted .inp files are rejected with 422 Unprocessable Entity."""
    files = {"file": ("corrupt.inp", b"[JUNCTIONS]\nInvalid syntax garbage line\n", "application/octet-stream")}
    response = client.post("/api/network/upload", files=files)
    assert response.status_code == 422
    assert "Network parsing failed" in response.json()["detail"]


def test_network_upload_valid_and_versioning():
    """Verify uploading a valid network extracts elements and handles version increments."""
    from pathlib import Path
    sample_path = Path("backend/data/sample_network.inp")
    assert sample_path.exists()

    with open(sample_path, "rb") as f:
        response = client.post("/api/network/upload", files={"file": ("sample_network.inp", f, "application/octet-stream")})
    assert response.status_code == 200
    data = response.json()
    assert data["name"] == "sample_network"
    assert data["version"] >= 1
    assert data["elements"]["junctions"] == 3
    assert data["elements"]["pipes"] == 4
    assert data["elements"]["reservoirs"] == 1
    assert data["elements"]["valves"] == 1


def test_network_elements_detail():
    """Verify retrieval of detailed network elements (pipes, junctions, valves)."""
    response = client.get("/api/network/elements")
    assert response.status_code == 200
    data = response.json()
    assert len(data["junctions"]) >= 3
    assert len(data["pipes"]) >= 4
    assert len(data["valves"]) >= 1

    # Verify junction attributes
    j1 = next((j for j in data["junctions"] if j["id"] == "J1"), None)
    assert j1 is not None
    assert "elevation" in j1
    assert "base_demand" in j1
    assert "x" in j1 and "y" in j1

    # Verify pipe attributes
    p1 = next((p for p in data["pipes"] if p["id"] == "P1"), None)
    assert p1 is not None
    assert p1["length"] == pytest.approx(500.0, rel=1e-3)
    assert p1["diameter"] == pytest.approx(0.3, rel=1e-3)
    assert p1["roughness"] == pytest.approx(100.0, rel=1e-3)


def test_network_validation():
    """Verify topological validation logic."""
    response = client.post("/api/network/validate")
    assert response.status_code == 200
    data = response.json()
    assert data["is_valid"] is True
    assert data["elements"]["junctions"] == 3
    assert data["elements"]["pipes"] == 4


def test_baseline_run_and_retrieval():
    """Verify Phase 3 extended-period baseline simulation and data extraction."""
    # Run baseline simulation
    res_run = client.post("/api/baseline/run", json={"duration_hours": 24.0, "timestep_seconds": 3600})
    assert res_run.status_code == 200
    run_data = res_run.json()
    assert run_data["status"] == "completed"
    assert run_data["duration_hours"] == 24.0
    assert run_data["summary"]["junctions_analyzed"] == 3
    assert run_data["summary"]["pipes_analyzed"] == 4
    assert run_data["summary"]["valves_analyzed"] == 1
    assert "avg_pressure" in run_data["summary"]
    assert "total_delivered_m3" in run_data["summary"]

    # Retrieve latest baseline
    res_get = client.get("/api/baseline")
    assert res_get.status_code == 200
    get_data = res_get.json()
    assert get_data["id"] == run_data["id"]
    assert get_data["network_version"] == run_data["network_version"]
    assert get_data["status"] == "completed"


def test_baseline_series_curves():
    """Verify retrieval of diurnal 24-hour time-series curves."""
    res_series = client.get("/api/baseline/series")
    assert res_series.status_code == 200
    data = res_series.json()
    assert "time_hours" in data
    assert len(data["time_hours"]) >= 24
    assert "junctions" in data
    assert "J1" in data["junctions"]
    assert len(data["junctions"]["J1"]["series"]) >= 24
    assert "demand" in data
    assert "total_delivered_m3" in data["demand"]
    assert "time_series_lps" in data["demand"]
    assert "valves" in data


def test_sensor_csv_valid_upload():
    """Verify uploading a valid multi-timestamp sensor CSV."""
    from pathlib import Path
    csv_path = Path("backend/data/sample_sensors.csv")
    assert csv_path.exists()

    with open(csv_path, "rb") as f:
        res = client.post("/api/monitoring/csv", files={"file": ("sample_sensors.csv", f, "text/csv")})
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "success"
    assert data["rows_processed"] == 12
    assert "S1" in data["unique_sensors"]
    assert len(data["preview"]) > 0


def test_sensor_csv_missing_column():
    """Verify rejection when required columns are absent."""
    bad_csv = "timestamp,sensor_id,pressure\n2026-11-28T10:00:00,S1,35.0\n"
    res = client.post("/api/monitoring/csv", files={"file": ("missing.csv", bad_csv.encode(), "text/csv")})
    assert res.status_code == 422
    assert "Missing required CSV column" in res.json()["detail"]


def test_sensor_csv_invalid_timestamp():
    """Verify rejection when timestamps cannot be parsed."""
    bad_csv = "timestamp,sensor_id,node_id,pressure,unit\nNot-A-Timestamp,S1,J1,35.0,m\n"
    res = client.post("/api/monitoring/csv", files={"file": ("invalid_ts.csv", bad_csv.encode(), "text/csv")})
    assert res.status_code == 422
    assert "Invalid timestamp format" in res.json()["detail"]


def test_sensor_csv_unsupported_unit():
    """Verify rejection when an unsupported unit is provided."""
    bad_csv = "timestamp,sensor_id,node_id,pressure,unit\n2026-11-28T10:00:00,S1,J1,35.0,gallons\n"
    res = client.post("/api/monitoring/csv", files={"file": ("bad_unit.csv", bad_csv.encode(), "text/csv")})
    assert res.status_code == 422
    assert "Unsupported unit" in res.json()["detail"]


def test_sensor_csv_unknown_node():
    """Verify rejection when a node_id does not exist in the active network."""
    bad_csv = "timestamp,sensor_id,node_id,pressure,unit\n2026-11-28T10:00:00,S1,J_DOES_NOT_EXIST_999,35.0,m\n"
    res = client.post("/api/monitoring/csv", files={"file": ("unknown_node.csv", bad_csv.encode(), "text/csv")})
    assert res.status_code == 422
    assert "Unknown node_id" in res.json()["detail"]


def test_virtual_sensor_snapshot_and_noise():
    """Verify virtual sensor snapshot produces realistic pressure within baseline range."""
    res = client.get("/api/monitoring/readings")
    assert res.status_code == 200
    data = res.json()
    assert "sensors" in data
    assert len(data["sensors"]) >= 3
    s1 = data["sensors"][0]
    assert "pressure" in s1
    assert 20.0 <= s1["pressure"] <= 55.0
    assert s1["unit"] == "m"
    assert s1["source"] == "virtual_sensor"
    assert "flow_lps" in data


def test_burst_simulation_physical():
    """Verify Phase 5 physical burst simulation using WNTR morphology."""
    res = client.post("/api/burst/simulate", json={
        "pipe_id": "P2",
        "leak_area": 0.02,
        "discharge_coeff": 0.75,
        "start_time": 0,
        "end_time": 86400,
    })
    assert res.status_code == 200
    data = res.json()
    assert data["pipe_id"] == "P2"
    assert data["leak_area"] == 0.02
    assert "scenario_id" in data


def test_anomaly_detection_post_burst():
    """Verify Phase 5 anomaly detection identifying pressure drops and flagging alerts."""
    res = client.post("/api/detection/run", json={})
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "abnormal_detected"
    assert data["severity"] in ["medium", "high", "critical"]
    assert len(data["abnormal_sensors"]) >= 1
    # Verify deviation calculation
    for s in data["abnormal_sensors"]:
        assert s["deviation_m"] >= 2.0


def test_candidate_hydraulic_localisation():
    """Verify Phase 6 independent candidate burst localisation via residual inversion."""
    res = client.post("/api/localisation/run", json={"top_k": 3})
    assert res.status_code == 200
    data = res.json()
    assert len(data["top_candidates"]) == 3
    assert data["top_candidate"] is not None
    # Verify candidates are ranked strictly by matching error ascending
    errors = [c["matching_error"] for c in data["top_candidates"]]
    assert errors == sorted(errors)
    # The top candidate should have lowest error
    assert data["top_candidate"]["pipe_id"] == data["top_candidates"][0]["pipe_id"]
    assert "Candidate Pipe" in data["explanation"]


def test_decision_strategy_comparison(monkeypatch):
    """Verify Phase 7 Decision Arena honest hydraulic evaluation on sample_network.inp (single PRV V1)."""
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    res = client.post("/api/decision/compare", json={"candidate_pipe_id": "P2"})
    assert res.status_code == 200
    data = res.json()
    assert len(data["strategies"]) == 3
    names = [s["strategy_name"] for s in data["strategies"]]
    assert any("Strategy A" in n for n in names)
    assert any("Strategy B" in n for n in names)
    assert any("Strategy C" in n for n in names)

    strat_a, strat_b, strat_c = data["strategies"]
    # Real PDD loss rate and total volume must be computed dynamically (non-zero on uncontained P2 burst)
    assert strat_a["water_loss_rate_m3_h"] > 0.0
    assert strat_a["total_water_lost_m3"] > strat_a["water_loss_rate_m3_h"]
    # Never invent fake V-ISO-* valves: sample_network.inp only contains V1
    assert all(v == "V1" for s in data["strategies"] for v in s["valves_closed"])
    # Because V1 is parallel to P2 and drops Hospital J2 below 20m, no feasible isolation exists cleanly
    assert data["has_feasible_solution"] is False
    assert strat_c["feasibility"] is False
    assert strat_c["status_label"] == "NO FEASIBLE SOLUTION"
    assert strat_c["is_recommended"] is False
    # Works cleanly without GEMINI_API_KEY
    assert data["ai_validation"]["enabled"] is False


def test_facilities_crud():
    """Verify Critical Facilities management endpoints."""
    # List facilities
    res_list = client.get("/api/facilities")
    assert res_list.status_code == 200

    # Create new facility
    res_add = client.post("/api/facilities", json={
        "name": "District Children's Hospital",
        "facility_type": "Hospital",
        "connected_junction": "J2",
        "required_pressure": 22.0,
        "priority": "Critical",
    })
    assert res_add.status_code == 200
    new_fac = res_add.json()
    assert new_fac["name"] == "District Children's Hospital"
    assert new_fac["required_pressure"] == 22.0

    # Delete facility
    res_del = client.delete(f"/api/facilities/{new_fac['id']}")
    assert res_del.status_code == 200


def test_incident_and_work_order_lifecycle():
    """Verify Phase 8 end-to-end incident, work order, and engineer lifecycle."""
    # 1. Create incident
    res_inc = client.post("/api/incidents", json={
        "suspected_pipe": "P2",
        "severity": "Critical",
        "location_desc": "Main Boulevard crossing P2",
    })
    assert res_inc.status_code == 200
    inc_data = res_inc.json()
    inc_id = inc_data["id"]
    assert inc_data["priority"] in ["High", "Critical"]

    # 2. Acknowledge incident
    res_ack = client.post(f"/api/incidents/{inc_id}/acknowledge")
    assert res_ack.status_code == 200
    assert res_ack.json()["acknowledged"] is True
    assert res_ack.json()["status"] == "Acknowledged"

    # 3. List engineers
    res_eng = client.get("/api/engineers")
    assert res_eng.status_code == 200
    engineers = res_eng.json()
    assert len(engineers) >= 1
    eng_id = engineers[0]["id"]

    # 4. Create work order
    res_wo = client.post("/api/work-orders", json={
        "incident_id": inc_id,
        "engineer_id": eng_id,
        "suspected_pipe": "P2",
        "priority": "Critical",
        "notes": "Emergency isolation and sleeve replacement required.",
    })
    assert res_wo.status_code == 200
    wo_data = res_wo.json()
    wo_id = wo_data["id"]
    assert wo_data["status"] == "Assigned"

    # 5. Update work order status to In Progress, then Completed
    res_patch = client.patch(f"/api/work-orders/{wo_id}", json={
        "status": "In Progress",
        "actual_damaged_pipe": "P2",
        "notes": "Excavation completed. Fitting replacement clamp.",
    })
    assert res_patch.status_code == 200
    assert res_patch.json()["status"] == "In Progress"

    # 6. Upload photo evidence
    fake_photo = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15c4"
    res_photo = client.post(
        f"/api/work-orders/{wo_id}/evidence",
        data={"photo_type": "post_repair", "caption": "Clamp sealed successfully."},
        files={"file": ("repair_proof.png", fake_photo, "image/png")},
    )
    assert res_photo.status_code == 200
    assert res_photo.json()["status"] == "success"

    # 7. Complete work order
    res_done = client.patch(f"/api/work-orders/{wo_id}", json={
        "status": "Completed",
        "notes": "Repair completed. Valves reopened.",
    })
    assert res_done.status_code == 200
    assert res_done.json()["status"] == "Completed"

    # 8. Verify Recovery (Phase 9)
    res_rec = client.post("/api/recovery/verify", json={"incident_id": inc_id})
    assert res_rec.status_code == 200
    rec_data = res_rec.json()
    assert rec_data["pressure_recovery_pct"] >= 98.0
    assert "Recovery Verified" in rec_data["status"]
    assert rec_data["operator_approved"] is True


def test_performance_benchmark_suite():
    """Verify Phase 9 performance benchmark running multi-scenario hydraulic validation."""
    res = client.post("/api/performance/run-tests", json={"scenario_count": 3})
    assert res.status_code == 200
    data = res.json()
    assert data["scenario_count"] == 3
    assert data["top1_hit_rate"] >= 66.0
    assert data["top3_hit_rate"] == 100.0
    assert data["false_alarm_rate"] == 0.0
    assert data["simulation_success_rate"] == 100.0
    assert data["avg_computation_time_sec"] > 0.0
    assert len(data["details"]) == 3


def test_node_building_allotment_across_networks():
    """Verify automatic allotment of Hospitals, Fire Stations, Police Stations, Storage Houses, Shops & Houses on each .inp upload."""
    from pathlib import Path
    required_types = {"Hospital", "Fire Station", "Police Station", "Storage House", "Shop", "House"}

    for fname in ["sample_network.inp", "Net3_valves.inp"]:
        net_path = Path("backend/data") / fname
        assert net_path.exists()
        with open(net_path, "rb") as f:
            up_res = client.post("/api/network/upload", files={"file": (fname, f, "application/octet-stream")})
        assert up_res.status_code == 200

        elem_res = client.get("/api/network/elements")
        assert elem_res.status_code == 200
        elems = elem_res.json()
        buildings = elems["buildings"]
        node_allocs = elems["node_allocations"]
        junction_ids = {j["id"] for j in elems["junctions"]}

        # Every junction must have connected buildings/houses
        assert set(node_allocs.keys()) == junction_ids
        for jid in junction_ids:
            assert len(node_allocs[jid]) >= 1

        # All required civic & house types must be present
        present_types = {b["building_type"] for b in buildings}
        assert required_types.issubset(present_types)

        # Facilities endpoint must reflect junctions of this network
        fac_res = client.get("/api/facilities")
        assert fac_res.status_code == 200
        facs = fac_res.json()
        assert len(facs) >= 4
        assert all(fac["connected_junction"] in junction_ids for fac in facs)

        # Decision Arena comparison must evaluate all nodes and buildings
        dec_res = client.post("/api/decision/compare", json={})
        assert dec_res.status_code == 200
        dec_data = dec_res.json()
        assert len(dec_data["node_comparisons"]) == len(junction_ids)


def test_facility_import_and_workflow_map_state():
    """Verify CSV facility import, hydraulic workflow state on elements, and state reset on new .inp upload."""
    from pathlib import Path
    sample_path = Path("backend/data/sample_network.inp")
    with open(sample_path, "rb") as f:
        up1 = client.post("/api/network/upload", files={"file": ("sample_network.inp", f, "application/octet-stream")})
    assert up1.status_code == 200

    # Import confirmed facilities via CSV
    csv_payload = "name,facility_type,connected_junction,required_pressure,priority\nSpringfield High School,School,J3,19.0,High\n"
    imp_res = client.post("/api/facilities/import", files={"file": ("facilities.csv", csv_payload.encode(), "text/csv")})
    assert imp_res.status_code == 200
    assert imp_res.json()["imported_count"] == 1

    # Simulate burst and verify map hydraulic_state updates
    burst_res = client.post("/api/burst/simulate", json={"pipe_id": "P2", "leak_area": 0.02, "discharge_coeff": 0.75})
    assert burst_res.status_code == 200
    elem_burst = client.get("/api/network/elements").json()
    assert elem_burst["hydraulic_state"]["phase"] == "burst"
    assert elem_burst["hydraulic_state"]["injected_burst_pipe"] == "P2"
    assert len(elem_burst["sensors"]) >= 3
    p2 = next(p for p in elem_burst["pipes"] if p["id"] == "P2")
    assert p2["status_label"] == "burst"
    assert p2["diameter_mm"] > 0

    # Run localisation and verify candidate pipes populate in hydraulic_state
    loc_res = client.post("/api/localisation/run", json={"top_k": 3})
    assert loc_res.status_code == 200
    elem_loc = client.get("/api/network/elements").json()
    assert elem_loc["hydraulic_state"]["phase"] == "localised"
    assert len(elem_loc["hydraulic_state"]["localisation_candidates"]) == 3

    # Upload a different .inp file -> previous burst/localisation state must reset cleanly
    net3_path = Path("backend/data/Net3_valves.inp")
    with open(net3_path, "rb") as f:
        up2 = client.post("/api/network/upload", files={"file": ("Net3_valves.inp", f, "application/octet-stream")})
    assert up2.status_code == 200
    elem_net3 = client.get("/api/network/elements").json()
    assert elem_net3["hydraulic_state"]["phase"] == "normal"
    assert elem_net3["hydraulic_state"]["injected_burst_pipe"] is None
    assert elem_net3["hydraulic_state"]["localisation_candidates"] == []


def test_vijayanagar_local_coords_anchor_and_location_switch():
    """Verify Vijayanagar demo .inp classification (local_schematic), anchor transformation, banner, and dynamic location switching."""
    from pathlib import Path
    from backend.geo import haversine_m

    vij_path = Path("backend/data/mysuru_vijayanagar_demo.inp")
    assert vij_path.exists()
    with open(vij_path, "rb") as f:
        up = client.post(
            "/api/network/upload",
            data={
                "location_name": "Vijayanagar, Mysuru, Karnataka, India",
                "anchor_lat": "12.333285",
                "anchor_lon": "76.612560",
                "coord_mode": "auto",
            },
            files={"file": ("mysuru_vijayanagar_demo.inp", f, "application/octet-stream")},
        )
    assert up.status_code == 200
    net = up.json()
    assert net["location"]["coord_classification"] == "local_schematic"
    assert net["location"]["is_synthetic_network"] is True
    assert "SIMULATED PIPELINE NETWORK" in net["location"]["network_banner"]
    assert abs(net["location"]["scale_m_per_unit"] - 1.0) < 0.05

    elems = client.get("/api/network/elements").json()
    assert elems["is_geo"] is False
    assert elems["is_synthetic_network"] is True
    j16 = next(j for j in elems["junctions"] if j["id"] == "J016")
    j17 = next(j for j in elems["junctions"] if j["id"] == "J017")
    assert 12.32 < j16["lat"] < 12.35
    assert 76.60 < j16["lon"] < 76.63
    # P002 connects J017 (500, 750) and J016 (250, 750) -> 250m ground span
    dist_m = haversine_m(j16["lat"], j16["lon"], j17["lat"], j17["lon"])
    assert 240.0 <= dist_m <= 260.0

    # Baseline and burst must work normally on the Vijayanagar model
    assert client.post("/api/baseline/run", json={}).status_code == 200
    assert client.post("/api/burst/simulate", json={"pipe_id": "P004", "leak_area": 0.01}).status_code == 200

    # Re-anchor active network to Bengaluru -> coordinates must move cleanly to Bengaluru (~12.97, 77.59)
    reloc = client.post(
        "/api/network/location",
        json={
            "location_name": "Bengaluru, Karnataka, India",
            "anchor_lat": 12.9716,
            "anchor_lon": 77.5946,
            "coord_mode": "local_schematic",
        },
    )
    assert reloc.status_code == 200
    elems_blr = client.get("/api/network/elements").json()
    j17_blr = next(j for j in elems_blr["junctions"] if j["id"] == "J017")
    assert 12.96 < j17_blr["lat"] < 12.99
    assert 77.58 < j17_blr["lon"] < 77.61


def test_vertices_utm_wgs84_and_missing_coordinate_handling():
    """Verify [VERTICES] route extraction, UTM EPSG:32643 inverse conversion, WGS84 detection, and missing coords fallback."""
    # 1. Projected UTM Zone 43N (Mysuru ~ 675360E, 1364020N) + [VERTICES]
    utm_inp = """[TITLE]
; EPSG:32643
[OPTIONS]
UNITS LPS
HEADLOSS H-W
[JUNCTIONS]
J1 90 0.01
J2 90 0.01
[RESERVOIRS]
R1 110
[PIPES]
P1 R1 J1 250 200 130 0 OPEN
P2 J1 J2 250 150 130 0 OPEN
[COORDINATES]
R1 675200 1364300
J1 675360 1364020
J2 675610 1364020
[VERTICES]
P2 675450 1364150
P2 675520 1364120
[END]
"""
    up_utm = client.post(
        "/api/network/upload",
        files={"file": ("utm_mysuru.inp", utm_inp.encode(), "application/octet-stream")},
    )
    assert up_utm.status_code == 200
    assert up_utm.json()["location"]["coord_classification"] == "projected_utm"
    assert up_utm.json()["location"]["crs_epsg"] == 32643

    elems_utm = client.get("/api/network/elements").json()
    assert elems_utm["is_geo"] is True
    p2 = next(p for p in elems_utm["pipes"] if p["id"] == "P2")
    assert p2["has_vertices"] is True
    assert len(p2["vertices"]) == 2
    assert len(p2["route_latlngs"]) == 4  # start + 2 vertices + end
    j1_utm = next(j for j in elems_utm["junctions"] if j["id"] == "J1")
    assert 12.30 < j1_utm["lat"] < 12.38
    assert 76.58 < j1_utm["lon"] < 76.66

    # 2. Native WGS84 Geographic Coordinates
    wgs_inp = """[TITLE]
; EPSG:4326
[OPTIONS]
UNITS LPS
HEADLOSS H-W
[JUNCTIONS]
J1 90 0.01
[RESERVOIRS]
R1 110
[PIPES]
P1 R1 J1 300 200 130 0 OPEN
[COORDINATES]
R1 76.612500 12.335000
J1 76.614000 12.332000
[END]
"""
    up_wgs = client.post(
        "/api/network/upload",
        files={"file": ("wgs84_net.inp", wgs_inp.encode(), "application/octet-stream")},
    )
    assert up_wgs.status_code == 200
    assert up_wgs.json()["location"]["coord_classification"] == "geographic_wgs84"
    elems_wgs = client.get("/api/network/elements").json()
    assert elems_wgs["is_geo"] is True
    assert elems_wgs["is_synthetic_network"] is False

    # 3. Missing [COORDINATES] fallback (previous network elements must also clear completely)
    no_coord_inp = """[OPTIONS]
UNITS LPS
HEADLOSS H-W
[JUNCTIONS]
A1 90 0.01
[RESERVOIRS]
SRC 110
[PIPES]
PIPE_A SRC A1 200 150 130 0 OPEN
[END]
"""
    up_none = client.post(
        "/api/network/upload",
        files={"file": ("nocoord.inp", no_coord_inp.encode(), "application/octet-stream")},
    )
    assert up_none.status_code == 200
    assert up_none.json()["location"]["coord_classification"] == "missing_or_invalid"
    elems_none = client.get("/api/network/elements").json()
    assert [j["id"] for j in elems_none["junctions"]] == ["A1"]
    assert elems_none["is_simulated_layout"] is True


def test_geo_search_fallback_and_honest_osm_matching(monkeypatch):
    """Verify geo search presets, Overpass offline graceful fallback, and that proximity never fabricates pipe links."""
    from backend import geo as geo_mod

    # Ensure offline/preset search still finds Vijayanagar, Mysuru without external dependency
    search_res = client.get("/api/geo/search", params={"q": "Vijayanagar"})
    assert search_res.status_code == 200
    items = search_res.json()["results"]
    assert any("Vijayanagar" in it["location_name"] for it in items)

    # Simulate Overpass + OSM API network failure -> /api/geo/features must degrade gracefully without blocking hydraulics
    def _fail_req(*args, **kwargs):
        raise RuntimeError("OSM lookup timeout simulated")

    geo_mod._MEM_CACHE["features"].clear()
    monkeypatch.setattr(geo_mod.httpx, "post", _fail_req)
    monkeypatch.setattr(geo_mod.httpx, "get", _fail_req)
    feat_res = client.get("/api/geo/features", params={"lat": 12.3333, "lon": 76.6126})
    assert feat_res.status_code == 200
    feat_data = feat_res.json()
    assert feat_data["provider_status"] == "unavailable"
    assert feat_data["roads"] == []
    assert feat_data["building_footprints"] == []

    # Verify conservative OSM matching never marks unrelated OSM buildings as hydraulically connected
    matched = geo_mod.match_facilities_with_osm(
        hydraulic_facilities=[{"name": "Synthetic Node Facility X", "facility_type": "Hospital", "connected_junction": "J1"}],
        osm_facilities=[{"id": "osm-1", "name": "Apollo BGS Hospital", "category": "Hospital", "lat": 12.33, "lon": 76.61}],
    )
    assert len(matched) == 1
    assert matched[0]["matched"] is False


def test_decision_optimiser_multivalve_constraints_and_gemini_review(monkeypatch):
    """
    Verify real multi-valve Decision Arena optimisation:
    - Different burst pipes pick different isolation valve subsets
    - Strategy C closes bounding [VALVES] via exhaustive/SciPy search to isolate burst completely while keeping loop supply to Hospital
    - Unfeasible mandatory pressure constraints reject all strategies honestly
    - Gemini secondary review explains backend results without altering valves or feasibility
    - Consecutive .inp upload clears previous results completely
    """
    from backend import gemini_validator

    # Looped network with flanking TCV isolation valves around two candidate segments:
    # R1 --(P_IN)--> J_FEED --(V_UP1)--> J_S1 --(P_SEG1)--> J_S2 --(V_DN1)--> J_HOSP
    #                  \---(P_BYPASS)--------------------------------------> J_HOSP
    #                  \---(V_ALT_UP)--> J_A1 --(P_SEG2)--> J_A2 --(V_ALT_DN)--> J_HOSP
    multivalve_inp = """[TITLE]
AquaPilot Multi-Valve Optimisation Test Model
[OPTIONS]
UNITS LPS
HEADLOSS H-W
[JUNCTIONS]
J_FEED 10 0.5
J_S1   10 0.2
J_S2   10 0.2
J_A1   10 0.2
J_A2   10 0.2
J_HOSP 10 1.5
[RESERVOIRS]
R1 55
[PIPES]
P_IN     R1     J_FEED 200 300 130 0 OPEN
P_BYPASS J_FEED J_HOSP 400 250 130 0 OPEN
P_SEG1   J_S1   J_S2   150 200 130 0 OPEN
P_SEG2   J_A1   J_A2   150 200 130 0 OPEN
[VALVES]
V_UP1    J_FEED J_S1   200 TCV 0.0 0.0
V_DN1    J_S2   J_HOSP 200 TCV 0.0 0.0
V_ALT_UP J_FEED J_A1   200 TCV 0.0 0.0
V_ALT_DN J_A2   J_HOSP 200 TCV 0.0 0.0
[COORDINATES]
R1       76.6100 12.3360
J_FEED   76.6120 12.3340
J_S1     76.6130 12.3350
J_S2     76.6145 12.3350
J_A1     76.6130 12.3320
J_A2     76.6145 12.3320
J_HOSP   76.6160 12.3340
[END]
"""
    up = client.post(
        "/api/network/upload",
        files={"file": ("multivalve_loop.inp", multivalve_inp.encode(), "application/octet-stream")},
    )
    assert up.status_code == 200

    # Register verified Hospital at J_HOSP requiring >= 20.0m
    fac_res = client.post("/api/facilities", json={
        "name": "Verified Mysuru District Hospital",
        "facility_type": "Hospital",
        "connected_junction": "J_HOSP",
        "required_pressure": 20.0,
        "priority": "Critical",
    })
    assert fac_res.status_code == 200

    # 1. Burst on P_SEG1 -> Strategy B (1 valve) suffers loop backfeed; Strategy C closes BOTH V_UP1 & V_DN1 -> 0 m3/h leak, OPTIMAL!
    assert client.post("/api/burst/simulate", json={"pipe_id": "P_SEG1", "leak_area": 0.015}).status_code == 200
    dec1 = client.post("/api/decision/compare", json={"candidate_pipe_id": "P_SEG1", "simulation_hours": 12.0})
    assert dec1.status_code == 200
    d1 = dec1.json()
    assert d1["evaluated_pipe"] == "P_SEG1"
    assert d1["simulation_hours"] == 12.0
    assert d1["has_feasible_solution"] is True
    s1_a, s1_b, s1_c = d1["strategies"]
    assert s1_a["water_loss_rate_m3_h"] > 50.0
    assert len(s1_b["valves_closed"]) == 1
    assert set(s1_c["valves_closed"]) == {"V_UP1", "V_DN1"}
    assert s1_c["water_loss_rate_m3_h"] <= 0.1
    assert s1_c["total_water_lost_m3"] <= 1.5
    assert s1_c["feasibility"] is True
    assert s1_c["is_recommended"] is True
    assert s1_c["optimality_status"] == "OPTIMAL"
    hosp_imp = next(f for f in s1_c["facility_impact"] if f["node_id"] == "J_HOSP")
    assert hosp_imp["compliant"] is True
    assert hosp_imp["pressure_m"] >= 20.0

    # 2. Different burst pipe P_SEG2 -> Strategy C must pick DIFFERENT bounding valves {V_ALT_UP, V_ALT_DN}
    dec2 = client.post("/api/decision/compare", json={"candidate_pipe_id": "P_SEG2", "leak_area": 0.015})
    assert dec2.status_code == 200
    d2 = dec2.json()
    assert d2["has_feasible_solution"] is True
    s2_c = next(s for s in d2["strategies"] if "Strategy C" in s["strategy_name"])
    assert set(s2_c["valves_closed"]) == {"V_ALT_UP", "V_ALT_DN"}

    # 3. Unachievable mandatory hospital pressure constraint (99m vs 55m reservoir) -> all strategies infeasible!
    dec_inf = client.post("/api/decision/compare", json={"candidate_pipe_id": "P_SEG1", "min_facility_pressure_override": 99.0})
    assert dec_inf.status_code == 200
    di = dec_inf.json()
    assert di["has_feasible_solution"] is False
    assert di["recommended_strategy"] is None
    assert all(not s["is_recommended"] for s in di["strategies"])
    assert all(not s["feasibility"] for s in di["strategies"])

    # 4. Mock Gemini secondary review -> explains backend results cleanly WITHOUT altering valves or feasibility
    class _FakeGeminiResp:
        status_code = 200
        def json(self):
            return {
                "candidates": [{
                    "content": {
                        "parts": [{
                            "text": '{"consistency_status":"CONSISTENT","validation_warnings":[],"executive_summary":"Strategy C closes V_UP1 and V_DN1 to isolate P_SEG1 with zero residual leakage while preserving J_HOSP.","valve_selection_reasoning":"V_UP1 and V_DN1 bracket P_SEG1.","alternative_comparison":"Single valve leaves loop backfeed active.","tradeoff_analysis":"Full burst containment with minimal unserved demand.","facility_protection_summary":"Verified Mysuru District Hospital stays above 20m.","recommendation_text":"Execute Strategy C."}'
                        }]
                    }
                }]
            }

    monkeypatch.setenv("GEMINI_API_KEY", "test-dummy-gemini-key")
    monkeypatch.setattr(gemini_validator.httpx, "post", lambda *a, **kw: _FakeGeminiResp())
    dec_gem = client.post("/api/decision/compare", json={"candidate_pipe_id": "P_SEG1"})
    assert dec_gem.status_code == 200
    dg = dec_gem.json()
    assert dg["ai_validation"]["enabled"] is True
    assert dg["ai_validation"]["consistency_status"] == "CONSISTENT"
    assert "V_UP1" in dg["ai_validation"]["executive_summary"]
    assert set(next(s for s in dg["strategies"] if s["is_recommended"])["valves_closed"]) == {"V_UP1", "V_DN1"}
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)

    # 5. Uploading another .inp file clears previous burst/decision/valve state completely
    from pathlib import Path
    with open(Path("backend/data/sample_network.inp"), "rb") as f:
        assert client.post("/api/network/upload", files={"file": ("sample_network.inp", f, "application/octet-stream")}).status_code == 200
    elems_reset = client.get("/api/network/elements").json()
    assert "V_UP1" not in [v["id"] for v in elems_reset["valves"]]
    assert elems_reset["hydraulic_state"]["phase"] == "normal"
    assert elems_reset["hydraulic_state"]["injected_burst_pipe"] is None


def test_mysuru_vijayanagar_p005_decision_isolation(monkeypatch):
    """Verify Pipe P005 in mysuru_vijayanagar_demo.inp achieves feasible boundary containment and Strategy B/C metrics."""
    from pathlib import Path
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    vij_path = Path("backend/data/mysuru_vijayanagar_demo.inp")
    with open(vij_path, "rb") as f:
        assert client.post(
            "/api/network/upload",
            files={"file": ("mysuru_vijayanagar_demo.inp", f, "application/octet-stream")},
        ).status_code == 200

    res = client.post("/api/decision/compare", json={"candidate_pipe_id": "P005"})
    assert res.status_code == 200
    d = res.json()
    assert d["evaluated_pipe"] == "P005"
    assert d["has_feasible_solution"] is True
    assert d["recommended_strategy"] == "Strategy C: AquaPilot Optimised Strategy"
    s_a, s_b, s_c = d["strategies"]
    assert s_a["water_loss_rate_m3_h"] > 100.0
    assert len(s_b["valves_closed"]) == 1
    assert s_b["water_loss_rate_m3_h"] < s_a["water_loss_rate_m3_h"]
    assert set(s_c["valves_closed"]) == {"P003", "P008", "P017", "P021"}
    assert s_c["water_loss_rate_m3_h"] == 0.0
    assert s_c["affected_facilities_count"] == 0
    assert s_c["feasibility"] is True
    assert s_c["is_recommended"] is True
    assert s_c["optimality_status"] == "OPTIMAL"

    # Also verify Pipe P004 (critical Police Stations sit at both endpoints J016 & J012 -> inline segment gates preserve both)
    res_p4 = client.post("/api/decision/compare", json={"candidate_pipe_id": "P004"})
    assert res_p4.status_code == 200
    d4 = res_p4.json()
    assert d4["evaluated_pipe"] == "P004"
    assert d4["has_feasible_solution"] is True
    s4_a, s4_b, s4_c = d4["strategies"]
    assert len(s4_b["valves_closed"]) == 1
    assert s4_b["water_loss_rate_m3_h"] < s4_a["water_loss_rate_m3_h"]
    assert set(s4_c["valves_closed"]) == {"P004 (J016 Gate)", "P004 (J012 Gate)"}
    assert s4_c["water_loss_rate_m3_h"] == 0.0
    assert s4_c["affected_facilities_count"] == 0
    assert s4_c["feasibility"] is True
    assert s4_c["is_recommended"] is True
    assert "P004" in s4_c["pressure_impact"]["isolated_pipes"]

    # Sole reservoir feeder P001 (R001 -> J017) disconnects entire network -> honestly NO FEASIBLE SOLUTION
    res_p1 = client.post("/api/decision/compare", json={"candidate_pipe_id": "P001"})
    assert res_p1.status_code == 200
    assert res_p1.json()["has_feasible_solution"] is False


def test_citizen_complaint_portal_and_investigation_lifecycle():
    """Verify full public citizen complaint submission, RBAC, clustering, hydraulic investigation, work order, engineer repair, tracking, and closure."""
    from pathlib import Path
    from backend.complaints import public_submit_limiter, public_track_limiter

    public_submit_limiter.reset()
    public_track_limiter.reset()

    # Clean up prior test-fixture complaints & linked clusters for deterministic re-runs
    from backend.database import SessionLocal
    from backend.models import CitizenComplaint, ComplaintCluster, Incident
    _db = SessionLocal()
    try:
        test_phones = ["+919876543210", "+919112233445", "+919900112233"]
        old_cmps = _db.query(CitizenComplaint).filter(CitizenComplaint.contact_phone.in_(test_phones)).all()
        old_clu_ids = {c.cluster_id for c in old_cmps if c.cluster_id}
        for c in old_cmps:
            c.status = "Closed"
        if old_clu_ids:
            for cl in _db.query(ComplaintCluster).filter(ComplaintCluster.id.in_(list(old_clu_ids))).all():
                if cl.linked_incident_id:
                    li = _db.query(Incident).filter(Incident.id == cl.linked_incident_id).first()
                    if li:
                        li.status = "Closed"
                cl.status = "Closed"
        _db.commit()
    finally:
        _db.close()

    # Load Vijayanagar Mysuru network & run baseline
    vij_path = Path("backend/data/mysuru_vijayanagar_demo.inp")
    with open(vij_path, "rb") as f:
        assert client.post(
            "/api/network/upload",
            data={"location_name": "Vijayanagar, Mysuru, Karnataka, India", "anchor_lat": "12.333285", "anchor_lon": "76.612560", "coord_mode": "auto"},
            files={"file": ("mysuru_vijayanagar_demo.inp", f, "application/octet-stream")},
        ).status_code == 200
    assert client.post("/api/baseline/run", json={}).status_code == 200

    # 1. Public geo context exposes anchor without internal hydraulic nodes
    pub_geo = client.get("/api/public/geo/context")
    assert pub_geo.status_code == 200
    gdata = pub_geo.json()
    assert "center_lat" in gdata and "center_lon" in gdata
    assert "pipes" not in gdata and "junctions" not in gdata

    # 2. Unauthenticated call to admin complaints must fail with 401
    assert client.get("/api/admin/complaints").status_code == 401

    # 3. Invalid photo magic bytes must be rejected (422)
    bad_photo = client.post(
        "/api/public/complaints",
        data={
            "category": "leakage_burst",
            "description": "Pipe bursting on 4th main road near corner park.",
            "latitude": "12.3335",
            "longitude": "76.6128",
            "contact_name": "Ramesh Kumar",
            "contact_phone": "+919876543210",
        },
        files={"photo": ("evil.png", b"NOT_A_REAL_PNG_FILE", "image/png")},
    )
    assert bad_photo.status_code == 422

    # 4. Citizen submits leakage complaint with valid PNG image
    valid_png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\xff\xff?\x00\x05\xfe\x02\xfe\xdc\xccY\xe7\x00\x00\x00\x00IEND\xaeB`\x82"
    sub1 = client.post(
        "/api/public/complaints",
        data={
            "category": "leakage_burst",
            "description": "Visible water gushing near kerb valve chamber outside 4th Cross.",
            "latitude": "12.333500",
            "longitude": "76.612800",
            "address_text": "4th Cross, Vijayanagar 2nd Stage",
            "household_scope": "multiple",
            "affected_households_est": "6",
            "contact_name": "Ramesh Kumar",
            "contact_phone": "+919876543210",
            "contact_email": "ramesh@example.com",
        },
        files={"photo": ("leak_photo.png", valid_png, "image/png")},
    )
    assert sub1.status_code == 200
    c1 = sub1.json()
    assert c1["complaint_code"].startswith("CMP-")
    assert len(c1["verification_code"]) == 6
    assert c1["complaint_status"] == "New"
    # Honest notification reporting: SMTP/SMS not configured -> must NOT claim 'sent'
    assert c1["notification"]["external_delivery_confirmed"] is False

    # 5. Submitting a complaint MUST NOT auto-inject a simulated burst into the network!
    elems_after = client.get("/api/network/elements").json()
    assert elems_after["hydraulic_state"]["phase"] == "normal"
    assert elems_after["hydraulic_state"]["injected_burst_pipe"] is None

    # 6. Second nearby low-pressure / no-water complaint (~40m away) -> low_pressure cluster check + nearby leak
    sub2 = client.post(
        "/api/public/complaints",
        data={
            "category": "low_pressure",
            "description": "Overhead tank not filling, very weak tap pressure since 6 AM.",
            "latitude": "12.333700",
            "longitude": "76.612950",
            "address_text": "5th Cross, Vijayanagar",
            "household_scope": "multiple",
            "affected_households_est": "4",
            "contact_name": "Anita Sharma",
            "contact_phone": "+919112233445",
        },
    )
    assert sub2.status_code == 200
    c2 = sub2.json()

    # Third nearby low-pressure complaint in same hydraulic zone -> triggers cluster alert!
    sub3 = client.post(
        "/api/public/complaints",
        data={
            "category": "low_pressure",
            "description": "Multiple homes on same street have low tap flow this morning.",
            "latitude": "12.333820",
            "longitude": "76.613050",
            "household_scope": "multiple",
            "affected_households_est": "8",
            "contact_name": "Vikram Rao",
            "contact_phone": "+919900112233",
        },
    )
    assert sub3.status_code == 200
    c3 = sub3.json()
    assert c3["cluster_alert"] is not None

    # 7. Wrong verification fails tracking; valid verification succeeds
    assert client.get("/api/public/complaints/track", params={"complaint_code": c1["complaint_code"], "verification_code": "WRONG1"}).status_code == 403
    trk_ok = client.get("/api/public/complaints/track", params={"complaint_code": c1["complaint_code"], "verification_code": c1["verification_code"]})
    assert trk_ok.status_code == 200
    assert trk_ok.json()["status"] == "New"

    # 8. Login as Authority Operator (RBAC bearer token) & Field Engineer
    auth_login = client.post("/api/auth/login", json={"portal_type": "authority", "username": "operator@aquapilot.gov", "password": "pw"}).json()
    auth_hdr = {"Authorization": f"Bearer {auth_login['access_token']}"}
    eng_login = client.post("/api/auth/login", json={"portal_type": "engineer", "username": "1", "password": "pw"}).json()
    eng_hdr = {"Authorization": f"Bearer {eng_login['access_token']}"}

    # Role restriction: Field Engineer cannot trigger admin-only /investigate
    lst = client.get("/api/admin/complaints", headers=auth_hdr)
    assert lst.status_code == 200
    ldata = lst.json()
    assert ldata["summary"]["total"] >= 3
    assert len(ldata["clusters"]) >= 1
    comp1_id = next(x["id"] for x in ldata["complaints"] if x["complaint_code"] == c1["complaint_code"])
    comp2_id = next(x["id"] for x in ldata["complaints"] if x["complaint_code"] == c2["complaint_code"])
    comp3_id = next(x["id"] for x in ldata["complaints"] if x["complaint_code"] == c3["complaint_code"])

    assert client.post(f"/api/admin/complaints/{comp1_id}/investigate", headers=eng_hdr).status_code == 403

    # 9. Authenticated photo retrieval & detail inspection
    assert client.get(f"/api/admin/complaints/{comp1_id}/photo", headers=auth_hdr).status_code == 200
    detail = client.get(f"/api/admin/complaints/{comp1_id}", headers=auth_hdr).json()
    assert len(detail["nearby_complaints"]) >= 2
    inv = detail["investigation"]
    assert inv["network_loaded"] is True
    assert len(inv["candidate_junctions"]) >= 3
    assert len(inv["candidate_pipes"]) >= 3
    assert inv["actual_sensor_readings"]["sensor_data_available"] is False
    assert "No live or CSV telemetry readings" in inv["limitation_notice"]

    # Now upload/stream live sensor readings & re-investigate -> real sensor comparison appears
    client.get("/api/monitoring/readings")
    inv_res = client.post(f"/api/admin/complaints/{comp1_id}/investigate", headers=auth_hdr)
    assert inv_res.status_code == 200
    inv_updated = inv_res.json()
    assert inv_updated["status"] == "Under Investigation"
    assert len(inv_updated["nearby_complaints"]) >= 2
    assert len(inv_updated["investigation"]["supply_paths"]) >= 1

    # 10. Cluster duplicate-incident prevention: creating incident on comp2 links comp3 to SAME incident
    inc2 = client.post(f"/api/admin/complaints/{comp2_id}/create-incident", json={}, headers=auth_hdr).json()
    assert inc2["created"] is True
    inc3 = client.post(f"/api/admin/complaints/{comp3_id}/create-incident", json={}, headers=auth_hdr).json()
    assert inc3["created"] is False
    assert inc3["incident_id"] == inc2["incident_id"]

    # 11. Operator assigns engineer & creates work order on comp1
    top_pipe = inv_updated["investigation"]["candidate_pipes"][0]["pipe_id"]
    assign_res = client.post(
        f"/api/admin/complaints/{comp1_id}/assign",
        json={"engineer_id": eng_login["user"]["id"], "suspected_pipe": top_pipe, "investigation_instructions": "Check kerb valve and clamp leak."},
        headers=auth_hdr,
    )
    assert assign_res.status_code == 200
    wo = assign_res.json()["work_order"]
    assert wo["complaint_code"] == c1["complaint_code"]
    assert assign_res.json()["complaint"]["status"] == "Assigned"

    # 12. Engineer records inspection outcome, repair photo, and marks Awaiting Verification -> Resolved
    ev_res = client.post(
        f"/api/work-orders/{wo['id']}/evidence",
        data={"photo_type": "repair", "caption": "Clamped burst main"},
        files={"file": ("after.png", valid_png, "image/png")},
    )
    assert ev_res.status_code == 200

    wo_patch = client.patch(
        f"/api/work-orders/{wo['id']}",
        json={"status": "Awaiting Verification", "inspection_outcome": "Confirmed hairline crack at joint", "repair_action": "Installed stainless repair sleeve"},
    )
    assert wo_patch.status_code == 200
    assert wo_patch.json()["evidence_count"] >= 1

    # Track public complaint via registered phone -> sees Awaiting Verification + engineer first name
    trk_mid = client.get("/api/public/complaints/track", params={"complaint_code": c1["complaint_code"], "contact": "+919876543210"})
    assert trk_mid.status_code == 200
    assert trk_mid.json()["status"] == "Awaiting Verification"
    assert trk_mid.json()["engineer_assigned"] is True

    # 13. Operator closes complaint after hydraulic recovery verification
    close_res = client.post(
        f"/api/admin/complaints/{comp1_id}/close",
        json={"resolution_summary": "Sleeve repair pressure-tested and supply normalized.", "verify_recovery": True},
        headers=auth_hdr,
    )
    assert close_res.status_code == 200
    closed_data = close_res.json()
    assert closed_data["complaint"]["status"] == "Closed"
    assert closed_data["recovery_verification"]["pressure_recovery_pct"] >= 95.0

    # Final citizen tracking reflects Closed resolution
    trk_end = client.get("/api/public/complaints/track", params={"complaint_code": c1["complaint_code"], "verification_code": c1["verification_code"]})
    assert trk_end.status_code == 200
    assert trk_end.json()["status"] == "Closed"
    assert "pressure-tested" in trk_end.json()["resolution_summary"]










