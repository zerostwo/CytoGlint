import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { removeSamples, removalIssue, removalProjectIssue, withPlannedNotes } from "../src/sample-removal.ts";
import { archivePlatePlans, readPlatePlans, readUnplaced } from "../src/plate-plans.ts";

import { branchRemovalIssue, planBranchRemoval, removeBranches } from "../src/branch-removal.ts";
import { RemovalTransaction } from "../src/removal-transaction.ts";

import { ENGINE_VERSION as hash } from "../src/engine-version.ts";
const core = await import("../public/wasm/" + hash + "/flow_core.js");
await core.default({
  module_or_path: readFileSync(new URL("../public/wasm/" + hash + "/flow_core_bg.wasm", import.meta.url)),
});

function session(t, count = 3, placed = true) {
  const e = new core.Analyzer();
  t.after(() => e.free());
  const call = (c, payload = {}) => JSON.parse(e.dispatch(c, JSON.stringify(payload)));
  const save = () => JSON.parse(e.export_project());
  const open = doc => JSON.parse(e.import_project(JSON.stringify(doc)));
  for (let i = 0; i < count; i++) {
    const w = call("demo", { events: 420 + 70 * i });
    call("add_gate", {
      name: "P1", plot_id: w.active_plot_id, parent_id: null,
      shape: {type:"rectangle", x_min: 0, x_max: 50000, y_min: 0, y_max: 50000},
    });
  }
  const draft = save();
  draft.version = 76;
  if (placed) draft.session.experiment_hierarchy = call("view").experiment_hierarchy;
  draft.session.samples.forEach((s,i) => {
    if (placed) {
      s.compensation_group = "scope:hierarchy-1";
      s.manual_location = { plate:"Day 1", well:"C" + (i+1) };
    }
    s.display_name = "Tube " + (i + 1);
    s.annotations = { note:"Notes " + i + "\n中文", keywords:{ Lot: "L"+i } };
  });
  const ws = open(draft);
  const p = save();
  const ids = ws.samples.map(s => s.id);
  const templates = new Map(ids.map(id => [id, call("export_template", {sample_id:id})]));
  return { e, call, open, save, ws, p, ids, templates };
}

test("remove several samples in one change, keep survivors and choose next or preceding active sample", t => {
  const {ws, p, ids, open, save} = session(t, 4);
  const before = JSON.stringify(p);
  const [a,b,c,d] = ids;
  for (const [active,drop,expected] of [[a,[b,d],a], [b,[a,b],c], [d,[d,c],b]]) {
    const current = {...p, session:{...p.session, active_id:active}};
    const view = open(current);
    const {project, removed, blanks, next} = removeSamples(current,view,drop,"delete",new Map(),false);
    const reopened = open(project);
    assert.equal(reopened.active_id,expected);
    assert.equal(next.active_id,expected);
    assert.deepEqual(removed,drop);
    assert.deepEqual(blanks,[]);
    assert.deepEqual(reopened.experiment_hierarchy.nodes.at(-1).sample_ids,ids.filter(id=>!drop.includes(id)));
    assert.deepEqual(save().session.samples,p.session.samples.filter(s=>!drop.includes(s.id)));
    assert.equal(save().session.next_id,p.session.next_id);
  }
  assert.equal(JSON.stringify(p),before);
  assert.equal(ws.samples.length,4);
});

test("delete the final tubes, save, reopen and import again without recycling sample IDs", t => {
  const {e, ws, p, ids, open, save} = session(t, 2);
  const fcs = e.export_raw_events("fcs",false);
  const {project,blanks} = removeSamples(p,ws,ids,"delete",new Map(),false);
  assert.deepEqual(blanks,[]);
  assert.equal(open(project).active_id,null);
  assert.deepEqual(open(save()).samples,[]);
  const fresh = JSON.parse(e.import_fcs("New.fcs",fcs));
  assert.equal(fresh.samples.length,1);
  assert.ok(!ids.includes(fresh.active_id));
});

test("clearing preserves reservation order, location, keywords, note and reusable template, no original event data", t => {
  const {ws,p,ids,open,save,call,templates,e} = session(t);
  const [a,b,c] = ids;
  const {project,removed,blanks} = removeSamples(p,ws,[c,a],"clear",templates,true);
  assert.deepEqual(removed,[c,a]);
  assert.deepEqual(blanks.map(r=>r.location.well), ["C3","C1"]);
  assert.ok(blanks.every(r=>!ids.includes(r.id)));
  assert.deepEqual(blanks.map(r=>r.name), ["Tube 3","Tube 1"]);
  const saved = JSON.stringify(archivePlatePlans(blanks));
  assert.doesNotMatch(saved,/column_bits|FLOWFORGE_TRUTH/);
  const rows = readPlatePlans(JSON.parse(saved));
  assert.deepEqual(rows,blanks);
  assert.equal(open(project).active_id,b);
  assert.deepEqual(save().session.samples,[p.session.samples[1]]);
  const loaded = withPlannedNotes(e,[rows[0]],([slot]) => call("paste_sample_events",{source_id:b,slot}));
  const newSample = loaded.samples.at(-1);
  assert.equal(newSample.display_name, "Tube 3");
  assert.equal(newSample.annotations.note,"Notes 2\n中文");
  assert.equal(newSample.annotations.keywords.Lot,"L2");
  assert.equal(newSample.events,ws.samples[1].events);
  assert.deepEqual(newSample.location,rows[0].location);
  assert.deepEqual(newSample.gates[0].shape,ws.samples[2].gates[0].shape);
  assert.equal(newSample.gates[0].count, ws.samples[1].gates[0].count);
  assert.deepEqual(save().session.samples.at(-1).original,p.session.samples[1].original);
  assert.equal(open(save()).samples.at(-1).annotations.note,"Notes 2\n中文");
});

test("clear all from an implicit experiment and refill unplaced slots from multiple FCS files", t => {
  const {e,ws,p,ids,open,save,call,templates} = session(t,2,false);
  assert.equal(ws.explicit_experiment_hierarchy,false);
  const bytes = ids.map(id => {
    call("select_sample",{id});
    return e.export_raw_events("fcs",false);
  });
  const {project, blanks} = removeSamples(p,ws,ids,"clear",templates,false);
  assert.equal(open(project).active_id,null);
  assert.deepEqual(open(save()).experiment_hierarchy.nodes.at(-1).sample_ids,[]);
  const rows=readUnplaced(JSON.parse(JSON.stringify(archivePlatePlans(blanks))));
  assert.deepEqual(rows,blanks);
  bytes.forEach((file,i) => e.stage_fcs("fresh-"+i+".fcs",file));
  const loaded=withPlannedNotes(e,rows,planned => JSON.parse(
    e.finish_organized(JSON.stringify({planned,parent_id:null,paths:[[],[]]}))));
  assert.ok(loaded.samples.every(s=>!ids.includes(s.id) && !s.location));
  assert.deepEqual(loaded.samples.map(s=>s.annotations.note),ws.samples.map(s=>s.annotations.note));
  assert.deepEqual(loaded.samples.map(s=>s.gates[0].count),ws.samples.map(s=>s.gates[0].count));
  assert.deepEqual(save().session.samples.map(s=>s.original.metadata.$TOT),["420","490"]);
  assert.deepEqual(open(save()).samples,loaded.samples);
});

test("protect donor, reference, spectral and NCF records in both projections", t => {
  const {ws,p,ids:[id]} = session(t);
  const ordinary = structuredClone(ws);
  ordinary.samples[1].auto_compensation = {input:{controls: [{sample_id:id}]}};
  assert.match(removalIssue(ordinary,[id],"delete",false), /control/);
  const spectral = structuredClone(ws);
  spectral.spectral_specimens=[{config:{members:[{sample_id:id}]}}];
  assert.match(removalIssue(spectral,[id],"clear",false),/control/);
  const source = structuredClone(p);
  source.session.samples[1].reference_spectra={input:{controls:[{negative:{sample_id:id}}]}};
  assert.match(removalProjectIssue(source,undefined,[id],false),/control/);
  const ncf=structuredClone(p);
  ncf.session.samples[1].original.metadata.FLOWFORGE_NCF_SD="sample";
  assert.match(removalProjectIssue(ncf,ws,[id],false),/read-only/);
  assert.throws(()=>removeSamples(ncf,ws,[id],"delete",new Map(),true),/只读/);
});

test("reject stale or ambiguous selections, missing templates and invalid reservation notes before publishing", t => {
  const {ws,p,ids:[id],templates,save}=session(t);
  const changed = structuredClone(ws);
  changed.samples[0].events++;
  assert.throws(()=>removeSamples(p,changed,[id],"delete",templates,false),/changed/);
  for (const ids of [[], [id,id], ["s0"]])
    assert.throws(()=>removeSamples(p,ws,ids,"clear",templates,false),/changed/);
  assert.throws(()=>removeSamples(p,ws,[id],"clear",new Map(),false),/changed/);
  const {blanks}=removeSamples(p,ws,[id],"clear",templates,false);
  for (const note of [null, 42, "bad\0note", "x".repeat(4097)]) {
    const bad = [{...blanks[0],note}];
    assert.throws(()=>readPlatePlans(archivePlatePlans(bad)),/Invalid/);
    assert.throws(()=>withPlannedNotes({},bad,()=>assert.fail()),/Invalid/);
  }
  assert.deepEqual(save(),p);
});

test("failed note application restores the complete pre-fill session", t => {
  const {e,ws,p,ids:[a,b],templates,open,save,call}=session(t);
  const {project,blanks}=removeSamples(p,ws,[a],"clear",templates,false);
  open(project);
  const before=save();
  const broken={
    export_project:()=>e.export_project(),
    import_project:s=>e.import_project(s),
    dispatch:()=>{throw Error("annotation rejected");},
  };
  assert.throws(()=>withPlannedNotes(broken,blanks,([slot])=>
    call("paste_sample_events",{source_id:b,slot})),/annotation rejected/);
  assert.deepEqual(save(),before);
});

const node = (id, parent_id, sample_ids) => ({
  id, name: id, parent_id, kind: sample_ids ? "specimen" : "group", sample_ids: sample_ids ?? [],
  control:null, scope_enabled:false,
});
function branching(t) {
  const original = session(t,4);
  const {p,open,ids:[a,b,c,d]} = original;
  p.session.experiment_hierarchy.nodes=[
    node("outer",null), node("left","outer",[b]), node("nested","outer"),
    node("right","nested",[a]), node("empty","nested",[]),
    node("keep",null), node("last","keep",[c]), node("middle","keep",[d]),
    node("reserved",null), node("pending","reserved",[]),
  ];
  p.session.samples.forEach((s,i)=>{s.compensation_group="scope:"+["nested","outer","keep","keep"][i]});
  const ws=open(p);
  return {...original,ws};
}
function request(view, roots) {
  const branches = planBranchRemoval(view,roots,false);
  const totals=branches.ids.map(id=>view.samples.find(s=>s.id===id).events);
  return {token:"branches",branches,totals,ids:branches.ids,mode:"sample",zh:false};
}
const engine = () => new core.Analyzer();

test("delete nested groups once, retain sibling records, and undo/redo the exact project",t=>{
  const {e,ws,ids:[a,b,c,d],save,open}=branching(t);
  const tx=new RemovalTransaction(), prior=save();
  const display={...ws,samples:ws.samples.map(s=>({...s,sourceName:s.name,name:s.display_name}))};
  const input=request(display,["nested","reserved","outer"]);
  assert.deepEqual(input.branches.roots,["outer","reserved"]);
  assert.deepEqual(input.branches.nodes,["outer","left","nested","right","empty","reserved","pending"]);
  assert.deepEqual(input.ids,[b,a]);
  const staged=tx.prepare(e,engine,input);
  assert.deepEqual(staged.workspace.samples.map(s=>s.id),[c,d]);
  assert.deepEqual(staged.workspace.experiment_hierarchy.nodes,ws.experiment_hierarchy.nodes.slice(5,8));
  assert.deepEqual(save(),prior);
  const candidate=tx.switch(e,input.token,"commit").engine;
  t.after(()=>candidate.free());
  const after=JSON.parse(candidate.export_project());
  assert.deepEqual(after.session.samples,prior.session.samples.slice(2));
  assert.equal(tx.switch(candidate,input.token,"undo").engine,e);
  assert.deepEqual(save(),prior);
  assert.equal(tx.switch(e,input.token,"redo").engine,candidate);
  assert.deepEqual(JSON.parse(candidate.export_project()),after);
  assert.deepEqual(open(after).experiment_hierarchy,staged.workspace.experiment_hierarchy);
});

test("multi-specimen deletion includes empty and populated nodes but never their parents",t=>{
  const {e,ws,ids:[a,b,c,d]}=branching(t);
  const tx=new RemovalTransaction();
  t.after(()=>tx.discard());
  const input=request(ws,["middle","empty","left"]);
  assert.deepEqual(input.ids,[b,d]);
  const {workspace:next,blanks}=tx.prepare(e,engine,input);
  assert.deepEqual(next.samples.map(s=>s.id),[a,c]);
  assert.deepEqual(next.experiment_hierarchy.nodes.map(n=>n.id),
    ["outer","nested","right","keep","last","reserved","pending"]);
  assert.equal(next.active_id,c);
  assert.deepEqual(blanks,[]);
});

test("delete empty branches before and after the final sample, reopen and import without recycling sample IDs",t=>{
  const {e,ws,ids,open}=branching(t);
  const tx=new RemovalTransaction(), fcs=e.export_raw_events("fcs",false);
  t.after(()=>tx.discard());
  const input=request(ws,["empty"]);
  assert.deepEqual(input.ids,[]);
  const first=tx.prepare(e,engine,input);
  assert.deepEqual(first.workspace.samples,ws.samples);
  assert.equal(first.workspace.experiment_hierarchy.nodes.length,9);
  tx.discard();
  const all=request(ws,["outer","keep"]);
  const none=tx.prepare(e,engine,all);
  assert.equal(none.workspace.active_id,null);
  tx.discard();
  const data=JSON.parse(e.export_project());
  const reopened=open(removeBranches(data,ws,all.branches,all.ids,false).project);
  const empty=tx.prepare(e,engine,request(reopened,["reserved"]));
  assert.deepEqual(empty.workspace.experiment_hierarchy.nodes,[]);
  assert.deepEqual(empty.workspace.samples,[]);
  const candidate=tx.switch(e,input.token,"commit").engine;
  const project=JSON.parse(candidate.export_project());
  assert.equal(tx.switch(candidate,input.token,"undo").engine,e);
  tx.discard();
  assert.deepEqual(open(project).experiment_hierarchy.nodes,[]);
  const fresh=JSON.parse(e.import_fcs("new.fcs", fcs));
  assert.equal(fresh.samples.length,1);
  assert.ok(!ids.includes(fresh.active_id));
  assert.deepEqual(fresh.experiment_hierarchy.nodes[0].sample_ids,[fresh.active_id]);
});

test("projected groups retain sibling identities and unlinked compensation scope after materialization",t=>{
  const {e,p,open,ids:[a,b,c]}=session(t,3,false);
  p.session.samples[1].compensation_group="Other";
  const ws=open(p);
  const [first,second,,survivor]=ws.experiment_hierarchy.nodes;
  assert.equal(ws.explicit_experiment_hierarchy,false);
  const input=request(ws,[first.id]);
  assert.deepEqual(input.ids,[a,c]);
  const tx=new RemovalTransaction();
  t.after(()=>tx.discard());
  const {workspace:next}=tx.prepare(e,engine,input);
  assert.equal(next.explicit_experiment_hierarchy,true);
  assert.deepEqual(next.experiment_hierarchy.nodes,[second,survivor]);
  assert.equal(next.samples[0].id,b);
  assert.equal(next.samples[0].compensation_group,"scope:"+second.id);
  assert.equal(next.samples[0].compensation_source_id,null);
});

test("reject stale, partial, mixed and malformed branch requests before staging",t=>{
  const {e,ws,ids:[a],save}=branching(t);
  const tx=new RemovalTransaction(), prior=save();
  const input=request(ws,["outer"]), plan=input.branches;
  for(const roots of [[],["outer","left"],["outer","missing"],["left","left"]])
    assert.match(branchRemovalIssue(ws,roots,false),/changed/);
  for(const patch of [
    {mode:"all"}, {mode:"inside"}, {ids:[a],totals:[ws.samples[0].events]},
    {branches:{...plan,ids:[a]}}, {branches:{...plan,nodes:["outer"]}},
    {branches:{...plan,kind:"specimen"}}, {branches:{...plan,signature:"stale"}},
    {branches:{...plan,roots:["nested"]}}, {branches:undefined,ids:[],totals:[]},
  ]) assert.throws(()=>tx.prepare(e,engine,{...input,...patch}),/changed/);
  for (const change of [
    nodes=>{nodes[0].parent_id="nested"}, nodes=>{nodes[9].parent_id="missing"},
    nodes=>{nodes[4].sample_ids=[a]}, nodes=>{nodes[9].id="empty"},
  ]){
    const copy=structuredClone(ws);
    change(copy.experiment_hierarchy.nodes);
    assert.match(branchRemovalIssue(copy,["outer"],true),/变更/);
  }
  for (const change of [
    w=>{w.experiment_hierarchy.nodes[0].name="different"},
    w=>{w.experiment_hierarchy.nodes[1].parent_id="nested"},
    w=>{w.samples[0].display_name="renamed"},
    w=>{w.samples[0].location.well="B3"},
  ]) {
    const copy=structuredClone(ws);
    change(copy);
    assert.throws(()=>removeBranches(prior,copy,plan,input.ids,false),/changed/);
  }
  const changed=structuredClone(prior);
  changed.session.experiment_hierarchy.nodes[4].name="different";
  assert.throws(()=>removeBranches(changed,ws,plan,input.ids,true),/变更/);
  let freed=false;
  assert.throws(()=>tx.prepare(e,()=>({
    import_project(text){
      const next=engine();
      try {
        const view=JSON.parse(next.import_project(text));
        view.experiment_hierarchy.nodes.pop();
        return JSON.stringify(view);
      }finally{ next.free(); }
    },
    free(){freed=true},
  }),input),/changed/);
  assert.equal(freed,true);
  assert.deepEqual(save(),prior);
});

test("protect NCF, linked recipients and controls even when the requested branch contains zero events",t=>{
  const {ws,save,ids:[a]}=branching(t);
  const ncf=save();
  ncf.session.samples[0].original.metadata.FLOWFORGE_NCF_SD="sample";
  const empty=planBranchRemoval(ws,["reserved"],false);
  assert.throws(()=>removeBranches(ncf,ws,empty,[],false),/read-only/);
  assert.match(branchRemovalIssue({...ws,ncf_spectral_restoration:{}},["reserved"],true),/只读/);
  const control=structuredClone(ws);
  control.experiment_hierarchy.nodes.at(-1).control={kind:"spectral",specimen_id:"protected"};
  assert.match(branchRemovalIssue(control,["reserved"],false),/control/);
  assert.equal(branchRemovalIssue(control,["outer"],false),undefined);
  control.explicit_experiment_hierarchy=false;
  assert.match(branchRemovalIssue(control,["outer"],true),/对照/);
  const linked=structuredClone(ws);
  linked.samples[2].compensation_source_id=a;
  assert.match(branchRemovalIssue(linked,["outer"],false),/control/);
  assert.match(branchRemovalIssue({...ws,spectral_specimens:[{config:{members:[{sample_id:a}]}}]},["right"],false),/control/);
});
