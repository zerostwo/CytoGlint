#!/usr/bin/env python3
"""Independent named-column specimen aggregation fixtures; no vendor execution.

Donor matrices deliberately disagree outside each donor's owned dye. Both raw
detector order and model detector/source order vary, exposing accidental whole
matrix copies and index-based aggregation. The oracle assembles named columns
first, solves event WLS by small pivoted systems, rounds, then solves residuals.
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


# Canonical (detector row, named dye column) local models before intentional reorder.
locals_ = {
    "donor_a": {"owned_source":"Dye A", "columns":[COL_A,[.3,1,.1,.6],[.2,.15,1,.2]],
                "residual":[[1,-.05,.08],[.10,1,.02],[.20,.01,1]]},
    "donor_b": {"owned_source":"Dye B", "columns":[[1,.4,.2,.3],COL_B,[.35,.1,1,.15]],
                "residual":[[1,.20,-.06],[.06,1,.02],[.08,.30,1]]},
    "donor_c": {"owned_source":"Dye C", "columns":[[1,.3,.6,.1],[.4,1,.15,.3],COL_C],
                "residual":[[1,.08,.03],[-.03,1,.04],[.05,-.04,1]]},
    "alternate_b": {"owned_source":"Dye B", "columns":[[1,.2,.4,.1],[.20,1,.40,.05],[.3,.6,1,.4]],
                    "residual":[[1,.35,.09],[.07,1,-.02],[.11,.12,1]]},
    "own_b": {"owned_source":"Dye B", "columns":[[1,.5,.2,.4],[.08,1,.35,.18],[.2,.4,1,.8]],
              "residual":[[1,.05,.09],[.07,1,-.02],[.11,.22,1]]},
}
raw_orders = {"donor_a":[0,1,2,3], "donor_b":[2,0,3,1], "donor_c":[3,2,1,0],
              "alternate_b":[1,3,0,2], "own_b":[1,0,3,2], "recipient":[0,1,2,3],
              "reordered":[2,0,3,1], "bad_target":[0,1,2], "donor_af":[3,0,2,1]}
model_orders = {"donor_a":([2,0,3,1],[0,2,1]), "donor_b":([1,3,0,2],[2,0,1]),
                "donor_c":([0,2,1,3],[1,2,0]), "alternate_b":([3,0,1,2],[1,0,2]),
                "own_b":([2,1,3,0],[2,1,0])}
templates = {}
for key, local in locals_.items():
    detectors, sources = model_orders[key]
    canonical = transpose(local["columns"])
    templates[key] = {
        "owned_source":local["owned_source"], "detector_names":[DETECTORS[d] for d in detectors],
        "source_names":[SOURCES[s] for s in sources],
        "model": {"method":"wls_event", "channels":[raw_orders[key].index(d) for d in detectors],
                  "matrix":[[canonical[d][s] for s in sources] for d in detectors],
                  "source_channels":[{"name":SOURCES[s],"label":SOURCES[s],"range":262144} for s in sources],
                  "residual_matrix":[[local["residual"][r][s] for s in sources] for r in sources],
                  "weights":None,"event_weight_models":None,"spectral_background":None}}


def aggregate(donor_keys):
    columns = [locals_[key]["columns"][source] for source, key in enumerate(donor_keys)]
    residual_columns = [[locals_[key]["residual"][row][source] for row in range(3)]
                        for source, key in enumerate(donor_keys)]
    return {"matrix":transpose(columns),"residual_matrix":transpose(residual_columns)}


variants = {
    "default": {**aggregate(["donor_a","donor_b","donor_c"]),
                "recipient":"recipient", "source_authorities":["donor_a","donor_b","donor_c"]},
    "alternate": {**aggregate(["donor_a","alternate_b","donor_c"]),
                  "recipient":"recipient", "source_authorities":["donor_a","alternate_b","donor_c"]},
    "own_override": {**aggregate(["donor_a","own_b","donor_c"]),
                     "recipient":"own_b", "source_authorities":["donor_a","own_b","donor_c"]},
    "edited_source": {**aggregate(["donor_a","donor_b","donor_c"]),
                      "recipient":"recipient", "source_authorities":["donor_a","donor_b","donor_c"]},
    "local_fallback": {**aggregate(["donor_a","own_b","own_b"]),
                       "recipient":"own_b", "source_authorities":["donor_a","own_b","own_b"],
                       "contract":"Candidate missing-global-C local fallback; use only if aggregation contract retains the recipient's unassigned local column."},
}
variants["edited_source"]["residual_matrix"][0][1] = .28
variants["edited_source"]["residual_matrix"][2][1] = .45
assert variants["default"]["residual_matrix"] == DEFAULT_RESIDUAL
assert all(variants["default"]["matrix"] != transpose(v["columns"]) for v in locals_.values())
af_background = [30,50,100,75]
af_spectrum = [.3,.5,1,.75]
variants["af_active"] = {"matrix":transpose([COL_A,COL_B,af_spectrum]),
                         "residual_matrix":[[1,0,0],[0,1,0],[0,0,1]],"recipient":"recipient",
                         "source_names":["Dye A","Dye B","AF specimen"],"background":None}
variants["af_background"] = {"matrix":transpose([COL_A,COL_B]), "residual_matrix":[[1,0],[0,1]],
                             "recipient":"recipient","source_names":["Dye A","Dye B"],"background":af_background}

measured = []
for event in range(2000):
    x = [10,20,30] if event == 0 else [200+650*math.sin(event*.021),150+470*math.cos(event*.037),80+320*math.sin(event*.013+.4)]
    z = multiply(DEFAULT_RESIDUAL,x)
    signal = multiply(variants["default"]["matrix"],z)
    measured.append([f32(v+(0 if event==0 else 4*math.sin(event*.29+d)+2*math.cos(event*.073+d*.7))) for d,v in enumerate(signal)])
names = {"donor_a":"Specimen donor A", "donor_b":"Specimen donor B", "donor_c":"Specimen donor C",
         "alternate_b":"Specimen alternate B", "own_b":"Specimen own B", "recipient":"Specimen recipient",
         "reordered":"Specimen reordered", "bad_target":"Specimen missing V4", "donor_af":"Specimen AF owner"}
samples = {}
for key, order in raw_orders.items():
    canonical_rows = ([[f32(b+(event-99.5)*.02) for b in af_background] for event in range(200)]
                      if key == "donor_af" else measured)
    rows = [[row[d] for d in order] for row in canonical_rows]
    filename = "mock-specimen-" + key.replace("_","-") + ".fcs"
    write_fcs(filename,[DETECTORS[d] for d in order],rows)
    samples[key] = {"name":names[key],"file":filename,"raw_detector_order":order,
                    "detectors":[DETECTORS[d] for d in order],"events":len(rows)}

offset = 0
expected_names = []
for key, variant in variants.items():
    count = len(variant["matrix"][0])
    variant.update({"offset":offset,"sources":count})
    expected_names.extend(f"{key}-{s}" for s in range(count))
    offset += count
expected = []
for y in measured:
    row = []
    for variant in variants.values():
        z = event_wls(y,variant["matrix"],variant.get("background"))
        row.extend(f32(v) for v in solve(variant["residual_matrix"],z))
    expected.append(row)
write_fcs("mock-specimen-expected.fcs",expected_names,expected)
truth = {"events":len(measured),"detectors":DETECTORS,"sources":SOURCES,"samples":samples,
         "model_templates":templates,"variants":variants,"expected_file":"mock-specimen-expected.fcs",
         "expected_columns":offset,
         "default_global_selection":{"Dye A":"donor_a","Dye B":"donor_b","Dye C":"donor_c"},
         "alternate_global_selection":{"Dye A":"donor_a","Dye B":"alternate_b","Dye C":"donor_c"},
         "owned_source_override":{"sample":"own_b","source":"Dye B"},
         "edited_source":{"sample":"donor_b","source":"Dye B","target_coefficients":{"Dye A":.28,"Dye C":.45},"changes_reference":False},
         "sanity_example":{"x":[10,20,30],"residual":DEFAULT_RESIDUAL,"z":multiply(DEFAULT_RESIDUAL,[10,20,30]),
                           "first_raw_event":measured[0],"first_expected_default":expected[0][:3]},
         "af_case":{"owner_sample":"donor_af","source_name":"AF specimen","raw_background":af_background,
                    "spectrum":af_spectrum,"normalize_detector":2,"note":"Separate optional AF case: active AF suppresses fixed background. AF off uses the raw background with zero addback for overdetermined event WLS. Owner is distinct from all ordinary dye controls."},
         "bad_target":{"sample":"bad_target","missing_detector":"V4-A","expected":"Reject the whole requested transaction; do not apply partial recipient changes."},
         "note":"Independent pivoted 3x3/2x2 synthetic oracle, full raw float32 events, per-event weights from original y, first float32 output before residual solve. Local non-owned donor columns intentionally disagree. No vendor runtime equivalence claimed."}
(ROOT / "specimen-truth.json").write_text(json.dumps(truth,indent=2)+"\n")
print(json.dumps({"samples":samples,"variant_offsets":{k:{"offset":v["offset"],"sources":v["sources"]} for k,v in variants.items()},
                  "sanity_example":truth["sanity_example"],"negative_detector_values":sum(v<0 for row in measured for v in row)},indent=2))
