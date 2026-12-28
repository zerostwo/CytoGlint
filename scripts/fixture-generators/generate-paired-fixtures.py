#!/usr/bin/env python3
"""Synthetic pulse families with independent 2x2 normal-equation oracle, no engine calls."""
import json, math, struct
from pathlib import Path
root = Path(__file__).resolve().parents[1] / 'fixtures'
root.mkdir(exist_ok=True)
f32 = lambda value: struct.unpack('<f', struct.pack('<f', value))[0]
names = ['D1-H', 'D2-H', 'D3-H', 'D1-A', 'D2-A']
rows = [[f32((i-60)*1.13), f32(30+math.sin(i*.13)*45+i*.31),
         f32(20+math.cos(i*.07)*35+i*.19), f32((i-90)*2.17),
         f32(40+math.cos(i*.11)*80+i*.47)] for i in range(512)]
fields = {'$BEGINDATA':'00000000','$ENDDATA':'00000000','$NEXTDATA':'0',
          '$BYTEORD':'1,2,3,4','$DATATYPE':'F','$MODE':'L','$PAR':'5','$TOT':str(len(rows))}
for i, name in enumerate(names, 1):
    fields.update({f'$P{i}N':name,f'$P{i}B':'32',f'$P{i}E':'0,0',f'$P{i}R':'262144'})
encode = lambda: ('|'+'|'.join(value for pair in fields.items() for value in pair)+'|').encode()
data = b''.join(struct.pack('<5f', *row) for row in rows)
start = 58+len(encode()); end = start+len(data)-1
fields.update({'$BEGINDATA':f'{start:08d}','$ENDDATA':f'{end:08d}'})
header = b'FCS3.1    '+b''.join(f'{value:8d}'.encode() for value in [58,start-1,start,end,0,0])
(root/'mock-paired.fcs').write_bytes(header+encode()+data)
height = [[1,.15],[.25,1],[.55,.35]]
area = [[1,.35],[.1,1]]
rh = [[1,.04],[.08,1]]; ra = [[1,-.06],[.12,1]]
def solve(matrix, vector):
    determinant = matrix[0][0]*matrix[1][1]-matrix[0][1]*matrix[1][0]
    return [(matrix[1][1]*vector[0]-matrix[0][1]*vector[1])/determinant,
            (matrix[0][0]*vector[1]-matrix[1][0]*vector[0])/determinant]
def height_solve(matrix, measured):
    weights = [1/(10+math.sqrt(abs(value)))**2 for value in measured]
    normal = [[sum(w*row[a]*row[b] for w,row in zip(weights,matrix)) for b in range(2)] for a in range(2)]
    rhs = [sum(w*row[a]*value for w,row,value in zip(weights,matrix,measured)) for a in range(2)]
    return solve(normal,rhs)
cases = {}
for case in ['baseline','manual','quick']:
    h = [row[:] for row in height]
    residual_h = [row[:] for row in rh]
    if case == 'manual': h[2][0] = .65
    if case == 'quick': residual_h[1][0] = .11
    expected = []
    for row in rows:
        # Event-WLS is per-event rectangular H; square A falls back to LS.
        hstage = [f32(value) for value in height_solve(h,row[:3])]
        astage = [f32(value) for value in solve(area,row[3:])]
        expected.append([f32(value) for value in solve(residual_h,hstage)+solve(ra,astage)])
    cases[case] = {'height':h,'area':area,'residual_height':residual_h,'residual_area':ra,'expected':expected}
matrix = [row+[0,0] for row in height]+[[0,0]+row for row in area]
residual = [row+[0,0] for row in rh]+[[0,0]+row for row in ra]
(root/'paired-truth.json').write_text(json.dumps({'events':len(rows),'detectors':names,
    'sources':['A-H','B-H','A-A','B-A'],'matrix':matrix,'residual':residual,
    'rows':rows,'cases':cases},indent=2)+'\n')
print('512 pulse-paired events and independent scalar H-event-WLS/A-LS oracle written')
