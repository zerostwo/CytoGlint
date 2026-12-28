import { test } from "node:test";
import assert from "node:assert/strict";
import {
  archiveBook,
  defaultDoc,
  importScopeSource,
  planScopes,
  readBook,
  scopeHistory,
  scopeSource,
  travelScopes,
  updateScopeBook,
} from "../src/scope-book.ts";
import { newReportCopy, nextTreeCopy } from "../src/scope-tree.ts";
import { autoRules, scopeLayout, readRules } from "../src/scope-layout.ts";
import { parseReportTemplate, sheetSize } from "../src/report-layout.ts";
import type { Workspace } from "../src/types";
const fixture = () => {
  const samples = ["a", "b", "c"].map((id) => ({
    id,
    events: 1000,
    name: "Tube " + id,
    channels: [],
    plots: [1, 2].map((i) => ({
      id: id + i,
      visible: true,
      kind: "scatter",
      settings: { x: 0, y: 1 },
      population_gate_id: null,
    })),
    gates: [{ id: id + "gate", name: "Parent", count: 20 }],
    compensation_state: {
      method: "compensation",
      channels: [0, 1, 2],
      matrix: [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ],
    },
    native_acquisition: { channel_gains: { status: "decoded", value: { "FL-1": 100, "FL-2": 300 } } },
  }));
  return {
    samples,
    plot_views: samples.flatMap((s) =>
      s.plots.map((p) => ({ id: p.id, sample_id: s.id, gates: [], data: { available: true } })),
    ),
    experiment_hierarchy: {
      name: "Project",
      nodes: [
        { id: "X", name: "Alpha", kind: "specimen", sample_ids: ["a", "b"] },
        { id: "Y", name: "Beta", kind: "specimen", sample_ids: ["c"] },
        { id: "Z", name: "Empty", kind: "specimen", sample_ids: [] },
      ],
    },
  } as unknown as Workspace;
};
const rules = {
  ...autoRules,
  header: "{reportTitle} · {sampleCount}",
  landscape: true,
  acquisition: true,
  matrix: true,
};
test("Source line, two plots, live statistics and matrix fit a landscape page together", () => {
  const w = fixture();
  const { doc } = scopeLayout(w, w.samples, false, rules);
  assert.equal(doc.pages.length, 3);
  for (const [i, page] of doc.pages.entries()) {
    assert.deepEqual(
      page.map((o) => o.kind),
      ["text", "text", "plot", "plotStats", "plot", "plotStats", "gates", "matrix"],
    );
    assert.ok(page.every((o) => o.ownerId === w.samples[i].id));
  }
});
test("Layout bounds and table continuation across orientations and column counts", () => {
  const w = fixture();
  w.samples[0].gates = Array.from({ length: 74 }, () => w.samples[0].gates[0]);
  for (const landscape of [true, false])
    for (const perRow of [1, 2, 3, 4]) {
      const { doc, noGains, noMatrix } = scopeLayout(w, w.samples, false, {
        ...rules,
        landscape,
        perRow,
        gains: true,
      });
      const sheet = sheetSize(landscape);
      assert.equal(noMatrix + noGains, 0);
      const checked = parseReportTemplate(JSON.stringify(doc), "scope");
      const items = checked.pages.flat();
      assert.equal(
        items.filter((r) => r.kind === "gates").reduce((sum, r) => sum + r.limit, 0),
        76,
      );
      assert.equal(items.filter((r) => r.kind === "gains").length, 3);
      assert.ok(checked.pages.every((p) => p.length > 1));
      for (const r of doc.pages.flat()) {
        assert.ok(r.x >= 12 && r.y >= 46 && r.x + r.w <= sheet.w - 12 && r.y + r.h <= sheet.h - 46);
      }
    }
});
test("Specimen breaks, sample breaks and unavailable views do not borrow another owner's image", () => {
  const w = fixture();
  w.plot_views[0].data.available = false;
  const o = { ...autoRules, plots: false };
  assert.equal(scopeLayout(w, w.samples, true, o).doc.pages.length, 2);
  assert.equal(scopeLayout(w, w.samples, false, o).doc.pages.length, 3);
  assert.equal(scopeLayout(w, w.samples, false, { ...o, pageBreak: false }).doc.pages.length, 1);
  const out = scopeLayout(w, w.samples, false, autoRules);
  assert.equal(out.noData, 1);
  assert.equal(out.doc.pages.flat().filter((i) => i.kind === "plot").length, 5);
});
test("Automatic templates omit sample data and never interchange file, sample and specimen", () => {
  const w = fixture();
  const clip = scopeSource(w, "X", { options: rules }, false);
  assert.ok(!clip.raw.includes("Tube") && !clip.raw.includes("Alpha"));
  const loaded = importScopeSource(clip.raw, "auto", false);
  const s = scopeHistory();
  assert.equal(planScopes(w, s, ["Y", "@file"], loaded, false).next, undefined);
  assert.equal(planScopes(w, s, ["Y", "Z"], loaded, false).next, undefined);
  const applied = planScopes(w, s, ["X", "Y"], clip, true).next!;
  assert.deepEqual([...applied.docs.keys()], ["Y"]);
  assert.deepEqual(applied.docs.get("Y")?.options, rules);
  assert.equal(s.docs.size, 0);
  assert.throws(() =>
    importScopeSource(JSON.stringify({ format: "flowforge-report-layout-v1" }), "bad", true),
  );
  for (const bad of [{ perRow: 0 }, { plots: 5 }, { foreign: true }, { header: "x".repeat(301) }]) {
    assert.equal(readRules({ ...rules, ...bad }), undefined);
  }
});
test("Manual and automatic documents survive independent edits, project reopen and atomic history", () => {
  const w = fixture(),
    m = scopeLayout(w, [w.samples[2]], false, rules).doc;
  const state = updateScopeBook(
    scopeHistory(),
    new Map([
      ["X", { options: rules }],
      ["Y", { options: autoRules, manual: m }],
    ]),
  );
  const archive = archiveBook(w, state.docs)!;
  const reopened = readBook(w, JSON.parse(JSON.stringify(archive)));
  assert.equal(reopened.skipped, 0);
  assert.equal(reopened.docs.size, 2);
  assert.deepEqual(reopened.docs.get("X")?.options, rules);
  assert.equal(reopened.docs.get("Y")?.manual?.pages.length, 1);
  const reset = planScopes(w, state, ["X", "Y"], undefined, false).next!;
  assert.equal(reset.docs.size, 0);
  const undone = travelScopes(reset, false)!;
  assert.equal(undone.docs, state.docs);
  assert.equal(travelScopes(undone, true)?.docs.size, 0);
  assert.equal(travelScopes(updateScopeBook(undone, new Map([["Y", defaultDoc]])), true), undefined);
  w.experiment_hierarchy!.nodes[0].sample_ids = [];
  assert.equal(readBook(w, archiveBook(w, state.docs)).docs.size, 2);
  archive.rules![0].options = { ...rules, perRow: -1 };
  const broken = readBook(w, archive);
  assert.equal(broken.skipped, 1);
  assert.deepEqual([...broken.docs.keys()], ["Y"]);
});

test("Do not orphan the last gate table of a multi-sample specimen in a file report", () => {
  const w = fixture();
  const { doc } = scopeLayout(w, w.samples, true, autoRules);
  assert.equal(doc.pages.length, 3);
  for (const page of doc.pages) {
    assert.equal(new Set(page.map((o) => o.ownerId)).size, 1);
    assert.equal(page.filter((o) => o.kind === "plot").length, 2);
    assert.equal(page.filter((o) => o.kind === "gates").length, 1);
  }
});

import { sampleMatrixTable, spilloverSources, spilloverTable, boundSpillover, spilloverItems } from "../src/report-spillover.ts";
const fileAuto = {...autoRules, plots:false, gates:false, stats:false, autoMatrix:true};
function controlProject(n=2) {
  const w = fixture(), [a,b,c] = w.samples;
  const parameters = Array.from({length:n},(_,i)=>"D"+(i+1)+"-A");
  const controls = [a,b].map((s,i)=>({parameter:parameters[i],sample_id:s.id}));
  const donors = controls.map(row=>({...row,status:"valid",manual:true,specimen_id:"g"}));
  Object.assign(a,{ordinary_control:donors[0]});
  Object.assign(b,{ordinary_control:donors[1]});
  c.ordinary_source = {specimen_id:"g"};
  const matrix = parameters.map((_,i)=>parameters.map((_,j)=>i===j ? 1 : (i*n+j+1)/100));
  const aggregate = {parameters,matrix};
  const calculated = structuredClone(aggregate);
  calculated.matrix[1][0] = .23;
  Object.assign(w,{ordinary_specimens:[{id:"g", config:{node_id:"X",controls},donors,parameters,
    aggregate,automatic_aggregate:calculated}]});
  return w;
}
test("Auto compensation summary follows the aggregate, not a linked tube or individual donor",()=>{
  const w = controlProject();
  const {sources,missing} = spilloverSources(w);
  assert.equal(missing,0);
  assert.equal(sources.length,1);
  assert.deepEqual(spilloverTable(sources[0],false,false).rows,[["D1-A","100","3"],["D2-A","2","100"]]);
  assert.equal(spilloverTable(sources[0],true,true).rows[0][2],"23");
  const {doc} = scopeLayout(w,w.samples,true,fileAuto);
  assert.equal(doc.pages.length,1);
  assert.deepEqual(doc.pages.flat().map(i=>i.matrixRef?.calculated),[false,true]);
  assert.ok(!scopeLayout(w,w.samples,false,fileAuto).doc.pages.flat().some(i=>i.matrixRef));
  assert.equal(readRules({...autoRules,autoMatrix:1}),undefined);
  assert.deepEqual(readRules(autoRules),autoRules);
  assert.equal(readRules(fileAuto)?.autoMatrix,true);
});
test("File report matrix references survive project reload and never retarget stale identities",()=>{
  const w = controlProject();
  const {doc} = scopeLayout(w,w.samples,true,fileAuto);
  const archived = archiveBook(w,new Map([["@file",{options:fileAuto,manual:doc}]]));
  assert.ok(!JSON.stringify(archived).includes("0.23"));
  const restored = readBook(w,JSON.parse(JSON.stringify(archived))).docs.get("@file")!;
  assert.ok(restored.options.autoMatrix);
  const item = restored.manual!.pages[0][0];
  w.ordinary_specimens![0].aggregate.matrix[1][0] = .1834;
  assert.equal(boundSpillover(spilloverSources(w).sources,item,true)!.rows[0][2],"18.34");
  assert.equal(boundSpillover(spilloverSources(w).sources,{...item,ownerId:"b"},true),undefined);
  assert.throws(()=>parseReportTemplate(JSON.stringify({...doc,pages:[[{...item,matrixRef:{...item.matrixRef,first:-1}}]]}),"scope"));
  assert.throws(()=>parseReportTemplate(JSON.stringify({...doc,pages:[[{...item,ownerId:undefined}]]})));
  w.ordinary_specimens![0].donors[0].status = "invalid";
  assert.equal(scopeLayout(w,w.samples,true,fileAuto).noAutoMatrix,1);
  assert.equal(boundSpillover(spilloverSources(w).sources,item,false),undefined);
  w.ordinary_specimens![0].donors[0].status = "valid";
  w.ordinary_specimens![0].aggregate.matrix[1][0] = NaN;
  assert.equal(spilloverSources(w).sources.length,0);
  w.ordinary_specimens = [];
  assert.equal(spilloverSources(w).missing,1);
});
test("Spillover summary paginates all 63 by 63 channel pairs exactly once per basis",()=>{
  const w=controlProject(63);
  const {sources} = spilloverSources(w);
  for(const landscape of [true,false]) {
    const items=spilloverItems(sources[0],false,landscape);
    const covered = new Set<string>();
    for(const item of items){
      const table = boundSpillover(sources,item,false)!;
      assert.ok(item.y + item.h <= sheetSize(landscape).h-46);
      for(const row of table.rows.slice(item.start,item.start+item.limit)) {
        for(const col of table.columns.slice(1)){
          const key=row[0]+"→"+col;
          assert.ok(!covered.has(key));
          covered.add(key);
        }
      }
    }
    assert.equal(covered.size,63*63);
  }
});
test("Standalone automatic targets keep channel order, omit followers and reject ambiguous sources",()=>{
  const w=fixture(), s=w.samples[0];
  const m={method:"compensation",channels:[2,0],matrix:[[1,.01],[.023,1]]};
  Object.assign(s,{original_channels:[{name:"B"},{name:"C"},{name:"A"}],compensation_state:m,
    auto_compensation:{status:"valid",automatic_model:m,input:{target_sample_id:s.id},manual_parameters:[]}});
  w.samples[1].compensation_source_id=s.id;
  const {sources}=spilloverSources(w);
  assert.equal(sources.length,1);
  assert.deepEqual(spilloverTable(sources[0],false,false).rows,[["A","100","2.3"],["B","1","100"]]);
  assert.deepEqual(sampleMatrixTable(s,false)?.rows,spilloverTable(sources[0],false,false).rows);
  s.auto_compensation!.input.target_sample_id="b";
  assert.equal(spilloverSources(w).missing,1);
  assert.equal(spilloverSources(w).sources.length,0);
});

test("tree report copies supersede earlier requests, including repeat copies from one editor", () => {
  const matrix = nextTreeCopy();
  const specimen = nextTreeCopy();
  const sample = nextTreeCopy();
  assert.deepEqual(newReportCopy(matrix, sample, specimen), { report: "sample", order: sample });
  assert.equal(newReportCopy(sample, undefined, specimen), undefined);
  assert.equal(newReportCopy(sample, sample, specimen), undefined);
  const sameSpecimenAgain = nextTreeCopy();
  assert.deepEqual(newReportCopy(sample, sample, sameSpecimenAgain), {
    report: "specimen", order: sameSpecimenAgain,
  });
  // A newer unfulfilled copy or session reset must not fall back to either editor.
  const pending = nextTreeCopy();
  assert.equal(newReportCopy(pending, sample, sameSpecimenAgain), undefined);
  assert.equal(newReportCopy(pending), undefined);
});

import { spilloverLinks } from "../src/report-spillover.ts";
import { unavailableScopeItems } from "../src/scope-transfer.ts";
import { exportScopeObjects, objectPlan, resolveScopeObjects } from "../src/scope-objects.ts";
import { importReportObjects } from "../src/report-transfer.ts";

function matrixTemplate(n=2) {
  const w=controlProject(n);
  const [source]=spilloverSources(w).sources;
  const links=spilloverLinks([source],"a",false);
  const rows=[...spilloverItems(source,false,false), ...spilloverItems(source,true,false)].map(i=>[i]);
  const pick={rows,first:rows[0][0].id,page:0};
  const raw=exportScopeObjects(pick,false,w.samples,false,()=>links,true);
  return {w,links,pick,raw};
}
test("a file template asks once for a new aggregate, stores no matrix values, follows only that aggregate after reload",()=>{
  const {w,links,pick}=matrixTemplate();
  const layout=scopeLayout(w,w.samples,true,fileAuto).doc;
  layout.pages=[[],...pick.rows,[]];
  const clip=scopeSource(w,"@file",{options:fileAuto,manual:layout},false,new Map([["a",links]]));
  assert.doesNotMatch(clip.raw,/0\.23|matrixRef|ownerId|automatic_aggregate|sample_id|"g"|donors/);
  const source=importScopeSource(clip.raw,"portable",false);
  const other=controlProject();
  const group=other.ordinary_specimens![0];
  group.id="new-control";
  for (const donor of group.donors) donor.specimen_id=group.id;
  group.aggregate.matrix[1][0]=.1569;
  group.automatic_aggregate!.matrix[1][0]=.248;
  const choices=spilloverLinks(spilloverSources(other).sources,"a",false);
  const catalogs=new Map([["@file",new Map([["a",choices]])]]);
  const initial=scopeHistory();
  const unbound=planScopes(other,initial,["@file"],source,false,undefined,{catalogs,choices:new Map()});
  assert(!unbound.next);
  assert.equal(unbound.rows[0].results?.length,1);
  const selected=new Map([["@file",new Map([["0-0",choices[0]]])]]);
  const apply=()=>planScopes(other,initial,["@file"],source,true,undefined,{catalogs,choices:selected});
  const plan=apply();
  assert(plan.next,plan.rows[0].error ?? "expected a valid file report");
  const book=readBook(other,JSON.parse(JSON.stringify(archiveBook(other,plan.next.docs))));
  const pages=book.docs.get("@file")!.manual!.pages;
  assert.deepEqual(pages.map(p=>p.length),[0,1,1,0]);
  assert.deepEqual(pages.flat().map(r=>r.matrixRef!.id),[group.id,group.id]);
  const values=()=>pages.flat().map(r=>boundSpillover(spilloverSources(other).sources,r,false)?.rows[0][2]);
  assert.deepEqual(values(),["15.69","24.8"]);
  const report=book.docs.get("@file")!.manual!;
  assert.equal(unavailableScopeItems(other,"@file",report),0);
  group.aggregate.matrix[1][0]=.1;
  assert.deepEqual(values(),["10","24.8"]);
  group.donors[0].status="invalid";
  assert.deepEqual(values(),[undefined,undefined]);
  assert.equal(unavailableScopeItems(other,"@file",report),2);
  assert.deepEqual(pages.flat().map(r=>r.ownerId),["a","a"]);
  catalogs.get("@file")!.set("a",[]);
  assert(!apply().next);
  assert.throws(()=>importScopeSource(JSON.stringify({...JSON.parse(clip.raw),kind:"specimen"}),"x",false));
});
test("file objects preserve both row and detector slices but never import as a sample or a specimen",()=>{
  const {w,links,pick,raw}=matrixTemplate(52);
  const plan=objectPlan(raw,false);
  const choices=[{id:"a",links}];
  assert(plan.fileOnly && plan.parts[0].slots.length===1);
  assert.throws(()=>importReportObjects(plan.parts[0].raw,w.samples[0],false,links));
  assert.throws(()=>exportScopeObjects(pick,false,w.samples,true,()=>links));
  assert.throws(()=>resolveScopeObjects(plan,w.samples,choices,true,false));
  assert.throws(()=>resolveScopeObjects(plan,w.samples,choices,false,false,true));
  assert.throws(()=>resolveScopeObjects(plan,w.samples,[{id:"b",links}],true,false,true));
  const got=resolveScopeObjects(plan,w.samples,choices,true,false,true);
  const slices=(p:typeof pick)=>p.rows.flat().map(({matrixRef,start,limit,ownerId})=>({matrixRef,start,limit,ownerId}));
  assert.deepEqual(slices(got),slices(pick));
  assert(pick.rows.some(r=>r[0].start>0 && r[0].matrixRef!.first>0));
});
test("malformed or misplaced matrix references and incompatible detector order fail before insertion",()=>{
  const {w,links,raw}=matrixTemplate();
  for (const corrupt of [
    (d:any)=>d.format="flowforge-report-objects-v3",
    (d:any)=>d.groups[0].objects.format="flowforge-report-objects-v2",
    (d:any)=>d.groups[0].objects.links[0].parameters=["A","A"],
    (d:any)=>d.groups[0].objects.links[0].id="foreign",
    (d:any)=>d.groups[0].objects.pages[0][0].matrixRef={id:"foreign"},
    (d:any)=>d.groups[0].objects.pages[0][0].slice.id="foreign",
    (d:any)=>d.groups[0].objects.pages[0][0].slice.first=1,
    (d:any)=>d.groups[0].objects.pages[0][0].slice.count=0,
    (d:any)=>d.groups[0].objects.pages[0][0].slice.calculated=1,
    (d:any)=>d.groups[0].objects.pages[0][0].start=3,
    (d:any)=>d.groups[0].objects.pages[0][0].columns=["X"],
    (d:any)=>d.groups[0].objects.pages[0][0].text="0.12",
    (d:any)=>delete d.groups[0].objects.pages[0][0].link,
    (d:any)=>d.groups[0].objects.pages[0][0].values=[[1,.15],[.2,1]],
    (d:any)=>{const i=d.groups[0].objects.pages[0][0];delete i.slice;delete i.link;},
  ]){
    const doc=JSON.parse(raw);
    corrupt(doc);
    assert.throws(()=>objectPlan(JSON.stringify(doc),false));
  }
  for(const patch of [{type:"sample"},{parameters:["D2-A","D1-A"]}]){
    const invalid=structuredClone(links);
    Object.assign(invalid[0].description,patch);
    assert.throws(()=>resolveScopeObjects(objectPlan(raw,false),w.samples,[{id:"a",links:invalid}],true,true,true));
  }
});
