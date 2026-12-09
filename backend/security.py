"""Authentication, password hashing, and session management helpers."""

import base64
import hashlib
import hmac
import json
import secrets
import time
from typing import Any, Dict, Optional

from fastapi import Depends, HTTPException, Request, status

from backend.config import SESSION_COOKIE_NAME, SESSION_MAX_AGE_SECONDS, get_secret_key
from backend.database import get_db_connection


PBKDF2_ITERATIONS = 200_000


def hash_password(password: str) -> str:
    """Hash a plain-text password using PBKDF2-HMAC-SHA256 with a random salt."""
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt.encode("utf-8"),
        PBKDF2_ITERATIONS,
    )
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    """Verify a plain-text password against a stored PBKDF2 hash."""
    try:
        algo, iter_str, salt, expected_hex = stored_hash.split("$", 3)
        if algo != "pbkdf2_sha256":
            return False
        iterations = int(iter_str)
    except (ValueError, AttributeError):
        return False

    dk = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt.encode("utf-8"),
        iterations,
    )
    return hmac.compare_digest(dk.hex(), expected_hex)


def _b64_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64_decode(encoded: str) -> bytes:
    padding = "=" * (-len(encoded) % 4)
    return base64.urlsafe_b64decode(encoded + padding)


def create_session_token(user_id: int, username: str, role: str) -> str:
    """Create a signed, expiring session token."""
    payload = {
        "uid": user_id,
        "username": username,
        "role": role,
        "exp": int(time.time()) + SESSION_MAX_AGE_SECONDS,
    }
    payload_b64 = _b64_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    sig = hmac.new(
        get_secret_key().encode("utf-8"),
        payload_b64.encode("ascii"),
        hashlib.sha256,
    ).digest()
    return f"{payload_b64}.{_b64_encode(sig)}"


def decode_session_token(token: Optional[str]) -> Optional[Dict[str, Any]]:
    """Verify signature and expiration of a session token."""
    if not token or "." not in token:
        return None
    try:
        payload_b64, sig_b64 = token.split(".", 1)
        expected_sig = hmac.new(
            get_secret_key().encode("utf-8"),
            payload_b64.encode("ascii"),
            hashlib.sha256,
        ).digest()
        provided_sig = _b64_decode(sig_b64)
        if not hmac.compare_digest(expected_sig, provided_sig):
            return None
        payload = json.loads(_b64_decode(payload_b64).decode("utf-8"))
        if int(payload.get("exp", 0)) < int(time.time()):
            return None
        return payload
    except Exception:
        return None


def get_optional_user(request: Request) -> Optional[Dict[str, Any]]:
    """Return the authenticated user dict from the session cookie, or None."""
    token = request.cookies.get(SESSION_COOKIE_NAME)
    payload = decode_session_token(token)
    if not payload:
        return None

    with get_db_connection() as conn:
        row = conn.execute(
            """
            SELECT id, username, full_name, email, role, zone, status, last_login, created_at
            FROM users
            WHERE id = ? AND status = 'active'
            """,
            (payload.get("uid"),),
        ).fetchone()
    if not row:
        return None
    return dict(row)


def require_auth(user: Optional[Dict[str, Any]] = Depends(get_optional_user)) -> Dict[str, Any]:
    """Dependency requiring any active authenticated user."""
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required",
        )
    return user


def require_operator_or_admin(user: Dict[str, Any] = Depends(require_auth)) -> Dict[str, Any]:
    """Dependency requiring operator or admin privileges for mutations."""
    if user["role"] not in ("admin", "operator"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Operator or administrator privileges required",
        )
    return user


def require_admin(user: Dict[str, Any] = Depends(require_auth)) -> Dict[str, Any]:
    """Dependency requiring administrator privileges."""
    if user["role"] != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Administrator privileges required",
        )
    return user
