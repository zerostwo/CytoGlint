import test from "node:test";
import assert from "node:assert/strict";
import { distributionIssue, distributionTargets, matchesDistribution } from "../src/sample-distribution.ts";
import type { ExperimentHierarchy, ExperimentNode, Sample } from "../src/types";
import type { AnalysisTemplate, TemplatePlan, TemplatePreview } from "../src/template-file";

function fixture(id: string, detectors=["FSC-A","FL1-A"]) {
  return { id, channels:detectors.map(name=>({name, label:name==="FL1-A"?"CD3":"Size"})), plots:[{}], gates:[{}] } as Sample;
}
const source=fixture("a"), b=fixture("b"), c=fixture("c"), d=fixture("d");
const template: AnalysisTemplate={
  format:"flowforge-analysis-template", version:1, channels:["FL1-A"], labels:["CD3"],
  plots:source.plots, gates:source.gates, active_plot_id:null,
};

test("scope membership follows group and specimen IDs, excluding the source and unloaded samples", () => {
  const node=(id:string, parent_id:string|null, sample_ids:string[]=[]):ExperimentNode=>({
    id,parent_id,name:"same",kind:sample_ids.length?"specimen":"group",sample_ids,control:null,
  });
  const tree:ExperimentHierarchy={name:"test",nodes:[
    node("g1",null),node("sub","g1"),node("x","sub",["a","b"]),node("y","g1",["c","unloaded"]),
    node("g2",null),node("z","g2",["d"]),
  ]};
  const scope=(id?:string)=>distributionTargets([source,b,c,d],"a",tree,id).map(s=>s.id);
  assert.deepEqual(scope("g1"),["b","c"]);
  assert.deepEqual(scope("sub"),["b"]);
  assert.deepEqual(scope("x"),["b"]);
  assert.deepEqual(scope("y"),["c"]);
  assert.deepEqual(scope("g2"),["d"]);
  assert.deepEqual(scope("deleted"),[]);
  assert.deepEqual(scope(),["b","c","d"]);
});

test("unique channel name and marker are required, channel order and unrelated detectors do not matter",()=>{
  assert.equal(distributionIssue(template,fixture("b",["FL1-A","FSC-A"]),false),undefined);
  assert.equal(distributionIssue(template,fixture("b",["FL1-A"]),false),undefined);
  for (const target of [
    fixture("b",["FSC-A"]), fixture("b",["FL1-A","FL1-A"]), {...b, unavailable_channels:{1:"hidden"}},
    {...b, channels:b.channels.map(channel=>({...channel,label:"CD8"}))},
    {...b, compensation_source_id:"other"}, {...b, compensation_control:true},
  ]) assert(distributionIssue(template,target,false));
});

test("bind approval to the exact targets and previewed effects, rejecting even a late mismatch",()=>{
  const byId=new Map([source,b,c].map(s=>[s.id,s]));
  const plan:TemplatePlan={template,mode:"append",targets:["b","c"]};
  const preview:TemplatePreview={mode:"append",gate_count:1,plot_count:1,targets:["b","c"].map(sample_id=>({
    sample_id,gates_before:1,plots_before:1,gates_after:2,plots_after:2,label_mismatches:[],
  }))};
  const matches=(patch:Partial<TemplatePreview>={})=>matchesDistribution(plan,{...preview,...patch},source,byId);
  assert(matches());
  assert(!matches({mode:"replace"}));
  assert(!matches({targets:preview.targets.slice(0,1)}));
  assert(!matches({targets:[...preview.targets].reverse()}));
  for(const change of [
    {sample_id:"a"},{sample_id:"b"},{plots_before:0},{gates_after:1},
    {label_mismatches:[{channel:"FL1-A",source_label:"CD3",target_label:"CD8"}]},
    {gain_changes:[{channel:"FL1-A",before:1,after:2}]},{keyword_changes:[{key:"note",after:"note"}]},
  ]) assert(!matches({targets:[preview.targets[0],{...preview.targets[1],...change}]}));
});

test("well transfer strips post gain and sensitive fields and rejects a misdirected response",async()=>{
  const {gateTemplate,checkGatePreview}=await import("../src/group-gates.ts");
  const clean=gateTemplate({...template,version:3,post_gain:[2],keywords:{example:"mock"}},false);
  assert.equal(clean.version,1);
  assert(!Object.hasOwn(clean,"post_gain"));
  assert(!Object.hasOwn(clean,"keywords"));
  const preview:TemplatePreview={mode:"replace",plot_count:1,gate_count:1,targets:[{
    sample_id:b.id,gates_before:1,plots_before:1,gates_after:1,plots_after:1,label_mismatches:[],
  }]};
  checkGatePreview(preview,clean,false,b);
  assert.throws(()=>checkGatePreview(preview,clean,false,c));
  assert.throws(()=>checkGatePreview({...preview,gate_count:2}, clean, false, b));
  assert.throws(()=>checkGatePreview({...preview,targets:[{...preview.targets[0],gain_changes:[
    {channel:"FL1-A",before:1,after:2},
  ]}]}, clean, false, b));
});

test("a gated sample dropped on its own specimen targets every sibling once, never a namesake",async()=>{
  const {specimenGateAction}=await import("../src/group-gates.ts");
  const specimen=(id:string, sample_ids:string[]):ExperimentNode=>({
    id,parent_id:null,kind:"specimen",name:"Tubes",control:null,sample_ids,
  });
  const own=specimen("x",["b","a","c"]), other=specimen("y",["d"]);
  const tree={name:"project",nodes:[own,other]};
  const samples=[c,b,d,source];
  const expected={source:"a",specimenId:"x",group:"Tubes",targets:["b","c"]};
  assert.deepEqual(specimenGateAction(tree,samples,source,"x"),expected);
  assert.deepEqual(specimenGateAction(tree,samples,source),expected);
  assert.equal(specimenGateAction(tree,samples,source,"y"),undefined);
  assert.equal(specimenGateAction(tree,[source,b,d],source,"x"),undefined);
  const empty={...source,gates:[]};
  assert.equal(specimenGateAction(tree,[empty,b,c,d],empty),undefined);
  const invalid:ExperimentNode[]=[
    {...own,control:{kind:"ordinary",source_id:"a"}},specimen("x",["a"]),
    specimen("x",["a","b","b"]),specimen("x",["a","b","d"]),
  ];
  for(const node of invalid)
    assert.equal(specimenGateAction({...tree,nodes:[node,other]},samples,source,"x"),undefined);
});
