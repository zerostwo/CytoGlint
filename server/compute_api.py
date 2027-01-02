"""Login-bound, single-well analysis. All routes inherit the library guard."""

import gzip
import hashlib
import json
import os
import re
import secrets
import shutil
import subprocess
import tempfile
import threading
from pathlib import Path

import ncf_hosted
import spaces
from compute_sessions import ComputeError, Pool
from flask import Response, abort, g, jsonify, request
from werkzeug.exceptions import HTTPException

ENGINE = Path(__file__).resolve().parent / "gate-engine"
DIGESTS = json.loads((ENGINE / "checksums.json").read_text())
REVIEW = ENGINE.parent / "flow-review-source"
ENGINE_ID = "wasm-" + DIGESTS["wasm"][:12]
PRESENTATION_LIMIT = 1024**2


def _has_float(value):
    if isinstance(value, dict):
        return any(_has_float(child) for child in value.values())
    if isinstance(value, list):
        return any(_has_float(child) for child in value)
    return isinstance(value, float)


def _presentation(payload):
    # Keep browser settings opaque. A client cannot supply the target path,
    # source identity, operation, or any other fields on the supervisor RPC.
    if "presentation" not in payload:
        return {}
    value = payload["presentation"]
    if (
        not isinstance(value, dict)
        or type(value.get("version")) is not int
        or value["version"] != 1
    ):
        abort(400)
    try:
        compact = json.dumps(
            value, ensure_ascii=False, allow_nan=False, separators=(",", ":")
        ).encode("utf-8")
        # Python writes 1e-07 where the browser writes 1e-7. Reject clear
        # oversize requests here; Node enforces the exact JSON.stringify byte
        # budget before export for all values, including floats.
        if len(compact) > PRESENTATION_LIMIT and not _has_float(value):
            abort(413)
    except (TypeError, ValueError, RecursionError):
        abort(400)
    return {"presentation": value}


def configure(
    app, *, session_id, source, cache, projects, cli, dist, commit, saved_well, active
):
    node = os.environ.get("FLOW_COMPUTE_NODE")
    if not node:
        return None
    if not os.path.isabs(node) or not os.access(node, os.X_OK):
        raise RuntimeError("Invalid compute runtime")
    if not os.access(REVIEW, os.X_OK) or REVIEW.is_symlink():
        raise RuntimeError("Missing internal acquisition reader")
    stem = ENGINE / "flow_core"
    if (
        hashlib.sha256(stem.with_suffix(".js").read_bytes()).hexdigest()
        != DIGESTS["js"]
        or hashlib.sha256((ENGINE / "flow_core_bg.wasm").read_bytes()).hexdigest()
        != DIGESTS["wasm"]
    ):
        raise RuntimeError("Engine glue version mismatch")
    helper = Path(__file__).resolve().with_name("compute-engine.mjs")
    pool = Pool()
    open_gate = threading.BoundedSemaphore(2)

    @app.errorhandler(ComputeError)
    def problem(e):
        return jsonify(error=e.message), e.status

    def body():
        if not request.content_length or request.content_length > 2 * 1024**2:
            abort(413)
        try:
            data = request.get_json()
        except RecursionError:
            abort(400)
        if not isinstance(data, dict):
            abort(400)
        return data

    def field(data, name, pattern):
        value = data.get(name)
        if not isinstance(value, str) or re.fullmatch(pattern, value) is None:
            abort(400)
        return value

    def session(data):
        return field(data, "sid", r"[A-Za-z0-9_-]{20,128}")

    def response(reply):
        if reply.kind == "error":
            return jsonify(
                error=reply.body.decode("utf-8", errors="replace")
            ), reply.status
        if reply.kind == "export":
            return Response(reply.body, mimetype="application/octet-stream")
        if reply.kind not in ("gzip", "json"):
            abort(502)
        res = Response(reply.body, mimetype="application/json")
        if reply.kind == "gzip":
            if request.accept_encodings["gzip"] > 0:
                res.headers["Content-Encoding"] = "gzip"
                res.vary.add("Accept-Encoding")
            else:
                res.set_data(gzip.decompress(reply.body))
        return res

    @app.post("/api/compute/open")
    def open_well():
        return open_source(preview=False)

    @app.post("/api/compute/qc-preview")
    def qc_preview():
        return open_source(preview=True)

    def open_source(*, preview):
        data = body()
        if preview and set(data) != {"key", "sha", "sd"}:
            abort(400)
        key = field(data, "key", r"[a-f0-9]{64}")
        sha = field(data, "sha", r"[a-f0-9]{64}")
        sd = field(data, "sd", r"[0-9]{1,19}")
        owner = session_id()
        row = source(key)
        path = cache(key)
        if row["digest"] != sha:
            abort(409)
        if not row["path"].lower().endswith(".ncf"):
            abort(422)
        if not open_gate.acquire(blocking=False):
            abort(429)
        sid = None
        try:
            # The browser only chooses an acquisition. Re-derive every axis,
            # gate and matrix from the exact authenticated source snapshot.
            identity = ncf_hosted.identity(path, row)
            snap = json.loads(ncf_hosted.snapshot(path, row))
            tube = next((s for s in snap["samples"] if s["id"] == sd), None)
            if not tube or snap["sha"] != sha or (not preview and not tube["plots"]):
                abort(422)
            if tube["events"] * len(tube["channels"]) * 4 > 500 * 1024**2:
                abort(413)
            if preview and not 400 <= tube["events"] <= 100_000_000:
                abort(422)
            bound_source = {"id": key, "sha": sha, "sample": sd}
            if "revision" in data:
                rev = saved_well(field(data, "revision", r"[a-f0-9]{32}"), bound_source)
                message = {"op": "restore", "source": bound_source, **rev}
                if "spec" in tube:
                    sid, reply = restore_original(path, row, identity, sd, message)
                else:
                    sid, reply = start_engine(message)
            else:
                sid, reply = start_original(
                    path, row, identity, tube, sd, bound_source, preview
                )
            if preview:
                # This process occupies a real pool slot only while computing.
                # Never publish its ID or let it become a writable well.
                if not active(owner):
                    abort(401)
                if identity != ncf_hosted.identity(path, source(key)):
                    abort(409)
                if reply.kind not in ("json", "error"):
                    abort(502)
                return response(reply)
            if reply.status != 200:
                pool.close(owner, sid)
                return response(reply)
            if not active(owner):
                pool.close(owner, sid)
                abort(401)
            res = response(reply)
            res.headers["X-Flow-Session"] = sid
            return res
        except FileNotFoundError:
            abort(409)
        except (OSError, subprocess.SubprocessError, ValueError):
            abort(422)
        finally:
            open_gate.release()
            if preview and sid is not None:
                pool.close(owner, sid)

    def start_engine(message):
        frames = request.headers.get("X-Flow-Drawings")
        preview = message["op"] == "qc-preview"
        if not preview and frames in ("v1", "v2"):
            message["frames"] = frames
        drawings = helper.with_name("drawing-blocks.mjs")
        args = [
            node,
            "--permission",
            "--allow-worker",
            f"--allow-fs-read={helper.with_name('channel-pool.mjs')}",
            f"--allow-fs-read={helper}",
            f"--allow-fs-read={drawings}",
            f"--allow-fs-read={stem.parent}",
            f"--allow-fs-read={message['path']}",
        ]
        if message["op"] == "restore" and "acquisition" in message:
            args.append(f"--allow-fs-read={message['acquisition']}")
        if not preview:
            args.extend([f"--allow-fs-read={projects}", f"--allow-fs-write={projects}"])
        args.extend([str(helper), str(stem), DIGESTS["wasm"]])
        return pool.open(session_id(), args, message)

    def restore_original(path, row, identity, sd, message):
        # A revision may predate saturation support. Regenerate flags from
        # the bound acquisition; never trust archived or client-supplied bits.
        with tempfile.NamedTemporaryFile(dir=projects.parent, prefix="limits-") as tmp:
            try:
                subprocess.run(
                    [REVIEW, str(path), sd],
                    check=True,
                    stdout=tmp,
                    stderr=subprocess.DEVNULL,
                    timeout=90,
                )
            except (OSError, subprocess.SubprocessError):
                # Preserve access to the saved work with no detector claims.
                pass
            else:
                message["acquisition"] = tmp.name
            if identity != ncf_hosted.identity(path, row):
                abort(409)
            return start_engine(message)

    def start_original(path, row, identity, tube, sd, bound_source, preview):
        with tempfile.NamedTemporaryFile(
            dir=projects.parent, prefix="analysis-", suffix=".fcs"
        ) as tmp:
            subprocess.run(
                [cli, "web-sample", str(path), sd] if preview else [REVIEW, str(path), sd],
                check=True,
                stdout=tmp,
                stderr=subprocess.DEVNULL,
                timeout=90,
            )
            if identity != ncf_hosted.identity(path, row):
                abort(409)
            if preview:
                return start_engine(
                    {
                        "op": "qc-preview",
                        "path": tmp.name,
                        "source": bound_source,
                        "sc": tube["sc"],
                        "events": tube["events"],
                        "channels": tube["channels"],
                    }
                )
            return start_engine(
                {
                    "op": "open",
                    "path": tmp.name,
                    "source": bound_source,
                    "name": tube["name"] + " · " + tube["well"] + " · SD " + sd,
                    "spec": tube["spec"],
                }
            )

    def save(owner, sid, seq, payload, command):
        download = command in ("export_project", "export_draft")
        staging = command == "stage_draft"
        name = payload.get("name")
        if command == "save_well" and (
            not isinstance(name, str) or not 0 < len(name.strip()) <= 160
        ):
            abort(400)
        if staging:
            settings = {"previous": field(payload, "previous", r"[a-f0-9]{64}")} if "previous" in payload else {}
            if not isinstance(payload.get("binding"), dict):
                abort(400)
        else:
            settings = _presentation(payload)
        if shutil.disk_usage(str(projects)).free < 5 * 1024**3:
            raise ComputeError(507, "Insufficient space on the server.")
        key = secrets.token_hex(16)
        target = projects / (key + ".part")
        keep = acknowledged = False
        try:
            r = pool.call(
                owner, sid, seq, {"op": "save", "path": str(target), "format": command, **settings}
            )
            acknowledged = True
            if r.kind == "error":
                return response(r)
            if r.kind != "saved":
                abort(502)
            receipt = json.loads(r.body)
            if not 0 < receipt["size"] <= 1024**3:
                abort(413)
            if not active(owner):
                abort(401)
            if staging:
                if receipt["source"] != payload["binding"]:
                    abort(409)
                spaces.check_quota(g.home, 0)
                # The client still commits through /api/progress. Existing
                # source, quota, digest and concurrent-writer checks apply.
                if receipt["sha"] != settings.get("previous"):
                    if not target.is_file() or target.stat().st_size != receipt["size"]:
                        abort(409)
                    receipt["id"] = key
                    keep = True
                return jsonify(receipt)
            if download:
                # Unlink immediately in finally, keeping only the open FD.
                packed = request.accept_encodings["gzip"] > 0
                fp = target.open("rb") if packed else gzip.open(target, "rb")  # noqa: SIM115 - response owns this file

                def chunks():
                    with fp:
                        yield from iter(lambda: fp.read(256 * 1024), b"")

                mime = "application/octet-stream" if command == "export_draft" else "application/json"
                res = Response(chunks(), mimetype=mime)
                res.call_on_close(fp.close)
                if packed:
                    res.headers["Content-Encoding"] = "gzip"
                    res.content_length = receipt["size"]
                res.vary.add("Accept-Encoding")
                return res
            return commit(
                key,
                {
                    "name": name,
                    "sources": [receipt["source"]],
                    "size": receipt["size"],
                    "sha": receipt["sha"],
                },
                server_well=True,
            )
        except HTTPException as exc:
            # A quota or source conflict at commit must not desynchronize
            # the active analysis. Preflight failures consume no sequence.
            if not acknowledged:
                raise
            return app.make_response(app.handle_http_exception(exc))
        finally:
            if not keep:
                target.unlink(missing_ok=True)

    @app.post("/api/compute/run")
    def run():
        data = body()
        owner = session_id()
        sid = session(data)
        seq = data.get("seq")
        cmd = field(data, "command", r"[a-z][a-z0-9_]{0,80}")
        payload = data.get("payload", {})
        if (
            type(seq) is not int
            or not 1 <= seq <= 2**31
            or not isinstance(payload, dict)
        ):
            abort(400)
        if cmd in (
            "import_project",
            "import_ncf_review",
            "import_fcs_batch",
            "import_fcs",
            "demo",
        ):
            abort(400)
        if cmd in ("save_well", "export_project", "export_draft", "stage_draft"):
            res = save(owner, sid, seq, payload, cmd)
        else:
            r = pool.call(
                owner, sid, seq, {"op": "run", "command": cmd, "payload": payload}
            )
            res = response(r)
        if isinstance(res, tuple):
            res = app.make_response(res)
        res.headers["X-Flow-Sequence"] = str(seq)
        return res

    @app.post("/api/compute/touch")
    def touch():
        pool.touch(session_id(), session(body()))
        return jsonify(ok=True)

    @app.post("/api/compute/close")
    def close():
        pool.close(session_id(), session(body()))
        return jsonify(ok=True)

    return pool
