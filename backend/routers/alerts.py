"""Alerts and persistent notifications endpoints."""

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field

from backend.database import get_db_connection, utc_now_iso
from backend.security import require_auth, require_operator_or_admin
from backend.services.alert_engine import create_notification, evaluate_alert_rules

router = APIRouter(prefix="/api", tags=["Alerts & Notifications"])


class AlertBroadcastCreate(BaseModel):
    alert_type: str = Field("info", pattern="^(critical|warning|info)$")
    zone: str = Field("All Zones", min_length=2, max_length=80)
    title: str = Field(..., min_length=2, max_length=120)
    description: str = Field(..., min_length=2, max_length=500)


@router.get("/alerts")
def list_alerts(
    alert_type: str = Query(""),
    status_filter: str = Query("", alias="status"),
    zone: str = Query(""),
    _user=Depends(require_auth),
):
    clauses = []
    params = []
    if alert_type.strip():
        clauses.append("a.alert_type = ?")
        params.append(alert_type.strip())
    if status_filter.strip():
        clauses.append("a.status = ?")
        params.append(status_filter.strip())
    if zone.strip():
        clauses.append("a.zone = ?")
        params.append(zone.strip())

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with get_db_connection() as conn:
        rows = conn.execute(
            f"""
            SELECT a.*, u1.username AS acknowledged_by_name, u2.username AS resolved_by_name
            FROM alerts a
            LEFT JOIN users u1 ON a.acknowledged_by = u1.id
            LEFT JOIN users u2 ON a.resolved_by = u2.id
            {where_sql}
            ORDER BY
                CASE a.status WHEN 'open' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END,
                CASE a.alert_type WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,
                a.created_at DESC
            """,
            params,
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


@router.post("/alerts", status_code=status.HTTP_201_CREATED)
def create_broadcast_alert(
    payload: AlertBroadcastCreate, _user=Depends(require_operator_or_admin)
):
    now_iso = utc_now_iso()
    with get_db_connection() as conn:
        cur = conn.execute(
            """
            INSERT INTO alerts (
                alert_type, rule_key, title, description, source_type,
                source_id, zone, status, created_at, updated_at
            ) VALUES (?, NULL, ?, ?, 'broadcast', NULL, ?, 'open', ?, ?)
            """,
            (
                payload.alert_type,
                payload.title.strip(),
                payload.description.strip(),
                payload.zone.strip(),
                now_iso,
                now_iso,
            ),
        )
        alert_id = int(cur.lastrowid)
        create_notification(
            conn,
            category=payload.alert_type,
            title=payload.title.strip(),
            message=f"[{payload.zone}] {payload.description.strip()}",
            alert_id=alert_id,
        )
        row = conn.execute("SELECT * FROM alerts WHERE id = ?", (alert_id,)).fetchone()
    return {"item": dict(row)}


@router.post("/alerts/evaluate")
def run_alert_evaluation(_user=Depends(require_operator_or_admin)):
    with get_db_connection() as conn:
        result = evaluate_alert_rules(conn, force=True)
    return result


@router.post("/alerts/{alert_id}/acknowledge")
def acknowledge_alert(alert_id: int, user=Depends(require_operator_or_admin)):
    now_iso = utc_now_iso()
    with get_db_connection() as conn:
        row = conn.execute("SELECT * FROM alerts WHERE id = ?", (alert_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Alert not found")
        conn.execute(
            """
            UPDATE alerts
            SET status = 'acknowledged', acknowledged_by = ?, updated_at = ?
            WHERE id = ?
            """,
            (user["id"], now_iso, alert_id),
        )
        updated = conn.execute("SELECT * FROM alerts WHERE id = ?", (alert_id,)).fetchone()
    return {"item": dict(updated)}


@router.post("/alerts/{alert_id}/resolve")
def resolve_alert(alert_id: int, user=Depends(require_operator_or_admin)):
    now_iso = utc_now_iso()
    with get_db_connection() as conn:
        row = conn.execute("SELECT * FROM alerts WHERE id = ?", (alert_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Alert not found")
        conn.execute(
            """
            UPDATE alerts
            SET status = 'resolved', resolved_by = ?, resolved_at = ?, updated_at = ?
            WHERE id = ?
            """,
            (user["id"], now_iso, now_iso, alert_id),
        )
        updated = conn.execute("SELECT * FROM alerts WHERE id = ?", (alert_id,)).fetchone()
    return {"item": dict(updated)}


@router.post("/alerts/resolve-all")
def resolve_all_open_alerts(user=Depends(require_operator_or_admin)):
    now_iso = utc_now_iso()
    with get_db_connection() as conn:
        cur = conn.execute(
            """
            UPDATE alerts
            SET status = 'resolved', resolved_by = ?, resolved_at = ?, updated_at = ?
            WHERE status IN ('open', 'acknowledged')
            """,
            (user["id"], now_iso, now_iso),
        )
    return {"resolved_count": cur.rowcount}


@router.delete("/alerts/{alert_id}")
def delete_alert(alert_id: int, _user=Depends(require_operator_or_admin)):
    with get_db_connection() as conn:
        existing = conn.execute("SELECT id FROM alerts WHERE id = ?", (alert_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Alert not found")
        conn.execute("DELETE FROM alerts WHERE id = ?", (alert_id,))
    return {"message": "Alert deleted"}


@router.get("/notifications")
def list_notifications(user=Depends(require_auth)):
    with get_db_connection() as conn:
        rows = conn.execute(
            """
            SELECT * FROM notifications
            WHERE user_id IS NULL OR user_id = ?
            ORDER BY is_read ASC, created_at DESC, id DESC
            LIMIT 40
            """,
            (user["id"],),
        ).fetchall()
        unread = conn.execute(
            """
            SELECT COUNT(*) FROM notifications
            WHERE (user_id IS NULL OR user_id = ?) AND is_read = 0
            """,
            (user["id"],),
        ).fetchone()[0]
    return {"items": [dict(r) for r in rows], "unread_count": unread}


@router.post("/notifications/mark-read")
def mark_notifications_read(user=Depends(require_auth)):
    now_iso = utc_now_iso()
    with get_db_connection() as conn:
        conn.execute(
            """
            UPDATE notifications
            SET is_read = 1, updated_at = ?
            WHERE (user_id IS NULL OR user_id = ?) AND is_read = 0
            """,
            (now_iso, user["id"]),
        )
    return {"message": "All notifications marked as read"}


@router.post("/notifications/{notif_id}/read")
def mark_single_notification_read(notif_id: int, _user=Depends(require_auth)):
    now_iso = utc_now_iso()
    with get_db_connection() as conn:
        conn.execute(
            "UPDATE notifications SET is_read = 1, updated_at = ? WHERE id = ?",
            (now_iso, notif_id),
        )
    return {"message": "Notification marked read"}
