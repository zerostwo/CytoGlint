#!/usr/bin/env python3
"""Independent calibrated two-source fixture and float32 staged analytic oracle."""
import json, math, struct
from pathlib import Path
root=Path(__file__).resolve().parents[1]/'fixtures'
f32=lambda x:struct.unpack('<f',struct.pack('<f',x))[0]
rows=[[f32((i-70)*1.7),f32(15+math.sin(i*.13)*35+i*.21)]for i in range(512)]
def write(name,rows):
 fields={'$BEGINDATA':'00000000','$ENDDATA':'00000000','$NEXTDATA':'0','$BYTEORD':'1,2,3,4','$DATATYPE':'F','$MODE':'L','$PAR':'2','$TOT':str(len(rows))}
 for i in (1,2):fields.update({f'$P{i}N':f'D{i}-A',f'$P{i}B':'32',f'$P{i}E':'0,0',f'$P{i}R':'262144'})
 encode=lambda:('|'+'|'.join(v for pair in fields.items()for v in pair)+'|').encode()
 data=b''.join(struct.pack('<ff',*r)for r in rows);start=58+len(encode());end=start+len(data)-1;fields.update({'$BEGINDATA':f'{start:08d}','$ENDDATA':f'{end:08d}'})
 header=b'FCS3.1    '+b''.join(f'{v:8d}'.encode()for v in [58,start-1,start,end,0,0]);(root/name).write_bytes(header+encode()+data)
write('mock-calibration.fcs',rows);write('mock-calibration-background.fcs',[[5.,10.]for _ in range(64)])
# R is deliberately asymmetric: detect transpose errors and forbidden gain rescaling.
residual=[[1.,.04],[.08,1.]]
def solve(m,y):
 d=m[0][0]*m[1][1]-m[0][1]*m[1][0]
 return [(m[1][1]*y[0]-m[0][1]*y[1])/d,(-m[1][0]*y[0]+m[0][0]*y[1])/d]
cases={}
for name,gain,qc in [('plain',[200,100],False),('changed',[200,200],False),('qc',[200,200],True)]:
 # Plain A source gains 100/100; B source 200/50. QC A source 1/1,
 # recipient QC 1/2. Both source columns normalize to their independent peaks.
 a=[gain[0]/100,.2*gain[1]/100*(2 if qc else 1)];a=[v/max(a)for v in a]
 b=[.1*gain[0]/200,gain[1]/50];b=[v/max(b)for v in b]
 matrix=[[a[0],b[0]],[a[1],b[1]]]
 bg=[5*gain[0]/100,10*gain[1]/100*(2 if qc else 1)]
 expected=[]
 for y in rows:
  unmixed=solve(matrix,[y[i]-bg[i]for i in range(2)])
  # App materializes the pre-residual stage in float32; include that rounding.
  stage=[f32(unmixed[i]+bg[i])for i in range(2)]
  expected.append([f32(v)for v in solve(residual,stage)])
 cases[name]={'matrix':matrix,'background':bg,'expected':expected}
(root/'calibration-truth.json').write_text(json.dumps({'events':len(rows),'rows':rows,'residual':residual,'cases':cases},indent=2)+'\n')
print('512 events, raw background and independent two-stage output oracle written')
