"""Recycling Centers and Waste Processing Plants CRUD endpoints."""

import sqlite3
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field

from backend.database import get_db_connection, utc_now_iso
from backend.routers.bins import ZONE_COORDS
from backend.security import require_auth, require_operator_or_admin

router = APIRouter(prefix="/api", tags=["Facilities"])


class RecyclingCenterCreate(BaseModel):
    center_code: Optional[str] = Field(None, max_length=32)
    name: str = Field(..., min_length=2, max_length=120)
    zone: str = Field(..., min_length=2, max_length=80)
    address: str = Field(..., min_length=2, max_length=200)
    capacity_tons_day: float = Field(50.0, gt=0, le=5000)
    used_tons_day: float = Field(0.0, ge=0, le=5000)
    processed_today_tons: float = Field(0.0, ge=0, le=5000)
    status: str = Field("active", pattern="^(active|warning|maintenance)$")
    latitude: Optional[float] = Field(None, ge=-90, le=90)
    longitude: Optional[float] = Field(None, ge=-180, le=180)


class RecyclingCenterUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=2, max_length=120)
    zone: Optional[str] = Field(None, min_length=2, max_length=80)
    address: Optional[str] = Field(None, min_length=2, max_length=200)
    capacity_tons_day: Optional[float] = Field(None, gt=0, le=5000)
    used_tons_day: Optional[float] = Field(None, ge=0, le=5000)
    processed_today_tons: Optional[float] = Field(None, ge=0, le=5000)
    status: Optional[str] = Field(None, pattern="^(active|warning|maintenance)$")
    latitude: Optional[float] = Field(None, ge=-90, le=90)
    longitude: Optional[float] = Field(None, ge=-180, le=180)


class ProcessingPlantCreate(BaseModel):
    plant_code: Optional[str] = Field(None, max_length=32)
    name: str = Field(..., min_length=2, max_length=120)
    plant_type: str = Field(
        "Composting",
        pattern="^(Composting|Biomethanation|Waste-to-Energy|Sanitary Landfill|MRF)$",
    )
    zone: str = Field(..., min_length=2, max_length=80)
    address: str = Field(..., min_length=2, max_length=200)
    capacity_tons_day: float = Field(100.0, gt=0, le=5000)
    current_load_tons: float = Field(0.0, ge=0, le=5000)
    efficiency_pct: float = Field(85.0, ge=0, le=100)
    status: str = Field("operational", pattern="^(operational|maintenance|offline)$")
    latitude: Optional[float] = Field(None, ge=-90, le=90)
    longitude: Optional[float] = Field(None, ge=-180, le=180)


class ProcessingPlantUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=2, max_length=120)
    plant_type: Optional[str] = Field(
        None,
        pattern="^(Composting|Biomethanation|Waste-to-Energy|Sanitary Landfill|MRF)$",
    )
    zone: Optional[str] = Field(None, min_length=2, max_length=80)
    address: Optional[str] = Field(None, min_length=2, max_length=200)
    capacity_tons_day: Optional[float] = Field(None, gt=0, le=5000)
    current_load_tons: Optional[float] = Field(None, ge=0, le=5000)
    efficiency_pct: Optional[float] = Field(None, ge=0, le=100)
    status: Optional[str] = Field(None, pattern="^(operational|maintenance|offline)$")
    latitude: Optional[float] = Field(None, ge=-90, le=90)
    longitude: Optional[float] = Field(None, ge=-180, le=180)


@router.get("/recycling-centers")
def list_recycling_centers(
    search: str = Query(""),
    zone: str = Query(""),
    status_filter: str = Query("", alias="status"),
    _user=Depends(require_auth),
):
    clauses = []
    params = []
    if search.strip():
        q = f"%{search.strip()}%"
        clauses.append("(center_code LIKE ? OR name LIKE ? OR zone LIKE ?)")
        params.extend([q, q, q])
    if zone.strip():
        clauses.append("zone = ?")
        params.append(zone.strip())
    if status_filter.strip():
        clauses.append("status = ?")
        params.append(status_filter.strip())

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with get_db_connection() as conn:
        rows = conn.execute(
            f"SELECT * FROM recycling_centers {where_sql} ORDER BY id ASC", params
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


@router.post("/recycling-centers", status_code=status.HTTP_201_CREATED)
def create_recycling_center(
    payload: RecyclingCenterCreate, _user=Depends(require_operator_or_admin)
):
    now_iso = utc_now_iso()
    default_lat, default_lng = ZONE_COORDS.get(payload.zone, (19.9975, 73.7898))
    lat = payload.latitude if payload.latitude is not None else default_lat
    lng = payload.longitude if payload.longitude is not None else default_lng

    with get_db_connection() as conn:
        code = payload.center_code.strip().upper() if payload.center_code else None
        if not code:
            max_id = conn.execute("SELECT COALESCE(MAX(id), 0) FROM recycling_centers").fetchone()[0]
            code = f"RC-{max_id + 1:02d}"
        try:
            cur = conn.execute(
                """
                INSERT INTO recycling_centers (
                    center_code, name, zone, address, capacity_tons_day, used_tons_day,
                    processed_today_tons, status, latitude, longitude, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    code,
                    payload.name.strip(),
                    payload.zone.strip(),
                    payload.address.strip(),
                    payload.capacity_tons_day,
                    payload.used_tons_day,
                    payload.processed_today_tons,
                    payload.status,
                    lat,
                    lng,
                    now_iso,
                    now_iso,
                ),
            )
        except sqlite3.IntegrityError:
            raise HTTPException(status_code=409, detail="Center code already exists")
        row = conn.execute(
            "SELECT * FROM recycling_centers WHERE id = ?", (cur.lastrowid,)
        ).fetchone()
    return {"item": dict(row)}


@router.put("/recycling-centers/{center_id}")
def update_recycling_center(
    center_id: int,
    payload: RecyclingCenterUpdate,
    _user=Depends(require_operator_or_admin),
):
    with get_db_connection() as conn:
        existing = conn.execute(
            "SELECT * FROM recycling_centers WHERE id = ?", (center_id,)
        ).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Recycling center not found")
        updates = payload.model_dump(exclude_unset=True)
        if not updates:
            return {"item": dict(existing)}
        updates["updated_at"] = utc_now_iso()
        set_clause = ", ".join(f"{k} = ?" for k in updates.keys())
        conn.execute(
            f"UPDATE recycling_centers SET {set_clause} WHERE id = ?",
            list(updates.values()) + [center_id],
        )
        row = conn.execute(
            "SELECT * FROM recycling_centers WHERE id = ?", (center_id,)
        ).fetchone()
    return {"item": dict(row)}


@router.delete("/recycling-centers/{center_id}")
def delete_recycling_center(center_id: int, _user=Depends(require_operator_or_admin)):
    with get_db_connection() as conn:
        existing = conn.execute(
            "SELECT id, center_code FROM recycling_centers WHERE id = ?", (center_id,)
        ).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Recycling center not found")
        conn.execute("DELETE FROM recycling_centers WHERE id = ?", (center_id,))
    return {"message": f"Recycling center {existing['center_code']} deleted"}


# Processing Plants
@router.get("/processing-plants")
def list_processing_plants(
    search: str = Query(""),
    zone: str = Query(""),
    status_filter: str = Query("", alias="status"),
    _user=Depends(require_auth),
):
    clauses = []
    params = []
    if search.strip():
        q = f"%{search.strip()}%"
        clauses.append("(plant_code LIKE ? OR name LIKE ? OR plant_type LIKE ? OR zone LIKE ?)")
        params.extend([q, q, q, q])
    if zone.strip():
        clauses.append("zone = ?")
        params.append(zone.strip())
    if status_filter.strip():
        clauses.append("status = ?")
        params.append(status_filter.strip())

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with get_db_connection() as conn:
        rows = conn.execute(
            f"SELECT * FROM processing_plants {where_sql} ORDER BY id ASC", params
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


@router.post("/processing-plants", status_code=status.HTTP_201_CREATED)
def create_processing_plant(
    payload: ProcessingPlantCreate, _user=Depends(require_operator_or_admin)
):
    now_iso = utc_now_iso()
    default_lat, default_lng = ZONE_COORDS.get(payload.zone, (19.9975, 73.7898))
    lat = payload.latitude if payload.latitude is not None else default_lat
    lng = payload.longitude if payload.longitude is not None else default_lng

    with get_db_connection() as conn:
        code = payload.plant_code.strip().upper() if payload.plant_code else None
        if not code:
            max_id = conn.execute("SELECT COALESCE(MAX(id), 0) FROM processing_plants").fetchone()[0]
            code = f"PP-{max_id + 1:02d}"
        try:
            cur = conn.execute(
                """
                INSERT INTO processing_plants (
                    plant_code, name, plant_type, zone, address, capacity_tons_day,
                    current_load_tons, efficiency_pct, status, latitude, longitude,
                    created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    code,
                    payload.name.strip(),
                    payload.plant_type,
                    payload.zone.strip(),
                    payload.address.strip(),
                    payload.capacity_tons_day,
                    payload.current_load_tons,
                    payload.efficiency_pct,
                    payload.status,
                    lat,
                    lng,
                    now_iso,
                    now_iso,
                ),
            )
        except sqlite3.IntegrityError:
            raise HTTPException(status_code=409, detail="Plant code already exists")
        row = conn.execute(
            "SELECT * FROM processing_plants WHERE id = ?", (cur.lastrowid,)
        ).fetchone()
    return {"item": dict(row)}


@router.put("/processing-plants/{plant_id}")
def update_processing_plant(
    plant_id: int,
    payload: ProcessingPlantUpdate,
    _user=Depends(require_operator_or_admin),
):
    with get_db_connection() as conn:
        existing = conn.execute(
            "SELECT * FROM processing_plants WHERE id = ?", (plant_id,)
        ).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Processing plant not found")
        updates = payload.model_dump(exclude_unset=True)
        if not updates:
            return {"item": dict(existing)}
        updates["updated_at"] = utc_now_iso()
        set_clause = ", ".join(f"{k} = ?" for k in updates.keys())
        conn.execute(
            f"UPDATE processing_plants SET {set_clause} WHERE id = ?",
            list(updates.values()) + [plant_id],
        )
        row = conn.execute(
            "SELECT * FROM processing_plants WHERE id = ?", (plant_id,)
        ).fetchone()
    return {"item": dict(row)}


@router.delete("/processing-plants/{plant_id}")
def delete_processing_plant(plant_id: int, _user=Depends(require_operator_or_admin)):
    with get_db_connection() as conn:
        existing = conn.execute(
            "SELECT id, plant_code FROM processing_plants WHERE id = ?", (plant_id,)
        ).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Processing plant not found")
        conn.execute("DELETE FROM processing_plants WHERE id = ?", (plant_id,))
    return {"message": f"Processing plant {existing['plant_code']} deleted"}
