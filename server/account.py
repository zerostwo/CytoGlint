"""Create or rotate the single owner password locally; never print it."""

import json
import os
import secrets
import sqlite3
import tempfile
from pathlib import Path

from werkzeug.security import generate_password_hash

os.umask(0o077)
state = Path(os.environ["FLOW_STATE"])
state.mkdir(parents=True, exist_ok=True)
password = secrets.token_urlsafe(24)
name = os.environ.get("FLOW_OWNER", "admin").strip()
if not name or len(name) > 128 or not name.isprintable():
    raise ValueError("Invalid owner name")
with tempfile.NamedTemporaryFile(
    mode="w", dir=state, delete=False, prefix="login-", suffix=".txt"
) as f:
    f.write(f"CytoGlint\n{name}\n{password}\n")
with tempfile.NamedTemporaryFile(mode="w", dir=state, delete=False) as out:
    json.dump({"name": name, "hash": generate_password_hash(password)}, out)
os.replace(out.name, state / "account.json")
if (state / "library.sqlite").exists():
    with sqlite3.connect(state / "library.sqlite") as db:
        db.execute("DELETE FROM logins")
print(f.name)
