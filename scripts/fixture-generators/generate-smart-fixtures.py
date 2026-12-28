#!/usr/bin/env python3
"""Known-truth acquisition and mixing fixtures; independent Python float32 oracle."""
import json, random, struct
from pathlib import Path
root=Path(__file__).resolve().parents[1]
def f32(v): return struct.unpack('<f',struct.pack('<f',v))[0]
def multiply(m,x): return [sum(a*b for a,b in zip(row,x)) for row in m]
def write_fcs(filename,names,rows):
    data=b''.join(struct.pack('<'+'f'*len(names),*row) for row in rows)
    fields={'$BEGINDATA':'00000000','$ENDDATA':'00000000','$NEXTDATA':'0','$BYTEORD':'1,2,3,4','$DATATYPE':'F','$MODE':'L','$PAR':str(len(names)),'$TOT':str(len(rows)),'$FIL':filename}
    for i,name in enumerate(names,1):fields.update({f'$P{i}N':name,f'$P{i}B':'32',f'$P{i}E':'0,0',f'$P{i}R':'262144'})
    encode=lambda: ('|'+'|'.join(v for pair in fields.items() for v in pair)+'|').encode('ascii')
    start=58+len(encode());end=start+len(data)-1
    fields.update({'$BEGINDATA':f'{start:08d}','$ENDDATA':f'{end:08d}'})
    header=b'FCS3.1    '+b''.join(f'{v:8d}'.encode('ascii') for v in [58,start-1,start,end,0,0])
    (root/'fixtures'/filename).write_bytes(header+encode()+data)
rng=random.Random(1783);n=4000;mix=[[1,.15,.03],[.2,1,.07],[.02,.08,1]];rows=[]
for e in range(n):
    truth=[rng.uniform(0,10000),20.,rng.uniform(0,200)]
    y=multiply(mix,truth);y[1]+=rng.uniform(-.5,.5)
    rows.append([f32(v) for v in y]+[f32(e/1000)])
write_fcs('mock-smart-comp.fcs',['A','B','C','Time'],rows)
qc=[];reasons=[]
for i in range(n):
    r=0;row=[1000+i%37,300+i%23,600+i%29,i/1000]
    if 800<=i<1000: row[0]+=30000;r|=4
    if i>=2000: row[3]+=((i-2000)*.01 if i<2200 else 2)
    if 2000<=i<2200:r|=8
    if i==3001:row[1]=300000;r|=2
    if i==3501:row[2]=float('nan');r|=1
    qc.append(row);reasons.append(r)
write_fcs('mock-smart-qc.fcs',['A','B','C','Time'],qc)
(root/'fixtures/smart-truth.json').write_text(json.dumps({'events':n,'matrix':mix,'baseline':[[1,.15,.03],[.17,1,.07],[.02,.08,1]],'qc_reasons':reasons,'flagged':402,'good':3598},indent=2)+'\n')
print(json.dumps({'events':n,'qc_flagged':402,'spillover_truth':.2}))
