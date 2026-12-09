# Project Report: SmartWaste — Nashik Smart Waste Management Operations Dashboard

## 1. Executive Summary
**SmartWaste** is a full-stack municipal waste management operations web application tailored for **Nashik Municipal Corporation (NMC)**. It centralizes monitoring and management of urban waste bins, collection schedules, vehicle fleets, collection routes, recycling centers, processing plants, citizen complaints, rule-based operational alerts, and analytical reporting backed by **Supabase PostgreSQL** (with automatic offline **SQLite** fallback).

## 2. Technology Stack
- **Frontend:** HTML5, Tailwind CSS, JavaScript (ES6), Chart.js, Leaflet.js (OpenStreetMap + Satellite), Font Awesome
- **Backend:** Python 3, FastAPI, Uvicorn, Pydantic
- **Database:** Supabase PostgreSQL (`psycopg` v3 pooled connection) + SQLite3 offline fallback, with Foreign Key constraints and Partial Unique Indexes
- **Security:** PBKDF2-HMAC-SHA256 salted password hashing, HMAC-signed `HttpOnly` session cookies, Role-Based Access Control (`admin`, `operator`, `viewer`), self-service password change

## 3. Entity-Relationship (ER) Diagram

```mermaid
erDiagram
    users ||--o{ alerts : acknowledges_resolves
    users ||--o{ notifications : receives
    users ||--o{ citizen_reports : assigned_to
    vehicles ||--o{ routes : assigned_to
    vehicles ||--o{ collection_records : executes
    routes ||--o{ collection_records : covers
    waste_bins ||--o{ collection_records : collected_in
    waste_bins ||--o{ citizen_reports : linked_to
    alerts ||--o{ notifications : triggers

    users {
        int id PK
        text username UK
        text full_name
        text email UK
        text password_hash
        text role
        text zone
        text status
    }
    waste_bins {
        int id PK
        text bin_code UK
        text location
        text zone
        text waste_type
        int capacity_liters
        int fill_level
        text status
        real latitude
        real longitude
    }
    vehicles {
        int id PK
        text vehicle_code UK
        text registration_no UK
        text vehicle_type
        text driver_name
        text assigned_zone
        real capacity_tons
        text status
    }
    routes {
        int id PK
        text route_code UK
        text name
        text zone
        int vehicle_id FK
        text scheduled_time
        text priority
        text status
    }
    collection_records {
        int id PK
        text record_code UK
        int bin_id FK
        int route_id FK
        int vehicle_id FK
        text zone
        text waste_type
        real weight_tons
        text status
    }
    recycling_centers {
        int id PK
        text center_code UK
        text name
        text zone
        real capacity_tons_day
        real used_tons_day
        real processed_today_tons
        text status
    }
    processing_plants {
        int id PK
        text plant_code UK
        text name
        text plant_type
        text zone
        real capacity_tons_day
        real current_load_tons
        real efficiency_pct
        text status
    }
    alerts {
        int id PK
        text alert_type
        text rule_key
        text title
        text status
        int acknowledged_by FK
        int resolved_by FK
    }
    notifications {
        int id PK
        int user_id FK
        int alert_id FK
        text category
        text title
        int is_read
    }
    citizen_reports {
        int id PK
        text ticket_code UK
        text citizen_name
        text zone
        text category
        int bin_id FK
        text priority
        text status
        int assigned_to FK
    }
    system_settings {
        text key PK
        text value
        text description
    }
```

## 4. Verification & Testing Checklist
- [x] Backend server starts cleanly on `http://127.0.0.1:5000`
- [x] Both Supabase PostgreSQL and offline SQLite modes initialize all 11 tables and seed Nashik data without duplication on restart
- [x] Unauthenticated API requests return HTTP `401 Unauthorized` (while public citizen complaint portal allows `POST /api/complaints/public`)
- [x] Admin login, session persistence, self-service password change, and logout work via `HttpOnly` signed cookies
- [x] Dashboard KPIs, Leaflet OpenStreetMap/Satellite map markers, route polylines, coordinate picker, and Chart.js charts load live database records
- [x] Full CRUD verified for Waste Bins, Collections, Routes, Recycling Centers, Processing Plants, Vehicles, Citizen Complaints, Users, and Settings
- [x] Rule-based alert engine generates capacity/inactive/overdue alerts without duplicate unresolved rows
- [x] CSV export endpoints and Print / Save PDF analytics report work across operational datasets
- [x] Responsive UI supports desktop, tablet, and mobile viewports with Light and Dark modes
