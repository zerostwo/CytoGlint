"""Member and invitation transactions against disposable SQLite databases."""

import hashlib
import json
import sqlite3
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from werkzeug.security import check_password_hash

import members

PASSWORD = "test-password-only"


class Invitations(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        (self.root / "account.json").write_text(json.dumps({"name": "ExampleOwner"}))
        members.initialize(self.root)

    def test_issue_once_and_allocate_from_invite_only(self):
        state = self.root
        self.assertEqual(members.settings(state), {"enabled": True, "quota": 100 * 1024**3})
        members.configure(state, True, 1000)
        first = members.issue(state)
        self.assertRegex(first["code"], r"^[A-HJ-NP-Z2-9]{6}$")
        self.assertRegex(first["code"], r"[A-Z]")
        self.assertRegex(first["code"], r"[2-9]")
        self.assertEqual(first["expires"] - first["created"], 7 * 86400)
        members.configure(state, True, 2000)
        self.assertEqual(members.issue(state)["quota"], 2000)
        self.assertEqual(members.issue(state, quota=3000)["quota"], 3000)
        self.assertEqual(len(members.list_invites(state)), 3)
        members.initialize(state)
        uid = members.register(state, "example.研究", PASSWORD, " " + first["code"].lower() + " ")
        with members.registry(state) as db:
            user = db.execute("SELECT * FROM users").fetchone()
            self.assertEqual(user["uid"], uid)
            self.assertEqual(user["quota"], 1000)
            self.assertTrue(check_password_hash(user["hash"], PASSWORD))
            self.assertFalse(db.execute("SELECT 1 FROM sessions").fetchone())
        rows = members.list_invites(state)
        used = next(row for row in rows if row["id"] == first["id"])
        self.assertEqual(used["suffix"], first["code"][-2:])
        self.assertEqual(used["used_by"], user["name"])
        self.assertEqual(used["status"], "used")
        self.assertEqual(members.list_users(state), [dict(
            uid=uid, name=user["name"], quota=1000, disabled=False, created=used["used_at"]
        )])
        for row in rows:
            self.assertNotIn("code", row)
            self.assertNotIn("digest", row)
        self.assertNotIn(first["code"].encode(), (state / "members.sqlite").read_bytes())
        with self.assertRaisesRegex(ValueError, "^invalid_invite$"):
            members.revoke_invite(state, first["id"])
        with self.assertRaisesRegex(ValueError, "^invalid_invite$"):
            members.register(state, "another", PASSWORD, first["code"])

    def test_key_required_for_short_codes_and_never_replaced(self):
        state = self.root
        path = state / "invite.key"
        with self.assertRaisesRegex(ValueError, "^invalid_invite$"):
            members.register(state, "first", PASSWORD, "ABCD23")
        self.assertFalse(path.exists())
        first = members.issue(state)
        key = path.read_bytes()
        self.assertEqual((len(key), path.stat().st_mode & 0o777), (32, 0o600))
        with members.registry(state) as db:
            digest, suffix = db.execute("SELECT digest, suffix FROM invites").fetchone()
        self.assertEqual(suffix, first["code"][-2:])
        self.assertNotIn(hashlib.sha256(first["code"].encode()).hexdigest(), digest)
        self.assertNotIn(key, (state / "members.sqlite").read_bytes())
        for replacement in [None, b"partial", b"x" * 32]:
            path.unlink(missing_ok=True)
            if replacement is not None:
                path.write_bytes(replacement)
                path.chmod(0o600)
            with self.assertRaisesRegex(ValueError, "^invite_key$"):
                members.issue(state)
            self.assertEqual(path.read_bytes() if path.exists() else None, replacement)
            with self.assertRaisesRegex(ValueError, "^invalid_invite$"):
                members.register(state, "first", PASSWORD, first["code"])
        path.write_bytes(key)
        members.register(state, "first", PASSWORD, first["code"])

    def test_retries_until_unique_including_retired_codes(self):
        state = self.root
        with patch.object(members, "_new_code", side_effect=["ABCD23", "ABCD23", "BCDE23"]):
            first = members.issue(state)
            members.revoke_invite(state, first["id"])
            members.initialize(state)
            second = members.issue(state)
        self.assertEqual(second["code"], "BCDE23")
        self.assertEqual([i["status"] for i in members.list_invites(state)], ["active", "revoked"])
        with self.assertRaisesRegex(ValueError, "^invalid_invite$"):
            members.register(state, "new", PASSWORD, "abcd23")

    def test_existing_long_codes_keep_case_and_expiry(self):
        state = self.root
        old = "aB-_" * 8
        with members.registry(state) as db:
            db.execute("""INSERT INTO invites(id, digest, suffix, created, expires, quota)
                          VALUES('legacy', ?, ?, 100, 200, 1234)""",
                       (hashlib.sha256(old.encode()).hexdigest(), old[-6:]))
        members.initialize(state)
        self.assertFalse((state / "invite.key").exists())
        with patch.object(members, "time") as clock:
            clock.time.return_value = 199
            legacy, = members.list_invites(state)
            self.assertEqual((legacy["suffix"], legacy["status"]), (old[-2:], "active"))
            with self.assertRaisesRegex(ValueError, "^invalid_invite$"):
                members.register(state, "first", PASSWORD, old.lower())
            members.issue(state)
            members.register(state, "first", PASSWORD, old)
            with self.assertRaisesRegex(ValueError, "^invalid_invite$"):
                members.register(state, "other", PASSWORD, old)
            self.assertEqual(members.list_users(state)[0]["quota"], 1234)

    def test_concurrent_redeemers_only_one_member(self):
        state = self.root
        code = members.issue(state)["code"]
        start = threading.Barrier(6, timeout=5)

        def hash_ready(_):
            # All contenders have passed the early check before anyone commits.
            start.wait()
            return "test-hash"

        def redeem(name):
            try:
                return members.register(state, name, PASSWORD, code)
            except ValueError as exc:
                return str(exc)

        with patch.object(members, "generate_password_hash", side_effect=hash_ready):
            with ThreadPoolExecutor(max_workers=6) as pool:
                results = list(pool.map(redeem, ["u" + str(i) for i in range(6)]))
        self.assertEqual(results.count("invalid_invite"), 5)
        user, = members.list_users(state)
        self.assertIn(user["uid"], results)
        self.assertEqual(members.list_invites(state)[0]["used_by"], user["name"])

    def test_revoke_or_disable_while_hashing(self):
        state = self.root
        invite = members.issue(state)
        for action, reason in [
            (lambda: members.configure(state, False, 2000), "registration_closed"),
            (lambda: members.revoke_invite(state, invite["id"]), "invalid_invite"),
        ]:
            members.configure(state, True, 2000)
            with patch.object(members, "generate_password_hash", side_effect=lambda _: action() or "unused"):
                with self.assertRaisesRegex(ValueError, reason):
                    members.register(state, "example", PASSWORD, invite["code"])
        self.assertEqual(members.list_users(state), [])
        self.assertEqual(members.list_invites(state)[0]["status"], "revoked")

    def test_expiry_and_unknown_codes_precede_expensive_hash(self):
        state = self.root
        invite = members.issue(state, days=1)
        self.assertEqual(invite["expires"] - invite["created"], 86400)
        with patch.object(members, "time") as clock, patch.object(members, "generate_password_hash") as hash_fn:
            clock.time.return_value = invite["expires"]
            self.assertEqual(members.list_invites(state)[0]["status"], "expired")
            for code in [None, "", "0" * 32, invite["id"], invite["code"]]:
                with self.assertRaisesRegex(ValueError, "^invalid_invite$"):
                    members.register(state, "example", PASSWORD, code)
            hash_fn.assert_not_called()

    def test_failed_registration_does_not_consume_the_invitation(self):
        state = self.root
        members.create(state, "taken", PASSWORD)
        code = members.issue(state)["code"]
        for name in ["owner", "ExampleOwner", "EXAMPLEOWNER", "ＥxampleOwner", "", "../user", "a" * 65]:
            with self.assertRaisesRegex(ValueError, "^invalid_name$"):
                members.register(state, name, PASSWORD, code)
        for password in ["", "x" * 11, "x" * 513]:
            with self.assertRaisesRegex(ValueError, "^invalid_password$"):
                members.register(state, "valid", password, code)
        with self.assertRaisesRegex(ValueError, "^name_taken$"):
            members.register(state, "taken", PASSWORD, code)
        with members.registry(state) as db:
            db.execute("""CREATE TRIGGER simulated_error BEFORE UPDATE ON invites
                       BEGIN SELECT RAISE(ABORT, 'simulated error'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            members.register(state, "valid", PASSWORD, code)
        self.assertEqual([u["name"] for u in members.list_users(state)], ["taken"])
        self.assertEqual(members.list_invites(state)[0]["status"], "active")
        with members.registry(state) as db:
            db.execute("DROP TRIGGER simulated_error")
        members.register(state, "valid", PASSWORD, code)

    def test_settings_and_member_limits(self):
        state = self.root
        for quota in [True, 0, -1, 1.5, 2**53]:
            with self.assertRaisesRegex(ValueError, "^invalid_quota$"):
                members.configure(state, True, quota)
            with self.assertRaisesRegex(ValueError, "^invalid_quota$"):
                members.issue(state, quota=quota)
            with self.assertRaisesRegex(ValueError, "^invalid_quota$"):
                members.set_quota(state, "missing", quota)
        for days in [True, 0, -1, 366, 0.5]:
            with self.assertRaisesRegex(ValueError, "^invalid_days$"):
                members.issue(state, days)
        with self.assertRaisesRegex(ValueError, "^invalid_setting$"):
            members.configure(state, "false", 1000)
        with self.assertRaisesRegex(ValueError, "^unknown_user$"):
            members.set_disabled(state, "owner", True)
        with self.assertRaisesRegex(ValueError, "^unknown_user$"):
            members.set_quota(state, "owner", 1)

    def test_preexisting_database_disable_and_restore(self):
        state = self.root
        # An existing install can have live sessions when the server restarts.
        with members.registry(state) as db:
            db.executescript("""
                DROP TABLE invites;
                DROP TABLE disabled_users;
                DROP TABLE registration_settings;
                INSERT INTO users VALUES('a','existing','old',25), ('b','other','old',25);
                INSERT INTO sessions VALUES('one','a',42), ('two','a',42), ('three','b',42);
            """)
        members.initialize(state)
        with members.registry(state) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM sessions").fetchone()[0], 3)
        members.set_quota(state, "a", 35)
        members.set_disabled(state, "a", True)
        members.initialize(state)
        user, other = members.list_users(state)
        self.assertEqual(user, dict(uid="a", name="existing", quota=35, created=None, disabled=True))
        self.assertFalse(other["disabled"])
        members.set_disabled(state, "a", False)
        self.assertFalse(members.list_users(state)[0]["disabled"])
        with members.registry(state) as db:
            self.assertEqual([r["token"] for r in db.execute("SELECT token FROM sessions")], ["three"])
        members.create(state, "other", PASSWORD, rotate=True)
        with members.registry(state) as db:
            self.assertFalse(db.execute("SELECT 1 FROM sessions").fetchone())
