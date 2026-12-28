"""Process tests with a disposable framed child. No user data or network."""

import json
import os
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import compute_sessions
from compute_sessions import ComputeError, Pool, Reply

# The helper's counter distinguishes replay from running an edit twice.
ENGINE = [
    sys.executable,
    "-I",
    "-S",
    "-B",
    "-u",
    "-c",
    r"""
import json, os, sys, time
def write(data):
    sys.stdout.buffer.write(data)
for count, line in enumerate(sys.stdin.buffer):
    msg = json.loads(line)
    op = msg.get("op")
    if op == "exit":
        sys.exit(1)
    if op == "timeout":
        time.sleep(30)
    if op == "bad":
        write(msg["text"].encode())
        break
    if op == "env":
        body = json.dumps([os.getcwd(), os.getenv("FLOW_SECRET_TEST")]).encode()
    elif op == "binary":
        body = bytes(range(256))*1024
    else:
        body = json.dumps({"n":count,"data":msg}).encode()
    prefix = json.dumps({"status":msg.get("status",200),
        "kind":msg.get("kind","json"), "size":len(body)}).encode()+b"\n"
    write(prefix[:1])
    write(prefix[1:]+body)
""",
]


class SessionTests(unittest.TestCase):
    def pool(self, **kwargs):
        pool = Pool(**kwargs)
        self.addCleanup(pool.shutdown)
        return pool

    def error(self, status, fn, *args):
        with self.assertRaises(ComputeError) as err:
            fn(*args)
        self.assertEqual(status, err.exception.status)
        self.assertNotIn("private", str(err.exception))

    def test_stream_boundaries_and_no_env_leak(self):
        pool = self.pool()
        with patch.dict(os.environ, FLOW_SECRET_TEST="private"):
            sid, initial = pool.open("A", ENGINE, {"op": "env"})
        self.assertEqual(
            json.loads(initial.body), [str(Path(__file__).resolve().parent), None]
        )
        msg = {"metadata": "首行\n次行" * 25000}
        reply = pool.call("A", sid, 1, msg)
        self.assertEqual(json.loads(reply.body), {"n": 1, "data": msg})
        stream = pool.call("A", sid, 2, {"op": "binary", "kind": "export"})
        self.assertEqual(stream, Reply(200, "export", bytes(range(256)) * 1024))
        self.assertEqual(json.loads(pool.call("A", sid, 3, {}).body)["n"], 3)

    def test_sequence_replay_conflict_and_failed_command(self):
        pool = self.pool()
        sid, _ = pool.open("A", ENGINE, {})
        first = pool.call("A", sid, 1, {"a": 1, "b": 2})
        self.assertEqual(first, pool.call("A", sid, 1, {"b": 2, "a": 1}))
        for seq in [True, 0, 1, 3, "2"]:
            self.error(409, pool.call, "A", sid, seq, {})
        self.error(400, pool.call, "A", sid, 2, {"value": float("nan")})
        bad = {"kind": "error", "status": 422}
        reply = pool.call("A", sid, 2, bad)
        self.assertEqual((reply.kind, reply.status), ("error", 422))
        self.assertEqual(reply, pool.call("A", sid, 2, bad))
        self.assertEqual(json.loads(pool.call("A", sid, 3, {}).body)["n"], 3)

    def test_no_replay_for_disk_saves_and_large_replies(self):
        pool = self.pool()
        sid, _ = pool.open("A", ENGINE, {})
        save = {"kind": "saved"}
        pool.call("A", sid, 1, save)
        self.error(409, pool.call, "A", sid, 1, save)
        with patch.object(compute_sessions, "MAX_REPLAY", 1024):
            pool.call("A", sid, 2, {"op": "binary"})
            self.error(409, pool.call, "A", sid, 2, {"op": "binary"})
        self.assertEqual(json.loads(pool.call("A", sid, 3, {}).body)["n"], 3)

    def test_ownership_logout_and_no_eviction(self):
        pool = self.pool(limit=2)
        a, _ = pool.open("A", ENGINE, {})
        b, _ = pool.open("B", ENGINE, {})
        self.assertNotEqual(a, b)
        self.error(429, pool.open, "A", ENGINE, {})
        self.error(410, pool.call, "A", b, 1, {})
        self.error(410, pool.touch, "A", b)
        pool.close("B", a)
        pool.call("A", a, 1, {})
        pool.logout("A")
        self.error(410, pool.call, "A", a, 2, {})
        pool.call("B", b, 1, {})
        pool.close("B", b)
        pool.close("B", b)
        self.error(410, pool.call, "B", b, 2, {})

    def test_bad_frames_abort_without_revealing_data(self):
        pool = self.pool(limit=1)
        invalid = [
            "private",
            "X" * 4097,
            '{"kind":"json","status":200,"size":4}\nxx',
            '{"kind":"json","status":200,"size":-1}\n',
            '{"kind":"gzip","status":200,"size":536870913}\n',
            '{"kind":"other","status":200,"size":2}\nxx',
            '{"kind":"json","status":200,"size":true}\nx',
        ]
        for text in invalid:
            with self.subTest(text=text[:10]):
                self.error(502, pool.open, "A", ENGINE, {"op": "bad", "text": text})
        _, initial = pool.open("A", ENGINE, {"status": 422, "kind": "error"})
        self.assertEqual(initial.status, 422)
        sid, _ = pool.open("A", ENGINE, {})
        self.error(502, pool.call, "A", sid, 1, {"op": "exit"})
        self.error(410, pool.touch, "A", sid)

    def test_timeout_memory_and_no_wedged_slot(self):
        pool = self.pool(limit=1, timeout=0.4)
        self.error(504, pool.open, "A", ENGINE, {"op": "timeout"})
        blocked = [sys.executable, "-I", "-B", "-c", "import time;time.sleep(30)"]
        self.error(504, pool.open, "A", blocked, {"data": "x" * 500000})
        with patch.object(compute_sessions, "_too_large", return_value=True):
            self.error(503, pool.open, "A", ENGINE, {})
        self.error(503, pool.open, "A", ["/private/missing-test-command"], {})
        pool.open("A", ENGINE, {})

    def test_keepalive_then_idle_cleanup(self):
        pool = self.pool(ttl=0.25)
        sid, _ = pool.open("A", ENGINE, {})
        proc = pool._sessions[sid].process
        for _ in range(4):
            time.sleep(0.08)
            pool.touch("A", sid)
        pool.call("A", sid, 1, {})
        deadline = time.monotonic() + 3
        while proc.returncode is None and time.monotonic() < deadline:
            time.sleep(0.03)
        self.assertIsNotNone(proc.returncode)
        self.error(410, pool.touch, "A", sid)

    def test_inflight_lock_logout_and_independent_wells(self):
        pool = self.pool()
        a, _ = pool.open("A", ENGINE, {})
        b, _ = pool.open("B", ENGINE, {})
        entered = threading.Event()
        done = []
        exchange = compute_sessions._exchange

        def run():
            try:
                pool.call("A", a, 1, {"op": "timeout"})
            except ComputeError as e:
                done.append(e.status)

        def notify(*args):
            entered.set()
            return exchange(*args)

        with patch.object(compute_sessions, "_exchange", notify):
            thread = threading.Thread(target=run, daemon=True)
            thread.start()
            self.assertTrue(entered.wait(3))
            self.error(409, pool.call, "A", a, 1, {})
            pool.touch("A", a)
            pool.call("B", b, 1, {})
            pool.logout("A")
            thread.join(3)
        self.assertFalse(thread.is_alive())
        self.assertIn(done, ([410], [502]))
        self.error(410, pool.call, "A", a, 1, {})
        pool.call("B", b, 2, {})


if __name__ == "__main__":
    unittest.main()
