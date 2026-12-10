"""User Management CRUD endpoints (admin-protected)."""

import sqlite3
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field

from backend.database import get_db_connection, utc_now_iso
from backend.security import hash_password, require_admin

router = APIRouter(prefix="/api/users", tags=["Users"])


class UserCreate(BaseModel):
    username: str = Field(..., min_length=3, max_length=64, pattern="^[a-zA-Z0-9_.-]+$")
    full_name: str = Field(..., min_length=2, max_length=120)
    email: str = Field(..., min_length=5, max_length=120)
    password: str = Field(..., min_length=6, max_length=128)
    role: str = Field("operator", pattern="^(admin|operator|viewer|citizen)$")
    zone: str = Field("All Zones", min_length=2, max_length=80)
    status: str = Field("active", pattern="^(active|inactive)$")


class UserUpdate(BaseModel):
    full_name: Optional[str] = Field(None, min_length=2, max_length=120)
    email: Optional[str] = Field(None, min_length=5, max_length=120)
    password: Optional[str] = Field(None, min_length=6, max_length=128)
    role: Optional[str] = Field(None, pattern="^(admin|operator|viewer|citizen)$")
    zone: Optional[str] = Field(None, min_length=2, max_length=80)
    status: Optional[str] = Field(None, pattern="^(active|inactive)$")


@router.get("")
def list_users(search: str = Query(""), _admin=Depends(require_admin)):
    clauses = []
    params = []
    if search.strip():
        q = f"%{search.strip()}%"
        clauses.append("(username LIKE ? OR full_name LIKE ? OR email LIKE ? OR zone LIKE ?)")
        params.extend([q, q, q, q])
    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with get_db_connection() as conn:
        rows = conn.execute(
            f"""
            SELECT id, username, full_name, email, role, zone, status, last_login, created_at, updated_at
            FROM users {where_sql}
            ORDER BY id ASC
            """,
            params,
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


@router.post("", status_code=status.HTTP_201_CREATED)
def create_user(payload: UserCreate, _admin=Depends(require_admin)):
    now_iso = utc_now_iso()
    pw_hash = hash_password(payload.password)
    with get_db_connection() as conn:
        try:
            cur = conn.execute(
                """
                INSERT INTO users (
                    username, full_name, email, password_hash, role, zone,
                    status, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    payload.username.strip().lower(),
                    payload.full_name.strip(),
                    payload.email.strip().lower(),
                    pw_hash,
                    payload.role,
                    payload.zone.strip(),
                    payload.status,
                    now_iso,
                    now_iso,
                ),
            )
        except sqlite3.IntegrityError:
            raise HTTPException(
                status_code=409,
                detail="Username or email already exists",
            )
        row = conn.execute(
            """
            SELECT id, username, full_name, email, role, zone, status, last_login, created_at, updated_at
            FROM users WHERE id = ?
            """,
            (cur.lastrowid,),
        ).fetchone()
    return {"item": dict(row)}


@router.put("/{user_id}")
def update_user(user_id: int, payload: UserUpdate, admin=Depends(require_admin)):
    with get_db_connection() as conn:
        existing = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="User not found")

        updates = payload.model_dump(exclude_unset=True)
        if not updates:
            return {
                "item": {
                    k: existing[k]
                    for k in ("id", "username", "full_name", "email", "role", "zone", "status", "last_login", "created_at", "updated_at")
                }
            }

        if user_id == admin["id"] and updates.get("status") == "inactive":
            raise HTTPException(status_code=400, detail="Cannot deactivate your own active admin session")

        if "password" in updates:
            updates["password_hash"] = hash_password(updates.pop("password"))
        if "email" in updates:
            updates["email"] = updates["email"].strip().lower()

        updates["updated_at"] = utc_now_iso()
        set_clause = ", ".join(f"{k} = ?" for k in updates.keys())
        try:
            conn.execute(
                f"UPDATE users SET {set_clause} WHERE id = ?",
                list(updates.values()) + [user_id],
            )
        except sqlite3.IntegrityError:
            raise HTTPException(status_code=409, detail="Email already exists")

        row = conn.execute(
            """
            SELECT id, username, full_name, email, role, zone, status, last_login, created_at, updated_at
            FROM users WHERE id = ?
            """,
            (user_id,),
        ).fetchone()
    return {"item": dict(row)}


@router.delete("/{user_id}")
def delete_user(user_id: int, admin=Depends(require_admin)):
    if user_id == admin["id"]:
        raise HTTPException(status_code=400, detail="Cannot delete your own logged-in user")
    with get_db_connection() as conn:
        existing = conn.execute("SELECT id, username FROM users WHERE id = ?", (user_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="User not found")
        conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
    return {"message": f"User {existing['username']} deleted"}
