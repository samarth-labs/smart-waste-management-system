"""Waste bin CRUD endpoints."""

import sqlite3
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field

from backend.database import get_db_connection, utc_now_iso
from backend.security import require_auth, require_operator_or_admin
from backend.services.alert_engine import evaluate_alert_rules

router = APIRouter(prefix="/api/bins", tags=["Waste Bins"])

ZONE_COORDS = {
    "Panchavati": (19.9975, 73.7898),
    "College Road": (20.0055, 73.7618),
    "Satpur Industrial": (19.9870, 73.8100),
    "Ambad": (19.9750, 73.8000),
    "Gangapur Road": (20.0150, 73.8200),
    "CIDCO": (19.9920, 73.8350),
    "Deolali": (20.0250, 73.7400),
    "Nashik Road": (19.9600, 73.8150),
    "Pathardi": (19.9680, 73.7450),
    "Mumbai Naka": (19.9900, 73.7700),
}


class BinCreate(BaseModel):
    bin_code: str = Field(..., min_length=2, max_length=32)
    location: str = Field(..., min_length=2, max_length=200)
    zone: str = Field(..., min_length=2, max_length=80)
    waste_type: str = Field("General", pattern="^(General|Recyclable|Organic|Hazardous)$")
    capacity_liters: int = Field(240, ge=50, le=5000)
    fill_level: int = Field(0, ge=0, le=100)
    status: str = Field("active", pattern="^(active|inactive|maintenance)$")
    latitude: Optional[float] = Field(None, ge=-90, le=90)
    longitude: Optional[float] = Field(None, ge=-180, le=180)


class BinUpdate(BaseModel):
    bin_code: Optional[str] = Field(None, min_length=2, max_length=32)
    location: Optional[str] = Field(None, min_length=2, max_length=200)
    zone: Optional[str] = Field(None, min_length=2, max_length=80)
    waste_type: Optional[str] = Field(None, pattern="^(General|Recyclable|Organic|Hazardous)$")
    capacity_liters: Optional[int] = Field(None, ge=50, le=5000)
    fill_level: Optional[int] = Field(None, ge=0, le=100)
    status: Optional[str] = Field(None, pattern="^(active|inactive|maintenance)$")
    latitude: Optional[float] = Field(None, ge=-90, le=90)
    longitude: Optional[float] = Field(None, ge=-180, le=180)


@router.get("")
def list_bins(
    search: str = Query("", max_length=100),
    zone: str = Query("", max_length=80),
    status_filter: str = Query("", alias="status"),
    waste_type: str = Query(""),
    sort_by: str = Query("bin_code"),
    sort_dir: str = Query("asc"),
    _user=Depends(require_auth),
):
    allowed_sort = {
        "bin_code": "bin_code",
        "fill_level": "fill_level",
        "zone": "zone",
        "status": "status",
        "updated_at": "updated_at",
    }
    order_col = allowed_sort.get(sort_by, "bin_code")
    order_dir = "DESC" if sort_dir.lower() == "desc" else "ASC"

    clauses = []
    params = []
    if search.strip():
        q = f"%{search.strip()}%"
        clauses.append("(bin_code LIKE ? OR location LIKE ? OR zone LIKE ?)")
        params.extend([q, q, q])
    if zone.strip():
        clauses.append("zone = ?")
        params.append(zone.strip())
    if status_filter.strip():
        clauses.append("status = ?")
        params.append(status_filter.strip())
    if waste_type.strip():
        clauses.append("waste_type = ?")
        params.append(waste_type.strip())

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with get_db_connection() as conn:
        rows = conn.execute(
            f"SELECT * FROM waste_bins {where_sql} ORDER BY {order_col} {order_dir}",
            params,
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


@router.post("", status_code=status.HTTP_201_CREATED)
def create_bin(payload: BinCreate, _user=Depends(require_operator_or_admin)):
    default_lat, default_lng = ZONE_COORDS.get(payload.zone, (19.9975, 73.7898))
    lat = payload.latitude if payload.latitude is not None else default_lat
    lng = payload.longitude if payload.longitude is not None else default_lng
    now_iso = utc_now_iso()

    with get_db_connection() as conn:
        try:
            cur = conn.execute(
                """
                INSERT INTO waste_bins (
                    bin_code, location, zone, waste_type, capacity_liters,
                    fill_level, status, latitude, longitude, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    payload.bin_code.strip().upper(),
                    payload.location.strip(),
                    payload.zone.strip(),
                    payload.waste_type,
                    payload.capacity_liters,
                    payload.fill_level,
                    payload.status,
                    lat,
                    lng,
                    now_iso,
                    now_iso,
                ),
            )
        except sqlite3.IntegrityError:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Bin code '{payload.bin_code}' already exists",
            )
        evaluate_alert_rules(conn)
        row = conn.execute("SELECT * FROM waste_bins WHERE id = ?", (cur.lastrowid,)).fetchone()
    return {"item": dict(row)}


@router.put("/{bin_id}")
def update_bin(bin_id: int, payload: BinUpdate, _user=Depends(require_operator_or_admin)):
    with get_db_connection() as conn:
        existing = conn.execute("SELECT * FROM waste_bins WHERE id = ?", (bin_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Waste bin not found")

        updates = payload.model_dump(exclude_unset=True)
        if not updates:
            return {"item": dict(existing)}

        if "bin_code" in updates:
            updates["bin_code"] = updates["bin_code"].strip().upper()
        if "location" in updates:
            updates["location"] = updates["location"].strip()
        if "zone" in updates:
            updates["zone"] = updates["zone"].strip()

        updates["updated_at"] = utc_now_iso()
        set_clause = ", ".join(f"{k} = ?" for k in updates.keys())
        values = list(updates.values()) + [bin_id]

        try:
            conn.execute(f"UPDATE waste_bins SET {set_clause} WHERE id = ?", values)
        except sqlite3.IntegrityError:
            raise HTTPException(status_code=409, detail="Bin code already exists")

        evaluate_alert_rules(conn)
        row = conn.execute("SELECT * FROM waste_bins WHERE id = ?", (bin_id,)).fetchone()
    return {"item": dict(row)}


@router.delete("/{bin_id}")
def delete_bin(bin_id: int, _user=Depends(require_operator_or_admin)):
    with get_db_connection() as conn:
        existing = conn.execute("SELECT id, bin_code FROM waste_bins WHERE id = ?", (bin_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Waste bin not found")
        conn.execute("DELETE FROM alerts WHERE source_type = 'bin' AND source_id = ?", (bin_id,))
        conn.execute("DELETE FROM waste_bins WHERE id = ?", (bin_id,))
    return {"message": f"Bin {existing['bin_code']} deleted"}
