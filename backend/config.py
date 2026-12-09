"""Configuration settings for the SmartWaste backend."""

import os
import secrets
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")

DB_PATH = Path(os.environ.get("SMARTWASTE_DB_PATH", BASE_DIR / "smartwaste.db"))
DATABASE_URL = os.environ.get("DATABASE_URL", "").strip()
SECRET_FILE = BASE_DIR / ".smartwaste_secret"

SESSION_COOKIE_NAME = "smartwaste_session"
SESSION_MAX_AGE_SECONDS = 60 * 60 * 12  # 12 hours


def get_secret_key() -> str:
    """Return the HMAC signing secret from env or a persisted local key file."""
    env_key = os.environ.get("SMARTWASTE_SECRET_KEY")
    if env_key:
        return env_key
    if SECRET_FILE.exists():
        stored = SECRET_FILE.read_text(encoding="utf-8").strip()
        if stored:
            return stored
    generated = secrets.token_hex(32)
    SECRET_FILE.write_text(generated, encoding="utf-8")
    return generated
