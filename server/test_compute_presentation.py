"""Single-well storage and transport, using a disposable database and synthetic data.

Run with Python's unittest from server/ and a Node runtime with --permission.
No network listener, real accounts, or instrument files are required.
"""

import gzip
import hashlib
import json
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SERVER = Path(__file__).resolve().parent
NODE = shutil.which("node")
BASE = "http://127.0.0.1:9118"
HEADERS = {"Origin": BASE, "X-FlowForge": "1"}
PREFIX = b'{"flowforge_presentation":'
LIMIT = 1024**2


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


@unittest.skipUnless(NODE, "Requires Node with --permission and the server engine")
class ComputeFixture(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        state = Path(tmp.name)
        (state / "account.json").write_text("{}")
        env = patch.dict(
            os.environ,
            FLOW_COMPUTE_NODE=NODE,
            FLOW_SYNC="0",
            FLOW_PORT="9118",
            FLOW_STATE=str(state),
            FLOW_ROOT=str(state),
            FLOW_DIST=str(state),
            FLOW_CLI=str(state / "unused"),
        )
        env.start()
        cls.addClassCleanup(env.stop)
        # test_app may already have initialized these modules with its own
        # state and without a compute pool. Keep the two fixtures independent.
        modules = patch.dict(sys.modules)
        modules.start()
        cls.addClassCleanup(modules.stop)
        for name in ("source", "app"):
            sys.modules.pop(name, None)
        import app

        cls.app = app
        cls.addClassCleanup(app.compute.shutdown)
        cls.project = subprocess.check_output(
            [
                NODE,
                "--input-type=module",
                "-e",
                """
                import init, {Analyzer} from "./gate-engine/flow_core.js";
                import {readFileSync} from "node:fs";
                await init({module_or_path:readFileSync("./gate-engine/flow_core_bg.wasm")});
                const engine = new Analyzer();
                engine.import_fcs("mock.fcs",readFileSync("../fixtures/mock-paired.fcs"));
                process.stdout.write(engine.export_project());
                engine.free();
            """,
            ],
            cwd=SERVER,
            timeout=30,
        )
        # Only the offline NCF catalogue lookup is simulated. All revision
        # checks, gzip, hashes, IPC, WASM imports and exports are real.
        key = "a" * 64
        stub = b"synthetic catalogue"
        sha = hashlib.sha256(stub).hexdigest()
        (app.CACHE / key).write_bytes(stub)
        cls.binding = {"key": key, "sd": "7", "sha": sha}
        samples = [
            {"id": sd, "name": "Mock", "events": 512, "channels": ["A"], "plots": [{}]}
            for sd in ("7", "8")
        ]
        with app.database() as db:
            db.execute(
                "INSERT INTO files(id,path,digest,samples,size) VALUES (?,?,?,?,?)",
                (key, "mock.ncf", sha, json.dumps(samples), len(stub)),
            )
        snapshot = patch.object(
            app.ncf_hosted, "snapshot", return_value=compact({"sha": sha, "samples": samples})
        )
        snapshot.start()
        cls.addClassCleanup(snapshot.stop)

    def client(self):
        token = secrets.token_hex()
        with self.app.database() as db:
            db.execute(
                "INSERT INTO logins VALUES (?,?)",
                (self.app.digest(token), self.app.now() + 600),
            )
        client = self.app.app.test_client()
        client.environ_base["HTTP_X_FLOW_CLIENT"] = "ff174-r1"
        client.set_cookie("ff-local", token, domain="127.0.0.1")
        self.addCleanup(self.app.compute.logout, self.app.digest(token))
        return client

    def seed(self, raw, *, trusted=True):
        key = secrets.token_hex(16)
        packed = gzip.compress(raw)
        (self.app.PROJECTS / (key + ".part")).write_bytes(packed)
        meta = {
            "name": "Fixture",
            "sources": [{"id": self.binding["key"], "sha": self.binding["sha"], "sample": "7"}],
            "size": len(packed),
            "sha": hashlib.sha256(packed).hexdigest(),
        }
        with self.app.app.app_context():
            self.app.commit_project(key, meta, server_well=trusted)
        return key

    def post(self, route, data, *, client=None, headers=None):
        return (client or self.browser).post(
            "/api/compute/" + route,
            base_url=BASE,
            headers={**HEADERS, **(headers or {})},
            content_type="application/json",
            data=compact(data),
            buffered=True,
        )

    def setUp(self):
        self.browser = self.client()
        self.legacy = self.seed(self.project)
        res = self.post("open", dict(self.binding, revision=self.legacy))
        self.assertEqual(res.status_code, 200)
        self.assertNotIn("flowforge_presentation", res.json)
        self.original = res.json
        self.sid = res.headers["X-Flow-Session"]

    def run_command(self, seq, command, *, sid=None, headers=None, **payload):
        body = {"sid": sid or self.sid, "seq": seq, "command": command, "payload": payload}
        return self.post("run", body, headers=headers)


class PresentationTests(ComputeFixture):
    def test_stage_remote_autosave_binds_the_well_and_reuses_unchanged_events(self):
        binding = {"id": self.binding["key"], "sha": self.binding["sha"], "sample": "7"}
        denied = self.run_command(1, "stage_draft", binding=dict(binding, sample="8"))
        self.assertEqual(denied.status_code, 409)
        self.assertEqual(denied.headers.get("X-Flow-Sequence"), "1")
        self.assertFalse(list(self.app.PROJECTS.glob("*.part")))
        first = self.run_command(2, "stage_draft", binding=binding)
        self.assertEqual(first.status_code, 200)
        item = first.json
        self.assertEqual(item["source"], binding)
        path = self.app.PROJECTS / (item["id"] + ".part")
        self.addCleanup(path.unlink, missing_ok=True)
        self.assertEqual(path.stat().st_size, item["size"])
        self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), item["sha"])
        self.assertEqual(json.loads(item["text"])["format"], "flowforge-project")
        again = self.run_command(3, "stage_draft", binding=binding, previous=item["sha"])
        self.assertEqual(again.status_code, 200)
        self.assertNotIn("id", again.json)
        self.assertEqual(again.json["sha"], item["sha"])
        self.assertEqual(list(self.app.PROJECTS.glob("*.part")), [path])
        import spaces
        with patch.object(spaces, "check_quota", side_effect=spaces.InsufficientStorage("quota")):
            failed = self.run_command(4, "stage_draft", binding=binding)
            self.assertEqual(failed.status_code, 507)
            self.assertEqual(failed.headers.get("X-Flow-Sequence"), "4")
        self.assertEqual(list(self.app.PROJECTS.glob("*.part")), [path])
        self.assertEqual(self.run_command(5, "export_project").status_code, 200)

    def test_event_frame_round_trip_preserves_all_word_bits_and_legacy_export(self):
        presentation = {"version": 1, "title": 'A2 · 试验 } " 🧪'}
        before = self.run_command(1, "export_project").data
        result = self.run_command(2, "export_draft", presentation=presentation)
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.mimetype, "application/octet-stream")
        data = result.data
        self.assertEqual(data[-8:], b"FFREV001")
        length = int.from_bytes(data[-12:-8], "little")
        start = len(data) - length - 12
        self.assertGreater(start, 0)
        self.assertEqual(start % 4, 0)
        meta = json.loads(data[start:-12])
        self.assertEqual(meta["flowforge_presentation"], presentation)
        self.assertEqual(meta["format"], "flowforge-web-002")
        self.assertEqual(meta["session"]["samples"][0]["original"]["column_bits"]["offset"], 0)
        restored = self.post("open", dict(self.binding, revision=self.seed(data)))
        self.assertEqual(restored.status_code, 200)
        self.assertEqual(restored.json["flowforge_presentation"], presentation)
        for field in ("active_id", "statistics", "plot_views", "samples"):
            self.assertEqual(restored.json[field], self.original[field])
        sid = restored.headers["X-Flow-Session"]
        self.assertEqual(self.run_command(1, "export_project", sid=sid).data, before)
        self.assertFalse(list(self.app.PROJECTS.glob("*.part")))

    def test_event_frame_rejects_unbound_bytes_and_inconsistent_lengths(self):
        data = self.run_command(1, "export_draft").data
        for frame in (b"xxxx" + data, data[4:], data[:-12] + b"\xff"*4 + data[-8:]):
            response = self.post("open", dict(self.binding, revision=self.seed(frame)))
            self.assertEqual(response.status_code, 422)
        self.assertEqual(self.run_command(2, "export_project").status_code, 200)

    def test_round_trip_preserves_engine_bytes_and_bound_source(self):
        plain = self.run_command(1, "export_project")
        self.assertTrue(plain.data.startswith(b'{"format":"flowforge-web-002",'))
        value = {
            "version": 1,
            "name": '视图 } , "format": {\\"} 🧪',
            "nested": [
                {"ratio": 0.12345678901234567, "elapsed_ms": 0, "items": [1, None, False]}
            ],
            "indices": {"flow_rows_v2": 5},
            "points": None,
            "path": "ignored",
        }
        hostile = self.app.PROJECTS / "not-a-server-path"
        payload = {"presentation": value, "path": str(hostile), "source": {}, "op": "restore"}
        packed = self.run_command(
            2, "export_project", headers={"Accept-Encoding": "gzip"}, **payload
        )
        self.assertEqual(packed.headers["Content-Encoding"], "gzip")
        raw = gzip.decompress(packed.data)
        self.assertTrue(raw.startswith(PREFIX))
        self.assertEqual(json.loads(raw)["flowforge_presentation"], value)
        self.assertTrue(raw.endswith(b"," + plain.data[1:]))
        saved = self.run_command(3, "save_well", name="Saved", **payload)
        self.assertEqual(saved.status_code, 200)
        self.assertFalse(hostile.exists())
        archive = self.app.PROJECTS / saved.json["id"]
        self.assertEqual(gzip.decompress(archive.read_bytes()), raw)
        self.assertFalse(list(self.app.PROJECTS.glob("*.part")))
        restored = self.post(
            "open",
            dict(self.binding, revision=saved.json["id"]),
            headers={"X-Flow-Drawings": "v2", "Accept-Encoding": "gzip"},
        )
        self.assertEqual(restored.status_code, 200)
        workspace = json.loads(gzip.decompress(restored.data))
        self.assertEqual(workspace.pop("flowforge_presentation"), value)
        for field in ("active_id", "statistics", "plot_views", "samples"):
            self.assertEqual(workspace[field], self.original[field])
        sid = restored.headers["X-Flow-Session"]
        self.assertEqual(self.run_command(1, "export_project", sid=sid).data, plain.data)
        edit = self.run_command(
            2, "rename_sample", sid=sid, sample_id=workspace["active_id"], name="New"
        )
        self.assertEqual(edit.status_code, 200)
        self.assertNotIn(b'"flowforge_presentation":', edit.data)

    def test_low_space_returns_json_and_retry_keeps_the_same_sequence(self):
        before = set(self.app.PROJECTS.iterdir())
        with patch("shutil.disk_usage") as disk:
            disk.return_value.free = 5 * 1024**3 - 1
            replies = [
                self.run_command(1, "save_well", name="Uncommitted"),
                self.run_command(1, "export_project"),
                self.browser.post("/api/uploads", base_url=BASE, headers=HEADERS),
                self.browser.post(
                    "/api/uploads/" + "1" * 32 + "/0",
                    base_url=BASE,
                    headers=HEADERS,
                    data=b"abc",
                ),
            ]
            for response in replies:
                self.assertEqual(response.status_code, 507)
                self.assertEqual(response.json, {"error": "Insufficient space on the server."})
                self.assertNotIn("X-Flow-Sequence", response.headers)
            self.assertEqual(set(self.app.PROJECTS.iterdir()), before)
            disk.return_value.free = 5 * 1024**3
            saved = self.run_command(1, "save_well", name="Retry")
            self.assertEqual(saved.status_code, 200)
            self.assertEqual(saved.headers["X-Flow-Sequence"], "1")

    def test_byte_limit_rejections_do_not_consume_sequence_or_stage_files(self):
        data = {"version": 1, "pad": "热图"}
        data["pad"] += "a" * (LIMIT - len(compact(data)))
        self.assertEqual(len(compact(data)), LIMIT)
        invalid = [
            None,
            [],
            1,
            {},
            {"version": True},
            {"version": 2},
            {"version": 1, "x": float("nan")},
        ]
        for command in ("save_well", "export_project"):
            for value in invalid + [dict(data, pad=data["pad"] + "a")]:
                res = self.run_command(1, command, name="Uncommitted", presentation=value)
                self.assertEqual(res.status_code, 413 if value not in invalid else 400)
                self.assertNotIn("X-Flow-Sequence", res.headers)
        self.assertFalse(list(self.app.PROJECTS.glob("*.part")))
        saved = self.run_command(1, "save_well", name="Exact", presentation=data)
        self.assertEqual(saved.status_code, 200)
        restored = self.post(
            "open",
            dict(self.binding, revision=saved.json["id"]),
            headers={"X-Flow-Drawings": "v1"},
        )
        self.assertEqual(restored.status_code, 200)
        self.assertTrue(restored.json["flowforge_presentation"] == data)

    def test_numeric_encoding_and_nesting_match_browser(self):
        # JSON.stringify(1e-7) is one byte shorter than json.dumps(1e-7).
        data = {"version": 1, "pad": "热图" * 120000, "x": 1e-7}
        data["pad"] += "a" * (LIMIT - len(compact(data)) + 1)
        exact = self.run_command(1, "export_project", presentation=data)
        self.assertEqual(exact.status_code, 200)
        self.assertEqual(exact.data.index(b',"format":') - len(PREFIX), LIMIT)
        data["pad"] += "a"
        larger = self.run_command(2, "export_project", presentation=data)
        self.assertEqual(larger.status_code, 413)
        self.assertEqual(larger.headers["X-Flow-Sequence"], "2")
        nested = []
        for _ in range(62):
            nested = [nested]
        valid = self.run_command(3, "export_project", presentation={"version": 1, "x": nested})
        self.assertEqual(valid.status_code, 200)
        bad = self.run_command(4, "export_project", presentation={"version": 1, "x": [nested]})
        self.assertEqual(bad.status_code, 422)
        self.assertFalse(list(self.app.PROJECTS.glob("*.part")))

    def test_multichunk_export_keeps_legacy_project_bytes(self):
        fixture = json.loads(self.project)
        fixture["session"]["samples"][0]["original"]["metadata"]["COMMENT"] = "样本" * 360000
        key = self.seed(compact(fixture))
        opened = self.post("open", dict(self.binding, revision=key))
        self.assertEqual(opened.status_code, 200)
        sid = opened.headers["X-Flow-Session"]
        plain = self.run_command(1, "export_project", sid=sid).data
        self.assertGreater(len(plain), 2 * LIMIT)
        header = {"version": 1, "label": "Test"}
        out = self.run_command(2, "export_project", sid=sid, presentation=header)
        self.assertTrue(out.data.endswith(b"," + plain[1:]))
        saved = self.run_command(3, "save_well", sid=sid, name="Unmodified")
        self.assertEqual(saved.status_code, 200)
        original = gzip.decompress((self.app.PROJECTS / saved.json["id"]).read_bytes())
        self.assertTrue(original == plain)

    def test_guards_and_revision_validation(self):
        save = {
            "sid": self.sid,
            "seq": 1,
            "command": "save_well",
            "payload": {"name": "Test", "presentation": {"version": 1}},
        }
        self.assertEqual(
            self.post("run", save, client=self.app.app.test_client()).status_code, 401
        )
        self.assertEqual(self.post("run", save, client=self.client()).status_code, 410)
        self.assertEqual(
            self.post("open", dict(self.binding, revision="../file")).status_code, 400
        )
        self.assertEqual(
            self.post("open", dict(self.binding, revision=self.legacy, sd="8")).status_code, 409
        )
        untrusted = self.seed(self.project, trusted=False)
        self.assertEqual(
            self.post("open", dict(self.binding, revision=untrusted)).status_code, 409
        )
        with self.app.database() as db:
            db.execute("UPDATE revisions SET sha=? WHERE id=?", ("0" * 64, self.legacy))
        self.assertEqual(
            self.post("open", dict(self.binding, revision=self.legacy)).status_code, 422
        )
        self.assertEqual(self.post("run", save).status_code, 200)

    def test_bad_prefix_rejected_before_engine_import(self):
        bad = (
            b"null",
            b'{"version":2}',
            b'{"version":1,"x":' + b"[" * 64 + b"]" * 64 + b"}",
            b'{"version":1,"x":"' + b"x" * LIMIT + b'"}',
            b'{"version":1',
        )
        for text in bad:
            key = self.seed(PREFIX + text + b"," + self.project[1:])
            res = self.post("open", dict(self.binding, revision=key))
            self.assertEqual(res.status_code, 422)
            self.assertNotIn("X-Flow-Session", res.headers)


if __name__ == "__main__":
    unittest.main()
