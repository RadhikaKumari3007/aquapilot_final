from datetime import datetime, timezone
from sqlalchemy import (
    Column,
    Integer,
    String,
    Float,
    Boolean,
    DateTime,
    ForeignKey,
    Text,
)
from sqlalchemy.orm import relationship
from backend.database import Base


class Network(Base):
    __tablename__ = "networks"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(100), nullable=False)
    filename = Column(String(255), nullable=False)
    file_path = Column(String(500), nullable=False)
    version = Column(Integer, default=1)
    is_active = Column(Boolean, default=True)
    num_junctions = Column(Integer, default=0)
    num_pipes = Column(Integer, default=0)
    num_reservoirs = Column(Integer, default=0)
    num_tanks = Column(Integer, default=0)
    num_pumps = Column(Integer, default=0)
    num_valves = Column(Integer, default=0)
    has_coordinates = Column(Boolean, default=False)
    location_name = Column(String(255), default="Vijayanagar, Mysuru, Karnataka, India")
    anchor_lat = Column(Float, default=12.333285)
    anchor_lon = Column(Float, default=76.612560)
    coord_system = Column(String(50), default="auto")
    crs_epsg = Column(Integer, nullable=True)
    transform_scale = Column(Float, nullable=True)
    transform_rotation = Column(Float, default=0.0)
    is_synthetic_network = Column(Boolean, default=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    baselines = relationship("Baseline", back_populates="network", cascade="all, delete-orphan")
    scenarios = relationship("BurstScenario", back_populates="network", cascade="all, delete-orphan")
    incidents = relationship("Incident", back_populates="network", cascade="all, delete-orphan")


class Sensor(Base):
    __tablename__ = "sensors"

    id = Column(Integer, primary_key=True, index=True)
    sensor_code = Column(String(50), unique=True, index=True, nullable=False)
    node_id = Column(String(50), nullable=False, index=True)
    sensor_type = Column(String(50), default="pressure")  # pressure or flow
    unit = Column(String(20), default="m")
    status = Column(String(30), default="active")  # active, warning, alert, inactive
    is_virtual = Column(Boolean, default=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    readings = relationship("SensorReading", back_populates="sensor", cascade="all, delete-orphan")


class SensorReading(Base):
    __tablename__ = "sensor_readings"

    id = Column(Integer, primary_key=True, index=True)
    sensor_id = Column(Integer, ForeignKey("sensors.id"), nullable=True)
    node_or_link_id = Column(String(50), nullable=False, index=True)
    timestamp = Column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)
    value = Column(Float, nullable=False)
    unit = Column(String(20), default="m")
    source = Column(String(50), default="virtual_simulation")  # virtual_simulation, csv_upload, stream
    data_quality = Column(String(30), default="good")  # good, noisy, abnormal, missing

    sensor = relationship("Sensor", back_populates="readings")


class Baseline(Base):
    __tablename__ = "baselines"

    id = Column(Integer, primary_key=True, index=True)
    network_id = Column(Integer, ForeignKey("networks.id"), nullable=False)
    name = Column(String(100), nullable=False)
    network_version = Column(Integer, default=1)
    duration_hours = Column(Float, default=24.0)
    timestep_seconds = Column(Integer, default=3600)
    status = Column(String(30), default="completed")  # running, completed, failed
    summary_data = Column(Text, nullable=True)  # JSON summary of min/max/avg pressures & flows
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    network = relationship("Network", back_populates="baselines")


class BurstScenario(Base):
    __tablename__ = "burst_scenarios"

    id = Column(Integer, primary_key=True, index=True)
    network_id = Column(Integer, ForeignKey("networks.id"), nullable=False)
    pipe_id = Column(String(50), nullable=False)
    leak_area = Column(Float, default=0.005)  # m^2
    discharge_coeff = Column(Float, default=0.75)
    start_time = Column(Float, default=0.0)
    end_time = Column(Float, default=24.0)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    network = relationship("Network", back_populates="scenarios")
    detection_results = relationship("DetectionResult", back_populates="scenario", cascade="all, delete-orphan")
    candidates = relationship("LocalisationCandidate", back_populates="scenario", cascade="all, delete-orphan")
    decision_results = relationship("DecisionResult", back_populates="scenario", cascade="all, delete-orphan")


class DetectionResult(Base):
    __tablename__ = "detection_results"

    id = Column(Integer, primary_key=True, index=True)
    scenario_id = Column(Integer, ForeignKey("burst_scenarios.id"), nullable=False)
    status = Column(String(50), default="abnormal_detected")  # normal, abnormal_detected
    severity = Column(String(30), default="medium")  # low, medium, high, critical
    detected_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    abnormal_sensors_json = Column(Text, nullable=True)  # JSON list of sensor IDs with deviations
    details_json = Column(Text, nullable=True)  # JSON with pressure drop details

    scenario = relationship("BurstScenario", back_populates="detection_results")


class LocalisationCandidate(Base):
    __tablename__ = "localisation_candidates"

    id = Column(Integer, primary_key=True, index=True)
    scenario_id = Column(Integer, ForeignKey("burst_scenarios.id"), nullable=False)
    rank = Column(Integer, nullable=False)
    pipe_id = Column(String(50), nullable=False)
    matching_error = Column(Float, nullable=False)
    confidence_score = Column(Float, nullable=True)  # Normalized score
    simulated_impact_json = Column(Text, nullable=True)

    scenario = relationship("BurstScenario", back_populates="candidates")


class CriticalFacility(Base):
    __tablename__ = "critical_facilities"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(100), nullable=False)
    facility_type = Column(String(50), nullable=False)  # Hospital, Clinic, Fire Station, School, Emergency
    connected_junction = Column(String(50), nullable=False)
    required_pressure = Column(Float, default=20.0)  # meters
    required_demand = Column(Float, default=0.0)  # m^3/s or L/s
    priority = Column(String(30), default="High")  # Critical, High, Medium
    is_verified = Column(Boolean, default=False)  # True for explicitly imported/registered connections
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))


class DecisionResult(Base):
    __tablename__ = "decision_results"

    id = Column(Integer, primary_key=True, index=True)
    scenario_id = Column(Integer, ForeignKey("burst_scenarios.id"), nullable=False)
    strategy_name = Column(String(50), nullable=False)  # Do Nothing, Nearest Valve, AquaPilot Optimised
    burst_water_loss = Column(Float, default=0.0)  # m^3
    unserved_demand = Column(Float, default=0.0)  # m^3
    affected_consumers = Column(Integer, default=0)
    pressure_impact_json = Column(Text, nullable=True)
    valves_closed_json = Column(Text, nullable=True)  # List of valve IDs closed
    facility_impact_json = Column(Text, nullable=True)  # Status of each critical facility
    feasibility = Column(Boolean, default=True)
    rejection_reason = Column(String(255), nullable=True)
    score = Column(Float, default=0.0)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    scenario = relationship("BurstScenario", back_populates="decision_results")


class Incident(Base):
    __tablename__ = "incidents"

    id = Column(Integer, primary_key=True, index=True)
    incident_code = Column(String(50), unique=True, index=True, nullable=False)
    network_id = Column(Integer, ForeignKey("networks.id"), nullable=True)
    suspected_pipe = Column(String(50), nullable=False)
    location_desc = Column(String(255), nullable=True)
    severity = Column(String(30), default="High")
    priority = Column(String(30), default="High")  # Critical, High, Medium, Low
    priority_score = Column(Float, default=75.0)
    status = Column(String(50), default="Reported")  # Reported, Acknowledged, Dispatched, Repairing, Verification, Closed
    detection_time = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    acknowledged = Column(Boolean, default=False)
    acknowledged_at = Column(DateTime, nullable=True)
    recommended_action = Column(Text, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    network = relationship("Network", back_populates="incidents")
    work_orders = relationship("WorkOrder", back_populates="incident", cascade="all, delete-orphan")
    recovery_results = relationship("RecoveryResult", back_populates="incident", cascade="all, delete-orphan")


class Engineer(Base):
    __tablename__ = "engineers"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(100), nullable=False)
    email = Column(String(100), nullable=True)
    phone = Column(String(50), nullable=True)
    status = Column(String(30), default="Available")  # Available, On Duty, Busy, Off Duty
    specialty = Column(String(100), default="Pipeline Maintenance")
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    work_orders = relationship("WorkOrder", back_populates="engineer")


class WorkOrder(Base):
    __tablename__ = "work_orders"

    id = Column(Integer, primary_key=True, index=True)
    order_code = Column(String(50), unique=True, index=True, nullable=False)
    incident_id = Column(Integer, ForeignKey("incidents.id"), nullable=False)
    engineer_id = Column(Integer, ForeignKey("engineers.id"), nullable=True)
    suspected_pipe = Column(String(50), nullable=False)
    actual_damaged_pipe = Column(String(50), nullable=True)
    priority = Column(String(30), default="High")
    status = Column(String(50), default="Assigned")  # Assigned, Accepted, En Route, On Site, Inspection, Repair In Progress, Completed, Awaiting Verification, Verified and Closed
    notes = Column(Text, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    completed_at = Column(DateTime, nullable=True)

    incident = relationship("Incident", back_populates="work_orders")
    engineer = relationship("Engineer", back_populates="work_orders")
    evidence = relationship("RepairEvidence", back_populates="work_order", cascade="all, delete-orphan")


class RepairEvidence(Base):
    __tablename__ = "repair_evidence"

    id = Column(Integer, primary_key=True, index=True)
    work_order_id = Column(Integer, ForeignKey("work_orders.id"), nullable=False)
    photo_type = Column(String(30), default="before")  # before, after, inspection
    file_path = Column(String(500), nullable=False)
    caption = Column(String(255), nullable=True)
    uploaded_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    work_order = relationship("WorkOrder", back_populates="evidence")


class RecoveryResult(Base):
    __tablename__ = "recovery_results"

    id = Column(Integer, primary_key=True, index=True)
    incident_id = Column(Integer, ForeignKey("incidents.id"), nullable=False)
    status = Column(String(50), default="Awaiting Operator Approval")  # Recovery Successful, Partial Recovery, Recovery Failed, Awaiting Data, Awaiting Operator Approval
    pressure_recovery_pct = Column(Float, default=100.0)
    demand_recovery_pct = Column(Float, default=100.0)
    facility_recovery_status = Column(String(50), default="Protected")
    operator_approved = Column(Boolean, default=False)
    operator_notes = Column(Text, nullable=True)
    verified_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    incident = relationship("Incident", back_populates="recovery_results")


class PerformanceTest(Base):
    __tablename__ = "performance_tests"

    id = Column(Integer, primary_key=True, index=True)
    test_name = Column(String(100), nullable=False)
    scenario_count = Column(Integer, default=0)
    top1_hit_rate = Column(Float, default=0.0)
    top3_hit_rate = Column(Float, default=0.0)
    false_alarm_rate = Column(Float, default=0.0)
    avg_detection_delay = Column(Float, default=0.0)
    feasible_rec_rate = Column(Float, default=0.0)
    simulation_success_rate = Column(Float, default=0.0)
    avg_computation_time = Column(Float, default=0.0)
    critical_facility_violations = Column(Integer, default=0)
    details_json = Column(Text, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
