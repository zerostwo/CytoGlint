#!/usr/bin/env python3
"""Paired negative/positive controls with a dominant scatter cloud and debris.

Independent synthetic data: not a vendor-derived gating reference.
"""
import json
import random
import struct
from pathlib import Path

root = Path(__file__).resolve().parents[1] / 'fixtures'
rng = random.Random(20261013)
population = []
for i in range(6500):
    debris = i >= 6000
    x = rng.gauss(180000 if debris else 55000, 9000 if debris else 6500)
    y = rng.gauss(160000 if debris else 72000, 8000 if debris else 5000)
    primary_noise = rng.gauss(0, 140)
    secondary_noise = rng.gauss(0, 45)
    population.append((x, y, primary_noise, secondary_noise))

def write_fcs(filename, names, rows):
    data = b''.join(struct.pack('<4f', *row) for row in rows)
    fields = {'$BEGINDATA':'00000000', '$ENDDATA':'00000000', '$NEXTDATA':'0', '$BYTEORD':'1,2,3,4', '$DATATYPE':'F', '$MODE':'L', '$PAR':'4', '$TOT':str(len(rows)), '$FIL':filename}
    for i, name in enumerate(names, 1):
        fields.update({f'$P{i}N':name, f'$P{i}B':'32', f'$P{i}E':'0,0', f'$P{i}R':'262144'})
    encode = lambda: ('|' + '|'.join(v for pair in fields.items() for v in pair) + '|').encode('ascii')
    start = 58 + len(encode()); end = start + len(data) - 1
    fields.update({'$BEGINDATA':f'{start:08d}', '$ENDDATA':f'{end:08d}'})
    header = b'FCS3.1    ' + b''.join(f'{n:8d}'.encode('ascii') for n in [58, start-1, start, end, 0, 0])
    (root / filename).write_bytes(header + encode() + data)

for source in [0, 1]:
    rows = []
    for positive in [False, True]:
        for x, y, p, q in population:
            primary = 1000 + p + (39000 if positive else 0)
            secondary = 500 + q
            a, b = (primary, secondary) if source == 0 else (secondary, primary)
            rows.append([x, y, a + .1*b, .2*a + b])
    names = ['FSC-A', 'SSC-A', 'FL1-A', 'FL2-A']
    if source == 1:
        order = [3, 1, 0, 2]
        names = [names[i] for i in order]
        rows = [[row[i] for i in order] for row in rows]
    write_fcs(f'mock-auto-gate-fl{source+1}.fcs', names, rows)

truth = {
    'seed':20261013, 'events_per_control':13000, 'dominant_scatter_events':12000,
    'debris_scatter_events':1000, 'paired_scatter_coordinates':True,
    'latent_primary_centers':[1000,40000], 'latent_secondary_center':500,
    'detector_by_source_matrix':[[1,.1],[.2,1]],
    'notes':'Automatic gates are proposals. Expected Main selects the dominant cloud; no exact event coverage or vendor boundary is asserted.'
}
(root / 'auto-gate-truth.json').write_text(json.dumps(truth, indent=2) + '\n')
print(json.dumps(truth, indent=2))
