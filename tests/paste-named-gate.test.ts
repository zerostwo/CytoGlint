import {isGeometricGate} from "../src/types.ts";
import assert from "node:assert/strict";
import test from "node:test";
import {gateForCopy} from "../src/gate-transfer.ts";
import {gatePasteReview, pasteReviewedGate} from "../src/paste-named-gate.ts";
import {IncompletePaste} from "../src/home-clipboard.ts";
import type {Workspace, Sample, GateInput, PlotState, GeometricGate} from "../src/types.ts";

function scenario() {
  const samples = ["a","b","c","d"].map((id,i) => {
    const plot: PlotState = {
      id:"plot"+id, name:"Overview", kind:"scatter", order:0, visible:true,
      population_gate_id:null, selected_gate_id:i<2?"gate"+id:null,
      settings:{x:0,y:1,x_transform:{type:"linear"},y_transform:{type:"linear"},max_points:512}
    };
    const gate: GeometricGate = {
      ...plot.settings, id:"gate"+id, name:"Region", owner_plot_id:plot.id, parent_id:null, dynamic_axes:true,
      shape:{type:"rectangle", x_min:i, x_max:4,y_min:2,y_max:3},count:1,percent_total:50,percent_parent:50
    };
    return {id,name:id,plots:[plot],gates:i<2?[gate]:[],active_plot_id:plot.id,
      channels:[{name:"X",range:100},{name:"Y",range:100}]} as Sample;
  });
  const w={samples} as Workspace;
  const clip=gateForCopy(samples[0].plots[0],samples[0])!;
  const ids=["b","c","d"];
  const plan=gatePasteReview(w,clip,ids,undefined,false);
  const writes: unknown[]=[];
  const engine={
    addGate:async(input:GateInput)=>{writes.push(input);return w;},
    setGate:async(id:string,input:unknown)=>{writes.push([id,input]);return w;}
  };
  return {w,clip,ids,plan,writes,engine};
}

test("preserve the receiver ID on replacement and exact name on creation",async()=>{
  const {w,clip,ids,plan,writes,engine}=scenario();
  await pasteReviewedGate(plan,w,ids.slice(0,2),engine,false);
  assert.deepEqual(writes,[
    ["gateb",{shape:clip.gate.shape}],
    {plot_id:"plotc",parent_id:null,name:"Region",shape:clip.gate.shape},
  ]);
});

test("nothing is sent if even the last target changed, is new, or has a fitted view",async()=>{
  const {w,clip,ids,plan,writes,engine}=scenario();
  for (const input of [["c","a"],["b","unknown"],["b","b"],[]])
    await assert.rejects(pasteReviewedGate(plan,w,input,engine,false),/changed/);
  await assert.rejects(pasteReviewedGate(plan,{...w},ids,engine,false),/changed/);
  const fitted=(s:string)=>s==="d"?"Fit":undefined;
  assert.equal(gatePasteReview(w,clip,ids,undefined,false,fitted).rows[2].action,"skip");
  assert(gatePasteReview(w,clip,ids,undefined,false,s=>s==="a"?"Fit":undefined).rows.every(r=>r.action==="skip"));
  await assert.rejects(pasteReviewedGate(plan,w,ids,engine,false,fitted),/changed/);
  w.samples[3].plots[0].name="renamed";
  await assert.rejects(pasteReviewedGate(plan,w,ids,engine,false),/changed/);
  assert.deepEqual(writes,[]);
});

test("stop after an acknowledged edit if the next write fails or its target changes",async()=>{
  for(const reject of [false,true]) {
    const {w,ids,plan,writes,engine}=scenario();
    const after=structuredClone(w);
    if(!reject) after.samples[2].plots[0].name="changed";
    const api={
      setGate:async()=>{writes.push("b");return after;},
      addGate:async(input:GateInput)=>{writes.push(input.plot_id);throw Error("synthetic");},
    };
    await assert.rejects(pasteReviewedGate(plan,w,ids,api,false),error=>{
      assert(error instanceof IncompletePaste);
      assert.equal(error.completed,1);assert.equal(error.total,3);assert.equal(error.current,after);
      return true;
    });
    assert.deepEqual(writes,reject?["b","plotc"]:["b"]);
    await assert.rejects(pasteReviewedGate(plan,w,ids,{...engine,setGate:async()=>{throw Error("first");}},false),/first/);
  }
});

function groupScenario() {
  const { w, engine, ids, writes } = scenario();
  w.named_partitions = true;
  const names = ["NW", "上右", "SW", "Fourth"];
  for (const [i,s] of w.samples.slice(0,2).entries()) {
    const g = s.gates[0] as GeometricGate;
    s.gates = names.map((name,part): GeometricGate => ({
      ...g, id:"g"+s.id+"_Q"+(part+1), name,
      shape:{type:"quadrant",center:[-2+i,0],part,rays:[[1,.35],[0,1],[-1,0],[0,-1]]}
    })).reverse();
  }
  const source = w.samples[0];
  const target = w.samples[1];
  const p = source.plots[0];
  p.selected_gate_id = source.gates[0].id;
  const clip=gateForCopy(p,source)!;
  const review=()=>gatePasteReview(w,clip,ids,undefined,false);
  const controls={...engine,addPartition:async(...args:unknown[])=>{writes.push(args);return w;}};
  return { w, ids, source, target, clip, names, review, controls, writes, engine };
}

test("a tilted partition uses native region order, and one write per target", async()=>{
  const { w, ids, clip, names, review, controls, writes }=groupScenario();
  const plan=review();
  assert.deepEqual(plan.rows.map(r=>r.action),["replace","add","add"]);
  await pasteReviewedGate(plan,w,ids.slice(0,2),controls,false);
  assert.deepEqual(writes,[
    ["gb_Q4",{shape:clip.gate.shape}],
    ["plotc","quadrant",[-2,0],[[1,.35],[0,1],[-1,0],[0,-1]],names],
  ]);
});

test("stale source peers, protected destinations, reordering, partial and duplicate matches are rejected",()=>{
  const { w, source, target, clip, review }=groupScenario();
  const gate=target.gates[1];
  const result=()=>review().rows[0].action;
  assert.equal(result(),"replace");
  gate.can_rename=false;
  assert.equal(result(),"skip");
  gate.can_rename=true;
  target.gates[1]={...gate,id:"g_other_Q3"};
  assert.equal(result(),"skip");
  target.gates[1]=gate;
  const last=target.gates.pop() as GeometricGate;
  assert.equal(result(),"skip");
  target.gates.push(last,{...last,id:"other",owner_plot_id:null});
  assert.equal(result(),"skip");
  target.gates.pop();
  [last.name,gate.name]=[gate.name,last.name];
  assert.equal(result(),"skip");
  [last.name,gate.name]=[gate.name,last.name];
  assert.equal(result(),"replace");
  const s=source.gates[2];
  s.can_delete=false;
  assert.equal(result(),"skip");
  s.can_delete=true;
  s.name="another";
  assert(review().rows.every(r=>r.action==="skip"));
  assert.equal(clip.partitionMembers![1].name,"上右");
  s.name="上右";
  assert.equal(result(),"replace");
  w.samples[1].plots[0].visible=false;
  assert.equal(result(),"skip");
});

test("changed destination split or missing engine support aborts the entire selection before any write",async()=>{
  const { w, ids, target, review, controls, writes, engine }=groupScenario();
  const plan=review();
  const order=[ids[1],ids[0]];
  await assert.rejects(pasteReviewedGate(plan,w,ids,engine,false),/Engine/);
  for(const g of target.gates) if(isGeometricGate(g) && g.shape.type==="quadrant")g.shape.center[0]=5;
  assert.equal(review().rows[0].action,"replace");
  await assert.rejects(pasteReviewedGate(plan,w,order,controls,false),/changed/);
  assert.deepEqual(writes,[]);
});

test("bi-range add and replace preserve the exact side of zero, including when copied from M1",async()=>{
  const { w, ids, source, target, controls, writes }=groupScenario();
  for(const s of w.samples){
    s.plots[0].kind="histogram";
    if (!s.gates.length) continue;
    const g=s.gates[0] as GeometricGate;
    s.gates=[
      {...g,id:"g"+s.id+"_M1",name:"Low",shape:{type:"range",min:-Number.MAX_VALUE,max:s===source?-Number.MIN_VALUE:.9999999999999999}},
      {...g,id:"g"+s.id+"_M2",name:"High",shape:{type:"range",min:s===source?0:1,max:Number.MAX_VALUE}},
    ];
    s.plots[0].selected_gate_id=s.gates[0].id;
  }
  const clip=gateForCopy(source.plots[0],source)!;
  const plan=gatePasteReview(w,clip,ids,undefined,false);
  await pasteReviewedGate(plan,w,ids.slice(0,2),controls,false);
  assert.deepEqual(writes,[
    [target.gates[0].id,{shape:clip.gate.shape}],["plotc","bi-range",[0,0],undefined,["Low","High"]]
  ]);
});

test("an older worker behind a current bridge cannot partially apply a replace / add batch",async()=>{
  const { w, ids, review, controls, writes }=groupScenario();
  const plan=review();
  delete w.named_partitions;
  assert(review().rows.every(row=>row.action==="skip" && row.reason?.includes("engine")));
  await assert.rejects(pasteReviewedGate(plan,w,ids,controls,false),/changed/);
  assert.deepEqual(writes,[]);
});
