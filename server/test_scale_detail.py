"""Private synthetic A10 NCF. Exercise both upload-free open and bound restore."""
import hashlib
import json
import unittest
from unittest.mock import patch

from test_compute_presentation import ComputeFixture, SERVER, compact


class SourceFlags(ComputeFixture):
    def setUp(self):
        self.browser = self.client()
        raw = (SERVER.parent / "fixtures/ncf-models/ordinary-a10-saturation.ncf").read_bytes()
        digest = hashlib.sha256(raw).hexdigest()
        key = "e" * 64
        path = self.app.CACHE / key
        path.write_bytes(raw)
        self.binding = {"key": key, "sd": "91", "sha": digest}
        channels = ["BL1-H", "BL2-H", "Time"]
        plots = [
            dict(
                id="p10", name="Source", kind="scatter", population=None,
                ranges={"x": [0, 30], "y": [-10, 10]},
                settings=dict(x=0, y=1, max_points=200,
                              x_transform={"type": "linear"}, y_transform={"type": "linear"}),
            )
        ]
        tube = dict(id="91", sc="7", name="Mock", well="B2", events=3, channels=channels, plots=plots)
        tube["spec"] = dict(sd="91", sc="7", plate="Demo", well="B2", events=3,
                            channels=channels, plots=plots, gates=[],
                            compensation=dict(method="compensation", channels=[0, 1],
                                              matrix=[[1., 0.], [0., 1.]]))
        with self.app.database() as db:
            db.execute(
                "INSERT OR REPLACE INTO files(id,path,digest,samples,size) VALUES (?,?,?,?,?)",
                (key, "source.ncf", digest, json.dumps([tube]), len(raw)),
            )
        snapshot = patch.object(self.app.ncf_hosted, "snapshot",
                                return_value=compact({"sha": digest, "samples": [tube]}))
        snapshot.start()
        self.addCleanup(snapshot.stop)

    def opened(self, **opts):
        response = self.post("open", dict(self.binding, **opts))
        self.assertEqual(response.status_code, 200, response.data[:120])
        self.sid = response.headers["X-Flow-Session"]
        self.assertNotIn(b'acquisition_limits', response.data)
        self.active = response.json["active_id"]
        return response.json["plot_views"][0]["data"]["scale_detail"]

    def test_window_flags_follow_the_same_original_rows_in_both_grid_modes(self):
        self.opened()
        seq = 0

        def run(command, **payload):
            nonlocal seq
            seq += 1
            r = self.run_command(seq, command, **payload)
            self.assertEqual(r.status_code, 200, r.data[:160])
            return r.json

        before = run("export_project")
        for standalone in (True, False):
            source = dict(sample_id=self.active, plots_only=standalone)
            draft = run("open_bivariate_draft", **source)
            linear = {"type": "linear"}
            for count in [3, 2, 1]:
                response = run(
                    "preview_bivariate_draft", **source,
                    base=draft["base"], matrix=draft["matrix"],
                    mode="pre_editing" if standalone else "editing",
                    x_transform=linear, y_transform=linear,
                    max_events=count, diagonal_histograms=True,
                    panels=[{"x": 0, "y": 1}, {"x": 0, "y": 0}],
                    axis_views={"BL1-H": {"range": [0, 30], "transform": linear},
                                "BL2-H": {"range": [-10, 10], "transform": linear}},
                )
                self.assertEqual(response["population_total"], 3)
                self.assertEqual(response["preview_events"], count)
                for p in response["panels"]:
                    d = p["data"]["scale_detail"]
                    self.assertEqual(d["total"], count)
                    self.assertEqual(d["upper"], int(count >= 2))
                    self.assertEqual(d["saturated"], int(count == 3))
                    self.assertEqual(d["affected"], count - 1)
                    self.assertEqual(d["outside"], int(count >= 2))
                    self.assertEqual(d["y"] is None, p["x"] == p["y"])
        self.assertEqual(run("export_project"), before)

    def test_shared_saturated_row_and_separate_upper_row_survive_saved_well(self):
        d = self.opened()
        self.assertEqual(d["total"], 3)
        # X and Y flag row 0. Row 1 is exactly 20M, not an encoded flag.
        for key in ("x", "y"):
            self.assertEqual(d[key]["saturated"], 1)
            self.assertEqual(d[key]["limit"], 262144)
        self.assertEqual(d["x"]["above"], 1)
        self.assertEqual(d["x"]["upper"], 1)
        self.assertEqual(d["y"]["upper"], 0)
        self.assertEqual([d[k] for k in ("outside","upper","saturated","affected")], [1,1,1,2])
        raw = self.run_command(1, "export_project")
        self.assertEqual(raw.status_code, 200)
        self.assertNotIn(b'acquisition_limits', raw.data)
        self.assertNotIn(b'FFNCF68!', raw.data)
        save = self.run_command(2, "save_well", name="Fixture")
        self.assertEqual(save.status_code, 200)
        self.assertEqual(self.opened(revision=save.json["id"]), d)
        self.assertEqual(self.run_command(1, "export_project").data, raw.data)

    def test_reader_failure_never_synthesizes_flags_for_a_saved_well(self):
        self.opened()
        save = self.run_command(1, "save_well", name="Fallback")
        with patch("compute_api.subprocess.run", side_effect=OSError):
            d = self.opened(revision=save.json["id"])
            self.assertEqual(d["outside"], 1)
            self.assertEqual(d["affected"], 1)
            self.assertIsNone(d["upper"])
            self.assertIsNone(d["saturated"])
            self.assertEqual(self.post("open", self.binding).status_code, 422)


if __name__ == "__main__":
    unittest.main()
