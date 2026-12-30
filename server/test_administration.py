"""Hosted registration and administration using only temporary accounts."""

import os
import re
import sys
import tempfile
import unittest
from html.parser import HTMLParser
from pathlib import Path
from unittest.mock import patch

import activity
import members

BASE = "http://127.0.0.1:9118"
ORIGIN = {"Origin": BASE}
PASSWORD = "synthetic-password"
GIB = 1024**3


class HiddenFields(HTMLParser):
    def __init__(self, response):
        super().__init__()
        self.values = {}
        self.feed(response.text)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "input" and attrs.get("type") == "hidden":
            self.values[attrs.get("name")] = attrs.get("value")


class Administration(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        members.bootstrap(self.root, "original", PASSWORD)
        (self.root / "index.html").write_text("<head></head>")
        env = patch.dict(os.environ, clear=True, FLOW_STATE=tmp.name, FLOW_DIST=tmp.name,
                         FLOW_CLI="/unused", FLOW_SYNC="0", FLOW_PORT="9118")
        env.start()
        self.addCleanup(env.stop)
        mods = patch.dict(sys.modules)
        mods.start()
        self.addCleanup(mods.stop)
        for name in ("source", "app", "administration"):
            sys.modules.pop(name, None)
        from app import app

        self.app = app
        self.app.testing = True
        self.owner = self.login("original")
        self.visitor = self.app.test_client()

    def login(self, name):
        client = self.app.test_client()
        client.environ_base["HTTP_X_FLOW_CLIENT"] = self.app.config["FLOW_CLIENT_VERSION"]
        response = client.post("/login?next=admin", base_url=BASE, headers=ORIGIN,
                               data={"username": name, "password": PASSWORD})
        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.location, "/admin" if name == "original" else "/")
        return client

    def form(self, action, **fields):
        page = self.owner.get("/admin", base_url=BASE)
        self.assertEqual(page.status_code, 200)
        tokens = HiddenFields(page).values
        if action == "issue":
            fields["nonce"] = tokens["nonce"]
        return dict(action=action, csrf=tokens["csrf"], **fields)

    def manage(self, action, **fields):
        response = self.owner.post("/admin", base_url=BASE, headers=ORIGIN, data=self.form(action, **fields))
        self.assertEqual(response.status_code, 303)

    def test_owner_only_and_session_bound_forms(self):
        anonymous = self.visitor.get("/admin", base_url=BASE)
        self.assertEqual((anonymous.status_code, anonymous.location), (302, "/login?next=admin"))
        self.assertEqual(self.visitor.get("/admin.js", base_url=BASE).status_code, 401)
        with self.owner.get("/admin.js", base_url=BASE) as script:
            self.assertEqual(script.status_code, 200)
        members.create(self.root, "member", PASSWORD)
        member = self.login("member")
        for path in ["/admin", "/admin.js"]:
            self.assertEqual(member.get(path, base_url=BASE).status_code, 403)
        data = self.form("settings", quota="2")
        for client, headers, form, status in [
            (self.visitor, ORIGIN, data, 401),
            (member, ORIGIN, data, 403),
            (self.login("original"), ORIGIN, data, 403),
            (self.owner, {"Origin": "https://other.invalid"}, data, 403),
            (self.owner, ORIGIN, dict(data, csrf=""), 403),
        ]:
            self.assertEqual(client.post("/admin", base_url=BASE, headers=headers, data=form).status_code, status)
        self.assertTrue(members.settings(self.root)["enabled"])

    def test_registration_through_owner_form(self):
        self.assertIn("/register", self.visitor.get("/login", base_url=BASE).text)
        self.assertEqual(self.visitor.get("/register", base_url=BASE).status_code, 200)
        form = self.form("issue", days="2", quota="3")
        reply = self.owner.post("/admin", base_url=BASE, headers=ORIGIN, data=form)
        self.assertEqual(reply.status_code, 200)
        self.assertIn("no-store", reply.headers["Cache-Control"])
        invite, = members.list_invites(self.root)
        code = re.search(r'id="invite-code"[^>]*value="([A-Z2-9]{6})"', reply.text)[1]
        self.assertEqual(invite["suffix"], code[-2:])
        self.assertNotIn(code, self.owner.get("/admin", base_url=BASE).text)
        replay = self.owner.post("/admin", base_url=BASE, headers=ORIGIN, data=form)
        self.assertEqual(replay.status_code, 400)
        self.assertNotIn(code, replay.text)
        self.assertEqual(len(members.list_invites(self.root)), 1)
        signup = dict(username="new", password=PASSWORD, confirm=PASSWORD, invite=code)
        for headers, data, status in [
            ({"Origin": "https://other.invalid"}, signup, 403),
            (ORIGIN, dict(signup, invite=""), 400),
            (ORIGIN, dict(signup, confirm="different"), 400),
        ]:
            error = self.visitor.post("/register", base_url=BASE, headers=headers, data=data)
            self.assertEqual(error.status_code, status)
            self.assertNotIn(code, error.text)
            self.assertNotIn(PASSWORD, error.text)
        self.assertEqual(members.list_users(self.root), [])
        result = self.visitor.post("/register", base_url=BASE, headers=ORIGIN,
                                   data=dict(signup, uid="owner", role="owner", quota="999"))
        self.assertEqual((result.status_code, result.location), (303, "/login?registered=1"))
        self.assertEqual(self.visitor.post("/register", base_url=BASE, headers=ORIGIN,
                                           data=dict(signup, username="other")).status_code, 400)
        user, = members.list_users(self.root)
        self.assertNotEqual(user["uid"], "owner")
        self.assertEqual(user["quota"], 3 * GIB)
        self.assertEqual(self.login("new").get("/admin", base_url=BASE).status_code, 403)

    def test_pause_and_revoke(self):
        invite = members.issue(self.root)
        signup = dict(username="new", password=PASSWORD, confirm=PASSWORD, invite=invite["code"])
        self.manage("settings", quota="2")
        with self.assertRaisesRegex(ValueError, "registration_closed"):
            members.issue(self.root)
        self.assertFalse(members.settings(self.root)["enabled"])
        self.assertEqual(self.visitor.post("/register", base_url=BASE, headers=ORIGIN, data=signup).status_code, 403)
        self.manage("settings", enabled="1", quota="4")
        self.assertEqual(members.settings(self.root), {"enabled": True, "quota": 4 * GIB})
        self.manage("revoke", id=invite["id"])
        self.assertEqual(self.visitor.post("/register", base_url=BASE, headers=ORIGIN, data=signup).status_code, 400)
        self.assertEqual(members.list_users(self.root), [])

    def test_registration_limit_is_separate_from_login(self):
        for attempt in range(13):
            reply = self.visitor.post("/register", base_url=BASE, headers=ORIGIN, data={})
            if reply.status_code == 429:
                break
            self.assertEqual(reply.status_code, 400)
        self.assertEqual(attempt, 12)
        self.assertEqual(reply.status_code, 429)
        self.login("original")

    def test_activity_is_account_scoped_and_login_is_not_a_workbench_session(self):
        members.create(self.root, "member", PASSWORD)
        uid = members.list_users(self.root)[0]["uid"]
        client = self.login("member")
        self.assertEqual(activity.totals(self.root)[uid]["logins"], 1)
        self.assertEqual(activity.totals(self.root)[uid]["sessions"], 0)
        self.assertEqual(activity.totals(self.root)["owner"]["logins"], 1)
        self.assertEqual(self.visitor.post("/login", base_url=BASE, headers=ORIGIN, data={
            "username": "member", "password": "incorrect"
        }).status_code, 401)
        headers = {**ORIGIN, "X-Flow-Space": uid, "X-FlowForge": "1"}

        def send(c, body, **changes):
            return c.post("/api/activity", json=body, base_url=BASE, headers={**headers, **changes}).status_code

        self.assertEqual(send(self.visitor, {"active_ms": 0}), 401)
        self.assertEqual(send(self.owner, {"active_ms": 0}), 401)
        self.assertEqual(send(client, {"active_ms": 0}, Origin="https://other.invalid"), 403)
        self.assertEqual(send(client, {"active_ms": 0}, **{"X-Flow-Client": "stale"}), 412)
        for body in [{}, {"uid": "owner", "active_ms": 2}, {"active_ms": -1},
                     {"active_ms": True}, {"active_ms": 30001}, {"active_ms": 0.1}]:
            self.assertEqual(send(client, body), 400)
        self.assertEqual(activity.totals(self.root)[uid]["sessions"], 0)
        with patch.object(activity.time, "time_ns", return_value=1_800_000_000_000_000_000):
            self.assertEqual(send(client, {"active_ms": 0}), 204)
        with patch.object(activity.time, "time_ns", return_value=1_800_000_021_000_000_000):
            self.assertEqual(send(client, {"active_ms": 20000}), 204)
        self.assertIn("00:00:20", self.owner.get("/admin", base_url=BASE).text)
        self.assertIn(client.get("/api/activity", base_url=BASE).status_code, (404, 405))
        self.manage("disable", uid=uid)
        self.assertEqual(send(client, {"active_ms": 1000}), 401)
        usage = activity.totals(self.root)
        self.assertEqual((usage[uid]["logins"], usage[uid]["sessions"], usage[uid]["seconds"]), (1, 1, 20))
        self.assertEqual(usage["owner"]["sessions"], 0)

    def test_quota_and_revocation_apply_to_existing_sessions(self):
        members.create(self.root, "member", PASSWORD)
        uid = members.list_users(self.root)[0]["uid"]
        user = self.login("member")
        # Mimic an upload reservation with a sparse file, not a real transfer.
        reserved = self.root / "spaces" / uid / "inputs" / "reserved.part"
        with reserved.open("wb") as fp:
            fp.truncate(GIB + 1)
        rejected = self.owner.post("/admin", base_url=BASE, headers=ORIGIN,
                                   data=self.form("quota", uid=uid, quota="1"))
        self.assertEqual(rejected.status_code, 400)
        self.assertEqual(members.list_users(self.root)[0]["quota"], members.DEFAULT_QUOTA)
        self.assertEqual(reserved.stat().st_size, GIB + 1)
        reserved.unlink()
        self.manage("quota", uid=uid, quota="1")
        library = user.get("/api/library", base_url=BASE).json
        self.assertEqual(library["space"]["quota"], GIB)
        upload = user.post("/api/space/uploads", base_url=BASE, headers={**ORIGIN, "X-FlowForge": "1"},
                           json={"name": "test.ncf", "size": GIB + 1})
        self.assertEqual((upload.status_code, upload.json["error"]), (507, "quota"))
        self.manage("disable", uid=uid)
        self.assertEqual(user.get("/api/library", base_url=BASE).status_code, 401)
        denied = self.visitor.post("/login", base_url=BASE, headers=ORIGIN,
                                   data={"username": "member", "password": PASSWORD})
        self.assertEqual(denied.status_code, 401)
        self.manage("enable", uid=uid)
        self.assertEqual(user.get("/api/library", base_url=BASE).status_code, 401)
        restored = self.login("member").get("/api/library", base_url=BASE)
        self.assertEqual(restored.json["space"]["quota"], GIB)
