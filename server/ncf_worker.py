"""Single-use, read-only worker for the offline, data-only NCF adapters."""

from contextlib import closing, contextmanager
import hashlib
import json
from pathlib import Path
import resource
import sqlite3
import subprocess
import sys


# Failure diagnostics are always a bounded stage code. A rejected analysis
# may still have a separate, verified acquisition-to-specimen mapping.
stage = "worker"
RAW_STAGES = {"acquisitions", "experiment", "layout", "matrix", "gates", "quadrants", "version", "composite", "plate"}
INVALID = (ValueError, KeyError, IndexError, TypeError, sqlite3.Error)


def mark(value):
    global stage
    stage = value


@contextmanager
def inventory_db(path):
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
        yield db, "expdoc" in tables


def inventory_rows(db, tubes, *, groups=False):
    # The catalogue's CLI-generated inventory must describe the whole snapshot.
    inventory = {int(t["id"]): (str(t["sc"]), t["name"], t["events"]) for t in tubes}
    field = "CASE WHEN typeof(c.GroupID)='integer' THEN c.GroupID END" if groups else "NULL"
    rows = db.execute(f"""
        SELECT d.SD_ID, d.SC_ID, substr(c.SampleName,1,512), d.Events, {field} FROM SampleData d
        LEFT JOIN SampleConfig c ON c.SC_ID=d.SC_ID LIMIT ?
    """, (len(tubes) + 1,)).fetchall()
    if len(rows) != len(tubes) or len(inventory) != len(tubes) or inventory != {
        sd: (str(sc), name if name is not None else f"Sample {sd}", count) for sd, sc, name, count, _ in rows
    }:
        raise ValueError("Stale inventory")
    return rows


def validate_index(path, index):
    tubes = index["samples"]
    mark("acquisitions")
    if not 0 < len(tubes) <= 96:
        raise ValueError("Unsupported acquisition count")
    fields = ("id", "sc", "name", "dtype", "events", "filtered", "time", "channels", "labels", "detectorGains")
    if any(t.get("error") or t["dtype"] != "f32" for t in tubes):
        raise ValueError("Unsupported acquisition")
    index["samples"] = [{k: t[k] for k in fields if k in t} for t in tubes]
    mark("inventory")
    with inventory_db(path) as (db, has_graph):
        inventory_rows(db, tubes)
    if not has_graph:
        mark("experiment")
        raise ValueError("No saved experiment graph")


def raw_specimens(path, index, *, verified=False):
    from ncf_layout import extract_experiment

    tubes = index["samples"]
    # Same acquisition limit as the CLI inventory, independent of plate size.
    if not 0 < len(tubes) <= 10000:
        return []
    with inventory_db(path) as (db, has_graph):
        rows = inventory_rows(db, tubes, groups=True)
        if not any(group is not None for *_, group in rows):
            return []
        # The builder installs the experiment only after checking the digest.
        # Unsupported acquisition types and missing graphs can fail earlier.
        experiment = index.get("experiment")
        if experiment is None:
            if not verified:
                with path.open("rb") as stream:
                    if hashlib.file_digest(stream, "sha256").hexdigest() != index["sha"]:
                        return []
            if has_graph and stage == "acquisitions":
                try:
                    experiment = extract_experiment(db)
                except (*INVALID, OSError, subprocess.SubprocessError):
                    pass
    names = {key: name for key, name in (experiment or {}).get("groups", {}).items() if type(key) is int}
    result = []
    for sd, sc, _, _, key in rows:
        if key is None or type(sd) is not int or type(sc) is not int:
            continue
        row = dict(id=str(sd), sc=str(sc), groupId=str(key))
        name = names.get(key)
        if isinstance(name, str) and name.strip() and name.isprintable() and len(name.encode()) <= 512:
            row["group"] = name
        if key != 0 or "group" in row:
            result.append(row)
    return sorted(result, key=lambda row: int(row["id"]))


def project(path, index, *, verified=False):
    from ncf_gates import UnsupportedQuadrant
    from ncf_review import build, build_verified

    validate_index(path, index)
    builder = build_verified if verified else build
    try:
        result = builder(path, index, ncf_grid=True, stage=mark)
    except UnsupportedQuadrant:
        mark("quadrants")
        raise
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
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_AS, (1536 * 1024**2,) * 2)
    resource.setrlimit(resource.RLIMIT_CPU, (60, 65))
    sys.path.insert(0, str(Path(__file__).resolve().with_name("ncf")))
    path = Path(sys.argv[1])
    verified = False
    try:
        index = json.load(sys.stdin)
        # Internal message from ncf_hosted, which checks the exact file
        # identity again before returning any result to the caller.
        prior = index.pop("verifiedStat", None)
        if prior is not None:
            st = path.lstat()
            verified = prior == [st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns]
        project(path, index, verified=verified)
    except INVALID:
        if stage in RAW_STAGES:
            try:
                rows = raw_specimens(path, index, verified=verified)
                if rows:
                    data = json.dumps(rows, ensure_ascii=False, separators=(",", ":")).encode()
                    if len(data) <= 8 * 1024**2:
                        sys.stdout.buffer.write(data)
            except (*INVALID, OSError, OverflowError, RecursionError, subprocess.SubprocessError):
                # Missing GroupID or an unsupported graph cannot change the
                # rejection reason or turn it into a successful analysis.
                pass
        sys.stderr.write(stage)
        sys.exit(2)
