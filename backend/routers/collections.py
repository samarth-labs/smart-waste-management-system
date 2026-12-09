"""Waste collection records CRUD endpoints."""

import sqlite3
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field

from backend.database import get_db_connection, utc_now_iso
from backend.security import require_auth, require_operator_or_admin
from backend.services.alert_engine import (
    create_notification,
    evaluate_alert_rules,
    resolve_alerts_for_rule_prefix,
)

router = APIRouter(prefix="/api/collections", tags=["Collections"])


class CollectionCreate(BaseModel):
    record_code: Optional[str] = Field(None, max_length=32)
    bin_id: Optional[int] = None
    route_id: Optional[int] = None
    vehicle_id: Optional[int] = None
    zone: str = Field(..., min_length=2, max_length=80)
    waste_type: str = Field("General", pattern="^(General|Recyclable|Organic|Hazardous|Other)$")
    weight_tons: float = Field(0.0, ge=0, le=500)
    scheduled_at: str = Field(..., min_length=4, max_length=40)
    status: str = Field("pending", pattern="^(pending|in_progress|completed|overdue)$")
    notes: str = Field("", max_length=500)


class CollectionUpdate(BaseModel):
    bin_id: Optional[int] = None
    route_id: Optional[int] = None
    vehicle_id: Optional[int] = None
    zone: Optional[str] = Field(None, min_length=2, max_length=80)
    waste_type: Optional[str] = Field(None, pattern="^(General|Recyclable|Organic|Hazardous|Other)$")
    weight_tons: Optional[float] = Field(None, ge=0, le=500)
    scheduled_at: Optional[str] = Field(None, min_length=4, max_length=40)
    status: Optional[str] = Field(None, pattern="^(pending|in_progress|completed|overdue)$")
    notes: Optional[str] = Field(None, max_length=500)


@router.get("")
def list_collections(
    search: str = Query(""),
    status_filter: str = Query("", alias="status"),
    zone: str = Query(""),
    waste_type: str = Query(""),
    _user=Depends(require_auth),
):
    clauses = []
    params = []
    if search.strip():
        q = f"%{search.strip()}%"
        clauses.append("(c.record_code LIKE ? OR c.zone LIKE ? OR b.bin_code LIKE ? OR v.vehicle_code LIKE ?)")
        params.extend([q, q, q, q])
    if status_filter.strip():
        clauses.append("c.status = ?")
        params.append(status_filter.strip())
    if zone.strip():
        clauses.append("c.zone = ?")
        params.append(zone.strip())
    if waste_type.strip():
        clauses.append("c.waste_type = ?")
        params.append(waste_type.strip())

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with get_db_connection() as conn:
        rows = conn.execute(
            f"""
            SELECT c.*, b.bin_code, r.route_code, r.name AS route_name, v.vehicle_code
            FROM collection_records c
            LEFT JOIN waste_bins b ON c.bin_id = b.id
            LEFT JOIN routes r ON c.route_id = r.id
            LEFT JOIN vehicles v ON c.vehicle_id = v.id
            {where_sql}
            ORDER BY c.scheduled_at DESC, c.id DESC
            """,
            params,
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


@router.post("", status_code=status.HTTP_201_CREATED)
def create_collection(payload: CollectionCreate, _user=Depends(require_operator_or_admin)):
    now_iso = utc_now_iso()
    with get_db_connection() as conn:
        code = payload.record_code.strip().upper() if payload.record_code else None
        if not code:
            max_id = conn.execute("SELECT COALESCE(MAX(id), 0) FROM collection_records").fetchone()[0]
            code = f"COL-{1001 + max_id}"

        collected_at = now_iso if payload.status == "completed" else None
        try:
            cur = conn.execute(
                """
                INSERT INTO collection_records (
                    record_code, bin_id, route_id, vehicle_id, zone, waste_type,
                    weight_tons, scheduled_at, collected_at, status, notes, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    code,
                    payload.bin_id,
                    payload.route_id,
                    payload.vehicle_id,
                    payload.zone.strip(),
                    payload.waste_type,
                    payload.weight_tons,
                    payload.scheduled_at.strip(),
                    collected_at,
                    payload.status,
                    payload.notes.strip(),
                    now_iso,
                    now_iso,
                ),
            )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=400, detail=f"Invalid reference or duplicate code: {exc}")

        if payload.status == "completed" and payload.bin_id:
            conn.execute(
                "UPDATE waste_bins SET fill_level = 5, last_collected_at = ?, updated_at = ? WHERE id = ?",
                (now_iso, now_iso, payload.bin_id),
            )

        create_notification(
            conn,
            category="success" if payload.status == "completed" else "info",
            title=f"Collection {code} ({payload.status.replace('_', ' ').title()})",
            message=f"{payload.weight_tons:.1f} T {payload.waste_type} collection logged for {payload.zone}.",
        )
        evaluate_alert_rules(conn)
        row = conn.execute(
            """
            SELECT c.*, b.bin_code, r.route_code, r.name AS route_name, v.vehicle_code
            FROM collection_records c
            LEFT JOIN waste_bins b ON c.bin_id = b.id
            LEFT JOIN routes r ON c.route_id = r.id
            LEFT JOIN vehicles v ON c.vehicle_id = v.id
            WHERE c.id = ?
            """,
            (cur.lastrowid,),
        ).fetchone()
    return {"item": dict(row)}


@router.put("/{collection_id}")
def update_collection(
    collection_id: int,
    payload: CollectionUpdate,
    _user=Depends(require_operator_or_admin),
):
    now_iso = utc_now_iso()
    with get_db_connection() as conn:
        existing = conn.execute(
            "SELECT * FROM collection_records WHERE id = ?", (collection_id,)
        ).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Collection record not found")

        updates = payload.model_dump(exclude_unset=True)
        if not updates:
            return {"item": dict(existing)}

        new_status = updates.get("status", existing["status"])
        if new_status == "completed" and existing["status"] != "completed":
            updates["collected_at"] = now_iso

        updates["updated_at"] = now_iso
        set_clause = ", ".join(f"{k} = ?" for k in updates.keys())
        values = list(updates.values()) + [collection_id]

        try:
            conn.execute(f"UPDATE collection_records SET {set_clause} WHERE id = ?", values)
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=400, detail=f"Invalid reference: {exc}")

        if new_status == "completed" and existing["status"] != "completed":
            target_bin_id = updates.get("bin_id", existing["bin_id"])
            if target_bin_id:
                conn.execute(
                    "UPDATE waste_bins SET fill_level = 5, last_collected_at = ?, updated_at = ? WHERE id = ?",
                    (now_iso, now_iso, target_bin_id),
                )
            resolve_alerts_for_rule_prefix(conn, f"collection_overdue:{collection_id}")
            create_notification(
                conn,
                category="success",
                title=f"Collection {existing['record_code']} Completed",
                message=f"Pickup completed in {updates.get('zone', existing['zone'])}.",
            )

        evaluate_alert_rules(conn)
        row = conn.execute(
            """
            SELECT c.*, b.bin_code, r.route_code, r.name AS route_name, v.vehicle_code
            FROM collection_records c
            LEFT JOIN waste_bins b ON c.bin_id = b.id
            LEFT JOIN routes r ON c.route_id = r.id
            LEFT JOIN vehicles v ON c.vehicle_id = v.id
            WHERE c.id = ?
            """,
            (collection_id,),
        ).fetchone()
    return {"item": dict(row)}


@router.delete("/{collection_id}")
def delete_collection(collection_id: int, _user=Depends(require_operator_or_admin)):
    with get_db_connection() as conn:
        existing = conn.execute(
            "SELECT id, record_code FROM collection_records WHERE id = ?", (collection_id,)
        ).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Collection record not found")
        conn.execute(
            "DELETE FROM alerts WHERE source_type = 'collection' AND source_id = ?",
            (collection_id,),
        )
        conn.execute("DELETE FROM collection_records WHERE id = ?", (collection_id,))
    return {"message": f"Collection {existing['record_code']} deleted"}
