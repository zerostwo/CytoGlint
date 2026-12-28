#!/usr/bin/env python3
"""Independent spectral library fixtures; no vendor execution.

The independent oracle uses full signed float32 detector events, named source
columns, per-event weighted small systems, and a separate float32 residual stage.
It writes only NEW mock-library files; no prior fixtures are modified.
"""
import json
import math
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "fixtures"
DETECTORS = ["V1-A", "V2-A", "V3-A", "V4-A"]
SOURCES = ["Dye A", "Dye B", "Dye C"]
COL_A = [1, .15, .08, .03]
COL_B = [.12, 1, .25, .10]
COL_C = [.04, .20, 1, .50]
DEFAULT_RESIDUAL = [[1, .20, .03], [.10, 1, .04], [.20, .30, 1]]


def f32(value):
    return struct.unpack("<f", struct.pack("<f", value))[0]


def transpose(columns):
    return [list(row) for row in zip(*columns)]


def multiply(matrix, vector):
    return [sum(v * x for v, x in zip(row, vector)) for row in matrix]


def solve(matrix, rhs):
    n = len(rhs)
    a = [list(row) + [rhs[i]] for i, row in enumerate(matrix)]
    for col in range(n):
        pivot = max(range(col, n), key=lambda row: abs(a[row][col]))
        assert abs(a[pivot][col]) > 1e-12, "synthetic oracle matrix is singular"
        a[col], a[pivot] = a[pivot], a[col]
        divisor = a[col][col]
        a[col] = [v / divisor for v in a[col]]
        for row in range(n):
            if row != col:
                factor = a[row][col]
                a[row] = [v - factor * p for v, p in zip(a[row], a[col])]
    return [row[-1] for row in a]


def event_wls(y, matrix, background=None):
    b = background or [0] * len(y)
    q = [1 / (10 + math.sqrt(abs(v))) ** 2 for v in y]
    n = len(matrix[0])
    gram = [[sum(q[d] * matrix[d][i] * matrix[d][j] for d in range(len(y)))
             for j in range(n)] for i in range(n)]
    rhs = [sum(q[d] * matrix[d][i] * (y[d] - b[d]) for d in range(len(y))) for i in range(n)]
    return [f32(v) for v in solve(gram, rhs)]


def write_fcs(filename, names, rows):
    data = b"".join(struct.pack("<" + "f" * len(names), *row) for row in rows)
    fields = {"$BEGINDATA":"00000000", "$ENDDATA":"00000000", "$NEXTDATA":"0", "$BYTEORD":"1,2,3,4",
              "$DATATYPE":"F", "$MODE":"L", "$PAR":str(len(names)), "$TOT":str(len(rows)), "$FIL":filename}
    for i, name in enumerate(names, 1):
        fields.update({f"$P{i}N":name, f"$P{i}B":"32", f"$P{i}E":"0,0", f"$P{i}R":"262144"})
    encode = lambda: ("|" + "|".join(v for pair in fields.items() for v in pair) + "|").encode("ascii")
    start = 58 + len(encode())
    end = start + len(data) - 1
    fields.update({"$BEGINDATA":f"{start:08d}", "$ENDDATA":f"{end:08d}"})
    header = b"FCS3.1    " + b"".join(f"{v:8d}".encode("ascii") for v in [58,start-1,start,end,0,0])
    (ROOT / filename).write_bytes(header + encode() + data)


def normalize(vector, detector=None):
    denominator = max(vector) if detector is None else vector[detector]
    assert denominator > 0 and math.isfinite(denominator)
    return [v / denominator for v in vector]


def gain_adjust(vector, old, new, mode="linear", old_qc=None, new_qc=None,
                use_qc=False, detector=None):
    ratios = []
    for i, (g, h) in enumerate(zip(old, new)):
        if use_qc:
            assert mode == "linear" and old_qc is not None and new_qc is not None
            g, h = g * old_qc[i], h * new_qc[i]
        r = 1.0
        if abs(h - g) > 1e-7:
            r = (10 ** ((h - g) / 500) if mode == "nonlinear"
                 else (1 if abs(g) <= 1e-7 else h / g))
        ratios.append(r)
    scaled = [v * r for v, r in zip(vector, ratios)]
    return normalize(scaled, detector), ratios


def cosine(left, right):
    if left is None or right is None or len(left) != len(right):
        return None
    norms = math.sqrt(sum(v*v for v in left)) * math.sqrt(sum(v*v for v in right))
    return sum(a*b for a, b in zip(left, right)) / norms if norms else None


LIBRARY_B = [.20, 1, .40, .05]
EDITED_CATALOG_B = [.55, 1, .10, .30]
OWN_B = [.08, 1, .35, .18]
LIBRARY_RESIDUAL = [[1, 0, .03], [.10, 1, .04], [.20, 0, 1]]
OWN_RESIDUAL = [[1, .05, .03], [.10, 1, .04], [.20, .22, 1]]
old_gain = [100, 200, 300, 400]
new_gain = [200, 100, 900, 400]
old_qc = [2, 1, .5, 1.5]
new_qc = [1, 2, 2, .75]
linear, linear_ratios = gain_adjust(LIBRARY_B, old_gain, new_gain)
linear_fixed, _ = gain_adjust(LIBRARY_B, old_gain, new_gain, detector=1)
qc, qc_ratios = gain_adjust(LIBRARY_B, old_gain, new_gain, old_qc=old_qc, new_qc=new_qc, use_qc=True)
nonlinear, nonlinear_ratios = gain_adjust(LIBRARY_B, [100, 100, 100, 100], [100, 600, 350, 100], mode="nonlinear")


def variant(b, residual, recipient="recipient", **extra):
    return {"matrix":transpose([COL_A, b, COL_C]), "residual_matrix":residual,
            "recipient":recipient, **extra}


variants = {
    "control":variant(COL_B, DEFAULT_RESIDUAL),
    "library_global":variant(LIBRARY_B, LIBRARY_RESIDUAL),
    "own_control":variant(OWN_B, OWN_RESIDUAL, "own_b"),
    "own_library_override":variant(LIBRARY_B, LIBRARY_RESIDUAL, "own_b"),
    "switch_back":variant(COL_B, DEFAULT_RESIDUAL),
    "snapshot_after_catalog_edit":variant(LIBRARY_B, LIBRARY_RESIDUAL),
    "snapshot_after_catalog_delete":variant(LIBRARY_B, LIBRARY_RESIDUAL),
    "library_reordered":variant(LIBRARY_B, LIBRARY_RESIDUAL, "reordered"),
    "gain_linear_peak":variant(linear, LIBRARY_RESIDUAL),
    "gain_linear_fixed":variant(linear_fixed, LIBRARY_RESIDUAL),
    "gain_qc_peak":variant(qc, LIBRARY_RESIDUAL),
    "gain_nonlinear_peak":variant(nonlinear, LIBRARY_RESIDUAL),
    "explicit_snapshot_replace":variant(EDITED_CATALOG_B, LIBRARY_RESIDUAL),
}
variants["library_af_active"] = {"matrix":transpose([COL_A,COL_B,[.3,.5,1,.75]]),
    "residual_matrix":[[1,.20,0],[.10,1,0],[0,0,1]], "recipient":"recipient",
    "source_names":["Dye A","Dye B","AF library"], "background":None}
variants["library_af_off"] = {"matrix":transpose([COL_A,COL_B]),
    "residual_matrix":[[1,.20],[.10,1]], "recipient":"recipient",
    "source_names":["Dye A","Dye B"], "background":[30,50,100,75]}

# Each local non-owned column deliberately differs from the final aggregate.
local_columns = {
    "donor_a":[COL_A, [.3, 1, .1, .6], [.2, .15, 1, .2]],
    "donor_b":[[1, .4, .2, .3], COL_B, [.35, .1, 1, .15]],
    "donor_c":[[1, .3, .6, .1], [.4, 1, .15, .3], COL_C],
    "own_b":[[1, .5, .2, .4], OWN_B, [.2, .4, 1, .8]],
}
local_residuals = {
    "donor_a":[[1, -.05, .08], [.10, 1, .02], [.20, .01, 1]],
    "donor_b":[[1, .20, -.06], [.06, 1, .02], [.08, .30, 1]],
    "donor_c":[[1, .08, .03], [-.03, 1, .04], [.05, -.04, 1]],
    "own_b":[[1, .05, .09], [.07, 1, -.02], [.11, .22, 1]],
}
raw_orders = {"donor_a":[0,1,2,3], "donor_b":[2,0,3,1], "donor_c":[3,2,1,0],
              "own_b":[1,0,3,2], "recipient":[0,1,2,3], "reordered":[2,0,3,1], "bad_target":[0,1,2]}
model_orders = {"donor_a":([2,0,3,1],[0,2,1]), "donor_b":([1,3,0,2],[2,0,1]),
                "donor_c":([0,2,1,3],[1,2,0]), "own_b":([2,1,3,0],[2,1,0])}
templates = {}
for key, columns in local_columns.items():
    detector_order, source_order = model_orders[key]
    reference = transpose(columns)
    owned = "Dye " + key[-1].upper()
    templates[key] = {
        "owned_source":owned, "detector_names":[DETECTORS[d] for d in detector_order],
        "source_names":[SOURCES[s] for s in source_order],
        "model":{"method":"wls_event", "channels":[raw_orders[key].index(d) for d in detector_order],
                 "matrix":[[reference[d][s] for s in source_order] for d in detector_order],
                 "source_channels":[{"name":SOURCES[s], "label":SOURCES[s], "range":262144} for s in source_order],
                 "residual_matrix":[[local_residuals[key][r][s] for s in source_order] for r in source_order],
                 "weights":None, "event_weight_models":None, "spectral_background":None}}

measured = []
for event in range(2000):
    x = [10,20,30] if event == 0 else [200+650*math.sin(event*.021),150+470*math.cos(event*.037),80+320*math.sin(event*.013+.4)]
    z = multiply(DEFAULT_RESIDUAL, x)
    signal = multiply(variants["control"]["matrix"], z)
    measured.append([f32(v+(0 if event == 0 else 4*math.sin(event*.29+d)+2*math.cos(event*.073+d*.7))) for d,v in enumerate(signal)])

samples = {}
for key, order in raw_orders.items():
    filename = "mock-library-" + key.replace("_", "-") + ".fcs"
    write_fcs(filename, [DETECTORS[d] for d in order], [[row[d] for d in order] for row in measured])
    samples[key] = {"name":"Library " + key.replace("_", " "), "file":filename,
                    "raw_detector_order":order, "detectors":[DETECTORS[d] for d in order], "events":len(measured)}

expected_names = []
for key, v in variants.items():
    count=len(v["matrix"][0])
    v.update({"offset":len(expected_names), "sources":count})
    expected_names.extend(key+"-"+str(i) for i in range(count))
expected = []
for y in measured:
    row = []
    for v in variants.values():
        unmixed = event_wls(y, v["matrix"], v.get("background"))
        row.extend(f32(x) for x in solve(v["residual_matrix"], unmixed))
    expected.append(row)
write_fcs("mock-library-expected.fcs", expected_names, expected)

catalog_order = [3, 1, 0, 2]
catalog = {"fixture_key":"library_b", "title":"Independent library Dye B", "role":"dye",
           "detectors":[DETECTORS[d] for d in catalog_order], "source_name":"Dye B",
           "spectrum":[LIBRARY_B[d] for d in catalog_order], "normalization":{"type":"data_peak"},
           "emission_detector":"V2-A", "material":"unknown", "calibration":None,
           "note":"Fixture descriptor; adapt to agreed catalog API, not a vendor library record."}
qc_background = [30, 50, 100, 75]
metric_cases = [
    {"name":"control_vs_library", "left":COL_B, "right":LIBRARY_B},
    {"name":"identical", "left":LIBRARY_B, "right":LIBRARY_B},
    {"name":"positive_scale", "left":LIBRARY_B, "right":[3*x for x in LIBRARY_B]},
    {"name":"zero_norm", "left":[0,0,0,0], "right":LIBRARY_B},
    {"name":"unequal_length", "left":COL_B[:3], "right":LIBRARY_B},
]
for case in metric_cases:
    case["expected"] = cosine(case["left"], case["right"])
metric_cases.append({"name":"missing_named_detector", "left_detectors":DETECTORS[:3], "left":COL_B[:3],
                     "right_detectors":DETECTORS, "right":LIBRARY_B, "expected":None,
                     "policy":"Explicit unavailable under strict full detector-name alignment; no imputation."})
gain_cases = {
    "linear_peak":{"mode":"linear", "old_gains":old_gain, "new_gains":new_gain, "ratios":linear_ratios, "expected":linear},
    "linear_fixed":{"mode":"linear", "old_gains":old_gain, "new_gains":new_gain, "normalize_detector":"V2-A", "expected":linear_fixed},
    "qc_peak":{"mode":"linear", "old_gains":old_gain, "new_gains":new_gain, "old_qc":old_qc, "new_qc":new_qc,
               "use_qc":True, "ratios":qc_ratios, "expected":qc, "background":qc_background,
               "expected_background":[b*r for b,r in zip(qc_background,qc_ratios)]},
    "nonlinear_peak":{"mode":"nonlinear", "old_gains":[100]*4, "new_gains":[100,600,350,100], "ratios":nonlinear_ratios, "expected":nonlinear},
}
assert LIBRARY_RESIDUAL[1] == DEFAULT_RESIDUAL[1]
assert all(LIBRARY_RESIDUAL[r][1] == (1 if r == 1 else 0) for r in range(3))
assert multiply(DEFAULT_RESIDUAL, [10,20,30]) == [14.9,22.2,38.0]
assert all(row[:3] == row[12:15] for row in expected)  # Switch back to control.
assert all(row[3:6] == row[15:18] == row[18:21] == row[21:24] for row in expected)
truth = {
    "events":len(measured), "detectors":DETECTORS, "sources":SOURCES, "samples":samples,
    "model_templates":templates, "catalog_entry":catalog,
    "edited_catalog_entry":{**catalog, "spectrum":[EDITED_CATALOG_B[d] for d in catalog_order]},
    "variants":variants, "expected_file":"mock-library-expected.fcs", "expected_columns":len(expected_names),
    "gain_cases":gain_cases, "similarity_cases":metric_cases,
    "source_selection":{"default":{"Dye A":"donor_a", "Dye B":"donor_b", "Dye C":"donor_c"},
                        "library_global":{"Dye A":"donor_a", "Dye B":"library_b", "Dye C":"donor_c"},
                        "own_override":{"sample":"own_b", "source":"Dye B", "selection":"library_b"}},
    "snapshot_contract":"Copy catalog into specimen-local snapshot once; catalog update/delete leaves applied snapshot unchanged. Explicit snapshot replace uses edited vector.",
    "bad_target":{"sample":"bad_target", "missing_detector":"V4-A", "expected":"Atomic rejection without altering catalog, selections, models, history or raw events."},
    "sanity_example":{"x":[10,20,30], "original_z":[14.9,22.2,38], "raw_event":measured[0], "library_residual":LIBRARY_RESIDUAL,
                      "first_expected":{k:expected[0][v["offset"]:v["offset"]+v["sources"]] for k,v in variants.items()}},
    "af_case":{"source_name":"AF library", "spectrum":[.3,.5,1,.75], "background":[30,50,100,75],
               "owner_kind":"library", "active_variant":"library_af_active", "disabled_variant":"library_af_off",
               "note":"Active enabled library AF suppresses same-owner background. Disabling AF keeps the owner active and restores detector background; overdetermined event WLS addback is zero. No dummy raw sample."},
    "note":"Independent Python pivoted normal systems only for well-conditioned synthetic matrices, not a production solver recommendation. Signed original float32 events determine weights; unmix to float32 then residual solve to float32. Catalog schema is a fixture descriptor pending public API. No Windows runtime equivalence."}
(ROOT / "library-truth.json").write_text(json.dumps(truth, indent=2, allow_nan=False)+"\n")
print(json.dumps({"events":len(measured), "sample_count":len(samples), "expected_columns":len(expected_names),
                  "variants":{k:v["offset"] for k,v in variants.items()}, "negative_detector_values":sum(x<0 for row in measured for x in row)}, indent=2))
