"""Exercise a disposable Compose project on loopback using only synthetic inputs."""

import argparse
import hashlib
import http.client
import json
import os
from pathlib import Path
import runpy
import secrets
import socket
import subprocess
import tempfile
from urllib.parse import urlencode


ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", help="Use a previously built local image without rebuilding")
    image = parser.parse_args().image
    if not __debug__:
        raise RuntimeError("Run this test without Python optimization so assertions are active.")
    project = "cytoglint-test-" + secrets.token_hex(6)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    origin = f"http://127.0.0.1:{port}"

    def compose(*args, **kwargs):
        return subprocess.run(
            ["docker", "compose", "--env-file", os.devnull, "-f", "compose.yaml", "-p", project, *args],
            cwd=ROOT,
            env=dict(os.environ, CYTOGLINT_PORT=str(port), FLOW_PUBLIC_HOST=""),
            check=True,
            **kwargs,
        )

    def account(action, user):
        password = secrets.token_urlsafe(24)
        compose("run", "--no-deps", "--rm", "-T", "web", action, user,
                input=(password + "\n").encode() * 2)
        return {"username": user, "password": password}

    headers = {"Origin": origin, "X-FlowForge": "1", "X-Flow-Client": "ff174-r1"}

    def request(path, data=None, status=200):
        client = http.client.HTTPConnection("127.0.0.1", port, timeout=90)
        try:
            extra = {}
            if isinstance(data, dict):
                if path == "/login":
                    extra["Content-Type"] = "application/x-www-form-urlencoded"
                    data = urlencode(data)
                else:
                    extra["Content-Type"] = "application/json"
                    data = json.dumps(data)
            client.request("GET" if data is None else "POST", path, data, headers | extra)
            reply = client.getresponse()
            assert reply.status == status, (path, reply.status)
            if path == "/login":
                headers["Cookie"] = reply.getheader("Set-Cookie").split(";")[0]
            body = reply.read()
            if path == "/api/compute/open":
                sid = reply.getheader("X-Flow-Session")
                assert sid
                request("/api/compute/close", {"sid": sid})
            return json.loads(body) if reply.headers.get_content_type() == "application/json" else body
        finally:
            client.close()

    def upload(name, data):
        meta = {"name": name, "size": len(data)}
        token = request("/api/space/uploads", meta)["id"]
        request(f"/api/space/uploads/{token}/0", data)
        return request(f"/api/space/finish/{token}", meta)["id"]

    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "synthetic.ncf"
        runpy.run_path(str(ROOT / "scripts/synthetic-hosted-ncf.py"))["create"](path)
        source = path.read_bytes()
    sha = hashlib.sha256(source).hexdigest()
    if image:
        subprocess.run(["docker", "image", "tag", image, f"{project}-web:latest"], check=True)
    else:
        compose("build", "web")
    try:
        owner = account("init", "owner")
        member = account("add", "member")
        compose("up", "-d", "--wait", "--wait-timeout", "90")
        # Gunicorn can report a healthy HTTP listener even if its optional
        # control socket failed to start on the read-only root filesystem.
        logs = compose("logs", "--no-color", "web", capture_output=True).stdout
        assert b"Control server error" not in logs, "Gunicorn control socket failed"
        request("/api/library", status=401)
        request("/login", owner, 303)
        assert b"flow-service" in request("/")
        key = upload("synthetic.ncf", source)
        review = request(f"/api/ncf-analysis/{key}?sha={sha}")
        assert review["sha"] == sha and len(review["samples"]) == 2
        for sample in review["samples"]:
            assert sample["events"] == 4 and sample["spec"]["gates"][0]["name"] == "Low"
            assert sample["compensation"]
        workspace = request("/api/compute/open", {"key": key, "sha": sha, "sd": "1"})
        assert workspace["samples"][0]["events"] == 4
        fcs = request(f"/api/sample/{key}/1?sha={sha}")
        assert fcs.startswith(b"FCS3.")
        second = upload("synthetic.fcs", fcs)
        request("/api/logout", {})
        request("/login", member, 303)
        assert not request("/api/library")["files"]
        updated = account("passwd", "member")
        request("/api/library", status=401)
        request("/login", updated, 303)
        request("/api/logout", {})
        compose("down")
        compose("up", "-d", "--wait", "--wait-timeout", "90")
        request("/login", owner, 303)
        assert {item["id"] for item in request("/api/library")["files"]} == {key, second}
        assert request(f"/api/sample/{second}/fcs") == fcs
        assert request(f"/api/ncf-analysis/{key}?sha={sha}") == review
        print("PASS: accounts, isolation, NCF, server computation, FCS and volume persistence")
    finally:
        # This name is always generated above, never inherited from the caller.
        compose("down", "--volumes", "--rmi", "local")


if __name__ == "__main__":
    main()
