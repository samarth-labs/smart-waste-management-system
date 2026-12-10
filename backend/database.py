"""SQLite database connection, schema initialization, and realistic Nashik seeding."""

import hashlib
import queue
import secrets
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any, Iterator

from backend.config import BASE_DIR, DATABASE_URL, DB_PATH

try:
    import psycopg  # type: ignore[import-not-found]
    from psycopg.rows import dict_row  # type: ignore[import-not-found]
except ImportError:
    psycopg = None  # type: ignore[assignment]
    dict_row = None  # type: ignore[assignment]


def utc_now_iso() -> str:
    """Return current UTC timestamp in ISO-8601 format (seconds precision)."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _hash_seed_password(password: str) -> str:
    """Hash password using PBKDF2-HMAC-SHA256 (matching security.hash_password)."""
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 200_000)
    return f"pbkdf2_sha256$200000${salt}${dk.hex()}"


class _HybridRow(dict):
    """Dict row that also supports integer indexing (row[0]) like sqlite3.Row and converts Decimal to float."""

    def __init__(self, mapping: dict):
        cleaned = {
            k: (float(v) if isinstance(v, Decimal) else v)
            for k, v in mapping.items()
        }
        super().__init__(cleaned)

    def __getitem__(self, key: Any) -> Any:
        if isinstance(key, int):
            return list(self.values())[key]
        return super().__getitem__(key)


class _PgCursorWrapper:
    """Compatibility wrapper making psycopg cursors behave like sqlite3 cursors."""

    def __init__(self, cur: Any, lastrowid: int | None = None):
        self._cur = cur
        self.lastrowid = lastrowid
        self.rowcount = cur.rowcount

    def fetchone(self):
        row = self._cur.fetchone()
        return _HybridRow(row) if isinstance(row, dict) else row

    def fetchall(self):
        return [_HybridRow(r) if isinstance(r, dict) else r for r in self._cur.fetchall()]


class _PgConnectionWrapper:
    """Compatibility wrapper adapting ? placeholders and RETURNING id for Supabase PostgreSQL."""

    def __init__(self, pg_conn: Any):
        self._conn = pg_conn

    def _convert_sql(self, sql: str) -> str:
        return sql.replace("?", "%s")

    def execute(self, sql: str, params: Any = ()):
        pg_sql = self._convert_sql(sql).strip()
        upper = pg_sql.upper()
        lastrowid = None
        if upper.startswith("INSERT INTO") and "RETURNING" not in upper and "ON CONFLICT" not in upper:
            if not upper.startswith("INSERT INTO SYSTEM_SETTINGS"):
                pg_sql = pg_sql.rstrip(";") + " RETURNING id"
        cur = self._conn.cursor()
        try:
            cur.execute(pg_sql, tuple(params) if not isinstance(params, tuple) else params)
        except psycopg.IntegrityError as exc:  # type: ignore[union-attr]
            raise sqlite3.IntegrityError(str(exc)) from exc
        if "RETURNING id" in pg_sql and cur.description:
            row = cur.fetchone()
            if row:
                lastrowid = row["id"] if isinstance(row, dict) else row[0]
        return _PgCursorWrapper(cur, lastrowid=lastrowid)

    def executemany(self, sql: str, seq_of_params: Any):
        pg_sql = self._convert_sql(sql)
        cur = self._conn.cursor()
        try:
            cur.executemany(pg_sql, seq_of_params)
        except psycopg.IntegrityError as exc:  # type: ignore[union-attr]
            raise sqlite3.IntegrityError(str(exc)) from exc
        return _PgCursorWrapper(cur)

    def executescript(self, sql_script: str):
        cur = self._conn.cursor()
        for stmt in sql_script.split(";"):
            s = stmt.strip()
            if s:
                cur.execute(s)
        return _PgCursorWrapper(cur)


_PG_POOL: "queue.LifoQueue[Any]" = queue.LifoQueue(maxsize=6)


def _acquire_pg_conn():
    if psycopg is None or dict_row is None:
        raise RuntimeError(
            "DATABASE_URL is set for Supabase/PostgreSQL, but 'psycopg' is not installed. Run: pip install psycopg[binary]"
        )

    while not _PG_POOL.empty():
        try:
            conn = _PG_POOL.get_nowait()
            if not conn.closed and not conn.broken:
                return conn
            try:
                conn.close()
            except Exception:
                pass
        except queue.Empty:
            break
    return psycopg.connect(DATABASE_URL, row_factory=dict_row, connect_timeout=10)


def _release_pg_conn(conn: Any) -> None:
    if conn.closed or conn.broken:
        try:
            conn.close()
        except Exception:
            pass
        return
    try:
        _PG_POOL.put_nowait(conn)
    except queue.Full:
        try:
            conn.close()
        except Exception:
            pass


@contextmanager
def get_db_connection(db_path: Path = DB_PATH) -> Iterator[Any]:
    """Yield a SQLite or pooled Supabase PostgreSQL connection depending on DATABASE_URL."""
    if DATABASE_URL:
        pg_conn = _acquire_pg_conn()
        wrapper = _PgConnectionWrapper(pg_conn)
        try:
            yield wrapper
            pg_conn.commit()
        except Exception:
            try:
                pg_conn.rollback()
            except Exception:
                pass
            raise
        finally:
            _release_pg_conn(pg_conn)
        return

    conn = sqlite3.connect(str(db_path), timeout=15.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'operator' CHECK (role IN ('admin', 'operator', 'viewer', 'citizen')),
    zone TEXT NOT NULL DEFAULT 'All Zones',
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    last_login TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS waste_bins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bin_code TEXT NOT NULL UNIQUE,
    location TEXT NOT NULL,
    zone TEXT NOT NULL,
    waste_type TEXT NOT NULL CHECK (waste_type IN ('General', 'Recyclable', 'Organic', 'Hazardous')),
    capacity_liters INTEGER NOT NULL DEFAULT 240 CHECK (capacity_liters > 0),
    fill_level INTEGER NOT NULL DEFAULT 0 CHECK (fill_level >= 0 AND fill_level <= 100),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'maintenance')),
    latitude REAL NOT NULL,
    longitude REAL NOT NULL,
    last_collected_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS vehicles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    vehicle_code TEXT NOT NULL UNIQUE,
    registration_no TEXT NOT NULL UNIQUE,
    vehicle_type TEXT NOT NULL CHECK (vehicle_type IN ('Compactor', 'Tipper', 'Mini Truck', 'Hazmat Van')),
    driver_name TEXT NOT NULL,
    driver_phone TEXT NOT NULL,
    assigned_zone TEXT NOT NULL,
    capacity_tons REAL NOT NULL DEFAULT 5.0 CHECK (capacity_tons > 0),
    status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('en_route', 'returning', 'maintenance', 'idle')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS routes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    route_code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    zone TEXT NOT NULL,
    vehicle_id INTEGER REFERENCES vehicles(id) ON DELETE SET NULL,
    scheduled_time TEXT NOT NULL,
    priority TEXT NOT NULL DEFAULT 'Standard' CHECK (priority IN ('Standard', 'High', 'Emergency')),
    estimated_distance_km REAL NOT NULL DEFAULT 10.0 CHECK (estimated_distance_km >= 0),
    stops_count INTEGER NOT NULL DEFAULT 8 CHECK (stops_count >= 0),
    status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('active', 'scheduled', 'delayed', 'completed')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS recycling_centers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    center_code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    zone TEXT NOT NULL,
    address TEXT NOT NULL,
    capacity_tons_day REAL NOT NULL DEFAULT 50.0 CHECK (capacity_tons_day > 0),
    used_tons_day REAL NOT NULL DEFAULT 0.0 CHECK (used_tons_day >= 0),
    processed_today_tons REAL NOT NULL DEFAULT 0.0 CHECK (processed_today_tons >= 0),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'warning', 'maintenance')),
    latitude REAL NOT NULL,
    longitude REAL NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS processing_plants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plant_code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    plant_type TEXT NOT NULL CHECK (plant_type IN ('Composting', 'Biomethanation', 'Waste-to-Energy', 'Sanitary Landfill', 'MRF')),
    zone TEXT NOT NULL,
    address TEXT NOT NULL,
    capacity_tons_day REAL NOT NULL DEFAULT 100.0 CHECK (capacity_tons_day > 0),
    current_load_tons REAL NOT NULL DEFAULT 0.0 CHECK (current_load_tons >= 0),
    efficiency_pct REAL NOT NULL DEFAULT 85.0 CHECK (efficiency_pct >= 0 AND efficiency_pct <= 100),
    status TEXT NOT NULL DEFAULT 'operational' CHECK (status IN ('operational', 'maintenance', 'offline')),
    latitude REAL NOT NULL,
    longitude REAL NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS collection_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    record_code TEXT NOT NULL UNIQUE,
    bin_id INTEGER REFERENCES waste_bins(id) ON DELETE SET NULL,
    route_id INTEGER REFERENCES routes(id) ON DELETE SET NULL,
    vehicle_id INTEGER REFERENCES vehicles(id) ON DELETE SET NULL,
    zone TEXT NOT NULL,
    waste_type TEXT NOT NULL CHECK (waste_type IN ('General', 'Recyclable', 'Organic', 'Hazardous', 'Other')),
    weight_tons REAL NOT NULL DEFAULT 0.0 CHECK (weight_tons >= 0),
    scheduled_at TEXT NOT NULL,
    collected_at TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'completed', 'overdue')),
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    alert_type TEXT NOT NULL CHECK (alert_type IN ('critical', 'warning', 'info')),
    rule_key TEXT,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    source_type TEXT NOT NULL DEFAULT 'system',
    source_id INTEGER,
    zone TEXT NOT NULL DEFAULT 'All Zones',
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
    acknowledged_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    resolved_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_active_rule
ON alerts(rule_key)
WHERE status IN ('open', 'acknowledged') AND rule_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    alert_id INTEGER REFERENCES alerts(id) ON DELETE CASCADE,
    category TEXT NOT NULL DEFAULT 'info' CHECK (category IN ('critical', 'warning', 'info', 'success')),
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS citizen_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_code TEXT NOT NULL UNIQUE,
    citizen_name TEXT NOT NULL,
    citizen_phone TEXT NOT NULL,
    zone TEXT NOT NULL,
    location TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('Overflowing Bin', 'Missed Collection', 'Illegal Dumping', 'Damaged Bin', 'Odor / Hygiene', 'Other')),
    description TEXT NOT NULL,
    bin_id INTEGER REFERENCES waste_bins(id) ON DELETE SET NULL,
    priority TEXT NOT NULL DEFAULT 'Medium' CHECK (priority IN ('Low', 'Medium', 'High', 'Urgent')),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'rejected')),
    resolution_notes TEXT NOT NULL DEFAULT '',
    assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
    submitted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS system_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    description TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
"""


def init_schema(conn: Any) -> None:
    """Create all tables and indexes if they do not exist (SQLite or PostgreSQL), plus safe migrations."""
    if DATABASE_URL:
        exists = conn.execute("SELECT to_regclass('public.users')").fetchone()[0]
        if not exists:
            pg_schema = (BASE_DIR / "supabase_schema.sql").read_text(encoding="utf-8")
            conn.executescript(pg_schema)
        else:
            # Ensure citizen role constraint and submitted_by column exist on existing Supabase DB
            conn.execute("ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check")
            conn.execute("ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'operator', 'viewer', 'citizen'))")
            conn.execute("ALTER TABLE citizen_reports ADD COLUMN IF NOT EXISTS submitted_by BIGINT REFERENCES users(id) ON DELETE SET NULL")
    else:
        conn.executescript(SCHEMA_SQL)
        cols = [r["name"] for r in conn.execute("PRAGMA table_info(citizen_reports)").fetchall()]
        if "submitted_by" not in cols:
            conn.execute("ALTER TABLE citizen_reports ADD COLUMN submitted_by INTEGER REFERENCES users(id) ON DELETE SET NULL")
        # Rebuild users table in SQLite only if old role CHECK constraint lacks 'citizen'
        tbl_sql = conn.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").fetchone()
        if tbl_sql and "'citizen'" not in (tbl_sql[0] or ""):
            conn.execute("PRAGMA foreign_keys = OFF;")
            conn.executescript("""
                CREATE TABLE users_new (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    username TEXT NOT NULL UNIQUE,
                    full_name TEXT NOT NULL,
                    email TEXT NOT NULL UNIQUE,
                    password_hash TEXT NOT NULL,
                    role TEXT NOT NULL DEFAULT 'operator' CHECK (role IN ('admin', 'operator', 'viewer', 'citizen')),
                    zone TEXT NOT NULL DEFAULT 'All Zones',
                    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
                    last_login TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                INSERT INTO users_new SELECT * FROM users;
                DROP TABLE users;
                ALTER TABLE users_new RENAME TO users;
            """)
            conn.execute("PRAGMA foreign_keys = ON;")


def seed_initial_data(conn: Any) -> bool:
    """Populate realistic Nashik demonstration data only if the database is empty.

    Returns True if seeding was performed, False if data already existed.
    """
    existing_users = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
    if existing_users > 0:
        has_citizen = conn.execute("SELECT id FROM users WHERE username = ?", ("citizen",)).fetchone()
        if not has_citizen:
            now_iso = utc_now_iso()
            conn.execute(
                """
                INSERT INTO users (username, full_name, email, password_hash, role, zone, status, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                ("citizen", "Aarav Deshmukh", "aarav.citizen@nashik.in", _hash_seed_password("Citizen@123"), "citizen", "Panchavati", "active", now_iso, now_iso),
            )
        return False

    now = datetime.now(timezone.utc)
    now_iso = now.strftime("%Y-%m-%dT%H:%M:%SZ")

    def ago(hours: int = 0, days: int = 0, minutes: int = 0) -> str:
        return (now - timedelta(days=days, hours=hours, minutes=minutes)).strftime("%Y-%m-%dT%H:%M:%SZ")

    def ahead(hours: int = 0) -> str:
        return (now + timedelta(hours=hours)).strftime("%Y-%m-%dT%H:%M:%SZ")

    # 1. Users
    users = [
        ("admin", "NMC Operations Admin", "admin@nashiksmartwaste.gov.in", _hash_seed_password("Admin@123"), "admin", "All Zones", "active"),
        ("operator", "Rohan Kulkarni", "rohan.kulkarni@nashiksmartwaste.gov.in", _hash_seed_password("Operator@123"), "operator", "Panchavati", "active"),
        ("supervisor", "Sneha Deshmukh", "sneha.deshmukh@nashiksmartwaste.gov.in", _hash_seed_password("Operator@123"), "operator", "Satpur Industrial", "active"),
        ("auditor", "Amit Joshi", "amit.joshi@nashiksmartwaste.gov.in", _hash_seed_password("Viewer@123"), "viewer", "CIDCO", "active"),
        ("citizen", "Aarav Deshmukh", "aarav.citizen@nashik.in", _hash_seed_password("Citizen@123"), "citizen", "Panchavati", "active"),
    ]
    conn.executemany(
        """
        INSERT INTO users (username, full_name, email, password_hash, role, zone, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        [(*u, now_iso, now_iso) for u in users],
    )

    # 2. System settings
    settings = [
        ("municipality_name", "Nashik Municipal Corporation", "City authority name displayed in dashboard header"),
        ("bin_fill_critical_threshold", "85", "Fill percentage at which a critical capacity alert is generated"),
        ("bin_fill_warning_threshold", "65", "Fill percentage at which a bin is flagged as warning"),
        ("collection_overdue_hours", "4", "Hours past scheduled time before a pending collection becomes overdue"),
        ("recycling_target_pct", "78", "Annual net-zero recycling and diversion target percentage"),
        ("auto_alert_rules", "true", "Automatically evaluate bin and collection alert rules"),
    ]
    conn.executemany(
        """
        INSERT INTO system_settings (key, value, description, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
        """,
        [(k, v, d, now_iso, now_iso) for k, v, d in settings],
    )

    # 3. Waste Bins (16 realistic Nashik nodes across zones)
    bins = [
        ("WB-001", "Ramkund Ghat, Panchavati", "Panchavati", "Organic", 360, 22, "active", 19.9975, 73.7898, ago(hours=5)),
        ("WB-018", "Indira Nagar Jogging Track", "CIDCO", "General", 240, 18, "active", 20.0100, 73.7550, ago(hours=3)),
        ("WB-042", "BYK College Gate, College Road", "College Road", "Recyclable", 240, 72, "active", 20.0055, 73.7618, ago(hours=14)),
        ("WB-056", "Mumbai Naka Junction", "Mumbai Naka", "General", 360, 68, "active", 19.9900, 73.7700, ago(hours=10)),
        ("WB-073", "Sula Approach, Gangapur Road", "Gangapur Road", "Recyclable", 240, 19, "active", 20.0150, 73.8200, ago(hours=4)),
        ("WB-091", "Trimurti Chowk, CIDCO", "CIDCO", "Organic", 360, 35, "active", 19.9920, 73.8350, ago(hours=6)),
        ("WB-115", "Pathardi Phata Market", "Pathardi", "General", 240, 74, "active", 19.9680, 73.7450, ago(hours=12)),
        ("WB-134", "Deolali Camp Station Road", "Deolali", "General", 240, 14, "active", 20.0250, 73.7400, ago(hours=2)),
        ("WB-178", "Canada Corner Plaza", "College Road", "Recyclable", 240, 52, "active", 19.9980, 73.7755, ago(hours=9)),
        ("WB-201", "Shivaji Nagar Market", "Panchavati", "Organic", 360, 27, "active", 20.0080, 73.7900, ago(hours=5)),
        ("WB-215", "Bhosala Military Gate, Gangapur Road", "Gangapur Road", "General", 240, 44, "active", 20.0125, 73.7580, ago(hours=7)),
        ("WB-389", "Dwarka Circle Bus Stop", "Nashik Road", "General", 360, 48, "inactive", 19.9910, 73.7980, ago(days=2)),
        ("WB-0412", "Bitco Point, Nashik Road", "Nashik Road", "General", 360, 61, "inactive", 19.9600, 73.8150, ago(days=1)),
        ("WB-1023", "MIDC Gate 2, Satpur Industrial", "Satpur Industrial", "Hazardous", 480, 92, "active", 19.9870, 73.8100, ago(hours=20)),
        ("WB-1047", "Ambad MIDC Sector C", "Ambad", "Hazardous", 480, 88, "active", 19.9750, 73.8000, ago(hours=18)),
        ("WB-1089", "Panchavati Karanja Square", "Panchavati", "General", 360, 86, "active", 20.0030, 73.7945, ago(hours=19)),
    ]
    conn.executemany(
        """
        INSERT INTO waste_bins (
            bin_code, location, zone, waste_type, capacity_liters, fill_level,
            status, latitude, longitude, last_collected_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        [(*b, now_iso, now_iso) for b in bins],
    )

    # 4. Vehicles (10 realistic fleet vehicles)
    vehicles = [
        ("TR-01", "MH-15-SW-1001", "Compactor", "Rajesh Pawar", "+91-9823011001", "Panchavati", 8.5, "en_route"),
        ("TR-02", "MH-15-SW-1002", "Compactor", "Vikram Shinde", "+91-9823011002", "Satpur Industrial", 10.0, "en_route"),
        ("TR-03", "MH-15-SW-1003", "Tipper", "Suresh Jadhav", "+91-9823011003", "CIDCO", 6.0, "returning"),
        ("TR-04", "MH-15-SW-1004", "Mini Truck", "Mahesh More", "+91-9823011004", "College Road", 3.5, "en_route"),
        ("TR-05", "MH-15-SW-1005", "Hazmat Van", "Prakash Gaikwad", "+91-9823011005", "Ambad", 4.0, "en_route"),
        ("TR-06", "MH-15-SW-1006", "Compactor", "Nitin Patil", "+91-9823011006", "Nashik Road", 8.5, "returning"),
        ("TR-07", "MH-15-SW-1007", "Tipper", "Ganesh Bhosale", "+91-9823011007", "Gangapur Road", 6.0, "idle"),
        ("TR-08", "MH-15-SW-1008", "Compactor", "Kiran Chavan", "+91-9823011008", "Deolali", 8.0, "maintenance"),
        ("TR-09", "MH-15-SW-1009", "Mini Truck", "Deepak Sonawane", "+91-9823011009", "Pathardi", 3.5, "en_route"),
        ("TR-10", "MH-15-SW-1010", "Tipper", "Anil Ahire", "+91-9823011010", "Mumbai Naka", 6.0, "idle"),
    ]
    conn.executemany(
        """
        INSERT INTO vehicles (
            vehicle_code, registration_no, vehicle_type, driver_name, driver_phone,
            assigned_zone, capacity_tons, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        [(*v, now_iso, now_iso) for v in vehicles],
    )

    vehicle_map = {
        r["vehicle_code"]: r["id"]
        for r in conn.execute("SELECT id, vehicle_code FROM vehicles").fetchall()
    }
    bin_map = {
        r["bin_code"]: r["id"]
        for r in conn.execute("SELECT id, bin_code FROM waste_bins").fetchall()
    }

    # 5. Routes (6 routes)
    routes = [
        ("R-01", "Panchavati Loop", "Panchavati", vehicle_map["TR-01"], ahead(1), "High", 14.2, 18, "active"),
        ("R-05", "College Road Circuit", "College Road", vehicle_map["TR-04"], ahead(2), "Standard", 11.5, 14, "scheduled"),
        ("R-12", "Satpur Express", "Satpur Industrial", vehicle_map["TR-02"], ago(hours=1), "Emergency", 18.6, 22, "delayed"),
        ("R-18", "CIDCO-Gangapur Link", "CIDCO", vehicle_map["TR-03"], ahead(3), "Standard", 16.0, 16, "scheduled"),
        ("R-21", "Ambad Hazmat Run", "Ambad", vehicle_map["TR-05"], ahead(1), "High", 13.4, 10, "active"),
        ("R-24", "Nashik Road Morning", "Nashik Road", vehicle_map["TR-06"], ago(hours=4), "Standard", 15.8, 19, "completed"),
    ]
    conn.executemany(
        """
        INSERT INTO routes (
            route_code, name, zone, vehicle_id, scheduled_time, priority,
            estimated_distance_km, stops_count, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        [(*r, now_iso, now_iso) for r in routes],
    )
    route_map = {
        r["route_code"]: r["id"]
        for r in conn.execute("SELECT id, route_code FROM routes").fetchall()
    }

    # 6. Recycling Centers (6 centers)
    rc_rows = [
        ("RC-01", "Panchavati MRF", "Panchavati", "Near Adgaon Naka, Panchavati, Nashik", 85.0, 62.0, 18.4, "active", 19.9990, 73.8120),
        ("RC-02", "Satpur Recycling Hub", "Satpur Industrial", "Plot E-14, Satpur MIDC, Nashik", 120.0, 98.0, 31.2, "active", 19.9950, 73.7500),
        ("RC-03", "CIDCO Waste Center", "CIDCO", "Uttam Nagar Sector 4, CIDCO, Nashik", 60.0, 52.0, 12.8, "warning", 19.9720, 73.7650),
        ("RC-04", "Ambad Dry Waste Hub", "Ambad", "MIDC Sector B, Ambad, Nashik", 45.0, 22.0, 6.1, "active", 19.9690, 73.7760),
        ("RC-05", "Deolali Eco-Center", "Deolali", "Station Road East, Deolali, Nashik", 75.0, 64.0, 16.9, "active", 19.9480, 73.8300),
        ("RC-06", "Nashik Road Depot", "Nashik Road", "Jail Road, Nashik Road, Nashik", 40.0, 0.0, 0.0, "maintenance", 19.9560, 73.8390),
    ]
    conn.executemany(
        """
        INSERT INTO recycling_centers (
            center_code, name, zone, address, capacity_tons_day, used_tons_day,
            processed_today_tons, status, latitude, longitude, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        [(*r, now_iso, now_iso) for r in rc_rows],
    )

    # 7. Processing Plants (4 plants)
    plants = [
        ("PP-01", "Khat Prakalp Composting Plant", "Composting", "Pathardi", "Pathardi Shivar Waste Complex, Nashik", 250.0, 205.0, 91.5, "operational", 19.9520, 73.7520),
        ("PP-02", "Ambad Biomethanation Unit", "Biomethanation", "Ambad", "MIDC Phase II, Ambad, Nashik", 120.0, 94.0, 88.0, "operational", 19.9640, 73.7840),
        ("PP-03", "Satpur RDF & WTE Facility", "Waste-to-Energy", "Satpur Industrial", "Satpur Industrial Estate, Nashik", 150.0, 118.0, 84.5, "operational", 19.9885, 73.7420),
        ("PP-04", "Panchavati Sanitary Cell", "Sanitary Landfill", "Panchavati", "Adgaon Outskirts, Panchavati, Nashik", 180.0, 62.0, 76.0, "maintenance", 20.0210, 73.8360),
    ]
    conn.executemany(
        """
        INSERT INTO processing_plants (
            plant_code, name, plant_type, zone, address, capacity_tons_day,
            current_load_tons, efficiency_pct, status, latitude, longitude, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        [(*p, now_iso, now_iso) for p in plants],
    )

    # 8. Collection Records (multi-day history for trend chart + waste mix + today's pending/overdue)
    collections = [
        ("COL-1001", bin_map["WB-001"], route_map["R-01"], vehicle_map["TR-01"], "Panchavati", "Organic", 4.8, ago(days=6, hours=2), ago(days=6, hours=1), "completed", "Morning wet waste pickup"),
        ("COL-1002", bin_map["WB-042"], route_map["R-05"], vehicle_map["TR-04"], "College Road", "Recyclable", 3.4, ago(days=5, hours=3), ago(days=5, hours=2), "completed", "Paper and PET batch"),
        ("COL-1003", bin_map["WB-1023"], route_map["R-12"], vehicle_map["TR-02"], "Satpur Industrial", "Hazardous", 2.9, ago(days=4, hours=4), ago(days=4, hours=3), "completed", "Industrial containment pickup"),
        ("COL-1004", bin_map["WB-091"], route_map["R-18"], vehicle_map["TR-03"], "CIDCO", "Organic", 5.6, ago(days=3, hours=2), ago(days=3, hours=1), "completed", "Market organic load"),
        ("COL-1005", bin_map["WB-073"], route_map["R-18"], vehicle_map["TR-07"], "Gangapur Road", "Recyclable", 4.1, ago(days=2, hours=5), ago(days=2, hours=4), "completed", "Dry recyclable run"),
        ("COL-1006", bin_map["WB-134"], route_map["R-24"], vehicle_map["TR-06"], "Deolali", "General", 6.2, ago(days=1, hours=4), ago(days=1, hours=3), "completed", "Cantonment main collection"),
        ("COL-1007", bin_map["WB-201"], route_map["R-01"], vehicle_map["TR-01"], "Panchavati", "Organic", 5.4, ago(hours=3), ago(hours=2), "completed", "Morning market sweep"),
        ("COL-1008", bin_map["WB-018"], route_map["R-18"], vehicle_map["TR-03"], "CIDCO", "General", 3.9, ago(hours=2), ago(hours=1), "completed", "Sector 2 clearance"),
        ("COL-1009", bin_map["WB-178"], route_map["R-05"], vehicle_map["TR-04"], "College Road", "Recyclable", 2.7, ago(hours=1), ago(minutes=30), "completed", "Dry waste sorting haul"),
        ("COL-1010", bin_map["WB-1023"], route_map["R-12"], vehicle_map["TR-02"], "Satpur Industrial", "Hazardous", 3.5, ago(hours=7), None, "pending", "Scheduled Satpur hazardous clearance"),
        ("COL-1011", bin_map["WB-1047"], route_map["R-21"], vehicle_map["TR-05"], "Ambad", "Hazardous", 2.8, ahead(1), None, "in_progress", "Ambad MIDC shift dispatch"),
        ("COL-1012", bin_map["WB-1089"], route_map["R-01"], vehicle_map["TR-01"], "Panchavati", "General", 4.2, ahead(2), None, "pending", "Evening Karanja pickup"),
        ("COL-1013", bin_map["WB-115"], route_map["R-24"], vehicle_map["TR-09"], "Pathardi", "Other", 1.9, ago(days=1, hours=6), ago(days=1, hours=5), "completed", "Bulk market debris"),
    ]
    conn.executemany(
        """
        INSERT INTO collection_records (
            record_code, bin_id, route_id, vehicle_id, zone, waste_type,
            weight_tons, scheduled_at, collected_at, status, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        [(*c, now_iso, now_iso) for c in collections],
    )

    # 9. Citizen Reports (5 realistic complaints)
    reports = [
        ("CMP-2001", "Prashant Deshpande", "+91-9822112233", "Panchavati", "Near Karanja Chowk", "Overflowing Bin", "Public bin near vegetable market is full since morning.", bin_map["WB-1089"], "High", "open", ""),
        ("CMP-2002", "Meera Joshi", "+91-9822445566", "College Road", "Outside BYK College", "Missed Collection", "Recyclable bin was not cleared during morning shift.", bin_map["WB-042"], "Medium", "in_progress", "Assigned to Route R-05 afternoon crew."),
        ("CMP-2003", "Sandeep Patil", "+91-9822778899", "Satpur Industrial", "MIDC Plot C-12", "Illegal Dumping", "Industrial packaging dumped alongside service road.", None, "Urgent", "open", ""),
        ("CMP-2004", "Kavita Kulkarni", "+91-9822990011", "CIDCO", "Trimurti Chowk Bus Stop", "Odor / Hygiene", "Organic bin lid requires sanitization after festival market.", bin_map["WB-091"], "Low", "resolved", "Sanitized and emptied by TR-03."),
        ("CMP-2005", "Nikhil Wagh", "+91-9822334455", "Nashik Road", "Bitco Signal East", "Damaged Bin", "Bin hinge broken and unit marked offline.", bin_map["WB-0412"], "Medium", "in_progress", "Maintenance team scheduled replacement."),
    ]
    conn.executemany(
        """
        INSERT INTO citizen_reports (
            ticket_code, citizen_name, citizen_phone, zone, location, category,
            description, bin_id, priority, status, resolution_notes, assigned_to, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        [(*r, 2, now_iso, now_iso) for r in reports],
    )

    # 10. Initial system alerts & notifications (will also be evaluated by alert_engine)
    alerts = [
        ("warning", "route_delayed:R-12", "Route R-12 Delayed", "Satpur Express route is currently flagged as delayed.", "route", route_map["R-12"], "Satpur Industrial", "open"),
        ("info", "vehicle_maint:TR-08", "TR-08 In Maintenance", "Vehicle TR-08 (Deolali) is currently in scheduled maintenance.", "vehicle", vehicle_map["TR-08"], "Deolali", "open"),
    ]
    for atype, rkey, title, desc, stype, sid, zone, st in alerts:
        cur = conn.execute(
            """
            INSERT INTO alerts (alert_type, rule_key, title, description, source_type, source_id, zone, status, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (atype, rkey, title, desc, stype, sid, zone, st, now_iso, now_iso),
        )
        conn.execute(
            """
            INSERT INTO notifications (user_id, alert_id, category, title, message, is_read, created_at, updated_at)
            VALUES (NULL, ?, ?, ?, ?, 0, ?, ?)
            """,
            (cur.lastrowid, atype, title, desc, now_iso, now_iso),
        )

    return True
