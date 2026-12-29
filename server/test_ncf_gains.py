"""Per-well acquisition settings, independent of the generated FCS stream."""
import hashlib
import json
import os
from pathlib import Path
import runpy
import sqlite3
import struct
import subprocess
import tempfile
import unittest

import ncf_hosted

FIX = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/synthetic-hosted-ncf.py"))


class Writer(FIX["Writer"]):
    def primitive(self, value):
        if value.kind == 11:  # Single
            self.data.extend(struct.pack("<f", value.value))
        else:
            super().primitive(value)


def graph(sd, settings, gain=True, volts=False):
    sample = FIX["graph"](sd, "Comp-")
    sample.fields.update(_pmtGainIsGain=FIX["flag"](gain), _pmtGainInVolts=FIX["flag"](volts))
    channels = [
        FIX["obj"]("FLChannel", _id=FIX["enum"]("FLChannelID", key),
                   _pmtGain=FIX["events"].Primitive(11, value), _dye="", _name="")
        for key, value in settings
    ]
    sample.fields["_flChannelConfig"].fields["_list"] = FIX["model"]["list_of"](channels, FIX["NS"]+"FLChannel")
    return Writer().encode(sample)


class GainTests(unittest.TestCase):
    def test_source_index_and_review_preserve_only_unambiguous_explicit_gains(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "test.ncf"
            FIX["create"](path)
            cli = os.environ["FLOW_CLI"]
            baseline = subprocess.check_output([cli, "web-sample", path, "1"])
            db = sqlite3.connect(path)
            self.addCleanup(db.close)
            db.execute("UPDATE SampleConfig SET Graph=? WHERE SC_ID=1", (graph(1, [(2, 412), (1, 379.5)]),))
            for blob, expected in [
                (graph(2, [(1, 0), (2, -1)]), None),
                (graph(2, [(1, 405)], gain=False), None),
                (graph(2, [(1, 405)], volts=True), None),
                (graph(2, [(1, 501), (1, 404), (2, 313)]), [None, 313]),
                (graph(2, [(1, 405), (2, 431)]), [405, 431]),
            ]:
                db.execute("UPDATE SampleConfig SET Graph=? WHERE SC_ID=2", (blob,))
                db.commit()
                data = subprocess.check_output([cli, "web-inventory", path, "ncf"])
                first, second = json.loads(data)
                self.assertEqual(first["detectorGains"], [379.5, 412])
                self.assertEqual(second.get("detectorGains"), expected)
            row = dict(size=path.stat().st_size, path=path.name, samples=data.decode(),
                       digest=hashlib.sha256(path.read_bytes()).hexdigest())
            wells = json.loads(ncf_hosted.snapshot(path, row))["samples"]
            self.assertEqual([t["detectorGains"] for t in wells], [[379.5, 412], [405, 431]])
            self.assertEqual(subprocess.check_output([cli, "web-sample", path, "1"]), baseline)
