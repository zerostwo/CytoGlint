"""Cache verified source identities and hosted NCF metadata, never event data."""

from collections import deque
from functools import lru_cache
import hashlib
import json
from pathlib import Path
import re
import stat
import subprocess
import tempfile
import threading

WORKER = Path(__file__).resolve().with_name("ncf_worker.py")
_analysis_lock = threading.Lock()
_verified_lock = threading.Lock()
_verified = deque(maxlen=64)

try:
    # A service restart need not invalidate an immutable personal input.
    # Never trust filesystem identity across boots or on an unknown host.
    _boot_id = Path("/proc/sys/kernel/random/boot_id").read_text("ascii").strip()
except (OSError, UnicodeError):
    _boot_id = ""


@lru_cache(maxsize=64)
def _source_lock(path):
    # Coalesce cold opens of the same file. Independent warm reads must
    # remain available while a different source is being checked.
    return threading.Lock()


def file_stamp(path, size):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_size != size:
        raise FileNotFoundError("Source changed")
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def identity(path, row):
    return (path, row["digest"], *file_stamp(path, row["size"]))


def input_receipt(root, path):
    # The cache is private to the account, outside the inputs and mount
    # namespaces. Only server-assigned immutable personal IDs are eligible.
    if (root is not None and path.parent == root / "inputs"
            and re.fullmatch(r"[0-9a-f]{64}", path.name)):
        return root / "cache" / (path.name + ".verified")
    return None


def _receipt(token):
    path, digest, *stamp = token
    fields = ["v1", _boot_id, str(path), digest, *stamp]
    return hashlib.sha256(json.dumps(fields).encode()).digest()


def _known(token, root):
    with _verified_lock:
        if token in _verified:
            return True
    receipt = input_receipt(root, token[0])
    if not _boot_id or not receipt:
        return False
    try:
        file_stamp(receipt, 32)
        if receipt.read_bytes() != _receipt(token):
            return False
    except OSError:
        return False
    record_verified(token)
    return True


def record_verified(token, *, input_root=None):
    with _verified_lock:
        if token in _verified:
            return
        _verified.append(token)
    receipt = input_receipt(input_root, token[0])
    if not _boot_id or not receipt:
        return
    try:
        with tempfile.NamedTemporaryFile(dir=receipt.parent, delete_on_close=False) as tmp:
            tmp.write(_receipt(token))
            tmp.close()
            Path(tmp.name).replace(receipt)
    except OSError:
        # Optional optimisation. A miss always takes the full SHA-256 path.
        pass


def verify_sample(path, row, *, input_root=None):
    """Bind a guarded stream to the same immutable bytes as its analysis."""
    with _source_lock(path):
        token = identity(path, row)
        if _known(token, input_root):
            return token
        with path.open("rb") as src:
            actual = hashlib.file_digest(src, "sha256").hexdigest()
        if actual != row["digest"] or token != identity(path, row):
            raise FileNotFoundError("Source changed")
        record_verified(token, input_root=input_root)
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
    # A prior verification must come from the local server. Never take a
    # proof from a request, a provider's ETag, or the NCF inventory itself.
    with _verified_lock:
        if token in _verified:
            request["verifiedStat"] = token[2:]
    # Only a cache miss consumes the isolated graph reader slot.
    with _analysis_lock:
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
                          "matrix", "gates", "quadrants", "version", "composite", "plate", "encoding"}:
            reason = "worker"
        rows = _specimens(proc.stdout) if proc.returncode == 2 and reason not in {
            "inventory", "worker", "encoding"
        } else None
        # raw_specimens only emits a mapping after a full digest and
        # inventory check. Cache that projection, never an unverified error.
        if rows:
            return None, reason, rows
        raise AnalysisUnavailable(reason)
    return proc.stdout, None, None


def _reader_inventory(samples):
    limit = 2 * 1024**2
    if len(samples) <= limit:
        return samples
    # Above 96 acquisitions the reader only checks the raw specimen map.
    # Give it the complete set of identifying fields used by inventory_rows.
    # Never truncate the roster or drop fields from a supported analysis.
    if len(samples) <= 16 * 1024**2:
        try:
            tubes = json.loads(samples)
            if isinstance(tubes, list) and 96 < len(tubes) <= 10000:
                fields = ("id", "sc", "name", "events")
                compact = json.dumps([{k: t[k] for k in fields} for t in tubes], separators=(",", ":"))
                if len(compact) <= limit:
                    return compact
        except (KeyError, TypeError, ValueError, RecursionError):
            pass
    return None


def snapshot(path, row, *, input_root=None):
    samples = _reader_inventory(row["samples"])
    if samples is None:
        verify_sample(path, row, input_root=input_root)
        raise AnalysisUnavailable("acquisitions")
    with _source_lock(path):
        token = identity(path, row)
        _known(token, input_root)
        try:
            data, reason, specimens = _snapshot(token, Path(row["path"]).name, samples)
        finally:
            if token != identity(path, row):
                raise FileNotFoundError("Source changed")
        record_verified(token, input_root=input_root)
        if reason:
            raise AnalysisUnavailable(reason, specimens)
        return data
