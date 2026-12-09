"""System Settings endpoints."""

from typing import Dict

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from backend.database import get_db_connection, utc_now_iso
from backend.security import require_admin, require_auth
from backend.services.alert_engine import evaluate_alert_rules

router = APIRouter(prefix="/api/settings", tags=["Settings"])


class SettingsUpdate(BaseModel):
    settings: Dict[str, str]


@router.get("")
def get_settings(_user=Depends(require_auth)):
    with get_db_connection() as conn:
        rows = conn.execute("SELECT key, value, description, updated_at FROM system_settings ORDER BY key").fetchall()
    return {
        "items": [dict(r) for r in rows],
        "map": {r["key"]: r["value"] for r in rows},
    }


@router.put("")
def update_settings(payload: SettingsUpdate, _admin=Depends(require_admin)):
    now_iso = utc_now_iso()
    with get_db_connection() as conn:
        for key, value in payload.settings.items():
            conn.execute(
                """
                INSERT INTO system_settings (key, value, description, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
                """,
                (str(key).strip(), str(value).strip(), "Custom system setting", now_iso, now_iso),
            )
        evaluate_alert_rules(conn)
        rows = conn.execute("SELECT key, value, description, updated_at FROM system_settings ORDER BY key").fetchall()
    return {
        "items": [dict(r) for r in rows],
        "map": {r["key"]: r["value"] for r in rows},
    }
