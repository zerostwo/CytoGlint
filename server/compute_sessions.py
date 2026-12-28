"""Ephemeral one-well processes for a single, threaded Gunicorn worker."""

import atexit
import hashlib
import io
import json
import os
import secrets
import select
import signal
import subprocess
import threading
import time
from dataclasses import dataclass
from pathlib import Path

SERVER = Path(__file__).resolve().parent
MAX_HEADER = 4096
MAX_BODY = 512 * 1024**2
MAX_REPLAY = 8 * 1024**2
MAX_RSS = 2304 * 1024**2
PAGE_SIZE = os.sysconf("SC_PAGE_SIZE")
KINDS = {"gzip", "json", "export", "error", "saved"}


class ComputeError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


@dataclass(frozen=True, slots=True)
class Reply:
    status: int
    kind: str
    body: bytes


@dataclass(slots=True)
class _Session:
    owner: str
    process: subprocess.Popen
    busy: bool = True
    touched: float = 0
    sequence: int = 0
    fingerprint: bytes | None = None
    replay: Reply | None = None


def _message(data):
    if not isinstance(data, dict):
        raise ComputeError(400, "Invalid analysis command.")
    try:
        text = json.dumps(
            data,
            allow_nan=False,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        )
        return (text + "\n").encode()
    except (TypeError, ValueError, RecursionError):
        raise ComputeError(400, "Invalid analysis command.") from None


def _too_large(process):
    # The engine reserves virtual address space for WebAssembly. Monitor resident
    # pages rather than applying RLIMIT_AS, which can prevent module startup.
    try:
        pages = Path(f"/proc/{process.pid}/statm").read_text().split()
        return int(pages[1]) * PAGE_SIZE > MAX_RSS
    except (OSError, ValueError, IndexError):
        return False  # Outside Linux, the service and JS heap limits still apply.


def _exchange(process, command, timeout):
    """One line in, one bounded header followed by exactly size bytes out."""
    deadline = time.monotonic() + timeout
    inspect_at = 0
    poll = select.poll()
    writer = process.stdin.fileno()
    reader = process.stdout.fileno()

    def wait():
        nonlocal inspect_at
        while True:
            now = time.monotonic()
            if now >= deadline:
                raise ComputeError(504, "Analysis timed out. Reopen the well.")
            if now >= inspect_at:
                if _too_large(process):
                    raise ComputeError(503, "Analysis memory limit reached.")
                inspect_at = now + 0.2
            if poll.poll(max(1, min(200, int((deadline - now) * 1000)))):
                return

    poll.register(writer, select.POLLOUT)
    remaining = memoryview(command)
    while remaining:
        wait()
        remaining = remaining[os.write(writer, remaining) :]
    poll.unregister(writer)
    poll.register(reader, select.POLLIN)

    def read(limit):
        wait()
        chunk = os.read(reader, limit)
        if not chunk:
            raise EOFError
        return chunk

    start = bytearray()
    while b"\n" not in start:
        if len(start) >= MAX_HEADER:
            raise ValueError
        start.extend(read(MAX_HEADER - len(start)))
    prefix, _, tail = start.partition(b"\n")
    header = json.loads(prefix)
    status, kind, size = header["status"], header["kind"], header["size"]
    if (
        type(status) is not int
        or status not in range(200, 600)
        or kind not in KINDS
        or type(size) is not int
        or not len(tail) <= size <= MAX_BODY
    ):
        raise ValueError
    out = io.BytesIO()
    out.write(tail)
    while out.tell() < size:
        out.write(read(min(256 * 1024, size - out.tell())))
    return Reply(status, kind, out.getvalue())


class Pool:
    """One process per live tab/well. Never evict an active user's edits for capacity."""

    def __init__(self, limit=3, ttl=1800, timeout=120):
        if limit <= 0 or ttl <= 0 or timeout <= 0:
            raise ValueError("Invalid analysis limits")
        self.limit, self.ttl, self.timeout = limit, ttl, timeout
        self._sessions = {}
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._reaper = None
        atexit.register(self.shutdown)

    def _drop(self, sid):
        # _lock is held. Kill the whole process group, including a CLI decoding
        # the input. Only the thread using a pipe may close that FD during RPC.
        session = self._sessions.pop(sid)
        process = session.process
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        process.wait()
        if not session.busy:
            process.stdin.close()
            process.stdout.close()

    def _expired(self, session, now):
        return not session.busy and (
            now - session.touched >= self.ttl or session.process.poll() is not None
        )

    def _sweep(self):
        now = time.monotonic()
        for sid, session in list(self._sessions.items()):
            if self._expired(session, now) or (
                not session.busy and _too_large(session.process)
            ):
                self._drop(sid)

    def _reap(self):
        while not self._stop.wait(min(self.ttl, 15)):
            with self._lock:
                self._sweep()

    def _get(self, owner, sid):
        session = self._sessions.get(sid) if isinstance(sid, str) else None
        if session and session.owner == owner:
            if not self._expired(session, time.monotonic()):
                return session
            self._drop(sid)
        raise ComputeError(410, "Analysis session unavailable. Reopen the well.")

    def open(self, owner, argv, message):
        command = _message(message)
        if not isinstance(owner, str) or not owner:
            raise ComputeError(401, "Sign in again.")
        with self._lock:
            if self._stop.is_set():
                raise ComputeError(503, "Analysis service stopped.")
            self._sweep()
            if len(self._sessions) >= self.limit:
                raise ComputeError(
                    429, "Analysis capacity reached. Close an unused well."
                )
            if self._reaper is None:
                self._reaper = threading.Thread(target=self._reap, daemon=True)
                self._reaper.start()
            sid = secrets.token_hex(16)
            try:
                process = subprocess.Popen(
                    argv,
                    cwd=SERVER,
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                    start_new_session=True,
                    bufsize=0,
                    env={
                        "PATH": os.defpath,
                        "LANG": "C.UTF-8",
                        "OMP_NUM_THREADS": "1",
                        "OPENBLAS_NUM_THREADS": "1",
                        "NODE_OPTIONS": "--max-old-space-size=1024",
                    },
                )
            except OSError:
                raise ComputeError(503, "Analysis engine unavailable.") from None
            session = self._sessions[sid] = _Session(owner, process)
        reply = self._run(sid, session, 0, command)
        if reply.status >= 400 or reply.kind == "error":
            self.close(owner, sid)
        return sid, reply

    def _run(self, sid, session, sequence, command):
        # No registry lock during IPC. A framing or transport failure can leave
        # the engine at an unknown state, so retire it instead of replaying.
        ok = False
        try:
            os.set_blocking(session.process.stdin.fileno(), False)
            reply = _exchange(session.process, command, self.timeout)
            with self._lock:
                if self._sessions.get(sid) is not session:
                    raise ComputeError(410, "Analysis session closed.")
                session.sequence = sequence
                session.replay = None
                if sequence and len(reply.body) <= MAX_REPLAY and reply.kind != "saved":
                    session.replay = reply
                    session.fingerprint = hashlib.sha256(command).digest()
                session.touched = time.monotonic()
                session.busy = False
                ok = True
                return reply
        except (
            OSError,
            EOFError,
            KeyError,
            ValueError,
            TypeError,
            RecursionError,
            MemoryError,
        ):
            raise ComputeError(
                502, "Analysis engine stopped. Reopen the well."
            ) from None
        finally:
            if not ok:
                with self._lock:
                    if self._sessions.get(sid) is session:
                        self._drop(sid)
                    session.process.stdin.close()
                    session.process.stdout.close()

    def call(self, owner, sid, sequence, message):
        if type(sequence) is not int or sequence < 1:
            raise ComputeError(409, "Invalid analysis sequence.")
        command = _message(message)
        with self._lock:
            session = self._get(owner, sid)
            if session.busy:
                raise ComputeError(409, "Analysis command in progress.")
            if (
                sequence == session.sequence
                and session.replay is not None
                and session.fingerprint == hashlib.sha256(command).digest()
            ):
                session.touched = time.monotonic()
                return session.replay
            if sequence != session.sequence + 1:
                raise ComputeError(409, "Analysis sequence conflict.")
            session.busy = True
        return self._run(sid, session, sequence, command)

    def touch(self, owner, sid):
        with self._lock:
            self._get(owner, sid).touched = time.monotonic()

    def close(self, owner, sid):
        with self._lock:
            session = self._sessions.get(sid) if isinstance(sid, str) else None
            if session and session.owner == owner:
                self._drop(sid)

    def logout(self, owner):
        with self._lock:
            for sid, session in list(self._sessions.items()):
                if session.owner == owner:
                    self._drop(sid)

    def shutdown(self):
        with self._lock:
            self._stop.set()
            for sid in list(self._sessions):
                self._drop(sid)
        atexit.unregister(self.shutdown)
