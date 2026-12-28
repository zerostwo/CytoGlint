#!/usr/bin/env python3
"""Deterministic AF controls and independent small-system analytical truth.

The oracle uses pivoted elimination on independently assembled 2x2/3x3 weighted
normal equations for these well-conditioned synthetic matrices. Production uses
QR/SVD. Neither these fixtures nor their agreement establishes vendor parity.
"""
import json
import math
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "fixtures"
DETECTORS = ["V1-A", "V2-A", "V3-A", "V4-A"]
SOURCES = ["Dye A", "Dye B"]
DYE_COLUMNS = [[1, .25, .125, .0625], [.125, 1, .5, .25]]
BASE = [100, 200, 300, 400]


def f32(x):
    return struct.unpack("<f", struct.pack("<f", x))[0]


def median(values):
    values = sorted(values)
    middle = len(values) // 2
    return values[middle] if len(values) % 2 else f32(f32(values[middle - 1] + values[middle]) / 2)


def centers(rows):
    return [median([row[d] for row in rows]) for d in range(4)]


def af_column(rows, negative=None):
    positive = centers(rows)
    n = centers(negative) if negative else None
    discarded = bool(n) and all(v <= 0 for v in n)
    difference = [p - (n[d] if n and not discarded else 0) for d, p in enumerate(positive)]
    clipped = [max(v, 0) for v in difference]
    peak = clipped.index(max(clipped))
    assert positive[positive.index(max(positive))] >= 1 and clipped[peak] >= 1
    return {"positive_center": positive, "negative_center": n or [], "raw_difference": difference,
            "clipped_difference": clipped, "spectrum": [v / clipped[peak] for v in clipped],
            "normalize_detector": peak, "negative_discarded": discarded,
            "positive_count": len(rows), "negative_count": len(negative or [])}


def solve_square(matrix, rhs):
    """Independent pivoted elimination, only 2x2/3x3 fixture systems."""
    n = len(rhs)
    work = [list(row) + [rhs[i]] for i, row in enumerate(matrix)]
    for col in range(n):
        pivot = max(range(col, n), key=lambda row: abs(work[row][col]))
        assert abs(work[pivot][col]) > 1e-12, "fixture matrix unexpectedly singular"
        work[col], work[pivot] = work[pivot], work[col]
        scale = work[col][col]
        work[col] = [v / scale for v in work[col]]
        for row in range(n):
            if row != col:
                factor = work[row][col]
                work[row] = [a - factor * b for a, b in zip(work[row], work[col])]
    return [row[-1] for row in work]


def event_solve(y, matrix, background=None, wrong_centered_weights=False):
    b = background or [0] * 4
    centered = [v - b[d] for d, v in enumerate(y)]
    weighting = centered if wrong_centered_weights else y
    weights = [1 / (10 + math.sqrt(abs(v))) ** 2 for v in weighting]
    n = len(matrix[0])
    gram = [[sum(weights[d] * matrix[d][i] * matrix[d][j] for d in range(4))
             for j in range(n)] for i in range(n)]
    rhs = [sum(weights[d] * matrix[d][i] * centered[d] for d in range(4)) for i in range(n)]
    return [f32(v) for v in solve_square(gram, rhs)]


def write_fcs(filename, names, rows):
    data = b"".join(struct.pack("<" + "f" * len(names), *row) for row in rows)
    fields = {"$BEGINDATA": "00000000", "$ENDDATA": "00000000", "$NEXTDATA": "0",
              "$BYTEORD": "1,2,3,4", "$DATATYPE": "F", "$MODE": "L", "$PAR": str(len(names)),
              "$TOT": str(len(rows)), "$FIL": filename}
    for i, label in enumerate(names, 1):
        fields.update({f"$P{i}N": label, f"$P{i}B": "32", f"$P{i}E": "0,0", f"$P{i}R": "262144"})
    encode = lambda: ("|" + "|".join(v for pair in fields.items() for v in pair) + "|").encode("ascii")
    start = 58 + len(encode())
    end = start + len(data) - 1
    fields.update({"$BEGINDATA": f"{start:08d}", "$ENDDATA": f"{end:08d}"})
    header = b"FCS3.1    " + b"".join(f"{v:8d}".encode("ascii") for v in [58, start - 1, start, end, 0, 0])
    (ROOT / filename).write_bytes(header + encode() + data)


negative = [[f32(BASE[d] + (j - 99.5) * (d + 1) * .1) for d in range(4)] for j in range(200)]
controls = [[[f32(BASE[d] + (15000 + (j - 199.5) * 50) * column[d]) for d in range(4)]
             for j in range(400)] for column in DYE_COLUMNS]
# Two separable AF populations. The initial whole-population median is [200,100,400,300].
af_a = [[f32(profile[d] + (j - 99.5) * .02) for d in range(4)]
        for profile in ([160, 60, 340, 220], [240, 140, 460, 380]) for j in range(200)]
af_b = [[f32(v + (j - 99.5) * .02) for v in [100, 300, 200, 400]] for j in range(200)]
af_estimates = {"default": af_column(af_a), "alternate": af_column(af_b),
                "optional_negative": af_column(af_a, negative),
                "high": af_column([r for r in af_a if r[0] >= 220])}
assert af_estimates["default"]["positive_center"] == [200, 100, 400, 300]
matrix = lambda af=None: [list(row) for row in zip(*DYE_COLUMNS, *([af] if af else []))]
matrices = {key: matrix(value["spectrum"]) for key, value in af_estimates.items()}
matrices["off"] = matrix()
residual = [[1, .15, 0], [-.05, 1, 0], [0, 0, 1]]
measured = []
expected = []
wrong_background_weight_difference = 0
for event in range(2000):
    abundances = [220 + 720 * math.sin(event * .037), 180 + 510 * math.cos(event * .021),
                  70 + 280 * math.sin(event * .013 + .7)]
    y = [f32(sum(matrices["default"][d][s] * abundances[s] for s in range(3))
             + 7 * math.sin(event * .31 + d * 1.3) + 2 * math.cos(event * .071 + d)) for d in range(4)]
    initial = event_solve(y, matrices["default"])
    off = event_solve(y, matrices["off"], af_estimates["default"]["positive_center"])
    alternate = event_solve(y, matrices["alternate"])
    optional = event_solve(y, matrices["optional_negative"])
    high = event_solve(y, matrices["high"])
    corrected = [f32(v) for v in solve_square(residual, initial)]
    high_corrected = [f32(v) for v in solve_square(residual, high)]
    wrong = event_solve(y, matrices["off"], af_estimates["default"]["positive_center"], True)
    wrong_background_weight_difference = max(wrong_background_weight_difference, max(abs(a-b) for a, b in zip(off, wrong)))
    measured.append(y)
    expected.append(initial + off + alternate + optional + high + corrected + high_corrected)

samples = {"a": ("AF dye A control", "mock-af-a.fcs", controls[0]),
           "b": ("AF dye B control", "mock-af-b.fcs", controls[1]),
           "negative": ("AF negative control", "mock-af-negative.fcs", negative),
           "af_a": ("AF unstained A", "mock-af-unstained-a.fcs", af_a),
           "af_b": ("AF unstained B", "mock-af-unstained-b.fcs", af_b),
           "target": ("AF target", "mock-af-target.fcs", measured),
           "reordered": ("AF reordered", "mock-af-reordered.fcs", [[row[d] for d in [2,0,3,1]] for row in measured])}
for key, (_, filename, rows) in samples.items():
    write_fcs(filename, [DETECTORS[d] for d in [2,0,3,1]] if key == "reordered" else DETECTORS, rows)
variants = {"default": (0,3), "off": (3,2), "alternate": (5,3), "optional_negative": (8,3),
            "high": (11,3), "residual": (14,3), "high_residual": (17,3)}
write_fcs("mock-af-expected.fcs", [f"{name}-{i}" for name, (_,count) in variants.items() for i in range(count)], expected)
control_reports = []
for index, rows in enumerate(controls):
    nm = f32(sum(r[index] for r in negative) / len(negative))
    pm = f32(sum(r[index] for r in rows) / len(rows))
    sd = math.sqrt(sum((r[index]-nm)**2 for r in negative)/(len(negative)-1))
    control_reports.append({"positive_events":len(rows),"negative_events":len(negative),
                            "positive_center":centers(rows),"negative_center":centers(negative),
                            "negative_sd":sd,"stain_index":(pm-nm)/(2*sd)})
assert min(c["stain_index"] for c in control_reports) > 2
assert wrong_background_weight_difference > 1
truth = {"events":len(measured),"detectors":DETECTORS,"sources":SOURCES,
         "samples":{key:{"name":name,"file":filename,"events":len(rows)} for key,(name,filename,rows) in samples.items()},
         "controls":control_reports,"af":af_estimates,"matrices":matrices,"residual_matrix":residual,
         "reordered_indices":[2,0,3,1],"variants":{name:{"offset":offset,"sources":count} for name,(offset,count) in variants.items()},
         "expected_columns":20,"expected_file":"mock-af-expected.fcs",
         "wrong_centered_weight_max_difference":wrong_background_weight_difference,
         "note":"Independent Python small-system oracle; full 2000 raw float32 events, original-y WLS weights, AF-off background subtraction and zero workflow addback, residual after first float32 stage. Synthetic validation, not vendor runtime parity."}
(ROOT / "af-truth.json").write_text(json.dumps(truth, indent=2) + "\n")
print(json.dumps({"files":[s[1] for s in samples.values()]+["mock-af-expected.fcs"],"events":len(measured),
                  "control_stain_indices":[c["stain_index"] for c in control_reports],
                  "wrong_weight_difference":wrong_background_weight_difference},indent=2))
