"""Short-lived import jobs for the single, threaded hosted worker."""

import errno
import re
import secrets
import threading
import time
from dataclasses import dataclass

from flask import abort, g, jsonify, request
from werkzeug.exceptions import HTTPException


@dataclass
class Transfer:
    progress: dict
    background: bool
    cancelled: bool = False
    finished: float | None = None
    result: tuple | None = None


def configure(app):
    # Only the final receipt (or a bounded public error) survives completion.
    # Keep progress separate so an old polling client cannot mistake it for
    # a committed source. No request body, ticket or filename in the registry.
    jobs = {}
    lock = threading.Lock()

    def prune():
        now = time.monotonic()
        done = sorted((t.finished, key) for key, t in jobs.items() if t.finished is not None)
        for index, (finished, key) in enumerate(done):
            if now - finished > 600 or index < len(done) - 128:
                del jobs[key]

    @app.get("/api/space/progress/<ref>")
    def progress(ref):
        with lock:
            job = jobs.get((g.user["uid"], ref))
            return jsonify(job.progress if job and job.result is None else {})

    @app.get("/api/space/result/<ref>")
    def transfer_result(ref):
        with lock:
            prune()
            job = jobs.get((g.user["uid"], ref))
            if not job or not job.background:
                abort(404)
            if job.result is None:
                return jsonify(job.progress), 202
            return job.result

    @app.post("/api/space/stop/<ref>")
    def stop_transfer(ref):
        with lock:
            job = jobs.get((g.user["uid"], ref))
            if not job or not job.background:
                abort(404)
            # Once saving starts, the client must read the final receipt.
            if job.result is None and job.progress["stage"] not in ("saving", "done"):
                job.cancelled = True
            return jsonify(cancelling=job.cancelled)

    def start(data, stage, task):
        background = data.get("background") is True
        ref = data.get("progress", None if background else secrets.token_hex(16))
        if not isinstance(ref, str) or not re.fullmatch("[0-9a-f]{32}", ref):
            abort(400)
        if background and (request.content_length or 0) > 64 * 1024:
            abort(413)
        uid = g.user["uid"]
        key = uid, ref
        job = Transfer({"stage": stage}, background)
        with lock:
            prune()
            if key in jobs:
                abort(409)
            if background:
                active = [owner for (owner, _), t in jobs.items() if t.result is None]
                if len(active) >= 4 or active.count(uid) >= 2:
                    abort(429)
            jobs[key] = job

        def update(stage, **fields):
            with lock:
                if job.cancelled:
                    abort(409, "cancelled")
                job.progress = dict(stage=stage, **fields)

        if not background:
            try:
                return task(update)
            finally:
                with lock:
                    del jobs[key]

        root, refresh = g.home, g.refresh_member

        def run():
            # Bind the original login and space, never a new request's cookies.
            # Revalidate at the start and again under the final quota lock.
            with app.app_context():
                try:
                    g.home, g.refresh_member = root, refresh
                    g.user = refresh()
                    if not g.user or g.user["uid"] != uid:
                        abort(401)
                    result = task(update), 200
                except HTTPException as exc:
                    category = exc.description if exc.description in {
                        "duplicate", "quota", "disk", "cancelled", "inventory_timeout",
                        "inventory_unavailable", "inventory_failed", "ncf_sample_size",
                        "ncf_size", "fcs_too_large", "integrity_failed",
                    } else "import_failed"
                    result = {"error": category}, exc.code or 500
                except OSError as exc:
                    result = {"error": "storage_failed"}, 507 if exc.errno == errno.ENOSPC else 500
                except Exception as exc:
                    app.logger.warning("import failed (%s)", type(exc).__name__)
                    result = {"error": "import_failed"}, 500
                with lock:
                    job.result = result
                    job.finished = time.monotonic()

        try:
            threading.Thread(target=run, daemon=True, name="space-import").start()
        except RuntimeError:
            with lock:
                del jobs[key]
            abort(503)
        return jsonify(progress=ref), 202

    return start
