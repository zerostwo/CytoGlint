import { test } from "node:test";
import assert from "node:assert/strict";
import { describePlotDeletion, type PlotLinks } from "../src/plot-deletion.ts";
import { reportGateKey, reportPlotKey } from "../src/report-bindings.ts";
import type { Sample, SamplePlotsImpact, PlotDeleteImpact, Workspace, GeometricGate } from "../src/types";
import { singlePlotReview } from "../src/single-plot-deletion.ts";
import { sampleOptionKey } from "../src/report-preferences.ts";

const samples = [
  {id:"A",name:"Test",plots:[
    {id:"p2",name:"Test",order:1,population_gate_id:"g",visible:false},
    {id:"p1",name:"Test",order:0,population_gate_id:null,visible:true}
  ],gates:[{id:"g",parent_id:null},{id:"independent",parent_id:null},{id:"linked",parent_id:null}]},
  {id:"B",name:"Test",plots:[{id:"p3"},{id:"p4"},{id:"p5"}],gates:[]}
] as unknown as Sample[];
const plan: SamplePlotsImpact = {
  sample_id:"A", plot_ids:["p2","p1"], protected_plot_ids:[], owned_gate_ids:["g"],
  dependent_logical_gate_ids:["linked"], legacy_descendant_gate_ids:[]
};
test("deletion preview includes minimized plots in visual order and excludes independent gates",()=>{
  const before=JSON.stringify(samples);
  const result=describePlotDeletion(samples,plan,{})!;
  assert.deepEqual(result.plots.map(p=>p.id),["p1","p2"]);
  assert.deepEqual(result.gates.map(g=>g.id),["g","linked"]);
  assert.equal(JSON.stringify(samples),before);
  assert.equal(result.blocked.size,0);
});
test("inconsistent, stale and protected deletion previews cannot enable a destructive edit",()=>{
  for (const patch of [{sample_id:"B"},{plot_ids:[]},{plot_ids:["p2","p2"]},{plot_ids:["p1","p3"]},
    {owned_gate_ids:["moved"]},{protected_plot_ids:["p3"]}])
    assert.equal(describePlotDeletion(samples,{...plan,...patch},{}),undefined);
  const result=describePlotDeletion(samples,{...plan,protected_plot_ids:["p2"]},{})!;
  assert.ok(result.blocked.has("p2"));
  const data=structuredClone(samples);
  data[0].plots[0].can_delete=false;
  assert.ok(describePlotDeletion(data,plan,{})!.blocked.has("p2"));
});
test("report and overlay warnings resolve actual plot and gate bindings across samples",()=>{
  const refs = {reports:{items:[{id:"A",layout:{pages:[[
    {kind:"plot",text:reportPlotKey("A","p2")},{kind:"plotStats",text:reportPlotKey("A","p1")},
    {kind:"gates",gateRows:[reportGateKey("A","independent",null)]},
  ]]}}]},scope:{manual:{items:[{id:"file",layout:{pages:[[
    {ownerId:"A",kind:"gates",gateRows:[reportGateKey("A","linked",null)]},
    {ownerId:"B",kind:"plot",text:reportPlotKey("B","p3")},
  ]]}}]}},
  overlay:(_:Sample,p:{id:string})=>({layers:[{id:JSON.stringify(
    p.id==="p3" ? ["A","g"] : p.id==="p4" ? ["A",null,"p1"] : ["A",null])}]})
  } as unknown as PlotLinks;
  const result=describePlotDeletion(samples,plan,refs)!;
  assert.equal(result.references,3);
  assert.equal(result.overlays,2);
});

function graph() {
  const w = structuredClone({ samples, plot_views:[] }) as unknown as Workspace;
  const [a,b] = w.samples;
  const child = a.plots[0], root = a.plots[1];
  child.visible = true;
  const shape = { type:"rectangle", x_min:0, x_max:1, y_min:0, y_max:1 } as const;
  const settings = {x:0, y:1, x_transform:{type:"linear"}, y_transform:{type:"linear"}, max_points:20000} as const;
  Object.assign(child,{kind:"scatter",settings});
  Object.assign(root,{kind:"scatter",settings});
  const p1:GeometricGate = {id:"g",name:"P1",parent_id:null,owner_plot_id:root.id,shape,...settings,
    count:10,percent_parent:50,percent_total:50};
  a.gates = [p1];
  const empty:PlotDeleteImpact = {
    plot_id:child.id,sample_id:a.id,owned_gate_ids:[],dependent_plot_ids:[],
    dependent_logical_gate_ids:[],legacy_descendant_gate_ids:[]
  };
  const parent = {...empty,plot_id:root.id,owned_gate_ids:["g"],dependent_plot_ids:[child.id]};
  return {w,a,b,root,child,empty,parent,p1};
}

test("a P1 child can be deleted directly without deleting its incoming population; an owned gate cannot",()=>{
  const {w,root,child,empty,parent}=graph();
  const before=structuredClone(w);
  assert.equal(singlePlotReview(w,child,empty,{})!.confirm,false);
  assert.equal(singlePlotReview(w,child,{...empty,dependent_logical_gate_ids:undefined},{})!.confirm,false);
  const review=singlePlotReview(w,root,parent,{})!;
  assert.equal(review.confirm,true);
  assert.deepEqual(review.removed.map(g=>g.name),["P1"]);
  assert.deepEqual(review.reset.map(p=>p.id),[child.id]);
  assert.deepEqual(w,before);
});

test("hidden references, surviving children, their descendants and logical operands are distinct from deleted gates",()=>{
  const {a,w,root,child,parent,p1}=graph();
  child.visible=false;
  a.gates.push(
    {...p1,id:"k",name:"Child",parent_id:"g",owner_plot_id:child.id,dynamic_axes:true},
    {...p1,id:"grand",name:"Grand",parent_id:"k",owner_plot_id:"grandchild"},
    {id:"not",name:"Not child",parent_id:null,logic:{op:"not",left_id:null,right_id:"k"},count:5,percent_parent:50,percent_total:25}
  );
  a.plots.push({...root,id:"grandchild",population_gate_id:"k"},{...root,id:"logic",population_gate_id:"not"});
  const deletion=singlePlotReview(w,root,parent,{})!;
  assert.deepEqual(deletion.removed.map(g=>g.id),["g"]);
  assert.deepEqual(deletion.retained.map(g=>g.id),["k","grand","not"]);
  assert.deepEqual(deletion.reset.map(p=>p.id),[child.id]);
  assert.deepEqual(deletion.downstream.map(p=>p.id),["grandchild","logic"]);
  const middle=singlePlotReview(w,child,{...parent,plot_id:child.id,owned_gate_ids:["k"],
    dependent_logical_gate_ids:["not"],dependent_plot_ids:["grandchild","logic"]},{})!;
  assert.equal(middle.confirm,true);
  assert.equal(middle.removed.find(g=>g.id==="not")?.logical,true);
  assert.deepEqual(middle.retained.map(g=>g.id),["grand"]);
});

test("legacy descendants and a displayed ownerless gate both require review even if there are no owned gates",()=>{
  const {w,a,child,empty,p1}=graph();
  const legacy = {...p1,owner_plot_id:null,id:"legacy",parent_id:"g"};
  a.gates.push(legacy);
  const old=singlePlotReview(w,child,{...empty,legacy_descendant_gate_ids:["legacy"]},{})!;
  assert(old.confirm && old.removed[0].legacy);
  w.plot_views.push({id:child.id,sample_id:a.id,gates:[legacy],data:{}} as Workspace["plot_views"][number]);
  const view=singlePlotReview(w,child,empty,{})!;
  assert(view.confirm && !view.removed.length && view.displayed[0].id==="legacy");
});

test("stale identities, protected plots, omitted removals or resets, and malformed impact arrays fail closed",()=>{
  const {w,a,b,child,root,empty,parent}=graph();
  for (const patch of [{plot_id:root.id},{sample_id:"B"},{owned_gate_ids:["missing"]},{dependent_plot_ids:[child.id]},
     {dependent_logical_gate_ids:null},{legacy_descendant_gate_ids:undefined},{owned_gate_ids:["g","g"]}])
    assert.equal(singlePlotReview(w,child,{...empty,...patch} as PlotDeleteImpact,{}),undefined);
  assert.equal(singlePlotReview(w,{...child},empty,{}),undefined);
  assert.equal(singlePlotReview(w,root,{...parent,owned_gate_ids:[]},{}),undefined);
  assert.equal(singlePlotReview(w,root,{...parent,dependent_plot_ids:[]},{}),undefined);
  child.can_delete=false;
  assert.equal(singlePlotReview(w,child,empty,{}),undefined);
  a.gates[0].can_delete=false;
  assert.equal(singlePlotReview(w,root,parent,{}),undefined);
  child.can_delete=true;
  b.plots.push({...child});
  assert.equal(singlePlotReview(w,child,empty,{}),undefined);
});


test("empty plots with manual or explicit report selections require review by identity and scope",()=>{
  const {w,child,a,b,empty}=graph();
  const direct = reportPlotKey(a.id,child.id);
  const link = {reports:{items:[{id:a.id,layout:{pages:[[
    {kind:"plot",text:direct}, {kind:"plotStats",text:direct},
    {ownerId:b.id,kind:"plot",text:direct}
  ]]}}]},scope:{manual:{items:[{id:"@file",layout:{pages:[[
    {ownerId:a.id,kind:"plot",text:direct}
  ]]}}]}, rules:[
    {key:sampleOptionKey(a.id),options:{selection:{plots:[direct]}}},
    {key:"@file",options:{selection:{plotNames:[child.name]}}},
    {key:sampleOptionKey(b.id),options:{selection:{plotNames:[child.name]}}},
    {key:"@file",options:{}}
  ]}} as unknown as PlotLinks;
  const result=singlePlotReview(w,child,empty,link)!;
  assert.equal(result.confirm,true);
  assert.deepEqual(result.reports.map(x=>x.count),[2,1]);
  assert.deepEqual(result.rules,[sampleOptionKey(a.id),"@file"]);
  assert(singlePlotReview(w,child,empty,{reports:link.reports})!.confirm);
  assert(singlePlotReview(w,child,empty,{scope:{version:1,rules:link.scope!.rules}})!.confirm);
  assert(!singlePlotReview(w,child,empty,{scope:{version:1,rules:link.scope!.rules!.slice(2)}})!.confirm);
});

test("overlay hosts and explicit variants require review, generic P1 references survive deletion of an empty child",()=>{
  const {w,a,child,root,empty,parent}=graph();
  const cfg=(host:string,...ids:unknown[][])=>({overlay:(_:Sample,p:{id:string})=>p.id===host
    ? {layers:ids.map(id=>({id:JSON.stringify(id),visible:false}))}:undefined}) as unknown as PlotLinks;
  assert.equal(singlePlotReview(w,child,empty,cfg(child.id,[a.id,"g"]))!.confirm,true);
  for (const host of [root.id,"p3"]) {
    const variant=singlePlotReview(w,child,empty,cfg(host,[a.id,"g",child.id]))!;
    assert(variant.confirm && variant.overlays.length===1);
    assert.equal(singlePlotReview(w,child,empty,cfg(host,[a.id,null],[a.id,"g"]))!.confirm,false);
  }
  assert.equal(singlePlotReview(w,root,parent,cfg("p3",[a.id,"g"]))!.overlays.length,1);
  assert.equal(singlePlotReview(w,root,parent,cfg(child.id,["B",null]))!.overlays.length,1);
});

test("fit hosts, control groups and affected fit inputs are not treated as empty",()=>{
  const {w,a,root,child,parent,empty}=graph();
  const host=singlePlotReview(w,child,empty,{fit:(_,id)=>id===child.id?"Cycle":undefined})!;
  assert(host.confirm && host.fits.includes("Cycle"));
  const records=[{name:"Test fit",input:{sample_id:a.id,gate_id:"g"}}] as import("../src/fit-record").FitRecord[];
  assert(!singlePlotReview(w,child,empty,{records})!.confirm);
  assert.deepEqual(singlePlotReview(w,root,parent,{records})!.fits,["Test fit"]);
  a.control_gate_groups=[{id:"control",generator_version:"1",
    input:{source_parameter:"FITC-A",sample_id:a.id,mode:"area",shared_negative:false},
    plot_ids:[child.id],manual_gate_ids:[],main_gate_id:null,positive_gate_id:null,negative_gate_id:null}];
  assert.deepEqual(singlePlotReview(w,child,empty,{})!.controls,["FITC-A"]);
  assert(singlePlotReview(w,child,empty,{})!.confirm);
});

test("recent-event limits require review on the selected plot only, and remain available on undo",()=>{
  const {w,a,child,root,empty}=graph();
  const limits=new Map<string,import("../src/recent-events").EventWindow>([[root.id,{count:21}]]);
  assert.equal(singlePlotReview(w,child,empty,{limits})!.confirm,false);
  for(const win of [{count:13},{percent:12.5}]) {
    limits.set(child.id,win);
    const reviewed=singlePlotReview(w,child,empty,{limits})!;
    assert(reviewed.confirm);
    assert.deepEqual(reviewed.limit,win);
    const before=structuredClone([...limits]);
    a.plots=[root];
    assert.equal(singlePlotReview(w,child,empty,{limits}),undefined);
    a.plots.unshift(child);
    assert.deepEqual(singlePlotReview(w,child,empty,{limits}),reviewed);
    assert.deepEqual([...limits],before);
  }
});

test("saved tables, hidden heat statistics, gate paths and live report links follow affected gates",()=>{
  const {w,a,b,child,root,empty,parent,p1}=graph();
  a.gates.push({...p1,id:"k",owner_plot_id:child.id,name:"Child",parent_id:p1.id,dynamic_axes:true});
  const path=JSON.stringify(["P1","Child"]);
  const settings={type:"table",gate:"",shown:["events"],mode:"samples"};
  const views={
    table:[
      {uid:"linked",name:"Counts",settings:{...settings,mode:"gates",shown:["gate:P1"]}},
      {uid:"stain",name:"Control",settings:{...settings,fields:[{gate:"Other",otherGate:"Child"}]}},
      {uid:"plain",name:"Unrelated",settings},
    ],
    heat:[
      {name:"Hidden",settings:{type:"heat",stats:[{gate:"Child",hidden:true}]}},
      {name:"Formula",settings:{type:"heat",stats:[{gate:"",formula:{expression:"[gate:P1]/2"}}]}},
      {name:"Unrelated",settings:{type:"heat",stats:[{gate:"P10"}]}},
    ]
  };
  const links={
    views:()=>views,
    scope:{rules:[{key:sampleOptionKey(a.id),options:{selection:{gatePaths:[path]}}},
      {key:"@file",options:{selection:{plots:[reportPlotKey(a.id,child.id)]}}}]},
    reports:{items:[{id:b.id,layout:{pages:[[
      {kind:"table",table:{saved:false,settings}},
      {kind:"table",table:{saved:false,uid:"linked"}},
      {kind:"table",table:{saved:true,uid:"linked"}},
      {kind:"table",table:{saved:false,uid:"plain"}},
    ]]}}]}
  } as unknown as Parameters<typeof singlePlotReview>[3];
  const before=JSON.stringify(views);
  const review=singlePlotReview(w,root,parent,links)!;
  assert.deepEqual(review.tables,["Counts","Control"]);
  assert.deepEqual(review.heat,["Hidden","Formula"]);
  assert.deepEqual(review.rules,[sampleOptionKey(a.id),"@file"]);
  assert.deepEqual(review.reports,[{id:b.id,page:1,count:2}]);
  assert.equal(JSON.stringify(views),before);
  a.gates.pop();
  assert(!singlePlotReview(w,child,empty,{views:links.views,reports:links.reports})!.confirm);
});

test("other samples' compensation, AF and reference controls resolve exact source and gate ids",()=>{
  const {w,a,b,root,child,empty,parent}=graph();
  const hit={sample_id:a.id,gate_id:"g"};
  const controls=[
    {auto_compensation:{input:{controls:[],universal_negative:hit}}},
    {auto_compensation:{input:{controls:[{sample_id:a.id,positive_gate_id:"g"}]}}},
    {reference_spectra:{input:{controls:[],background:hit}}},
    {reference_spectra:{input:{controls:[{sample_id:b.id,negative:hit}]}}},
    {reference_spectra:{input:{controls:[],autofluorescence:[{sample_id:b.id,negative:hit}]}}},
  ];
  for(const model of controls) {
    w.samples[1]={...b,...model} as Sample;
    assert.deepEqual(singlePlotReview(w,root,parent,{})!.linkedControls,[b.name+" · "+b.id]);
    assert(!singlePlotReview(w,child,empty,{})!.confirm);
  }
  w.samples[1]={...b,auto_compensation:{input:{controls:[],universal_negative:{...hit,sample_id:b.id}}}} as unknown as Sample;
  assert.deepEqual(singlePlotReview(w,root,parent,{})!.linkedControls,[]);
});
