"""Local account administration. Never accept a password on the command line."""

import argparse
import getpass
import json
import os
import re
import secrets
import sqlite3
from contextlib import contextmanager
from pathlib import Path

from werkzeug.security import generate_password_hash

DEFAULT_QUOTA = 100 * 1024**3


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
        db.executescript("""
        CREATE TABLE IF NOT EXISTS users(
          uid TEXT PRIMARY KEY, name TEXT UNIQUE, hash TEXT, quota INTEGER);
        CREATE TABLE IF NOT EXISTS sessions(
          token TEXT PRIMARY KEY, uid TEXT, expires INTEGER);
        """)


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
