"""Owner on-demand route with a temporary library, fake DAV and real FCS CLI."""
import hashlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch
from urllib.parse import quote

import requests
from werkzeug.security import generate_password_hash

BASE = "http://127.0.0.1:9118"
HEADERS = {"Origin": BASE, "X-FlowForge": "1"}
FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"
A, B = ((FIXTURES / f"mock-reference-{k}.fcs").read_bytes() for k in "ab")


def reply(data, status=200, etag="v1"):
    response = requests.Response()
    response.status_code = status
    response.headers["ETag"] = etag
    response.raw = io.BytesIO(data)
    return response


class OnDemandFcs(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.root = Path(tmp.name)
        (cls.root / "account.json").write_text(json.dumps({
            "name": "test", "hash": generate_password_hash("test-fixture"),
        }))
        cls.enterClassContext(patch.dict(
            os.environ,
            FLOW_DAV_ORIGIN="https://dav.example.test", FLOW_DAV_USER="fixture-user",
            FLOW_PUBLIC_HOST="flow.example.test", FLOW_DIRECT_ORIGIN="http://localhost:11000", FLOW_STATE=tmp.name, FLOW_DIST=tmp.name, FLOW_ROOT="",
            FLOW_SYNC="0", FLOW_LAN="0", FLOW_COMPUTE_NODE="", FLOW_PORT="9118",
        ))
        cls.enterClassContext(patch.dict(sys.modules))
        for name in ("app", "source"):
            sys.modules.pop(name, None)
        import app
        import source

        cls.app, cls.source = app, source
        source.AUTH.write_text(json.dumps({
            "uid": "fixture-user", "server": source.PAN, "loginName": "fake", "appPassword": "fake",
        }))
        cls.enterClassContext(patch.object(requests.Session, "request", side_effect=AssertionError("unexpected network")))
        cls.enterClassContext(patch.object(app, "start", lambda fn, *args: fn(*args)))
        cls.client = app.app.test_client()
        cls.client.environ_base["HTTP_X_FLOW_CLIENT"] = "ff174-r1"
        response = cls.client.post("/login", base_url=BASE, headers=HEADERS,
                                   data={"username": "test", "password": "test-fixture"})
        assert response.status_code == 303

    def setUp(self):
        self.app.jobs.clear()
        self.app._retry_digests.clear()
        with self.app.database() as db:
            db.execute("DELETE FROM files")
        for path in self.source.CACHE.iterdir():
            path.unlink()
        self.http = self.enterContext(patch.object(requests, "request"))
        folder = self.source.DAV + quote("fake #目录") + "/"
        listing = "".join(
            f'<d:response><d:href>{folder}{name}</d:href><d:getetag>"v1"</d:getetag>'
            f'<d:getcontentlength>{len(data)}</d:getcontentlength></d:response>'
            for name, data in (("A.FCS", A), ("B.fcs", B))
        )
        self.http.side_effect = [
            reply(f'<d:multistatus xmlns:d="DAV:"><d:response><d:href>{folder}</d:href>'
                  '<d:collection/></d:response></d:multistatus>'.encode(), 207),
            reply(f'<d:multistatus xmlns:d="DAV:">{listing}</d:multistatus>'.encode(), 207),
        ]
        self.app.sync()
        rows = sorted(self.files(), key=lambda r: r["path"])
        self.a, self.b = [r["id"] for r in rows]
        self.assertEqual(rows[0]["folder"], rows[1]["folder"])
        self.http.reset_mock()
        self.http.side_effect = None

    def files(self):
        return self.client.get("/api/library", base_url=BASE).json["files"]

    def row(self, key):
        return next(r for r in self.files() if r["id"] == key)

    def prepare(self, key):
        response = self.client.post("/api/prepare/" + key, base_url=BASE, headers=HEADERS)
        self.assertEqual(response.status_code, 200)
        return self.row(key)

    def check_ready(self, key, data):
        row = self.prepare(key)
        self.assertIsNone(row["job"])
        self.assertTrue(row["cached"])
        self.assertEqual(row["digest"], hashlib.sha256(data).hexdigest())
        self.assertEqual([(s["id"], s["events"]) for s in row["samples"]], [("fcs", 600)])
        with self.client.get(f"/api/sample/{key}/fcs?sha={row['digest']}", base_url=BASE) as response:
            self.assertEqual(response.data, data)

    def check_failure(self, code):
        row = self.prepare(self.a)
        self.assertEqual(row["job"]["state"], "error")
        self.assertEqual(row["job"]["code"], code)
        self.assertFalse(row["cached"])
        self.assertEqual((row["digest"], row["samples"]), ("", []))
        self.assertNotIn("fake", str(row["job"]))
        self.assertNotIn(self.a, str(row["job"]))
        self.assertFalse(list(self.source.CACHE.glob("tmp*")))

    def test_same_folder_independent_files_and_cache(self):
        self.http.side_effect = [reply(A), reply(B)]
        self.check_ready(self.a, A)
        self.check_ready(self.b, B)
        with patch.object(self.app, "inventory", side_effect=AssertionError("repeat inventory")):
            self.check_ready(self.a, A)
        self.assertEqual(self.http.call_count, 2)
        first = self.http.call_args_list[0]
        self.assertIn(quote("fake #目录/A.FCS"), first.args[1])
        self.assertEqual(first.kwargs["headers"], {"If-Match": '"v1"'})

    def test_download_failure_retry(self):
        for failure, code in (
            (reply(b"", 401), "auth_expired"),
            (reply(b"", 403), "download_failed"),
            (reply(b"", 412), "source_changed"),
            (reply(A, etag="stale"), "source_changed"),
            (reply(A[:-1]), "integrity_failed"),
            (reply(A + b"!"), "integrity_failed"),
            (requests.Timeout("fake/path?token=fake"), "download_failed"),
        ):
            with self.subTest(code=code):
                self.http.side_effect = [failure]
                self.check_failure(code)
                self.assertFalse((self.source.CACHE / self.a).exists())
        self.http.side_effect = [reply(A)]
        self.check_ready(self.a, A)

    def test_expired_dav_auth_enables_the_owner_reconnect_action(self):
        self.http.side_effect = [reply(b"", 401)]
        self.check_failure("auth_expired")
        lib = self.client.get("/api/library", base_url=BASE).json
        self.assertFalse(lib["connected"])
        self.assertTrue(lib["scan"]["expired"])
        login = self.source.PAN + "/login/flow/test"
        response = reply(json.dumps({
            "login": login, "poll": {"endpoint": self.source.PAN + "/poll", "token": "fake"},
        }).encode())
        with patch.object(requests, "post", return_value=response), patch.object(self.app, "start"), \
                patch.dict(self.app.pending, {}, clear=True):
            result = self.client.post("/api/connect", base_url=BASE, headers=HEADERS)
            self.assertEqual((result.status_code, result.json), (200, {"url": login}))

    def test_malformed_bytes_then_corrected_retry(self):
        self.http.side_effect = [reply(b"!" * len(A)), reply(A)]
        self.check_failure("fcs_invalid")
        self.assertFalse((self.source.CACHE / self.a).exists())
        self.check_ready(self.a, A)

    def test_inventory_timeout_keeps_only_verified_bytes(self):
        self.http.side_effect = [reply(A)]
        with patch.object(subprocess, "run", side_effect=subprocess.TimeoutExpired("fake", 180)):
            self.check_failure("inventory_timeout")
        self.check_ready(self.a, A)
        self.assertEqual(self.http.call_count, 1)

    def test_corrupt_cache_and_changed_download_never_rewrite_inventory(self):
        self.http.side_effect = [reply(A), reply(B), reply(A)]
        self.check_ready(self.a, A)
        original = self.row(self.a)
        self.assertEqual(len(A), len(B))
        (self.source.CACHE / self.a).write_bytes(B)
        bad = self.client.get(f"/api/sample/{self.a}/fcs", base_url=BASE)
        self.assertEqual((bad.status_code, bad.json), (409, {"error": "integrity_failed"}))
        self.assertFalse(self.row(self.a)["cached"])
        failed = self.prepare(self.a)
        self.assertEqual(failed["job"]["code"], "integrity_failed")
        self.assertFalse(failed["cached"])
        for field in ("samples", "digest"):
            self.assertEqual(failed[field], original[field])
        self.check_ready(self.a, A)

    def test_late_prepare_rechecks_the_committed_digest(self):
        # Two requests can read the initial row before the first job finishes.
        stale = self.row(self.a)
        self.http.side_effect = [reply(A), reply(B)]
        self.check_ready(self.a, A)
        self.app.stage(stale)
        self.assertEqual(self.row(self.a)["digest"], hashlib.sha256(A).hexdigest())
        self.assertEqual(self.http.call_count, 1)

    def test_replacement_during_inventory_cannot_publish_mixed_results(self):
        def replace(file, path):
            rows = self.source.inventory(file, path)
            path.write_bytes(B)
            return rows

        self.http.side_effect = [reply(A), reply(A)]
        with patch.object(self.app, "inventory", replace):
            self.check_failure("integrity_failed")
        self.check_ready(self.a, A)

    def test_reject_size_and_low_space_before_download(self):
        with patch.object(self.source.shutil, "disk_usage") as usage:
            usage.return_value.free = 0
            self.check_failure("low_space")
        for size, code in ((0, "invalid_size"), (500 * 1024**2 + 1, "fcs_too_large")):
            with self.app.database() as db:
                db.execute("UPDATE files SET size=? WHERE id=?", (size, self.a))
            self.check_failure(code)
        self.http.assert_not_called()

    def test_interrupted_stream_never_exposes_a_partial_file(self):
        def interrupted(_):
            yield A[:128]
            raise requests.ConnectionError("fake/path?token=fake")

        stream = reply(A)
        stream.iter_content = interrupted
        self.http.side_effect = [stream, reply(A)]
        self.check_failure("download_failed")
        self.assertEqual(self.row(self.a)["job"]["bytes"], 128)
        self.assertFalse((self.source.CACHE / self.a).exists())
        self.check_ready(self.a, A)

    def test_missing_connection_and_stale_direct_url(self):
        with patch.object(self.source, "AUTH", self.root / "missing"):
            self.check_failure("auth_expired")
        with self.app.database() as db:
            db.execute("UPDATE files SET remote_id='123' WHERE id=?", (self.a,))
        direct = self.source.PAN + "/remote.php/direct/fake"
        token = reply(json.dumps({"ocs": {"data": {"url": direct}}}).encode())
        self.http.side_effect = [reply(A)]
        with patch.dict(os.environ, FLOW_LAN="1"), patch.object(requests, "post", return_value=token), \
                patch.object(requests.Session, "get", return_value=reply(B, etag="stale")) as lan:
            self.check_ready(self.a, A)
            self.assertNotIn("auth", lan.call_args.kwargs)
            self.assertEqual(self.http.call_count, 1)

    def test_duplicate_requests_and_completion_during_poll(self):
        self.http.side_effect = [reply(A)]
        queue = []
        with patch.object(self.app, "start", lambda fn, *args: queue.append((fn, args))):
            for _ in range(2):
                self.assertEqual(self.prepare(self.a)["job"]["state"], "loading")
        self.assertEqual(len(queue), 1)
        database = self.app.database

        @contextmanager
        def finish_during_listing(*args):
            with database(*args) as db:
                yield db
            if not args and queue:
                fn, args = queue.pop()
                fn(*args)

        with patch.object(self.app, "database", finish_during_listing):
            poll = self.row(self.a)
        self.assertFalse(poll["samples"])
        self.assertEqual(poll["job"]["state"], "loading")
        ready = self.row(self.a)
        self.assertIsNone(ready["job"])
        self.assertEqual(ready["digest"], hashlib.sha256(A).hexdigest())
        self.assertEqual(self.http.call_count, 1)


if __name__ == "__main__":
    unittest.main()
