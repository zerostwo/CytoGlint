"""Single-use, read-only worker for the offline, data-only NCF adapters."""

from contextlib import closing
import json
from pathlib import Path
import resource
import sqlite3
import sys


# Only a bounded stage code crosses the process boundary on failure.
stage = "worker"


def mark(value):
    global stage
    stage = value


def validate_index(path, index):
    # The catalogue's CLI-generated inventory must describe the whole snapshot.
    tubes = index["samples"]
    mark("acquisitions")
    if not 0 < len(tubes) <= 96:
        raise ValueError("Unsupported acquisition count")
    fields = ("id", "sc", "name", "dtype", "events", "filtered", "time", "channels", "labels")
    inventory = {}
    for tube in tubes:
        if tube.get("error") or tube["dtype"] != "f32":
            raise ValueError("Unsupported acquisition")
        inventory[int(tube["id"])] = (str(tube["sc"]), tube["name"], tube["events"])
    index["samples"] = [{k: t[k] for k in fields if k in t} for t in tubes]
    mark("inventory")
    uri = path.as_uri() + "?mode=ro&immutable=1"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA temp_store=MEMORY")
        db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 16 * 1024**2 + 4096)
        tables = dict(db.execute("""
            SELECT lower(name), type FROM sqlite_schema
            WHERE lower(name) IN ('sampledata', 'sampleconfig', 'expdoc')
        """))
        if not {"sampledata", "sampleconfig"} <= tables.keys() or set(tables.values()) != {"table"}:
            raise ValueError("Not an NCF")
        rows = db.execute("""
            SELECT d.SD_ID, d.SC_ID, substr(c.SampleName,1,512), d.Events FROM SampleData d
            LEFT JOIN SampleConfig c ON c.SC_ID=d.SC_ID LIMIT 97
        """).fetchall()
    if len(rows) != len(tubes) or len(inventory) != len(tubes) or inventory != {
        sd: (str(sc), name if name is not None else f"Sample {sd}", count) for sd, sc, name, count in rows
    }:
        raise ValueError("Stale inventory")
    if "expdoc" not in tables:
        mark("experiment")
        raise ValueError("No saved experiment graph")


def main():
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_AS, (1536 * 1024**2,) * 2)
    resource.setrlimit(resource.RLIMIT_CPU, (60, 65))
    sys.path.insert(0, str(Path(__file__).resolve().with_name("ncf")))
    from ncf_review import build

    path = Path(sys.argv[1])
    index = json.load(sys.stdin)
    validate_index(path, index)
    # The shared builder checks the complete file SHA-256 before reading graphs.
    result = build(path, index, ncf_grid=True, stage=mark)
    mark("plate")
    plate = result["experiment"]["plate"]
    if (plate["rows"], plate["columns"]) != (8, 12):
        raise ValueError("Unrecognized plate")
    plates = set()
    for tube in result["samples"]:
        if tube["version"] != "1.5.6.2101":
            mark("version")
            raise ValueError("Unverified software version")
        well = tube["well"]
        plates.add(tube["spec"]["plate"])
        if (len(plates) != 1 or ord(well[0]) - ord("A") >= plate["rows"]
                or int(well[1:]) > plate["columns"]):
            raise ValueError("Unsupported plate positions")
        if not 0 < len(tube["plots"]) <= 256:
            mark("layout")
            raise ValueError("Unsupported plot count")
        if any(p["overlayCount"] or p["zoomCount"] for p in tube["plots"]):
            mark("composite")
            raise ValueError("Unsupported composite plots")
    mark("encoding")
    data = json.dumps(result, separators=(",", ":"), allow_nan=False).encode()
    if len(data) > 8 * 1024**2:
        raise ValueError("Analysis too large")
    sys.stdout.buffer.write(data)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, IndexError, TypeError, sqlite3.Error):
        sys.stderr.write(stage)
        sys.exit(2)
