import os
from pathlib import Path
from sqlalchemy import create_engine
from sqlalchemy.orm import declarative_base, sessionmaker

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
UPLOADS_DIR = BASE_DIR / "uploads"

# Ensure data and uploads directories exist
DATA_DIR.mkdir(parents=True, exist_ok=True)
UPLOADS_DIR.mkdir(parents=True, exist_ok=True)

DB_PATH = DATA_DIR / "aquapilot.db"
DATABASE_URL = os.getenv("DATABASE_URL", f"sqlite:///{DB_PATH}")

engine = create_engine(
    DATABASE_URL,
    connect_args={"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {},
)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db():
    from backend import models  # noqa: F401
    Base.metadata.create_all(bind=engine)
    # Lightweight additive column migration for existing SQLite databases
    if DATABASE_URL.startswith("sqlite"):
        with engine.begin() as conn:
            existing_cols = {
                row[1]
                for row in conn.exec_driver_sql("PRAGMA table_info(networks)").fetchall()
            }
            migrations = [
                ("location_name", "TEXT DEFAULT 'Vijayanagar, Mysuru, Karnataka, India'"),
                ("anchor_lat", "REAL DEFAULT 12.333285"),
                ("anchor_lon", "REAL DEFAULT 76.612560"),
                ("coord_system", "TEXT DEFAULT 'auto'"),
                ("crs_epsg", "INTEGER"),
                ("transform_scale", "REAL"),
                ("transform_rotation", "REAL DEFAULT 0.0"),
                ("is_synthetic_network", "INTEGER DEFAULT 1"),
            ]
            for col_name, col_def in migrations:
                if col_name not in existing_cols:
                    conn.exec_driver_sql(f"ALTER TABLE networks ADD COLUMN {col_name} {col_def}")
            fac_cols = {
                row[1]
                for row in conn.exec_driver_sql("PRAGMA table_info(critical_facilities)").fetchall()
            }
            if "is_verified" not in fac_cols:
                conn.exec_driver_sql("ALTER TABLE critical_facilities ADD COLUMN is_verified INTEGER DEFAULT 0")

            wo_cols = {
                row[1]
                for row in conn.exec_driver_sql("PRAGMA table_info(work_orders)").fetchall()
            }
            wo_migrations = [
                ("complaint_id", "INTEGER"),
                ("location_desc", "TEXT"),
                ("suspected_components_json", "TEXT"),
                ("investigation_instructions", "TEXT"),
                ("inspection_outcome", "TEXT"),
                ("repair_action", "TEXT"),
                ("assigned_at", "DATETIME"),
            ]
            for col_name, col_def in wo_migrations:
                if col_name not in wo_cols:
                    conn.exec_driver_sql(f"ALTER TABLE work_orders ADD COLUMN {col_name} {col_def}")
