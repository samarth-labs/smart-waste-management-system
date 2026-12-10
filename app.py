"""SmartWaste - Nashik Smart Waste Management Operations Dashboard (FastAPI Server)."""

from contextlib import asynccontextmanager
from pathlib import Path

import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from backend.config import BASE_DIR, DATABASE_URL, DB_PATH
from backend.database import get_db_connection, init_schema, seed_initial_data
from backend.routers import (
    alerts,
    auth,
    bins,
    collections,
    complaints,
    dashboard,
    facilities,
    routes,
    settings,
    users,
    vehicles,
)
from backend.services.alert_engine import evaluate_alert_rules

STATIC_DIR = BASE_DIR / "static"
TEMPLATES_DIR = BASE_DIR / "templates"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Initialize SQLite schema, seed sample data if empty, and run initial alert checks."""
    with get_db_connection(DB_PATH) as conn:
        init_schema(conn)
        seed_initial_data(conn)
        evaluate_alert_rules(conn)
    yield


app = FastAPI(
    title="SmartWaste Operations API",
    description="Nashik Municipal Corporation Smart Waste Management Operations Backend",
    version="1.0.0",
    lifespan=lifespan,
)

STATIC_DIR.mkdir(parents=True, exist_ok=True)
TEMPLATES_DIR.mkdir(parents=True, exist_ok=True)

app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.middleware("http")
async def disable_ui_cache(request: Request, call_next):
    response = await call_next(request)
    if request.url.path == "/" or request.url.path.startswith("/static/"):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    return response

app.include_router(auth.router)
app.include_router(dashboard.router)
app.include_router(bins.router)
app.include_router(collections.router)
app.include_router(routes.router)
app.include_router(facilities.router)
app.include_router(vehicles.router)
app.include_router(alerts.router)
app.include_router(complaints.router)
app.include_router(users.router)
app.include_router(settings.router)


@app.get("/api/health")
def health_check():
    return {
        "status": "ok",
        "engine": "postgresql" if DATABASE_URL else "sqlite",
        "database": "supabase-postgres" if DATABASE_URL else Path(DB_PATH).name,
    }


@app.get("/", include_in_schema=False)
def serve_index():
    return FileResponse(str(TEMPLATES_DIR / "index.html"))


if __name__ == "__main__":
    uvicorn.run("app:app", host="127.0.0.1", port=5000, reload=False)
