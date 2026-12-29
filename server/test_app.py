"""Run standalone with FLOW_CLI pointing to the local release binary. No network."""

import gzip
import hashlib
import json
import os
import shutil
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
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

    def progress_upload(self, content):
        key = self.post("uploads").json["id"]
        self.assertEqual(self.post(f"uploads/{key}/0", data=content).status_code, 200)
        return {"id": key, "sha": hashlib.sha256(content).hexdigest(), "size": len(content)}

    def progress_body(self, key, previous=None):
        return {
            "key": key, "previous": previous, "head": self.progress_upload(b"head"),
            "name": "Panel", "active": "Sample", "samples": 2, "gates": 3, "plots": 4,
            "sources": [],
        }

    def test_progress_reuse_replace_and_discard(self):
        manual = self.progress_upload(b"manual")
        self.assertEqual(self.post(
            "finish/" + manual["id"], json={**manual, "name": "Manual", "sources": []}
        ).status_code, 200)
        saved = self.get("library").json["saved"]
        key = "1" * 32
        data = self.progress_upload(b"independent events")
        first = dict(self.progress_body(key), data=data)
        self.assertEqual(self.get("progress/" + data["id"]).status_code, 404)
        result = self.post("progress", json=first)
        self.assertEqual(result.status_code, 200)
        item = result.json
        self.assertEqual(item["id"], first["head"]["id"])
        self.assertEqual(item["data"], data)
        self.assertIsInstance(item["stamp"], int)
        self.assertEqual(self.get("library").json["progress"], [item])
        self.assertEqual(self.get("revision/" + item["id"]).status_code, 404)
        self.assertEqual(self.get("progress/" + manual["id"]).status_code, 404)
        with self.get("progress/" + item["id"]) as res:
            self.assertEqual(res.data, b"head")
        stale = self.post("progress", json=first)
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(stale.json["error"], "progress_conflict")
        other = self.progress_body("2" * 32)
        self.assertEqual(self.post("progress", json=dict(other, data=data)).status_code, 409)
        self.assertEqual(self.post("progress", json=other).status_code, 200)
        second = dict(self.progress_body(key, item["id"]), data=data)
        for change in ({"sha": "0"*64}, {"size": 1}):
            bad = dict(second, data={**data, **change})
            self.assertEqual(self.post("progress", json=bad).status_code, 409)
        self.assertEqual(self.post("progress", json=second).status_code, 200)
        self.assertEqual(self.get("progress/" + item["id"]).status_code, 404)
        with self.get("progress/" + data["id"]) as res:
            self.assertEqual(res.data, b"independent events")
        listed = self.get("library").json["progress"]
        self.assertEqual([p["id"] for p in listed], [second["head"]["id"], other["head"]["id"]])
        discard = "progress/" + key + "/discard"
        stale = self.post(discard, json={"previous": item["id"]})
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(stale.json["error"], "progress_conflict")
        replacement = dict(self.progress_body(key, listed[0]["id"]), data=self.progress_upload(b"changed"))
        self.assertEqual(self.post("progress", json=replacement).status_code, 200)
        self.assertEqual(self.get("progress/" + data["id"]).status_code, 404)
        self.assertEqual(self.post(discard, json={"previous": replacement["head"]["id"]}).json, {"ok": True})
        self.assertEqual(self.post("progress/" + other["key"] + "/discard",
                                   json={"previous": other["head"]["id"]}).status_code, 200)
        self.assertFalse(list((self.state / "projects").glob("progress-*")))
        self.assertEqual(self.get("library").json["progress"], [])
        self.assertEqual(self.get("library").json["saved"], saved)
        with self.get("revision/" + manual["id"]) as res:
            self.assertEqual(res.data, b"manual")

    def test_progress_integrity_and_rollback(self):
        key = "3" * 32
        source = {"id": "f" * 64, "sample": "8", "sha": "d" * 64}
        with self.app.database() as db:
            db.execute(
                "INSERT INTO files(id,path,digest,samples) VALUES(?,?,?,?)",
                (source["id"], "test.ncf", source["sha"], json.dumps([{"id":"8","name":"Tube 8"}])),
            )
        body = dict(self.progress_body(key), sources=[source], data=self.progress_upload(b"data"))
        for change in ({"gates": -1}, {"samples": True}, {"key": "../bad"}, {"head": None},
                       {"data": body["head"]}, {"previous": 12}, {"plots": "1"}):
            self.assertEqual(self.post("progress", json={**body, **change}).status_code, 400)
        for change in ({"sources": [dict(source, sha="0"*64)]}, {"sources": [dict(source, sample="9")]},
                       {"head": dict(body["head"], sha="0"*64)}, {"data": dict(body["data"], size=3)}):
            self.assertEqual(self.post("progress", json={**body, **change}).status_code, 409)
        first = self.post("progress", json=body).json
        self.assertEqual(first["sources"], [dict(source, path="test.ncf", name="Tube 8")])
        second = dict(self.progress_body(key, first["id"]), data=self.progress_upload(b"new data"))
        # Fail after both blobs move but before the database row commits.
        with self.app.database() as db:
            db.execute("""CREATE TRIGGER refuse_progress BEFORE UPDATE ON progress
                          BEGIN SELECT RAISE(ABORT, 'simulated failure'); END""")
        try:
            with patch.dict(self.app.app.config, TESTING=True):
                with self.assertRaises(sqlite3.IntegrityError):
                    self.post("progress", json=second)
        finally:
            with self.app.database() as db:
                db.execute("DROP TRIGGER refuse_progress")
        self.assertEqual(self.get("library").json["progress"], [first])
        with self.get("progress/" + first["data"]["id"]) as res:
            self.assertEqual(res.data, b"data")
        self.assertEqual(self.post("progress", json=second).status_code, 200)
        self.post("progress/" + key + "/discard", json={"previous": second["head"]["id"]})
        with self.app.database() as db:
            db.execute("DELETE FROM files WHERE id=?", (source["id"],))

    def test_progress_personal_space_and_legacy_login(self):
        key = "4" * 32
        body = self.progress_body(key)
        self.assertEqual(self.post("progress", json=body).status_code, 200)
        self.app.members.create(self.state, "personal", "fixture-password", 5)
        other = self.app.app.test_client()
        other.environ_base["HTTP_X_FLOW_CLIENT"] = "ff174-r1"
        self.assertEqual(other.post("/login", base_url=BASE, headers=HEADERS,
                         data={"username":"personal","password":"fixture-password"}).status_code, 303)
        space = next((self.state / "spaces").glob("*/library.sqlite"))
        with self.app.database(space.parent) as db:
            db.execute("DROP TABLE progress")
        head = body["head"]["id"]
        with patch.object(self, "client", other):
            self.assertEqual(self.get("library").json["progress"], [])
            self.assertEqual(self.get("progress/" + head).status_code, 404)
            self.assertEqual(self.post("progress/" + key + "/discard", json={"previous":head}).status_code,409)
            self.assertEqual(self.post("progress", json=body).status_code, 409)
            member = self.progress_body(key)
            self.assertEqual(self.post("progress", json=member).status_code, 200)
            extra = self.post("uploads").json["id"]
            self.assertEqual(self.post(f"uploads/{extra}/0", data=b"xx").status_code, 507)
            self.assertEqual(self.get("library").json["space"]["used"], 4)
        self.assertEqual(self.get("progress/" + member["head"]["id"]).status_code, 404)
        with self.get("progress/" + head) as res:
            self.assertEqual(res.data, b"head")
        self.assertEqual(self.post("progress/" + key + "/discard", json={"previous":head}).status_code, 200)

    def test_progress_two_writers(self):
        key = "5" * 32
        previous = self.post("progress", json=self.progress_body(key)).json["id"]
        updates = [self.progress_body(key, previous) for _ in range(2)]
        cookie = self.client.get_cookie("ff-local", domain="127.0.0.1")

        def save(body):
            client = self.app.app.test_client()
            client.environ_base["HTTP_X_FLOW_CLIENT"] = "ff174-r1"
            client.set_cookie("ff-local", cookie.value, domain="127.0.0.1")
            return client.post("/api/progress", headers=HEADERS, base_url=BASE, json=body)

        with ThreadPoolExecutor(2) as pool:
            replies = list(pool.map(save, updates))
        self.assertEqual(sorted(r.status_code for r in replies), [200, 409])
        for reply, update in zip(replies, updates):
            if reply.status_code == 409:
                self.assertEqual(reply.json["error"], "progress_conflict")
                self.post("uploads/" + update["head"]["id"] + "/cancel")
            else:
                winner = reply.json
        self.assertEqual(self.get("library").json["progress"], [winner])
        self.assertEqual(self.post("progress/" + key + "/discard", json={"previous": winner["id"]}).status_code, 200)

    def test_progress_protects_only_referenced_managed_files(self):
        content = (FIXTURES / "mock-paired.fcs").read_bytes()

        def upload(name):
            meta = {"name": name, "size": len(content)}
            key = self.post("space/uploads", json=meta).json["id"]
            self.assertEqual(self.post(f"space/uploads/{key}/0", data=content).status_code, 200)
            return self.post("space/finish/" + key, json=meta).json["id"]

        unrelated = upload("unrelated.fcs")
        linked = upload("linked.fcs")
        legacy = upload("legacy.fcs")
        with self.app.database() as db:
            db.execute("DROP TABLE progress")
        self.assertEqual(self.post("space/remove", json={"id": legacy}).status_code, 200)
        source = {"id": linked, "sample": "fcs", "sha": hashlib.sha256(content).hexdigest()}
        body = dict(self.progress_body("6"*32), sources=[source], name=unrelated)
        self.assertEqual(self.post("progress", json=body).status_code, 200)
        self.assertEqual(self.post("space/remove", json={"id": unrelated}).status_code, 200)
        blocked = self.post("space/remove", json={"id": linked})
        self.assertEqual(blocked.status_code, 409)
        self.assertEqual(blocked.json, {"error":"linked"})
        with self.get(f"sample/{linked}/fcs") as res:
            self.assertEqual(res.data, content)
        self.assertEqual(self.post("progress/" + body["key"] + "/discard",
                                   json={"previous": body["head"]["id"]}).status_code, 200)
        self.assertEqual(self.post("space/remove", json={"id": linked}).status_code, 200)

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

    def test_versioned_static_assets_survive_upgrade(self):
        with tempfile.TemporaryDirectory() as tmp:
            current = Path(tmp) / "current"
            previous = Path(tmp) / "previous"
            for folder in [current, previous]:
                (folder / "assets").mkdir(parents=True)
                (folder / "assets/app.js").write_text(folder.name)
            (previous / "wasm").mkdir()
            (previous / "wasm/old.wasm").write_bytes(b"old")
            (previous / "private").write_bytes(b"private")
            with patch.object(self.app, "DIST", current), patch.dict(os.environ, FLOW_PREVIOUS_DIST=str(previous)):
                with self.client.get("/assets/app.js", base_url=BASE) as res:
                    self.assertEqual(res.data, b"current")
                with self.client.get("/wasm/old.wasm", base_url=BASE) as res:
                    self.assertEqual(res.data, b"old")
                for path in ["/private", "/assets/../private", "/wasm/missing.wasm"]:
                    self.assertEqual(self.client.get(path, base_url=BASE).status_code, 404)
                guest = self.app.app.test_client()
                self.assertEqual(guest.get("/wasm/old.wasm", base_url=BASE).status_code, 401)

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

    def test_public_hosts_keep_separate_origins_and_cookies(self):
        first, second = "https://flow.example.test", "https://alias.example.test"
        proxy = {"X-Forwarded-Proto": "https", "X-FlowForge": "1"}
        client = self.app.app.test_client()
        client.environ_base["HTTP_X_FLOW_CLIENT"] = "ff174-r1"
        with patch.object(self.app, "PUBLIC_HOSTS", {"flow.example.test", "alias.example.test"}):
            self.assertEqual(client.get("/login", base_url=second).status_code, 403)
            self.assertEqual(client.get(
                "/login", base_url=second + ".invalid", headers=proxy
            ).status_code, 403)
            for host, other in [(first, second), (second, first)]:
                self.assertEqual(client.get(
                    "/api/library", base_url=host, headers=proxy
                ).status_code, 401)
                res = client.post(
                    "/login", base_url=host, headers={**proxy, "Origin": host},
                    data={"username": "tester", "password": "test-fixture"},
                )
                self.assertEqual(res.status_code, 303)
                self.assertIn("Strict-Transport-Security", res.headers)
                cookie = res.headers["Set-Cookie"]
                self.assertNotIn("Domain=", cookie)
                for flag in ["__Host-ff=", "Secure", "HttpOnly", "SameSite=Strict"]:
                    self.assertIn(flag, cookie)
                self.assertEqual(client.post(
                    "/api/logout", base_url=host, headers={**proxy, "Origin": other}
                ).status_code, 403)
            res = client.post("/api/logout", base_url=first, headers={**proxy, "Origin": first})
            self.assertEqual(res.status_code, 200)
            self.assertIn("Secure", res.headers["Set-Cookie"])
            self.assertEqual(client.get("/api/library", base_url=first, headers=proxy).status_code, 401)
            self.assertEqual(client.get("/api/library", base_url=second, headers=proxy).status_code, 200)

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
