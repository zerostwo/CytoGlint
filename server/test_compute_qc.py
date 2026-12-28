"""Original-acquisition QC over the real Flask guard, process pool and WASM.

Only the NCF snapshot and CLI FCS output are synthetic. Never read a live well.
"""

import struct
from pathlib import Path
from unittest.mock import patch

from test_compute_presentation import ComputeFixture, compact


def web_sample(sd="7", sc="17", events=509, second="TiMe"):
    # Ten windows, with a longer final window. Its signal shift overlaps
    # a stopped clock. One separate event hits the detector limit.
    items = {
        "$TOT": str(events),
        "$PAR": "2",
        "$BYTEORD": "1,2,3,4",
        "$DATATYPE": "F",
        "$MODE": "L",
        "$NEXTDATA": "0",
        "$P1N": "A",
        "$P1S": "A|marker",
        "$P2N": second,
        "$P2S": second,
        "FLOWFORGE_NCF_SC": sc,
        "FLOWFORGE_NCF_SD": sd,
    }
    for i in (1, 2):
        items.update({f"$P{i}R": "1000", f"$P{i}B": "32", f"$P{i}E": "0,0"})
    text = (
        "|"
        + "|".join(
            value.replace("|", "||") for pair in sorted(items.items()) for value in pair
        )
        + "|"
    ).encode()
    data = b"".join(
        struct.pack(
            "<ff",
            1000 if i == 20 else 999 if i >= 450 else 15,
            min(i, 449) if second == "TiMe" else 20,
        )
        for i in range(events)
    )
    start = 58 + len(text)
    offsets = (58, start - 1, start, start + len(data) - 1, 0, 0)
    return b"FCS3.1    " + b"".join(b"%8d" % x for x in offsets) + text + data


class QcPreviewTests(ComputeFixture):
    def setUp(self):
        super().setUp()
        self.tube = {
            "id": "7",
            "sc": "17",
            "events": 509,
            "name": "Test",
            "channels": ["A", "TiMe"],
            "plots": [],
        }
        self.snap = {"sha": self.binding["sha"], "samples": [self.tube]}
        self.enterContext(
            patch.object(
                self.app.ncf_hosted,
                "snapshot",
                side_effect=lambda *_: compact(self.snap),
            )
        )
        self.wire = web_sample()
        self.path = self.app.CACHE / self.binding["key"]

        def decode(command, *, stdout, **kwargs):
            self.assertEqual(command, [self.app.CLI, "web-sample", str(self.path), "7"])
            stdout.write(self.wire)
            stdout.flush()

        self.decode = self.enterContext(patch("subprocess.run", side_effect=decode))

    def preview(self, **options):
        result = self.post(
            "qc-preview", self.binding, headers={"X-Flow-Drawings": "v2"}, **options
        )
        self.assertNotIn("X-Flow-Session", result.headers)
        self.assertNotIn("X-Flow-Sequence", result.headers)
        self.assertFalse(list(self.app.PROJECTS.parent.glob("analysis-*.fcs")))
        return result

    def test_only_summary_on_original_source_and_no_change_to_open_analysis(self):
        before = self.run_command(1, "export_project").data
        saved = set(self.app.PROJECTS.iterdir())
        pool = self.app.compute
        with patch.object(pool, "open", wraps=pool.open) as opened:
            result = self.preview()
        self.assertEqual(result.status_code, 200, result.data)
        _, argv, rpc = opened.call_args.args
        self.assertEqual(set(rpc), {"op", "source", "path", "channels", "events", "sc"})
        self.assertFalse(any(arg.startswith("--allow-fs-write") for arg in argv))
        self.assertNotIn(f"--allow-fs-read={self.app.PROJECTS}", argv)
        self.assertFalse(Path(rpc["path"]).exists())
        self.assertEqual(
            result.json,
            {
                "source": {
                    "id": self.binding["key"],
                    "sha": self.binding["sha"],
                    "sample": "7",
                },
                "summary": {
                    "method": "smartqc-window-v1",
                    "events": 509,
                    "good": 449,
                    "flagged": 60,
                    "reasons": [0, 1, 59, 59],
                    "windows": 10,
                    "rateWindows": 1,
                    "options": {
                        "channels": [0],
                        "time": 1,
                        "window": 50,
                        "threshold": 6,
                    },
                    "channels": [
                        {"name": "A", "label": "A|marker", "range": 1000},
                        {"name": "TiMe", "label": "TiMe", "range": 1000},
                    ],
                    "signals": [{"index": 0, "flagged": 1}],
                },
            },
        )
        self.tube["channels"][1] = "B"
        self.wire = web_sample(second="B")
        summary = self.preview().json["summary"]
        self.assertIsNone(summary["rateWindows"])
        self.assertIsNone(summary["options"]["time"])
        self.assertEqual(summary["reasons"], [0, 1, 59, 0])
        self.assertEqual(
            summary["signals"], [{"index": 0, "flagged": 1}, {"index": 1, "flagged": 0}]
        )
        self.assertEqual(set(pool._sessions), {self.sid})
        self.assertEqual(self.run_command(2, "export_project").data, before)
        self.assertEqual(set(self.app.PROJECTS.iterdir()), saved)

    def test_login_request_and_source_guards(self):
        anonymous = self.app.app.test_client()
        self.assertEqual(self.preview(client=anonymous).status_code, 401)
        for values, status in [
            ({"revision": self.legacy}, 400),
            ({"sd": 7}, 400),
            ({"sd": "../7"}, 400),
            ({"sid": self.sid}, 400),
            ({"input": {}}, 400),
            ({"sha": "a" * 64}, 409),
            ({"key": "b" * 64}, 404),
            ({"sd": "9"}, 422),
        ]:
            with self.subTest(values=values):
                result = self.post("qc-preview", dict(self.binding, **values))
                self.assertEqual(result.status_code, status)
        self.tube["events"] = 399
        self.assertEqual(self.preview().status_code, 422)
        self.tube["events"] = 100_000_000
        self.assertEqual(self.preview().status_code, 413)
        self.decode.assert_not_called()

    def test_wrong_output_rejected_and_pool_released(self):
        for changed in [{"sd": "8"}, {"sc": "2"}, {"events": 510}, {"second": "Wrong"}]:
            with self.subTest(changed=changed):
                self.wire = web_sample(**changed)
                self.assertEqual(self.preview().status_code, 422)
                self.assertEqual(set(self.app.compute._sessions), {self.sid})
        self.assertEqual(self.run_command(1, "export_project").status_code, 200)

    def test_capacity_does_not_replace_active_well(self):
        with patch.object(self.app.compute, "limit", 1):
            self.assertEqual(self.preview().status_code, 429)
        self.assertEqual(set(self.app.compute._sessions), {self.sid})
        self.assertEqual(self.run_command(1, "export_project").status_code, 200)

    def test_inconsistent_engine_report_is_never_returned(self):
        # Alter one field after the real WASM call, inside a disposable process.
        # The unmodified control verifies the same loader and permission flags.
        pool = self.app.compute
        original = pool.open

        def inject(owner, argv, message):
            loader = """
                import {pathToFileURL} from 'node:url';
                const {Analyzer} = await import(pathToFileURL(process.argv[2] + '.js').href);
                const dispatch = Analyzer.prototype.dispatch_delta;
                Analyzer.prototype.dispatch_delta = function(...args) {
                    const report = JSON.parse(dispatch.apply(this, args));
                    /* change */
                    return JSON.stringify(report);
                };
                await import(pathToFileURL(process.argv[1]).href);
            """.replace("/* change */", change)
            argv[-3:-3] = ["--input-type=module", "--eval", loader]
            return original(owner, argv, message)

        with patch.object(pool, "open", side_effect=inject):
            for change in [
                "",
                "report.basis = 'working'",
                "report.input.channels = [1]",
                "report.windows.at(-1).end--",
                "report.reason_ranges[0][0] = -1",
                "report.reason_ranges.at(-1)[2] = 8",
                "report.reason_ranges.push(report.reason_ranges[0])",
                "report.reason_counts[3]++",
                "report.good++",
            ]:
                with self.subTest(change=change):
                    result = self.preview()
                    self.assertEqual(result.status_code, 422 if change else 200)
                    if change:
                        self.assertEqual(set(result.json), {"error"})
                    self.assertEqual(set(pool._sessions), {self.sid})

    def test_changed_source_or_expired_login_after_preview(self):
        pool = self.app.compute
        original = pool.open

        def change(*args):
            result = original(*args)
            self.path.touch()
            return result

        def expire(*args):
            result = original(*args)
            with self.app.database() as db:
                db.execute("DELETE FROM logins WHERE token=?", (args[0],))
            return result

        for action, status in [(change, 409), (expire, 401)]:
            with patch.object(pool, "open", side_effect=action):
                self.assertEqual(self.preview().status_code, status)
                self.assertEqual(set(pool._sessions), {self.sid})
