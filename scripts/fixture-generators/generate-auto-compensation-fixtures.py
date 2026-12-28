#!/usr/bin/env python3
"""Independent two-color controls and mixed target; no vendor fixture dependency."""
import json
import struct
from pathlib import Path

root = Path(__file__).resolve().parents[1] / 'fixtures'
def write_fcs(filename, names, rows):
    data = b''.join(struct.pack('<4f', *row) for row in rows)
    fields = {'$BEGINANALYSIS':'0','$ENDANALYSIS':'0','$BEGINSTEXT':'0','$ENDSTEXT':'0','$BEGINDATA':'00000000','$ENDDATA':'00000000','$NEXTDATA':'0','$BYTEORD':'1,2,3,4','$DATATYPE':'F','$MODE':'L','$PAR':'4','$TOT':str(len(rows)),'$FIL':filename}
    for i,name in enumerate(names,1):
        fields.update({f'$P{i}N':name,f'$P{i}B':'32',f'$P{i}E':'0,0',f'$P{i}R':'262144'})
    encode=lambda: ('|'+'|'.join(part for item in fields.items() for part in item)+'|').encode('ascii')
    start=58+len(encode());end=start+len(data)-1
    fields['$BEGINDATA']=f'{start:08d}';fields['$ENDDATA']=f'{end:08d}'
    header=b'FCS3.1    '+b''.join(f'{n:8d}'.encode('ascii') for n in [58,start-1,start,end,0,0])
    (root/filename).write_bytes(header+encode()+data)

for source in [0,1]:
    rows=[]
    for i in range(10000):
        positive=i>=5000
        a=10+(1000 if positive and source==0 else 0)
        b=20+(1000 if positive and source==1 else 0)
        rows.append([1.25 if positive else .25,1,a+.1*b,.2*a+b])
    names=['FSC-A','SSC-A','FL1-A','FL2-A']
    if source==1:
        order=[3,1,0,2];names=[names[i] for i in order];rows=[[row[i] for i in order] for row in rows]
    write_fcs(f'mock-auto-comp-fl{source+1}.fcs',names,rows)
rows=[]
for i in range(10000):
    a=100+i%100;b=200+(i*7)%100
    rows.append([1,1,a+.1*b,.2*a+b])
write_fcs('mock-auto-comp-target.fcs',['FSC-A','SSC-A','FL1-A','FL2-A'],rows)
truth={'events_per_file':10000,'events_per_control_population':5000,'detector_by_source_matrix':[[1,.1],[.2,1]],'display_source_by_target_percent':[[100,20],[10,100]],'target_original_sources':'A=100+i%100; B=200+(i*7)%100; observed=[A+0.1B,0.2A+B]','target_corrected_means':[149.5,249.5],'control_gates':'FSC-A range 0..1 negative, 1..2 positive','controls':'A=10,B=20 negative; +1000 in selected source for positive; FL2 file channel order [FL2-A,SSC-A,FSC-A,FL1-A]'}
(root/'auto-compensation-truth.json').write_text(json.dumps(truth,indent=2)+'\n')
print(json.dumps(truth,indent=2))
