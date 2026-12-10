"""Authentication endpoints (login, logout, session status)."""

import sqlite3
from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field

from backend.config import SESSION_COOKIE_NAME, SESSION_MAX_AGE_SECONDS
from backend.database import get_db_connection, utc_now_iso
from backend.security import (
    create_session_token,
    get_optional_user,
    hash_password,
    require_auth,
    verify_password,
)

router = APIRouter(prefix="/api/auth", tags=["Authentication"])


class LoginRequest(BaseModel):
    username: str = Field(..., min_length=1, max_length=64)
    password: str = Field(..., min_length=1, max_length=128)


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=128)
    new_password: str = Field(..., min_length=6, max_length=128)


class CitizenRegisterRequest(BaseModel):
    username: str = Field(..., min_length=3, max_length=64, pattern="^[a-zA-Z0-9_.-]+$")
    full_name: str = Field(..., min_length=2, max_length=120)
    email: str = Field(..., min_length=5, max_length=120)
    zone: str = Field("Panchavati", min_length=2, max_length=80)
    password: str = Field(..., min_length=6, max_length=128)


@router.post("/login")
def login(payload: LoginRequest, response: Response):
    username = payload.username.strip()
    with get_db_connection() as conn:
        user = conn.execute(
            """
            SELECT id, username, full_name, email, password_hash, role, zone, status
            FROM users
            WHERE username = ?
            """,
            (username,),
        ).fetchone()

        if not user or not verify_password(payload.password, user["password_hash"]):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid username or password",
            )
        if user["status"] != "active":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="User account is inactive",
            )

        now_iso = utc_now_iso()
        conn.execute(
            "UPDATE users SET last_login = ?, updated_at = ? WHERE id = ?",
            (now_iso, now_iso, user["id"]),
        )

    token = create_session_token(user["id"], user["username"], user["role"])
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        max_age=SESSION_MAX_AGE_SECONDS,
        path="/",
    )
    return {
        "user": {
            "id": user["id"],
            "username": user["username"],
            "full_name": user["full_name"],
            "email": user["email"],
            "role": user["role"],
            "zone": user["zone"],
            "status": user["status"],
        }
    }


@router.post("/logout")
def logout(response: Response):
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    return {"message": "Logged out successfully"}


@router.get("/me")
def get_me(user=Depends(get_optional_user)):
    if not user:
        return {"authenticated": False, "user": None}
    return {"authenticated": True, "user": user}


@router.post("/change-password")
def change_password(payload: ChangePasswordRequest, user=Depends(require_auth)):
    with get_db_connection() as conn:
        row = conn.execute(
            "SELECT password_hash FROM users WHERE id = ?", (user["id"],)
        ).fetchone()
        if not row or not verify_password(payload.current_password, row["password_hash"]):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Current password is incorrect",
            )
        new_hash = hash_password(payload.new_password)
        conn.execute(
            "UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?",
            (new_hash, utc_now_iso(), user["id"]),
        )
    return {"message": "Password updated successfully"}


@router.post("/register-citizen", status_code=status.HTTP_201_CREATED)
def register_citizen(payload: CitizenRegisterRequest, response: Response):
    """Create a new citizen portal account and sign the citizen in."""
    now_iso = utc_now_iso()
    username = payload.username.strip().lower()
    email = payload.email.strip().lower()
    pw_hash = hash_password(payload.password)

    with get_db_connection() as conn:
        try:
            cur = conn.execute(
                """
                INSERT INTO users (
                    username, full_name, email, password_hash, role, zone,
                    status, last_login, created_at, updated_at
                ) VALUES (?, ?, ?, ?, 'citizen', ?, 'active', ?, ?, ?)
                """,
                (username, payload.full_name.strip(), email, pw_hash, payload.zone.strip(), now_iso, now_iso, now_iso),
            )
        except sqlite3.IntegrityError:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Username or email already exists",
            )
        user = conn.execute(
            "SELECT id, username, full_name, email, role, zone, status FROM users WHERE id = ?",
            (cur.lastrowid,),
        ).fetchone()

    token = create_session_token(user["id"], user["username"], user["role"])
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        max_age=SESSION_MAX_AGE_SECONDS,
        path="/",
    )
    return {"user": dict(user)}
