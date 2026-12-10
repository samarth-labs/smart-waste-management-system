"""Dashboard overview, analytics, global search, and CSV export endpoints."""

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response

from backend.database import get_db_connection
from backend.security import require_auth
from backend.services.alert_engine import evaluate_alert_rules
from backend.services.csv_export import rows_to_csv

router = APIRouter(prefix="/api", tags=["Dashboard & Analytics"])


def _get_thresholds(conn):
    rows = conn.execute(
        "SELECT key, value FROM system_settings WHERE key IN ('bin_fill_critical_threshold', 'bin_fill_warning_threshold', 'recycling_target_pct', 'municipality_name')"
    ).fetchall()
    cfg = {r["key"]: r["value"] for r in rows}
    crit = int(float(cfg.get("bin_fill_critical_threshold", 85)))
    warn = int(float(cfg.get("bin_fill_warning_threshold", 65)))
    target = int(float(cfg.get("recycling_target_pct", 78)))
    city = cfg.get("municipality_name", "Nashik Municipal Corporation")
    return crit, warn, target, city


@router.get("/dashboard/overview")
def get_dashboard_overview(_user=Depends(require_auth)):
    with get_db_connection() as conn:
        evaluate_alert_rules(conn)
        crit_th, warn_th, target_pct, municipality = _get_thresholds(conn)

        # Bins summary
        bins = conn.execute("SELECT * FROM waste_bins ORDER BY bin_code ASC").fetchall()
        total_bins = len(bins)
        active_bins = sum(1 for b in bins if b["status"] == "active")
        inactive_bins = sum(1 for b in bins if b["status"] == "inactive")
        maint_bins = sum(1 for b in bins if b["status"] == "maintenance")
        avg_fill = round(sum(b["fill_level"] for b in bins) / total_bins, 1) if total_bins else 0.0

        empty_cnt = sum(1 for b in bins if b["status"] == "active" and b["fill_level"] < warn_th)
        medium_cnt = sum(1 for b in bins if b["status"] == "active" and warn_th <= b["fill_level"] < crit_th)
        full_cnt = sum(1 for b in bins if b["status"] == "active" and b["fill_level"] >= crit_th)
        off_cnt = inactive_bins + maint_bins

        # Collections summary
        cols = conn.execute("SELECT * FROM collection_records").fetchall()
        total_collections = len(cols)
        completed_collections = sum(1 for c in cols if c["status"] == "completed")
        pending_collections = sum(1 for c in cols if c["status"] in ("pending", "in_progress", "overdue"))
        overdue_collections = sum(1 for c in cols if c["status"] == "overdue")
        total_waste_tons = round(sum(c["weight_tons"] for c in cols if c["status"] == "completed"), 1)

        # Today's collections
        today_prefix = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        collections_today = sum(
            1 for c in cols
            if c["status"] == "completed" and (c["collected_at"] or "").startswith(today_prefix)
        )
        scheduled_today = sum(
            1 for c in cols
            if (c["scheduled_at"] or "").startswith(today_prefix) or (c["collected_at"] or "").startswith(today_prefix)
        )

        # Recycling Centers & Plants
        rc_rows = conn.execute("SELECT * FROM recycling_centers ORDER BY id ASC").fetchall()
        pp_rows = conn.execute("SELECT * FROM processing_plants ORDER BY id ASC").fetchall()
        rc_processed = round(sum(r["processed_today_tons"] for r in rc_rows), 1)
        rc_capacity = round(sum(r["capacity_tons_day"] for r in rc_rows), 1)
        recyclable_organic_tons = sum(
            c["weight_tons"]
            for c in cols
            if c["status"] == "completed" and c["waste_type"] in ("Recyclable", "Organic")
        )
        recycling_rate = round((recyclable_organic_tons / total_waste_tons) * 100, 1) if total_waste_tons > 0 else 0.0

        # Fleet status
        vehicles = conn.execute("SELECT * FROM vehicles").fetchall()
        fleet = {
            "total": len(vehicles),
            "en_route": sum(1 for v in vehicles if v["status"] == "en_route"),
            "returning": sum(1 for v in vehicles if v["status"] == "returning"),
            "maintenance": sum(1 for v in vehicles if v["status"] == "maintenance"),
            "idle": sum(1 for v in vehicles if v["status"] == "idle"),
        }

        # Waste Mix from completed collections
        mix_counts = {"Organic": 0.0, "Recyclable": 0.0, "General": 0.0, "Hazardous": 0.0, "Other": 0.0}
        for c in cols:
            if c["status"] == "completed":
                wt = c["waste_type"] if c["waste_type"] in mix_counts else "Other"
                mix_counts[wt] += c["weight_tons"]
        mix_total = sum(mix_counts.values())
        waste_mix = {
            k: round((v / mix_total) * 100, 1) if mix_total > 0 else 0.0
            for k, v in mix_counts.items()
        }

        # Trend series (last 7 days from collection_records)
        now_utc = datetime.now(timezone.utc)
        daily_labels, daily_vals = [], []
        for offset in range(6, -1, -1):
            day = (now_utc - timedelta(days=offset)).date()
            day_str = day.strftime("%Y-%m-%d")
            day_lbl = day.strftime("%d %b")
            day_sum = sum(
                c["weight_tons"]
                for c in cols
                if c["status"] == "completed" and (c["collected_at"] or c["scheduled_at"] or "").startswith(day_str)
            )
            daily_labels.append(day_lbl)
            daily_vals.append(round(day_sum, 2))

        # Weekly buckets (last 4 weeks)
        weekly_labels, weekly_vals = [], []
        for w in range(3, -1, -1):
            w_end = (now_utc - timedelta(days=w * 7)).date()
            w_start = w_end - timedelta(days=6)
            w_sum = 0.0
            for c in cols:
                if c["status"] != "completed":
                    continue
                ds = (c["collected_at"] or c["scheduled_at"] or "")[:10]
                if ds and w_start.strftime("%Y-%m-%d") <= ds <= w_end.strftime("%Y-%m-%d"):
                    w_sum += c["weight_tons"]
            weekly_labels.append(f"W{4 - w}")
            weekly_vals.append(round(w_sum, 2))

        # Monthly buckets (last 6 months)
        monthly_labels, monthly_vals = [], []
        for m in range(5, -1, -1):
            # Approximate month stepping
            year = now_utc.year
            month = now_utc.month - m
            while month <= 0:
                month += 12
                year -= 1
            ym = f"{year:04d}-{month:02d}"
            m_lbl = datetime(year, month, 1).strftime("%b")
            m_sum = sum(
                c["weight_tons"]
                for c in cols
                if c["status"] == "completed" and (c["collected_at"] or c["scheduled_at"] or "").startswith(ym)
            )
            monthly_labels.append(m_lbl)
            monthly_vals.append(round(m_sum, 2))

        # Sector / Zone Performance derived from bins + collections
        zone_stats = {}
        for b in bins:
            z = b["zone"]
            if z not in zone_stats:
                zone_stats[z] = {"zone": z, "bins": 0, "active_bins": 0, "avg_fill": 0.0, "fill_sum": 0, "collected_tons": 0.0}
            zone_stats[z]["bins"] += 1
            if b["status"] == "active":
                zone_stats[z]["active_bins"] += 1
            zone_stats[z]["fill_sum"] += b["fill_level"]
        for c in cols:
            if c["status"] == "completed":
                z = c["zone"]
                if z not in zone_stats:
                    zone_stats[z] = {"zone": z, "bins": 0, "active_bins": 0, "avg_fill": 0.0, "fill_sum": 0, "collected_tons": 0.0}
                zone_stats[z]["collected_tons"] = round(zone_stats[z]["collected_tons"] + c["weight_tons"], 1)

        sectors = []
        for z, s in zone_stats.items():
            avg_z_fill = s["fill_sum"] / s["bins"] if s["bins"] else 0
            active_ratio = (s["active_bins"] / s["bins"]) * 100 if s["bins"] else 100
            score = max(35, min(99, round((active_ratio * 0.6) + ((100 - avg_z_fill) * 0.4))))
            sectors.append(
                {
                    "zone": z,
                    "score": score,
                    "bins": s["bins"],
                    "avg_fill": round(avg_z_fill, 1),
                    "collected_tons": s["collected_tons"],
                }
            )
        sectors.sort(key=lambda x: x["score"], reverse=True)

        # Open alerts & unread notifications count
        open_alerts = conn.execute(
            "SELECT * FROM alerts WHERE status IN ('open', 'acknowledged') ORDER BY CASE alert_type WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, created_at DESC LIMIT 20"
        ).fetchall()
        unread_notifications = conn.execute(
            "SELECT COUNT(*) FROM notifications WHERE is_read = 0"
        ).fetchone()[0]

        # Open complaints count
        open_complaints = conn.execute(
            "SELECT COUNT(*) FROM citizen_reports WHERE status IN ('open', 'in_progress')"
        ).fetchone()[0]

        routes = conn.execute(
            """
            SELECT r.*, v.vehicle_code, v.driver_name
            FROM routes r LEFT JOIN vehicles v ON r.vehicle_id = v.id
            ORDER BY r.id ASC
            """
        ).fetchall()

    return {
        "municipality_name": municipality,
        "thresholds": {"critical": crit_th, "warning": warn_th, "target_pct": target_pct},
        "kpis": {
            "total_waste_tons": total_waste_tons,
            "total_bins": total_bins,
            "active_bins": active_bins,
            "inactive_bins": inactive_bins,
            "maint_bins": maint_bins,
            "avg_fill_level": avg_fill,
            "full_bins": full_cnt,
            "collections_today": collections_today,
            "scheduled_today": max(scheduled_today, collections_today),
            "total_collections": total_collections,
            "completed_collections": completed_collections,
            "pending_collections": pending_collections,
            "overdue_collections": overdue_collections,
            "recycling_rate": recycling_rate,
            "rc_processed_tons": rc_processed,
            "rc_capacity_tons": rc_capacity,
            "open_complaints": open_complaints,
        },
        "bin_breakdown": {
            "empty": empty_cnt,
            "medium": medium_cnt,
            "full": full_cnt,
            "offline": off_cnt,
            "active": active_bins,
        },
        "fleet": fleet,
        "waste_mix": waste_mix,
        "trends": {
            "daily": {"labels": daily_labels, "data": daily_vals},
            "weekly": {"labels": weekly_labels, "data": weekly_vals},
            "monthly": {"labels": monthly_labels, "data": monthly_vals},
        },
        "sectors": sectors,
        "recycling_centers": [dict(r) for r in rc_rows],
        "processing_plants": [dict(p) for p in pp_rows],
        "bins": [dict(b) for b in bins],
        "routes": [dict(r) for r in routes],
        "alerts": [dict(a) for a in open_alerts],
        "unread_notifications": unread_notifications,
    }


@router.get("/citizen/overview")
def get_citizen_overview(user=Depends(require_auth)):
    """Return Nashik public bins, recycling hubs, ward pickup routes, and the citizen's complaints."""
    with get_db_connection() as conn:
        bins = conn.execute(
            "SELECT id, bin_code, location, zone, waste_type, fill_level, status, latitude, longitude, last_collected_at FROM waste_bins WHERE status = 'active' ORDER BY zone, bin_code"
        ).fetchall()
        rcs = conn.execute(
            "SELECT id, center_code, name, zone, address, capacity_tons_day, used_tons_day, status, latitude, longitude FROM recycling_centers ORDER BY id"
        ).fetchall()
        routes = conn.execute(
            """
            SELECT r.id, r.route_code, r.name, r.zone, r.scheduled_time, r.priority, r.stops_count, r.status, v.vehicle_code
            FROM routes r
            LEFT JOIN vehicles v ON r.vehicle_id = v.id
            ORDER BY r.scheduled_time ASC
            """
        ).fetchall()
        my_reports = conn.execute(
            """
            SELECT c.*, b.bin_code
            FROM citizen_reports c
            LEFT JOIN waste_bins b ON c.bin_id = b.id
            WHERE c.submitted_by = ?
            ORDER BY c.created_at DESC
            """,
            (user["id"],),
        ).fetchall()
    reports_list = [dict(r) for r in my_reports]
    return {
        "bins": [dict(b) for b in bins],
        "recycling_centers": [dict(r) for r in rcs],
        "routes": [dict(rt) for rt in routes],
        "complaints": reports_list,
        "summary": {
            "total": len(reports_list),
            "open": sum(1 for r in reports_list if r["status"] == "open"),
            "in_progress": sum(1 for r in reports_list if r["status"] == "in_progress"),
            "resolved": sum(1 for r in reports_list if r["status"] == "resolved"),
        },
    }


@router.get("/analytics")
def get_analytics(_user=Depends(require_auth)):
    """Comprehensive database-derived analytics for the Analytics & Reports module."""
    with get_db_connection() as conn:
        crit_th, _, _, _ = _get_thresholds(conn)
        bins = conn.execute("SELECT * FROM waste_bins").fetchall()
        cols = conn.execute("SELECT * FROM collection_records").fetchall()
        rcs = conn.execute("SELECT * FROM recycling_centers").fetchall()
        plants = conn.execute("SELECT * FROM processing_plants").fetchall()
        vehicles = conn.execute("SELECT * FROM vehicles").fetchall()
        complaints = conn.execute("SELECT * FROM citizen_reports").fetchall()
        routes = conn.execute("SELECT * FROM routes").fetchall()

        total_bins = len(bins)
        active_bins = sum(1 for b in bins if b["status"] == "active")
        inactive_bins = sum(1 for b in bins if b["status"] != "active")
        avg_fill = round(sum(b["fill_level"] for b in bins) / total_bins, 1) if total_bins else 0.0
        full_bins = sum(1 for b in bins if b["fill_level"] >= crit_th)

        # Waste collection by area
        area_map = {}
        for c in cols:
            if c["status"] == "completed":
                area_map[c["zone"]] = round(area_map.get(c["zone"], 0.0) + c["weight_tons"], 2)
        by_area = sorted(
            [{"zone": z, "tons": t} for z, t in area_map.items()],
            key=lambda x: x["tons"],
            reverse=True,
        )

        # Collections over time (last 7 days)
        now_utc = datetime.now(timezone.utc)
        over_time = []
        for offset in range(6, -1, -1):
            day = (now_utc - timedelta(days=offset)).date()
            ds = day.strftime("%Y-%m-%d")
            tons = sum(
                c["weight_tons"]
                for c in cols
                if c["status"] == "completed" and (c["collected_at"] or c["scheduled_at"] or "").startswith(ds)
            )
            over_time.append({"date": day.strftime("%d %b"), "tons": round(tons, 2)})

        # Recycling & processing stats
        total_rc_cap = sum(r["capacity_tons_day"] for r in rcs)
        total_rc_used = sum(r["used_tons_day"] for r in rcs)
        total_rc_proc = sum(r["processed_today_tons"] for r in rcs)
        total_plant_cap = sum(p["capacity_tons_day"] for p in plants)
        total_plant_load = sum(p["current_load_tons"] for p in plants)
        avg_plant_eff = round(sum(p["efficiency_pct"] for p in plants) / len(plants), 1) if plants else 0.0

        # Vehicle utilization
        active_vehicles = sum(1 for v in vehicles if v["status"] in ("en_route", "returning"))
        veh_util_pct = round((active_vehicles / len(vehicles)) * 100, 1) if vehicles else 0.0

        # Complaint statistics
        comp_by_status = {"open": 0, "in_progress": 0, "resolved": 0, "rejected": 0}
        comp_by_cat = {}
        for cmp in complaints:
            st = cmp["status"]
            comp_by_status[st] = comp_by_status.get(st, 0) + 1
            cat = cmp["category"]
            comp_by_cat[cat] = comp_by_cat.get(cat, 0) + 1

    return {
        "summary": {
            "total_bins": total_bins,
            "active_bins": active_bins,
            "inactive_bins": inactive_bins,
            "avg_fill_level": avg_fill,
            "full_bins": full_bins,
            "total_collections": len(cols),
            "completed_collections": sum(1 for c in cols if c["status"] == "completed"),
            "pending_collections": sum(1 for c in cols if c["status"] in ("pending", "in_progress", "overdue")),
            "overdue_collections": sum(1 for c in cols if c["status"] == "overdue"),
            "total_routes": len(routes),
            "total_vehicles": len(vehicles),
            "vehicle_utilization_pct": veh_util_pct,
            "total_complaints": len(complaints),
        },
        "by_area": by_area,
        "over_time": over_time,
        "facilities": {
            "recycling_capacity_tpd": round(total_rc_cap, 1),
            "recycling_used_tpd": round(total_rc_used, 1),
            "recycling_processed_today": round(total_rc_proc, 1),
            "plant_capacity_tpd": round(total_plant_cap, 1),
            "plant_current_load": round(total_plant_load, 1),
            "plant_avg_efficiency": avg_plant_eff,
        },
        "complaints": {
            "by_status": comp_by_status,
            "by_category": comp_by_cat,
        },
    }


@router.get("/dashboard/search")
def global_search(q: str = Query("", min_length=1, max_length=100), _user=Depends(require_auth)):
    term = f"%{q.strip()}%"
    results = []
    with get_db_connection() as conn:
        for b in conn.execute(
            "SELECT id, bin_code, location, zone, fill_level, status FROM waste_bins WHERE bin_code LIKE ? OR location LIKE ? OR zone LIKE ? LIMIT 5",
            (term, term, term),
        ).fetchall():
            badge = "Offline" if b["status"] != "active" else ("Critical" if b["fill_level"] >= 85 else ("Warning" if b["fill_level"] >= 65 else "Normal"))
            results.append({"module": "bins", "icon": "fa-dumpster", "label": b["bin_code"], "meta": f"{b['location']} ({b['zone']})", "status": badge})

        for r in conn.execute(
            "SELECT route_code, name, zone, status FROM routes WHERE route_code LIKE ? OR name LIKE ? OR zone LIKE ? LIMIT 3",
            (term, term, term),
        ).fetchall():
            results.append({"module": "routes", "icon": "fa-route", "label": f"{r['route_code']} {r['name']}", "meta": r["zone"], "status": r["status"].title()})

        for v in conn.execute(
            "SELECT vehicle_code, registration_no, assigned_zone, status FROM vehicles WHERE vehicle_code LIKE ? OR registration_no LIKE ? OR driver_name LIKE ? LIMIT 3",
            (term, term, term),
        ).fetchall():
            results.append({"module": "vehicles", "icon": "fa-truck-fast", "label": v["vehicle_code"], "meta": f"{v['registration_no']} — {v['assigned_zone']}", "status": v["status"].replace("_", " ").title()})

        for rc in conn.execute(
            "SELECT center_code, name, zone, status FROM recycling_centers WHERE center_code LIKE ? OR name LIKE ? OR zone LIKE ? LIMIT 3",
            (term, term, term),
        ).fetchall():
            results.append({"module": "recycling", "icon": "fa-recycle", "label": f"{rc['center_code']} {rc['name']}", "meta": rc["zone"], "status": rc["status"].title()})

        for pp in conn.execute(
            "SELECT plant_code, name, zone, status FROM processing_plants WHERE plant_code LIKE ? OR name LIKE ? OR zone LIKE ? LIMIT 3",
            (term, term, term),
        ).fetchall():
            results.append({"module": "processing", "icon": "fa-industry", "label": f"{pp['plant_code']} {pp['name']}", "meta": pp["zone"], "status": pp["status"].title()})

        for c in conn.execute(
            "SELECT ticket_code, category, zone, status FROM citizen_reports WHERE ticket_code LIKE ? OR citizen_name LIKE ? OR location LIKE ? LIMIT 3",
            (term, term, term),
        ).fetchall():
            results.append({"module": "complaints", "icon": "fa-message", "label": c["ticket_code"], "meta": f"{c['category']} — {c['zone']}", "status": c["status"].replace("_", " ").title()})

    return {"items": results[:12]}


@router.get("/export/{dataset}")
def export_csv(dataset: str, _user=Depends(require_auth)):
    """Export requested database table or summary report as CSV."""
    queries = {
        "bins": (
            "smartwaste_bins.csv",
            "SELECT bin_code, location, zone, waste_type, capacity_liters, fill_level, status, latitude, longitude, last_collected_at, updated_at FROM waste_bins ORDER BY bin_code",
        ),
        "collections": (
            "smartwaste_collections.csv",
            """
            SELECT c.record_code, b.bin_code, r.route_code, v.vehicle_code, c.zone,
                   c.waste_type, c.weight_tons, c.scheduled_at, c.collected_at, c.status, c.notes
            FROM collection_records c
            LEFT JOIN waste_bins b ON c.bin_id = b.id
            LEFT JOIN routes r ON c.route_id = r.id
            LEFT JOIN vehicles v ON c.vehicle_id = v.id
            ORDER BY c.scheduled_at DESC
            """,
        ),
        "routes": (
            "smartwaste_routes.csv",
            """
            SELECT r.route_code, r.name, r.zone, v.vehicle_code, r.scheduled_time,
                   r.priority, r.estimated_distance_km, r.stops_count, r.status
            FROM routes r LEFT JOIN vehicles v ON r.vehicle_id = v.id
            ORDER BY r.route_code
            """,
        ),
        "recycling_centers": (
            "smartwaste_recycling_centers.csv",
            "SELECT center_code, name, zone, address, capacity_tons_day, used_tons_day, processed_today_tons, status, latitude, longitude FROM recycling_centers ORDER BY center_code",
        ),
        "processing_plants": (
            "smartwaste_processing_plants.csv",
            "SELECT plant_code, name, plant_type, zone, address, capacity_tons_day, current_load_tons, efficiency_pct, status, latitude, longitude FROM processing_plants ORDER BY plant_code",
        ),
        "vehicles": (
            "smartwaste_vehicles.csv",
            "SELECT vehicle_code, registration_no, vehicle_type, driver_name, driver_phone, assigned_zone, capacity_tons, status FROM vehicles ORDER BY vehicle_code",
        ),
        "alerts": (
            "smartwaste_alerts.csv",
            "SELECT id, alert_type, title, description, source_type, zone, status, created_at, resolved_at FROM alerts ORDER BY created_at DESC",
        ),
        "complaints": (
            "smartwaste_complaints.csv",
            "SELECT ticket_code, citizen_name, citizen_phone, zone, location, category, priority, status, resolution_notes, created_at FROM citizen_reports ORDER BY created_at DESC",
        ),
    }

    with get_db_connection() as conn:
        if dataset in ("overview", "full_audit"):
            bins_cnt = conn.execute("SELECT COUNT(*) FROM waste_bins").fetchone()[0]
            active_bins = conn.execute("SELECT COUNT(*) FROM waste_bins WHERE status='active'").fetchone()[0]
            avg_fill = conn.execute("SELECT COALESCE(ROUND(AVG(fill_level),1), 0) FROM waste_bins").fetchone()[0]
            cols_done = conn.execute("SELECT COUNT(*) FROM collection_records WHERE status='completed'").fetchone()[0]
            cols_pend = conn.execute("SELECT COUNT(*) FROM collection_records WHERE status!='completed'").fetchone()[0]
            tons = conn.execute("SELECT COALESCE(ROUND(SUM(weight_tons),1), 0) FROM collection_records WHERE status='completed'").fetchone()[0]
            rc_cnt = conn.execute("SELECT COUNT(*) FROM recycling_centers").fetchone()[0]
            pp_cnt = conn.execute("SELECT COUNT(*) FROM processing_plants").fetchone()[0]
            veh_cnt = conn.execute("SELECT COUNT(*) FROM vehicles").fetchone()[0]
            cmp_open = conn.execute("SELECT COUNT(*) FROM citizen_reports WHERE status IN ('open','in_progress')").fetchone()[0]
            summary_rows = [
                {"metric": "Total Waste Bins", "value": bins_cnt},
                {"metric": "Active Waste Bins", "value": active_bins},
                {"metric": "Average Bin Fill Level (%)", "value": avg_fill},
                {"metric": "Completed Collections", "value": cols_done},
                {"metric": "Pending / Overdue Collections", "value": cols_pend},
                {"metric": "Total Waste Collected (Tons)", "value": tons},
                {"metric": "Recycling Centers", "value": rc_cnt},
                {"metric": "Processing Plants", "value": pp_cnt},
                {"metric": "Fleet Vehicles", "value": veh_cnt},
                {"metric": "Open Citizen Complaints", "value": cmp_open},
            ]
            csv_text = rows_to_csv(["metric", "value"], summary_rows)
            filename = f"smartwaste_{dataset}.csv"
        elif dataset in queries:
            filename, sql = queries[dataset]
            rows = [dict(r) for r in conn.execute(sql).fetchall()]
            headers = list(rows[0].keys()) if rows else ["empty"]
            csv_text = rows_to_csv(headers, rows)
        else:
            raise HTTPException(status_code=404, detail="Unknown export dataset")

    return Response(
        content=csv_text,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
