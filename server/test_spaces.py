"""End-to-end Flask routes with disposable accounts, real FCS parsing and fake provider HTTP."""

import gzip
import hashlib
from concurrent.futures import ThreadPoolExecutor
import json
import os
import sys
import tempfile
import threading
import time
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

    def result(self, client, ref):
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            response = self.get(client, "space/result/" + ref)
            if response.status_code != 202:
                return response
            time.sleep(.02)
        self.fail("background import did not finish")

    def test_large_catalogue_compression_and_login_scope(self):
        c = self.new("listing-test")
        uid = next(u["uid"] for u in members.list_users(self.root) if u["name"] == "listing-test")
        rows = [dict(id=str(i), events=123, channels=["FSC-A", "SSC-A"]) for i in range(800)]
        with self.server.database(self.root / "spaces" / uid) as db:
            db.execute("INSERT INTO files VALUES(?,?,?,?,?,?,1,?,?)",
                       ("a"*64, "large.ncf", 1234, "v1", "", "", "b"*64, json.dumps(rows)))
        plain = self.get(c)
        packed = c.get("/api/library", base_url=BASE, headers={"Accept-Encoding": "gzip"})
        self.assertEqual(packed.content_encoding, "gzip")
        self.assertIn("Accept-Encoding", packed.vary)
        self.assertLess(len(packed.data), len(plain.data))
        self.assertEqual(json.loads(gzip.decompress(packed.data)), plain.json)
        self.assertEqual(plain.json["files"][0]["samples"], rows)
        url = "/?ncf=" + "a"*64 + "&sd=9&sha=" + "b"*64 + "&scope=selected"
        guest = self.server.app.test_client()
        self.assertEqual(guest.get(url, base_url=BASE).location, "/login"+url[1:])
        self.assertEqual(guest.get(url+"&scope=all", base_url=BASE).location, "/login")

    def test_chunk_replay_and_receipt_isolation(self):
        a, b = self.new("sender"), self.new("observer")
        meta = dict(name="test.fcs", size=len(FCS))
        key = self.post(a, "space/uploads", meta).json["id"]
        path = f"space/uploads/{key}/"
        part = FCS[:777]
        for _ in range(2):
            self.assertEqual(self.post(a, path+"0", part).status_code, 200)
        for ofs, value in [("0", b"q" * len(part)), ("778", b"q"), ("0", part[:10])]:
            self.assertEqual(self.post(a, path+ofs, value).status_code, 409)
        self.assertEqual(self.post(a, path+"777", FCS[777:]).status_code, 200)
        self.assertEqual(self.post(a, path+"0", part).status_code, 409)
        ref = "1"*32
        details = dict(meta, background=True, progress=ref)
        finish = "space/finish/" + key
        self.assertEqual(self.post(a, finish, dict(details, progress="!")).status_code, 400)
        self.assertEqual(self.post(a, finish, details).status_code, 202)
        self.assertEqual(self.post(a, finish, details).status_code, 409)
        self.assertEqual(self.get(b, "space/result/"+ref).status_code, 404)
        self.assertEqual(self.post(b, "space/stop/"+ref).status_code, 404)
        receipt = self.result(a, ref)
        self.assertEqual(receipt.status_code, 200)
        self.assertEqual(self.get(a, "space/result/"+ref).json, receipt.json)
        self.assertEqual(self.post(a, "space/stop/"+ref).json, {"cancelling":False})
        self.assertEqual(self.get(a, "space/progress/"+ref).json, {})
        self.assertEqual(self.get(a).json["space"]["used"], len(FCS))
        self.assertEqual(self.post(a, path+str(len(FCS)), b"q").status_code, 409)
        with ThreadPoolExecutor(1) as executor:
            with self.server.cache_lock:
                result = executor.submit(self.get, a, "sample/"+receipt.json["id"]+"/fcs")
                sample = result.result(timeout=3)
        with sample:
            self.assertEqual(sample.data, FCS)

    def test_profile_is_private_versioned_and_separate_from_login(self):
        a, b = self.new("profilea"), self.new("profileb")
        uids = {u["name"]:u["uid"] for u in members.list_users(self.root)}
        self.assertEqual(self.get(a, "account").status_code, 401)
        a.environ_base["HTTP_X_FLOW_SPACE"] = uids["profileb"]
        self.assertEqual(self.get(a, "account").status_code, 401)
        a.environ_base["HTTP_X_FLOW_SPACE"] = uids["profilea"]
        b.environ_base["HTTP_X_FLOW_SPACE"] = uids["profileb"]
        blank = self.get(a, "account").json
        self.assertEqual(blank["username"], "profilea")
        self.assertEqual(blank["role"], "member")
        self.assertEqual(blank["profile"], dict(displayName="", organization="", revision=0))
        edit = dict(displayName="  User A ", organization="实验室", revision=0)
        for bad in (dict(uid=uids["profileb"]), dict(quota=100), dict(displayName="a\nb"),
                    dict(displayName="\u202eb"), dict(organization="x"*101), dict(revision=False)):
            self.assertEqual(self.post(a, "account", dict(edit, **bad)).status_code, 400)
        result = self.post(a, "account", edit).json
        self.assertEqual(result, dict(displayName="User A", organization="实验室", revision=1))
        self.assertEqual(self.post(a, "account", edit).status_code, 409)
        self.assertEqual(self.get(a).json["displayName"], "User A")
        self.assertEqual(self.get(a).json["owner"], "profilea")
        self.assertEqual(self.get(b).json["displayName"], "")
        self.assertEqual(self.get(b, "account").json["profile"], blank["profile"])
        meta = {"name":"new.fcs", "size":len(FCS)}
        key = self.post(a, "space/uploads", meta).json["id"]
        self.post(a, f"space/uploads/{key}/0", FCS)
        storage = self.get(a, "account").json["storage"]
        self.assertEqual((storage["used"],storage["pending"]), (len(FCS),len(FCS)))
        self.post(a, "space/finish/"+key, meta)
        storage = self.get(a, "account").json["storage"]
        self.assertEqual(storage, dict(inputs=len(FCS), projects=0, pending=0,
                                       used=len(FCS), quota=members.DEFAULT_QUOTA))
        self.assertEqual(self.get(b, "account").json["storage"]["used"], 0)

    def test_background_failure_cleans_up(self):
        user = self.new("bad-data")
        data = dict(name="invalid.ncf", size=27, progress="2"*32, background=True)
        key = self.post(user, "space/uploads", data).json["id"]
        self.post(user, f"space/uploads/{key}/0", b"x"*27)
        self.assertEqual(self.post(user, "space/finish/"+key, data).status_code, 202)
        response = self.result(user, data["progress"])
        self.assertEqual((response.status_code, response.json), (422, {"error":"inventory_failed"}))
        self.assertEqual(self.get(user).json["space"]["used"], 0)

    def test_cancel_copy_and_recheck_quota(self):
        for case in ("cancel", "quota", "complete"):
            user = self.new(case)
            uid = next(r["uid"] for r in members.list_users(self.root) if r["name"] == case)
            step, resume = threading.Event(), threading.Event()

            class Delayed(Reply):
                def iter_content(self, size):
                    yield FCS[:100]
                    step.set()
                    if not resume.wait(5):
                        raise TimeoutError()
                    yield FCS[100:]

            item = dict(name="test.fcs", size=len(FCS), connection="user", id="source", version="1")
            ref = "3"*32
            with patch.object(self.server.clouds, "selection", return_value=item), \
                 patch.object(self.server.clouds, "download", return_value=Delayed()):
                try:
                    response = self.post(user, "space/import/google", dict(progress=ref, background=True))
                    self.assertEqual(response.status_code, 202)
                    self.assertTrue(step.wait(4))
                    state = self.get(user, "space/result/"+ref)
                    self.assertEqual(state.status_code, 202)
                    self.assertEqual(state.json, dict(stage="copying", received=100, total=len(FCS)))
                    if case == "cancel":
                        self.assertEqual(self.post(user, "space/stop/"+ref).json, {"cancelling":True})
                    if case == "quota":
                        members.set_quota(self.root, uid, len(FCS)-1)
                finally:
                    resume.set()
                receipt = self.result(user, ref)
                if case == "complete":
                    self.assertEqual(receipt.status_code, 200)
                    self.assertIn("indexing", receipt.json["timingsMs"])
                else:
                    expected = (409, "cancelled") if case == "cancel" else (507, "quota")
                    self.assertEqual((receipt.status_code, receipt.json["error"]), expected)
                    self.assertEqual(self.get(user).json["space"]["used"], 0)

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

    @patch("ncf_hosted._boot_id", "test-boot")
    def test_cloud_ncf_open_and_reuse(self):
        """Full authenticated route, genuine CLI, projection worker and fake DAV."""
        import ncf_hosted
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

        with patch("requests.request", side_effect=provider), patch("ncf_hosted._boot_id", "test-boot"):
            self.post(a, "cloud/nextcloud/connect", {"login": "demo", "password": "fake-pass"})
            data = ticket()
            result = self.post(a, route, data).json
            self.assertEqual(result["sd"], "1")
            self.assertEqual(result["sha"], hashlib.sha256(raw).hexdigest())
            self.assertIn("indexing", result["timingsMs"])
            self.assertIn("verifying", result["timingsMs"])
            self.assertEqual(self.get(a, "space/progress/"+ref).json, {})
            key = result["id"]
            receipt, = self.root.glob("**/cache/" + key + ".verified")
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
            self.assertEqual(self.post(a, listing).json["items"][0]["savedId"], key)
            direct = "space/reuse/nextcloud"
            check = dict(ticket=data["ticket"], id=key)
            self.assertEqual(self.post(b, direct, check).status_code, 409)
            self.assertEqual(self.post(a, direct, dict(check, id="0"*64)).status_code, 409)
            # Simulate losing all in-process caches when the server restarts.
            ncf_hosted._verified.clear()
            ncf_hosted._snapshot.cache_clear()
            with patch("transfers.threading.Thread", side_effect=AssertionError("unexpected job")), \
                    patch("ncf_hosted.hashlib.file_digest", side_effect=AssertionError("unexpected rehash")):
                verified = self.post(a, direct, check).json
            self.assertEqual(verified, dict(id=key, sha=result["sha"], sd="1", parent="", reused=True))
            self.assertEqual(calls[-1], "HEAD")
            repeat = self.post(a, route, dict(data, open=False)).json
            self.assertEqual(repeat["id"], key)
            self.assertTrue(repeat["reused"])
            self.assertNotIn("indexing", repeat["timingsMs"])
            self.assertEqual(self.post(a, route, ticket()).json["id"], key)
            self.assertEqual(calls[-1], "HEAD")
            self.assertEqual(calls.count("GET"), 2)  # identity and one file
            version = '"second"'
            self.assertNotIn("savedId", self.post(a, listing).json["items"][0])
            self.assertEqual(self.post(a, direct, check).status_code, 409)
            self.assertEqual(self.post(a, direct, dict(check, ticket=ticket()["ticket"])).status_code, 409)
            self.assertEqual(calls.count("GET"), 2)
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
            self.assertEqual(self.post(a, "space/remove", {"id":key}).status_code, 200)
            self.assertFalse(receipt.exists())

            # A plain Import must also be ready after a restart, before a
            # graph has ever been opened. Reject a mismatched on-disk copy
            # before adding an entry to the library or saving its receipt.
            version = '"third"'
            pending = dict(ticket(), open=False)
            with patch("spaces.hashlib.file_digest", return_value=hashlib.sha256(b"bad")):
                mismatch = self.post(a, route, pending)
            self.assertEqual((mismatch.status_code, mismatch.json), (409, {"error": "integrity_failed"}))
            self.assertEqual(self.get(a).json["space"]["used"], len(raw))
            self.assertNotIn("savedId", self.post(a, listing).json["items"][0])
            saved = self.post(a, route, pending).json
            self.assertIn("verifying", saved["timingsMs"])
            self.assertNotIn("sd", saved)
            ncf_hosted._verified.clear()
            ncf_hosted._snapshot.cache_clear()
            with patch("ncf_hosted.hashlib.file_digest", side_effect=AssertionError("unexpected rehash")):
                opened = self.post(a, direct, dict(id=saved["id"], ticket=pending["ticket"])).json
            self.assertTrue(opened["reused"])
            self.assertEqual(opened["id"], saved["id"])
            self.assertEqual(calls[-1], "HEAD")

    def test_nextcloud_reuses_after_move_and_reconnect_but_rejects_stale_tickets(self):
        c = self.new("cloud-move")
        provider = "cloud/nextcloud/"
        route = "space/import/nextcloud"
        login = {"login": "demo", "password": "fake-pass"}
        calls = []

        def dav(method, url, **kw):
            if url.endswith(".fcs"):
                calls.append(method)
            return self.provider(method, url, **kw)

        with patch("requests.request", side_effect=dav):
            self.post(c, provider + "connect", login)
            old = self.post(c, provider + "list").json["items"][0]
            self.assertNotIn("savedId", old)
            data = {"ticket": old["ticket"]}
            key = self.post(c, route, data).json["id"]
            self.post(c, "space/folder", {"name": "archive"})
            self.assertEqual(self.post(c, "space/move", dict(
                previous="test.fcs", id=key, parent="archive", name="kept.fcs"
            )).status_code, 200)
            self.post(c, provider + "disconnect")
            self.post(c, provider + "connect", login)
            self.assertEqual(self.post(c, route, data).status_code, 409)
            row = self.post(c, provider + "list").json["items"][0]
            self.assertEqual(row["savedId"], key)
            reused = self.post(c, route, dict(ticket=row["ticket"])).json
            self.assertEqual((reused["id"], reused["parent"]), (key, "archive"))
            self.assertNotIn("copying", reused["timingsMs"])
            self.assertNotIn("indexing", reused["timingsMs"])
            self.assertEqual(calls, ["GET", "HEAD"])
            self.assertEqual(self.get(c).json["space"]["used"], len(FCS))
            self.assertEqual(self.post(c, "space/remove", {"id": key}).status_code, 200)
            self.assertNotIn("savedId", self.post(c, provider + "list").json["items"][0])
            fresh = self.post(c, route, dict(ticket=row["ticket"])).json
            self.assertNotEqual(fresh["id"], key)
            self.assertEqual(calls, ["GET", "HEAD", "GET"])

    def test_nextcloud_connection_key_upgrade_and_distinct_accounts(self):
        c = self.new("cloud-legacy")
        login = {"login": "demo", "password": "fake-pass"}
        account = "account"
        provider = "cloud/nextcloud/"
        direct = "space/reuse/nextcloud"

        def dav(method, url, **kw):
            if "ocs/v2" in url:
                return Reply({"ocs": {"data": {"id": account}}})
            reply = self.provider(method, url, **kw)
            if method == "PROPFIND":
                reply.content = reply.content.replace(b"/files/account/", f"/files/{account}/".encode())
            return reply

        with patch("requests.request", side_effect=dav):
            self.post(c, provider + "connect", login)
            row = self.post(c, provider + "list").json["items"][0]
            key = self.post(c, "space/import/nextcloud", dict(ticket=row["ticket"])).json["id"]
            root = next(self.root.glob("spaces/*/inputs/" + key)).parents[1]
            # Simulate the previous format, when only a connection-scoped
            # fingerprint was saved. The next verified open upgrades it.
            with self.server.app.test_request_context():
                from flask import g
                g.home = root
                g.user = {"uid": root.name}
                item = self.server.clouds.selection("nextcloud", row["ticket"])
                stable, legacy = self.server.clouds.copy_keys("nextcloud", item)
            with self.server.database(root) as db:
                db.execute("UPDATE files SET remote_id=? WHERE id=?", (legacy, key))
            saved = self.post(c, provider + "list").json["items"][0]
            self.assertEqual(saved["savedId"], key)
            check = dict(ticket=saved["ticket"], id=key)
            self.assertEqual(self.post(c, direct, check).json["id"], key)
            with self.server.database(root) as db:
                self.assertEqual(db.execute("SELECT remote_id FROM files WHERE id=?", (key,)).fetchone()[0], stable)
            self.post(c, provider + "disconnect")
            account = "different"
            self.post(c, provider + "connect", login)
            self.assertEqual(self.post(c, direct, check).status_code, 409)
            other = self.post(c, provider + "list").json["items"][0]
            self.assertNotIn("savedId", other)
            self.assertEqual(self.post(c, direct, dict(ticket=other["ticket"], id=key)).status_code, 409)

    def test_missing_copy_requires_explicit_transfer_and_matching_digest(self):
        c = self.new("cloud-missing")
        calls = []
        raw = FCS

        def dav(method, url, **kw):
            if url.endswith(".fcs"):
                calls.append(method)
                return Reply(raw, ETag='"abc"')
            return self.provider(method, url, **kw)

        with patch("requests.request", side_effect=dav):
            self.post(c, "cloud/nextcloud/connect", {"login": "demo", "password": "fake-pass"})
            data = dict(ticket=self.post(c, "cloud/nextcloud/list").json["items"][0]["ticket"])
            route = "space/import/nextcloud"
            key = self.post(c, route, data).json["id"]
            path, = self.root.glob("**/inputs/" + key)
            path.unlink()
            self.assertNotIn("savedId", self.post(c, "cloud/nextcloud/list").json["items"][0])
            self.assertEqual(self.post(c, "space/reuse/nextcloud", dict(data, id=key)).status_code, 409)
            self.assertEqual(calls, ["GET", "HEAD"])
            raw = FCS[:-1] + bytes([FCS[-1] ^ 1])
            self.assertEqual(self.post(c, route, data).status_code, 409)
            self.assertFalse(path.exists())
            raw = FCS
            result = self.post(c, route, data).json
            self.assertEqual(result["id"], key)
            self.assertNotIn("indexing", result["timingsMs"])
            self.assertEqual(path.read_bytes(), FCS)
            self.assertEqual(self.get(c).json["space"]["used"], len(FCS))
            self.assertEqual(calls, ["GET", "HEAD", "GET", "GET"])

    def test_parallel_cloud_imports_share_a_copy_and_check_its_contents(self):
        c = self.new("cloud-parallel")
        route = "space/import/nextcloud"
        started, release = threading.Event(), threading.Event()
        calls = []

        class Paused(Reply):
            def iter_content(self, size):
                started.set()
                if not release.wait(5):
                    raise TimeoutError()
                yield FCS

        def dav(method, url, **kw):
            if url.endswith(".fcs"):
                calls.append(method)
                if method == "GET":
                    return Paused(ETag='"abc"')
            return self.provider(method, url, **kw)

        with patch("requests.request", side_effect=dav):
            self.post(c, "cloud/nextcloud/connect", {"login":"demo","password":"fake-pass"})
            row = self.post(c, "cloud/nextcloud/list").json["items"][0]
            data = dict(ticket=row["ticket"], background=True)
            try:
                self.assertEqual(self.post(c, route, dict(**data, progress="a"*32)).status_code, 202)
                self.assertTrue(started.wait(4))
                self.assertEqual(self.post(c, route, dict(**data, progress="b"*32)).status_code, 202)
            finally:
                release.set()
            a, b = (self.result(c, key*32) for key in "ab")
            self.assertEqual((a.status_code, b.status_code), (200, 200))
            self.assertEqual(a.json["id"], b.json["id"])
            self.assertEqual(calls, ["GET", "HEAD"])
            self.assertEqual(len(self.get(c).json["files"]), 1)
            path, = self.root.glob("**/inputs/" + a.json["id"])
            path.write_bytes(FCS[:-1] + bytes([FCS[-1] ^ 1]))
            self.assertEqual(self.post(c, "space/reuse/nextcloud",
                                       dict(ticket=row["ticket"], id=a.json["id"])).json["error"], "integrity_failed")
            self.assertEqual(self.post(c, route, {"ticket":row["ticket"]}).status_code, 409)
            self.assertEqual(path.read_bytes()[-1], FCS[-1] ^ 1)
            self.assertEqual(len(self.get(c).json["files"]), 1)

    def test_multichannel_upload_reuses_only_the_exact_sealed_disk_checksum(self):
        import runpy
        import subprocess

        client = self.new("sealed-plate")
        fixture = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/synthetic-hosted-ncf.py"))
        path = self.root / "wide.ncf"
        # More than one SQLite page of F32 columns in each acquisition.
        fixture["create"](path, wells=2, event_count=25004, channels=24)
        blob = path.read_bytes()
        meta = dict(name=path.name, size=len(blob))
        token = self.post(client, "space/uploads", meta).json["id"]
        self.post(client, f"space/uploads/{token}/0", blob)
        key = self.post(client, f"space/finish/{token}", meta).json["id"]
        digest = hashlib.sha256(blob).hexdigest()
        uri = f"ncf-analysis/{key}?sha={digest}"
        with patch("ncf_hosted.subprocess.run", wraps=subprocess.run) as worker:
            result = self.get(client, uri)
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.json["sha"], digest)
            self.assertEqual([len(t["channels"]) for t in result.json["samples"]], [24, 24])
            self.assertIn("verifiedStat", json.loads(worker.call_args.kwargs["input"]))
            # A same-size modification must invalidate both caches and
            # recheck the full digest before serving any saved graph.
            stored, = self.root.glob(f"spaces/*/inputs/{key}")
            with stored.open("r+b") as stream:
                stream.seek(-1, 2)
                stream.write(bytes([blob[-1] ^ 1]))
            self.assertEqual(self.get(client, uri).status_code, 409)
            self.assertNotIn("verifiedStat", json.loads(worker.call_args.kwargs["input"]))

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
            sample = fixture["graph"](2, "Comp-")
            plot = sample.fields["_plots"].fields["list"].fields["_items"][0]
            draw = plot.fields["_drawObjects"].fields["graphicsList"].fields["_items"][0]
            draw.name = "DrawTools.DrawQuadrant"
            group = draw.fields["DrawObject+_gates"].fields["list"]
            group.fields["items"] = fixture["seq"](*[
                fixture["obj"]("Gate", _id=fixture["num"](i), _drawObject=draw)
                for i in range(1, 5)
            ])
            db.execute("UPDATE SampleConfig SET Graph=? WHERE SC_ID=2",
                       (fixture["Writer"]().encode(sample),))
        uri, query = upload("quadrant.ncf")
        issue = self.get(c, uri + query)
        self.assertEqual(issue.status_code, 422)
        self.assertEqual(issue.headers["X-Flow-NCF-Stage"], "gates")
        self.assertEqual(issue.json["detail"], "quadrants")
        self.assertEqual(issue.json["specimens"], result.json["specimens"])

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
