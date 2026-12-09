"""Standalone database initialization and seeding CLI script."""

from backend.config import DATABASE_URL, DB_PATH
from backend.database import get_db_connection, init_schema, seed_initial_data
from backend.services.alert_engine import evaluate_alert_rules


def main() -> None:
    with get_db_connection(DB_PATH) as conn:
        init_schema(conn)
        seeded = seed_initial_data(conn)
        rule_result = evaluate_alert_rules(conn, force=True)

    target = "Supabase PostgreSQL" if DATABASE_URL else str(DB_PATH)
    print(f"Database initialized at: {target}")
    print(f"Seeded sample data: {'Yes' if seeded else 'Skipped (already populated)'}")
    print(f"Alert rule check created {len(rule_result.get('created', []))} alert(s).")


if __name__ == "__main__":
    main()
