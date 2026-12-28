import test from "node:test";
import assert from "node:assert/strict";
import type { Acquisition, Snapshot } from "../src/ncf-data";
import type { Workspace } from "../src/types";
import type { ComputeSource } from "../src/compute";
import { readWell, reportWells, verifiedReportSample, wellPlan } from "../src/ncf-reports.ts";

function well(id:string, position:string, group:string) {
  return {
    id, name:"Demo", displayName:"Renamed", well:position, group, events:120, spec:{plate:"96"},
    channels:["FSC-H","SSC-H"],
    plots:[{plotId:2,name:"Scatter",x:{name:"FSC-H"},y:{name:"SSC-H"}}],
    gates:[{id:4,name:"Gate",plotId:2,parentId:null,stat:{inGate:51}}],
  } as unknown as Acquisition;
}
const first = well("1","B2","g/1"), second = well("62","C3","G:1");
const snap:Snapshot = {
  library:{key:"a".repeat(64),sd:"62",compute:true,revision:"never-apply-saved-analysis"},
  size:2, sha:"e".repeat(64),name:"synthetic.NCF",
  samples:[first,second,well("63","C4","g/1"),well("64","C5",""),well("65","C6","")],
};
function workspace() {
  const channels = first.channels.map(name=>({name}));
  return {
    active_id:"s1",
    samples:[{id:"s1",name:"Demo · B2 · SD 1",location:{plate:"96",well:"B2"},events:120,
      channels,original_channels:structuredClone(channels),
      plots:[{name:"Scatter",id:"ncf-1-p2",population_gate_id:null,settings:{x:0,y:1}}],
      gates:[{name:"Gate",id:"ncf-1-g4",parent_id:null,owner_plot_id:"ncf-1-p2",count:49}]}],
    plot_views:[{id:"ncf-1-p2",sample_id:"s1",data:{sample_id:"s1",plot_id:"ncf-1-p2"},
      gates:[{id:"ncf-1-g4"}]}],
  };
}
const asWorkspace = (w=workspace()) => w as unknown as Workspace;
const date = new Date(2026,11,20,8,9,10);

test("only server-backed NCF with verifiable, unique SDs and plottable acquisitions",()=>{
  assert.deepEqual(reportWells(),[]);
  assert.deepEqual(reportWells({...snap,library:undefined}),[]);
  assert.deepEqual(reportWells({...snap,library:{...snap.library!,compute:false}}),[]);
  assert.deepEqual(reportWells({...snap,sha:""}),[]);
  assert.deepEqual(reportWells({...snap,samples:[first]}),[]);
  for (const id of ["",first.id,"../1"]) {
    assert.deepEqual(reportWells({...snap,samples:[first,{...second,id}]}),[]);
  }
  assert.deepEqual(reportWells({...snap,samples:[first,{...second,events:0},{...snap.samples[2],plots:[]}]}),[first]);
});

test("ordered original wells are identified by position and SD even with identical names",()=>{
  const chosen = new Set(["62","1","missing"]);
  assert.deepEqual(wellPlan(snap,chosen,"sample",false,date),[
    {wells:[first],filename:"B2_SD1_Demo_20261220_080910.pdf"},
    {wells:[second],filename:"C3_SD62_Demo_20261220_080910.pdf"},
  ]);
  assert.match(wellPlan(snap,chosen,"sample",true,date)[0].filename,/^B2_SD1_g_1_Demo_/);
  assert.deepEqual(wellPlan(snap,chosen,"file",false,date),[
    {wells:[first,second],filename:"synthetic_20261220_080910.pdf"},
  ]);
  assert.deepEqual(wellPlan(snap,new Set(),"file",false,date),[]);
});

test("group by NCF name, keep ungrouped separate, avoid sanitization collisions",()=>{
  const grouped = wellPlan(snap,new Set(snap.samples.map(t=>t.id)),"group",false,date);
  assert.deepEqual(grouped.map(g=>g.wells.map(t=>t.id)),[["1","63"],["62"],["64"],["65"]]);
  assert.equal(new Set(grouped.map(g=>g.filename.toLowerCase())).size,4);
  assert.match(grouped[1].filename,/^G_1_20261220_080910_2\.pdf$/);
});

test("accept re-derived counts but reject mixed acquisitions, owners, axes and drawings",()=>{
  const orig = asWorkspace();
  assert.equal(verifiedReportSample(orig,first,false),orig.samples[0]);
  assert.throws(()=>verifiedReportSample(orig,second,true),/原始孔/);
  const wrong:((w:ReturnType<typeof workspace>)=>unknown)[] = [
    w=>w.active_id="s2",w=>w.samples.push(w.samples[0]),w=>w.samples[0].name="Demo · B2 · SD 2",
    w=>w.samples[0].location.well="B3",w=>w.samples[0].location.plate="384",w=>w.samples[0].events++,
    w=>w.samples[0].channels.reverse(),w=>w.samples[0].original_channels.reverse(),
    w=>w.samples[0].plots[0].settings.x=1,w=>w.samples[0].plots[0].id="ncf-2-p2",
    w=>w.samples[0].gates[0].owner_plot_id="ncf-2-p2",w=>w.samples[0].gates[0].id="ncf-2-g4",
    w=>w.plot_views[0].id="ncf-2-p2",w=>w.plot_views[0].sample_id="s2",
    w=>w.plot_views[0].data.sample_id="s2",w=>w.plot_views[0].data.plot_id="ncf-2-p2",
    w=>w.plot_views[0].gates[0].id="ncf-2-g4",w=>w.plot_views.push(w.plot_views[0]),
  ];
  for (const corrupt of wrong) {
    const w=workspace();
    corrupt(w);
    assert.throws(()=>verifiedReportSample(asWorkspace(w),first,false),/Original well/,String(corrupt));
  }
});

const sid="b".repeat(32);
function job(mode="normal") {
  const steps:(string|ComputeSource)[] = [], controller = new AbortController();
  const client = {
    session:"",
    async open(source:ComputeSource) {
      steps.push(source);
      if (mode==="capacity") throw Error("capacity");
      if (mode==="abort-open") { controller.abort(); await Promise.resolve(); }
      this.session=sid;
      if (mode==="decode") throw Error("decode");
      const w=workspace();
      if (mode==="wrong") w.samples[0].location.well="C3";
      return asWorkspace(w);
    },
  };
  const run=(t=first)=>readWell(snap,t,client,controller.signal,false,async (w,sample)=>{
    assert.equal(w.samples[0],sample);
    steps.push("render");
    if (mode==="abort-render") controller.abort();
    if (mode==="render-error") throw Error(mode);
    return "pages";
  },async id=>{
    steps.push(id);
    if (mode==="release-error") throw Error(mode);
  });
  return {client,controller,run,steps};
}
const request = {key:snap.library!.key,sha:snap.sha,sd:"1"};
test("open only the immutable original, release only the new session before returning pages",async()=>{
  const {steps,run}=job();
  assert.equal(await run(),"pages");
  assert.deepEqual(steps,[request,"render",sid]);
});

test("never reuse or close an existing session or start an unselected/cancelled request",async()=>{
  const {client,controller,run,steps}=job();
  client.session="c".repeat(32);
  await assert.rejects(run(),/Invalid well/);
  client.session="";
  await assert.rejects(run({...first}),/Invalid well/);
  controller.abort();
  await assert.rejects(run(),{name:"AbortError"});
  assert.deepEqual(steps,[]);
});

test("cancel, incomplete response, mixed SD, or capacity never publish pages or strand a known session",async()=>{
  for (const mode of ["abort-open","abort-render","capacity","decode","wrong","render-error","release-error"]) {
    const {steps,run}=job(mode);
    await assert.rejects(run(),mode.startsWith("abort")?{name:"AbortError"}:new RegExp(mode==="wrong"?"Original well":mode));
    const painted = ["abort-render","render-error","release-error"].includes(mode);
    assert.deepEqual(steps,[request,...(painted?["render"]:[]),...(mode==="capacity"?[]:[sid])],mode);
  }
});
