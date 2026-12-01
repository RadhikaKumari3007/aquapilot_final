# AquaPilot — Simulate. Compare. Decide.
### An Intelligent Hydraulic Digital Twin and Decision-Support Platform for Urban Water Distribution Networks

---

## 1. Project Overview
**AquaPilot** is a full-stack municipal water distribution incident management and digital twin platform. It addresses the critical vulnerability of urban water networks to pipeline bursts and uncoordinated valve closures. Rather than stopping at passive anomaly detection, AquaPilot provides an end-to-end operational workflow:
$$\text{Digital Twin} \longrightarrow \text{Baseline Generation} \longrightarrow \text{Sensor Monitoring} \longrightarrow \text{Burst Detection} \longrightarrow \text{Independent Localisation} \longrightarrow \text{Decision Arena} \longrightarrow \text{Facility Protection} \longrightarrow \text{Incident Prioritisation} \longrightarrow \text{Authority Notification} \longrightarrow \text{Engineer Dispatch} \longrightarrow \text{Field Repair} \longrightarrow \text{Post-Repair Verification} \longrightarrow \text{Performance Validation}$$

---

## 2. Problem Statement
Urban water networks represent complex hydraulic systems composed of pipes, junctions, pumps, tanks, and valves. When a subterranean pipeline bursts:
- Billions of liters of treated potable water are lost.
- Critical infrastructure (such as regional hospitals and fire stations) can suffer catastrophic pressure loss.
- Heuristic or reactive valve closures by field crews frequently isolate essential facilities or trigger secondary water-hammer ruptures.
- Authorities lack explainable, data-driven comparisons of isolation strategies before committing decisions.

---

## 3. Main Objectives
1. **Model Accuracy**: Ingest standard EPANET `.inp` networks and simulate pressure-driven hydraulics using EPANET and WNTR.
2. **Independent Localisation**: Uncover the likely ruptured pipeline from sensor pressure residuals without leaking ground truth.
3. **Multi-Strategy Decision Arena**: Simulate and contrast *Do Nothing*, *Nearest Valve*, and *AquaPilot Optimised Isolation*.
4. **Hard Facility Constraints**: Guarantee minimum pressure thresholds for registered hospitals and fire stations.
5. **Operational Coordination**: Connect municipal alerts, multi-incident priority ranking, manual engineer assignment, photographic evidence, and recovery verification.

---

## 4. Key Features
- **EPANET Digital Twin**: Fast parsing, validation, topological connectivity checks, and dynamic SVG/Leaflet visualization.
- **Hydraulic Baseline**: Extended-period hydraulic simulation capturing diurnal pressure and flow curves.
- **Sensor Replay & CSV Ingestion**: Virtual sensor noise injection and strict validation for multi-timestamp field CSV logs.
- **Anomaly Detection**: Configurable threshold rules identifying abnormal pressure drops across downstream sensor arrays.
- **Candidate-Based Localisation**: Residual sum-of-squares calculation ($\sum (P_{\text{obs}} - P_{\text{sim}})^2$) independently ranking candidate pipes.
- **Decision Arena**: Side-by-side comparison of unserved demand, water loss rate, valves closed, and critical-facility impact.
- **Incident Prioritization Engine**: Transparent multi-criteria scoring algorithm ($w_1 C + w_2 P + w_3 S + w_4 D + w_5 U$) with hospital auto-escalation.
- **Repair Tracking & Photographic Evidence**: End-to-end work order statuses with local photographic proof upload.
- **Hydraulic Recovery Verification**: Post-repair simulation verifying 99%+ pressure restoration before incident sign-off.
- **Empirical Validation**: Automated performance metrics calculation (Top-1, Top-3, false alarm rate, computation time).

---

## 5. Technology Stack
| Layer | Technology |
|---|---|
| **Frontend UI** | HTML5, CSS3, Vanilla JavaScript (ES6) |
| **Frontend Libraries** | Leaflet.js (GIS/Schematic), Chart.js (Dynamics) |
| **Backend API** | Python, FastAPI, Uvicorn, Pydantic V2 |
| **Hydraulic Engine** | WNTR (v1.5.0), EPANET 2.2 |
| **Topology & Math** | NetworkX, NumPy, SciPy, Pandas |
| **Database** | SQLite, SQLAlchemy 2.0 |
| **Testing** | Pytest, FastAPI TestClient, HTTPX |

---

## 6. System Architecture
```
                         USER BROWSER
                     (HTML5 / CSS3 / JS)
                              |
                     REST APIs / WebSocket
                              |
                        FASTAPI SERVER
                              |
       +----------------------+----------------------+
       |                      |                      |
       v                      v                      v
  Network Engine        Sensor Stream        Incident & Repairs
  (EPANET/WNTR)       (Virtual/CSV Feed)      (Work Orders)
       |                      |                      |
       +----------------------+----------------------+
                              |
                              v
                      HYDRAULIC ENGINE
            - Baseline & Burst Simulation
            - Candidate Residual Localisation
            - Decision Arena Strategy Evaluator
            - Recovery Verification
                              |
                              v
                       SQLITE DATABASE
```

---

## 7. Project File Structure
```
nextgen1/
│
├── backend/
│   ├── main.py              # FastAPI endpoints, CORS, WebSocket
│   ├── database.py          # SQLite connection and session maker
│   ├── models.py            # SQLAlchemy data models (15 tables)
│   ├── schemas.py           # Pydantic V2 request/response schemas
│   ├── engine.py            # WNTR hydraulic twin, detection, localisation
│   ├── requirements.txt     # Python dependencies
│   ├── .env.example         # Environment variable template
│   ├── uploads/             # Controlled upload repository (.inp, photos)
│   └── data/                # Database and sample network storage
│
├── frontend/
│   ├── index.html           # Single semantic UI containing all 8 sections
│   ├── style.css            # Water-infrastructure theme and layout
│   └── app.js               # State management, API bindings, charts, SVG
│
├── tests/
│   └── test_api.py          # Automated test suite
│
├── README.md                # Comprehensive documentation
└── .gitignore               # Ignored files
```

---

## 8. Installation and Setup

### Prerequisites
- Python 3.11+ (Python 3.14 tested with WNTR 1.5.0)
- Modern web browser (Chrome, Edge, Firefox, Safari)

### Step 1: Install Backend Dependencies
```bash
pip install -r backend/requirements.txt
```

### Step 2: Configure Environment Variables
```bash
copy backend\.env.example backend\.env   # On Windows
# cp backend/.env.example backend/.env    # On Linux/macOS
```

### Step 3: Run Database Initialization & Automated Tests
```bash
python -m pytest -v tests/test_api.py
```

### Step 4: Launch Backend API Server
```bash
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000 --reload
```
- Swagger API Docs: `http://127.0.0.1:8000/docs`
- Health Endpoint: `http://127.0.0.1:8000/api/health`

### Step 5: Launch Frontend
Open `frontend/index.html` directly in your browser or serve using VS Code Live Server / Python HTTP server:
```bash
python -m http.server 5500 --directory frontend
```
Navigate to: `http://127.0.0.1:5500`

---

## 9. End-to-End Workflow Demonstration

1. **Load Network**: Go to **Network** $\rightarrow$ Click **Load Network** with `backend/data/sample_network.inp` $\rightarrow$ View topological schematic.
2. **Generate Baseline**: Click **Run Baseline Simulation** to compute nominal pressure/flow dynamics.
3. **Monitor Network**: Go to **Monitoring** $\rightarrow$ Click **Start Live Stream** $\rightarrow$ Inspect live pressure and flow graphs.
4. **Inject Burst**: Go to **Burst Detection** $\rightarrow$ Select `Pipe P2` $\rightarrow$ Set leak area `0.005 m²` $\rightarrow$ Click **Inject Simulated Burst**.
5. **Run Localisation**: Click **Detect Abnormalities** $\rightarrow$ Click **Run Localisation** $\rightarrow$ Observe candidate ranking with residual sum-of-squares matching.
6. **Decision Arena**: Go to **Decision Arena** $\rightarrow$ Click **Compare 3 Strategies** $\rightarrow$ Review why *Strategy B (Nearest Valve)* violates Hospital pressure constraints, and approve *Strategy C (AquaPilot Optimised)*.
7. **Incident Escalation**: Go to **Incidents** $\rightarrow$ View the auto-prioritized Incident $\rightarrow$ Click **Acknowledge** $\rightarrow$ Click **Dispatch WO**.
8. **Engineer Repair**: Go to **Engineers** $\rightarrow$ View dispatched work order $\rightarrow$ Click **Mark Completed**.
9. **Recovery Verification**: Click **Run Recovery Simulation** $\rightarrow$ Verify 99%+ pressure restoration.
10. **Performance Validation**: Go to **Performance** $\rightarrow$ Click **Run Automated Test Scenarios** $\rightarrow$ Review empirical Top-1, Top-3, and simulation success rates.

---

## 10. Sample Sensor CSV Format
```csv
timestamp,sensor_id,node_id,pressure,unit
2026-11-28T10:00:00,S1,J1,35.2,m
2026-11-28T10:01:00,S2,J2,32.4,m
2026-11-28T10:02:00,S3,J3,28.1,m
```

---

## 11. Important Limitations
1. **Simulated Valves & Leaks**: The system evaluates valve closures and leaks inside hydraulic models (WNTR/EPANET). It does not operate physical municipal valves.
2. **Localisation Probabilities**: Residual matching errors represent mathematical fit between observed and simulated hydraulic profiles. They should not be considered physical sensor guarantees without field calibration.
3. **Field Dispatch**: Dispatching field engineers creates auditable database records and work orders; physical dispatch requires municipal telemetry integration.

---

## 12. Security Notes
- Input files (`.inp` and `.csv`) are validated on the backend for size, schema, and syntax before execution.
- No database credentials or secrets are exposed in JavaScript.
- Uploaded files are stored in a controlled local upload repository with sanitized identifiers.
