import test from "node:test";
import assert from "node:assert/strict";
import { autoRecovery, afterAutoLink, manualRows, groupPreviewIds, autoDependents } from "../src/auto-recovery.ts";
import type { Sample, Workspace } from "../src/types";

const make=()=> {
  const samples=["a","b","c","outside","spectral"].map(id=>({
    id,name:id,compensation_group:id==="outside"?"y":"x",
    compensation_source_id:id==="b"?"a":undefined,
    compensation_control:id==="a", fcs_detector_spectral:id==="spectral",
    auto_compensation:id==="a"?{
      input:{target_sample_id:"a",controls:[]},status:"valid",
      manual_parameters:["Blue"],automatic_model:{},
    }:undefined,
  }));
  return {
    samples, explicit_experiment_hierarchy:true,
    experiment_hierarchy:{nodes:[
      {id:"control",kind:"specimen",sample_ids:["a"],parent_id:"g",scope_enabled:false,control:{kind:"ordinary",source_id:"a"}},
      {id:"g",kind:"group",sample_ids:[]},
      {id:"child",kind:"specimen",sample_ids:["b","c","spectral"],parent_id:"g"},
      {id:"outside",kind:"specimen",sample_ids:["outside"]},
    ]},
  } as unknown as Workspace;
};
test("single owner is bound to the registered control rather than the active tube",()=>{
 const w=make(), [source,receiver]=w.samples;
 const node=w.experiment_hierarchy!.nodes[0];
 const a=autoRecovery(w,receiver,node)!;
 assert.deepEqual(a.rows,[{id:"a",parameters:["Blue"]}]);
 assert.equal(a.mode,"resume");
 assert.equal(a.disabled,false);
 source.auto_compensation!.manual_parameters=[];
 assert.equal(autoRecovery(w,source)?.disabled,true);
 source.auto_compensation!.status="invalid";
 assert.equal(autoRecovery(w,source)?.mode,"refresh");
 assert.equal(autoRecovery(w,source)?.disabled,false);
 source.auto_compensation!.input.target_sample_id="other";
 assert.equal(autoRecovery(w,source),undefined);
 assert.equal(autoRecovery(w,receiver),undefined);
});
test("group scope: publish whole eligible group once, later link only missing recipients",()=>{
 const w=make();
 const node=w.experiment_hierarchy!.nodes[0];
 assert.deepEqual(afterAutoLink(w,"a"),{kind:"publish",source:"a",ids:["b","c"],sourceSaved:true});
 node.scope_enabled=true;
 assert.deepEqual(afterAutoLink(w,"a"),{kind:"link",source:"a",ids:["c"],sourceSaved:true});
 w.explicit_experiment_hierarchy=false;
 assert.deepEqual(afterAutoLink(w,"a")?.ids,["c"]);
 w.samples[2].compensation_source_id="a";
 assert.equal(afterAutoLink(w,"a"),undefined);
 assert.equal(afterAutoLink(w,"b"),undefined);
});
test("linked, spectral, orphaned and unregistered sources cannot add automatic links",()=>{
 const w=make(), [s]=w.samples;
 s.fcs_detector_spectral=true;
 assert.equal(autoRecovery(w,s),undefined);
 assert.equal(afterAutoLink(w,s.id),undefined);
 s.fcs_detector_spectral=false;
 s.compensation_source_id="other";
 assert.equal(autoRecovery(w,s)?.disabled,true);
 assert.equal(afterAutoLink(w,s.id),undefined);
 s.compensation_source_id=null;
 w.experiment_hierarchy!.nodes.shift();
 assert.equal(afterAutoLink(w,s.id),undefined);
});
test("multi-tube manual badges and invalid refresh use the whole specimen",()=>{
 const w=make(), [s,t,recipient]=w.samples;
 const node=w.experiment_hierarchy!.nodes[0];
 node.control={kind:"ordinary_specimen",specimen_id:"sp"};
 const donors=[s,t].map((sample,i)=>({
    specimen_id:"sp",sample_id:sample.id,status:"valid",manual:!i,owned_parameters:[i?"Red":"Blue"],automatic_model:{},
 }));
 w.ordinary_specimens=[{id:"sp",config:{node_id:node.id},donors,automatic_aggregate:{}}] as unknown as Workspace["ordinary_specimens"];
 [s,t].forEach((sample,i)=>{
    sample.ordinary_control=donors[i] as unknown as Sample["ordinary_control"];
    sample.compensation_source_id=null;
 });
 recipient.ordinary_source={specimen_id:"sp"} as Sample["ordinary_source"];
 assert.deepEqual(manualRows(s),["Blue"]);
 assert.deepEqual(manualRows(t),[]);
 assert.equal(autoRecovery(w,s)?.owner,"donor");
 assert.equal(autoRecovery(w,t)?.disabled,true);
 assert.equal(autoRecovery(w,undefined,node)?.owner,"aggregate");
 assert.deepEqual(autoDependents(w,["a"]).map(v=>v.id),["c"]);
 donors[0].status="invalid";
 const a=autoRecovery(w,s)!;
 assert.equal(a.mode,"refresh");
 assert.deepEqual(a.rows.map(v=>v.id),["a","b"]);
 assert.equal(autoRecovery(w,undefined,node)?.mode,"refresh");
 w.ordinary_specimens=[];
 assert.equal(autoRecovery(w,s),undefined);
});
test("cycle-safe dependent list includes linked and saved universal negative or positive references",()=>{
 const w=make();
 const recipe=(id:string,controls:string[],negative?:string)=>({input:{controls:controls.map(sample_id=>({sample_id})),target_sample_id:id,universal_negative:negative?{sample_id:negative}:null}} as unknown as Sample["auto_compensation"]);
 w.samples[2].auto_compensation=recipe("c",[],"outside");
 w.samples[3].auto_compensation=recipe("outside",["b","c"]);
 assert.deepEqual(autoDependents(w,["a"]).map(s=>s.id),["b","c","outside"]);
});

test("group review combines retained and eligible links without any control inputs",()=>{
  const w=make(), target=w.samples[0];
  w.active_id=target.id;
  const g={source_id:"a",registered:true,scope:"g",base:"current",rows:[{sample_id:"c",blocked:null,link_after:"a"}],following:["b"],excluded:["outside"]} as import("../src/auto-compensation-types").AutoGroupPreview;
  assert.deepEqual(groupPreviewIds(w,target,g),["b","c"]);
  for (const patch of [
    {base:""},{source_id:"b"},{registered:false},{following:["c"]},{excluded:["b"]},
    {excluded:["a"]},{following:["missing"]},{excluded:["outside","outside"]},
    {rows:[{...g.rows[0],link_after:"outside"}]},
  ]) assert.equal(groupPreviewIds(w,target,{...g,...patch}),undefined);
  assert.equal(groupPreviewIds({...w,active_id:"c"},target,g),undefined);
});
