#!/usr/bin/env python3
"""Independent two-detector single-dye LS/background fixture."""
import json,struct,math
from pathlib import Path
root=Path(__file__).resolve().parents[1]/'fixtures'
f32=lambda x:struct.unpack('<f',struct.pack('<f',x))[0]
rows=[[f32((i-40)*1.25),f32(20+math.sin(i*.17)*25+i*.11)]for i in range(512)]
fields={'$BEGINDATA':'00000000','$ENDDATA':'00000000','$NEXTDATA':'0','$BYTEORD':'1,2,3,4','$DATATYPE':'F','$MODE':'L','$PAR':'2','$TOT':str(len(rows))}
for i in (1,2):fields.update({f'$P{i}N':f'D{i}-A',f'$P{i}B':'32',f'$P{i}E':'0,0',f'$P{i}R':'262144'})
encode=lambda:('|'+'|'.join(v for pair in fields.items()for v in pair)+'|').encode()
data=b''.join(struct.pack('<ff',*r)for r in rows);start=58+len(encode());end=start+len(data)-1;fields.update({'$BEGINDATA':f'{start:08d}','$ENDDATA':f'{end:08d}'})
header=b'FCS3.1    '+b''.join(f'{v:8d}'.encode()for v in [58,start-1,start,end,0,0]);(root/'mock-choices.fcs').write_bytes(header+encode()+data)
# Analytic one-column least squares, followed by the documented normalization-detector addback.
backgrounds={'none':[0,0],'cells':[10,20],'beads':[1,2]}
expected={name:[((y[0]-bg[0])+.2*(y[1]-bg[1]))/1.04+bg[0]for y in rows]for name,bg in backgrounds.items()}
(root/'choices-truth.json').write_text(json.dumps({'events':len(rows),'detectors':['D1-A','D2-A'],'rows':rows,'backgrounds':backgrounds,'expected':expected,'orthogonal_score':.2/math.sqrt(1.04)},indent=2)+'\n');print('512 original events and independent background oracle written')
