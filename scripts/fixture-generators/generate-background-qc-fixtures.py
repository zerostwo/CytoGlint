#!/usr/bin/env python3
"""Interleaved H/A channels; independent, scalar staged compensation oracle."""
import json
import math
import struct
from pathlib import Path

root = Path(__file__).resolve().parents[1] / 'fixtures'
f32 = lambda x: struct.unpack('<f', struct.pack('<f', x))[0]
detectors = ['D1-H', 'D1-A', 'D2-H', 'D2-A']
rows = [[f32((i-60)*1.3), f32(80+math.sin(i*.07)*45+i*.6),
         f32(50+math.cos(i*.11)*35+i*.4), f32((i-90)*2.1)] for i in range(512)]
background = [5., 7., 10., 11.]

def write(name, values):
    fields = {'$BEGINDATA':'00000000', '$ENDDATA':'00000000', '$NEXTDATA':'0',
              '$BYTEORD':'1,2,3,4', '$DATATYPE':'F', '$MODE':'L', '$PAR':'4', '$TOT':str(len(values))}
    for i, name_ in enumerate(detectors, 1):
        fields.update({f'$P{i}N':name_, f'$P{i}B':'32', f'$P{i}E':'0,0', f'$P{i}R':'262144'})
    encode = lambda: ('|'+'|'.join(x for pair in fields.items() for x in pair)+'|').encode()
    data = b''.join(struct.pack('<4f', *v) for v in values)
    start = 58+len(encode()); end = start+len(data)-1
    fields.update({'$BEGINDATA':f'{start:08d}', '$ENDDATA':f'{end:08d}'})
    header = b'FCS3.1    '+b''.join(f'{v:8d}'.encode() for v in [58,start-1,start,end,0,0])
    (root/name).write_bytes(header+encode()+data)

write('mock-background-qc.fcs', rows)
write('mock-background-qc-unstained.fcs', [background]*64)
source_matrix = [[1,.2,0,0], [0,0,1,.3], [.25,1,0,0], [0,0,.15,1]]
residual = [[1,.04,0,0], [.08,1,0,0], [0,0,1,-.03], [0,0,.12,1]]
gain = [200.,200.,300.,300.]
raw_gain = [50.,50.,100.,100.]
old_qc = [2.,3.,.5,4.]
new_qc = [1.,2.,2.,.5]
common_gain = [150.,150.,125.,125.]
common_qc = [1.5,.4,.8,2.]
matrix = [[v*gain[i]/100 for v in row] for i,row in enumerate(source_matrix)]
for j in range(4):
    peak = max(row[j] for row in matrix)
    for row in matrix: row[j] /= peak

def solve(m, y):
    d = m[0][0]*m[1][1]-m[0][1]*m[1][0]
    return [(m[1][1]*y[0]-m[0][1]*y[1])/d, (m[0][0]*y[1]-m[1][0]*y[0])/d]

cases = {}
for case, enabled in [('plain', []), ('height', [0,2]), ('area', [1,3]), ('both', [0,1,2,3])]:
    # Two explicit transfer stages; never use the application solver as oracle.
    middle = [v*common_gain[i]/raw_gain[i]*(common_qc[i]/old_qc[i] if i in enabled else 1) for i,v in enumerate(background)]
    bg = [v*gain[i]/common_gain[i]*(new_qc[i]/common_qc[i] if i in enabled else 1) for i,v in enumerate(middle)]
    expected = []
    for values in rows:
        derived = []
        for indices, sources in [([0,2],[0,1]), ([1,3],[2,3])]:
            block = [[matrix[i][j] for j in sources] for i in indices]
            unmixed = solve(block, [values[i]-bg[i] for i in indices])
            stage = [f32(v+bg[i]) for v,i in zip(unmixed,indices)]
            derived.extend(f32(v) for v in solve([[residual[i][j] for j in sources] for i in sources], stage))
        expected.append(derived)
    cases[case] = {'background':bg, 'expected':expected}
truth = {'events':len(rows), 'detectors':detectors, 'sources':['X-H','Y-H','X-A','Y-A'],
         'matrix':matrix, 'source_matrix':source_matrix, 'residual':residual,
         'raw_background':background, 'cases':cases}
(root/'background-qc-truth.json').write_text(json.dumps(truth,indent=2)+'\n')
print('512 interleaved H/A events, background and four independent staged oracles written')
