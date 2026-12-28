#!/usr/bin/env python3
"""Independent saved-owner H/A and cross-pulse residual numerical fixtures."""
import argparse
import copy
import importlib.util
import json
from pathlib import Path
import sqlite3
import sys

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("groups", ROOT / "scripts/generate-ncf-group-fixtures.py")
groups = importlib.util.module_from_spec(spec)
spec.loader.exec_module(groups)
spectral, models, events = groups.spectral, groups.models, groups.events


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, default=ROOT / "fixtures/ncf-owner")
    out = parser.parse_args().out
    out.mkdir(parents=True, exist_ok=True)
    manifest = dict(origin="Independent synthetic archived owner references; no vendor runtime",
                    generator_sha256=events.sha(Path(__file__).read_bytes()),
                    writer_dependencies={Path(m.__file__).name:events.sha(Path(m.__file__).read_bytes()) for m in (groups, spectral, models, events)}, fixtures={})
    height = spectral.pulse(["BL1", "BL2", "BL3"], [spectral.dye("FITC", [1., .2, .35]), spectral.dye("PE", [.15, 1., .55], "BL2")])
    area = copy.deepcopy(height)
    area["dyes"][0]["values"] = [1., -.2, .35]
    names = ["FITC-H", "PE-H", "FITC-A", "PE-A"]
    spillover = [[1., .1, .07, 0.], [.2, 1., 0., .04], [0., .03, 1., .15], [.02, 0., .1, 1.]]
    residual, _ = models.matrix(names, spillover)
    for mode, label in [(2, "ls"), (3, "wls"), (2, "invalid-residual")]:
        sample, recipe = spectral.make(height=height, area=area, mode=mode, residual=residual)
        owner = copy.deepcopy(sample["graph"].fields["_compensation"])
        if label == "invalid-residual":
            owner.fields["_compMatrixForUnmixed"].fields["_value"] = models.Matrix([[1.]])
        local = sample["graph"].fields["_compensation"]
        local.fields["_refSpectras"] = None
        local.fields["_compMatrixForUnmixed"] = None
        nodes = groups.tree(None, owner)
        nodes[3].fields["_controlType"] = events.enum("NovoCyte.ExpClass.Specimen+ControlType_e", 3)
        graph = groups.Writer().encode(events.Object("NovoCyte.ExpClass.ExpGraph", _rootSampleGroup=nodes[0]))
        name = "owner-" + label + "-cross-pulse.ncf"
        path = out / name
        records = events.create(path, [sample])
        with sqlite3.connect(path) as db:
            db.execute("ALTER TABLE SampleConfig ADD COLUMN GroupID INTEGER")
            db.execute("UPDATE SampleConfig SET GroupID=102")
            db.execute("CREATE TABLE ExpDoc(FldOrder INTEGER, FldValue BLOB)")
            db.execute("INSERT INTO ExpDoc VALUES(0,?)", (graph,))
            assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        record = records[0]
        pulses = {key:spectral.expected_pulse(recipe[key], suffix, recipe, record) for key, suffix in [("height", "-H"), ("area", "-A")]}
        calculation = dict(sc_id=record["sc_id"], sd_id=record["sd_id"], spectral=pulses,
                           residual=dict(status="invalid") if label == "invalid-residual" else groups.residual_oracle(pulses, record, names, spillover))
        manifest["fixtures"][name] = dict(sha256=events.sha(path.read_bytes()), samples=records,
            selected_owner_id=102, exp_graph_sha256=events.sha(graph), expected_owner_calculations=[calculation])
    for final in (False, True):
        dyes = ["FITC-H", "PE-H"]
        spill = [[1., .2], [.1, 1.]]
        matrix, _ = models.matrix(dyes, spill)
        owner = models.compensation(None, matrix, 2)
        prefix = "Comp-Unmix-" if final else "Unmix-"
        channels = [prefix + dye for dye in dyes] + ["Time"]
        sample = models.sample(channels, [[10., 20., -3.], [4., -6., 8.], [.2, .4, .6]],
                               models.compensation(None, None, 2), only=channels)
        nodes = groups.tree(None, owner)
        graph = groups.Writer().encode(events.Object("NovoCyte.ExpClass.ExpGraph", _rootSampleGroup=nodes[0]))
        name = "owner-already-final.ncf" if final else "owner-only-unmixed.ncf"
        path = out / name
        records = events.create(path, [sample])
        with sqlite3.connect(path) as db:
            db.execute("ALTER TABLE SampleConfig ADD COLUMN GroupID INTEGER")
            db.execute("UPDATE SampleConfig SET GroupID=102")
            db.execute("CREATE TABLE ExpDoc(FldOrder INTEGER, FldValue BLOB)")
            db.execute("INSERT INTO ExpDoc VALUES(0,?)", (graph,))
            assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        expected = dict(status="not_applicable") if final else models.expected(records[0], dyes, spill, residual=True)
        manifest["fixtures"][name] = dict(sha256=events.sha(path.read_bytes()), samples=records,
            selected_owner_id=102, exp_graph_sha256=events.sha(graph), expected_owner_calculations=[dict(
                sc_id=records[0]["sc_id"], sd_id=records[0]["sd_id"], residual_only=expected)])
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2, allow_nan=False) + "\n")
    print(json.dumps(dict(out=str(out), cases=len(manifest["fixtures"]))))


if __name__ == "__main__":
    main()
