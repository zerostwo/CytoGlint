"""Read-only personal drives. Provider credentials and download URLs stay server-side."""

import base64
import hashlib
import json
import os
import secrets
import tempfile
import threading
import time
from contextlib import contextmanager
from urllib.parse import quote, unquote, urlencode, urlsplit
from xml.etree.ElementTree import ParseError

import requests
from cryptography.fernet import Fernet, InvalidToken
from defusedxml import ElementTree
from defusedxml.common import DefusedXmlException
from flask import Response, abort, current_app, g, jsonify
from spaces import body, valid_name

GRAPH = "https://graph.microsoft.com/v1.0/me/drive/"
DRIVE = "https://www.googleapis.com/drive/v3/files"
MS = "https://login.microsoftonline.com/common/oauth2/v2.0/"
OAUTH = {
    "google": (
        "https://accounts.google.com/o/oauth2/v2/auth",
        "https://oauth2.googleapis.com/token",
        "https://www.googleapis.com/auth/drive.readonly",
    ),
    "onedrive": (MS + "authorize", MS + "token", "offline_access Files.Read"),
}
LOCK = threading.RLock()


def dav_base():
    base = os.getenv("FLOW_NEXTCLOUD_URL", "").rstrip("/")
    parsed = urlsplit(base)
    if (
        parsed.scheme == "https"
        and parsed.hostname
        and not (parsed.username or parsed.query or parsed.fragment)
    ):
        return base
    return ""


def client(provider):
    prefix = "FLOW_" + provider.upper()
    credentials = {
        "client_id": os.getenv(prefix + "_CLIENT_ID"),
        "client_secret": os.getenv(prefix + "_CLIENT_SECRET"),
    }
    if any(credentials.values()):
        return credentials
    path = current_app.config["FLOW_ROOT_STATE"] / ("oauth-" + provider)
    if not path.is_file():
        return credentials
    try:
        service, saved = json.loads(vault().decrypt(path.read_bytes()))
        return saved if service == provider else credentials
    except InvalidToken:
        return credentials


def vault():
    return Fernet(os.environ["FLOW_CLOUD_KEY"])


def file(provider):
    return g.home / ("link-" + provider)


def status():
    result = {}
    for name in (*OAUTH, "nextcloud"):
        enabled = bool(
            os.getenv("FLOW_CLOUD_KEY")
            and (dav_base() if name == "nextcloud" else all(client(name).values()))
        )
        result[name] = {"enabled": enabled, "linked": enabled and file(name).exists()}
    result["nextcloud"]["server"] = dav_base()
    return result


def require(provider):
    if provider not in OAUTH and provider != "nextcloud":
        abort(404)
    if not status()[provider]["enabled"]:
        abort(503)


def seal(provider, data):
    return (
        vault().encrypt(json.dumps([g.user["uid"], provider, data]).encode()).decode()
    )


def unseal(provider, token, age=None):
    if not isinstance(token, str):
        abort(400)
    try:
        uid, kind, data = json.loads(vault().decrypt(token.encode(), ttl=age))
    except InvalidToken:
        abort(409)
    if (uid, kind) != (g.user["uid"], provider):
        abort(409)
    return data


def save(provider, data):
    with tempfile.NamedTemporaryFile(dir=g.home, delete=False, mode="w") as fp:
        fp.write(seal(provider, data))
    os.replace(fp.name, file(provider))


def read(provider):
    require(provider)
    try:
        return unseal(provider, file(provider).read_text())
    except FileNotFoundError:
        abort(409)


@contextmanager
def remote(method, url, expected=200, **kw):
    try:
        with requests.request(
            method, url, timeout=(8, 90), allow_redirects=False, **kw
        ) as response:
            if response.status_code not in (
                expected if isinstance(expected, tuple) else (expected,)
            ):
                abort(409 if response.status_code in (404, 412) else 502)
            yield response
    except (
        requests.RequestException,
        ValueError,
        KeyError,
        TypeError,
        ParseError,
        DefusedXmlException,
    ):
        abort(502)


def exchange(provider, **fields):
    with remote(
        "POST", OAUTH[provider][1], data={**client(provider), **fields}
    ) as response:
        doc = response.json()
        return {
            "access": doc["access_token"],
            "refresh": doc.get("refresh_token") or fields["refresh_token"],
            "expiry": time.time() + int(doc["expires_in"]),
        }


def credentials(provider):
    auth = read(provider)
    if provider == "nextcloud":
        if auth["base"] != dav_base():
            abort(409)
        return auth
    if auth["expiry"] < time.time() + 60:
        updated = exchange(
            provider, grant_type="refresh_token", refresh_token=auth["refresh"]
        )
        with LOCK:
            if read(provider)["connection"] != auth["connection"]:
                abort(409)
            auth.update(updated)
            save(provider, auth)
    return auth


def bearer(auth):
    return {"Authorization": "Bearer " + auth["access"]}


def dav_root(auth):
    return auth["base"] + "/remote.php/dav/files/" + quote(auth["uid"], safe="") + "/"


def dav_list(auth, folder):
    url = dav_root(auth) + quote(folder)
    prefix = unquote(urlsplit(url).path)
    with remote(
        "PROPFIND",
        url,
        207,
        auth=(auth["login"], auth["password"]),
        headers={"Depth": "1", "Content-Type": "application/xml"},
        data=b'<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getetag/><d:getcontentlength/></d:prop></d:propfind>',
    ) as reply:
        tree = ElementTree.fromstring(reply.content)
        for row in tree.findall("{DAV:}response"):
            path = unquote(urlsplit(row.findtext("{DAV:}href", "")).path)
            if not path.startswith(prefix):
                continue
            name = path[len(prefix) :].rstrip("/")
            if not valid_name(name):
                continue
            directory = row.find(".//{DAV:}collection") is not None
            yield {
                "name": name,
                "folder": directory,
                "id": folder + name + ("/" if directory else ""),
                "size": int(row.findtext(".//{DAV:}getcontentlength") or 0),
                "version": row.findtext(".//{DAV:}getetag"),
            }


def listing(provider, auth, folder, cursor):
    if provider == "nextcloud":
        return list(dav_list(auth, folder)), None
    if provider == "google":
        params = {
            "q": "'%s' in parents and trashed=false" % (folder or "root"),
            "fields": "nextPageToken,files(id,name,mimeType,size,version)",
            "pageSize": 500,
            "pageToken": cursor,
        }
        with remote("GET", DRIVE, headers=bearer(auth), params=params) as response:
            doc = response.json()
            return [
                {
                    "name": f["name"],
                    "id": f["id"],
                    "size": int(f.get("size", 0)),
                    "version": f.get("version"),
                    "folder": f["mimeType"] == "application/vnd.google-apps.folder",
                }
                for f in doc["files"]
            ], doc.get("nextPageToken")
    url = (
        cursor
        or GRAPH
        + ("items/" + quote(folder, safe="") if folder else "root")
        + "/children"
    )
    if not url.startswith("https://graph.microsoft.com/"):
        abort(502)
    with remote("GET", url, headers=bearer(auth)) as response:
        doc = response.json()
        return [
            {
                "name": f["name"],
                "id": f["id"],
                "size": f.get("size", 0),
                "version": f.get("eTag"),
                "folder": "folder" in f,
            }
            for f in doc["value"]
        ], doc.get("@odata.nextLink")


def selection(provider, token):
    require(provider)
    item = unseal(provider + ":item", token, 3600)
    if (
        item["connection"] != read(provider)["connection"]
        or item["folder"]
        or not item["version"]
    ):
        abort(409)
    return item


def copy_keys(provider, item, auth=None):
    """Identity of an imported revision. A fresh ticket is still required."""
    def key(scope, version):
        fields = [provider, scope, item["id"], version, item["size"]]
        return "cloud:" + hashlib.sha256(json.dumps(fields).encode()).hexdigest()

    if auth is None:
        auth = credentials(provider) if provider == "nextcloud" else item
    old = key(auth["connection"], item["version"])
    if provider != "nextcloud":
        return (old,)
    if item.get("connection", auth["connection"]) != auth["connection"]:
        abort(409)
    # Login flow tokens rotate, but the DAV server and canonical account ID
    # name the same namespace. Never identify a remote file by its name alone.
    scope = [auth["base"], auth["uid"]]
    return key(scope, item["version"].strip('"')), old


@contextmanager
def download(provider, item, *, verify_only=False):
    auth = credentials(provider)
    if auth["connection"] != item["connection"]:
        abort(409)
    if provider == "nextcloud":
        with remote(
            "HEAD" if verify_only else "GET",
            dav_root(auth) + quote(item["id"]),
            stream=True,
            headers={"If-Match": item["version"]},
            auth=(auth["login"], auth["password"]),
        ) as response:
            if response.headers.get("ETag", "").strip('"') != item["version"].strip(
                '"'
            ):
                abort(409)
            size = response.headers.get("Content-Length")
            if verify_only and size is not None and int(size) != item["size"]:
                abort(409)
            yield response
        return
    key = quote(item["id"], safe="")
    google = provider == "google"
    url = DRIVE + "/" + key if google else GRAPH + "items/" + key

    def verify():
        field = "version" if google else "eTag"
        with remote(
            "GET", url, headers=bearer(auth), params={"fields": field} if google else {}
        ) as meta:
            if meta.json()[field] != item["version"]:
                abort(409)

    verify()
    if verify_only:
        yield None
        return
    if google:
        with remote(
            "GET", url, params={"alt": "media"}, headers=bearer(auth), stream=True
        ) as response:
            yield response
    else:
        with remote("GET", url + "/content", 302, headers=bearer(auth)) as redirect:
            location = redirect.headers["Location"]
            target = urlsplit(location)
            if (
                target.scheme != "https"
                or target.username
                or target.port not in (None, 443)
                or not (target.hostname or "").endswith(
                    (
                        ".1drv.com",
                        ".sharepoint.com",
                        ".onedrive.com",
                        ".onedrive.live.com",
                    )
                )
            ):
                abort(502)
        # Pre-authorized link. Never forward Graph's bearer token here.
        with remote("GET", location, stream=True) as response:
            yield response
    verify()


def nextcloud_auth(login, password, base):
    if not all(isinstance(x, str) and 0 < len(x) <= 512 for x in (login, password)):
        abort(400)
    with remote(
        "GET",
        base + "/ocs/v2.php/cloud/user?format=json",
        auth=(login, password),
        headers={"OCS-APIRequest": "true"},
    ) as response:
        uid = response.json()["ocs"]["data"]["id"]
        if not valid_name(uid):
            abort(502)
    return {
        "base": base,
        "login": login,
        "password": password,
        "uid": uid,
        "connection": secrets.token_hex(),
    }


def configure(app, session_id, origin, root, verify_owner, database):
    app.config["FLOW_ROOT_STATE"] = root

    @app.post("/api/cloud/<provider>/setup")
    def setup_drive(provider):
        if g.user["uid"] != "owner":
            abort(403)
        if provider not in OAUTH or not os.getenv("FLOW_CLOUD_KEY"):
            abort(404)
        data = body()
        values = {k: data.get(k) for k in ("client_id", "client_secret")}
        if not all(
            isinstance(x, str)
            and 0 < len(x) <= 1024
            and x.isascii()
            and not any(c.isspace() for c in x)
            for x in values.values()
        ):
            abort(400)
        verify_owner(data.get("password"))
        with LOCK:
            if any(client(provider).values()):
                abort(409)
            # Administrator-only bootstrap. Never echo application secrets.
            with tempfile.NamedTemporaryFile(dir=root, delete=False) as tmp:
                tmp.write(vault().encrypt(json.dumps([provider, values]).encode()))
            os.replace(tmp.name, root / ("oauth-" + provider))
        return jsonify(ok=True)

    @app.post("/api/cloud/nextcloud/poll")
    def poll_dav():
        require("nextcloud")
        key = "nextcloud-pending"
        ref = body().get("ref")
        with LOCK:
            if not file(key).exists():
                abort(409)
            value = file(key).read_text()
            flow = unseal(key, value, 1200)
        if (
            ref != flow["ref"]
            or flow["session"] != session_id()
            or flow["base"] != dav_base()
        ):
            abort(409)
        with remote(
            "POST", flow["endpoint"], (200, 404), data={"token": flow["token"]}
        ) as response:
            if response.status_code == 404:
                return jsonify(pending=True)
            reply = response.json()
            if reply["server"].rstrip("/") != dav_base():
                abort(502)
            login, password = reply["loginName"], reply["appPassword"]
        result = nextcloud_auth(login, password, dav_base())
        with LOCK:
            if not file(key).exists() or value != file(key).read_text():
                abort(409)
            save("nextcloud", result)
            file(key).unlink()
        return jsonify(pending=False)

    @app.post("/api/cloud/<provider>/connect")
    def connect_drive(provider):
        require(provider)
        data = body()
        if provider == "nextcloud":
            base = dav_base()
            if data.get("method") == "browser":
                with remote(
                    "POST",
                    base + "/index.php/login/v2",
                    headers={"User-Agent": "CytoGlint"},
                ) as response:
                    reply = response.json()
                    url = reply["login"]
                    poll = reply["poll"]
                    if not url.startswith(
                        (base + "/login/v2/flow/", base + "/index.php/login/v2/flow/")
                    ) or poll["endpoint"] not in (
                        base + "/login/v2/poll",
                        base + "/index.php/login/v2/poll",
                    ):
                        abort(502)
                    ref = secrets.token_urlsafe(24)
                    with LOCK:
                        save(
                            "nextcloud-pending",
                            {
                                "endpoint": poll["endpoint"],
                                "token": poll["token"],
                                "ref": ref,
                                "base": base,
                                "session": session_id(),
                            },
                        )
                return jsonify(url=url, ref=ref)
            auth = nextcloud_auth(data.get("login"), data.get("password"), base)
            with LOCK:
                file("nextcloud-pending").unlink(missing_ok=True)
                save(provider, auth)
            return jsonify(ok=True)

        verifier = secrets.token_urlsafe(48)
        state = secrets.token_urlsafe(32)
        callback = origin() + "/oauth/" + provider
        with LOCK:
            save(
                provider + "-pending",
                {
                    "verifier": verifier,
                    "state": state,
                    "session": session_id(),
                    "expires": time.time() + 600,
                    "callback": callback,
                },
            )
        challenge = (
            base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
            .decode()
            .rstrip("=")
        )
        params = {
            "client_id": client(provider)["client_id"],
            "redirect_uri": callback,
            "state": state,
            "scope": OAUTH[provider][2],
            "response_type": "code",
            "code_challenge_method": "S256",
            "code_challenge": challenge,
        }
        if provider == "google":
            params.update(access_type="offline", prompt="consent")
        return jsonify(url=OAUTH[provider][0] + "?" + urlencode(params))

    @app.get("/oauth/<provider>")
    def oauth_callback(provider):
        # A fresh same-origin request can carry the Strict login cookie.
        if provider == "complete.js":
            return Response(
                """
const query = new URLSearchParams(location.search);
history.replaceState(null, "", location.pathname);
fetch("/api/cloud" + location.pathname.slice(6) + "/complete", {
  method:"POST", headers:{"Content-Type":"application/json","X-FlowForge":"1","X-Flow-Client":CLIENT_VERSION},
  body:JSON.stringify({code:query.get("code"),state:query.get("state")})
}).then(r => {
  if (!r.ok) throw Error();
  document.body.textContent="Connected · 已连接，可以关闭此页";
  if ("BroadcastChannel" in window) new BroadcastChannel("flow-drives").postMessage("refresh");
}).catch(()=>{
  document.body.textContent="Connection failed · 连接失败，请返回重试";
  if ("BroadcastChannel" in window) new BroadcastChannel("flow-drives").postMessage({failed:location.pathname.split("/").pop()});
});
""".replace("CLIENT_VERSION", json.dumps(app.config["FLOW_CLIENT_VERSION"])),
                mimetype="text/javascript",
            )
        if provider not in OAUTH:
            abort(404)
        return '<!doctype html><meta charset="utf-8"><body>CytoGlint…<script src="/oauth/complete.js"></script>'

    @app.post("/api/cloud/<provider>/complete")
    def complete(provider):
        if provider not in OAUTH:
            abort(404)
        require(provider)
        data = body()
        pending = provider + "-pending"
        with LOCK:
            if not file(pending).exists():
                abort(409)
            flow = unseal(pending, file(pending).read_text())
            if (
                flow["state"] != data.get("state")
                or flow["session"] != session_id()
                or flow["expires"] < time.time()
                or not isinstance(data.get("code"), str)
            ):
                abort(409)
            file(pending).unlink()
        auth = exchange(
            provider,
            code=data["code"],
            redirect_uri=flow["callback"],
            code_verifier=flow["verifier"],
            grant_type="authorization_code",
        )
        with LOCK:
            save(provider, dict(**auth, connection=secrets.token_hex()))
        return jsonify(ok=True)

    @app.post("/api/cloud/<provider>/disconnect")
    def unlink(provider):
        if provider not in (*OAUTH, "nextcloud"):
            abort(404)
        with LOCK:
            file(provider).unlink(missing_ok=True)
            file(provider + "-pending").unlink(missing_ok=True)
        return jsonify(ok=True)

    @app.post("/api/cloud/<provider>/list")
    def browse(provider):
        auth = credentials(provider)
        token = body().get("ticket")
        folder, cursor = "", None
        if token:
            item = unseal(provider + ":item", token, 3600)
            if not item["folder"] or item["connection"] != auth["connection"]:
                abort(409)
            folder, cursor = item["id"], item.get("cursor")
        entries, more = listing(provider, auth, folder, cursor)
        # Only expose a link into the current user's library. A directory
        # listing never transfers or hashes the contents of the drive.
        with database() as db:
            copies = {
                (r["remote_id"], r["size"]): r["id"]
                for r in db.execute("""
                    SELECT f.remote_id, f.size, f.id FROM files f JOIN managed m USING(id)
                    WHERE m.origin=? AND f.remote_id LIKE 'cloud:%' AND f.digest<>''
                    ORDER BY f.id DESC
                """, (provider,))
            }

        def ticket(row):
            return seal(provider + ":item", dict(row, connection=auth["connection"]))

        def entry(row):
            data = {k: row[k] for k in ("name", "folder", "size")}
            data["ticket"] = ticket(row)
            if copies and not row["folder"] and row.get("version"):
                for ref in copy_keys(provider, row, auth):
                    saved = copies.get((ref, row["size"]))
                    if saved and (g.home / "inputs" / saved).is_file():
                        data["savedId"] = saved
                        break
            return data

        return jsonify(
            items=[
                entry(row)
                for row in entries
                if valid_name(row["name"])
                and (row["folder"] or row["name"].lower().endswith((".fcs", ".ncf")))
            ],
            next=ticket({"id": folder, "folder": True, "cursor": more})
            if more
            else None,
        )
