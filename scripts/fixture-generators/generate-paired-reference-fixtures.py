#!/usr/bin/env python3
"""Independent paired-control FCS inputs and scalar 2x2 staged-float32 oracle."""
import json
import struct
from pathlib import Path

root = Path(__file__).resolve().parents[1]
fixtures = root / 'fixtures'
names = ['D0-A', 'D0-H', 'D1-A', 'D1-H']
f32 = lambda x: struct.unpack('<f', struct.pack('<f', x))[0]


def rows(control):
    signals = ([[0, 0, 0, 0], [40, 100, 200, 20], [80, 200, 100, 80], [0, 300, 0, 60]]
               if control == 0 else
               [[0, 0, 0, 0], [100, 30, 20, 100], [200, 80, 40, 200], [0, 60, 0, 300]])
    return [[f32([9, 10, 11, 12][i % 4] + signals[i // 4][d]) for d in range(4)] for i in range(16)]


def write_fcs(path, events):
    fields = {'$BEGINDATA': '00000000', '$ENDDATA': '00000000', '$NEXTDATA': '0',
              '$BYTEORD': '1,2,3,4', '$DATATYPE': 'F', '$MODE': 'L', '$PAR': '4', '$TOT': str(len(events))}
    for i, name in enumerate(names, 1):
        fields.update({f'$P{i}N': name, f'$P{i}B': '32', f'$P{i}E': '0,0', f'$P{i}R': '262144'})
    encode = lambda: ('|' + '|'.join(v for pair in fields.items() for v in pair) + '|').encode()
    data = b''.join(struct.pack('<ffff', *r) for r in events)
    start = 58 + len(encode())
    end = start + len(data) - 1
    fields.update({'$BEGINDATA': f'{start:08d}', '$ENDDATA': f'{end:08d}'})
    header = b'FCS3.1    ' + b''.join(f'{v:8d}'.encode() for v in [58, start - 1, start, end, 0, 0])
    path.write_bytes(header + encode() + data)


def expected(event, variant):
    # Matrix columns: H0=[1,.2] (or fixed-D1 [5,1]), H1=[.3,1];
    # A0=[.2,1], A1=[1,.2]. Each family is an independent scalar 2x2 solve.
    fixed = variant == 'fixed'
    a, c = (5., 1.) if fixed else (1., .2)
    det = a - .3 * c
    h0 = f32((event[1] - .3 * event[3]) / det)
    h1 = f32((a * event[3] - c * event[1]) / det)
    # Residual is a separate solve consuming rounded pre-residual values.
    h1 = f32(h1 - .2 * h0)
    if variant == 'invalid':
        # Invalid A0 is omitted; valid A1=[1,.2] remains a scalar LS solve.
        return [h0, h1, f32((event[0] + .2 * event[2]) / 1.04)]
    a0 = f32((.2 * event[0] - event[2]) / -.96)
    a1 = f32((.2 * event[2] - event[0]) / -.96)
    a1 = f32(a1 - (.3 if variant == 'baseline' else 0.) * a0)
    return [h0, a0, h1, a1]


for i in range(2):
    write_fcs(fixtures / f'mock-paired-reference-control-{i}.fcs', rows(i))
write_fcs(fixtures / 'mock-paired-reference-target.fcs', rows(0))
truth = {'events': 16, 'detectors': names, 'rows': rows(0),
         'sources': {'baseline': ['Dye0-H', 'Dye0-A', 'Dye1-H', 'Dye1-A'],
                     'invalid': ['Dye0-H', 'Dye1-H', 'Dye1-A'],
                     'restored': ['Dye0-H', 'Dye0-A', 'Dye1-H', 'Dye1-A'],
                     'fixed': ['Dye0-H', 'Dye0-A', 'Dye1-H', 'Dye1-A']},
         'expected': {v: [expected(r, v) for r in rows(0)] for v in ['baseline', 'invalid', 'restored', 'fixed']}}
(fixtures / 'paired-reference-truth.json').write_text(json.dumps(truth, indent=2) + '\n')
print('Wrote paired H/A control fixtures and independent scalar 2x2/residual float32 oracle')
