from datetime import datetime
from typing import List, Optional, Dict, Any
from pydantic import BaseModel, Field, ConfigDict


# Health & Configuration Schemas
class HealthResponse(BaseModel):
    status: str
    app: str
    version: str
    wntr_version: str
    timestamp: datetime


class ConfigResponse(BaseModel):
    app_name: str
    debug: bool
    version: str
    wntr_version: str
    supported_units: Dict[str, str]
    default_thresholds: Dict[str, float]
    simulation_engine: str


# Network Schemas
class NetworkElementSummary(BaseModel):
    junctions: int
    pipes: int
    reservoirs: int
    tanks: int
    pumps: int
    valves: int


class NetworkResponse(BaseModel):
    id: int
    name: str
    filename: str
    version: int
    is_active: bool
    elements: NetworkElementSummary
    has_coordinates: bool
    location: Dict[str, Any] = {}
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class NetworkLocationUpdateRequest(BaseModel):
    location_name: str = "Vijayanagar, Mysuru, Karnataka, India"
    anchor_lat: float = 12.333285
    anchor_lon: float = 76.612560
    coord_mode: str = "auto"
    epsg: Optional[int] = None
    scale: Optional[float] = None
    rotation: float = 0.0


class NetworkElementsDetail(BaseModel):
    is_geo: bool = False
    is_simulated_layout: bool = True
    is_synthetic_network: bool = True
    location: Dict[str, Any] = {}
    bounds: Dict[str, Any] = {}
    junctions: List[Dict[str, Any]]
    pipes: List[Dict[str, Any]]
    reservoirs: List[Dict[str, Any]]
    tanks: List[Dict[str, Any]]
    pumps: List[Dict[str, Any]]
    valves: List[Dict[str, Any]]
    buildings: List[Dict[str, Any]] = []
    node_allocations: Dict[str, List[Dict[str, Any]]] = {}
    sensors: List[Dict[str, Any]] = []
    hydraulic_state: Dict[str, Any] = {}


class NetworkValidationResponse(BaseModel):
    is_valid: bool
    network_id: Optional[int] = None
    name: str
    elements: NetworkElementSummary
    warnings: List[str] = []
    errors: List[str] = []


# Baseline Schemas
class BaselineRunRequest(BaseModel):
    network_id: Optional[int] = None
    duration_hours: float = Field(default=24.0, ge=1.0, le=168.0)
    timestep_seconds: int = Field(default=3600, ge=60, le=7200)


class BaselineResponse(BaseModel):
    id: int
    network_id: int
    name: str
    network_version: int
    duration_hours: float
    timestep_seconds: int
    status: str
    created_at: datetime
    summary: Optional[Dict[str, Any]] = None

    model_config = ConfigDict(from_attributes=True)


# Sensor & Monitoring Schemas
class SensorCreate(BaseModel):
    sensor_code: str
    node_id: str
    sensor_type: str = "pressure"
    unit: str = "m"


class SensorResponse(BaseModel):
    id: int
    sensor_code: str
    node_id: str
    sensor_type: str
    unit: str
    status: str
    is_virtual: bool

    model_config = ConfigDict(from_attributes=True)


class SensorReadingItem(BaseModel):
    timestamp: str
    sensor_id: str
    node_id: str
    pressure: float
    unit: str = "m"
    flow: Optional[float] = None
    source: str = "virtual_simulation"
    status: str = "normal"


class MonitoringStatusResponse(BaseModel):
    is_streaming: bool
    active_sensors: int
    reading_count: int
    source_type: str
    last_update: Optional[datetime] = None


# Burst Simulation & Detection Schemas
class BurstSimulateRequest(BaseModel):
    network_id: Optional[int] = None
    pipe_id: str
    leak_area: float = Field(default=0.005, gt=0)
    discharge_coeff: float = Field(default=0.75, gt=0, le=1.0)
    start_time: float = Field(default=0.0, ge=0)
    end_time: float = Field(default=86400.0, gt=0)


class BurstScenarioResponse(BaseModel):
    scenario_id: int
    network_id: int
    pipe_id: str
    leak_area: float
    start_time: float
    end_time: float
    created_at: datetime


class DetectionRequest(BaseModel):
    scenario_id: Optional[int] = None
    threshold_pressure_drop: float = Field(default=5.0, gt=0)


class DetectionResponse(BaseModel):
    detection_id: int
    scenario_id: int
    status: str
    severity: str
    detected_at: datetime
    abnormal_sensors: List[Dict[str, Any]]
    message: str


# Localisation Schemas
class LocalisationRequest(BaseModel):
    scenario_id: Optional[int] = None
    top_k: int = Field(default=3, ge=1, le=10)


class LocalisationCandidateItem(BaseModel):
    rank: int
    pipe_id: str
    matching_error: float
    confidence_score: float
    notes: Optional[str] = None


class LocalisationResponse(BaseModel):
    scenario_id: int
    top_candidates: List[LocalisationCandidateItem]
    top_candidate: Optional[LocalisationCandidateItem] = None
    evaluated_count: int
    explanation: str


# Critical Facility Schemas
class FacilityCreate(BaseModel):
    name: str
    facility_type: str
    connected_junction: str
    required_pressure: float = 20.0
    required_demand: float = 0.0
    priority: str = "High"


class FacilityResponse(BaseModel):
    id: int
    name: str
    facility_type: str
    connected_junction: str
    required_pressure: float
    required_demand: float
    priority: str
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


# Decision Arena Schemas
class DecisionCompareRequest(BaseModel):
    scenario_id: Optional[int] = None
    candidate_pipe_id: Optional[str] = None
    leak_area: Optional[float] = Field(default=None, gt=0)
    discharge_coeff: Optional[float] = Field(default=None, gt=0, le=1.0)
    simulation_hours: float = Field(default=24.0, ge=1.0, le=168.0)
    min_facility_pressure_override: Optional[float] = Field(default=None, ge=0.0, le=100.0)
    weights: Optional[Dict[str, float]] = None


class StrategyResult(BaseModel):
    strategy_name: str
    burst_water_loss: float
    water_loss_rate_m3_h: Optional[float] = None
    total_water_lost_m3: Optional[float] = None
    unserved_demand: float
    affected_consumers: int
    affected_demand_nodes: int = 0
    protected_facilities_count: int = 0
    affected_facilities_count: int = 0
    min_critical_pressure_m: Optional[float] = None
    violation_duration_hours: float = 0.0
    pressure_impact: Dict[str, Any]
    valves_closed: List[str]
    facility_impact: List[Dict[str, Any]]
    feasibility: bool
    status_label: str = "FEASIBLE"
    optimality_status: Optional[str] = None
    simulation_succeeded: bool = True
    evaluated_combinations: int = 1
    candidate_valves_considered: List[str] = []
    rejection_reason: Optional[str] = None
    overall_score: float
    is_recommended: bool = False


class DecisionComparisonResponse(BaseModel):
    scenario_id: int
    evaluated_pipe: str
    simulation_hours: float = 24.0
    has_feasible_solution: bool = True
    strategies: List[StrategyResult]
    recommended_strategy: Optional[str] = None
    explanation: str
    comparison_highlights: List[str] = []
    validation_warnings: List[str] = []
    ai_validation: Dict[str, Any] = {}
    node_comparisons: List[Dict[str, Any]] = []


# Incident Schemas
class IncidentCreate(BaseModel):
    suspected_pipe: str
    location_desc: Optional[str] = None
    severity: str = "High"
    network_id: Optional[int] = None
    complaint_id: Optional[int] = None


class IncidentResponse(BaseModel):
    id: int
    incident_code: str
    network_id: Optional[int]
    suspected_pipe: str
    location_desc: Optional[str]
    severity: str
    priority: str
    priority_score: float
    status: str
    detection_time: datetime
    acknowledged: bool
    acknowledged_at: Optional[datetime]
    recommended_action: Optional[str]

    model_config = ConfigDict(from_attributes=True)


class IncidentUpdate(BaseModel):
    status: Optional[str] = None
    priority: Optional[str] = None
    recommended_action: Optional[str] = None


# Engineer & Work Order Schemas
class EngineerCreate(BaseModel):
    name: str
    email: Optional[str] = None
    phone: Optional[str] = None
    specialty: str = "Pipeline Maintenance"


class EngineerResponse(BaseModel):
    id: int
    name: str
    email: Optional[str]
    phone: Optional[str]
    status: str
    specialty: str

    model_config = ConfigDict(from_attributes=True)


class WorkOrderCreate(BaseModel):
    incident_id: int
    complaint_id: Optional[int] = None
    engineer_id: Optional[int] = None
    suspected_pipe: str
    location_desc: Optional[str] = None
    suspected_components: Optional[Dict[str, Any]] = None
    investigation_instructions: Optional[str] = None
    priority: str = "High"
    notes: Optional[str] = None


class WorkOrderResponse(BaseModel):
    id: int
    order_code: str
    incident_id: int
    complaint_id: Optional[int] = None
    complaint_code: Optional[str] = None
    engineer_id: Optional[int]
    engineer_name: Optional[str] = None
    suspected_pipe: str
    actual_damaged_pipe: Optional[str]
    location_desc: Optional[str] = None
    suspected_components: Optional[Dict[str, Any]] = None
    investigation_instructions: Optional[str] = None
    inspection_outcome: Optional[str] = None
    repair_action: Optional[str] = None
    evidence_count: int = 0
    priority: str
    status: str
    notes: Optional[str]
    assigned_at: Optional[datetime] = None
    created_at: datetime
    completed_at: Optional[datetime]

    model_config = ConfigDict(from_attributes=True)


class WorkOrderUpdate(BaseModel):
    status: Optional[str] = None
    actual_damaged_pipe: Optional[str] = None
    notes: Optional[str] = None
    inspection_outcome: Optional[str] = None
    repair_action: Optional[str] = None


class AssignEngineerRequest(BaseModel):
    engineer_id: int


# Recovery Schemas
class RecoveryVerifyRequest(BaseModel):
    incident_id: int
    restoration_valves: List[str] = []


class RecoveryResponse(BaseModel):
    incident_id: int
    status: str
    pressure_recovery_pct: float
    demand_recovery_pct: float
    facility_recovery_status: str
    operator_approved: bool
    notes: Optional[str] = None
    verified_at: datetime


# Performance Schemas
class PerformanceRunRequest(BaseModel):
    scenario_count: int = Field(default=5, ge=1, le=20)


class PerformanceMetricsResponse(BaseModel):
    scenario_count: int
    top1_hit_rate: float
    top3_hit_rate: float
    false_alarm_rate: float
    avg_detection_delay_hours: float
    feasible_rec_rate: float
    simulation_success_rate: float
    avg_computation_time_sec: float
    critical_facility_violations: int
    details: List[Dict[str, Any]] = []


# Authentication & Portal Schemas
class LoginRequest(BaseModel):
    portal_type: str = "authority"  # "authority" or "engineer"
    username: str
    password: str


class LoginResponse(BaseModel):
    success: bool
    portal_type: str
    message: str
    user: Dict[str, Any]
    access_token: Optional[str] = None
    token_type: str = "bearer"


# ==========================================
# Citizen Water Complaint Portal Schemas
# ==========================================
class ComplaintStatusUpdateRequest(BaseModel):
    status: str
    note: Optional[str] = None
    operator_findings: Optional[str] = None


class ComplaintAssignEngineerRequest(BaseModel):
    engineer_id: int
    investigation_instructions: Optional[str] = None
    suspected_pipe: Optional[str] = None


class ComplaintNoteRequest(BaseModel):
    note: str
    operator_findings: Optional[str] = None


class ComplaintCreateIncidentRequest(BaseModel):
    suspected_pipe: Optional[str] = None
    severity: Optional[str] = None
    notes: Optional[str] = None


class ComplaintCreateWorkOrderRequest(BaseModel):
    engineer_id: Optional[int] = None
    suspected_pipe: Optional[str] = None
    investigation_instructions: Optional[str] = None
    priority: Optional[str] = None


class ComplaintCloseRequest(BaseModel):
    resolution_summary: str
    operator_findings: Optional[str] = None
    verify_recovery: bool = False
