#!/usr/bin/env python3
"""Independent synthetic spectral workspace boundary fixtures.

Only independently authored fixture writers/oracles are imported. No production
Rust, vendor code or acquired data participates in the expected calculations.
"""
import argparse
import copy
import importlib.util
import json
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location(
    "spectral_fixtures", ROOT / "scripts/generate-ncf-spectral-fixtures.py")
spectral = importlib.util.module_from_spec(spec)
spec.loader.exec_module(spectral)


def residual_oracle(names, spillover, pulses, records):
    # Deliberately accumulate in authored residual parameter order, after the
    # independent spectral normal-equation solution has rounded each dye to f32.
    operator = spectral.models.inverse(spillover)
    available = {n for p in pulses.values() for n in p.get("parameters", [])}
    missing = [name for name in names if name not in available]
    unavailable = [name for name, row in zip(names, operator)
                   if name in missing or any(c != 0 and n in missing
                                             for c, n in zip(row, names))]
    if unavailable:
        return {"status": "partial" if len(unavailable) < len(names) else "not_applicable",
                "parameters": names, "operator": operator,
                "missing_inputs": missing, "unavailable_outputs": unavailable}
    result = {"status": "ready", "parameters": names,
              "effective_spillover": spillover, "operator": operator, "streams": []}
    for stream in records[0]["streams"]:
        source = {}
        for pulse in pulses.values():
            for calculated in pulse.get("streams", []):
                if calculated["table"] == stream["table"]:
                    source.update({column["name"]: [struct.unpack("<f", bytes.fromhex(v))[0]
                                                    for v in column["f32_le_words"]]
                                   for column in calculated["columns"]})
        columns = []
        for name, row in zip(names, operator):
            values = [sum(coef * source[input_name][event]
                          for coef, input_name in zip(row, names))
                      for event in range(stream["events"])]
            columns.append({"name": name, "f64_values": values,
                            "f32_le_words": [struct.pack("<f", v).hex() for v in values]})
        result["streams"].append({"table": stream["table"], "columns": columns})
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT / "fixtures/ncf-spectral-workspace")
    out = parser.parse_args().out
    out.mkdir(parents=True, exist_ok=True)
    sha = spectral.events.sha
    manifest = {
        "origin": "Independent authored SQLite/NRBF and Python stdlib normal-equation oracle",
        "generator_sha256": sha(Path(__file__).read_bytes()),
        "writer_dependencies": {Path(m.__file__).name: sha(Path(m.__file__).read_bytes())
                                for m in (spectral, spectral.models, spectral.events)},
        "comparison": {"absolute_tolerance": 0.00002, "relative_tolerance": 0.000002},
        "limitations": ["Synthetic records; not real acquisition or vendor runtime parity",
                        "Saved independent model, without load-time calibration or specimen synchronization",
                        "Spectral inputs to residual are rounded to f32 before f64 accumulation"],
        "fixtures": {},
    }

    def add(name, height, area, names, spillover, status="accepted", **options):
        residual, _ = spectral.models.matrix(names, spillover)
        sample, recipe = spectral.make(height=height, area=area, residual=residual, **options)
        path = out / (name + ".ncf")
        records = spectral.events.create(path, [copy.deepcopy(sample)])
        graph = spectral.Writer().encode(sample["graph"])
        graph_name = name + "-sample-0.nrbf"
        (out / graph_name).write_bytes(graph)
        pulses = {key: spectral.expected_pulse(recipe[key], suffix, recipe, records[0])
                  for key, suffix in (("height", "-H"), ("area", "-A"))}
        manifest["fixtures"][path.name] = {
            "sha256": sha(path.read_bytes()), "samples": records,
            "graph_blobs": [{"file": graph_name, "sha256": sha(graph)}],
            "workspace_status": status,
            "expected_spectral": pulses,
            "expected_residual": residual_oracle(names, spillover, pulses, records),
        }

    height = spectral.pulse(["BL1", "BL2", "BL3"], [
        spectral.dye("FITC", [1., .2, .35]),
        spectral.dye("PE", [.15, 1., .55], "BL2")])
    area = spectral.pulse(["BL1", "BL2", "BL3"], [
        spectral.dye("FITC", [.85, .1, .3]),
        spectral.dye("PE", [.2, 1.1, .6], "BL2")])
    # Ordering deliberately differs from H-then-A prepared output and interleaves
    # pulse families. Nonunit diagonal must not be silently normalized away.
    reordered = ["PE-A", "FITC-H", "PE-H", "FITC-A"]
    nonunit = [[1.2, .07, 0., .13], [.04, .8, .1, 0.],
               [0., .18, 1.1, .05], [.12, 0., .03, .9]]
    add("nonunit-reordered-full-residual", height, area, reordered, nonunit)

    weighted_height = copy.deepcopy(height)
    weighted_height["backgrounds"] = [dict(name="BG", owner="Cells1", values=[3., 5., 7.])]
    square_area = spectral.pulse(["BL1", "BL2"], [
        spectral.dye("FITC", [1., .25]),
        spectral.dye("PE", [.2, 1.], "BL2")],
        backgrounds=[dict(name="BG", owner="Cells1", values=[4., 9.])])
    names = ["FITC-H", "PE-H", "FITC-A", "PE-A"]
    cross = [[1., .1, .06, 0.], [.2, 1., 0., .03],
             [0., .04, 1., .15], [.02, 0., .1, 1.]]
    add("mixed-wls-square-background", weighted_height, square_area, names, cross,
        mode=3, owners=["Cells1"], active="Cells1", weight_option=2,
        weights={"All": [2., 3., .08, .6, .5], "BL2-H": [1., 2., .12, .4, .75]})

    # One valid output plus a missing-input-dependent output makes this partial,
    # not just an absent model; the workspace must reject the whole import.
    add("missing-residual-input", height, None,
        ["FITC-H", "PE-H", "Missing-H"],
        [[1., 0., 0.], [0., 1., .2], [0., 0., 1.]], status="rejected")
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2, allow_nan=False) + "\n")
    print(json.dumps({"out": str(out), "fixtures": len(manifest["fixtures"])}))


if __name__ == "__main__":
    main()
