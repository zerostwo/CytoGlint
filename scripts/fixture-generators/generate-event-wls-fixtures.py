#!/usr/bin/env python3
"""Independent noisy three-detector/two-source reference for event WLS.

Truth uses a closed-form 2x2 weighted normal-system calculation, independently
of the Rust QR/SVD implementation. Inputs are rounded to FCS float32 first.
"""
import json, math, struct
from pathlib import Path
root=Path(__file__).resolve().parents[1]/'fixtures'
f32=lambda x:struct.unpack('<f',struct.pack('<f',x))[0]
a=[[1,.12],[.25,1],[.65,.45]]
models=[{'mfi0':50,'sd0':20,'cv_limit':.005,'alpha':.8,'beta':.5},None,{'mfi0':0,'sd0':12,'cv_limit':.002,'alpha':1.2,'beta':.5}]
def solve(y, models=None):
    q=[]
    for i,value in enumerate(y):
        z=abs(value);m=models[i] if models else None
        d=10+math.sqrt(z) if m is None else m['sd0']+m['cv_limit']*z+m['alpha']*max(z-m['mfi0'],0)**m['beta']
        q.append(1/(d*d))
    g00=sum(q[i]*a[i][0]**2 for i in range(3));g01=sum(q[i]*a[i][0]*a[i][1] for i in range(3));g11=sum(q[i]*a[i][1]**2 for i in range(3))
    b0=sum(q[i]*a[i][0]*y[i] for i in range(3));b1=sum(q[i]*a[i][1]*y[i] for i in range(3));det=g00*g11-g01*g01
    return [f32((g11*b0-g01*b1)/det),f32((g00*b1-g01*b0)/det)]
rows=[];expected=[]
for i in range(10000):
    latent=[(i%200-40)*31.5,math.sin(i*.071)*1700+(i%19)*21]
    y=[f32(sum(a[d][j]*latent[j] for j in range(2))+math.sin(i*.19+d*.71)*(25+abs(latent[d%2])*.08)) for d in range(3)]
    default=solve(y);custom=solve(y,models);residual=[f32((custom[0]-.15*custom[1])/1.0075),f32((custom[1]+.05*custom[0])/1.0075)]
    rows.append(y);expected.append([*default,*custom,*residual])
def write_fcs(name,names,rows):
    data=b''.join(struct.pack('<'+'f'*len(names),*row) for row in rows)
    fields={'$BEGINDATA':'00000000','$ENDDATA':'00000000','$NEXTDATA':'0','$BYTEORD':'1,2,3,4','$DATATYPE':'F','$MODE':'L','$PAR':str(len(names)),'$TOT':str(len(rows)),'$FIL':name}
    for i,label in enumerate(names,1): fields.update({f'$P{i}N':label,f'$P{i}B':'32',f'$P{i}E':'0,0',f'$P{i}R':'262144'})
    encode=lambda:('|'+'|'.join(v for pair in fields.items() for v in pair)+'|').encode('ascii')
    start=58+len(encode());end=start+len(data)-1;fields.update({'$BEGINDATA':f'{start:08d}','$ENDDATA':f'{end:08d}'})
    header=b'FCS3.1    '+b''.join(f'{n:8d}'.encode('ascii') for n in [58,start-1,start,end,0,0])
    (root/name).write_bytes(header+encode()+data)
write_fcs('mock-event-wls.fcs',['V1-A','V2-A','V3-A'],rows)
write_fcs('mock-event-wls-reordered.fcs',['V3-A','V1-A','V2-A'],[[r[2],r[0],r[1]] for r in rows])
write_fcs('mock-event-wls-expected.fcs',['Default A','Default B','Custom A','Custom B','Residual A','Residual B'],expected)
truth={'events':len(rows),'matrix':a,'models':models,'residual_matrix':[[1,.15],[-.05,1]],'source_names':['Dye A','Dye B'],'expected_columns':['Default A','Default B','Custom A','Custom B','Residual A','Residual B'],'notes':'Synthetic noisy signed events, independent analytic 2x2 solve; not vendor runtime truth.'}
(root/'event-wls-truth.json').write_text(json.dumps(truth,indent=2)+'\n')
print(json.dumps(truth,indent=2))
