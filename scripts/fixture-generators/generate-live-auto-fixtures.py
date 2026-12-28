#!/usr/bin/env python3
"""Controls with independently known source rows for gate-change replay tests."""
import json
import struct
from pathlib import Path

root = Path(__file__).resolve().parents[1] / 'fixtures'
def write_fcs(filename, names, rows):
    data=b''.join(struct.pack('<4f',*row) for row in rows)
    fields={'$BEGINDATA':'00000000','$ENDDATA':'00000000','$NEXTDATA':'0','$BYTEORD':'1,2,3,4','$DATATYPE':'F','$MODE':'L','$PAR':'4','$TOT':str(len(rows)),'$FIL':filename}
    for i,name in enumerate(names,1):fields.update({f'$P{i}N':name,f'$P{i}B':'32',f'$P{i}E':'0,0',f'$P{i}R':'262144'})
    encode=lambda: ('|'+'|'.join(part for item in fields.items() for part in item)+'|').encode('ascii')
    start=58+len(encode());end=start+len(data)-1
    fields['$BEGINDATA']=f'{start:08d}';fields['$ENDDATA']=f'{end:08d}'
    header=b'FCS3.1    '+b''.join(f'{n:8d}'.encode('ascii') for n in [58,start-1,start,end,0,0])
    (root/filename).write_bytes(header+encode()+data)

for source in [0,1]:
    rows=[]
    for band in range(3):
        # Common negative [12,22]. Each positive has +1000 in its source axis;
        # the two positive bands encode distinct known spillover coefficients.
        a,b=12.,22.
        if band:
            if source==0:a+=1000;b+=200 if band==1 else 400
            else:b+=1000;a+=100 if band==1 else 300
        rows.extend([[band+.25,1.,a,b] for _ in range(5000)])
    names=['FSC-A','SSC-A','FL1-A','FL2-A']
    if source==1:
        order=[3,1,0,2];names=[names[i] for i in order];rows=[[r[i] for i in order] for r in rows]
    write_fcs(f'mock-live-auto-fl{source+1}.fcs',names,rows)
rows=[[.25,1.,12.,22.]]*5000+[[1.25,1.,60.,72.]]*5000
write_fcs('mock-live-auto-negative.fcs',['FSC-A','SSC-A','FL1-A','FL2-A'],rows)
truth={'events_per_stained_control':15000,'events_per_band':5000,'bands':'FSC-A 0..1 negative; 1..2 initial positive; 2..3 alternate positive','initial_matrix':[[1,.1],[.2,1]],'alternate_matrix':[[1,.3],[.4,1]],'universal_negative_initial':[12,22],'universal_negative_alternate':[60,72],'initial_positives':[[1012,222],[112,1022]],'alternate_shared_negative_expected_source_rows':[[1,150/952],[52/950,1]],'target_fixture':'mock-auto-comp-target.fcs from the preceding independent fixture generator'}
(root/'live-auto-compensation-truth.json').write_text(json.dumps(truth,indent=2)+'\n')
print(json.dumps(truth,indent=2))
