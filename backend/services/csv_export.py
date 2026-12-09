"""CSV generation helpers for exporting database tables."""

import csv
import io
from typing import Iterable, Mapping, Sequence


def rows_to_csv(headers: Sequence[str], rows: Iterable[Mapping]) -> str:
    """Serialize sequence of row mappings into RFC 4180 CSV text."""
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(headers)
    for row in rows:
        writer.writerow([row.get(h, "") if isinstance(row, dict) else row[h] for h in headers])
    return buf.getvalue()
