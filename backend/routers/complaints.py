"""Citizen Complaint Management CRUD endpoints."""

import sqlite3
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field

from backend.database import get_db_connection, utc_now_iso
from backend.security import require_auth, require_operator_or_admin
from backend.services.alert_engine import create_notification

router = APIRouter(prefix="/api/complaints", tags=["Citizen Complaints"])


class ComplaintCreate(BaseModel):
    citizen_name: str = Field(..., min_length=2, max_length=100)
    citizen_phone: str = Field(..., min_length=7, max_length=30)
    zone: str = Field(..., min_length=2, max_length=80)
    location: str = Field(..., min_length=2, max_length=200)
    category: str = Field(
        "Overflowing Bin",
        pattern="^(Overflowing Bin|Missed Collection|Illegal Dumping|Damaged Bin|Odor / Hygiene|Other)$",
    )
    description: str = Field(..., min_length=5, max_length=1000)
    bin_id: Optional[int] = None
    priority: str = Field("Medium", pattern="^(Low|Medium|High|Urgent)$")


class ComplaintUpdate(BaseModel):
    zone: Optional[str] = Field(None, min_length=2, max_length=80)
    location: Optional[str] = Field(None, min_length=2, max_length=200)
    category: Optional[str] = Field(
        None,
        pattern="^(Overflowing Bin|Missed Collection|Illegal Dumping|Damaged Bin|Odor / Hygiene|Other)$",
    )
    description: Optional[str] = Field(None, min_length=5, max_length=1000)
    priority: Optional[str] = Field(None, pattern="^(Low|Medium|High|Urgent)$")
    status: Optional[str] = Field(None, pattern="^(open|in_progress|resolved|rejected)$")
    resolution_notes: Optional[str] = Field(None, max_length=500)
    assigned_to: Optional[int] = None


@router.get("")
def list_complaints(
    search: str = Query(""),
    status_filter: str = Query("", alias="status"),
    priority: str = Query(""),
    zone: str = Query(""),
    user=Depends(require_auth),
):
    clauses = []
    params = []
    if user["role"] == "citizen":
        clauses.append("c.submitted_by = ?")
        params.append(user["id"])
    if search.strip():
        q = f"%{search.strip()}%"
        clauses.append("(c.ticket_code LIKE ? OR c.citizen_name LIKE ? OR c.location LIKE ? OR c.zone LIKE ?)")
        params.extend([q, q, q, q])
    if status_filter.strip():
        clauses.append("c.status = ?")
        params.append(status_filter.strip())
    if priority.strip():
        clauses.append("c.priority = ?")
        params.append(priority.strip())
    if zone.strip():
        clauses.append("c.zone = ?")
        params.append(zone.strip())

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with get_db_connection() as conn:
        rows = conn.execute(
            f"""
            SELECT c.*, b.bin_code, u.full_name AS assigned_to_name
            FROM citizen_reports c
            LEFT JOIN waste_bins b ON c.bin_id = b.id
            LEFT JOIN users u ON c.assigned_to = u.id
            {where_sql}
            ORDER BY
                CASE c.status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END,
                c.created_at DESC
            """,
            params,
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


@router.post("", status_code=status.HTTP_201_CREATED)
def create_complaint(payload: ComplaintCreate, user=Depends(require_auth)):
    now_iso = utc_now_iso()
    with get_db_connection() as conn:
        max_id = conn.execute("SELECT COALESCE(MAX(id), 0) FROM citizen_reports").fetchone()[0]
        ticket_code = f"CMP-{2001 + max_id}"
        try:
            cur = conn.execute(
                """
                INSERT INTO citizen_reports (
                    ticket_code, citizen_name, citizen_phone, zone, location, category,
                    description, bin_id, priority, status, resolution_notes, submitted_by, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', '', ?, ?, ?)
                """,
                (
                    ticket_code,
                    payload.citizen_name.strip(),
                    payload.citizen_phone.strip(),
                    payload.zone.strip(),
                    payload.location.strip(),
                    payload.category,
                    payload.description.strip(),
                    payload.bin_id,
                    payload.priority,
                    user["id"],
                    now_iso,
                    now_iso,
                ),
            )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=400, detail=f"Invalid bin reference: {exc}")

        create_notification(
            conn,
            category="warning" if payload.priority in ("High", "Urgent") else "info",
            title=f"New Complaint {ticket_code} ({payload.priority})",
            message=f"{payload.category} at {payload.location}, {payload.zone}.",
        )
        row = conn.execute(
            """
            SELECT c.*, b.bin_code, u.full_name AS assigned_to_name
            FROM citizen_reports c
            LEFT JOIN waste_bins b ON c.bin_id = b.id
            LEFT JOIN users u ON c.assigned_to = u.id
            WHERE c.id = ?
            """,
            (cur.lastrowid,),
        ).fetchone()
    return {"item": dict(row)}


@router.post("/public", status_code=status.HTTP_201_CREATED)
def submit_public_complaint(payload: ComplaintCreate):
    """Allow citizens to submit a complaint directly from the public portal without logging in."""
    now_iso = utc_now_iso()
    with get_db_connection() as conn:
        max_id = conn.execute("SELECT COALESCE(MAX(id), 0) FROM citizen_reports").fetchone()[0]
        ticket_code = f"CMP-{2001 + max_id}"
        try:
            cur = conn.execute(
                """
                INSERT INTO citizen_reports (
                    ticket_code, citizen_name, citizen_phone, zone, location, category,
                    description, bin_id, priority, status, resolution_notes, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', '', ?, ?)
                """,
                (
                    ticket_code,
                    payload.citizen_name.strip(),
                    payload.citizen_phone.strip(),
                    payload.zone.strip(),
                    payload.location.strip(),
                    payload.category,
                    payload.description.strip(),
                    payload.bin_id,
                    payload.priority,
                    now_iso,
                    now_iso,
                ),
            )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=400, detail=f"Invalid bin reference: {exc}")

        create_notification(
            conn,
            category="warning" if payload.priority in ("High", "Urgent") else "info",
            title=f"Citizen Portal: {ticket_code} ({payload.priority})",
            message=f"{payload.category} at {payload.location}, {payload.zone} by {payload.citizen_name}.",
        )
        row = conn.execute(
            "SELECT id, ticket_code, zone, category, priority, status, created_at FROM citizen_reports WHERE id = ?",
            (cur.lastrowid,),
        ).fetchone()
    return {"item": dict(row)}


@router.put("/{complaint_id}")
def update_complaint(
    complaint_id: int,
    payload: ComplaintUpdate,
    _user=Depends(require_operator_or_admin),
):
    with get_db_connection() as conn:
        existing = conn.execute(
            "SELECT * FROM citizen_reports WHERE id = ?", (complaint_id,)
        ).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Complaint not found")
        updates = payload.model_dump(exclude_unset=True)
        if not updates:
            return {"item": dict(existing)}
        updates["updated_at"] = utc_now_iso()
        set_clause = ", ".join(f"{k} = ?" for k in updates.keys())
        conn.execute(
            f"UPDATE citizen_reports SET {set_clause} WHERE id = ?",
            list(updates.values()) + [complaint_id],
        )
        row = conn.execute(
            """
            SELECT c.*, b.bin_code, u.full_name AS assigned_to_name
            FROM citizen_reports c
            LEFT JOIN waste_bins b ON c.bin_id = b.id
            LEFT JOIN users u ON c.assigned_to = u.id
            WHERE c.id = ?
            """,
            (complaint_id,),
        ).fetchone()
    return {"item": dict(row)}


@router.delete("/{complaint_id}")
def delete_complaint(complaint_id: int, _user=Depends(require_operator_or_admin)):
    with get_db_connection() as conn:
        existing = conn.execute(
            "SELECT id, ticket_code FROM citizen_reports WHERE id = ?", (complaint_id,)
        ).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Complaint not found")
        conn.execute("DELETE FROM citizen_reports WHERE id = ?", (complaint_id,))
    return {"message": f"Complaint {existing['ticket_code']} deleted"}
