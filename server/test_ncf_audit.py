"""Read-only audit endpoint tests with an isolated catalogue and synthetic NCF."""

import hashlib
import json
import os
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

BASE = "http://127.0.0.1:9118"
KEY = "a" * 64
ROUTE = "/api/ncf-audit/" + KEY
WHEN = "2024-02-29 23:59:59"
DETAIL = "  保留\t\"注释\"\r\nsecond line  "


class AuditTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        state = Path(tmp.name)
        (state / "account.json").write_text('{"name":"test-owner"}')
        env = patch.dict(
            os.environ, FLOW_STATE=str(state), FLOW_DIST=str(state),
            FLOW_CLI=str(state / "unused"), FLOW_SYNC="0", FLOW_PORT="9118",
            FLOW_ROOT=str(state), FLOW_COMPUTE_NODE="",
        )
        env.start()
        cls.addClassCleanup(env.stop)
        modules = patch.dict(sys.modules)
        modules.start()
        cls.addClassCleanup(modules.stop)
        for name in ("app", "source"):
            sys.modules.pop(name, None)
        import app

        cls.service = app

    def setUp(self):
        service = self.service
        self.path = service.CACHE / KEY
        self.path.unlink(missing_ok=True)
        self.client = service.app.test_client()
        self.client.environ_base["HTTP_X_FLOW_CLIENT"] = "ff174-r1"
        token = secrets.token_hex()
        with service.database() as db:
            db.execute("DELETE FROM logins")
            db.execute("INSERT INTO logins VALUES (?,?)", (service.digest(token), service.now() + 600))
        self.client.set_cookie("ff-local", token, domain="127.0.0.1")
        self.fixture()

    def fixture(self, change=""):
        self.path.unlink(missing_ok=True)
        db = sqlite3.connect(self.path)
        try:
            with db:
                db.executescript("""
                    CREATE TABLE Trails (TrailID INTEGER PRIMARY KEY, TrailTime DATETIME,
                        ComputerName TEXT, SWVersion TEXT, UserName TEXT);
                    CREATE TABLE TrailAction (ActionID TINYINT, Action TEXT, Comments TEXT);
                    CREATE TABLE TrailValue (TrailID INTEGER, ActionID TINYINT, SampleIDs TEXT);
                """)
                db.execute("INSERT INTO Trails VALUES(11,?,NULL,NULL,NULL)", (WHEN,))
                db.execute("INSERT INTO Trails VALUES(2,?,'工作站','1.2','user')", (WHEN,))
                db.execute("INSERT INTO TrailAction VALUES(3,'B',NULL)")
                db.execute("INSERT INTO TrailAction VALUES(8,'A',?)", (DETAIL,))
                db.executescript("""
                    INSERT INTO TrailValue VALUES(11,3,NULL);
                    INSERT INTO TrailValue VALUES(2,8,'004,1,200');
                    INSERT INTO TrailValue VALUES(2,3,'19');
                    INSERT INTO TrailValue VALUES(2,8,'004,1,200');
                """)
                db.executescript(change)
        finally:
            db.close()
        self.sha = hashlib.sha256(self.path.read_bytes()).hexdigest()
        with self.service.database() as db:
            db.execute(
                "INSERT OR REPLACE INTO files(id,path,digest,size,version) VALUES(?,?,?,?,?)",
                (KEY, "sample.NCF", self.sha, self.path.stat().st_size, "v1"),
            )

    def get(self, status=200, *, url=ROUTE, query=None):
        if query is None:
            query = "?sha=" + self.sha
        response = self.client.get(url + query, base_url=BASE)
        self.assertEqual(response.status_code, status)
        self.assertEqual(response.headers["Cache-Control"], "private, no-store")
        if status != 200:
            self.assertNotIn(b"sample.NCF", response.data)
            self.assertNotIn(b"second line", response.data)
            self.assertNotIn(b"004,1,200", response.data)
        return response

    def test_source_order_repeated_timestamps_historical_ids_and_unchanged_state(self):
        snapshot = self.path.read_bytes()
        before = self.path.stat()
        listing = self.get(url="/api/library", query="").json
        self.assertEqual([doc["id"] for doc in listing["files"]], [KEY])
        self.assertNotIn("second line", str(listing))
        a = dict(trailId="2", user="user", computer="工作站", version="1.2", time=WHEN)
        b = dict(trailId="11", user="", computer="", version="", time=WHEN)
        edit = dict(actionId="8", action="A", comments=DETAIL)
        info = dict(actionId="3", action="B", comments="")
        data = self.get()
        self.assertEqual(data.mimetype, "application/json")
        self.assertEqual(data.json, dict(source=KEY, sha=self.sha, rows=[
            dict(**a, **edit, sampleIds="004,1,200"),
            dict(**a, **info, sampleIds="19"),
            dict(**a, **edit, sampleIds="004,1,200"),
            dict(**b, **info, sampleIds=""),
        ]))
        self.assertEqual(self.get().data, data.data)
        self.assertEqual(listing, self.get(url="/api/library", query="").json)
        self.assertEqual(self.path.read_bytes(), snapshot)
        self.assertEqual(self.path.stat().st_ctime_ns, before.st_ctime_ns)
        self.assertEqual(list(self.service.CACHE.iterdir()), [self.path])
        self.assertFalse(list(self.service.PROJECTS.iterdir()))

    def test_only_authenticated_exact_source_digest_requests_can_run_worker(self):
        with patch("subprocess.run") as worker:
            url = ROUTE + "?sha=" + self.sha
            guest = self.service.app.test_client().get(url, base_url=BASE)
            self.assertEqual(guest.status_code, 401)
            self.assertEqual(guest.headers["Cache-Control"], "private, no-store")
            self.get(404, url=ROUTE[:-1])
            self.get(404, url=ROUTE.replace(KEY, "b" * 64))
            for query in ("", "?sha=", "?sha=stale", "?sha=" + self.sha + "&sha=" + self.sha):
                self.get(409, query=query)
            with self.service.database() as db:
                db.execute("UPDATE files SET path='sample.fcs' WHERE id=?", (KEY,))
            self.get(422)
            worker.assert_not_called()

    def test_missing_changed_same_length_and_symlink_rejected_before_worker(self):
        original = self.path.read_bytes()
        self.get()
        with patch("subprocess.run") as worker:
            self.path.write_bytes(b"x" * len(original))
            self.get(409)
            self.path.unlink()
            self.get(409)
            self.path.symlink_to(self.service.STATE / "account.json")
            try:
                self.get(409)
            finally:
                self.path.unlink()
            worker.assert_not_called()

    def test_session_expiry_catalogue_or_file_change_during_read_discards_result(self):
        run = subprocess.run
        for kind, status in [("digest", 409), ("name", 409), ("replacement", 409), ("logout", 401)]:
            with self.subTest(kind=kind):
                self.fixture()

                def change(*args, **kwargs):
                    result = run(*args, **kwargs)
                    self.assertEqual(result.returncode, 0)
                    with self.service.database() as db:
                        if kind == "digest":
                            db.execute("UPDATE files SET digest=? WHERE id=?", ("f" * 64, KEY))
                        elif kind == "name":
                            db.execute("UPDATE files SET path='another.ncf' WHERE id=?", (KEY,))
                        elif kind == "replacement":
                            replacement = self.path.with_suffix(".new")
                            replacement.write_bytes(self.path.read_bytes())
                            replacement.replace(self.path)
                        else:
                            db.execute("DELETE FROM logins")
                    return result

                with patch("subprocess.run", side_effect=change):
                    self.get(status)

    def test_valid_empty_distinct_from_missing_tables(self):
        self.fixture("DELETE FROM TrailValue; DELETE FROM Trails;")
        self.assertEqual(self.get().json, dict(source=KEY, sha=self.sha, rows=[]))
        for table in ("Trails", "TrailValue", "TrailAction"):
            with self.subTest(table=table):
                self.fixture(f"DROP TABLE {table}")
                self.assertEqual(self.get(422).json, {"error": "NCF audit unavailable"})

    def test_incomplete_or_ambiguous_trail_fails_closed_without_partial_output(self):
        for sql in [
            "INSERT INTO TrailAction VALUES(8,'other',NULL)",
            "DELETE FROM Trails WHERE TrailID=11",
            "DELETE FROM TrailValue WHERE TrailID=2",
            "UPDATE TrailValue SET ActionID=100 WHERE TrailID=11",
            "UPDATE TrailValue SET TrailID=NULL WHERE TrailID=11",
            "UPDATE Trails SET TrailTime='2023-02-29 00:00:00'",
            "UPDATE Trails SET ComputerName=X'4142'",
            "UPDATE TrailAction SET Comments=X'AA'",
            "UPDATE TrailAction SET Action=' '",
            "UPDATE TrailValue SET SampleIDs='1,,4'",
            # New SQLite versions reject ADD COLUMN for a rowid alias.
            # Build the same shadowed schema at table creation instead.
            """ALTER TABLE TrailValue RENAME TO OriginalValues;
               CREATE TABLE TrailValue (TrailID INTEGER, ActionID TINYINT, SampleIDs TEXT, rowid INTEGER);
               INSERT INTO TrailValue SELECT *, NULL FROM OriginalValues;
               DROP TABLE OriginalValues""",
            "ALTER TABLE TrailValue RENAME TO Fake; CREATE VIEW TrailValue AS SELECT * FROM Fake",
            "ALTER TABLE TrailAction DROP COLUMN Comments",
        ]:
            with self.subTest(sql=sql):
                self.fixture(sql)
                self.get(422)

    def test_row_field_and_response_limits_do_not_truncate(self):
        for sql in [
            """WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL
                   SELECT n+1 FROM numbers WHERE n<10000)
               INSERT INTO TrailValue SELECT 2,8,'1' FROM numbers""",
            "UPDATE TrailValue SET SampleIDs = printf('%05000d', 1)",
            """UPDATE TrailAction SET Comments = printf('%04096d',1);
               WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL
                   SELECT n+1 FROM numbers WHERE n<1024)
               INSERT INTO TrailValue SELECT 2,8,'1' FROM numbers""",
        ]:
            with self.subTest(sql=sql):
                self.fixture(sql)
                self.get(422)

    def test_worker_timeout_does_not_return_or_log_audit_contents(self):
        with patch("subprocess.run", side_effect=subprocess.TimeoutExpired("worker", 10)):
            with self.assertNoLogs(self.service.app.logger):
                self.get(422)


if __name__ == "__main__":
    unittest.main()
