#!/usr/bin/env python3
"""Independent analytic background-unmix truth using raw float32 fixture events."""
import json,math,struct
from pathlib import Path
root=Path(__file__).resolve().parents[1]/'fixtures'
f32=lambda x:struct.unpack('<f',struct.pack('<f',x))[0]
truth=json.loads((root/'reference-truth.json').read_text());matrix=truth['matrix'];background=[100,200,300];changed=[105.5,211,316.5]
raw=(root/'mock-reference-target.fcs').read_bytes();start=int(raw[26:34]);rows=[list(row) for row in struct.iter_unpack('<fff',raw[start:])]
def solve(y,b,method='event',c=None,wrong=False):
    centered=[y[i]-b[i] for i in range(3)]
    q=[1/(10+math.sqrt(abs(v)))**2 for v in (centered if wrong else y)] if method=='event' else [1,1,1]
    aa=sum(q[i]*matrix[i][0]**2 for i in range(3));ab=sum(q[i]*matrix[i][0]*matrix[i][1] for i in range(3));bb=sum(q[i]*matrix[i][1]**2 for i in range(3))
    ay=sum(q[i]*matrix[i][0]*centered[i] for i in range(3));by=sum(q[i]*matrix[i][1]*centered[i] for i in range(3));det=aa*bb-ab*ab
    output=[(bb*ay-ab*by)/det,(aa*by-ab*ay)/det]
    return [f32(value+(c[i] if c else 0)) for i,value in enumerate(output)]
measured=[];expected=[];wrong_difference=0
for row in rows:
    y=[f32(v+background[i]) for i,v in enumerate(row)]
    event=solve(y,background);ls=solve(y,background,'ls',background[:2]);explicit=solve(y,background,'event',[13.25,-22.75]);updated=solve(y,changed)
    residual=[f32((event[0]-.15*event[1])/1.0075),f32((event[1]+.05*event[0])/1.0075)]
    wrong_difference=max(wrong_difference,max(abs(a-b) for a,b in zip(event,solve(y,background,wrong=True))))
    measured.append(y);expected.append([*event,*ls,*explicit,*residual,*updated])
def write(name,names,rows):
    data=b''.join(struct.pack('<'+'f'*len(names),*row) for row in rows)
    fields={'$BEGINDATA':'00000000','$ENDDATA':'00000000','$NEXTDATA':'0','$BYTEORD':'1,2,3,4','$DATATYPE':'F','$MODE':'L','$PAR':str(len(names)),'$TOT':str(len(rows)),'$FIL':name}
    for i,label in enumerate(names,1):fields.update({f'$P{i}N':label,f'$P{i}B':'32',f'$P{i}E':'0,0',f'$P{i}R':'262144'})
    encode=lambda:('|'+'|'.join(v for pair in fields.items() for v in pair)+'|').encode('ascii')
    start=58+len(encode());end=start+len(data)-1;fields.update({'$BEGINDATA':f'{start:08d}','$ENDDATA':f'{end:08d}'})
    (root/name).write_bytes(b'FCS3.1    '+b''.join(f'{n:8d}'.encode('ascii') for n in [58,start-1,start,end,0,0])+encode()+data)
write('mock-background-target.fcs',truth['detectors'],measured)
write('mock-background-reordered.fcs',['V3-A','V1-A','V2-A'],[[row[2],row[0],row[1]] for row in measured])
write('mock-background-expected.fcs',['Event A','Event B','LS A','LS B','Explicit A','Explicit B','Residual A','Residual B','Updated A','Updated B'],expected)
output={'events':len(rows),'matrix':matrix,'background':background,'changed_background':changed,'normalization_indices':[0,1],'explicit_addback':[13.25,-22.75],'residual_matrix':truth['residual_matrix'],'wrong_post_subtraction_weight_max_difference':wrong_difference,'note':'Independent Python analytic 2x2 solve. Weights use measured y before subtraction; c added before float32; residual after float32. Synthetic, not NovoExpress execution.'}
assert wrong_difference>1
(root/'background-truth.json').write_text(json.dumps(output,indent=2)+'\n');print(json.dumps(output,indent=2))
