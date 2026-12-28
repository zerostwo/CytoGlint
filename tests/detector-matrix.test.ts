import test from 'node:test';
import assert from 'node:assert/strict';
import {detectorsInMatrix,detectorCellRatio,detectorCellPair,detectorDisplayNames,type DetectorMatrixLayout} from '../src/detector-matrix.ts';
const source={id:'FL2',name:'FL2',parameters:[1,3,5] as [number,number,number]},target={id:'FL1',name:'FL1',parameters:[0,2,4] as [number,number,number]};
const indices=new Map(Array.from({length:6},(_,i)=>[i,i]));
const model=(h:number,a:number,bare:number)=>{const m=Array.from({length:6},(_,r)=>Array.from({length:6},(_,c)=>Number(r===c)));m[0][1]=h;m[2][3]=a;m[4][5]=bare;return m;};
const layout:DetectorMatrixLayout={third_party:true,detectors:[source,target]};

test('collapsed getter falls through exact zero or missing pulse pairs before applying the display threshold',()=>{
 assert.equal(detectorCellRatio(source,target,model(0,.2,.3),indices),.2);
 assert.equal(detectorCellRatio(source,target,model(0,0,.3),indices),.3);
 assert.equal(detectorCellRatio(source,target,model(1e-11,.2,.3),indices),0);
 assert.equal(detectorCellRatio(source,target,model(1e-10,.2,.3),indices),1e-10);
 assert.equal(detectorCellRatio(source,target,model(-1e-11,-.2,.3),indices),0);
 assert.equal(detectorCellRatio(source,target,model(.1,.2,.3),new Map([[2,2],[3,3]])),.2);
});
test('same displayed A fallback confirms through the complete H write pair without changing the supplied text',()=>{
 const matrix=model(0,.2,.3);const displayed=String(detectorCellRatio(source,target,matrix,indices)*100);
 assert.equal(displayed,'20');assert.deepEqual(detectorCellPair(source,target,layout,indices),{source:1,target:0,source_channel:1,target_channel:0});
 assert.equal(matrix[0][1],0); // Mapping is pure and does not prewrite a hidden H cell.
});
test('native getter permits bare fallback, but native editing never chooses bare-only pairs',()=>{
 const bare=new Map([[4,4],[5,5]]);
 assert.equal(detectorCellRatio(source,target,model(0,0,.3),bare),.3);
 assert.equal(detectorCellPair(source,target,{...layout,third_party:false},bare),null);
 assert.equal(detectorCellPair(source,target,layout,bare)?.source,5);
});
test('mixed H/A detectors retain rows, diagonal defaults and readonly missing off-diagonal pairs',()=>{
 const mixed:DetectorMatrixLayout={third_party:true,detectors:[{id:'A',name:'A',parameters:[0,null,null]},{id:'B',name:'B',parameters:[null,1,null]}]};
 const map=new Map([[0,0],[1,1]]),[a,b]=detectorsInMatrix(mixed,map);
 assert.equal(detectorCellRatio(a,a,[[1,0],[0,1]],new Map()),1);
 assert.equal(detectorCellRatio(a,b,[[1,0],[0,1]],map),0);assert.equal(detectorCellPair(a,b,mixed,map),null);
 assert.equal(detectorCellPair(a,a,mixed,map),null);
});
test('backend row order and full matrix mapping are retained independently of plot family or matrix ordering',()=>{
 assert.deepEqual(detectorsInMatrix(layout,indices).map(d=>d.id),['FL2','FL1']);
 const map=new Map([[1,0],[0,1],[3,2],[2,3]]),matrix=[[1,0,0,0],[.17,1,0,0],[0,0,1,0],[0,0,.3,1]];
 assert.equal(detectorCellRatio(source,target,matrix,map),.17);
 assert.deepEqual(detectorCellPair(source,target,layout,map,(t,s)=>t===3&&s===2),{source:2,target:3,source_channel:3,target_channel:2});
 assert.deepEqual(detectorsInMatrix(layout,new Map()).map(d=>d.id),['FL2','FL1']);
 assert.equal(detectorCellRatio(source,target,[],new Map()),0);
 assert.equal(detectorCellPair(source,target,layout,new Map()),null);
});
test('duplicate labels remain distinguishable by exact detector identity',()=>{
 assert.deepEqual([...detectorDisplayNames([{...source,name:'PE'},{...target,name:'PE'}]).values()],['PE (FL2)','PE (FL1)']);
 assert.equal(detectorDisplayNames([source]).get('FL2'),'FL2');
});


test('diagonal reads explicit H values and falls through missing or minus-one sentinels before the final threshold',()=>{
 const matrix=model(0,0,0);
 matrix[1][1]=.75;matrix[3][3]=.8;matrix[5][5]=.9;
 assert.equal(detectorCellRatio(source,source,matrix,indices),.75);
 matrix[1][1]=-1;assert.equal(detectorCellRatio(source,source,matrix,indices),.8);
 matrix[3][3]=-1;assert.equal(detectorCellRatio(source,source,matrix,indices),.9);
 matrix[5][5]=-1;assert.equal(detectorCellRatio(source,source,matrix,indices),-1);
 assert.equal(detectorCellRatio(source,source,matrix,new Map([[1,1],[3,3]])),-1);
 assert.equal(detectorCellRatio(source,source,matrix,new Map([[1,1]])),1);
 matrix[1][1]=0;matrix[3][3]=.8;assert.equal(detectorCellRatio(source,source,matrix,indices),0);
 matrix[1][1]=1e-11;assert.equal(detectorCellRatio(source,source,matrix,indices),0);
 matrix[1][1]=-1e-11;assert.equal(detectorCellRatio(source,source,matrix,indices),0);
 matrix[1][1]=1e-10;assert.equal(detectorCellRatio(source,source,matrix,indices),1e-10);
 assert.equal(detectorCellRatio(source,source,matrix,new Map([[3,3]])),.8);
 assert.equal(detectorCellRatio(source,source,matrix,new Map()),1);
});
