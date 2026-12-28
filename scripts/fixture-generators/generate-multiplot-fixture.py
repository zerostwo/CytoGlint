#!/usr/bin/env python3
"""Generate an independent, exact grid FCS fixture and closed-form gate counts."""
import json
import struct
from pathlib import Path

root = Path(__file__).resolve().parents[1] / "fixtures"
rows = []
for y in range(100):
    for x in range(100):
        # Quarter-unit offsets keep every event away from integer gate boundaries.
        a, b = x + 0.25, y + 0.25
        rows.append((a, b, 100 * a, 100 * b + 20 * a))
data = b"".join(struct.pack("<4f", *row) for row in rows)
fields = {
    "$BEGINANALYSIS": "0", "$ENDANALYSIS": "0", "$BEGINSTEXT": "0", "$ENDSTEXT": "0",
    "$BEGINDATA": "00000000", "$ENDDATA": "00000000", "$NEXTDATA": "0",
    "$BYTEORD": "1,2,3,4", "$DATATYPE": "F", "$MODE": "L", "$PAR": "4", "$TOT": str(len(rows)),
    "$FIL": "mock-multiplot.fcs",
}
for index, name in enumerate(["FSC-A", "SSC-A", "FL1-A", "FL2-A"], 1):
    fields.update({f"$P{index}N": name, f"$P{index}B": "32", f"$P{index}E": "0,0", f"$P{index}R": "262144"})
def encode():
    return ("|" + "|".join(part for item in fields.items() for part in item) + "|").encode("ascii")
text = encode()
begin_data = 58 + len(text)
fields["$BEGINDATA"] = f"{begin_data:08d}"
fields["$ENDDATA"] = f"{begin_data + len(data) - 1:08d}"
text = encode()
header = b"FCS3.1    " + b"".join(f"{number:8d}".encode("ascii") for number in [58, begin_data - 1, begin_data, begin_data + len(data) - 1, 0, 0])
assert len(header) == 58
(root / "mock-multiplot.fcs").write_bytes(header + text + data)
truth = {
    "events": len(rows), "channels": ["FSC-A", "SSC-A", "FL1-A", "FL2-A"],
    "construction": "100 by 100 grid; raw scatter coordinates x+0.25, y+0.25; FL1=100*x; FL2=100*y+0.2*FL1",
    "root_rectangle": {"x_min": 10, "x_max": 30, "y_min": 20, "y_max": 60, "count": 800},
    "child_range_x": {"min": 15, "max": 25, "count_with_root_parent": 400, "count_ungated": 1000},
    "alternate_parent": {"x_min": 50, "x_max": 100, "y_min": 0, "y_max": 100, "count": 5000, "child_range_count": 0},
    "compensation": {"source": "FL1-A", "target": "FL2-A", "percent": 20, "corrected_FL2_mean": 4975.0},
}
assert sum(10 <= a <= 30 and 20 <= b <= 60 for a, b, _, _ in rows) == 800
assert sum(15 <= a <= 25 and 20 <= b <= 60 for a, b, _, _ in rows) == 400
(root / "multiplot-truth.json").write_text(json.dumps(truth, indent=2) + "\n")
print(json.dumps({"fcs": str(root / "mock-multiplot.fcs"), "events": len(rows), "data_bytes": len(data)}))
