"""Rule-based alert evaluation, deduplication, and notification generation."""

import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List

from backend.database import utc_now_iso


def _get_setting_int(conn: sqlite3.Connection, key: str, default: int) -> int:
    row = conn.execute("SELECT value FROM system_settings WHERE key = ?", (key,)).fetchone()
    if not row:
        return default
    try:
        return int(float(row["value"]))
    except (TypeError, ValueError):
        return default


def _get_setting_bool(conn: sqlite3.Connection, key: str, default: bool = True) -> bool:
    row = conn.execute("SELECT value FROM system_settings WHERE key = ?", (key,)).fetchone()
    if not row:
        return default
    return str(row["value"]).strip().lower() in ("1", "true", "yes", "on")


def create_notification(
    conn: sqlite3.Connection,
    category: str,
    title: str,
    message: str,
    alert_id: int | None = None,
    user_id: int | None = None,
) -> int:
    """Persist a notification record."""
    now_iso = utc_now_iso()
    cur = conn.execute(
        """
        INSERT INTO notifications (user_id, alert_id, category, title, message, is_read, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 0, ?, ?)
        """,
        (user_id, alert_id, category, title, message, now_iso, now_iso),
    )
    return int(cur.lastrowid)


def _ensure_rule_alert(
    conn: sqlite3.Connection,
    rule_key: str,
    alert_type: str,
    title: str,
    description: str,
    source_type: str,
    source_id: int | None,
    zone: str,
) -> Dict[str, Any] | None:
    """Insert an alert if no unresolved alert exists for the given rule_key."""
    existing = conn.execute(
        """
        SELECT id FROM alerts
        WHERE rule_key = ? AND status IN ('open', 'acknowledged')
        """,
        (rule_key,),
    ).fetchone()
    if existing:
        return None

    now_iso = utc_now_iso()
    cur = conn.execute(
        """
        INSERT INTO alerts (
            alert_type, rule_key, title, description, source_type, source_id,
            zone, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)
        """,
        (alert_type, rule_key, title, description, source_type, source_id, zone, now_iso, now_iso),
    )
    alert_id = int(cur.lastrowid)
    create_notification(
        conn,
        category=alert_type,
        title=title,
        message=description,
        alert_id=alert_id,
    )
    return {"id": alert_id, "rule_key": rule_key, "title": title, "alert_type": alert_type}


def resolve_alerts_for_rule_prefix(conn: sqlite3.Connection, rule_key: str) -> None:
    """Resolve any open/acknowledged alert matching an exact rule_key when condition clears."""
    now_iso = utc_now_iso()
    conn.execute(
        """
        UPDATE alerts
        SET status = 'resolved', resolved_at = ?, updated_at = ?
        WHERE rule_key = ? AND status IN ('open', 'acknowledged')
        """,
        (now_iso, now_iso, rule_key),
    )


def evaluate_alert_rules(conn: sqlite3.Connection, force: bool = False) -> Dict[str, Any]:
    """Evaluate bin fill threshold, inactive bins, and overdue collections.

    Prevents duplicate unresolved alerts using unique rule_key checks.
    """
    if not force and not _get_setting_bool(conn, "auto_alert_rules", True):
        return {"evaluated": False, "created": [], "overdue_marked": 0}

    critical_threshold = _get_setting_int(conn, "bin_fill_critical_threshold", 85)
    overdue_hours = _get_setting_int(conn, "collection_overdue_hours", 4)
    now = datetime.now(timezone.utc)
    now_iso = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    overdue_cutoff = (now - timedelta(hours=overdue_hours)).strftime("%Y-%m-%dT%H:%M:%SZ")

    created: List[Dict[str, Any]] = []

    # 1. Check bin fill levels and inactive bins
    bins = conn.execute(
        "SELECT id, bin_code, location, zone, fill_level, status FROM waste_bins"
    ).fetchall()

    for b in bins:
        fill_rule = f"bin_full:{b['id']}"
        inactive_rule = f"bin_inactive:{b['id']}"

        if b["status"] == "active" and b["fill_level"] >= critical_threshold:
            res = _ensure_rule_alert(
                conn,
                rule_key=fill_rule,
                alert_type="critical",
                title=f"Capacity Overrun: {b['bin_code']}",
                description=f"Bin {b['bin_code']} at {b['fill_level']}% fill ({b['location']}, {b['zone']}). Threshold: {critical_threshold}%.",
                source_type="bin",
                source_id=b["id"],
                zone=b["zone"],
            )
            if res:
                created.append(res)
        elif b["fill_level"] < critical_threshold:
            resolve_alerts_for_rule_prefix(conn, fill_rule)

        if b["status"] == "inactive":
            res = _ensure_rule_alert(
                conn,
                rule_key=inactive_rule,
                alert_type="warning",
                title=f"Inactive Bin: {b['bin_code']}",
                description=f"Bin {b['bin_code']} ({b['location']}, {b['zone']}) is marked inactive.",
                source_type="bin",
                source_id=b["id"],
                zone=b["zone"],
            )
            if res:
                created.append(res)
        else:
            resolve_alerts_for_rule_prefix(conn, inactive_rule)

    # 2. Identify overdue collections (pending past scheduled_at + overdue_hours)
    overdue_rows = conn.execute(
        """
        SELECT id, record_code, zone, scheduled_at, status
        FROM collection_records
        WHERE status IN ('pending', 'overdue') AND scheduled_at < ?
        """,
        (overdue_cutoff,),
    ).fetchall()

    overdue_marked = 0
    for c in overdue_rows:
        if c["status"] == "pending":
            conn.execute(
                "UPDATE collection_records SET status = 'overdue', updated_at = ? WHERE id = ?",
                (now_iso, c["id"]),
            )
            overdue_marked += 1

        res = _ensure_rule_alert(
            conn,
            rule_key=f"collection_overdue:{c['id']}",
            alert_type="warning",
            title=f"Overdue Collection: {c['record_code']}",
            description=f"Collection {c['record_code']} in {c['zone']} scheduled at {c['scheduled_at']} is overdue.",
            source_type="collection",
            source_id=c["id"],
            zone=c["zone"],
        )
        if res:
            created.append(res)

    return {"evaluated": True, "created": created, "overdue_marked": overdue_marked}
