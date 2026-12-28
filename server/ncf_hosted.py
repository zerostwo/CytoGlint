"""Bounded in-memory cache for hosted NCF metadata, never event data."""

from collections import deque
from functools import lru_cache
import hashlib
import json
from pathlib import Path
import stat
import subprocess
import threading

WORKER = Path(__file__).resolve().with_name("ncf_worker.py")
_analysis_lock = threading.Lock()
_verified_lock = threading.Lock()
_verified = deque(maxlen=64)


def identity(path, row):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_size != row["size"]:
        raise FileNotFoundError("Source changed")
    return (path, row["digest"], info.st_dev, info.st_ino, info.st_size,
            info.st_mtime_ns, info.st_ctime_ns)


def record_verified(token):
    with _verified_lock:
        if token not in _verified:
            _verified.append(token)


def verify_sample(path, row):
    """Bind a guarded stream to the same immutable bytes as its analysis."""
    token = identity(path, row)
    with _verified_lock:
        if token in _verified:
            return token
    with path.open("rb") as src:
        actual = hashlib.file_digest(src, "sha256").hexdigest()
    if actual != row["digest"] or token != identity(path, row):
        raise FileNotFoundError("Source changed")
    record_verified(token)
    return token


class AnalysisUnavailable(ValueError):
    def __init__(self, reason, specimens=None):
        super().__init__(reason)
        self.specimens = specimens


def _specimens(data):
    # Never echo worker diagnostics or a partially built analysis on failure.
    if not data or len(data) > 8 * 1024**2:
        return None
    try:
        rows = json.loads(data)
        if not isinstance(rows, list) or not 0 < len(rows) <= 10000:
            return None
        for row in rows:
            if not isinstance(row, dict) or row.keys() - {"id", "sc", "groupId", "group"}:
                return None
            for field in ("id", "sc", "groupId"):
                value = row.get(field)
                if not isinstance(value, str) or len(value) > 20 or str(int(value)) != value:
                    return None
            name = row.get("group", "")
            if not isinstance(name, str) or len(name.encode()) > 512 or not name.isprintable():
                return None
        return rows
    except (ValueError, RecursionError):
        return None


@lru_cache(maxsize=4)
def _snapshot(token, name, samples):
    path, digest, _, _, size, _, _ = token
    request = dict(name=name, sha=digest, size=size, samples=json.loads(samples))
    proc = subprocess.run(
        ["/usr/bin/python3", "-I", "-B", WORKER, path],
        input=json.dumps(request).encode(),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env={"OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1"},
        timeout=80,
    )
    if proc.returncode:
        reason = proc.stderr.decode("ascii", errors="ignore")
        if reason == "digest":
            raise FileNotFoundError("Source changed")
        if reason not in {"acquisitions", "inventory", "experiment", "layout",
                          "matrix", "gates", "version", "composite", "plate", "encoding"}:
            reason = "worker"
        rows = _specimens(proc.stdout) if proc.returncode == 2 and reason not in {
            "inventory", "worker", "encoding"
        } else None
        raise AnalysisUnavailable(reason, rows)
    return proc.stdout


def snapshot(path, row):
    if len(row["samples"]) > 2 * 1024**2:
        raise ValueError("Inventory too large")
    # Serialize graph readers independently of sample transfers and Nextcloud
    # staging. Evictions/replacements invalidate the response and its cache key.
    with _analysis_lock:
        token = identity(path, row)
        try:
            data = _snapshot(token, Path(row["path"]).name, row["samples"])
        finally:
            if token != identity(path, row):
                raise FileNotFoundError("Source changed")
        record_verified(token)
        return data
