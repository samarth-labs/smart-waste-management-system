"""Collection route CRUD endpoints."""

import sqlite3
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field

from backend.database import get_db_connection, utc_now_iso
from backend.security import require_auth, require_operator_or_admin
from backend.services.alert_engine import create_notification

router = APIRouter(prefix="/api/routes", tags=["Routes"])


class RouteCreate(BaseModel):
    route_code: str = Field(..., min_length=2, max_length=32)
    name: str = Field(..., min_length=2, max_length=120)
    zone: str = Field(..., min_length=2, max_length=80)
    vehicle_id: Optional[int] = None
    scheduled_time: str = Field(..., min_length=4, max_length=40)
    priority: str = Field("Standard", pattern="^(Standard|High|Emergency)$")
    estimated_distance_km: float = Field(12.0, ge=0.1, le=500)
    stops_count: int = Field(10, ge=1, le=500)
    status: str = Field("scheduled", pattern="^(active|scheduled|delayed|completed)$")


class RouteUpdate(BaseModel):
    route_code: Optional[str] = Field(None, min_length=2, max_length=32)
    name: Optional[str] = Field(None, min_length=2, max_length=120)
    zone: Optional[str] = Field(None, min_length=2, max_length=80)
    vehicle_id: Optional[int] = None
    scheduled_time: Optional[str] = Field(None, min_length=4, max_length=40)
    priority: Optional[str] = Field(None, pattern="^(Standard|High|Emergency)$")
    estimated_distance_km: Optional[float] = Field(None, ge=0.1, le=500)
    stops_count: Optional[int] = Field(None, ge=1, le=500)
    status: Optional[str] = Field(None, pattern="^(active|scheduled|delayed|completed)$")


@router.get("")
def list_routes(
    search: str = Query(""),
    zone: str = Query(""),
    status_filter: str = Query("", alias="status"),
    _user=Depends(require_auth),
):
    clauses = []
    params = []
    if search.strip():
        q = f"%{search.strip()}%"
        clauses.append("(r.route_code LIKE ? OR r.name LIKE ? OR r.zone LIKE ?)")
        params.extend([q, q, q])
    if zone.strip():
        clauses.append("r.zone = ?")
        params.append(zone.strip())
    if status_filter.strip():
        clauses.append("r.status = ?")
        params.append(status_filter.strip())

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with get_db_connection() as conn:
        rows = conn.execute(
            f"""
            SELECT r.*, v.vehicle_code, v.driver_name
            FROM routes r
            LEFT JOIN vehicles v ON r.vehicle_id = v.id
            {where_sql}
            ORDER BY r.id DESC
            """,
            params,
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


@router.post("", status_code=status.HTTP_201_CREATED)
def create_route(payload: RouteCreate, _user=Depends(require_operator_or_admin)):
    now_iso = utc_now_iso()
    with get_db_connection() as conn:
        try:
            cur = conn.execute(
                """
                INSERT INTO routes (
                    route_code, name, zone, vehicle_id, scheduled_time, priority,
                    estimated_distance_km, stops_count, status, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    payload.route_code.strip().upper(),
                    payload.name.strip(),
                    payload.zone.strip(),
                    payload.vehicle_id,
                    payload.scheduled_time.strip(),
                    payload.priority,
                    payload.estimated_distance_km,
                    payload.stops_count,
                    payload.status,
                    now_iso,
                    now_iso,
                ),
            )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=409, detail=f"Route code conflict or invalid vehicle: {exc}")

        create_notification(
            conn,
            category="info",
            title=f"Route {payload.route_code.upper()} Scheduled",
            message=f"{payload.name} ({payload.zone}) scheduled with {payload.priority} priority.",
        )
        row = conn.execute(
            """
            SELECT r.*, v.vehicle_code, v.driver_name
            FROM routes r LEFT JOIN vehicles v ON r.vehicle_id = v.id
            WHERE r.id = ?
            """,
            (cur.lastrowid,),
        ).fetchone()
    return {"item": dict(row)}


@router.put("/{route_id}")
def update_route(route_id: int, payload: RouteUpdate, _user=Depends(require_operator_or_admin)):
    with get_db_connection() as conn:
        existing = conn.execute("SELECT * FROM routes WHERE id = ?", (route_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Route not found")
        updates = payload.model_dump(exclude_unset=True)
        if not updates:
            return {"item": dict(existing)}
        if "route_code" in updates:
            updates["route_code"] = updates["route_code"].strip().upper()
        updates["updated_at"] = utc_now_iso()
        set_clause = ", ".join(f"{k} = ?" for k in updates.keys())
        try:
            conn.execute(f"UPDATE routes SET {set_clause} WHERE id = ?", list(updates.values()) + [route_id])
        except sqlite3.IntegrityError:
            raise HTTPException(status_code=409, detail="Route code already exists or invalid vehicle")

        row = conn.execute(
            """
            SELECT r.*, v.vehicle_code, v.driver_name
            FROM routes r LEFT JOIN vehicles v ON r.vehicle_id = v.id
            WHERE r.id = ?
            """,
            (route_id,),
        ).fetchone()
    return {"item": dict(row)}


@router.delete("/{route_id}")
def delete_route(route_id: int, _user=Depends(require_operator_or_admin)):
    with get_db_connection() as conn:
        existing = conn.execute("SELECT id, route_code FROM routes WHERE id = ?", (route_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Route not found")
        conn.execute("DELETE FROM routes WHERE id = ?", (route_id,))
    return {"message": f"Route {existing['route_code']} deleted"}
