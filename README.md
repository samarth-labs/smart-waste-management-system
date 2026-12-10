# SmartWaste — Nashik Smart Waste Management Operations Dashboard

A full-stack municipal waste management operations platform built for **Nashik Municipal Corporation (NMC)** demonstration, backed by **FastAPI**, **Supabase PostgreSQL / SQLite**, **Leaflet (OpenStreetMap + Satellite)**, and **Chart.js**.

---

## 1. Installation & Running Locally

### Prerequisites
- **Python 3.10+** (tested on Python 3.14.2)

### Installation Commands
```bash
pip install -r requirements.txt
```

### Initialize Database (Optional — auto-runs on server startup)
```bash
python init_db.py
```

### Start the Application
```bash
python app.py
```
Or double-click `start_smartwaste.bat` on Windows.

Then open your browser to:
- **Dashboard UI:** `http://127.0.0.1:5000`
- **Interactive API Docs (Swagger UI):** `http://127.0.0.1:5000/docs`

### Database Mode (Supabase PostgreSQL + Offline SQLite Fallback)
- **Supabase PostgreSQL:** Set `DATABASE_URL` in `.env` (see `.env.example` and `supabase_schema.sql`).
- **Offline SQLite Fallback:** Leave `DATABASE_URL` unset (or comment it out in `.env`) to automatically use local `smartwaste.db`.

---

## 2. Default Demonstration Accounts

| Role | Username | Password | Permissions |
|---|---|---|---|
| **Administrator** | `admin` | `Admin@123` | Full access (all 12 modules, User Management, System Settings) |
| **Operator** | `operator` | `Operator@123` | Operational CRUD (Bins, Collections, Routes, Facilities, Fleet, Alerts, Complaints) |
| **Viewer / Auditor** | `auditor` | `Viewer@123` | Read-only dashboard, analytics, and CSV exports |
| **Citizen** | `citizen` | `Citizen@123` | Citizen Portal (submit complaints, track own tickets, view Nashik bin locator map) |

> Passwords are stored exclusively as salted `PBKDF2-HMAC-SHA256` hashes (200,000 iterations) in SQLite. Authentication uses signed `HttpOnly` session cookies (`smartwaste_session`).

---

## 3. Project Architecture

```text
smart weast manege ment systerm/
├── app.py                      # FastAPI entry point, static mounts, lifespan DB init, Uvicorn runner
├── init_db.py                  # Standalone CLI script to create schema & seed Nashik sample data
├── start_smartwaste.bat        # One-click Windows launcher for live demonstration
├── requirements.txt            # Python dependencies (fastapi, uvicorn, pydantic, python-dotenv, psycopg)
├── supabase_schema.sql         # PostgreSQL / Supabase schema for all 11 tables
├── .env.example                # Environment template for Supabase DATABASE_URL
├── smartwaste.db               # Local SQLite database fallback file
├── README.md                   # Setup, API docs, demo guide, testing checklist
├── PROJECT_REPORT.md           # Concise submission report & Mermaid ER diagram
├── backend/
│   ├── config.py               # Database path, session cookie & secret key configuration
│   ├── database.py             # SQLite schema (11 tables), connection helper, idempotent Nashik seeding
│   ├── security.py             # PBKDF2 password hashing, HMAC session tokens, role-based dependencies
│   ├── services/
│   │   ├── alert_engine.py     # Rule-based alert evaluation, deduplication, notification generator
│   │   └── csv_export.py       # RFC 4180 CSV serializer for dataset exports
│   └── routers/
│       ├── auth.py             # /api/auth/login, /api/auth/logout, /api/auth/me
│       ├── dashboard.py        # /api/dashboard/overview, /api/dashboard/search, /api/analytics, /api/export/{dataset}
│       ├── bins.py             # /api/bins CRUD
│       ├── collections.py      # /api/collections CRUD + auto bin empty on completion
│       ├── routes.py           # /api/routes CRUD
│       ├── facilities.py       # /api/recycling-centers & /api/processing-plants CRUD
│       ├── vehicles.py         # /api/vehicles CRUD
│       ├── alerts.py           # /api/alerts & /api/notifications management
│       ├── complaints.py       # /api/complaints CRUD
│       ├── users.py            # /api/users CRUD (admin-only)
│       └── settings.py         # /api/settings GET/PUT
├── templates/
│   └── index.html              # Preserved SmartWaste UI shell + login & modal dialogs
└── static/
    └── js/
        └── app.js              # Frontend state, Chart.js, Leaflet map, and all 12 module views
```

---

## 4. Database Schema (11 SQLite Tables)

1. **`users`** — Staff accounts (`id`, `username`, `full_name`, `email`, `password_hash`, `role`, `zone`, `status`, `last_login`, timestamps).
2. **`waste_bins`** — Nashik smart waste bins (`id`, `bin_code`, `location`, `zone`, `waste_type`, `capacity_liters`, `fill_level`, `status`, `latitude`, `longitude`, `last_collected_at`, timestamps).
3. **`vehicles`** — Collection fleet (`id`, `vehicle_code`, `registration_no`, `vehicle_type`, `driver_name`, `driver_phone`, `assigned_zone`, `capacity_tons`, `status`, timestamps).
4. **`routes`** — Collection routes (`id`, `route_code`, `name`, `zone`, `vehicle_id` FK -> `vehicles.id`, `scheduled_time`, `priority`, `estimated_distance_km`, `stops_count`, `status`, timestamps).
5. **`recycling_centers`** — Dry-waste & MRF hubs (`id`, `center_code`, `name`, `zone`, `address`, `capacity_tons_day`, `used_tons_day`, `processed_today_tons`, `status`, `latitude`, `longitude`, timestamps).
6. **`processing_plants`** — Composting, biomethanation, WTE, and landfill plants (`id`, `plant_code`, `name`, `plant_type`, `zone`, `address`, `capacity_tons_day`, `current_load_tons`, `efficiency_pct`, `status`, `latitude`, `longitude`, timestamps).
7. **`collection_records`** — Waste pickup logs (`id`, `record_code`, `bin_id` FK -> `waste_bins.id`, `route_id` FK -> `routes.id`, `vehicle_id` FK -> `vehicles.id`, `zone`, `waste_type`, `weight_tons`, `scheduled_at`, `collected_at`, `status`, `notes`, timestamps).
8. **`alerts`** — Rule-generated & broadcast alerts (`id`, `alert_type`, `rule_key`, `title`, `description`, `source_type`, `source_id`, `zone`, `status`, `acknowledged_by` FK -> `users.id`, `resolved_by` FK -> `users.id`, `resolved_at`, timestamps). Uses partial unique index `idx_alerts_active_rule` on `rule_key` where status is `open` or `acknowledged` to prevent duplicate unresolved alerts.
9. **`notifications`** — Persistent user/system notifications (`id`, `user_id` FK -> `users.id`, `alert_id` FK -> `alerts.id`, `category`, `title`, `message`, `is_read`, timestamps).
10. **`citizen_reports`** — Citizen grievance tickets (`id`, `ticket_code`, `citizen_name`, `citizen_phone`, `zone`, `location`, `category`, `description`, `bin_id` FK -> `waste_bins.id`, `priority`, `status`, `resolution_notes`, `assigned_to` FK -> `users.id`, timestamps).
11. **`system_settings`** — Configurable thresholds & city parameters (`key`, `value`, `description`, timestamps).

---

## 5. REST API Endpoints

All `/api/*` endpoints (except `/api/health`, `/api/auth/login`, `/api/auth/logout`, `/api/auth/me`) require a valid authenticated session cookie.

- **Auth:** `POST /api/auth/login`, `POST /api/auth/register-citizen`, `POST /api/auth/logout`, `GET /api/auth/me`, `POST /api/auth/change-password`
- **Dashboard & Analytics:** `GET /api/dashboard/overview`, `GET /api/citizen/overview`, `GET /api/dashboard/search?q=...`, `GET /api/analytics`, `GET /api/export/{dataset}`
- **Waste Bins:** `GET /api/bins`, `POST /api/bins`, `PUT /api/bins/{id}`, `DELETE /api/bins/{id}`
- **Collections:** `GET /api/collections`, `POST /api/collections`, `PUT /api/collections/{id}`, `DELETE /api/collections/{id}`
- **Routes:** `GET /api/routes`, `POST /api/routes`, `PUT /api/routes/{id}`, `DELETE /api/routes/{id}`
- **Recycling Centers:** `GET /api/recycling-centers`, `POST /api/recycling-centers`, `PUT /api/recycling-centers/{id}`, `DELETE /api/recycling-centers/{id}`
- **Processing Plants:** `GET /api/processing-plants`, `POST /api/processing-plants`, `PUT /api/processing-plants/{id}`, `DELETE /api/processing-plants/{id}`
- **Vehicles:** `GET /api/vehicles`, `POST /api/vehicles`, `PUT /api/vehicles/{id}`, `DELETE /api/vehicles/{id}`
- **Alerts & Notifications:** `GET /api/alerts`, `POST /api/alerts`, `POST /api/alerts/evaluate`, `POST /api/alerts/{id}/acknowledge`, `POST /api/alerts/{id}/resolve`, `POST /api/alerts/resolve-all`, `DELETE /api/alerts/{id}`, `GET /api/notifications`, `POST /api/notifications/mark-read`
- **Citizen Complaints:** `GET /api/complaints`, `POST /api/complaints`, `POST /api/complaints/public` (no login required), `PUT /api/complaints/{id}`, `DELETE /api/complaints/{id}`
- **Users (Admin):** `GET /api/users`, `POST /api/users`, `PUT /api/users/{id}`, `DELETE /api/users/{id}`
- **Settings:** `GET /api/settings`, `PUT /api/settings`

---

## 6. Feature List (12 Modules)

1. **Overview Dashboard** — Live DB KPIs, Nashik OpenStreetMap + Satellite Leaflet map (bins, recycling hubs, processing plants, toggleable route polylines, click-to-locate), Bin Status donut, Active Alerts panel, Recycling Centers table, Daily/Weekly/Monthly Collection Trend chart, Waste Mix breakdown, Fleet Status, Sector Score, Quick Actions.
2. **Waste Bin Management** — Search, filter (zone/status/type), sort, add (with interactive map coordinate picker), view, edit fill level, locate on map, delete, CSV export.
3. **Waste Collection Management** — Log pickups linked to bins/routes/vehicles, one-click Complete (empties bin to 5% and resolves overdue alerts), CSV export.
4. **Collection Route Management** — Schedule routes, assign fleet vehicles, set priority & status, CSV export.
5. **Recycling Center Management** — Manage capacities, daily processed tons, coordinates, CSV export.
6. **Waste Processing Plant Management** — Manage composting/biomethanation/WTE plants, load vs capacity, efficiency %, CSV export.
7. **Vehicle & Fleet Management** — Manage vehicles, drivers, registration numbers, operational statuses, CSV export.
8. **Alerts & Notifications** — Rule-based fill threshold (`>= 85%`), inactive bin, and overdue collection alerts with deduplication, acknowledge/resolve workflow, operator broadcasts, and persistent notification log.
9. **Analytics & Reports** — 7-day trend, zone-wise collection bar chart, facility capacity vs load comparison, complaint status breakdown, full audit CSV export, and **Print / Save PDF** report view.
10. **Citizen Complaint Management** — Public citizen submission portal on login screen + admin/operator ticket triage, priority/status filtering, resolution notes, CSV export.
11. **User Management** — Role-based user creation, editing, password updates, and account deletion (admin-only).
12. **Settings** — Configurable critical/warning fill thresholds, overdue window hours, diversion target %, and dark/light theme support.

---

## 7. Known Limitations

- **Simulated Telemetry / Manual Updates:** Bin fill levels and vehicle statuses are updated via the dashboard/API rather than physical IoT hardware or live GPS transponders.
- **Single-Node SQLite:** Ideal for local college demonstration and single-instance deployment; concurrent multi-server production deployments would migrate to PostgreSQL.
- **Map Tiles:** Leaflet uses CartoDB/OpenStreetMap CDN tiles, which require an internet connection to display street basemaps (marker coordinates and popups still function locally).

---

## 8. Suggested Live Demonstration Sequence (5–7 Minutes)

1. **Public Citizen Portal & Login Security:** Open `http://127.0.0.1:5000` -> click **Report a Waste Issue** to submit a citizen complaint without logging in (note the `CMP-XXXX` ticket) -> go back and sign in as `admin` / `Admin@123`.
2. **Overview Dashboard & Real Nashik Map:** Point out KPIs, OpenStreetMap & Satellite map layers, collection route polylines across Panchavati, Satpur Industrial, CIDCO, Ambad, Nashik Road, and Gangapur Road, plus the D/W/M Collection Trend chart.
3. **Rule-Based Alert Automation & Map Picker:** Go to **Waste Bins**, add a new bin `WB-DEMO-01` in `Panchavati` using the interactive map coordinate picker with `92%` fill -> return to **Dashboard** or **Alerts** to show the automatic Critical Capacity Overrun alert and notification badge.
4. **Collection Completion Loop:** Go to **Collections**, log a collection for `WB-DEMO-01`, click **Complete** -> show bin fill level automatically drops to `5%` and the critical alert auto-resolves.
5. **Citizen Complaint Triage:** Go to **Citizen Reports**, locate the submitted `CMP-XXXX` ticket, and update its status to `Resolved` with resolution notes.
6. **Analytics, Print/PDF & CSV Export:** Open **Analytics** to show database-derived charts, click **Print / Save PDF** or **Export CSV**.
7. **Persistence Proof:** Refresh the browser (`F5`) and inspect rows in Supabase Table Editor (or restart `python app.py`) to demonstrate changes persist.
8. **Logout:** Open top-right user menu -> click **Sign Out**.
