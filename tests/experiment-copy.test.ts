import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Workspace } from "../src/types";
import type { AnalysisTemplate } from "../src/template-file";
import { buildExperimentCopy, experimentCopySummary, templateSelection } from "../src/experiment-copy.ts";
import { readPlateInfos, type PlateInfo } from "../src/plate-identity.ts";
import { MatrixImportReview, type MatrixImport } from "../src/matrix-import.ts";
import { copyPlannedMatrix, bindPlannedMatrix, validPlannedMatrix, plannedModel } from "../src/planned-matrix.ts";
import { withPlannedNotes } from "../src/sample-removal.ts";
import { boundPresentation, splitPresentation } from "../src/project-presentation.ts";
import { maxRows, readPlatePlans, readUnplaced, restoreWorkList, type BlankRow } from "../src/plate-plans.ts";
import { emptyLayout, restoreLayout } from "../src/work-list.ts";

import { ENGINE_VERSION as hash } from "../src/engine-version.ts";
const core = await import("../public/wasm/" + hash + "/flow_core.js");
await core.default({
  module_or_path: readFileSync(new URL("../public/wasm/" + hash + "/flow_core_bg.wasm", import.meta.url)),
});
const all = { analysis: true, notes: true, keywords: true };
const none = { analysis: false, notes: false, keywords: false };
async function noRead(): Promise<never> { throw Error("Unexpected template read"); }

function engine(t: TestContext) {
  const e = new core.Analyzer();
  t.after(() => e.free());
  return e;
}

function source(t: TestContext) {
  const e = engine(t);
  const call = (command: string, payload = {}) => JSON.parse(e.dispatch(command, JSON.stringify(payload)));
  for (const events of [400, 640]) {
    const w = call("demo", { events });
    call("add_gate", {
      name: "Subset", plot_id: w.active_plot_id, parent_id: null,
      shape: { type:"rectangle", x_min:0, x_max:50000, y_min:0, y_max:50000 },
    });
  }
  const project = JSON.parse(e.export_project());
  project.version = 76;
  project.session.experiment_hierarchy = {
    name: "Study",
    nodes: [
      { id:"g", name:"Day", kind:"group", parent_id:null, sample_ids:[], control:null },
      { id:"owner", name:"Specimen", kind:"specimen", parent_id:"g", sample_ids:project.session.samples.map((s:{id:string}) => s.id), control:null },
      { id:"empty", name:"Reserve", kind:"specimen", parent_id:"g", sample_ids:[], control:null },
    ],
  };
  for (const [i, sample] of project.session.samples.entries()) {
    sample.compensation_group = "scope:g";
    sample.display_name = "Tube " + i;
    if (!i) sample.manual_location = { plate:"A", well:"A1" };
    sample.annotations = { note:"管 " + i, keywords:{ Lot:"L" + i } };
  }
  const w: Workspace = JSON.parse(e.import_project(JSON.stringify(project)));
  const read = async (sample_id: string): Promise<AnalysisTemplate> => call("export_template", {sample_id});
  const rows: BlankRow[] = [
    { id:"r1", name:"First", specimen_id:"owner", unplaced:true,
      template:call("export_template",{sample_id:w.samples[1].id}), note:"Pending", keywords:{ Batch:"K" },
      follow:{source:"s1", matrix:true, report:true, skipGroup:true} },
    { id:"r2", name:"Next", specimen_name:"Future", parent_id:"g", location:{plate:"B", well:"A1"} },
  ];
  const layout = {
    before:new Map([["r1","s1"]]),
    numbers:new Map([["node:empty","E5"],['["g","Future"]',"F4"]]),
  };
  return { e, w, rows, layout, read };
}

function reopen(t: TestContext, text: string) {
  const e = engine(t);
  const split = splitPresentation(text);
  const w: Workspace = JSON.parse(e.import_project(split.text));
  const h = boundPresentation(w, split.presentation);
  const wells = readPlatePlans(h?.platePlans);
  const rows = restoreWorkList(wells, readUnplaced(h?.blankSamples, wells), h?.workListOrder);
  return { e, w, rows, plateIdentities: readPlateInfos(h?.plateIdentities), layout:restoreLayout(w, rows, h?.workListLayout) };
}

test("copy keeps the ordered plan, omits source data, reopens independently and counts fresh FCS events", async t => {
  const { e,w,rows,layout,read } = source(t);
  const before = e.export_project();
  const snapshot = structuredClone({w,rows,layout});
  const reads: string[] = [];
  const { text, ...summary } = await buildExperimentCopy(w, rows, layout, all, async id => {
    reads.push(id);
    return read(id);
  }, false);
  assert.deepEqual(reads, w.samples.map(s => s.id));
  assert.deepEqual(summary, experimentCopySummary(w,rows,layout,all,false));
  assert.deepEqual(summary, { groups:1, specimens:2, loaded:2, pending:2, placed:2, templates:3,
    notes:3, keywords:3, excluded:0, links:1 });
  assert.deepEqual({w,rows,layout}, snapshot);
  assert.equal(e.export_project(), before);
  assert.doesNotMatch(text, /"(events|column_bits|count|statistics|reports|follow|sample_id|original|compensation_state|s1|s2|r1|r2)"/);
  const doc = JSON.parse(text);
  assert.equal(doc.version, 15);
  assert.equal(doc.format, "flowforge-web-002");
  assert.deepEqual(doc.session.samples, []);
  assert.equal(doc.session.active_id, null);
  assert.equal(doc.flowforge_presentation.blankSamples.templates.length, 1);
  assert.deepEqual(doc.flowforge_presentation.samples, []);

  const copy = reopen(t, text);
  assert.deepEqual(copy.w.samples, []);
  assert.equal(copy.w.active_id, null);
  assert.deepEqual(copy.w.experiment_hierarchy, { name:"Study",
    nodes:w.experiment_hierarchy!.nodes.map(n => ({...n,sample_ids:[]})) });
  assert.deepEqual(copy.rows.map(r => r.name), ["First","Tube 0","Tube 1","Next"]);
  assert.equal(new Set(copy.rows.map(r => r.id)).size, 4);
  assert.deepEqual(copy.layout, {before:new Map(),numbers:layout.numbers});
  assert.deepEqual(copy.rows.map(r => r.location?.plate), [undefined,"A",undefined,"B"]);
  assert.deepEqual(copy.rows.map(r => r.keywords), [{Batch:"K"},{Lot:"L0"},{Lot:"L1"},undefined]);
  assert.deepEqual(copy.rows.map(r => r.note), ["Pending","管 0","管 1",undefined]);
  // New files have different event counts. The copied gates must be
  // evaluated on these events, independently of the source analyzer.
  const fresh = engine(t);
  fresh.dispatch("demo", JSON.stringify({events:915}));
  const bytes = fresh.export_raw_events("fcs",false);
  copy.rows.forEach((_, i) => copy.e.stage_fcs("fresh-" + i + ".fcs",bytes));
  const loaded = withPlannedNotes(copy.e,copy.rows,planned => JSON.parse(
    copy.e.finish_organized(JSON.stringify({planned,parent_id:null,paths:planned.map(() => [])}))));
  assert.deepEqual(loaded.samples.map(s => s.display_name),copy.rows.map(r => r.name));
  assert.deepEqual(loaded.samples.map(s => s.events),[915,915,915,915]);
  assert.equal(loaded.samples[1].gates[0].name,"Subset");
  assert.notEqual(loaded.samples[1].gates[0].count, w.samples[0].gates[0].count);
  assert.equal(loaded.samples[1].annotations?.note,"管 0");
  assert.equal(loaded.samples[2].annotations?.keywords.Lot,"L1");
  assert.equal(loaded.experiment_hierarchy?.nodes.at(-1)?.name,"Future");
  assert.equal(e.export_project(),before);
});

test("copies only active plate metadata across repeated imports without rewriting locations", async t => {
  const { w,rows,layout,e } = source(t);
  const saved: PlateInfo[] = [
    {plate:"B",id:71,name:"同名",type:"rack24v"},
    {plate:"A",id:18,name:"同名",type:384},
    {plate:"archived",id:4,name:"Undo only",type:6},
  ];
  const before = structuredClone({w,rows,saved});
  const original = e.export_project();
  const output = await buildExperimentCopy(w,rows,layout,none,noRead,true,undefined,saved);
  const first = reopen(t,output.text);
  assert.deepEqual(first.plateIdentities,[saved[1],saved[0]]);
  assert.doesNotMatch(output.text,/Undo only|archived/);
  assert.deepEqual(first.rows.flatMap(r=>r.location ?? []),[{plate:"A",well:"A1"},{plate:"B",well:"A1"}]);
  const second = await buildExperimentCopy(first.w,first.rows,first.layout,none,noRead,false,undefined,first.plateIdentities);
  const copy = reopen(t,second.text);
  assert.deepEqual(copy.plateIdentities,first.plateIdentities);
  assert.deepEqual(copy.rows.map(r=>r.location),first.rows.map(r=>r.location));
  assert.deepEqual({w,rows,saved},before);
  assert.equal(e.export_project(),original);
});

test("source numbering survives tree reordering for legacy projects and inactive ID reservations", async t => {
  const { w,rows,layout } = source(t);
  layout.before.set("r2","s1");
  const old = await buildExperimentCopy(w,rows,layout,none,noRead,false);
  const first = reopen(t,old.text);
  assert.deepEqual(first.rows.flatMap(r=>r.location?.plate ?? []),["B","A"]);
  assert.deepEqual(first.plateIdentities,[{plate:"A",id:1,name:"A"},{plate:"B",id:2,name:"B"}]);
  const frozen = [{plate:"old",id:1,name:"inactive"},{plate:"B",id:7,name:""}];
  const copy = await buildExperimentCopy(w,rows,layout,none,noRead,false,undefined,frozen);
  assert.deepEqual(reopen(t,copy.text).plateIdentities,[{plate:"A",id:2,name:"A"},frozen[1]]);
  const empty = await buildExperimentCopy(first.w,[],emptyLayout(),none,noRead,false,undefined,frozen);
  assert.equal(splitPresentation(empty.text).presentation,undefined);
});

test("invalid plate identities and incompatible occupied wells fail before analysis reads", async t => {
  const { w,rows,layout } = source(t);
  const build = (saved: PlateInfo[], zh=false) => buildExperimentCopy(w,rows,layout,all,noRead,zh,undefined,saved);
  const a = {plate:"A",id:1,name:""}, b={plate:"B",id:2,name:""};
  await assert.rejects(build([a,{...b,id:1}]),/plate IDs/);
  await assert.rejects(build([a,{...b,plate:"A"}],true),/板号/);
  await assert.rejects(build([Object.assign({},a,{events:[43]})]),/plate IDs/);
  w.samples[0].location = {plate:"A",well:"H12"};
  rows[1] = {...rows[1],unplaced:undefined,location:{plate:"B",well:"P24"}};
  await assert.rejects(build([{...a,type:6}]),/H12.*plate layout/);
  await assert.rejects(build([{...b,type:96}],true),/P24.*板型/);
  const saved: PlateInfo[] = [{...a,type:96},{...b,type:384}];
  const copy = await buildExperimentCopy(w,rows,layout,none,noRead,false,undefined,saved);
  assert.deepEqual(reopen(t,copy.text).plateIdentities,saved);
});

test("independent switches and statistical / reserved field filtering", async t => {
  const { w,rows,layout } = source(t);
  w.samples[0].annotations = { note:"Original note", keywords:{Lot:"L7",Stat:"result",Flo:"value",TOT:"400"},
    statistics:{Stat:{uid:"table",column:"Binding",table:"report"}} };
  w.samples[0].statistical_keywords = { FLO:"calculated" };
  rows[0].keywords = { Batch:"Safe", DATE:"stamp" };
  const plain = await buildExperimentCopy(w,rows,layout,none,noRead,true);
  assert.equal(plain.templates + plain.keywords + plain.notes,0);
  assert.doesNotMatch(plain.text, /"(note|keywords|templateIndex|follow)"/);
  const notes = await buildExperimentCopy(w,rows,layout,{...none,notes:true},noRead,true);
  assert.match(notes.text,/Original note/);
  assert.doesNotMatch(notes.text,/"keywords"/);
  const fields = await buildExperimentCopy(w,rows,layout,{...none,keywords:true},noRead,false);
  assert.equal(fields.excluded,4);
  assert.equal(fields.keywords,3);
  assert.doesNotMatch(fields.text,/Stat|result|value|TOT|Binding|calculated|stamp|"note"/);
  assert.deepEqual(reopen(t,fields.text).rows.map(r => r.keywords),[{Batch:"Safe"},{Lot:"L7"},{Lot:"L1"},undefined]);
});

test("all-pending and empty hierarchies survive repeated copies without template reads", async t => {
  const { w,rows,layout,read } = source(t);
  const copy = reopen(t, (await buildExperimentCopy(w,rows,layout,all,read,false)).text);
  const again = await buildExperimentCopy(copy.w,copy.rows,copy.layout,all,noRead,true);
  assert.equal(again.loaded,0);
  assert.equal(again.pending,4);
  const second = reopen(t,again.text);
  assert.deepEqual(second.rows.map(({id,...r})=>r),copy.rows.map(({id,...r})=>r));
  assert.ok(second.rows.every(r => !copy.rows.some(x => x.id === r.id)));
  const empty = await buildExperimentCopy(copy.w,[],emptyLayout(),all,noRead,false);
  assert.deepEqual(reopen(t,empty.text).w.experiment_hierarchy,copy.w.experiment_hierarchy);
  assert.equal(splitPresentation(empty.text).presentation,undefined);
  const initial = JSON.parse(engine(t).dispatch("view","{}"));
  const virtual: BlankRow[] = [{id:"head", specimen_name:"Pending", unplaced:true, name:"Ready"}];
  const shell = await buildExperimentCopy(initial,virtual,emptyLayout(),all,noRead,false);
  assert.equal(reopen(t,shell.text).rows[0].specimen_name,"Pending");
});

test("reject dependent, ambiguous or stale assignments before asking for an analysis", async t => {
  const { w,rows,layout } = source(t);
  const reject = (change:(ws:Workspace)=>void) => {
    const ws = structuredClone(w);
    change(ws);
    return assert.rejects(buildExperimentCopy(ws,rows,layout,all,noRead,true),/[\u4e00-\u9fff]/);
  };
  await reject(ws => {ws.ncf_ordinary_restoration = {recipe:"ncf", owners:[], skipped_recipients:{}, limitations:[]};});
  await reject(ws => {ws.samples[0].compensation_source_id = "s2";});
  await reject(ws => {ws.fcs_only_unmixed = true;});
  await reject(ws => {ws.samples[1].compensation_control = true;});
  await reject(ws => {ws.experiment_hierarchy!.nodes[2].control = {kind:"spectral",specimen_id:"x"};});
  await reject(ws => {ws.experiment_hierarchy!.nodes[0].parent_id = "g";});
  await reject(ws => {ws.experiment_hierarchy!.nodes[2].sample_ids.push("s1");});
  await reject(ws => {ws.experiment_hierarchy!.nodes[1].sample_ids.pop();});
  await reject(ws => {ws.samples[0].display_name = "First";});
  await reject(ws => {ws.samples[0].location = {plate:"B",well:"A1"};});
  await assert.rejects(buildExperimentCopy(w,Array(maxRows).fill(rows[0]),layout,all,noRead,false), /4,096/);
  layout.before.set("r1","missing");
  await assert.rejects(buildExperimentCopy(w,rows,layout,all,noRead,false),/work list/);
});

test("planned geometric gates can carry empty captions while IDs and plot names stay required", async t => {
  const {w,rows,layout,read} = source(t);
  const template = rows[0].template!;
  template.gates[0].name = "";
  const {text} = await buildExperimentCopy(w,rows,layout,all,read,false);
  const reopened = reopen(t,text).rows[0].template!;
  assert.equal(reopened.gates[0].name, "");
  assert.equal(reopened.gates[0].id, template.gates[0].id);
  template.plots[0].name = "";
  await assert.rejects(buildExperimentCopy(w,rows,layout,all,read,false), /First · .*analysis/);
  template.plots[0].name = "Plot";
  template.gates[0].id = "";
  await assert.rejects(buildExperimentCopy(w,rows,layout,all,read,false), /First · .*analysis/);
});

test("reject opaque nested payloads, dangling template links and stale reads without modifying existing plans", async t => {
  const {w,rows,layout,read} = source(t);
  const unsafe = structuredClone(rows);
  Object.assign(unsafe[0].template!.gates[0],{count:250});
  await assert.rejects(buildExperimentCopy(w,unsafe,layout,all,noRead,true), /First · .*模板/);
  assert.equal((await buildExperimentCopy(w,unsafe,layout,none,noRead,false)).templates,0);
  const dangling = structuredClone(rows);
  dangling[0].template!.plots[0].population_gate_id = "external";
  await assert.rejects(buildExperimentCopy(w,dangling,layout,all,noRead,false), /First · .*analysis/);
  await assert.rejects(buildExperimentCopy(w,rows,layout,all,async id => {
    const t = await read(id);
    Object.assign(t.plots[0].settings.x_transform,{original:{column_bits:[[1]]}});
    return t;
  },false), /Tube 0 · .*analysis/);
  await assert.rejects(buildExperimentCopy(w,rows,layout,all,async id => {
    const t = await read(id);
    t.gates[0].name = "Changed";
    return t;
  },false), /Tube 0 · .*analysis/);
  const before = structuredClone(rows);
  await assert.rejects(buildExperimentCopy(w,rows,layout,all,async id => {
    if (id === w.samples[1].id) throw Error("disconnected");
    return read(id);
  },false), /disconnected/);
  assert.deepEqual(rows,before);
});

test("stop at the presentation byte budget, preserve compatible version 2 templates and skip empty plots", async t => {
  const {w,rows,layout,read} = source(t);
  const large = structuredClone(rows);
  large[0].template!.labels![0] = "中".repeat(350_000);
  await assert.rejects(buildExperimentCopy(w,large,layout,all,noRead,false),/1 MiB/);
  const original = rows[0].template!;
  rows[0].template = {
    ...original, version:2, keywords:undefined, post_gain:original.channels.map((_, i) => i ? 1 : 1.5),
  };
  w.samples[1].plots = [];
  w.samples[1].gates = [];
  const copy = await buildExperimentCopy(w,rows,layout,all,async id => {
    assert.equal(id,w.samples[0].id);
    return read(id);
  },false);
  assert.equal(copy.templates,2);
  const restored = reopen(t,copy.text);
  assert.deepEqual(restored.rows[0].template?.post_gain, rows[0].template.post_gain);
  assert.equal(restored.rows[2].template, undefined);
});

test("preserve implicit ordinary specimen order; derive output from whitelisted metadata only", async t => {
  const e = engine(t);
  const ws: Workspace = JSON.parse(e.dispatch("demo", JSON.stringify({events:520})));
  assert.equal(ws.explicit_experiment_hierarchy,false);
  Object.assign(ws.experiment_hierarchy!.nodes[0], {external:"do not copy"});
  Object.defineProperty(ws,"plot_views",{get:()=>{throw Error("event preview read");}});
  const made = await buildExperimentCopy(ws,[],emptyLayout(),all,async sample_id =>
    JSON.parse(e.dispatch("export_template",JSON.stringify({sample_id}))), false);
  assert.doesNotMatch(made.text,/do not copy|plot_views/);
  const { w,rows } = reopen(t,made.text);
  assert.equal(w.explicit_experiment_hierarchy,true);
  assert.equal(rows[0].name,ws.samples[0].name);
  assert.equal(rows[0].specimen_id,w.experiment_hierarchy!.nodes.at(-1)?.id);
});

const model = { channels:[2,3], matrix:[[1,.025],[.13,1]], method:"compensation", weights:null };
const carry = { ...all, compensation:true };
async function carried(t:TestContext) {
  const {e,w,rows,layout,read} = source(t);
  let view = w;
  for (const {id} of w.samples) {
    e.dispatch("select_sample",JSON.stringify({id}));
    view = JSON.parse(e.dispatch("compensate",JSON.stringify(model)));
  }
  const details = async (sample_ids:string[]) =>
    JSON.parse(e.dispatch("sample_details",JSON.stringify({sample_ids})));
  const before = e.export_project();
  const {text} = await buildExperimentCopy(view,rows,layout,carry,read,false,details);
  assert.equal(e.export_project(),before);
  const copy = reopen(t,text);
  const planned = copy.rows.filter(r=>r.plannedMatrix);
  const fresh = engine(t);
  fresh.dispatch("demo",JSON.stringify({events:915}));
  const bytes = fresh.export_raw_events("fcs",false);
  const files = planned.map((_,i)=>new File([bytes],"fresh-" + i + ".fcs"));
  const slots:MatrixImport = {planned,files,paths:planned.map(()=>[]),parent_id:null};
  const tx = new MatrixImportReview();
  t.after(()=>tx.discard());
  const create = () => new core.Analyzer();
  const prepare = (token:string) => tx.prepare(copy.e,create,token,slots,()=>bytes);
  return {e,view,rows,layout,read,details,copy,text,slots,tx,prepare,bytes,create};
}

test("Experiment matrix is opt-in, independent of analysis and never includes original events or links", async t => {
  const {view,rows,layout,read,details,copy,text} = await carried(t);
  assert.doesNotMatch(text,/"(events|column_bits|count|statistics|reports|follow|sample_id|original|compensation_state|s1|s2|r1|r2)"/);
  assert.deepEqual(copy.w.samples,[]);
  assert.deepEqual(copy.rows.map(r=>r.plannedMatrix?.matrix),[undefined,model.matrix,model.matrix,undefined]);
  assert.deepEqual(copy.rows[1].plannedMatrix?.parameters.map(c=>c.name),["FL1-A","FL2-A"]);
  const excluded = await buildExperimentCopy(view,rows,layout,all,read,false,noRead);
  assert.doesNotMatch(excluded.text,/"(matrices|matrixIndex)"/);
  const retained = await buildExperimentCopy(copy.w,copy.rows,copy.layout,{...none,compensation:true},noRead,false,noRead);
  const reopened = reopen(t,retained.text);
  assert.deepEqual(reopened.rows.map(r=>r.plannedMatrix),copy.rows.map(r=>r.plannedMatrix));
  assert.ok(reopened.rows.every(r=>!r.template&&!r.note&&!r.keywords));
  await assert.rejects(buildExperimentCopy(view,rows,layout,carry,read,false,async()=>[]),/Cannot copy/);
  const altered = structuredClone(view);
  altered.samples[0].fcs_only_unmixed = true;
  await assert.rejects(buildExperimentCopy(altered,rows,layout,carry,read,false,details));
});

test("Experiment matrix archive rejects corrupt references, extra payloads and ambiguous identities", async t => {
  const {text,slots} = await carried(t);
  const plan = JSON.parse(text).flowforge_presentation.platePlans;
  const [row] = plan.rows;
  const matrix = slots.planned[0].plannedMatrix!;
  assert.ok(validPlannedMatrix(matrix));
  assert.throws(()=>readPlatePlans({...plan,rows:[{...row,matrixIndex:12}]}));
  assert.throws(()=>readPlatePlans({...plan,rows:[{...row,matrixIndex:undefined}]}));
  for (const invalid of [
    {...matrix,events:[1]}, {...matrix,matrix:[[1,.1],[NaN,1]]},
    {...matrix,matrix:[[1,.1],[.1,0]]}, {...matrix,matrix:[[1,.1],[.1]]},
    {...matrix,parameters:[matrix.parameters[0],{...matrix.parameters[1],name:"fl1-a"}]},
    {...matrix,parameters:[matrix.parameters[0],{...matrix.parameters[1],column_bits:[1,2]}]},
    {...matrix,parameters:[matrix.parameters[0],{...matrix.parameters[1],amplifier:-1}]},
  ]) {
    assert.equal(validPlannedMatrix(invalid),false);
    assert.throws(()=>readPlatePlans({...plan,matrices:[invalid]}));
  }
});

test("Experiment matrix binds exact raw parameters in source order and blocks unsafe targets", async t => {
  const {view} = await carried(t);
  const sample = view.samples[0];
  const detail = {sample_id:sample.id,keywords:{"$P3N":"FL1-A","$P3G":"2","$P3V":"500"}};
  const matrix = copyPlannedMatrix(sample,detail);
  assert.equal(matrix.parameters[0].amplifier,2);
  assert.equal(bindPlannedMatrix(matrix,sample,detail).unavailable,"already");
  const target = structuredClone(sample);
  const cs = target.original_channels;
  [cs[2],cs[3]] = [cs[3],cs[2]];
  const match = bindPlannedMatrix(matrix,target,detail);
  assert.deepEqual(match.indices,[3,2]);
  assert.equal(match.replace,true);
  assert.deepEqual(plannedModel(matrix,match),{...model,channels:[3,2]});
  assert.equal(bindPlannedMatrix(matrix,sample,{...detail,keywords:{...detail.keywords,"$P3V":"450"}}).unavailable,"gain");
  assert.equal(bindPlannedMatrix(matrix,{...sample,compensation_source_id:"s2"},detail).unavailable,"protected");
  assert.equal(bindPlannedMatrix(matrix,{...sample,compensation_control:true},detail).unavailable,"protected");
  assert.equal(bindPlannedMatrix(matrix,{...sample,fcs_detector_spectral:true},detail).unavailable,"protected");
  assert.equal(bindPlannedMatrix(matrix,{...sample,editable_fcs_restored:true},detail).unavailable,"protected");
  for (const modification of [{label:"alias"},{name:"fl1-a"},{range:3}]) {
    const altered = structuredClone(sample);
    Object.assign(altered.original_channels[2],modification);
    assert.equal(bindPlannedMatrix(matrix,altered,detail).unavailable,"channel");
  }
  cs.push({...cs[3],name:" FL1-A "});
  assert.equal(bindPlannedMatrix(matrix,target,detail).unavailable,"channel");
  assert.throws(()=>copyPlannedMatrix(target,detail));
});

test("Experiment matrix review cancels cleanly and rejects stale, repeated or malformed selections", async t => {
  const {tx,copy,prepare,slots,create,bytes} = await carried(t);
  const before = copy.e.export_project();
  prepare("first");
  tx.discard("first");
  prepare("second");
  assert.throws(()=>tx.commit(copy.e,"first",[]));
  assert.throws(()=>tx.commit(copy.e,"second",["unknown"]));
  assert.throws(()=>tx.commit(copy.e,"second",[]));
  prepare("third");
  assert.throws(()=>tx.commit(copy.e,"third",[slots.planned[0].id,slots.planned[0].id]));
  assert.throws(()=>tx.prepare(copy.e,create,"bad",slots,file=>file===slots.files[0]?bytes:new Uint8Array(4)));
  assert.equal(copy.e.export_project(),before);
  const pending = prepare("fourth");
  assert.ok(pending.every(m=>m?.unknown&&!m.replace));
  const loaded = tx.commit(copy.e,"fourth",[]);
  assert.equal(loaded.samples.length,2);
  assert.ok(loaded.samples.every(s=>!s.compensation_state));
  assert.throws(()=>tx.commit(copy.e,"fourth",[]));
});

test("Experiment matrix applies only checked tubes and leaves fresh raw events, annotations and undo intact", async t => {
  const {tx,copy,prepare,slots,bytes} = await carried(t);
  const raw = engine(t);
  raw.import_fcs("fresh-0.fcs",bytes);
  const columnBits = JSON.parse(raw.export_project()).session.samples[0].original.column_bits;
  const matches = prepare("active");
  assert.deepEqual(matches.map(m=>m?.indices),[[2,3],[2,3]]);
  const result = tx.commit(copy.e,"active",[slots.planned[0].id]);
  const [first,second] = result.samples;
  assert.equal(first.events,915);
  assert.equal(first.annotations?.note,"管 0");
  assert.equal(second.annotations?.keywords.Lot,"L1");
  assert.deepEqual(first.compensation_state?.matrix,model.matrix);
  assert.equal(first.compensation_source_id,null);
  assert.equal(second.compensation_state,null);
  assert.ok(first.can_undo_compensation);
  const project = copy.e.export_project();
  assert.ok(columnBits.length);
  for (const sample of JSON.parse(project).session.samples) assert.deepEqual(sample.original.column_bits,columnBits);
  const saved = reopen(t,project);
  assert.deepEqual(saved.w.samples[0].compensation_state?.matrix,model.matrix);
  copy.e.dispatch("select_sample",JSON.stringify({id:first.id}));
  const undone = JSON.parse(copy.e.dispatch("undo_compensation","{}"));
  assert.equal(undone.samples[0].compensation_state,null);
});

test("Experiment matrix singular model does not import any tube or consume the empty plan", async t => {
  const {tx,copy,prepare,slots} = await carried(t);
  const before = copy.e.export_project();
  slots.planned[1].plannedMatrix!.matrix = [[1,1],[1,1]];
  prepare("failed");
  assert.throws(()=>tx.commit(copy.e,"failed",slots.planned.map(s=>s.id)));
  assert.equal(copy.e.export_project(),before);
  prepare("retry");
  const result = tx.commit(copy.e,"retry",[slots.planned[0].id]);
  assert.deepEqual(result.samples[0].compensation_state?.matrix,model.matrix);
  assert.equal(result.samples[1].compensation_state,null);
});

test("export a group with acquired tubes, planned wells, virtual specimens and number overrides", async t => {
  const {w,rows,layout,read,e}=source(t);
  const nodes=w.experiment_hierarchy!.nodes;
  nodes.push({id:"out",name:"Other",kind:"group",parent_id:null,sample_ids:[],control:null},
    {id:"other",name:"Specimen",kind:"specimen",parent_id:"out",sample_ids:[],control:null});
  rows.push({name:"External",id:"pending-out",specimen_id:"other",unplaced:true});
  layout.numbers.set("node:other","LEGACY");
  const before=structuredClone({w,rows,layout});
  const original=e.export_project();
  const part=templateSelection(w,rows,layout,{kind:"node",ids:["g"]},false);
  const {text}=await buildExperimentCopy(part.workspace,part.rows,part.layout,all,read,false);
  const next=reopen(t,text);
  assert.deepEqual(next.w.experiment_hierarchy!.nodes.map(n=>n.id),["g","owner","empty"]);
  assert.deepEqual(next.rows.map(r=>r.name),["First","Tube 0","Tube 1","Next"]);
  assert.equal(next.rows[3].specimen_name,"Future");
  assert.equal(next.rows[3].parent_id,"g");
  assert.equal(next.layout.numbers.get("node:empty"),"E5");
  assert.equal(next.layout.numbers.get('["g","Future"]'),"F4");
  assert.doesNotMatch(text,/Other|External|LEGACY|column_bits|"events"/);
  assert.deepEqual({w,rows,layout},before);
  assert.equal(e.export_project(),original);
});

test("specimen selection retains group paths and reanchors pending tubes without leaking another member", async t=>{
  const {w,rows,layout,read}=source(t);
  const nodes=w.experiment_hierarchy!.nodes;
  const first=nodes[1].sample_ids.shift()!;
  nodes.splice(0,0,{id:"other",name:"Specimen",kind:"specimen",parent_id:null,sample_ids:[first],control:null});
  const part=templateSelection(w,rows,layout,{kind:"node",ids:["owner"]},false);
  assert.deepEqual(part.workspace.experiment_hierarchy!.nodes.map(n=>n.id),["g","owner"]);
  assert.equal(part.layout.before.get("r1"),w.samples[1].id);
  const reads:string[]=[];
  const {text}=await buildExperimentCopy(part.workspace,part.rows,part.layout,all,async id=>{reads.push(id);return read(id)},false);
  assert.deepEqual(reads,[w.samples[1].id]);
  const next=reopen(t,text);
  assert.deepEqual(next.rows.map(r=>r.name),["First","Tube 1"]);
  assert.equal(next.rows[0].follow,undefined);
  assert.doesNotMatch(text,/Tube 0|L0|Future|column_bits|LEGACY/);
  const both=templateSelection(w,rows,layout,{kind:"node",ids:["other","owner"]},false);
  assert.deepEqual(both.workspace.experiment_hierarchy!.nodes.map(n=>n.id),["other","g","owner"]);
});

test("selecting one acquired sample reads only its analysis, with no neighboring plans or event data",async t=>{
  const {w,rows,layout,read}=source(t);
  const part=templateSelection(w,rows,layout,{kind:"sample",ids:[w.samples[1].id]},false);
  assert.equal(part.name,"Tube 1");
  assert.equal(part.rows.length,0);
  assert.equal(part.layout.numbers.size,0);
  const out=await buildExperimentCopy(part.workspace,part.rows,part.layout,{...all,notes:false},read,false);
  assert.equal(out.loaded,1);
  const result=reopen(t,out.text);
  assert.equal(result.rows[0].template?.gates[0].name,"Subset");
  assert.deepEqual(result.rows[0].keywords,{Lot:"L1"});
  assert.doesNotMatch(out.text,/L0|管 1|First|Tube 0|Future|column_bits/);
  const fresh=engine(t);fresh.dispatch("demo",JSON.stringify({events:805}));
  result.e.stage_fcs("new.fcs",fresh.export_raw_events("fcs",false));
  const loaded=withPlannedNotes(result.e,result.rows,planned=>JSON.parse(result.e.finish_organized(JSON.stringify({planned,parent_id:null,paths:[[]]}))));
  assert.equal(loaded.samples[0].events,805);
  assert.equal(loaded.samples[0].gates[0].name,"Subset");
  assert.equal(loaded.samples[0].display_name,"Tube 1");
});

test("only independent branches can exclude controls verified elsewhere in the source",async t=>{
  const {w,rows,layout,read}=source(t);
  const nodes=w.experiment_hierarchy!.nodes;
  const first=nodes[1].sample_ids.shift()!;
  const target=w.samples[1].id;
  nodes.push({kind:"specimen",id:"ref",name:"Controls",parent_id:null,sample_ids:[first],
    control:{kind:"ordinary_specimen",specimen_id:"refA"}});
  const matrix={parameters:["A"],matrix:[[1]]};
  const config={node_id:"ref",controls:[],universal_negative:null,empty_population_policy:"require_events" as const};
  w.ordinary_specimens=[{id:"refA",config,parameters:["A"],donors:[],published:false,
    aggregate:matrix,automatic_aggregate:matrix}];
  const independent=()=>templateSelection(w,rows,layout,{kind:"sample",ids:[target]},false);
  const part=independent();
  const {text}=await buildExperimentCopy(part.workspace,part.rows,part.layout,all,read,false);
  assert.deepEqual(reopen(t,text).rows.map(r=>r.name),["Tube 1"]);
  assert.doesNotMatch(text,/Controls|refA|Tube 0|column_bits/);
  assert.throws(()=>experimentCopySummary(w,rows,layout,none,false));
  assert.throws(()=>templateSelection(w,rows,layout,{kind:"sample",ids:[first]},false));
  config.node_id="orphan";
  assert.throws(()=>experimentCopySummary(independent().workspace,[],emptyLayout(),none,false));
  config.node_id="ref";
  w.ordinary_specimens[0].config.controls=[{sample_id:target,parameter:"A",positive_gate_id:"p",negative_gate_id:"n",statistic:"mean"}];
  assert.throws(independent);
});

test("template subtree selection refuses stale IDs and compensation links across the cut",t=>{
  const {w,rows,layout}=source(t);
  for (const kind of ["node","sample"] as const)
    for(const ids of [[],["bad"],["g","g"]])
      assert.throws(()=>templateSelection(w,rows,layout,{kind,ids},false));
  const all=templateSelection(w,rows,layout,{kind:"root"},true);
  assert.equal(all.workspace,w);
  w.samples[1].compensation_source_id=w.samples[0].id;
  assert.throws(()=>templateSelection(w,rows,layout,{kind:"sample",ids:[w.samples[0].id]},false));
});
