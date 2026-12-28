import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RemovalTransaction } from "../src/removal-transaction.ts";
import { branchBlanks, branchImpact, removalPresentation } from "../src/removal-presentation.ts";
import { aliasIdentity } from "../src/channel-aliases.ts";
import { presentationFor, boundPresentation, serializePresentation } from "../src/project-presentation.ts";
import { readPlatePlans, readUnplaced, restoreWorkList } from "../src/plate-plans.ts";
import { restoreLayout, emptyLayout } from "../src/work-list.ts";

import { planBranchRemoval } from "../src/branch-removal.ts";
import { reportFormat, reportItem } from "../src/report-layout.ts";
import { autoRules } from "../src/scope-layout.ts";
import { archiveBook, readBook } from "../src/scope-book.ts";
import { archiveReports, readReports } from "../src/report-library.ts";
import { sampleOptionKey } from "../src/report-preferences.ts";
import { archiveFits, restoreFits } from "../src/fit-archive.ts";
import { sourceForFit } from "../src/fit-record.ts";

import { ENGINE_VERSION as pin } from "../src/engine-version.ts";
const base=new URL("../public/wasm/"+pin+"/",import.meta.url);
const {default: init,Analyzer}=await import(new URL("flow_core.js",base));
await init({module_or_path:readFileSync(new URL("flow_core_bg.wasm",base))});
const make=()=>new Analyzer();
function project(t, n=2, configure){
  let active=make();
  const tx=new RemovalTransaction();
  t.after(()=>{ tx.discard(); active.free(); });
  const call=(cmd, payload={})=>JSON.parse(active.dispatch(cmd,JSON.stringify(payload)));
  for(let i=0;i<n;i++)call("demo",{events:400+i});
  const data=JSON.parse(active.export_project());
  data.version=76;
  data.session.samples.forEach((s,i)=>{
    s.display_name="Test "+i;
    s.manual_location={plate:"P",well:"A"+(i+1)};
  });
  configure?.(data.session);
  const view=JSON.parse(active.import_project(JSON.stringify(data)));
  const last=view.samples.at(-1);
  const command={mode:"sample",ids:[last.id],totals:[last.events],zh:false,token:"single"};
  const prepare=(patch={},factory=make)=>tx.prepare(active,factory,{...command,...patch});
  const apply=(direction,token=command.token)=>{
    const result=tx.switch(active,token,direction);
    active=result.engine;
    return result.view;
  };
  return {tx,view,prepare,apply,call,save:()=>active.export_project()};
}

test("event removal is staged, cancellable and reversible even when the last sample is cleared",t=>{
  const {save,view,prepare,apply,tx}=project(t,1);
  const old=save();
  const staged=prepare({mode:"all"});
  assert.equal(staged.workspace.samples.length,0);
  const data=removalPresentation(view,staged,undefined,[],emptyLayout(),false);
  assert.equal(readPlatePlans(data.platePlans)[0].location.well,"A1");
  assert.equal(save(),old);
  assert.throws(()=>apply("commit","different"));
  assert.equal(apply("commit").samples.length,0);
  const empty=save();
  assert.equal(tx.token,"single");
  assert.equal(apply("undo").samples.length,1);
  assert.equal(save(),old);
  assert.throws(()=>apply("undo"));
  assert.equal(apply("redo").samples.length,0);
  assert.equal(save(),empty);
  apply("undo");
  prepare({token:"other"});
  tx.discard("other");
  assert.equal(save(),old);
  assert.throws(()=>apply("commit","other"));
  assert.equal(tx.token,"single");
  tx.changed();
  assert.throws(()=>apply("redo"));
  assert.equal(save(),old);
});

test("failed import and duplicate pending wells preserve the current project and history",t=>{
  const {save,view,prepare,apply,tx}=project(t);
  const old=save();
  assert.throws(()=>prepare({totals:[4010]}));
  let freed=false;
  assert.throws(()=>prepare({},()=>({import_project(){throw Error("bad file")},free(){freed=true}})),/bad file/);
  assert.ok(freed);
  const staged=prepare({mode:"all"});
  const slot=staged.blanks[0];
  assert.throws(()=>removalPresentation(view,staged,undefined,[{...slot,id:"prior"}],emptyLayout(),false),/in use/);
  tx.discard("single");
  assert.throws(()=>apply("commit"));
  assert.equal(old,save());
});

test("sample removal keeps other reports, alias mappings and styles, unlinks deleted overlay layers",t=>{
  const {view,prepare}=project(t);
  const [a,b]=view.samples;
  const layer=s=>({id:JSON.stringify([s.id,null]),visible:true});
  const archived=presentationFor(view,{
    channelAliases:{version:1,rows:[a,b].map(s=>({id:s.id,identity:aliasIdentity(s),values:[[1,"Y"]]}))},
    reports:{version:1,items:[a,b].map(s=>({id:s.id}))},
    gateStyles:{version:1,gates:[a,b].map(s=>({sample:s.id,gate:"x"})),priorities:[]},
    overlays:[{sample:a.id,plot:a.plots[0].id,value:{layers:[layer(a),layer(b)]}}],
    eventWindows:[a,b].map(s=>({sample:s.id,plot:s.plots[0].id,value:{kind:"scatter",window:{count:30}}})),
    volumes:[a,b].map(s=>({sample:s.id,value:{volume:12,dilution:1,unit:"uL"}}))
  });
  const ready=prepare();
  const data=removalPresentation(view,ready,archived,[],emptyLayout(),false);
  assert.equal(data.reports.items.length,1);
  assert.equal(data.channelAliases.rows[0].identity,aliasIdentity(ready.workspace.samples[0]));
  assert.equal(data.gateStyles.gates.length,1);
  assert.equal(data.volumes.length,1);
  assert.deepEqual(data.overlays[0].value.layers,[layer(a)]);
  assert.deepEqual(data.eventWindows,[archived.eventWindows[0]]);
  assert.equal(archived.eventWindows.length,2);
  assert.equal(archived.overlays[0].value.layers.length,2);
  assert.equal(boundPresentation(view,data),undefined);
  assert.ok(boundPresentation(ready.workspace,JSON.parse(serializePresentation(data))));
  archived.overlays[0].value.layers[0].visible=false;
  assert.throws(()=>removalPresentation(view,ready,archived,[],emptyLayout(),false),/another overlay/);
});

test("staging uses the exact gate and fails closed on an obsolete membership count",t=>{
  const {save,call,prepare,apply,tx}=project(t);
  const view=call("view"),s=view.samples.at(-1);
  const gate=call("add_gate",{name:"Middle",plot_id:s.active_plot_id,parent_id:null,
    shape:{type:"rectangle",x_min:0,x_max:40000,y_min:0,y_max:50000}}).samples.at(-1).gates.at(-1);
  assert.ok(gate.count>0&&gate.count<s.events);
  const old=save();
  const subset={mode:"outside",sample_id:s.id,gate_id:gate.id,count:gate.count,events:s.events};
  assert.throws(()=>prepare({mode:"outside",subset:{...subset,count:gate.count+1}}));
  assert.equal(save(),old);
  const staged=prepare({mode:"outside",subset});
  assert.equal(staged.workspace.samples.at(-1).events,gate.count);
  assert.ok(apply("commit").edit_history?.can_undo!==true);
  assert.equal(apply("undo").edit_history?.can_undo,true);
  assert.equal(save(),old);
  assert.equal(apply("redo").samples.at(-1).events,gate.count);
  tx.changed();
  assert.throws(()=>apply("undo"));
});


function branchProject(t, root = "G") {
  const {view, prepare, apply} = project(t, 3, session => {
    const [a, b, c] = session.samples;
    a.compensation_group = b.compensation_group = "scope:H";
    c.compensation_group = "scope:root";
    const node = (id, parent_id, kind, sample_ids=[]) => ({id, name:id, parent_id, kind, sample_ids});
    session.experiment_hierarchy = {name:"Experiment", nodes:[
      node("G", null, "group"), node("H", "G", "group"),
      node("X", "H", "specimen", [a.id,b.id]), node("Y", null, "specimen", [c.id]),
      node("E", null, "specimen")
    ]};
  });
  const plan = planBranchRemoval(view, [root], false);
  const prepared = prepare({ids:plan.ids, branches:plan,
    totals:plan.ids.map(id=>view.samples.find(s=>s.id===id).events)});
  return {view, plan, prepared, apply};
}

test("branch deletion removes only owned reservations, preserves order, notes and work-list anchors", t => {
  const {view, plan, prepared, apply} = branchProject(t);
  const [a,b,c] = view.samples;
  const pending = [
    {id:"in", specimen_id:"X", name:"A", location:{plate:"P", well:"B1"}},
    {id:"outer", parent_id:"G", specimen_name:"Pending", name:"B", unplaced:true},
    {id:"inner", parent_id:"H", specimen_name:"Pending", name:"C", unplaced:true},
    {id:"keep", specimen_id:"Y", name:"D", unplaced:true, note:"keep me", keywords:{Lot:"Y"},
      follow:{source:b.id, matrix:true, report:true, skipGroup:true}},
    {id:"other", specimen_name:"Pending", name:"B", location:{plate:"P", well:"B2"}},
  ];
  const orphan = {id:"orphan",specimen_id:"H",name:"Orphan",unplaced:true};
  assert.deepEqual(branchBlanks([...pending,orphan],plan,view),pending.slice(0,3));
  const layout = {
    before:new Map([["in",c.id],["keep",a.id]]),
    numbers:new Map([["node:X","1"],["node:Y","2"],['["H","Pending"]',"3"],['[null,"Pending"]',"4"]]),
  };
  const data = removalPresentation(view, prepared, undefined, pending, layout, false, plan);
  const after = apply("commit");
  const loaded = boundPresentation(after,JSON.parse(serializePresentation(data)));
  const wells = readPlatePlans(loaded.platePlans);
  const rows = restoreWorkList(wells,readUnplaced(loaded.blankSamples,wells),loaded.workListOrder);
  const {follow, ...keep} = pending[3];
  assert.deepEqual(rows,[keep,pending[4]]);
  assert.deepEqual(restoreLayout(after,rows,loaded.workListLayout), {
    before:new Map([["keep",c.id]]),
    numbers:new Map([["node:Y","2"],['[null,"Pending"]',"4"]]),
  });
  assert.equal(layout.before.get("keep"),a.id);
  assert.equal(pending[3].follow.source,b.id);
  assert.deepEqual(apply("undo").experiment_hierarchy,view.experiment_hierarchy);
});

const layoutOf = (...items) => ({format:reportFormat,landscape:false,header:"",footer:"",pages:[items]});

test("removed specimen reports and options disappear while file report placeholders stay editable", t => {
  const {view, plan, prepared} = branchProject(t);
  const [a,b,c] = view.samples;
  const key = s => JSON.stringify([s.id,s.plots[0].id]);
  const plot = s => reportItem("plot",{ownerId:s.id,text:key(s)});
  const img = str => reportItem("picture",{text:"data:image/png;base64,"+str});
  const options = {...autoRules,selection:{plots:[key(a)]}};
  const table = {uid:"11111111-1111-1111-1111-111111111111",scope:"a".repeat(64),saved:false};
  const docs = new Map([
    ["X",{manual:layoutOf(plot(a),img("AQ==")), options}],
    [sampleOptionKey(a.id),{options}],
    [sampleOptionKey(c.id),{options:autoRules,pinned:true}],
    ["@file",{manual:layoutOf(plot(b),plot(c),img("AA=="),reportItem("table",{ownerId:c.id,table})), options}],
  ]);
  const reports = new Map([[a.id,layoutOf(img("AQ=="))],[c.id,layoutOf(img("AA=="))]]);
  const layer = (s,visible) => ({id:JSON.stringify([s.id,null]),visible});
  const saved = presentationFor(view, {
    scopeReports:archiveBook(view,docs),
    reports:archiveReports(view,reports),
    overlays:[{sample:c.id,plot:c.plots[0].id,value:{layers:[layer(a,true),layer(c,true)]}}],
    channelAliases:{version:1,rows:[{id:a.id,identity:aliasIdentity(a),values:[[0,"Renamed"]]}]},
  });
  const original = serializePresentation(saved);
  assert.deepEqual(branchImpact(saved,plan),{
    reports:2,links:2,tables:1,layers:1,fits:0,blockedOverlay:false,
  });
  const data = removalPresentation(view,prepared,saved,[],emptyLayout(),false,plan);
  assert.equal(serializePresentation(saved),original);
  const loaded = readBook(prepared.workspace, data.scopeReports);
  assert.equal(loaded.skipped,0);
  assert.deepEqual([...loaded.docs.keys()],[sampleOptionKey(c.id),"@file"]);
  assert.deepEqual(loaded.docs.get("@file").options.selection.plots,[]);
  const [lost,kept,picture,grid] = loaded.docs.get("@file").manual.pages[0];
  assert.equal(lost.ownerId,"@unavailable:"+b.id);
  assert.equal(kept.ownerId,c.id);
  assert.deepEqual(grid.table,table);
  assert.equal(picture.text,img("AA==").text);
  assert.deepEqual(data.scopeReports.manual.pictures,[picture.text]);
  assert.deepEqual(data.reports.pictures,[picture.text]);
  assert.equal(readReports(prepared.workspace,data.reports).skipped,0);
  assert.equal(data.channelAliases,undefined);
  assert.deepEqual(data.overlays[0].value.layers,[layer(c,true)]);
  saved.overlays[0].value.layers[1].visible=false;
  assert.equal(branchImpact(saved,plan).blockedOverlay,true);
  assert.throws(()=>removalPresentation(view,prepared,saved,[],emptyLayout(),true,plan),/叠图/);
});

test("a specimen with no acquisitions can still have reservations and a manual report", t => {
  const {view,plan,prepared} = branchProject(t, "E");
  assert.deepEqual(plan.ids,[]);
  const pending = [{id:"wait",name:"Waiting",unplaced:true,specimen_id:"E"}];
  const docs = new Map([["E",{manual:layoutOf(reportItem("box")),options:autoRules}]]);
  const saved = presentationFor(view, {scopeReports:archiveBook(view,docs)});
  assert.equal(branchImpact(saved,plan).reports,1);
  const data = removalPresentation(view,prepared,saved,pending,emptyLayout(),true,plan);
  assert.equal(data,undefined);
  assert.equal(readBook(view,saved.scopeReports).docs.size,1);
});

test("surviving fits are replayable after first source deletion and retain shared provenance", async t => {
  const {view,plan,prepared} = branchProject(t);
  const [a,b,c] = view.samples;
  function recipe(s, id, groupId) {
    const input = {kind:"watson",sample_id:s.id,channel:0,bins:16,gate_id:null};
    return {id,groupId,input,name:"Fit "+id,source:sourceForFit(s,input)};
  }
  const fits = archiveFits([recipe(a,"1","group"),recipe(b,"2","group"),recipe(c,"3","group")]);
  const saved = presentationFor(view,{fits,fitViews:{version:1,rows:fits.rows.map(r=>({
    sample:r.input.sample_id,link:r.linkId,
  }))}});
  assert.equal(branchImpact(saved,plan).fits,2);
  const data = removalPresentation(view,prepared,saved,[],emptyLayout(),false,plan);
  assert.equal(fits.sources.length,3);
  assert.equal(fits.rows[2].source,2);
  assert.deepEqual(data.fits.sources,[fits.sources[2]]);
  assert.equal(data.fits.rows[0].source,0);
  assert.deepEqual(data.fitViews.rows,[saved.fitViews.rows[2]]);
  const restored = await restoreFits(data.fits,prepared.workspace,async q=>({
    ...q,channel_name:c.channels[0].name,status:"ok",min:0,max:16,
    selected_events:c.events,included:c.events,excluded:0,
    x:Array.from({length:16},(_,i)=>i+0.5),counts:[c.events,...Array(15).fill(0)],
    result:{converged:true}, metrics:{freq_g1:45},
  }));
  assert.equal(restored.failed,0);
  assert.equal(restored.records[0].linkId,fits.rows[2].linkId);
});
