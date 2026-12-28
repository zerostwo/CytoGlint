"""End-to-end Flask routes with disposable accounts, real FCS parsing and fake provider HTTP."""

import hashlib
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import members
from cryptography.fernet import Fernet
from werkzeug.security import generate_password_hash

BASE = "http://127.0.0.1:9118"
HEADERS = {"Origin": BASE, "X-FlowForge": "1"}
FCS = (Path(__file__).parent.parent / "fixtures/mock-paired.fcs").read_bytes()


class Reply:
    def __init__(self, data=None, status=200, **headers):
        self.status_code = status
        self.content = data
        self.headers = headers

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def json(self):
        return self.content

    def iter_content(self, size):
        yield self.content[:100]
        yield self.content[100:]


class Spaces(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.root = Path(tmp.name)
        (cls.root / "account.json").write_text(
            json.dumps(
                {"name": "original", "hash": generate_password_hash("test-fixture")}
            )
        )
        (cls.root / "index.html").write_text("<head></head>")
        env = patch.dict(
            os.environ,
            FLOW_STATE=tmp.name,
            FLOW_DIST=tmp.name,
            FLOW_SYNC="0",
            FLOW_PORT="9118",
            FLOW_ROOT="",
            FLOW_COMPUTE_NODE="",
            FLOW_GOOGLE_CLIENT_ID="client",
            FLOW_GOOGLE_CLIENT_SECRET="secret",
            FLOW_ONEDRIVE_CLIENT_ID="client",
            FLOW_ONEDRIVE_CLIENT_SECRET="secret",
            FLOW_NEXTCLOUD_URL="https://dav.example",
            FLOW_CLOUD_KEY=Fernet.generate_key().decode(),
        )
        env.start()
        cls.addClassCleanup(env.stop)
        mods = patch.dict(sys.modules)
        mods.start()
        cls.addClassCleanup(mods.stop)
        for name in ("source", "app"):
            sys.modules.pop(name, None)
        import app

        cls.server = app

    def new(self, name, quota=members.DEFAULT_QUOTA):
        members.create(self.root, name, "fake-test-password", quota)
        c = self.server.app.test_client()
        c.environ_base["HTTP_X_FLOW_CLIENT"] = "ff174-r1"
        self.assertEqual(
            c.post(
                "/login",
                data={"username": name, "password": "fake-test-password"},
                base_url=BASE,
                headers=HEADERS,
            ).status_code,
            303,
        )
        return c

    def get(self, c, route="library"):
        return c.get("/api/" + route, base_url=BASE)

    def post(self, c, route, data=None):
        args = {"data": data} if isinstance(data, bytes) else {"json": data or {}}
        return c.post("/api/" + route, base_url=BASE, headers=HEADERS, **args)

    def test_separate_accounts(self):
        a, b = self.new("alice"), self.new("bob")
        self.assertEqual(self.get(a).json["space"]["quota"], 100 * 1024**3)
        for route in ("sync", "connect"):
            self.assertEqual(self.post(a, route).status_code, 403)
        self.assertEqual(self.post(a, "space/folder", {"name": ".."}).status_code, 400)
        self.assertEqual(
            self.post(a, "space/folder", {"name": "test"}).status_code, 200
        )
        meta = {"parent": "test", "name": "mock.fcs", "size": len(FCS)}
        key = self.post(a, "space/uploads", meta).json["id"]
        self.assertEqual(self.post(b, f"space/uploads/{key}/0", FCS).status_code, 409)
        self.assertEqual(self.post(a, f"space/uploads/{key}/0", FCS).status_code, 200)
        source = self.post(a, "space/finish/" + key, meta).json["id"]
        self.assertEqual(self.post(a, "space/uploads", meta).status_code, 409)
        self.assertEqual(
            self.post(a, "space/remove", {"folder": "test"}).status_code, 409
        )
        with self.get(a, f"sample/{source}/fcs") as reply:
            self.assertEqual(reply.data, FCS)
        self.assertEqual(
            self.post(
                a, f"metadata/{source}/fcs", {"rev": 0, "data": {"project": "test"}}
            ).status_code,
            200,
        )
        project = self.post(a, "uploads").json["id"]
        self.assertEqual(self.post(a, f"uploads/{project}/0", b"test").status_code, 200)
        data = {
            "name": "result",
            "sources": [{"id": source, "sample": "fcs"}],
            "size": 4,
            "sha": hashlib.sha256(b"test").hexdigest(),
        }
        self.assertEqual(self.post(a, "finish/" + project, data).status_code, 200)
        self.assertEqual(self.post(a, "space/remove", {"id": source}).status_code, 409)
        move = {"previous": "test/mock.fcs", "id": source, "name": "renamed.fcs"}
        self.assertEqual(self.post(b, "space/move", move).status_code, 404)
        self.assertEqual(self.post(a, "space/move", move).status_code, 200)
        lib = self.get(a).json
        self.assertEqual(lib["files"][0]["path"], "renamed.fcs")
        self.assertEqual(lib["saved"][0]["sources"][0]["path"], "test/mock.fcs")
        self.assertEqual(self.post(a, "space/move", move).status_code, 409)
        for route in (
            f"sample/{source}/fcs",
            f"metadata/{source}/fcs",
            "ncf-analysis/" + source,
            "revision/" + project,
        ):
            self.assertEqual(self.get(b, route).status_code, 404)
        self.assertEqual(self.post(b, "space/remove", {"id": source}).status_code, 404)
        self.assertEqual(self.get(a).json["space"]["used"], len(FCS) + 4)
        for key in ("files", "saved", "edits"):
            self.assertFalse(self.get(b).json[key])
        self.assertFalse(self.get(b).json["space"]["folders"])
        self.assertEqual(
            b.get(
                "/api/library", base_url=BASE, headers={"X-Flow-Space": "owner"}
            ).status_code,
            401,
        )
        members.create(self.root, "bob", "rotated-password", rotate=True)
        self.assertEqual(self.get(b).status_code, 401)
        self.assertEqual(self.get(a).status_code, 200)

    def test_bootstrap(self):
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            members.bootstrap(state, "owner", "test-fixture-123")
            with self.assertRaises(ValueError):
                members.bootstrap(state, "other", "second-password")
            self.assertEqual(
                json.loads((state / "account.json").read_text())["name"], "owner"
            )

    def test_combined_quota(self):
        c = self.new("tiny", len(FCS))
        meta = {"name": "x.fcs", "size": len(FCS)}
        key = self.post(c, "space/uploads", meta).json["id"]
        project = self.post(c, "uploads").json["id"]
        self.assertEqual(self.post(c, f"uploads/{project}/0", b"1234").status_code, 200)
        self.assertEqual(self.post(c, f"space/uploads/{key}/0", FCS).status_code, 507)
        self.assertEqual(self.post(c, f"uploads/{project}/4", FCS).status_code, 507)
        self.assertEqual(self.get(c).json["space"]["used"], 4)

    def provider(self, method, url, **kw):
        self.assertFalse(kw["allow_redirects"])
        if method == "POST":
            return Reply(
                {
                    "access_token": "fake-access",
                    "refresh_token": "fake-refresh",
                    "expires_in": 3600,
                }
            )
        if method == "PROPFIND":
            return Reply(
                f"""<d:multistatus xmlns:d="DAV:"><d:response>
              <d:href>/remote.php/dav/files/account/test.fcs</d:href>
              <d:propstat><d:prop><d:getetag>"abc"</d:getetag>
              <d:getcontentlength>{len(FCS)}</d:getcontentlength></d:prop></d:propstat>
              </d:response></d:multistatus>""".encode(),
                207,
            )
        if "ocs/v2" in url:
            return Reply({"ocs": {"data": {"id": "account"}}})
        if "dav.example" in url:
            self.assertEqual(kw["headers"]["If-Match"], '"abc"')
            return Reply(FCS, ETag='"abc"')
        if url.endswith("/children"):
            return Reply(
                {
                    "value": [
                        {
                            "name": "test.fcs",
                            "size": len(FCS),
                            "id": "key",
                            "eTag": "abc",
                        }
                    ]
                }
            )
        if url.endswith("/content"):
            return Reply(None, 302, Location="https://files.1drv.com/file")
        if "1drv.com" in url:
            self.assertNotIn("headers", kw)
            return Reply(FCS)
        if url.endswith("/files"):
            return Reply(
                {
                    "files": [
                        {
                            "name": "test.fcs",
                            "id": "key",
                            "mimeType": "binary",
                            "size": len(FCS),
                            "version": "abc",
                        }
                    ]
                }
            )
        if kw.get("stream"):
            return Reply(FCS)
        return Reply({"version": "abc", "eTag": "abc"})

    def test_browser_approval(self):
        user, other = self.new("browser"), self.new("other")
        start = Reply(
            {
                "login": "https://dav.example/login/v2/flow/test",
                "poll": {
                    "endpoint": "https://dav.example/login/v2/poll",
                    "token": "private-token",
                },
            }
        )
        approved = Reply(
            {
                "server": "https://dav.example",
                "loginName": "demo",
                "appPassword": "private-password",
            }
        )
        verified = Reply({"ocs": {"data": {"id": "demo"}}})
        path = "cloud/nextcloud/"
        with patch(
            "requests.request",
            side_effect=[start, Reply(status=404), approved, verified, start],
        ) as external:
            begin = self.post(user, path + "connect", {"method": "browser"})
            self.assertNotIn(b"private-token", begin.data)
            ref = {"ref": begin.json["ref"]}
            self.assertEqual(self.post(other, path + "poll", ref).status_code, 409)
            self.assertEqual(
                self.post(user, path + "poll", {"ref": "invalid"}).status_code, 409
            )
            self.assertTrue(self.post(user, path + "poll", ref).json["pending"])
            self.assertFalse(self.post(user, path + "poll", ref).json["pending"])
            self.assertEqual(self.post(user, path + "poll", ref).status_code, 409)
            self.assertTrue(
                self.get(user).json["space"]["providers"]["nextcloud"]["linked"]
            )
            self.assertNotIn(b"private-password", self.get(user).data)
            self.post(user, path + "disconnect")
            begin = self.post(user, path + "connect", {"method": "browser"})
            self.post(user, path + "disconnect")
            self.assertEqual(
                self.post(user, path + "poll", {"ref": begin.json["ref"]}).status_code,
                409,
            )
            self.assertEqual(external.call_count, 5)

    def test_owner_setup(self):
        admin = self.server.app.test_client()
        admin.environ_base["HTTP_X_FLOW_CLIENT"] = "ff174-r1"
        self.assertEqual(
            admin.post(
                "/login",
                data={"username": "original", "password": "test-fixture"},
                base_url=BASE,
                headers=HEADERS,
            ).status_code,
            303,
        )
        user = self.new("ordinary")
        route = "cloud/google/"
        config = {
            "client_id": "myclient",
            "client_secret": "never-echo-me",
            "password": "test-fixture",
        }
        with patch.dict(
            os.environ, FLOW_GOOGLE_CLIENT_ID="", FLOW_GOOGLE_CLIENT_SECRET=""
        ):
            self.assertFalse(
                self.get(user).json["space"]["providers"]["google"]["enabled"]
            )
            self.assertEqual(self.post(user, route + "setup", config).status_code, 403)
            self.assertEqual(
                self.post(
                    admin, route + "setup", {**config, "password": "wrong"}
                ).status_code,
                403,
            )
            self.assertEqual(self.post(admin, route + "setup", config).status_code, 200)
            self.assertEqual(self.post(admin, route + "setup", config).status_code, 409)
            self.assertNotIn(
                b"never-echo-me", (self.root / "oauth-google").read_bytes()
            )
            self.assertTrue(
                self.get(user).json["space"]["providers"]["google"]["enabled"]
            )
            reply = self.post(user, route + "connect")
            self.assertNotIn(b"never-echo-me", reply.data)
            self.assertIn("client_id=myclient", reply.json["url"])

    def test_drives(self):
        with patch("requests.request", side_effect=self.provider):
            for provider in ("google", "onedrive", "nextcloud"):
                with self.subTest(provider=provider):
                    a, b = self.new(provider), self.new(provider + "2")
                    route = "cloud/" + provider + "/"
                    reply = self.post(
                        a, route + "connect", {"login": "demo", "password": "fake-pass"}
                    )
                    if provider != "nextcloud":
                        params = parse_qs(urlsplit(reply.json["url"]).query)
                        self.assertEqual(
                            params["redirect_uri"], [BASE + "/oauth/" + provider]
                        )
                        flow = {"code": "test", "state": params["state"][0]}
                        self.assertEqual(
                            self.post(b, route + "complete", flow).status_code, 409
                        )
                        self.assertEqual(
                            self.post(a, route + "complete", flow).status_code, 200
                        )
                        self.assertEqual(
                            self.post(a, route + "complete", flow).status_code, 409
                        )
                    self.assertFalse(
                        self.get(b).json["space"]["providers"][provider]["linked"]
                    )
                    reply = self.post(a, route + "list")
                    self.assertNotIn(b"fake-", reply.data)
                    ticket = {"ticket": reply.json["items"][0]["ticket"]}
                    transfer = "space/import/" + provider
                    self.assertEqual(self.post(b, transfer, ticket).status_code, 409)
                    key = self.post(a, transfer, ticket).json["id"]
                    self.assertEqual(
                        self.post(a, route + "disconnect").status_code, 200
                    )
                    self.assertEqual(self.post(a, transfer, ticket).status_code, 409)
                    with self.get(a, f"sample/{key}/fcs") as fp:
                        self.assertEqual(fp.data, FCS)
                    self.assertEqual(
                        self.post(a, "space/remove", {"id": key}).status_code, 200
                    )
                    self.assertEqual(self.get(a).json["space"]["used"], 0)

    def test_cloud_ncf_open_and_reuse(self):
        """Full authenticated route, genuine CLI, projection worker and fake DAV."""
        import runpy

        root = Path(__file__).resolve().parents[1]
        path = self.root / "synthetic-plate.ncf"
        runpy.run_path(str(root / "scripts/synthetic-hosted-ncf.py"))["create"](path)
        raw = path.read_bytes()
        a, b = self.new("plate-a"), self.new("plate-b")
        calls = []
        version = '"abc"'
        short = False

        def provider(method, url, **kw):
            calls.append(method)
            if method == "PROPFIND":
                return Reply(f"""<d:multistatus xmlns:d="DAV:"><d:response>
                    <d:href>/remote.php/dav/files/account/plate.ncf</d:href>
                    <d:propstat><d:prop><d:getetag>{version}</d:getetag>
                    <d:getcontentlength>{len(raw)}</d:getcontentlength></d:prop></d:propstat>
                    </d:response></d:multistatus>""".encode(), 207)
            if url.endswith("/plate.ncf"):
                self.assertIn(method, ("HEAD", "GET"))
                self.assertIn("If-Match", kw["headers"])
                return Reply(raw[:-1] if short else raw, ETag=version)
            return self.provider(method, url, **kw)

        route = "space/import/nextcloud"
        listing = "cloud/nextcloud/list"
        ref = "a"*32

        def ticket():
            return dict(open=True, progress=ref,
                        ticket=self.post(a, listing).json["items"][0]["ticket"])

        with patch("requests.request", side_effect=provider):
            self.post(a, "cloud/nextcloud/connect", {"login": "demo", "password": "fake-pass"})
            data = ticket()
            result = self.post(a, route, data).json
            self.assertEqual(result["sd"], "1")
            self.assertEqual(result["sha"], hashlib.sha256(raw).hexdigest())
            self.assertIn("indexing", result["timingsMs"])
            self.assertEqual(self.get(a, "space/progress/"+ref).json, {})
            key = result["id"]
            uri = f"ncf-analysis/{key}?sha=" + result["sha"]
            self.assertEqual(self.get(b, uri).status_code, 404)
            tubes = self.get(a, uri).json["samples"]
            self.assertEqual([t["well"] for t in tubes], ["A1","A2"])
            for tube in tubes:
                self.assertEqual((tube["groupId"], tube["group"]), ("11", "Controls"))
                self.assertEqual(tube["channels"], ["BL1-A", "BL2-A"])
                self.assertEqual(tube["plots"][0]["name"], "Saved plot")
                self.assertEqual(tube["gates"][0]["xChannel"], "BL1-A")
                self.assertEqual(tube["gates"][0]["stat"]["inGate"], 2)
                self.assertAlmostEqual(tube["compensation"]["matrix"][1][0], 0.1)
            self.assertEqual(self.post(a, route, dict(data, open=False)).status_code, 409)
            self.assertEqual(self.post(a, route, ticket()).json["id"], key)
            self.assertEqual(calls[-1], "HEAD")
            version = '"second"'
            self.assertEqual(self.post(a, route, data).status_code, 409)
            short = True
            self.assertEqual(self.post(a, route, ticket()).status_code, 409)
            self.assertEqual(self.get(a).json["space"]["used"], len(raw))
            short = False
            new = self.post(a, route, ticket()).json
            self.assertNotEqual(new["id"], key)
            files = self.get(a).json["files"]
            self.assertEqual(len({f["path"] for f in files}), 2)
            self.assertEqual(next(f["path"] for f in files if f["id"] == key), "plate.ncf")
            self.assertEqual(path.read_bytes(), raw)

    def test_raw_ncf_preserves_only_verified_grouping_despite_rejected_gates(self):
        import runpy
        import sqlite3
        from contextlib import closing

        c = self.new("raw-groups")
        other = self.new("raw-groups-other")
        fixture = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/synthetic-hosted-ncf.py"))
        path = self.root / "raw-groups.ncf"
        fixture["create"](path)

        def upload(name):
            blob = path.read_bytes()
            meta = dict(name=name, size=len(blob))
            token = self.post(c, "space/uploads", meta).json["id"]
            self.post(c, f"space/uploads/{token}/0", blob)
            key = self.post(c, f"space/finish/{token}", meta).json["id"]
            return f"ncf-analysis/{key}", "?sha=" + hashlib.sha256(blob).hexdigest()

        with closing(sqlite3.connect(path)) as db, db:
            # Two distinct source specimens can share the same display name.
            experiment = fixture["experiment"]()
            root = experiment.fields["_rootSampleGroup"]
            first = root.fields["_children"].fields["Collection`1+items"].fields["_items"][0]
            second = fixture["obj"]("Specimen", **{"SampleGroup+_id": fixture["num"](12),
                "SampleGroup+_name": "Controls", "SampleGroup+_parent": root})
            root.fields["_children"].fields["Collection`1+items"] = fixture["seq"](first, second)
            db.execute("UPDATE ExpDoc SET FldValue=?", (fixture["Writer"]().encode(experiment),))
            sample = fixture["graph"](2, "Comp-")
            sample.fields["_logicGates"].fields["List`1+_size"] = fixture["num"](1)
            db.execute("UPDATE SampleConfig SET GroupID=12, Graph=? WHERE SC_ID=2",
                       (fixture["Writer"]().encode(sample),))
            for table in ("SampleData", "SampleDataData"):
                db.execute(f"UPDATE {table} SET SD_ID=100 WHERE SD_ID=1")
        uri, query = upload("unsupported-gates.ncf")
        source = path.read_bytes()
        self.assertEqual(self.get(other, uri + query).status_code, 404)
        self.assertEqual(self.get(c, uri + "?sha=stale").status_code, 409)
        self.assertNotIn("specimens", self.get(c, uri).json)
        result = self.get(c, uri + query)
        self.assertEqual(result.status_code, 422)
        self.assertEqual(result.headers["X-Flow-NCF-Stage"], "gates")
        self.assertEqual(set(result.json), {"error", "specimens"})
        self.assertCountEqual(result.json["specimens"], [
            dict(id="100", sc="1", groupId="11", group="Controls"),
            dict(id="2", sc="2", groupId="12", group="Controls"),
        ])
        self.assertEqual(path.read_bytes(), source)

        with closing(sqlite3.connect(path)) as db, db:
            db.execute("DROP TABLE ExpDoc")
            db.execute("UPDATE SampleConfig SET GroupID=0 WHERE SC_ID=2")
        uri, query = upload("no-graph.ncf")
        result = self.get(c, uri + query)
        self.assertEqual(result.status_code, 422)
        self.assertEqual(result.headers["X-Flow-NCF-Stage"], "experiment")
        self.assertEqual(result.json["specimens"], [dict(id="100", sc="1", groupId="11")])

    def test_unsupported_ncf_has_safe_diagnostic(self):
        c = self.new("raw-only")
        blob = (Path(__file__).parent.parent / "fixtures/ncf/graph-f32-a10.ncf").read_bytes()
        meta = dict(name="raw.ncf", size=len(blob))
        token = self.post(c, "space/uploads", meta).json["id"]
        self.post(c, f"space/uploads/{token}/0", blob)
        key = self.post(c, f"space/finish/{token}", meta).json["id"]
        sha = hashlib.sha256(blob).hexdigest()
        result = self.get(c, f"ncf-analysis/{key}?sha={sha}")
        self.assertEqual(result.status_code, 422)
        self.assertEqual(result.headers["X-Flow-NCF-Stage"], "experiment")
        with self.get(c, f"sample/{key}/7?sha={sha}") as events:
            self.assertTrue(events.data.startswith(b"FCS"))
        self.assertEqual(self.get(c, f"sample/{key}/7?sha=bad").status_code, 409)
