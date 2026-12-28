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
import { autoRules, readRules, scopeLayout } from "../src/scope-layout.ts";
import { defaultFileTable } from "../src/file-table.ts";
import { reportFormat, reportItem } from "../src/report-layout.ts";
import {
  reportTargets,
  sampleOptionKey,
  sampleRules,
  planAllOptions,
  saveOptionDefault,
  loadOptionDefault,
  clearOptionDefault,
  clearDefaultFilters,
  optionDefaultRevision,
  readDefaultAuditColumns,
  saveDefaultAuditColumns,
} from "../src/report-preferences.ts";
import { defaultReportPlotOptions } from "../src/report-plot-options.ts";
import type { Workspace } from "../src/types";
const specimen = (id: string, sample_ids: string[], parent_id: string | null = null) => ({
  kind: "specimen",
  id,
  name: id,
  sample_ids,
  parent_id,
});
const w = {
  samples: ["a", "b", "c"].map((id) => ({ id, name: id, plots: [], gates: [] })),
  experiment_hierarchy: {
    name: "Demo",
    nodes: [
      { kind: "group", id: "G", parent_id: null, name: "Set" },
      specimen("X", ["a"], "G"),
      specimen("Y", ["b"]),
      specimen("Z", []),
    ],
  },
} as unknown as Workspace;
const appearance = { ...defaultReportPlotOptions, hierarchy: true, specimen: true };
const options = { ...autoRules, perRow: 3, selection: { plotNames: ["CD45"] }, appearance };
const manual = {
  format: reportFormat as typeof reportFormat,
  header: "",
  footer: "",
  landscape: false,
  pages: [[reportItem("box", { x: 30, y: 65, h: 100, w: 100 })]],
};
test("apply all follows nested and unassigned samples, never an empty specimen, single undo restores all docs", () => {
  const s = scopeHistory(new Map([["Y", { options: autoRules, manual }]]));
  const updates = planAllOptions(w, s.docs, "X", { options }, false, false, false);
  assert.deepEqual([...updates.keys()], ["@file", "X", "Y", ...w.samples.map((t) => sampleOptionKey(t.id))]);
  const next = updateScopeBook(s, updates);
  assert.equal(next.docs.get("Y")!.manual, manual);
  assert.deepEqual(next.docs.get(sampleOptionKey("c"))!.options.selection, { plots: [] });
  assert.deepEqual(next.docs.get("Y")!.options.selection, { plotNames: ["CD45"] });
  assert.equal(travelScopes(next, false)!.docs, s.docs);
  const redo = travelScopes(travelScopes(next, false)!, true)!;
  assert.equal(redo.docs, next.docs);
});
test("manual changes affect only appearance, never target automatic rules or objects", () => {
  const a = { ...sampleRules, landscape: true, perRow: 4, header: "Keep" };
  const state = scopeHistory(new Map([[sampleOptionKey("b"), { options: a }]]));
  const changes = planAllOptions(w, state.docs, "X", { options, manual }, true, false, false);
  assert.deepEqual(changes.get(sampleOptionKey("b")), { options: { ...a, appearance }, pinned: true });
  assert.deepEqual(changes.get("X"), { options: { ...autoRules, appearance }, pinned: true });
  assert.deepEqual(changes.get("Y")!.options, { ...autoRules, appearance });
});
test("Apply to all preserves the saved source layout across edits and pending mode switches", () => {
  const saved = { ...autoRules, header: "Saved", perRow: 4 };
  const state = scopeHistory(new Map([["X", { options: saved, manual }]]));
  const edits = { options, manual: { ...manual, header: "Unsaved" } };
  const fromManual = planAllOptions(w, state.docs, "X", edits, true, false, false);
  assert.equal(fromManual.get("X")?.manual, manual);
  assert.deepEqual(fromManual.get("X")?.options, { ...saved, appearance });
  const fromAuto = planAllOptions(w, state.docs, "X", { options }, false, false, false);
  assert.equal(fromAuto.get("X")?.manual, manual);
  assert.deepEqual(fromAuto.get("X")?.options, options);
  const fresh = planAllOptions(w, new Map(), "X", edits, true, false, false, () => saved);
  assert.deepEqual(fresh.get("X"), { options: { ...saved, appearance }, pinned: true });
});
test("one NCF well can update its own tube options only", () => {
  const owner = { ...w, samples: w.samples.slice(0, 1) };
  const rows = planAllOptions(owner, new Map(), sampleOptionKey("a"), { options }, false, true, false);
  assert.deepEqual([...rows.keys()], [sampleOptionKey("a")]);
  assert.throws(() => planAllOptions(owner, new Map(), "@file", { options }, false, true, false));
});
test("automatic selections and plot settings survive archive, including explicit factory defaults", () => {
  const s = scopeHistory();
  const next = updateScopeBook(s, planAllOptions(w, s.docs, "@file", { options }, false, false, false));
  const archived = JSON.parse(JSON.stringify(archiveBook(w, next.docs)));
  const roundtrip = readBook(w, archived);
  assert.equal(roundtrip.skipped, 0);
  assert.equal(roundtrip.docs.size, 6);
  for (const [key, v] of roundtrip.docs)
    assert.deepEqual(
      v.options,
      key.startsWith("@sample-options/") ? { ...options, selection: { plots: [] } } : options,
    );
  const reset = updateScopeBook(next, new Map([["Y", { ...defaultDoc, pinned: true }]]));
  assert.deepEqual(readBook(w, archiveBook(w, reset.docs)).docs.get("Y")?.options, autoRules);
});
test("object ID selection never crosses documents, even via an untrusted template", () => {
  const explicit = { ...options, selection: { plots: [JSON.stringify(["a", "p1"])] } };
  assert.throws(() => scopeSource(w, "X", { options: explicit }, false), /by name/);
  assert.throws(() => planAllOptions(w, new Map(), "X", { options: explicit }, false, false, true), /图名/);
  const raw = JSON.stringify({ format: "flowforge-scope-auto-v1", kind: "specimen", options: explicit });
  assert.throws(() => importScopeSource(raw, "in.json", false));
  const scoped = archiveBook(w, new Map([["X", { options: explicit }]]));
  assert.deepEqual(readBook(w, scoped).docs.get("X")?.options, explicit);
});
test("manual templates carry independent titles and gate labels, rejecting corrupt fields", () => {
  const clip = scopeSource(w, "X", { options, manual }, false);
  const imported = importScopeSource(clip.raw, "a.json", false);
  const next = planScopes(w, scopeHistory(), ["Y"], imported, false).next;
  assert.deepEqual(next?.docs.get("Y")?.options.appearance, appearance);
  const corrupt = JSON.stringify({ ...JSON.parse(clip.raw), appearance: { ...appearance, gateName: 1 } });
  assert.throws(() => importScopeSource(corrupt, "b.json", false));
});
test("per-kind defaults persist only deliberate reusable settings and handle denied storage", () => {
  const d = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      setItem: (key: string, v: string) => storage.set(key, v),
      getItem: (key: string) => storage.get(key),
      removeItem: (key: string) => storage.delete(key),
    },
  });
  try {
    saveOptionDefault("X", options, false, false);
    assert.deepEqual(loadOptionDefault("Y"), options);
    assert.deepEqual(loadOptionDefault("@file"), autoRules);
    assert.deepEqual(loadOptionDefault(sampleOptionKey("a")), sampleRules);
    saveOptionDefault("X", { ...autoRules, appearance: { ...appearance, title: false } }, true, false);
    assert.equal(loadOptionDefault("Y").perRow, 3);
    assert.equal(loadOptionDefault("Y").appearance?.title, false);
    clearOptionDefault("Y");
    assert.deepEqual(loadOptionDefault("X"), autoRules);
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw Error("blocked");
      },
    });
    assert.deepEqual(loadOptionDefault("X"), autoRules);
    assert.throws(() => saveOptionDefault("X", options, false, false), /browser/);
  } finally {
    if (d) Object.defineProperty(globalThis, "localStorage", d);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
test("missing and duplicated samples never inherit report settings", () => {
  const w2 = { ...w, samples: [...w.samples, w.samples[0]] };
  assert.throws(() => planAllOptions(w2, new Map(), "X", { options }, false, false, false));
  const a = readBook(w, { version: 1, rules: [{ key: sampleOptionKey("removed"), options }] });
  assert.equal(a.skipped, 1);
  assert.equal(a.docs.size, 0);
});
test("sample-only rows materialize a by-name filter with their own explicit IDs", () => {
  const project = structuredClone(w);
  for (const tube of project.samples)
    tube.plots = [
      { id: "p" + tube.id, name: "CD45", visible: true, kind: "scatter" },
      { id: "q", name: "CD45", visible: false, kind: "scatter" },
      { id: "r", name: "FSC", visible: true, kind: "scatter" },
    ] as typeof tube.plots;
  const applied = planAllOptions(project, new Map(), "@file", { options }, false, false, false);
  const archive = archiveBook(project, applied)!;
  const docs = readBook(project, archive);
  for (const { id } of project.samples)
    assert.deepEqual(docs.docs.get(sampleOptionKey(id))?.options.selection, {
      plots: [JSON.stringify([id, "p" + id])],
    });
  archive.rules!.find((r) => r.key === sampleOptionKey("a"))!.options.selection = { plots: ['["b","pb"]'] };
  const damaged = readBook(project, archive);
  assert.equal(damaged.skipped, 1);
  assert.equal(damaged.docs.has(sampleOptionKey("a")), false);
});

test("only file reports retain automatic matrices and statistics, including apply all in either direction", () => {
  const binding = {saved:false, scope:"d".repeat(64), uid:"913f0719-1111-498e-bbbb-991234567890"};
  const custom={...autoRules,statTable:{...defaultFileTable,binding},autoMatrix:true};
  const draft={options:custom};
  const fromFile=planAllOptions(w,new Map(),"@file",draft,false,false,false);
  for(const [key,value] of fromFile)
    assert.deepEqual(value.options,key==="@file"?custom:autoRules);
  const fromSpecimen=planAllOptions(w,fromFile,"X",{options},false,false,false);
  assert.deepEqual(fromSpecimen.get("@file")?.options,{...custom,...options});
  const snapshot=archiveBook(w,fromFile);
  assert.deepEqual(readBook(w,snapshot).docs.get("@file")?.options,custom);
  assert.equal(readBook(w,{version:1,rules:[{key:"X",options:custom}]}).skipped,1);
  assert.equal(readBook(w,{version:1,rules:[{key:sampleOptionKey("a"),options:custom}]}).skipped,1);
  assert.throws(()=>saveOptionDefault("@file",custom,false,false),/project/);
  assert.throws(()=>scopeSource(w,"@file",draft,false),/project/);
  const reusable={...autoRules,statTable:defaultFileTable,autoMatrix:true};
  const copy=scopeSource(w,"@file",{options:reusable},false);
  const parsed=importScopeSource(copy.raw,"file.json",false);
  assert.ok("options" in parsed);
  assert.deepEqual(parsed.options,reusable);
  assert.throws(()=>importScopeSource(JSON.stringify({...JSON.parse(copy.raw),kind:"specimen"}),"x.json",false));
  for(const damaged of [{size:7},{size:19},{color:"red"},{bold:1},{preset:"unknown"},{rows:[[1]]},
    {binding:{...binding,saved:true}},{binding:{...binding,scope:"abc"}},{binding:null}])
    assert.equal(readRules({...custom,statTable:{...defaultFileTable,...damaged}}),undefined);
});

test("a table-only automatic file report has no blank sample captions, and stores no computed cells",()=>{
  const settings={type:"table",mode:"samples",shown:["sample"],metric:"count",
    plate:"",gate:"",query:"",only:false,excluded:[]} as const;
  const initial={...settings,shown:[...settings.shown],excluded:[]};
  const ref={saved:false,scope:"0".repeat(64),settings:initial};
  const prepared={ref,settings:initial,table:{name:"Report",columns:["Sample"],rows:[["Computed value"]]}};
  const rules={...autoRules,plots:false,gates:false,statTable:defaultFileTable};
  const doc=scopeLayout(w,w.samples,true,rules,prepared).doc;
  assert.deepEqual(doc.pages.map(p=>p.map(i=>i.kind)),[["table"]]);
  assert.equal(doc.pages[0][0].ownerId,"a");
  assert.deepEqual(doc.pages[0][0].table,ref);
  assert.ok(!JSON.stringify(doc).includes("Computed value"));
  assert.ok(!scopeLayout(w,w.samples,false,rules,prepared).doc.pages.flat().some(i=>i.kind==="table"));
});

test("Report source options preserve owner-specific field tokens and reject invalid flags", () => {
  const flags={templateInfo:true,plateInfo:true,flatGates:true};
  const rules={...autoRules,...flags,plots:false,gates:false,pageBreak:false,selection:{plotNames:[]}};
  assert.deepEqual(readRules(rules), rules);
  for (const name of Object.keys(flags))
    assert.equal(readRules({...rules,[name]:1}),undefined);
  const pages=scopeLayout(w,w.samples,true,rules).doc.pages;
  for (const tube of w.samples) {
    const row=pages.flat().filter(i=>i.ownerId===tube.id);
    assert.ok(row.some(i=>i.text==="{plateInfo}"));
    assert.ok(row.some(i=>i.text==="{templateInfo}"));
  }
});

test("full file audit paginates once, saves only bindings and stays on the original file", () => {
  const rows = Array.from({ length: 140 }, (_, i) => ({
    trailId: String(i+1), time: "2026-12-01 09:01:30", user:"secret-user", action:"secret-action",
    comments:"secret-comments", sampleIds:"1,20", computer:"secret-computer", version:"secret-version", actionId:"7",
  }));
  const rules = readRules({ ...autoRules, plots:false, stats:false, gates:false, audit:["user","action"] })!;
  for (const audit of [[], ["user","user"], ["invalid"], rows]) assert.equal(readRules({...rules,audit}), undefined);
  const doc = scopeLayout(w,w.samples,true,rules,undefined,rows).doc;
  assert.ok(doc.pages.length > 1);
  let start = 0;
  for (const page of doc.pages) {
    assert.equal(page.length, 1);
    const [item] = page;
    assert.equal(item.kind, "audit");
    assert.deepEqual(item.columns, rules.audit);
    assert.equal(item.start, start);
    start += item.limit!;
  }
  assert.equal(start, rows.length);
  assert.ok(!scopeLayout(w,w.samples,false,rules,undefined,rows).doc.pages.flat().some(i=>i.kind==="audit"));
  for (const draft of [{options:rules}, {options:rules,manual:doc}]) {
    const snapshot=archiveBook(w,new Map([["@file",draft]]));
    const saved=JSON.stringify(snapshot);
    assert.ok(!saved.includes("secret-"));
    const restored=readBook(w,JSON.parse(saved));
    assert.equal(restored.skipped,0);
    assert.deepEqual(restored.docs.get("@file")?.options,rules);
    assert.deepEqual(restored.docs.get("@file")?.manual?.pages.flat().map(i=>i.start),draft.manual?.pages.flat().map(i=>i.start));
    assert.throws(()=>scopeSource(w,"@file",draft,false),/audit/i);
  }
  const changes=planAllOptions(w,new Map(),"@file",{options:rules},false,false,false);
  for(const [key,doc] of changes)assert.deepEqual(doc.options.audit,key==="@file" ? rules.audit : undefined);
  assert.equal(readBook(w,{version:1,rules:[{key:"X",options:rules}]}).skipped,1);
  const raw=scopeSource(w,"@file",{options:autoRules},false).raw;
  assert.throws(()=>importScopeSource(JSON.stringify({...JSON.parse(raw),options:rules}),"foreign.json",false),/audit/i);
});


test("Sample reports navigate loaded owners in tree order, with unique labels for namesakes", () => {
  const owners = {
    ...w, active_id: "a",
    samples: w.samples.map(s => ({...s, display_name:"Repeated"})),
    experiment_hierarchy: {name:"Tree", nodes:[specimen("First", ["b","a","unloaded"])]},
  } as unknown as Workspace;
  const ordered=reportTargets(owners, "a")!;
  assert.equal(ordered.index,1);
  assert.deepEqual(ordered.options.map(r=>r.id),["b","a","c"]);
  assert.equal(ordered.options[1].label,"Repeated · First · a");
  assert.equal(new Set(ordered.options.map(r => r.label)).size, 3);
  assert.equal(reportTargets(owners, "b"), undefined);
  assert.equal(reportTargets({...owners, active_id:"gone"}, "gone"), undefined);
  assert.equal(reportTargets({...owners, samples:owners.samples.slice(0,1)}, "a"), undefined);
  assert.equal(reportTargets({...owners, samples:[...owners.samples, owners.samples[0]]}, "a"), undefined);
});

test("new report defaults retain column choices independently of plot and gate filters", () => {
  const named = { ...sampleRules, selection:{
    gatePaths: ['["root","cells"]'], plotNames:["CD45"], plotColumns:["absolute","unit","x.mean"],
    gateColumns:["count","gate"],
  }};
  const copy=structuredClone(named);
  const stripped=clearDefaultFilters(named);
  assert.deepEqual(stripped, {...sampleRules,selection:{
    plotColumns:["absolute","unit","x.mean"],gateColumns:["count","gate"],
  }});
  assert.deepEqual(named, copy);
  const { selection, ...noSelection } = sampleRules;
  assert.deepEqual(clearDefaultFilters({...sampleRules, selection:{plots:[]}}), noSelection);
  assert.deepEqual(clearDefaultFilters(sampleRules), sampleRules);
  assert.deepEqual(clearDefaultFilters({...sampleRules, selection:{plotNames:[],gateColumns:[]}}),
    {...sampleRules,selection:{gateColumns:[]}});
  assert.equal(clearDefaultFilters(autoRules),autoRules);
});

test("browser defaults invalidate cached reports after successful writes without crossing report kinds", () => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const data = new Map<string,string>();
  let blocked = false;
  Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{
    getItem:(k:string)=>data.get(k) ?? null,
    setItem:(k:string,s:string)=>{if(blocked)throw Error("denied");data.set(k,s);},
    removeItem:(k:string)=>data.delete(k),
  }});
  try {
    const start=optionDefaultRevision();
    const file={...autoRules,statTable:defaultFileTable,autoMatrix:true,header:"{reportTitle}"};
    const sample={...sampleRules,selection:{gateColumns:["count"]},perRow:4};
    saveOptionDefault("@file",file,false,false);
    saveOptionDefault(sampleOptionKey("demo"),sample,false,false);
    assert.equal(optionDefaultRevision(),start+2);
    assert.deepEqual(loadOptionDefault("@file"),file);
    assert.deepEqual(loadOptionDefault(sampleOptionKey("next")),sample);
    assert.equal(loadOptionDefault("specimen"),autoRules);
    assert.throws(()=>saveOptionDefault("specimen",file,false,true),/无效/);
    clearOptionDefault("@file");
    assert.equal(loadOptionDefault("@file"),autoRules);
    assert.deepEqual(loadOptionDefault(sampleOptionKey("next")),sample);
    blocked=true;
    assert.throws(()=>saveOptionDefault("@file",file,false,false),/browser/);
    assert.equal(optionDefaultRevision(),start+3);
    assert.equal(loadOptionDefault("@file"),autoRules);
  } finally {
    if(old)Object.defineProperty(globalThis,"localStorage",old);
    else Reflect.deleteProperty(globalThis,"localStorage");
  }
});

test("audit column presets never store records or enable an audit table in an unrelated report",()=>{
  const old=Object.getOwnPropertyDescriptor(globalThis,"localStorage");
  const data=new Map<string,string>();
  Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{
    getItem:(k:string)=>data.get(k)??null,
    setItem:(k:string,s:string)=>data.set(k,s),
    removeItem:(k:string)=>data.delete(k),
  }});
  try {
    const defaultColumns=[...readDefaultAuditColumns()];
    saveDefaultAuditColumns(["time","user"]);
    assert.deepEqual([...data.values()],['["time","user"]']);
    assert.deepEqual(readDefaultAuditColumns(),["time","user"]);
    assert.equal(loadOptionDefault("@file").audit,undefined);
    assert.throws(()=>saveDefaultAuditColumns(["user","user"]));
    assert.throws(()=>saveDefaultAuditColumns([]));
    assert.deepEqual(readDefaultAuditColumns(),["time","user"]);
    data.set([...data.keys()][0],JSON.stringify([{user:"private"}]));
    assert.deepEqual(readDefaultAuditColumns(),defaultColumns);
    saveDefaultAuditColumns(defaultColumns);
    assert.equal(data.size,0);
    Object.defineProperty(globalThis,"localStorage",{configurable:true,get(){throw Error("blocked");}});
    assert.deepEqual(readDefaultAuditColumns(),defaultColumns);
  } finally {
    if(old)Object.defineProperty(globalThis,"localStorage",old);
    else Reflect.deleteProperty(globalThis,"localStorage");
  }
});

test("factory report summary is optional, checked and backward compatible", () => {
  const legacy = { ...autoRules, header: sampleRules.header, stats: false };
  assert.deepEqual(readRules(legacy), legacy);
  assert.deepEqual(readRules(sampleRules), sampleRules);
  assert.equal(readRules({ ...legacy, runInfo: 1 }), undefined);
  assert.deepEqual(readRules({ ...legacy, runInfo: false }), legacy);
  assert.equal(sampleRules.stats, true);
  assert.equal(sampleRules.runInfo, true);
  assert.equal(sampleRules.acquisition, false);
  assert.deepEqual(sampleRules.selection, { plotColumns: ["gate","count","parent","x.mean","y.mean"] });
});
