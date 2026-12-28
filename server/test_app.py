"""Run standalone with FLOW_CLI pointing to the local release binary. No network."""

import gzip
import hashlib
import json
import os
import shutil
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from werkzeug.security import generate_password_hash

BASE = "http://127.0.0.1:9118"
HEADERS = {"Origin": BASE, "X-FlowForge": "1"}
FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"


class LibraryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.temp.cleanup)
        cls.state = Path(cls.temp.name)
        cls.root = cls.state / "source"
        cls.root.mkdir()
        (cls.state / "account.json").write_text(
            json.dumps(
                {"name": "tester", "hash": generate_password_hash("test-fixture")}
            )
        )
        (cls.state / "index.html").write_text("<head></head>")
        env = patch.dict(
            os.environ,
            FLOW_DAV_ORIGIN="https://dav.example.test", FLOW_DAV_USER="fixture-user",
            FLOW_PUBLIC_HOST="flow.example.test", FLOW_DIRECT_ORIGIN="http://localhost:11000",
            FLOW_SYNC="0",
            FLOW_PORT="9118",
            FLOW_STATE=str(cls.state),
            FLOW_ROOT=str(cls.root),
            FLOW_DIST=str(cls.state),
        )
        env.start()
        cls.addClassCleanup(env.stop)
        import app

        cls.app = app

    def setUp(self):
        self.client = self.app.app.test_client()
        self.client.environ_base["HTTP_X_FLOW_CLIENT"] = "ff174-r1"
        self.assertEqual(
            self.client.post(
                "/login",
                data={"username": "tester", "password": "test-fixture"},
                base_url=BASE,
                headers=HEADERS,
            ).status_code,
            303,
        )

    def get(self, path):
        return self.client.get("/api/" + path, base_url=BASE)

    def post(self, path, **kw):
        return self.client.post("/api/" + path, headers=HEADERS, base_url=BASE, **kw)

    def test_old_client_cannot_read_or_save(self):
        self.client.environ_base.pop("HTTP_X_FLOW_CLIENT")
        for response in (self.get("library"), self.post("uploads")):
            self.assertEqual(response.status_code, 412)
            self.assertEqual(response.json["code"], "client_version")
            self.assertNotIn("Set-Cookie", response.headers)
        self.client.environ_base["HTTP_X_FLOW_CLIENT"] = "older"
        self.assertEqual(self.get("library").status_code, 412)
        self.assertEqual(self.post("logout").status_code, 200)
        self.assertEqual(self.get("library").status_code, 401)

    def test_auth(self):
        self.assertEqual(
            self.client.get("/", base_url="http://invalid.host").status_code, 403
        )
        self.assertEqual(self.client.post("/api/sync", base_url=BASE).status_code, 403)
        self.assertEqual(self.post("logout").status_code, 200)
        for path in ["/api/library", "/assets/index.js", "/wasm/x"]:
            self.assertEqual(self.client.get(path, base_url=BASE).status_code, 401)
        res = self.client.post(
            "/login",
            base_url="https://flow.example.test",
            data={"username": "tester", "password": "test-fixture"},
            headers={
                "X-Forwarded-Proto": "https",
                "Origin": "https://flow.example.test",
            },
        )
        for flag in ["Secure", "__Host-ff", "HttpOnly", "SameSite=Strict"]:
            self.assertIn(flag, res.headers["Set-Cookie"])

    def test_ncf_and_metadata(self):
        src = FIXTURES / "ncf-live-spectral/all-dyes-publish.ncf"
        path = self.root / "example.ncf"
        shutil.copyfile(src, path)
        self.app.sync()
        row = next(
            r for r in self.get("library").json["files"] if r["path"] == path.name
        )
        key = row["id"]
        with patch.object(self.app, "start", lambda fn, *args: fn(*args)):
            self.assertEqual(self.post("prepare/" + key).status_code, 200)
        row = self.app.source(key)
        self.assertEqual(row["digest"], hashlib.sha256(src.read_bytes()).hexdigest())
        self.assertEqual(path.read_bytes(), src.read_bytes())
        self.assertEqual(len(json.loads(row["samples"])), 4)
        self.assertEqual(self.get(f"sample/{key}/999").status_code, 409)
        with self.get(f"sample/{key}/91") as res:
            self.assertTrue(res.data.startswith(b"FCS"))
            self.assertIn(b"FLOWFORGE_NCF_SD", res.data)
            self.assertIn(b"FLOWFORGE_INPUT", res.data)
            payload = self.state / "tube.fcs"
            payload.write_bytes(res.data)
            self.assertEqual(
                self.app.inventory({"path": "tube.fcs"}, payload)[0]["events"], 4
            )
        for sample in ["file", "91"]:
            url = f"metadata/{key}/{sample}"
            body = {"rev": 0, "data": {"tissue": "skin", "notes": "合成样本"}}
            self.assertEqual(self.post(url, json=body).json["rev"], 1)
            self.assertEqual(self.post(url, json=body).status_code, 409)
            self.assertEqual(self.get(url).json[0]["data"], body["data"])
        data = gzip.compress(b'{"project":{}}')
        uid = self.post("uploads").json["id"]
        self.assertEqual(self.post(f"uploads/{uid}/1", data=data).status_code, 409)
        self.assertEqual(self.post(f"uploads/{uid}/0", data=data).status_code, 200)
        body = {
            "name": "Test",
            "size": len(data),
            "sha": "invalid",
            "sources": [{"id": key, "sample": "91"}],
        }
        self.assertEqual(self.post("finish/" + uid, json=body).status_code, 409)
        body["sha"] = hashlib.sha256(data).hexdigest()
        self.assertEqual(self.post("finish/" + uid, json=body).status_code, 200)
        self.assertEqual(self.post("finish/" + uid, json=body).status_code, 409)
        with self.get("revision/" + uid) as res:
            self.assertEqual(res.data, data)
        path.unlink()
        self.app.sync()
        self.assertEqual(self.app.source(key)["online"], 0)
        self.assertEqual(
            self.get("library").json["saved"][0]["sources"][0]["metadata"],
            {"file": 1, "91": 1},
        )
        self.app.backup_catalogue()
        db = sqlite3.connect(next((self.state / "backups").glob("*.sqlite")))
        self.addCleanup(db.close)
        self.assertEqual(db.execute("SELECT count(*) FROM logins").fetchone()[0], 0)
        self.assertEqual(db.execute("SELECT count(*) FROM edits").fetchone()[0], 2)

    def test_fcs_replacement(self):
        path = self.root / "sample.fcs"
        shutil.copyfile(FIXTURES / "mock-smart-qc.fcs", path)
        self.app.sync()
        row = next(
            r for r in self.get("library").json["files"] if r["path"] == path.name
        )
        self.app.stage(row)
        with self.get("sample/" + row["id"] + "/fcs") as res:
            self.assertEqual(res.data, path.read_bytes())
        (self.app.CACHE / row["id"]).unlink()
        path.write_bytes(b"changed")
        self.app.stage(row)
        self.assertEqual(self.app.jobs[row["id"]]["state"], "error")
        self.app.sync()
        self.assertFalse(self.app.source(row["id"])["online"])
        self.assertEqual(
            sum(
                f["online"]
                for f in self.get("library").json["files"]
                if f["path"] == path.name
            ),
            1,
        )

    def test_nextcloud_identity_and_version(self):
        import source
        from requests import Response

        auth = {
            "server": source.PAN,
            "loginName": "alias@example.test",
            "appPassword": "fixture",
        }
        with patch.object(source.requests, "get") as lookup:
            reply = Response()
            reply.status_code = 200
            lookup.return_value = reply
            reply._content = b'{"ocs":{"data":{"id":"another"}}}'
            with self.assertRaises(ValueError):
                source.accept_connection(auth)
            reply._content = b'{"ocs":{"data":{"id":"fixture-user"}}}'
            source.accept_connection(auth)
            self.assertEqual(source.credentials(), ("alias@example.test", "fixture"))
            with self.assertRaises(ValueError):
                source.accept_connection({**auth, "server": "http://untrusted.example"})
            reply.headers["ETag"] = "1a2b"
            self.assertTrue(source.same_version(reply, {"version": '"1a2b"'}))
            self.assertFalse(source.same_version(reply, {"version": '"different"'}))
            del reply.headers["ETag"]
            self.assertFalse(source.same_version(reply, {"version": '"1a2b"'}))

    def test_dav(self):
        import source
        from requests import Response

        def reply(path, method, **kwargs):
            self.assertEqual(method, "PROPFIND")
            self.assertEqual(kwargs["headers"]["Depth"], "1")
            root = source.DAV + path
            child = "kd/" if not path else "example%20-%20Copy.ncf"
            prop = (
                "<d:collection/>"
                if not path
                else '<d:getetag>"etag"</d:getetag><d:getcontentlength>111</d:getcontentlength>'
            )
            res = Response()
            res._content = f'<d:multistatus xmlns:d="DAV:"><d:response><d:href>{root}</d:href></d:response><d:response><d:href>{root}{child}</d:href><d:prop>{prop}</d:prop></d:response></d:multistatus>'.encode()
            return res

        with patch.object(source, "ROOT", None), patch.object(source, "remote", reply):
            self.assertEqual(
                list(source.catalogue()),
                [("kd/example - Copy.ncf", 111, '"etag"', "", "")],
            )
        for path in ("../unexpected", "x/../secret", "/absolute", "x\\.."):
            with self.assertRaises(ValueError):
                source.validate(path)

    def test_domain_merge_replay_and_conflict(self):
        import route

        old = [
            {"hostname": "other.example", "service": "http://localhost:80"},
            {"service": "http_status:404"},
        ]
        cfg = {"version": 2, "config": {"ingress": old, "other": {"preserve": True}}}
        records = []
        calls = []

        def call(method, path, body=None):
            if method == "GET":
                if path.startswith("/zones?"):
                    return [{"id": "z", "status": "active", "account": {"id": "a"}}]
                return records if "dns_records" in path else cfg
            calls.append(method)
            if method == "PUT":
                cfg.update(body)
            if method == "POST":
                records.append(body)

        host = "flow.example.test"
        service = "http://127.0.0.1:9118"
        def configure():
            route.configure(call, "a", "t", zone="example.test", domain=host,
                            service=service, backup_dir=self.state)
        with self.assertRaises(SystemExit):
            route.configure(call, "a", "t", zone="other.test", domain=host,
                            service=service, backup_dir=self.state)
        self.assertEqual(calls, [])

        configure()
        configure()
        self.assertEqual(calls, ["PUT", "POST"])
        self.assertEqual(
            cfg["config"]["ingress"],
            [old[0], {"hostname": host, "service": service}, old[1]],
        )
        self.assertTrue(cfg["config"]["other"]["preserve"])
        records[0]["content"] = "other.example"
        with self.assertRaises(SystemExit):
            configure()
        self.assertEqual(calls, ["PUT", "POST"])


if __name__ == "__main__":
    unittest.main()
