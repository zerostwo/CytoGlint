"""Personal inputs are durable. Never place them in the evictable mount cache."""

import hashlib
import json
import os
import re
import secrets
import shutil
import subprocess
import threading
import time
import unicodedata
from pathlib import PurePosixPath
from weakref import WeakValueDictionary

from flask import abort, g, jsonify, request
from werkzeug.exceptions import HTTPException

import ncf_hosted
import transfers


class InsufficientStorage(HTTPException):
    code = 507


LIMIT = 12 * 1024**3


def storage(root):
    totals = {"inputs": 0, "projects": 0, "pending": 0}
    for directory in ("inputs", "projects"):
        for f in (root / directory).iterdir():
            try:
                totals["pending" if f.name.endswith(".part") else directory] += f.stat().st_size
            except FileNotFoundError:
                # Another request can finish a transfer while listing usage.
                continue
    return totals


def usage(root):
    return sum(storage(root).values())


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


def append(root, database, path, offset, data, *, replay=False):
    # Serialize quota checks and appends with revision commits for this user.
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        if not path.is_file():
            abort(409)
        size = path.stat().st_size
        if size != offset:
            # A proxy can lose an acknowledgement after a successful write.
            # Only accept the identical last chunk. Never skip a gap, append
            # twice, or apply this rule to project revision uploads.
            if replay and size == offset + len(data):
                with path.open("rb") as fp:
                    fp.seek(offset)
                    if fp.read(len(data)) == data:
                        return
            abort(409)
        check_quota(root, len(data))
        with path.open("r+b") as fp:
            fp.seek(offset)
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
    start_transfer = transfers.configure(app)
    copy_locks = WeakValueDictionary()
    lock_guard = threading.Lock()

    @app.errorhandler(InsufficientStorage)
    def full(error):
        return jsonify(error=error.description), 507

    @app.errorhandler(409)
    def conflict(error):
        if error.description in ("duplicate", "linked", "nonempty", "integrity_failed"):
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
            path = home() / "inputs" / key
            path.unlink(missing_ok=True)
            receipt = ncf_hosted.input_receipt(home(), path)
            if receipt:
                try:
                    receipt.unlink(missing_ok=True)
                except OSError:
                    pass  # This random input ID will never be reused.
        return jsonify(ok=True)

    def temporary(key):
        if not re.fullmatch("[0-9a-f]{32}", key):
            abort(400)
        return home() / "inputs" / (key + ".part")

    def validate(data, opening=False):
        with database() as db:
            path = destination(db, data, opening)
        size = data.get("size")
        if type(size) is not int or size <= 0 or not path.lower().endswith((".ncf", ".fcs")):
            abort(400)
        if path.lower().endswith(".fcs") and size > 500 * 1024**2:
            abort(413, "fcs_too_large")
        if size > LIMIT:
            abort(413, "ncf_size")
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
        append(home(), database, temporary(key), offset, request.get_data(), replay=True)
        return jsonify(ok=True)

    @app.post("/api/space/cancel/<key>")
    def cancel(key):
        with database() as db:
            db.execute("BEGIN IMMEDIATE")
            temporary(key).unlink(missing_ok=True)
        return jsonify(ok=True)

    def opened(row):
        sample = next((s for s in json.loads(row["samples"]) if not s.get("error")), None)
        if not sample:
            abort(409)
        path = home() / "inputs" / row["id"]
        try:
            root = home() if row["path"].lower().endswith(".ncf") else None
            ncf_hosted.verify_sample(path, row, input_root=root)
        except FileNotFoundError:
            abort(409, "integrity_failed")
        parent = PurePosixPath(row["path"]).parent
        return dict(id=row["id"], sha=row["digest"], sd=sample["id"], reused=True,
                    parent=parent.as_posix() if parent.parts else "")

    def find_copy(db, origin, keys, path, size, sha=None):
        # Older imports have no provider identity. Only reuse those after a
        # full transfer matches the exact destination, origin and digest.
        return db.execute("""
            SELECT f.* FROM files f JOIN managed m USING(id)
            WHERE m.origin=? AND f.size=? AND
              (f.remote_id IN (?,?) OR (f.remote_id='' AND f.path=? AND f.digest=?))
            ORDER BY f.remote_id=? DESC, f.path=? DESC, f.id LIMIT 1
        """, (origin, size, keys[0], keys[-1], path, sha, keys[0], path)).fetchone()

    def reuse_copy(provider, item, keys, existing):
        # Closing the metadata request before local verification releases
        # the DAV connection even on a cold start with a large file.
        with clouds.download(provider, item, verify_only=True):
            pass
        saved = opened(existing)
        if existing["remote_id"] != keys[0]:
            # Upgrade a connection-scoped key only after both checks.
            with database() as db:
                if not db.execute("""
                    UPDATE files SET remote_id=?
                    WHERE id=? AND digest=? AND remote_id IN (?,?)
                """, (keys[0], existing["id"], saved["sha"], keys[0], existing["remote_id"])).rowcount:
                    abort(409)
        return saved

    @app.post("/api/space/reuse/<provider>")
    def reuse_file(provider):
        # A saved link must never start a transfer, even when stale.
        data = body()
        item = clouds.selection(provider, data.get("ticket"))
        keys = clouds.copy_keys(provider, item)
        with database() as db:
            existing = find_copy(db, provider, keys, "", item["size"])
        if not existing or existing["id"] != data.get("id"):
            abort(409)
        return jsonify(reuse_copy(provider, item, keys, existing))

    def ingest(tmp, data, origin, *, sha=None, keys=(), opening=False, mark=None):
        path, size = validate(data, bool(keys))
        if not tmp.is_file() or tmp.stat().st_size != size:
            abort(409)
        # Both local uploads and completed cloud copies are sealed. Bind the
        # inventory and disk checksum to the same inode, even for Import
        # without Open. A hash of the network stream alone is not a receipt.
        stamp = ncf_hosted.file_stamp(tmp, size) if path.lower().endswith(".ncf") else None
        proof = None
        try:
            samples = inventory({"path": path}, tmp)
            if not samples or not any(not s.get("error") for s in samples):
                if any(s.get("error") == "Empty or too large for browser analysis"
                       and s.get("events", 0) > 0 for s in samples):
                    abort(413, "ncf_sample_size")
                abort(422, "inventory_failed")
        except (ValueError, OSError, subprocess.SubprocessError) as exc:
            code = getattr(exc, "code", "")
            abort(422, code if code in ("inventory_timeout", "inventory_unavailable", "fcs_too_large")
                  else "inventory_failed")
        if sha is None or stamp:
            if mark:
                mark("verifying")
            with tmp.open("rb") as fp:
                actual = hashlib.file_digest(fp, "sha256").hexdigest()
            if sha is not None and actual != sha:
                abort(409, "integrity_failed")
            sha = actual
        if mark:
            mark("saving")
        key = secrets.token_hex(32)
        target = home() / "inputs" / key
        try:
            with database() as db:
                db.execute("BEGIN IMMEDIATE")
                fingerprint = keys[0] if keys else ""
                if keys:
                    existing = find_copy(db, origin, keys, path, size, sha)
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
                        if exc.description != "duplicate" or not (
                            opening or db.execute(
                                "SELECT 1 FROM managed WHERE path=? AND origin=?", (path, origin)
                            ).fetchone()
                        ):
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
                if stamp and ncf_hosted.file_stamp(tmp, size) != stamp:
                    abort(409)
                tmp.rename(target)
                if stamp:
                    moved = ncf_hosted.file_stamp(target, size)
                    # rename changes ctime. All other fields must match.
                    if moved[:-1] != stamp[:-1]:
                        abort(409)
                    proof = (target, sha, *moved)
        except Exception:
            target.unlink(missing_ok=True)
            raise
        if proof:
            ncf_hosted.record_verified(proof, input_root=home())
        if opening:
            return dict(id=key, sha=sha, sd=next(s["id"] for s in samples if not s.get("error")))
        return dict(id=key)

    @app.post("/api/space/finish/<key>")
    def finish_input(key):
        tmp = temporary(key)
        data = body()

        def finish(update):
            # Take exclusive ownership before indexing. Late retries and
            # cancellation via the old upload ID cannot change these bytes.
            sealed = tmp.with_name(key + ".index.part")
            with database() as db:
                db.execute("BEGIN IMMEDIATE")
                if not tmp.is_file() or sealed.exists():
                    abort(409)
                tmp.rename(sealed)
            try:
                update("indexing")
                return ingest(sealed, data, "upload", mark=update)
            finally:
                sealed.unlink(missing_ok=True)

        return start_transfer(data, "indexing", finish)

    @app.post("/api/space/import/<provider>")
    def import_file(provider):
        data = body()
        return start_transfer(data, "connecting", lambda update: copy_cloud(provider, data, update))

    def copy_cloud(provider, request_data, update):
        item = clouds.selection(provider, request_data.get("ticket"))
        keys = clouds.copy_keys(provider, item)
        # The second tab waits for the same revision without reserving quota
        # or downloading again. Never serialize unrelated users or files.
        with lock_guard:
            lock = copy_locks.setdefault((g.user["uid"], keys[0]), threading.Lock())
        while not lock.acquire(timeout=0.25):
            update("connecting")
        try:
            update("connecting")
            return copy_revision(provider, request_data, update, item, keys)
        finally:
            lock.release()

    def copy_revision(provider, request_data, update, item, keys):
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
            update(stage, received=offset, total=size)

        def result(saved):
            mark("done")
            return dict(**saved, timingsMs=times)

        try:
            opening = request_data.get("open") is True
            data = dict(name=item["name"], size=item["size"], parent=request_data.get("parent", ""))
            path, size = validate(data, True)
            if opening and not path.lower().endswith(".ncf"):
                abort(400)
            with database() as db:
                existing = find_copy(db, provider, keys, path, size)
            if existing:
                target = home() / "inputs" / existing["id"]
                try:
                    target.lstat()
                except FileNotFoundError:
                    # The durable entry still anchors projects and drafts.
                    # Only a regular import may restore its missing bytes.
                    pass
                else:
                    mark("reuse")
                    return result(reuse_copy(provider, item, keys, existing))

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
            if existing:
                if digest.hexdigest() != existing["digest"]:
                    abort(409, "integrity_failed")
                try:
                    ncf_hosted.verify_sample(tmp, existing)
                except FileNotFoundError:
                    abort(409, "integrity_failed")
                mark("saving")
                with database() as db:
                    db.execute("BEGIN IMMEDIATE")
                    check_quota(home(), 0)
                    current = find_copy(db, provider, keys, path, size)
                    if not current or current["id"] != existing["id"] or current["digest"] != existing["digest"]:
                        abort(409)
                    try:
                        # Atomic no-replace, including symlinks. The temp
                        # and final names are in the same directory.
                        os.link(tmp, target)
                    except FileExistsError:
                        abort(409)
                    tmp.unlink()
                return result(opened(current))
            mark("indexing")
            return result(ingest(tmp, data, provider, sha=digest.hexdigest(),
                                 keys=keys, opening=opening, mark=mark))
        finally:
            tmp.unlink(missing_ok=True)
