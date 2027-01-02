"""Multi-user CytoGlint service. Bind only to loopback behind a trusted HTTPS tunnel."""

import errno
import gzip
import hashlib
import json
import os
import re
import secrets
import shutil
import sqlite3
import subprocess
import tempfile
import threading
import time
import unicodedata
import xml.etree.ElementTree as ET
from collections import deque
from contextlib import contextmanager
from pathlib import Path

import activity
import administration
import clouds
import members
import ncf_hosted
import personal
import sample_wire
import spaces
from defusedxml.common import DefusedXmlException
from flask import (
    Flask,
    abort,
    g,
    has_app_context,
    has_request_context,
    jsonify,
    redirect,
    render_template,
    request,
    send_file,
    send_from_directory,
)
from requests import RequestException
from source import (
    AUTH,
    CACHE,
    CLI,
    FCS_LIMIT,
    DAV_USER,
    ROOT,
    STATE,
    AuthorizationExpired,
    InventoryError,
    SourceError,
    accept_connection,
    catalogue,
    inventory,
    materialize,
)
from werkzeug.exceptions import NotFound, TooManyRequests
from werkzeug.local import LocalProxy
from werkzeug.security import check_password_hash

app = Flask(__name__, static_folder=None)
app.config["FLOW_CLIENT_VERSION"] = "ff174-r1"
app.config.update(MAX_CONTENT_LENGTH=8 * 1024 * 1024, MAX_FORM_MEMORY_SIZE=1024 * 16)
DIST = Path(os.environ["FLOW_DIST"])
members.initialize(STATE)
activity.initialize(STATE)


def home():
    return getattr(g, "home", STATE) if has_app_context() else STATE


def owner():
    return home() == STATE


def personal_path(key):
    return home() / "inputs" / key


def source_path(key):
    path = personal_path(key)
    return path if path.is_file() else (CACHE if owner() else home() / "cache") / key


PROJECTS = LocalProxy(lambda: home() / "projects")
PROJECTS.mkdir(mode=0o700, exist_ok=True)
PUBLIC_HOSTS = frozenset(
    host.strip() for host in os.environ.get("FLOW_PUBLIC_HOST", "").split(",") if host.strip()
)
account = json.loads((STATE / "account.json").read_text())
scan_lock = threading.Lock()
cache_lock = threading.Lock()
personal_reads = threading.BoundedSemaphore(2)
auth_lock = threading.Lock()
attempts = deque()
jobs = {}
scan = {"running": False, "message": "", "time": 0}
FIELDS = (
    "project",
    "date",
    "tissue",
    "group",
    "subject",
    "panel",
    "batch",
    "operator",
    "tags",
    "notes",
    "status",
    "custom",
)


@contextmanager
def database(root=None):
    db = sqlite3.connect((root or home()) / "library.sqlite", timeout=15)
    db.row_factory = sqlite3.Row
    try:
        with db:
            yield db
    finally:
        db.close()


def ensure_progress(db):
    # A signed-in member can reopen a tab after an upgrade without another
    # login (and therefore without running init_home for that account).
    db.execute("""
        CREATE TABLE IF NOT EXISTS progress(
            key TEXT PRIMARY KEY, head_id TEXT UNIQUE NOT NULL, data_id TEXT UNIQUE,
            updated INTEGER NOT NULL, payload TEXT NOT NULL
        )
    """)


def init_home(root):
    for folder in ("projects", "inputs", "cache"):
        (root / folder).mkdir(mode=0o700, parents=True, exist_ok=True)
    with database(root) as db:
        db.executescript("""
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS folders(path TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS managed(id TEXT PRIMARY KEY, path TEXT UNIQUE, origin TEXT);
        CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,path TEXT,size INTEGER,version TEXT,remote_id TEXT,
            modified TEXT,online INTEGER,digest TEXT DEFAULT '',samples TEXT DEFAULT '[]');
        CREATE TABLE IF NOT EXISTS edits(id TEXT,sample TEXT,rev INTEGER,data TEXT,stamp INTEGER,owner TEXT,
            PRIMARY KEY(id,sample,rev));
        CREATE TABLE IF NOT EXISTS revisions(id TEXT PRIMARY KEY,name TEXT,stamp INTEGER,sources TEXT,sha TEXT,size INTEGER);
        CREATE TABLE IF NOT EXISTS logins(token TEXT PRIMARY KEY,expires INTEGER);
        """)
        ensure_progress(db)


init_home(STATE)


def now():
    return int(time.time())


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def folder_query():
    key = request.args.get("ncf", "")
    sample = request.args.get("sd", "")
    sha = request.args.get("sha")
    if (
        re.fullmatch(r"[0-9a-f]{64}", key)
        and re.fullmatch(r"[0-9]{1,19}", sample)
        and (sha is None or re.fullmatch(r"[0-9a-f]{64}", sha))
        and all(len(request.args.getlist(k)) <= 1 for k in ("ncf", "sd", "sha"))
    ):
        route = f"?ncf={key}&sd={sample}" + (f"&sha={sha}" if sha else "")
        if "revision" in request.args:
            revision=request.args.get("revision","")
            if not re.fullmatch(r"[a-f0-9]{32}",revision):
                return ""
            route += "&revision="+revision
        mode=request.args.get("engine")
        scope=request.args.get("scope")
        if len(request.args.getlist("engine")) > 1 or len(request.args.getlist("scope")) > 1:
            return ""
        if mode in ("browser", "server"):
            route += "&engine=" + mode
        return route + ("&scope=" + scope if scope in ("selected", "all") else "")
    value = request.args.get("folder", "")
    return (
        "?folder=" + value
        if len(value) == 20 and all(x in "0123456789abcdef" for x in value)
        else ""
    )


def origin():
    port = os.getenv("FLOW_PORT", "9118")
    if request.host in ("127.0.0.1:" + port, "localhost:" + port):
        return "http://" + request.host
    if request.host in PUBLIC_HOSTS and request.headers.get("X-Forwarded-Proto") == "https":
        return "https://" + request.host
    abort(403)


def cookie():
    return "__Host-ff" if request.host in PUBLIC_HOSTS else "ff-local"


def session_id():
    return digest(request.cookies.get(cookie(), ""))


def identity(token):
    with members.registry(STATE) as db:
        user = db.execute(
            """SELECT users.uid, name, quota FROM sessions JOIN users USING(uid)
               WHERE token=? AND expires>?
               AND NOT EXISTS (SELECT 1 FROM disabled_users d WHERE d.uid=users.uid)""",
            (token, now()),
        ).fetchone()
        if user:
            return dict(user)
    with database(STATE) as db:
        if db.execute("SELECT 1 FROM logins WHERE token=? AND expires>?", (token, now())).fetchone():
            return {"uid": "owner", "name": account.get("name", ""), "quota": account.get("quota", members.DEFAULT_QUOTA)}


def active_login(token):
    return identity(token) is not None


def revoke(token):
    with database(STATE) as db:
        db.execute("DELETE FROM logins WHERE expires<=? OR token=?", (now(), token))
    with members.registry(STATE) as db:
        db.execute("DELETE FROM sessions WHERE expires<=? OR token=?", (now(), token))


@app.before_request
def guard():
    expected = origin()
    if request.method not in ("HEAD", "GET"):
        if request.headers.get("Origin") != expected:
            abort(403)
        # Browser forms require the exact origin. Owner forms also require
        # the signed-in owner and a session-bound CSRF token.
        if request.endpoint not in ("login", "register", "admin") and request.headers.get("X-FlowForge") != "1":
            abort(403)
    if request.endpoint in ("login", "register", "oauth_callback"):
        return
    g.user = identity(session_id())
    if not g.user:
        if request.endpoint == "admin" and request.method == "GET":
            lang = request.args.get("lang")
            return redirect("/login?next=admin" + ("&lang=" + lang if lang in ("zh", "en") else ""))
        return redirect("/login" + folder_query()) if request.path == "/" else ("", 401)

    uid = g.user["uid"]
    g.home = STATE if uid == "owner" else STATE / "spaces" / uid
    if request.headers.get("X-Flow-Space", uid) != uid:
        abort(401)
    if not owner() and request.endpoint in ("connect", "rescan", "admin", "admin_script"):
        abort(403)
    # A transfer can outlive its HTTP request. Capture only the session
    # identifier and recheck quota, logout and suspensions before committing.
    token = session_id()
    g.refresh_member = lambda: identity(token)
    # Protocol check only. Old tabs must neither read nor re-save newer projects.
    # Do not invalidate their cookies or redirect away from unsaved local work.
    if (
        request.path.startswith("/api/")
        and request.endpoint != "logout"
        and request.headers.get("X-Flow-Client") != app.config["FLOW_CLIENT_VERSION"]
    ):
        return jsonify(
            code="client_version",
            error="Open CytoGlint in a new tab. Keep this tab open if you have unsaved changes. "
                  "请在新标签页打开 CytoGlint，如有未保存内容请保留本页。",
        ), 412


@app.after_request
def headers(response):
    response.headers.update(
        {
            "Cache-Control": "private, no-store",
            "Referrer-Policy": "same-origin",
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
            "Content-Security-Policy": "default-src 'self'; connect-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'; object-src 'none'",
        }
    )
    if request.host in PUBLIC_HOSTS:
        response.headers["Strict-Transport-Security"] = "max-age=31536000"
    if request.endpoint == "oauth_callback":
        response.headers["Referrer-Policy"] = "no-referrer"
    return response


def authenticate(name,password):
    with auth_lock:
        while attempts and attempts[0][0] < now() - 120:
            attempts.popleft()
        if len(attempts) >= 120 or sum(n == name for _, n in attempts) >= 12:
            abort(429)
        attempts.append((now(), name))
        with members.registry(STATE) as db:
            member = db.execute(
                """SELECT * FROM users WHERE name=?
                   AND NOT EXISTS (SELECT 1 FROM disabled_users d WHERE d.uid=users.uid)""",
                (name,),
            ).fetchone()
        valid = check_password_hash((member or account)["hash"], password)
        if not valid or (not member and name != account["name"]):
            return None
        attempts.pop()
        return member or account


@app.route("/login", methods=["GET", "POST"])
def login():
    def page(**kwargs):
        return render_template("login.html", registration_open=members.settings(STATE)["enabled"], **kwargs)

    if request.method == "GET":
        return page()
    name = request.form.get("username", "")
    try:
        authenticated=authenticate(name,request.form.get("password",""))
    except TooManyRequests:
        return page(error="Too many attempts. Try again in two minutes."), 429
    if not authenticated:
        return page(error="Incorrect username or password."), 401
    member=None if authenticated is account else authenticated
    key = secrets.token_urlsafe(32)
    revoke(session_id())
    if member:
        init_home(STATE / "spaces" / member["uid"])
        with members.registry(STATE) as db:
            if not db.execute("""INSERT INTO sessions SELECT ?,uid,? FROM users WHERE uid=? AND hash=?
                                  AND NOT EXISTS (SELECT 1 FROM disabled_users d WHERE d.uid=users.uid)""",
                              (digest(key), now() + 43200, member["uid"], member["hash"])).rowcount:
                abort(401)
    else:
        with database(STATE) as db:
            db.execute("INSERT INTO logins VALUES(?,?)", (digest(key), now() + 43200))
    try:
        activity.logged_in(STATE, "owner" if member is None else member["uid"])
    except sqlite3.Error:
        # The session is already committed. Metrics must not prevent login.
        app.logger.warning("Could not update login count")
    destination = "/" + folder_query()
    if not member and request.args.get("next") == "admin":
        lang = request.args.get("lang")
        destination = "/admin" + ("?lang=" + lang if lang in ("zh", "en") else "")
    response = redirect(destination, 303)
    response.set_cookie(
        cookie(),
        key,
        secure=request.host in PUBLIC_HOSTS,
        httponly=True,
        samesite="Strict",
        max_age=43200,
    )
    return response


@app.post("/api/activity")
def record_activity():
    # A previous tab must not attribute its final interval to a new account.
    if request.headers.get("X-Flow-Space") != g.user["uid"]:
        abort(401)
    if request.content_length is None or request.content_length > 128:
        abort(400)
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or data.keys() != {"active_ms"}:
        abort(400)
    try:
        activity.report(STATE, g.user["uid"], data["active_ms"])
    except ValueError:
        abort(400)
    return "", 204


@app.post("/api/logout")
def logout():
    if compute is not None:
        compute.logout(session_id())
    revoke(session_id())
    response = jsonify(ok=True)
    response.delete_cookie(
        cookie(), secure=request.host in PUBLIC_HOSTS, httponly=True, samesite="Strict"
    )
    return response


@app.get("/")
def index():
    return (
        (DIST / "index.html")
        .read_text()
        .replace("<head>", '<head><meta name="flow-service" content="1"><meta name="flow-space" content="{}">'.format(g.user["uid"]))
    )


@app.get("/<path:path>")
def asset(path):
    if path != "favicon.svg" and not path.startswith(("assets/", "wasm/")):
        abort(404)
    try:
        return send_from_directory(DIST, path)
    except NotFound:
        # An open tab can request its first worker or WASM after a release.
        # Only fall back to a separate, read-only archive of static assets.
        previous = os.getenv("FLOW_PREVIOUS_DIST")
        if not previous or not path.startswith(("assets/", "wasm/")) or ".." in path.split("/"):
            raise
        return send_from_directory(previous, path)


def sync():
    if not scan_lock.acquire(blocking=False):
        return
    scan.update(running=True, message="")
    try:
        if not ROOT and not AUTH.exists():
            scan.update(message="请先连接 Nextcloud")
            return
        rows = []
        for path, size, ver, remote_id, modified in catalogue():
            key = digest(json.dumps([str(ROOT or DAV_USER), path, ver, remote_id, size]))
            rows.append((key, path, size, ver, remote_id, modified))
        with database() as db:
            db.execute("UPDATE files SET online=0 WHERE id NOT IN (SELECT id FROM managed)")
            db.executemany(
                """INSERT INTO files(id,path,size,version,remote_id,modified,online)
                VALUES(?,?,?,?,?,?,1) ON CONFLICT(id) DO UPDATE SET online=1""",
                rows,
            )
        scan.update(time=now(), expired=False)
    except AuthorizationExpired:
        scan.update(message="Nextcloud 授权已失效，请重新连接。", expired=True)
    except (
        OSError,
        sqlite3.Error,
        ValueError,
        KeyError,
        TypeError,
        ET.ParseError,
        DefusedXmlException,
    ) as error:
        app.logger.warning("catalogue: %s", type(error).__name__)
        scan.update(message="目录读取失败，保留上次索引。请检查连接或重新授权。")
    finally:
        scan.update(running=False)
        scan_lock.release()


def backup_catalogue(root=STATE):
    # Immutable revision blobs under projects/ are retained independently.
    backups = root / "backups"
    backups.mkdir(mode=0o700, exist_ok=True)
    target = backups / (time.strftime("%Y-%m-%d") + ".sqlite")
    if not target.exists():
        temp = target.with_suffix(".tmp")
        dest = sqlite3.connect(temp)
        try:
            with database(root) as src, dest:
                src.backup(dest)
                dest.execute("PRAGMA journal_mode=DELETE")
                dest.execute("PRAGMA secure_delete=ON")
                dest.execute("DELETE FROM logins")
                if dest.execute("PRAGMA quick_check").fetchone()[0] != "ok":
                    raise ValueError("Index integrity check failed")
        finally:
            dest.close()
        os.replace(temp, target)
        for old in sorted(backups.glob("????-??-??.sqlite"))[:-14]:
            old.unlink()
    for old in [*(root/"projects").glob("*.part"), *(root/"inputs").glob("*.part"), *(root/"cache").glob("tmp*")]:
        if old.stat().st_mtime < now() - 86400:
            old.unlink(missing_ok=True)


def scheduler():
    while True:
        sync()
        try:
            backup_catalogue()
            for root in (STATE / "spaces").glob("*"):
                if (root / "library.sqlite").is_file():
                    backup_catalogue(root)
        except (OSError, sqlite3.Error, ValueError) as exc:
            app.logger.warning("backup: %s", type(exc).__name__)
        time.sleep(600 if scan["time"] else 30)


def start(fn, *args):
    threading.Thread(target=fn, args=args, daemon=True).start()


@app.post("/api/sync")
def rescan():
    if not scan["running"]:
        start(sync)
    return jsonify(ok=True)


def source(row_id):
    with database() as db:
        return source_row(db, row_id)


def source_row(db, row_id):
    row = db.execute("SELECT * FROM files WHERE id=?", (row_id,)).fetchone()
    if not row:
        abort(404)
    return row


def unpack_edit(item):
    # Old metadata forms submit the full data object, even for history restores.
    # Keep the independently editable display name out of that object.
    item["data"] = json.loads(item["data"])
    name = item["data"].pop("sample_name", None)
    if name is not None:
        item["displayName"] = name


def catalogue_response(response):
    # A plate inventory repeats channel labels across thousands of records.
    # Compress only metadata and leave the verified sample wire format alone.
    response.vary.add("Accept-Encoding")
    if request.accept_encodings["gzip"] > 0 and (response.content_length or 0) >= 16384:
        response.set_data(gzip.compress(response.get_data(), compresslevel=1))
        response.headers["Content-Encoding"] = "gzip"
    return response


@app.get("/api/library")
def library():
    # A job can finish while this request reads SQLite. Snapshot it first so
    # an old empty inventory still triggers one last poll.
    current_jobs = jobs.copy() if owner() else {}
    with database() as db:
        docs = [
            dict(r)
            for r in db.execute("SELECT files.*, managed.origin FROM files LEFT JOIN managed USING(id) ORDER BY online DESC,files.path DESC")
        ]
        edits = [
            dict(r)
            for r in db.execute(
                "SELECT id,sample,max(rev) AS rev,data,stamp,owner FROM edits GROUP BY id,sample"
            )
        ]
        saved = [
            dict(r) for r in db.execute("SELECT * FROM revisions ORDER BY stamp DESC")
        ]
        ensure_progress(db)
        display_name = personal.profile(db)["displayName"]
        progress = [
            json.loads(r["payload"])
            for r in db.execute("SELECT payload FROM progress ORDER BY updated DESC")
        ]
    for d in docs:
        # A managed root and the legacy NovoExpress root can both be ".".
        namespace = "personal:" if d["origin"] else ""
        d["folder"] = digest(namespace + str(Path(d["path"]).parent))[:20]
        d["samples"] = json.loads(d["samples"])
        d["job"] = current_jobs.get(d["id"])
        d["cached"] = (
            bool(d["digest"] and d["samples"])
            and (d["job"] or {}).get("state") != "error"
            and source_path(d["id"]).is_file()
        )
    for item in edits:
        unpack_edit(item)
    for item in saved:
        item["sources"] = json.loads(item["sources"])
    return catalogue_response(jsonify(
        files=docs,
        edits=edits,
        saved=saved,
        progress=progress,
        server_compute=compute is not None,
        scan=scan if owner() else {"time": 0, "running": False, "message": ""},
        space=spaces.summary(home(), database, clouds.status(), owner()),
        owner=g.user["name"],
        displayName=display_name,
        mode=("本地挂载" if ROOT else "Nextcloud") if owner() else "CytoGlint",
        connected=owner() and bool(ROOT or (AUTH.exists() and not scan.get("expired"))),
        connecting=owner() and bool(pending),
    ))


def prepare_error(code, received=0):
    return {
        "state": "error", "code": code, "bytes": received,
        "message": "读取失败，请重试或重新同步。",
    }


# Only retain a checksum after transient reader failures. Never expose a
# digest or samples in the catalogue until both have been committed.
_retry_digests = {}


def stage(file):
    key = file["id"]

    def progress(n):
        jobs[key] = {"state": "loading", "bytes": n}

    try:
        with cache_lock:
            # Another prepare can commit after the request reads its row but
            # before this worker starts. Never use an obsolete empty digest.
            with database() as db:
                file = db.execute("SELECT * FROM files WHERE id=?", (key,)).fetchone()
            if file is None or (not file["online"] and not file["digest"]):
                raise SourceError("source_changed")
            retry = _retry_digests.pop(key, None)
            if file["digest"] and any(not s.get("error") for s in json.loads(file["samples"])):
                try:
                    # Repeat preparation can race with another tab or come
                    # from an old listing. Keep the verified inventory and
                    # its cache identity instead of touching and reindexing it.
                    ncf_hosted.verify_sample(CACHE / key, file)
                except FileNotFoundError:
                    pass  # materialize can replace a bad evictable copy
                else:
                    jobs.pop(key, None)
                    return
            staged = dict(file, digest=retry) if retry and not file["digest"] else file
            path, sha = materialize(staged, progress)
            progress(file["size"])
            try:
                token = ncf_hosted.identity(path, file)
                data = inventory(file, path)
                if ncf_hosted.identity(path, file) != token:
                    raise InventoryError("integrity_failed")
            except FileNotFoundError:
                raise SourceError("integrity_failed") from None
            except InventoryError as error:
                if not file["digest"]:
                    if error.code in ("inventory_timeout", "inventory_unavailable"):
                        if len(_retry_digests) >= 64:
                            _retry_digests.pop(next(iter(_retry_digests)))
                        _retry_digests[key] = sha
                    else:
                        # Discard rejected bytes only from the evictable cache.
                        path.unlink(missing_ok=True)
                raise
            with database() as db:
                db.execute(
                    "UPDATE files SET digest=?,samples=? WHERE id=?",
                    (sha, json.dumps(data), key),
                )
            jobs.pop(key, None)
            return
    except AuthorizationExpired:
        # /api/connect also consults this flag. A failed GET can precede
        # the next scheduled directory scan by several minutes.
        scan.update(expired=True)
        code = "auth_expired"
    except SourceError as error:
        code = error.code
    except (RequestException, ValueError, KeyError, TypeError):
        code = "download_failed"
    except (OSError, sqlite3.Error) as error:
        code = "low_space" if getattr(error, "errno", None) == errno.ENOSPC else "storage_failed"
    app.logger.warning("prepare: %s", code)
    jobs[key] = prepare_error(code, jobs.get(key, {}).get("bytes", 0))


@app.post("/api/prepare/<key>")
def prepare(key):
    file = source(key)
    with database() as db:
        if db.execute("SELECT 1 FROM managed WHERE id=?", (key,)).fetchone():
            if not personal_path(key).is_file():
                abort(409)
            return jsonify(ok=True)
    if not owner():
        abort(404)
    if not file["online"] and not (source_path(key)).exists():
        abort(409)
    with auth_lock:
        if jobs.get(key, {}).get("state") != "loading":
            jobs[key] = {"state": "loading", "bytes": 0}
            start(stage, file)
    return jsonify(ok=True)


def matches(file, sample):
    return next((s for s in json.loads(file["samples"]) if s["id"] == sample), None)


def check_source_sha(file, *, required=False):
    supplied = request.args.getlist("sha")
    if not file["digest"] or ((required or supplied) and supplied != [file["digest"]]):
        abort(409)


@app.get("/api/ncf-audit/<key>")
def ncf_audit(key):
    # File audit contains names and comments. Keep it out of library listings,
    # automatic NCF snapshots, project saves and analysis responses.
    if not re.fullmatch(r"[0-9a-f]{64}", key):
        abort(404)
    owner = session_id()
    path = source_path(key)
    worker = Path(__file__).resolve().with_name("ncf_audit.py")
    with cache_lock:
        file = source(key)
        check_source_sha(file, required=True)
        if not re.fullmatch(r"[0-9a-f]{64}", file["digest"]):
            abort(409)
        if not file["path"].lower().endswith(".ncf"):
            abort(422)
        try:
            token = ncf_hosted.verify_sample(path, file)
            result = subprocess.run(
                ["/usr/bin/python3", "-I", "-B", worker, path, file["digest"]],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                env={},
                timeout=10,
                check=False,
            )
            current = source(key)
            if (token != ncf_hosted.identity(path, current)
                    or current["path"] != file["path"]
                    or current["version"] != file["version"]):
                abort(409)
        except OSError:
            abort(409)
        except subprocess.TimeoutExpired:
            abort(422)
    if not active_login(owner):
        abort(401)
    if result.returncode or not result.stdout:
        return jsonify(error="NCF audit unavailable"), 422
    return app.response_class(result.stdout, mimetype="application/json")


@app.get("/api/ncf-analysis/<key>")
def ncf_analysis(key):
    if not re.fullmatch(r"[0-9a-f]{64}", key):
        abort(404)
    file = source(key)
    check_source_sha(file)
    if not file["path"].lower().endswith(".ncf"):
        abort(422)
    try:
        data = ncf_hosted.snapshot(source_path(key), file, input_root=home())
    except FileNotFoundError:
        abort(409)
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        reason = "timeout" if isinstance(exc, subprocess.TimeoutExpired) else "worker"
        if isinstance(exc, ncf_hosted.AnalysisUnavailable):
            reason = str(exc)
        app.logger.info("NCF analysis unavailable at %s", reason)
        payload = {"error": "NCF analysis unavailable"}
        if reason == "quadrants":
            # Older clients already handle the gates stage and can open raw events.
            payload["detail"] = reason
            reason = "gates"
        if (isinstance(exc, ncf_hosted.AnalysisUnavailable) and exc.specimens
                and request.args.getlist("sha") == [file["digest"]]):
            check_source_sha(source(key), required=True)
            if not active_login(session_id()):
                abort(401)
            payload["specimens"] = exc.specimens
        return catalogue_response(jsonify(payload)), 422, {"X-Flow-NCF-Stage": reason}
    # Project only the latest metadata onto a copy. The cached snapshot is
    # also used to establish the original identity for server computation.
    with database() as db:
        edits = {
            r["sample"]: r
            for r in db.execute(
                "SELECT sample,max(rev) AS rev,data FROM edits "
                "WHERE id=? AND sample!='file' GROUP BY sample", (key,)
            )
        }
    if edits:
        snapshot = json.loads(data)
        for tube in snapshot["samples"]:
            edit = edits.get(tube["id"])
            if edit:
                tube["nameRevision"] = edit["rev"]
                name = json.loads(edit["data"]).get("sample_name")
                if name is not None:
                    tube["displayName"] = name
        data = json.dumps(snapshot, separators=(",", ":"), allow_nan=False).encode()
    res = app.response_class(data, mimetype="application/json")
    if compute is not None:
        res.headers["X-Flow-Compute"] = compute_api.ENGINE_ID
    return catalogue_response(res)


@app.get("/api/sample/<key>/<sample>")
def sample_data(key, sample):
    if not re.fullmatch(r"[0-9a-f]{64}", key):
        abort(404)
    # Personal sources are immutable and never evicted by mount staging.
    # A slow sync should only block readers of the shared mount cache.
    personal_source = personal_path(key).is_file()
    with personal_reads if personal_source else cache_lock:
        file = source(key)
        check_source_sha(file)
        sample_row = matches(file, sample)
        path = personal_path(key) if personal_source else source_path(key)
        if not sample_row or sample_row.get("error"):
            abort(409)
        if sample == "fcs":
            if file["size"] > FCS_LIMIT:
                abort(413)
            try:
                # Legacy callers may omit ?sha. Still bind the bytes to the
                # indexed digest, including on a same-size cache replacement.
                ncf_hosted.verify_sample(path, file)
                return send_file(
                    path, mimetype="application/octet-stream", conditional=False
                )
            except OSError:
                if owner() and path.parent == CACHE:
                    with auth_lock:
                        if jobs.get(key, {}).get("state") != "loading":
                            jobs[key] = prepare_error("integrity_failed")
                    return jsonify(error="integrity_failed"), 409
                abort(409)
        if not path.is_file():
            abort(409)
        token = None
        if "sha" in request.args:
            try:
                token = ncf_hosted.verify_sample(path, file, input_root=home())
            except OSError:
                abort(409)
        tmp = tempfile.TemporaryFile(dir=STATE)  # noqa: SIM115 - response stream owns this file
        try:
            subprocess.run(
                [CLI, "web-sample", str(path), sample],
                stdout=tmp,
                stderr=subprocess.DEVNULL,
                timeout=240,
                check=True,
            )
            if token is not None and token != ncf_hosted.identity(path, file):
                tmp.close()
                abort(409)
            length = tmp.tell()
            if request.args.get("wire") == "planes1" and (
                request.host in PUBLIC_HOSTS or os.getenv("FLOW_PACK_LOCAL") == "1"
            ):
                layout = sample_wire.layout(tmp, length, sample_row)
                if layout:
                    response = app.response_class(
                        sample_wire.stream(tmp, *layout, sample_row["events"]),
                        mimetype="application/octet-stream",
                    )
                    response.call_on_close(tmp.close)
                    response.headers["X-Sample-Bytes"] = str(length)
                    response.headers["X-Flow-Wire"] = "planes1"
                    response.headers["X-Flow-Stride"] = str(layout[1])
                    return response
            tmp.seek(0)
            response = send_file(
                tmp, mimetype="application/octet-stream", conditional=False
            )
            response.content_length = length
            response.headers["X-Sample-Bytes"] = str(length)
            return response
        except (subprocess.SubprocessError, OSError):
            tmp.close()
            abort(422)


@app.route("/api/metadata/<key>/<sample>", methods=["GET", "POST"])
def metadata(key, sample):
    if request.method == "POST":
        body = request.get_json()
        if not isinstance(body, dict) or type(body.get("rev")) is not int:
            abort(400)
    with database() as db:
        if request.method == "POST":
            db.execute("BEGIN IMMEDIATE")
        file = source_row(db, key)
        if sample != "file" and not matches(file, sample):
            abort(404)
        if request.method != "POST":
            rows = [
                dict(r)
                for r in db.execute(
                    "SELECT * FROM edits WHERE id=? AND sample=? ORDER BY rev DESC",
                    (key, sample),
                )
            ]
            for r in rows:
                unpack_edit(r)
            return jsonify(rows)
        rename = "sample_name" in body
        if rename:
            if (
                set(body) != {"sample_name", "rev"}
                or not file["path"].lower().endswith(".ncf")
                or not re.fullmatch(r"[0-9]{1,19}", sample)
            ):
                abort(400)
            check_source_sha(file, required=True)
            name = body["sample_name"]
            if name is not None and (
                not isinstance(name, str)
                or not 1 <= len(name.strip()) <= 120
                or any(unicodedata.category(c) in {"Cc", "Cf", "Cs", "Zl", "Zp"} for c in name)
            ):
                abort(400)
        else:
            data = body.get("data")
            if not isinstance(data, dict) or not all(
                k in FIELDS and isinstance(v, str) and len(v) <= 5000
                for k, v in data.items()
            ):
                abort(400)
        current = db.execute(
            "SELECT rev,data FROM edits WHERE id=? AND sample=? ORDER BY rev DESC LIMIT 1",
            (key, sample),
        ).fetchone()
        rev = current["rev"] if current else 0
        if body["rev"] != rev:
            abort(409)
        previous = json.loads(current["data"]) if current else {}
        if rename:
            data = previous
            if name is None:
                data.pop("sample_name", None)
            else:
                data["sample_name"] = name.strip()
        elif "sample_name" in previous:
            data["sample_name"] = previous["sample_name"]
        db.execute(
            "INSERT INTO edits VALUES(?,?,?,?,?,?)",
            (key, sample, rev + 1, json.dumps(data), now(), g.user["name"]),
        )
    return jsonify(ok=True, rev=rev + 1)


@app.post("/api/uploads")
def upload():
    if shutil.disk_usage(STATE).free < 5 * 1024**3:
        return jsonify(error="Insufficient space on the server."), 507
    identifier = secrets.token_hex(16)
    (PROJECTS / (identifier + ".part")).touch(exist_ok=False)
    return jsonify(id=identifier)


@app.post("/api/uploads/<key>/<int:offset>")
def chunk(key, offset):
    if (
        not valid_key(key)
        or not request.content_length
        or offset + request.content_length > 1024**3
    ):
        abort(400)
    if shutil.disk_usage(STATE).free < 5 * 1024**3:
        return jsonify(error="Insufficient space on the server."), 507
    p = PROJECTS / (key + ".part")
    spaces.append(home(), database, p, offset, request.get_data())
    return jsonify(ok=True)


@app.post("/api/uploads/<key>/cancel")
def cancel_revision(key):
    if not valid_key(key):
        abort(400)
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        (PROJECTS / (key + ".part")).unlink(missing_ok=True)
    return jsonify(ok=True)


def valid_key(key):
    return isinstance(key, str) and re.fullmatch("[a-f0-9]{32}", key) is not None


def progress_blob(item):
    if (
        not isinstance(item, dict)
        or not valid_key(item.get("id"))
        or not isinstance(item.get("sha"), str)
        or not re.fullmatch("[a-f0-9]{64}", item["sha"])
        or type(item.get("size")) is not int
        or not 0 < item["size"] <= 1024**3
    ):
        abort(400)
    return {key: item[key] for key in ("id", "sha", "size")}


def progress_sources(db, sources):
    # An NCF may have many SDs. Read its inventory once for the whole save.
    if not isinstance(sources, list) or len(sources) > 10000:
        abort(400)
    files = {}
    result = []
    for item in sources:
        if not isinstance(item, dict) or not all(
            isinstance(item.get(k), str) for k in ("id", "sample", "sha")
        ):
            abort(400)
        key = item["id"]
        if key not in files:
            file = source_row(db, key)
            files[key] = file, {row["id"]: row for row in json.loads(file["samples"])}
        file, samples = files[key]
        sample = samples.get(item["sample"])
        if not sample or not file["digest"] or item["sha"] != file["digest"]:
            abort(409)
        result.append({
            "id": key, "sha": file["digest"], "path": file["path"],
            "sample": sample["id"], "name": sample["name"],
        })
    return result


def progress_path(identifier):
    # Keep autosaves separate from immutable manual versions, but in the
    # same directory so all uploads and published bytes count against quota.
    return PROJECTS / ("progress-" + identifier)


def current_progress(db, key):
    ensure_progress(db)
    db.execute("BEGIN IMMEDIATE")
    row = db.execute("SELECT payload FROM progress WHERE key=?", (key,)).fetchone()
    return json.loads(row["payload"]) if row else {}


def remove_progress_files(previous, keep=None):
    for blob in (previous, previous.get("data")):
        if blob and blob != keep:
            try:
                progress_path(blob["id"]).unlink(missing_ok=True)
            except OSError:
                app.logger.warning("Unable to remove superseded progress blob")


@app.post("/api/progress")
def save_progress():
    body = request.get_json()
    if (
        not isinstance(body, dict)
        or not valid_key(body.get("key"))
        or "previous" not in body
        or (body["previous"] is not None and not valid_key(body["previous"]))
        or not isinstance(body.get("name"), str)
        or not body["name"].strip() or len(body["name"]) > 512
        or not isinstance(body.get("active"), str)
        or len(body["active"]) > 1024
        or any(type(body.get(k)) is not int or not 0 <= body[k] <= 2**31 - 1
               for k in ("samples", "plots", "gates"))
    ):
        abort(400)
    key = body["key"]
    head = progress_blob(body.get("head"))
    data = progress_blob(body["data"]) if "data" in body else None
    if data and data["id"] == head["id"]:
        abort(400)
    with database() as db:
        previous = current_progress(db, key)
        if previous.get("id") != body["previous"]:
            return jsonify(error="progress_conflict"), 409
        spaces.check_quota(home(), 0)
        result = {k: body[k] for k in ("key", "name", "active", "samples", "gates", "plots")}
        result.update(head, stamp=now(), sources=progress_sources(db, body.get("sources")))
        uploads = [head]
        if data:
            result["data"] = data
            if previous.get("data") == data:
                path = progress_path(data["id"])
                if not path.is_file() or path.stat().st_size != data["size"]:
                    abort(409)
            else:
                uploads.append(data)
        for blob in uploads:
            part = PROJECTS / (blob["id"] + ".part")
            if progress_path(blob["id"]).exists() or not part.is_file() or part.stat().st_size != blob["size"]:
                abort(409)
            with part.open("rb") as stream:
                if hashlib.file_digest(stream, "sha256").hexdigest() != blob["sha"]:
                    abort(409)
        # No consumer can discover the new blobs before the row commits.
        # Roll back moves on failure, leaving the previous save readable.
        moved = []
        try:
            for blob in uploads:
                part = PROJECTS / (blob["id"] + ".part")
                path = progress_path(blob["id"])
                part.rename(path)
                moved.append((part, path))
            db.execute("""
                INSERT INTO progress(key, head_id, data_id, updated, payload) VALUES(?,?,?,?,?)
                ON CONFLICT(key) DO UPDATE SET head_id=excluded.head_id, data_id=excluded.data_id,
                    updated=excluded.updated, payload=excluded.payload
            """, (key, head["id"], data and data["id"], time.time_ns(), json.dumps(result)))
            db.commit()
        except Exception:
            for part, path in reversed(moved):
                path.rename(part)
            raise
    remove_progress_files(previous, keep=data)
    return jsonify(result)


@app.get("/api/progress/<identifier>")
def download_progress(identifier):
    if not valid_key(identifier):
        abort(404)
    with database() as db:
        ensure_progress(db)
        if not db.execute(
            "SELECT 1 FROM progress WHERE head_id=? OR data_id=?", (identifier, identifier)
        ).fetchone():
            abort(404)
    try:
        return send_file(progress_path(identifier), mimetype="application/octet-stream", conditional=False)
    except FileNotFoundError:
        # A concurrent checkpoint/discard can supersede the requested ID.
        abort(404)


@app.post("/api/progress/<key>/discard")
def discard_progress(key):
    body = request.get_json()
    if not valid_key(key) or not isinstance(body, dict) or not valid_key(body.get("previous")):
        abort(400)
    with database() as db:
        previous = current_progress(db, key)
        if previous.get("id") != body["previous"]:
            return jsonify(error="progress_conflict"), 409
        db.execute("DELETE FROM progress WHERE key=?", (key,))
    remove_progress_files(previous)
    return jsonify(ok=True)


@app.post("/api/finish/<key>")
def finish(key):
    if not valid_key(key):
        abort(400)
    return commit_project(key, request.get_json())


def commit_project(key, data, *, server_well=False):
    if not isinstance(data, dict):
        abort(400)
    name = data.get("name")
    sources = data.get("sources")
    if (
        not isinstance(name, str)
        or not 0 < len(name.strip()) <= 160
        or not isinstance(sources, list)
        or len(sources) > 300
    ):
        abort(400)
    origin_rows = []
    for item in sources:
        if not isinstance(item, dict) or not all(
            isinstance(item.get(k), str) for k in ("id", "sample")
        ):
            abort(400)
        file = source(item["id"])
        row = matches(file, item["sample"])
        if not row or not file["digest"] or item.get("sha", file["digest"]) != file["digest"]:
            abort(409)
        origin_rows.append(
            {
                "id": file["id"],
                "path": file["path"],
                "sha": file["digest"],
                "sample": row["id"],
                "name": row["name"],
                **({"server_well": True} if server_well else {}),
            }
        )
    path = PROJECTS / (key + ".part")
    with auth_lock, database() as db:
        db.execute("BEGIN IMMEDIATE")
        if has_request_context():
            spaces.check_quota(home(), 0)
        if not path.exists() or path.stat().st_size != data.get("size"):
            abort(409)
        with path.open("rb") as fp:
            sha = hashlib.file_digest(fp, "sha256").hexdigest()
        if sha != data.get("sha"):
            abort(409)
        for row in origin_rows:
            current = source_row(db, row["id"])
            if current["digest"] != row["sha"] or current["path"] != row["path"]:
                abort(409)
            row["metadata"] = dict(
                db.execute(
                    "SELECT sample,max(rev) FROM edits WHERE id=? AND sample IN (?,?) GROUP BY sample",
                    (row["id"], row["sample"], "file"),
                )
            )
        path.rename(PROJECTS / key)
        db.execute(
            "INSERT INTO revisions VALUES(?,?,?,?,?,?)",
            (key, name, now(), json.dumps(origin_rows), sha, data["size"]),
        )
    return jsonify(ok=True, id=key) if server_well else jsonify(ok=True)


def saved_well(key, expected):
    with database() as db:
        saved = db.execute(
            "SELECT sha,size,sources FROM revisions WHERE id=?", (key,)
        ).fetchone()
    if not saved:
        abort(404)
    sources = json.loads(saved["sources"])
    if len(sources) != 1 or not sources[0].get("server_well") or any(
        sources[0].get(k) != v for k, v in expected.items()
    ):
        abort(409)
    path=PROJECTS / key
    if not path.is_file() or path.stat().st_size != saved["size"]:
        abort(409)
    return {"path":str(path), "sha":saved["sha"]}


@app.get("/api/revision/<key>")
def revision(key):
    if not valid_key(key):
        abort(404)
    with database() as db:
        if not db.execute("SELECT 1 FROM revisions WHERE id=?", (key,)).fetchone():
            abort(404)
    return send_file(
        PROJECTS / key, mimetype="application/octet-stream", conditional=False
    )


connect_lock = threading.Lock()
pending = {}


def poll_connection(config):
    import requests

    for i in range(235):
        if pending.get("token") != config["token"]:
            return
        try:
            reply = requests.post(
                config["endpoint"],
                data={"token": config["token"]},
                timeout=12,
                allow_redirects=False,
            )
            if reply.status_code == 200:
                auth = reply.json()
                try:
                    accept_connection(auth)
                    sync()
                except (KeyError, ValueError, TypeError, requests.RequestException):
                    scan.update(
                        message="无法核验 Nextcloud 身份，请使用已配置的账户重新授权。"
                    )
                pending.clear()
                return
        except (requests.RequestException, KeyError, ValueError):
            pass
        time.sleep(5)
    pending.clear()


@app.post("/api/connect")
def connect():
    import requests
    from source import PAN

    with connect_lock:
        if not PAN or not DAV_USER or ROOT or (AUTH.exists() and not scan.get("expired")):
            abort(409)
        if pending:
            return jsonify(url=pending["url"])
        res = requests.post(
            PAN + "/index.php/login/v2",
            headers={"User-Agent": "CytoGlint"},
            allow_redirects=False,
            timeout=12,
        )
        if res.status_code != 200:
            abort(502)
        doc = res.json()
        url = doc["login"]
        if not url.startswith(PAN + "/") or not doc["poll"]["endpoint"].startswith(
            PAN + "/"
        ):
            abort(502)
        pending.update(url=url, token=doc["poll"]["token"])
        start(poll_connection, doc["poll"])
        return jsonify(url=url)


def verify_owner(password):
    if not owner() or not isinstance(password,str) or not 0<len(password)<=512:
        abort(403)
    if not authenticate(account["name"],password):
        abort(403)


administration.configure(app, STATE, account, database, session_id, folder_query)
spaces.configure(app, home, database, inventory, clouds)
personal.configure(app, STATE, database, clouds)
clouds.configure(app, session_id, origin, STATE, verify_owner, database)

compute = None
if os.getenv("FLOW_COMPUTE_NODE"):
    import compute_api
    compute = compute_api.configure(
        app, session_id=session_id, source=source, cache=source_path, projects=PROJECTS,
        cli=CLI, dist=DIST, commit=commit_project, saved_well=saved_well, active=active_login
    )

if os.getenv("FLOW_SYNC") == "1":
    start(scheduler)
