import test from "node:test";
import assert from "node:assert/strict";
import type {GeometricGate,PlotState,Sample,Workspace} from "../src/types.ts";
import {copySelection,gateCount,pasteSelection,IncompletePaste} from "../src/home-clipboard.ts";

const axes={x:0,y:1,x_transform:{type:"linear"},y_transform:{type:"linear"}} as const;
const plot={id:"p",kind:"scatter",settings:axes,population_gate_id:null} as PlotState;
const gate=(id:string):GeometricGate=>({
  ...axes,id,name:id,owner_plot_id:"p",parent_id:null,dynamic_axes:true,
  shape:{type:"rectangle",x_min:1,x_max:5,y_min:4,y_max:8},count:2,percent_parent:null,percent_total:null
});
function sample(){
  return {id:"s",channels:[{name:"X"},{name:"Y"}],gates:[gate("a"),gate("b")]} as Sample;
}
test("Home clipboard rejects incomplete and cross-plot selections without reducing them to one gate",()=>{
  const s=sample();
  for(const ids of [[],["a","a"],["a","missing"]])assert.equal(copySelection(plot,s,ids),undefined);
  for(const patch of [{owner_plot_id:"other"},{parent_id:"a"},{available:false},{dynamic_axes:false}]){
    s.gates[1]={...gate("b"),...patch};
    assert.equal(copySelection(plot,s,["a","b"]),undefined);
  }
});
test("Home clipboard copies linked siblings once and preserves independent edits in selection order",async()=>{
  const s=sample();
  s.gates.push({...gate("g8_M1"),shape:{type:"range",min:-Number.MAX_VALUE,max:-Number.MIN_VALUE}},
    {...gate("g8_M2"),shape:{type:"range",min:0,max:Number.MAX_VALUE}});
  const clip=copySelection(plot,s,["g8_M2","a","g8_M1","b"])!;
  assert.equal(gateCount(clip),4);
  const called:string[]=[];
  const state=await pasteSelection(clip,async item=>{
    called.push(item.partition?.kind??item.gate.id);
    return {active_id:item.gate.id} as Workspace;
  });
  assert.deepEqual(called,["bi-range","a","b"]);assert.equal(state.active_id,"b");
});
test("Home paste stops on the first rejected edit and exposes only the last accepted state",async()=>{
  const s=sample();s.gates.push(gate("c"));
  const clip=copySelection(plot,s,["a","b","c"])!;
  const calls:string[]=[];
  const view={} as Workspace;
  await assert.rejects(pasteSelection(clip,async item=>{
    calls.push(item.gate.id);
    if(item.gate.id==="b")throw Error("blocked");return view;
  }),err=>err instanceof IncompletePaste && err.current===view && err.completed===1 && err.total===3);
  assert.deepEqual(calls,["a","b"]);
  clip.additional![0].axes="stale";
  await assert.rejects(pasteSelection(clip,async()=>{calls.push("bad");return view;}),/axes/);
  assert.equal(calls.length,2);
});
