"""Only read the configured NovoExpress tree. Never send the app password over HTTP."""

import hashlib
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit

import requests
from defusedxml import ElementTree

STATE = Path(os.environ["FLOW_STATE"]).resolve()
ROOT = Path(os.environ["FLOW_ROOT"]).resolve() if os.getenv("FLOW_ROOT") else None
CLI = os.environ["FLOW_CLI"]
PAN = os.environ.get("FLOW_DAV_ORIGIN", "").rstrip("/")
DAV_USER = os.environ.get("FLOW_DAV_USER", "")
DAV_FOLDER = os.environ.get("FLOW_DAV_FOLDER", "NovoExpress").strip("/")
if PAN:
    origin = urlsplit(PAN)
    if (origin.scheme != "https" or not origin.hostname or origin.username is not None
            or origin.path or origin.query or origin.fragment or not DAV_USER):
        raise ValueError("Set an HTTPS origin and a DAV user")
    if any(part in ("", ".", "..") or "\\" in part
           for part in [DAV_USER, *DAV_FOLDER.split("/")]) or "/" in DAV_USER:
        raise ValueError("Invalid DAV path")
DAV = f"/remote.php/dav/files/{DAV_USER}/{DAV_FOLDER}/"
CACHE = STATE / "cache"
CACHE.mkdir(mode=0o700, parents=True, exist_ok=True)
LIMIT = 12 * 1024**3
FCS_LIMIT = 500 * 1024**2
EXT = (".ncf", ".fcs")
AUTH = STATE / "nextcloud.json"


def accept_connection(auth):
    # Nextcloud may return the account email as loginName. Resolve its immutable
    # DAV user id using the authenticated account endpoint, never the display name.
    if not PAN or auth["server"].rstrip("/") != PAN or not auth["appPassword"]:
        raise ValueError("Unexpected Nextcloud origin")
    with requests.get(
        PAN + "/ocs/v2.php/cloud/user?format=json",
        auth=(auth["loginName"], auth["appPassword"]),
        headers={"OCS-APIRequest": "true"},
        allow_redirects=False,
        timeout=12,
    ) as reply:
        if reply.status_code != 200 or reply.json()["ocs"]["data"]["id"] != DAV_USER:
            raise ValueError("Unexpected Nextcloud account")
    with tempfile.NamedTemporaryFile(mode="w", dir=STATE, delete=False) as temp:
        json.dump({**auth, "uid": DAV_USER}, temp)
    os.replace(temp.name, AUTH)


class SourceError(ValueError):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


class AuthorizationExpired(Exception):
    pass


def credentials():
    try:
        auth = json.loads(AUTH.read_text())
        if not PAN or auth["uid"] != DAV_USER or auth["server"].rstrip("/") != PAN:
            raise AuthorizationExpired()
        return auth["loginName"], auth["appPassword"]
    except (FileNotFoundError, ValueError, KeyError, TypeError, AttributeError):
        raise AuthorizationExpired() from None


def remote(path, method="GET", **kw):
    response = requests.request(
        method,
        PAN + quote(DAV + path),
        auth=credentials(),
        allow_redirects=False,
        timeout=(8, 100),
        **kw,
    )
    if response.status_code != (207 if method == "PROPFIND" else 200):
        response.close()
        if response.status_code == 401:
            raise AuthorizationExpired()
        if response.status_code in (404, 410, 412):
            raise SourceError("source_changed")
        raise SourceError("download_failed")
    return response


def validate(path):
    if (
        not path
        or any(x in ("", ".", "..") for x in path.split("/"))
        or "\\" in path
        or "\0" in path
    ):
        raise ValueError("Invalid source path")
    return path


def local(path):
    p = ROOT / validate(path)
    if p.resolve() != p or not p.is_file():
        raise ValueError("Unavailable local file")
    return p


def version(stat):
    return f"{stat.st_dev}-{stat.st_ino}-{stat.st_size}-{stat.st_mtime_ns}"


def catalogue():
    if ROOT:
        if not ROOT.is_dir():
            raise ValueError("Mount unavailable")
        for folder, subfolders, files in os.walk(
            ROOT, onerror=lambda e: (_ for _ in ()).throw(e)
        ):
            subfolders[:] = [x for x in subfolders if not x.startswith(".")]
            for file in files:
                if file.startswith(".") or not file.lower().endswith(EXT):
                    continue
                path = (Path(folder) / file).relative_to(ROOT).as_posix()
                stat = local(path).stat()
                yield path, stat.st_size, version(stat), "", str(int(stat.st_mtime))
        return
    stack = [""]
    seen = set()
    while stack:
        folder = stack.pop()
        if folder in seen or len(seen) > 5000:
            raise ValueError("Invalid folder tree")
        seen.add(folder)
        body = b'<d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:prop><d:resourcetype/><d:getcontentlength/><d:getlastmodified/><d:getetag/><oc:fileid/></d:prop></d:propfind>'
        with remote(
            folder,
            "PROPFIND",
            data=body,
            headers={"Depth": "1", "Content-Type": "application/xml"},
        ) as response:
            tree = ElementTree.fromstring(response.content)
        for row in tree.findall("{DAV:}response"):
            href = unquote(urlsplit(row.findtext("{DAV:}href", "")).path)
            if href.rstrip("/") == (DAV + folder).rstrip("/"):
                continue
            if not href.startswith(DAV + folder):
                raise ValueError("Unexpected DAV path")
            path = validate(href[len(DAV) :].rstrip("/"))
            if "/" in path[len(folder) :] or path.split("/")[-1].startswith("."):
                continue
            if row.find(".//{DAV:}collection") is not None:
                stack.append(path + "/")
            elif path.lower().endswith(EXT):
                etag = row.findtext(".//{DAV:}getetag")
                if not etag:
                    raise ValueError("Missing DAV version")
                yield (
                    path,
                    int(row.findtext(".//{DAV:}getcontentlength")),
                    etag,
                    row.findtext(".//{http://owncloud.org/ns}fileid", ""),
                    row.findtext(".//{DAV:}getlastmodified", ""),
                )


def same_version(response, file):
    # The AIO direct endpoint emits unquoted ETags, unlike PROPFIND.
    actual = response.headers.get("ETag", "")
    expected = file["version"]
    return bool(actual) and actual.removeprefix('"').removesuffix(
        '"'
    ) == expected.removeprefix('"').removesuffix('"')


def download(file):
    # Optional LAN acceleration. Only a short-lived direct-download URL travels
    # over the private subnet. DAV credentials always stay on verified HTTPS.
    direct_origin = os.getenv("FLOW_DIRECT_ORIGIN", "").rstrip("/")
    if direct_origin and os.getenv("FLOW_LAN") == "1" and file["remote_id"].isdigit():
        try:
            with requests.post(
                PAN + "/ocs/v2.php/apps/dav/api/v1/direct?format=json",
                headers={"OCS-APIRequest": "true"},
                data={"fileId": file["remote_id"]},
                auth=credentials(),
                timeout=12,
                allow_redirects=False,
            ) as reply:
                link = urlsplit(reply.json()["ocs"]["data"]["url"])
            if link.scheme == "https" and link.netloc == urlsplit(PAN).netloc and link.path.startswith(
                "/remote.php/direct/"
            ):
                with requests.Session() as lan:
                    lan.trust_env = False
                    result = lan.get(
                        direct_origin + link.path,
                        headers={
                            "Host": urlsplit(PAN).netloc,
                        },
                        stream=True,
                        timeout=(5, 80),
                        allow_redirects=False,
                    )
                    if result.status_code == 200 and same_version(result, file):
                        return result
                    result.close()
        except (requests.RequestException, KeyError, ValueError, TypeError):
            pass
    return remote(
        validate(file["path"]), stream=True, headers={"If-Match": file["version"]}
    )


def materialize(file, progress):
    target = CACHE / file["id"]
    if file["path"].lower().endswith(".fcs") and file["size"] > FCS_LIMIT:
        raise SourceError("fcs_too_large")
    if not 0 < file["size"] <= LIMIT:
        raise SourceError("invalid_size")
    if target.exists() and file["digest"]:
        # A same-size replacement must never publish another sample's metadata
        # under the original digest. Only this evictable copy can be replaced.
        if not target.is_symlink() and target.stat().st_size == file["size"]:
            with target.open("rb") as fp:
                if hashlib.file_digest(fp, "sha256").hexdigest() == file["digest"]:
                    os.utime(target, None)
                    return target, file["digest"]
        target.unlink()
        if not file["online"]:
            raise SourceError("integrity_failed")
    if not file["online"]:
        raise SourceError("source_changed")
    # Evict only rebuildable source cache. Analysis snapshots live separately.
    cached = sorted(
        (p for p in CACHE.iterdir() if len(p.name) == 64),
        key=lambda p: p.stat().st_mtime,
    )
    used = sum(p.stat().st_size for p in cached)
    while cached and (
        used + file["size"] > 24 * 1024**3
        or shutil.disk_usage(STATE).free < file["size"] + 8 * 1024**3
    ):
        p = cached.pop(0)
        used -= p.stat().st_size
        p.unlink()
    if shutil.disk_usage(STATE).free < file["size"] + 8 * 1024**3:
        raise SourceError("low_space")
    h = hashlib.sha256()
    with tempfile.NamedTemporaryFile(dir=CACHE, delete_on_close=False) as tmp:
        if ROOT:
            src = local(file["path"])
            if version(src.stat()) != file["version"]:
                raise SourceError("source_changed")
            if any(Path(str(src) + s).exists() for s in ("-wal", "-journal")):
                raise SourceError("source_changed")
            stream = src.open("rb")
        else:
            stream = download(file)
        with stream:
            if not ROOT and not same_version(stream, file):
                raise SourceError("source_changed")
            for block in (
                iter(lambda: stream.read(1024**2), b"")
                if ROOT
                else stream.iter_content(1024**2)
            ):
                h.update(block)
                tmp.write(block)
                if tmp.tell() > file["size"]:
                    raise SourceError("integrity_failed")
                progress(tmp.tell())
        if tmp.tell() != file["size"] or (
            ROOT and version(src.stat()) != file["version"]
        ):
            raise SourceError("integrity_failed")
        if file["digest"] and h.hexdigest() != file["digest"]:
            raise SourceError("integrity_failed")
        tmp.close()
        os.replace(tmp.name, target)
    return target, h.hexdigest()


class InventoryError(SourceError):
    """Public category only. CLI diagnostics can contain arbitrary TEXT fields."""


def inventory_failure(kind, diagnostic):
    # Match known flow-project diagnostics locally. Never send or log stderr.
    if kind != "fcs" or not diagnostic.startswith(b"flow-project: "):
        return "inventory_failed"
    reason = diagnostic.removeprefix(b"flow-project: ")
    if reason.startswith((
        b"Only list mode", b"Unsupported ", b"Mixed DATA types", b"Legacy $UNICODE",
    )):
        return "fcs_unsupported"
    if reason.startswith((
        b"Invalid, overlapping or truncated DATA", b"Invalid empty DATA",
        b"HEADER/TEXT disagreement", b"DATA size overflow",
    )):
        return "fcs_data"
    if reason.startswith((
        b"Only ASCII/UTF-8", b"Missing FCS keyword", b"Duplicate TEXT", b"TEXT ",
        b"Invalid or oversized TEXT", b"Empty TEXT", b"Invalid parameter range",
        b"Integer range exceeds", b"Invalid TEXT interval",
    )):
        return "fcs_text"
    if reason.startswith((
        b"FCS header", b"Expected FCS", b"Non-ASCII FCS", b"Invalid nonnegative integer",
    )):
        return "fcs_invalid"
    return "inventory_failed"


def inventory(file, path):
    kind = file["path"].rsplit(".", 1)[1].lower()
    try:
        data = subprocess.run(
            [CLI, "web-inventory", str(path), kind],
            capture_output=True,
            timeout=180,
            check=True,
        )
    except subprocess.TimeoutExpired:
        raise InventoryError("inventory_timeout") from None
    except OSError:
        raise InventoryError("inventory_unavailable") from None
    except subprocess.CalledProcessError as exc:
        raise InventoryError(inventory_failure(kind, exc.stderr or b"")) from None
    except subprocess.SubprocessError:
        raise InventoryError("inventory_failed") from None
    try:
        samples = json.loads(data.stdout)
    except (ValueError, RecursionError):
        raise InventoryError("inventory_failed") from None
    if not isinstance(samples, list) or not samples or not all(isinstance(s, dict) for s in samples):
        raise InventoryError("inventory_failed")
    if kind == "fcs":
        # The CLI indexes source descriptors without decoding events. Enforce
        # the browser Dataset limits here, before declaring the sample ready.
        row = samples[0]
        channels, labels, events = row.get("channels"), row.get("labels"), row.get("events")
        if (len(samples) != 1 or row.get("id") != "fcs" or row.get("error")
                or type(events) is not int or events < 0
                or not isinstance(channels, list) or not channels
                or not isinstance(labels, list) or len(labels) != len(channels)
                or not all(isinstance(c, str) for c in channels + labels)):
            raise InventoryError("inventory_failed")
        if any(not c.strip() for c in channels) or any(len(c.encode()) > 4096 for c in channels + labels):
            raise InventoryError("fcs_text")
        if len(channels) > 1024 or events * len(channels) > 100_000_000:
            raise InventoryError("fcs_too_large")
    return samples
