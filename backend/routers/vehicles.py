"""Vehicle and Fleet CRUD endpoints."""

import sqlite3
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field

from backend.database import get_db_connection, utc_now_iso
from backend.security import require_auth, require_operator_or_admin

router = APIRouter(prefix="/api/vehicles", tags=["Vehicles"])


class VehicleCreate(BaseModel):
    vehicle_code: str = Field(..., min_length=2, max_length=32)
    registration_no: str = Field(..., min_length=4, max_length=32)
    vehicle_type: str = Field("Compactor", pattern="^(Compactor|Tipper|Mini Truck|Hazmat Van)$")
    driver_name: str = Field(..., min_length=2, max_length=100)
    driver_phone: str = Field(..., min_length=7, max_length=30)
    assigned_zone: str = Field(..., min_length=2, max_length=80)
    capacity_tons: float = Field(5.0, gt=0, le=100)
    status: str = Field("idle", pattern="^(en_route|returning|maintenance|idle)$")


class VehicleUpdate(BaseModel):
    registration_no: Optional[str] = Field(None, min_length=4, max_length=32)
    vehicle_type: Optional[str] = Field(None, pattern="^(Compactor|Tipper|Mini Truck|Hazmat Van)$")
    driver_name: Optional[str] = Field(None, min_length=2, max_length=100)
    driver_phone: Optional[str] = Field(None, min_length=7, max_length=30)
    assigned_zone: Optional[str] = Field(None, min_length=2, max_length=80)
    capacity_tons: Optional[float] = Field(None, gt=0, le=100)
    status: Optional[str] = Field(None, pattern="^(en_route|returning|maintenance|idle)$")


@router.get("")
def list_vehicles(
    search: str = Query(""),
    status_filter: str = Query("", alias="status"),
    zone: str = Query(""),
    _user=Depends(require_auth),
):
    clauses = []
    params = []
    if search.strip():
        q = f"%{search.strip()}%"
        clauses.append("(vehicle_code LIKE ? OR registration_no LIKE ? OR driver_name LIKE ? OR assigned_zone LIKE ?)")
        params.extend([q, q, q, q])
    if status_filter.strip():
        clauses.append("status = ?")
        params.append(status_filter.strip())
    if zone.strip():
        clauses.append("assigned_zone = ?")
        params.append(zone.strip())

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with get_db_connection() as conn:
        rows = conn.execute(
            f"SELECT * FROM vehicles {where_sql} ORDER BY vehicle_code ASC", params
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


@router.post("", status_code=status.HTTP_201_CREATED)
def create_vehicle(payload: VehicleCreate, _user=Depends(require_operator_or_admin)):
    now_iso = utc_now_iso()
    with get_db_connection() as conn:
        try:
            cur = conn.execute(
                """
                INSERT INTO vehicles (
                    vehicle_code, registration_no, vehicle_type, driver_name,
                    driver_phone, assigned_zone, capacity_tons, status, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    payload.vehicle_code.strip().upper(),
                    payload.registration_no.strip().upper(),
                    payload.vehicle_type,
                    payload.driver_name.strip(),
                    payload.driver_phone.strip(),
                    payload.assigned_zone.strip(),
                    payload.capacity_tons,
                    payload.status,
                    now_iso,
                    now_iso,
                ),
            )
        except sqlite3.IntegrityError:
            raise HTTPException(
                status_code=409,
                detail="Vehicle code or registration number already exists",
            )
        row = conn.execute("SELECT * FROM vehicles WHERE id = ?", (cur.lastrowid,)).fetchone()
    return {"item": dict(row)}


@router.put("/{vehicle_id}")
def update_vehicle(
    vehicle_id: int,
    payload: VehicleUpdate,
    _user=Depends(require_operator_or_admin),
):
    with get_db_connection() as conn:
        existing = conn.execute("SELECT * FROM vehicles WHERE id = ?", (vehicle_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Vehicle not found")
        updates = payload.model_dump(exclude_unset=True)
        if not updates:
            return {"item": dict(existing)}
        if "registration_no" in updates:
            updates["registration_no"] = updates["registration_no"].strip().upper()
        updates["updated_at"] = utc_now_iso()
        set_clause = ", ".join(f"{k} = ?" for k in updates.keys())
        try:
            conn.execute(
                f"UPDATE vehicles SET {set_clause} WHERE id = ?",
                list(updates.values()) + [vehicle_id],
            )
        except sqlite3.IntegrityError:
            raise HTTPException(status_code=409, detail="Registration number already exists")
        row = conn.execute("SELECT * FROM vehicles WHERE id = ?", (vehicle_id,)).fetchone()
    return {"item": dict(row)}


@router.delete("/{vehicle_id}")
def delete_vehicle(vehicle_id: int, _user=Depends(require_operator_or_admin)):
    with get_db_connection() as conn:
        existing = conn.execute(
            "SELECT id, vehicle_code FROM vehicles WHERE id = ?", (vehicle_id,)
        ).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Vehicle not found")
        conn.execute("DELETE FROM vehicles WHERE id = ?", (vehicle_id,))
    return {"message": f"Vehicle {existing['vehicle_code']} deleted"}
