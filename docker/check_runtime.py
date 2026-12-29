"""Reject an incompatible frontend or a mismatched engine before accepting writes."""
import hashlib
import json
import os
import re
from pathlib import Path


def require(condition):
    if not condition:
        raise SystemExit("CytoGlint runtime check failed. Check the image and engine versions.")


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


server = Path(__file__).resolve().parent
dist = Path(os.environ["FLOW_DIST"])
api = (server / "app.py").read_text()
protocol = re.search(r'app.config\["FLOW_CLIENT_VERSION"\]\s*=\s*"([\w.-]+)"', api)
require(protocol and "X-Flow-Client" in api and "client_version" in api)
entry = re.search(r'src="/assets/(index-[\w-]+\.js)"', (dist / "index.html").read_text())
require(entry)
bundle = (dist / "assets" / entry[1]).read_bytes()
require(protocol[1].encode() in bundle)
require(b"flowforge-web-002" in bundle and "flowforge-web-002" in (server / "compute-engine.mjs").read_text())
engine = server / "gate-engine"
pins = json.loads((engine / "checksums.json").read_bytes())
require(digest(engine / "flow_core_bg.wasm") == pins["wasm"])
require(digest(engine / "flow_core.js") == pins["js"])
browser, = (dist / "wasm").glob("*/flow_core_bg.wasm")
version = browser.parent.name
require(re.fullmatch("[0-9a-f]{12}", version) and digest(browser).startswith(version))
require((browser.parent / "flow_core.js").is_file())
require(any(version.encode() in worker.read_bytes() for worker in (dist / "assets").glob("engine.worker-*.js")))
