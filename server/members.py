"""Member accounts and one-time invitations. The owner is managed separately."""

import argparse
import getpass
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import tempfile
import time
import unicodedata
from contextlib import contextmanager
from pathlib import Path

from werkzeug.security import generate_password_hash

DEFAULT_QUOTA = 100 * 1024**3
INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


@contextmanager
def registry(state):
    db = sqlite3.connect(state / "members.sqlite", timeout=15)
    db.row_factory = sqlite3.Row
    try:
        with db:
            yield db
    finally:
        db.close()


def initialize(state):
    with registry(state) as db:
        # Keep the original users and sessions layouts intact for existing
        # installations, their open sessions and the local administration CLI.
        db.executescript("""
        CREATE TABLE IF NOT EXISTS users(
          uid TEXT PRIMARY KEY, name TEXT UNIQUE, hash TEXT, quota INTEGER);
        CREATE TABLE IF NOT EXISTS sessions(
          token TEXT PRIMARY KEY, uid TEXT, expires INTEGER);
        CREATE TABLE IF NOT EXISTS disabled_users(uid TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS registration_settings(
          id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL, quota INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS invites(
          id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, suffix TEXT NOT NULL,
          created INTEGER NOT NULL, expires INTEGER NOT NULL, quota INTEGER NOT NULL,
          revoked_at INTEGER, used_at INTEGER, used_uid TEXT UNIQUE,
          CHECK((used_uid IS NULL) = (used_at IS NULL)),
          CHECK(revoked_at IS NULL OR used_at IS NULL));
        """)


def _quota(value):
    if type(value) is not int or not 0 < value <= 2**53 - 1:
        raise ValueError("invalid_quota")
    return value


def _settings(db):
    row = db.execute("SELECT enabled, quota FROM registration_settings WHERE id=1").fetchone()
    if row is None:
        return {"enabled": True, "quota": DEFAULT_QUOTA}
    return {"enabled": bool(row["enabled"]), "quota": row["quota"]}


def settings(state):
    with registry(state) as db:
        return _settings(db)


def configure(state, enabled, quota):
    if type(enabled) is not bool:
        raise ValueError("invalid_setting")
    with registry(state) as db:
        db.execute(
            "INSERT OR REPLACE INTO registration_settings VALUES(1,?,?)",
            (enabled, _quota(quota)),
        )


def _invite_key(state, db=None):
    # Only the issuer, holding BEGIN IMMEDIATE, may create a key. Never
    # generate a replacement when a restore is missing the original file.
    path = state / "invite.key"
    prior = None
    if db is not None:
        prior = db.execute("SELECT digest FROM invites WHERE digest GLOB 'v2:*' LIMIT 1").fetchone()
    try:
        if db is not None and not prior and not path.exists():
            # Publish the complete 0600 file without ever overwriting a key.
            with tempfile.NamedTemporaryFile(dir=state) as tmp:
                tmp.write(secrets.token_bytes(32))
                tmp.flush()
                os.fsync(tmp.fileno())
                os.link(tmp.name, path)
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as fp:
            if os.fstat(fp.fileno()).st_mode & 0o077:
                raise ValueError("invite_key")
            key = fp.read(33)
    except OSError as exc:
        raise ValueError("invite_key") from exc
    if len(key) != 32:
        raise ValueError("invite_key")
    # A key fingerprint in the digest identifies mismatched backups before
    # another code can be issued under a different key.
    prefix = "v2:" + hashlib.sha256(key).hexdigest() + ":"
    if prior and not prior["digest"].startswith(prefix):
        raise ValueError("invite_key")
    return key, prefix


def _short_digest(code, key, prefix):
    return prefix + hmac.digest(key, code.encode("ascii"), "sha256").hex()


def _digest(state, code):
    code = code.strip() if isinstance(code, str) else ""
    if re.fullmatch(r"[A-Za-z0-9_-]{32}", code):
        # Legacy codes are case sensitive. Preserve their existing digests.
        return hashlib.sha256(code.encode("ascii")).hexdigest()
    if code.isascii() and len(code) == 6 and all(c in INVITE_ALPHABET for c in code.upper()):
        try:
            return _short_digest(code.upper(), *_invite_key(state))
        except ValueError:
            pass
    raise ValueError("invalid_invite")


def _new_code():
    while True:
        code = "".join(secrets.choice(INVITE_ALPHABET) for _ in range(6))
        if not code.isalpha() and not code.isdigit():
            return code


def issue(state, days=7, quota=None):
    """Return the full code only once. Existing codes keep their assigned quota."""
    if type(days) is not int or not 1 <= days <= 365:
        raise ValueError("invalid_days")
    with registry(state) as db:
        db.execute("BEGIN IMMEDIATE")
        config = _settings(db)
        if not config["enabled"]:
            raise ValueError("registration_closed")
        quota = config["quota"] if quota is None else _quota(quota)
        created = int(time.time())
        expires = created + days * 86400
        signing_key = _invite_key(state, db)
        # Both identifiers are unique across all invitations, including retired ones.
        while True:
            code, key = _new_code(), secrets.token_hex(16)
            if db.execute(
                """INSERT INTO invites(id,digest,suffix,created,expires,quota)
                   VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING""",
                (key, _short_digest(code, *signing_key), code[-2:], created, expires, quota),
            ).rowcount:
                return dict(id=key, code=code, suffix=code[-2:], created=created,
                            expires=expires, quota=quota)


def revoke_invite(state, invite_id):
    with registry(state) as db:
        db.execute("BEGIN IMMEDIATE")
        now = int(time.time())
        if not db.execute(
            """UPDATE invites SET revoked_at=? WHERE id=? AND used_uid IS NULL
               AND revoked_at IS NULL AND expires>?""",
            (now, invite_id, now),
        ).rowcount:
            raise ValueError("invalid_invite")


def list_invites(state):
    with registry(state) as db:
        rows = db.execute(
            """SELECT i.id, substr(i.suffix,-2) AS suffix, i.created, i.expires, i.quota,
                      u.name AS used_by, i.used_at,
                      CASE WHEN i.used_uid IS NOT NULL THEN 'used'
                           WHEN i.revoked_at IS NOT NULL THEN 'revoked'
                           WHEN i.expires<=? THEN 'expired'
                           ELSE 'active' END AS status
               FROM invites i LEFT JOIN users u ON u.uid=i.used_uid
               ORDER BY i.created DESC, i.rowid DESC""",
            (int(time.time()),),
        )
        return [dict(row) for row in rows]


def _check_invite(db, digest):
    if not _settings(db)["enabled"]:
        raise ValueError("registration_closed")
    row = db.execute(
        """SELECT id,quota FROM invites WHERE digest=? AND used_uid IS NULL
           AND revoked_at IS NULL AND expires>?""",
        (digest, int(time.time())),
    ).fetchone()
    if not row:
        raise ValueError("invalid_invite")
    return row


def _normalized(name):
    return unicodedata.normalize("NFKC", name).casefold()


def register(state, name, password, code):
    """Redeem exactly once. No member-supplied role, user ID or quota is accepted."""
    digest = _digest(state, code)
    with registry(state) as db:
        # Reject unknown codes before touching account details or doing a
        # password hash. Keep that expensive work outside the SQLite write lock.
        _check_invite(db, digest)
        if not isinstance(name, str) or not re.fullmatch(r"[\w.@-]{1,64}", name):
            raise ValueError("invalid_name")
        owner = json.loads((state / "account.json").read_text())["name"]
        if _normalized(name) in ("owner", _normalized(owner)):
            raise ValueError("invalid_name")
        if not isinstance(password, str) or not 12 <= len(password) <= 512:
            raise ValueError("invalid_password")
        hashed = generate_password_hash(password)
        uid = secrets.token_hex(16)
        # Recheck status, expiry and the registration switch after obtaining
        # the write lock. Either both changes commit or the code remains valid.
        db.execute("BEGIN IMMEDIATE")
        invite = _check_invite(db, digest)
        try:
            db.execute("INSERT INTO users VALUES(?,?,?,?)", (uid, name, hashed, invite["quota"]))
        except sqlite3.IntegrityError as exc:
            raise ValueError("name_taken") from exc
        db.execute("UPDATE invites SET used_uid=?, used_at=? WHERE id=?",
                   (uid, int(time.time()), invite["id"]))
        return uid


def list_users(state):
    with registry(state) as db:
        rows = db.execute(
            """SELECT u.uid, u.name, u.quota, i.used_at AS created, d.uid AS disabled
               FROM users u LEFT JOIN invites i ON i.used_uid=u.uid
               LEFT JOIN disabled_users d ON d.uid=u.uid
               ORDER BY u.name COLLATE NOCASE, u.name"""
        )
        return [dict(row, disabled=row["disabled"] is not None) for row in rows]


def set_quota(state, uid, quota):
    with registry(state) as db:
        if not db.execute("UPDATE users SET quota=? WHERE uid=?", (_quota(quota), uid)).rowcount:
            raise ValueError("unknown_user")


def set_disabled(state, uid, disabled):
    if type(disabled) is not bool:
        raise ValueError("invalid_setting")
    with registry(state) as db:
        db.execute("BEGIN IMMEDIATE")
        if not db.execute("SELECT 1 FROM users WHERE uid=?", (uid,)).fetchone():
            raise ValueError("unknown_user")
        if disabled:
            db.execute("INSERT OR IGNORE INTO disabled_users(uid) VALUES(?)", (uid,))
            db.execute("DELETE FROM sessions WHERE uid=?", (uid,))
        else:
            db.execute("DELETE FROM disabled_users WHERE uid=?", (uid,))


def bootstrap(state, name, password, quota=DEFAULT_QUOTA):
    if (
        not re.fullmatch(r"[\w.@-]{1,64}", name)
        or not 12 <= len(password) <= 512
        or not 0 < quota <= 2**53 - 1
    ):
        raise ValueError("Invalid name, password length (12–512), or quota")
    state.mkdir(exist_ok=True, parents=True, mode=0o700)
    if any(state.iterdir()):
        raise ValueError("Initialize only in an empty state directory")
    data = {"name": name, "hash": generate_password_hash(password), "quota": quota}
    with (state / "account.json").open("x") as fp:
        json.dump(data, fp)


def create(state, name, password, quota=DEFAULT_QUOTA, rotate=False):
    if (
        not re.fullmatch(r"[\w.@-]{1,64}", name)
        or name == json.loads((state / "account.json").read_text())["name"]
    ):
        raise ValueError("Invalid or reserved account name")
    if not 12 <= len(password) <= 512 or not 0 < quota <= 2**53 - 1:
        raise ValueError("Check password length (12–512) and quota")
    initialize(state)
    with registry(state) as db:
        if rotate:
            if not db.execute(
                "UPDATE users SET hash=? WHERE name=?",
                (generate_password_hash(password), name),
            ).rowcount:
                raise ValueError("Unknown account")
            db.execute(
                "DELETE FROM sessions WHERE uid IN (SELECT uid FROM users WHERE name=?)",
                (name,),
            )
        else:
            db.execute(
                "INSERT INTO users VALUES (?,?,?,?)",
                (secrets.token_hex(16), name, generate_password_hash(password), quota),
            )


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["init", "add", "passwd"])
    parser.add_argument("username")
    parser.add_argument("--gib", type=int, default=100)
    args = parser.parse_args()
    password = getpass.getpass("Password: ")
    if password != getpass.getpass("Confirm: "):
        parser.error("Passwords differ")
    try:
        state = Path(os.environ["FLOW_STATE"])
        if args.action == "init":
            bootstrap(state, args.username, password, args.gib * 1024**3)
        else:
            create(
                state,
                args.username,
                password,
                args.gib * 1024**3,
                args.action == "passwd",
            )
    except (ValueError, sqlite3.IntegrityError) as exc:
        parser.error(str(exc))
