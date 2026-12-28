import test from "node:test";
import assert from "node:assert/strict";
import {logicleScale} from "../src/axis-preview.ts";
import {thresholdCursor,thresholdProjection,previewable} from "../src/threshold-preview.ts";
import type {PlotState,PlotData,Transform} from "../src/types";
const lin={type:"linear"} as const;
const plot=(x:Transform=lin,y:Transform=lin)=>({kind:"scatter",settings:{x_transform:x,y_transform:y}} as PlotState);
const data=(a:number,b:number,c:number,d:number)=>({bounds:[a,b,c,d]} as PlotData);
test("Normalized pointer is stable across offsets and resize, including bottom-up Y",()=>{
  const mid={x:.25,y:.75};
  assert.deepEqual(thresholdCursor(100,100,{left:50,top:60,width:200,height:160}),mid);
  assert.deepEqual(thresholdCursor(100,100,{left:0,top:0,width:400,height:400}),mid);
  assert.deepEqual(thresholdCursor(0,-5,{left:50,top:50,width:400,height:400}),{x:0,y:1});
  assert.deepEqual(thresholdCursor(600,600,{left:0,top:0,width:400,height:400}),{x:1,y:0});
  const project=thresholdProjection(plot(),data(30,350,19.25,395.25));
  assert.deepEqual(project(mid,"xy"),{raw:{x:110,y:301.25},ok:true});
  assert.deepEqual(project(mid,"y"),{raw:{x:undefined,y:301.25},ok:true});
});
test("Log10, Bi and Asinh use exactly the displayed scales, independent of axis position",()=>{
  const logicle={type:"logicle",t:262144,w:.5,m:4.5,a:0} as const;
  const project=thresholdProjection(plot({type:"log10"},logicle),data(-2,6,0,1));
  const point={x:.75,y:logicleScale(logicle).forward(94.00123)};
  const result=project(point,"xy");
  assert.ok(result.ok);
  assert.equal(result.raw.x,10000);
  assert.ok(Math.abs(result.raw.y!-94.00123)<1e-6);
  const curve=thresholdProjection(plot({type:"asinh",cofactor:5}),data(-4,4,0,1));
  assert.ok(Math.abs(curve({x:.75,y:0},"x").raw.x!-Math.sinh(2)*5)<1e-10);
});
test("No pin when the requested coordinates fall outside the preview domain",()=>{
  const proj=thresholdProjection(plot(),data(10,5e8,-10,20));
  assert.ok(proj({x:0,y:0},"x").ok);
  assert.ok(proj({x:1,y:1},"xy").ok);
  assert.equal(proj({x:0,y:0},"xy").ok,false);
  assert.equal(proj({x:NaN,y:1},"x").ok,false);
  assert.equal(thresholdProjection(plot(),data(0,500000001,0,1))({x:1,y:0},"x").ok,false);
});
test("Histogram counts cannot be selected, unusable views are rejected",()=>{
  const histogram={...plot(),kind:"histogram"} as const;
  const row=data(0,100,0,0);
  assert.ok(previewable(histogram,row));
  assert.equal(previewable(plot(),row),false);
  const p=thresholdProjection(histogram,row),q={x:.6,y:.5};
  assert.ok(p(q,"x").ok);
  assert.equal(p(q,"y").ok,false);
  assert.equal(p(q,"xy").ok,false);
  for(const d of [data(10,0,0,5),data(0,1,0,Infinity),{...data(1,2,0,1),available:false}]){
    assert.equal(previewable(plot(),d),false);
  }
  assert.equal(previewable({...plot(),kind:"spectrum"},data(0,2,0,3)),false);
})
