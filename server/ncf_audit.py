"""Single-use reader for the file audit trail of a verified, immutable NCF."""

from contextlib import closing
from datetime import datetime
import json
from pathlib import Path
import re
import resource
import sqlite3
import sys

MAX_ROWS = 10_000
MAX_BYTES = 4 * 1024**2
TABLES = {
    "Trails": ("TrailID", "TrailTime", "ComputerName", "SWVersion", "UserName"),
    "TrailAction": ("ActionID", "Action", "Comments"),
    "TrailValue": ("TrailID", "ActionID", "SampleIDs"),
}


def records(db, table):
    # Never use a view, virtual table, generated column or shadowed rowid.
    fields = TABLES[table]
    kind = db.execute(
        "SELECT type, wr FROM pragma_table_list WHERE schema='main' AND name=?",
        (table,),
    ).fetchone()
    if kind != ("table", 0):
        raise ValueError
    columns = list(db.execute("SELECT name, hidden FROM pragma_table_xinfo(?)", (table,)))
    if {name for name, hidden in columns if not hidden} != set(fields) or len(columns) != len(fields):
        raise ValueError
    # Table and column names come only from TABLES. Read at most one extra
    # row to reject oversized tables before any joins, sorting or output.
    query = f"SELECT rowid, {','.join(fields)} FROM main.{table} NOT INDEXED LIMIT ?"
    for index, row in enumerate(db.execute(query, (MAX_ROWS + 1,))):
        if index == MAX_ROWS:
            raise ValueError
        yield row


def identifier(value):
    if type(value) is not int or value < 0:
        raise ValueError
    return value


def text(value, limit=256):
    if value is None:
        return ""
    if not isinstance(value, str) or len(value) > limit or "\0" in value:
        raise ValueError
    return value


def timestamp(value):
    if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}", text(value)):
        raise ValueError
    datetime.fromisoformat(value)  # Validate the calendar without changing the source clock.
    return value


def audit(db):
    trails = {}
    for _, key, time, computer, version, user in records(db, "Trails"):
        if identifier(key) in trails:
            raise ValueError
        trails[key] = dict(trailId=str(key), time=timestamp(time), computer=text(computer),
                           version=text(version), user=text(user))
    actions = {}
    for _, key, action, comments in records(db, "TrailAction"):
        if identifier(key) in actions or not text(action).strip():
            raise ValueError
        actions[key] = dict(actionId=str(key), action=action, comments=text(comments, 4096))

    # Multiple operations can share one trail (or the same time). Keep their
    # insertion order and the historical ID list, even for removed samples.
    rows = []
    seen = set()
    for rowid, trail, action, ids in records(db, "TrailValue"):
        if identifier(trail) not in trails or identifier(action) not in actions:
            raise ValueError
        ids = text(ids, 4096)
        if ids and not re.fullmatch(r"[0-9]+(?:,[0-9]+)*", ids):
            raise ValueError
        rows.append((trail, rowid, action, ids))
        seen.add(trail)
    if seen != trails.keys():
        raise ValueError
    for trail, _, action, ids in sorted(rows):
        yield dict(**trails[trail], **actions[action], sampleIds=ids)


def read(path, sha):
    if not all(re.fullmatch("[0-9a-f]{64}", value) for value in (path.name, sha)):
        raise ValueError
    output = bytearray(f'{{"source":"{path.name}","sha":"{sha}","rows":['.encode())
    uri = path.as_uri() + "?mode=ro&immutable=1"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA temp_store=MEMORY")
        db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 32768)
        for index, row in enumerate(audit(db)):
            if index:
                output.extend(b",")
            output.extend(json.dumps(row, ensure_ascii=False, separators=(",", ":")).encode())
            if len(output) + 2 > MAX_BYTES:
                raise ValueError
    output.extend(b"]}")
    return output


if __name__ == "__main__":
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_AS, (192 * 1024**2,) * 2)
    resource.setrlimit(resource.RLIMIT_CPU, (4, 5))
    try:
        result = read(Path(sys.argv[1]), sys.argv[2])
    except (ValueError, OSError, sqlite3.Error, MemoryError):
        sys.exit(1)
    sys.stdout.buffer.write(result)
