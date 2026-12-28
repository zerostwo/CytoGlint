#!/usr/bin/env python3
"""Independent finite synthetic gated-reference truth; not vendor runtime output."""
import json, math, statistics, struct
from pathlib import Path
root=Path(__file__).resolve().parents[1]/'fixtures'
f32=lambda x:struct.unpack('<f',struct.pack('<f',x))[0]
noise=[v for _ in range(10) for v in [*range(-10,0),*range(1,11)]]
negative=[[f32(100+n),f32(200+2*n),f32(300+3*n)] for n in noise]
control_a=negative+[[f32(base[d]+n*(d+1)) for d in range(3)] for base in [[10100,2700,6800],[20100,5200,15300]] for n in noise]
control_b=negative+[[f32(base[d]+n*(d+1)) for d in range(3)] for base in [[1300,10200,4800],[2500,20200,9300]] for n in noise]
def reference(rows,quality,high=False):
    positive=[row for row in rows if row[quality]>(15000 if high else 1000)]
    p=[f32(statistics.median([row[d] for row in positive])) for d in range(3)]
    n=[f32(statistics.median([row[d] for row in negative])) for d in range(3)]
    delta=[max(a-b,0) for a,b in zip(p,n)];denom=max(delta)
    pm=f32(sum(row[quality] for row in positive)/len(positive));nm=f32(sum(row[quality] for row in negative)/len(negative))
    sd=math.sqrt(sum((row[quality]-nm)**2 for row in negative)/(len(negative)-1))
    return {'positive_events':len(positive),'negative_events':len(negative),'positive_centers':p,'negative_centers':n,'differences':delta,'spectrum':[x/denom for x in delta],'normalization_index':delta.index(denom),'normalization_denominator':denom,'stain_index':(pm-nm)/(2*sd)}
a=reference(control_a,0);b=reference(control_b,1);ah=reference(control_a,0,True)
matrix=[list(row) for row in zip(a['spectrum'],b['spectrum'])]
high_matrix=[list(row) for row in zip(ah['spectrum'],b['spectrum'])]
def solve(y,m):
    q=[1/(10+math.sqrt(abs(v)))**2 for v in y]
    aa=sum(q[i]*m[i][0]**2 for i in range(3));ab=sum(q[i]*m[i][0]*m[i][1] for i in range(3));bb=sum(q[i]*m[i][1]**2 for i in range(3))
    ay=sum(q[i]*m[i][0]*y[i] for i in range(3));by=sum(q[i]*m[i][1]*y[i] for i in range(3));det=aa*bb-ab*ab
    return [f32((bb*ay-ab*by)/det),f32((aa*by-ab*ay)/det)]
target=[];expected=[]
for i in range(2000):
    latent=[(i%150-25)*35.5,math.sin(i*.05)*2200]
    y=[f32(sum(matrix[d][j]*latent[j] for j in range(2))+math.sin(i*.2+d)*30) for d in range(3)]
    original=solve(y,matrix);changed=solve(y,high_matrix)
    residual=[f32((changed[0]-.15*changed[1])/1.0075),f32((changed[1]+.05*changed[0])/1.0075)]
    target.append(y);expected.append([*original,*changed,*residual])
def write_fcs(name,names,rows):
    data=b''.join(struct.pack('<'+'f'*len(names),*row) for row in rows)
    fields={'$BEGINDATA':'00000000','$ENDDATA':'00000000','$NEXTDATA':'0','$BYTEORD':'1,2,3,4','$DATATYPE':'F','$MODE':'L','$PAR':str(len(names)),'$TOT':str(len(rows)),'$FIL':name}
    for i,label in enumerate(names,1):fields.update({f'$P{i}N':label,f'$P{i}B':'32',f'$P{i}E':'0,0',f'$P{i}R':'262144'})
    encode=lambda:('|'+'|'.join(v for pair in fields.items() for v in pair)+'|').encode('ascii')
    start=58+len(encode());end=start+len(data)-1;fields.update({'$BEGINDATA':f'{start:08d}','$ENDDATA':f'{end:08d}'})
    header=b'FCS3.1    '+b''.join(f'{n:8d}'.encode('ascii') for n in [58,start-1,start,end,0,0])
    (root/name).write_bytes(header+encode()+data)
names=['V1-A','V2-A','V3-A']
for label,rows in [('a',control_a),('b',control_b),('negative',negative),('target',target)]:write_fcs(f'mock-reference-{label}.fcs',names,rows)
write_fcs('mock-reference-reordered.fcs',[names[2],names[0],names[1]],[[r[2],r[0],r[1]] for r in target])
write_fcs('mock-reference-expected.fcs',['Initial A','Initial B','Changed A','Changed B','Residual A','Residual B'],expected)
truth={'events':len(target),'detectors':names,'sources':['Dye A','Dye B'],'matrix':matrix,'high_matrix':high_matrix,'controls':[a,b],'high_control':ah,'residual_matrix':[[1,.15],[-.05,1]],'note':'Independent Python median/sample-SD and analytic 2x2 event-weighted solve on float32 inputs; synthetic only.'}
(root/'reference-truth.json').write_text(json.dumps(truth,indent=2)+'\n');print(json.dumps(truth,indent=2))
