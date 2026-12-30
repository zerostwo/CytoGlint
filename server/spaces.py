"""Personal inputs are durable. Never place them in the evictable mount cache."""

import hashlib
import json
import re
import secrets
import shutil
import subprocess
import threading
import time
import unicodedata
from pathlib import PurePosixPath

from flask import abort, g, jsonify, request
from werkzeug.exceptions import HTTPException


class InsufficientStorage(HTTPException):
    code = 507


LIMIT = 12 * 1024**3


def usage(root):
    total = 0
    for directory in ("inputs", "projects"):
        for f in (root / directory).iterdir():
            try:
                total += f.stat().st_size
            except FileNotFoundError:
                # Another request can finish a transfer while listing usage.
                continue
    return total


def check_quota(root, extra):
    user = g.refresh_member() if hasattr(g, "refresh_member") else g.user
    if not user or user["uid"] != g.user["uid"]:
        abort(401)
    if usage(root) + extra > user["quota"]:
        raise InsufficientStorage("quota")
    check_disk(root, extra)


def check_disk(root, extra):
    if shutil.disk_usage(root).free < extra + 5 * 1024**3:
        raise InsufficientStorage("disk")


def append(root, database, path, offset, data):
    # Serialize quota checks and appends with revision commits for this user.
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        if not path.is_file() or path.stat().st_size != offset:
            abort(409)
        check_quota(root, len(data))
        with path.open("ab") as fp:
            fp.write(data)


def summary(root, database, providers, legacy):
    with database() as db:
        folders = [r[0] for r in db.execute("SELECT path FROM folders ORDER BY path")]
        used = usage(root)
    return {
        "folders": folders,
        "used": used,
        "quota": g.user["quota"],
        "providers": providers,
        "legacy": legacy,
    }


def valid_name(name):
    return (
        isinstance(name, str)
        and 0 < len(name) <= 200
        and name.strip() == name
        and name not in (".", "..")
        and not any(c in "/\\" or unicodedata.category(c).startswith("C") for c in name)
    )


def destination(db, data, allow_existing=False):
    name, parent = data.get("name"), data.get("parent", "")
    if not valid_name(name) or not isinstance(parent, str):
        abort(400)
    if (
        parent
        and not db.execute("SELECT 1 FROM folders WHERE path=?", (parent,)).fetchone()
    ):
        abort(404)
    path = str(PurePosixPath(parent, name))
    if len(path) > 1500:
        abort(400)
    if not allow_existing and db.execute(
        "SELECT path FROM folders WHERE path=? UNION SELECT path FROM managed WHERE path=?",
        (path, path),
    ).fetchone():
        abort(409, "duplicate")
    return path


def body():
    data = request.get_json()
    if not isinstance(data, dict):
        abort(400)
    return data


def configure(app, home, database, inventory, clouds):
    @app.errorhandler(InsufficientStorage)
    def full(error):
        return jsonify(error=error.description), 507

    @app.errorhandler(409)
    def conflict(error):
        if error.description in ("duplicate", "linked", "nonempty"):
            return jsonify(error=error.description), 409
        return error

    @app.post("/api/space/move")
    def move_input():
        data = body()
        key = data.get("id")
        if not isinstance(key, str):
            abort(400)
        with database() as db:
            db.execute("BEGIN IMMEDIATE")
            current = db.execute(
                "SELECT path FROM managed WHERE id=?", (key,)
            ).fetchone()
            if not current:
                abort(404)
            if current["path"] != data.get("previous"):
                abort(409)
            path = destination(db, data)
            if (
                PurePosixPath(current["path"]).suffix.lower()
                != PurePosixPath(path).suffix.lower()
            ):
                abort(400)
            db.execute("UPDATE managed SET path=? WHERE id=?", (path, key))
            db.execute("UPDATE files SET path=? WHERE id=?", (path, key))
        return jsonify(ok=True)

    @app.post("/api/space/folder")
    def folder():
        data = body()
        with database() as db:
            db.execute("BEGIN IMMEDIATE")
            path = destination(db, data)
            db.execute("INSERT INTO folders VALUES(?)", (path,))
        return jsonify(path=path)

    @app.post("/api/space/remove")
    def remove():
        data = body()
        with database() as db:
            db.execute("BEGIN IMMEDIATE")
            if "folder" in data:
                path = data["folder"]
                if not isinstance(path, str) or not path:
                    abort(400)
                for table in ("folders", "managed"):
                    if db.execute(
                        f"SELECT 1 FROM {table} WHERE instr(path,?)=1", (path + "/",)
                    ).fetchone():
                        abort(409, "nonempty")
                if not db.execute("DELETE FROM folders WHERE path=?", (path,)).rowcount:
                    abort(404)
            else:
                key = data.get("id")
                if (
                    not isinstance(key, str)
                    or not db.execute("DELETE FROM managed WHERE id=?", (key,)).rowcount
                ):
                    abort(404)
                if db.execute(
                    "SELECT 1 FROM revisions WHERE instr(sources,?)", (key,)
                ).fetchone():
                    abort(409, "linked")
                # A pre-upgrade space may not have opened the library yet.
                # Only an actual source link counts, not a name or data hash.
                if db.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='progress'"
                ).fetchone() and any(
                    source["id"] == key
                    for row in db.execute("SELECT payload FROM progress WHERE instr(payload,?)", (key,))
                    for source in json.loads(row[0])["sources"]
                ):
                    abort(409, "linked")
                db.execute("DELETE FROM files WHERE id=?", (key,))
                db.execute("DELETE FROM edits WHERE id=?", (key,))
        if "folder" not in data:
            (home() / "inputs" / key).unlink(missing_ok=True)
        return jsonify(ok=True)

    def temporary(key):
        if not re.fullmatch("[0-9a-f]{32}", key):
            abort(400)
        return home() / "inputs" / (key + ".part")

    def validate(data, opening=False):
        with database() as db:
            path = destination(db, data, opening)
        size = data.get("size")
        if (
            type(size) is not int
            or not 0 < size <= LIMIT
            or not path.lower().endswith((".ncf", ".fcs"))
        ):
            abort(400)
        if path.lower().endswith(".fcs") and size > 500 * 1024**2:
            abort(413)
        return path, size

    @app.post("/api/space/uploads")
    def begin():
        _, size = validate(body())
        check_quota(home(), size)
        key = secrets.token_hex(16)
        temporary(key).touch(mode=0o600, exist_ok=False)
        return jsonify(id=key)

    @app.post("/api/space/uploads/<key>/<int:offset>")
    def push(key, offset):
        if not request.content_length or offset + request.content_length > LIMIT:
            abort(400)
        append(home(), database, temporary(key), offset, request.get_data())
        return jsonify(ok=True)

    @app.post("/api/space/cancel/<key>")
    def cancel(key):
        temporary(key).unlink(missing_ok=True)
        return jsonify(ok=True)

    def opened(row):
        sample = next((s for s in json.loads(row["samples"]) if not s.get("error")), None)
        if not sample or not (home() / "inputs" / row["id"]).is_file():
            abort(409)
        return dict(id=row["id"], sha=row["digest"], sd=sample["id"])

    def find_copy(db, origin, fingerprint, path, size, sha=None):
        # Older imports have no provider identity. Only reuse those after a
        # full transfer matches the exact destination, origin and digest.
        return db.execute("""
            SELECT f.* FROM files f JOIN managed m USING(id)
            WHERE m.origin=? AND f.size=? AND
              (f.remote_id=? OR (f.remote_id='' AND f.path=? AND f.digest=?))
            ORDER BY f.path=? DESC, f.id LIMIT 1
        """, (origin, size, fingerprint, path, sha, path)).fetchone()

    def ingest(tmp, data, origin, *, sha=None, fingerprint="", opening=False, mark=None):
        path, size = validate(data, opening)
        if not tmp.is_file() or tmp.stat().st_size != size:
            abort(409)
        try:
            samples = inventory({"path": path}, tmp)
            if not samples or not any(not s.get("error") for s in samples):
                abort(422)
        except (ValueError, OSError, subprocess.SubprocessError):
            abort(422)
        if sha is None:
            with tmp.open("rb") as fp:
                sha = hashlib.file_digest(fp, "sha256").hexdigest()
        if mark:
            mark("saving")
        key = secrets.token_hex(32)
        target = home() / "inputs" / key
        try:
            with database() as db:
                db.execute("BEGIN IMMEDIATE")
                if opening:
                    existing = find_copy(db, origin, fingerprint, path, size, sha)
                    if existing:
                        if existing["digest"] != sha:
                            abort(409)
                        db.execute("UPDATE files SET remote_id=? WHERE id=?", (fingerprint, existing["id"]))
                        return opened(existing)
                    # A new provider version gets a separate durable source.
                    # Never overwrite an older file, even if names collide.
                    try:
                        destination(db, data)
                    except HTTPException as exc:
                        if exc.description != "duplicate":
                            raise
                        name = PurePosixPath(data["name"])
                        data["name"] = f"{name.stem[:170]} ({fingerprint[-12:]}){name.suffix}"
                        path = destination(db, data)
                else:
                    destination(db, data)
                check_quota(home(), 0)
                if tmp.stat().st_size != size:
                    abort(409)
                db.execute("INSERT INTO managed VALUES(?,?,?)", (key, path, origin))
                db.execute(
                    """INSERT INTO files(id,path,size,version,remote_id,modified,online,digest,samples)
                              VALUES(?,?,?,?,?,?,1,?,?)""",
                    (
                        key,
                        path,
                        size,
                        sha,
                        fingerprint,
                        str(int(time.time())),
                        sha,
                        json.dumps(samples),
                    ),
                )
                tmp.rename(target)
        except Exception:
            target.unlink(missing_ok=True)
            raise
        if opening:
            return dict(id=key, sha=sha, sd=next(s["id"] for s in samples if not s.get("error")))
        return dict(id=key)

    @app.post("/api/space/finish/<key>")
    def finish_input(key):
        tmp = temporary(key)
        if not tmp.is_file():
            abort(409)
        try:
            return ingest(tmp, body(), "upload")
        finally:
            tmp.unlink(missing_ok=True)

    # The deployment uses one threaded worker. Progress is advisory only.
    # Never persist tickets, names or partial state in the catalogue.
    transfers = {}
    lock = threading.Lock()

    @app.get("/api/space/progress/<ref>")
    def progress(ref):
        with lock:
            state = transfers.get((g.user["uid"], ref))
        return jsonify(state or {})

    @app.post("/api/space/import/<provider>")
    def import_file(provider):
        request_data = body()
        ref = request_data.get("progress", secrets.token_hex(16))
        if not isinstance(ref, str) or not re.fullmatch("[0-9a-f]{32}", ref):
            abort(400)
        job = (g.user["uid"], ref)
        with lock:
            if job in transfers:
                abort(409)
            transfers[job] = {"stage": "connecting"}
        tmp = home() / "inputs" / (secrets.token_hex(16) + ".cloud.part")
        times = {}
        stage, since = "connecting", time.monotonic()
        offset = 0

        def mark(next_stage):
            nonlocal stage, since
            now = time.monotonic()
            if next_stage != stage:
                times[stage] = round((now - since) * 1000, 2)
                stage, since = next_stage, now
            with lock:
                transfers[job] = dict(stage=stage, received=offset, total=size)

        def result(saved):
            mark("done")
            return jsonify(**saved, timingsMs=times)

        try:
            item = clouds.selection(provider, request_data.get("ticket"))
            opening = request_data.get("open") is True
            data = dict(name=item["name"], size=item["size"], parent=request_data.get("parent", ""))
            path, size = validate(data, opening)
            fingerprint = "cloud:" + hashlib.sha256(json.dumps(
                [provider, item["connection"], item["id"], item["version"], size]
            ).encode()).hexdigest()
            if opening:
                if not path.lower().endswith(".ncf"):
                    abort(400)
                with database() as db:
                    existing = find_copy(db, provider, fingerprint, path, size)
                if existing:
                    with clouds.download(provider, item, verify_only=True):
                        return result(opened(existing))

            # Reserve logical quota under the same lock as project writes.
            # This filename cannot be addressed by the local upload API.
            with database() as db:
                db.execute("BEGIN IMMEDIATE")
                check_quota(home(), size)
                tmp.touch(mode=0o600, exist_ok=False)
                with tmp.open("r+b") as fp:
                    fp.truncate(size)
            digest = hashlib.sha256()
            with clouds.download(provider, item) as response, tmp.open("r+b") as fp:
                mark("copying")
                writing = 0.0
                for chunk in response.iter_content(512 * 1024):
                    if offset + len(chunk) > size:
                        abort(409)
                    # A sparse reservation counts toward user quota but does
                    # not reserve physical disk across concurrent users.
                    check_disk(home(), len(chunk))
                    start = time.monotonic()
                    digest.update(chunk)
                    fp.write(chunk)
                    writing += time.monotonic() - start
                    offset += len(chunk)
                    mark("copying")
                if offset != size:
                    abort(409)
                mark("checking")
            times["writeAndHashWithinCopy"] = round(writing * 1000, 2)
            mark("indexing")
            return result(ingest(tmp, data, provider, sha=digest.hexdigest(),
                                 fingerprint=fingerprint, opening=opening, mark=mark))
        finally:
            with lock:
                transfers.pop(job, None)
            tmp.unlink(missing_ok=True)
