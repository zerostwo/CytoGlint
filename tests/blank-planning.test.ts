import test from "node:test";
import {cleanPrefix} from "../src/name-prefixes.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  afterFilling,
  archivePlatePlans,
  readPlatePlans,
  readUnplaced,
  plannedIssue,
  suggestedSpecimen,
  type BlankRow,
  type PlannedWell,
  type UnplacedSample,
} from "../src/plate-plans.ts";
import { canCopyEvents, canDuplicateSample } from "../src/blank-sample.ts";
import {
  duplicateKeywords,
  duplicateNames,
  duplicateRows,
  fileSample,
  readDuplicateSources,
  keywordMap,
  proposedNames,
  replaceRows,
  reservedField,
  sourceKeywordConflicts,
  splitRows,
} from "../src/blank-planning.ts";
import { translateDiagnostic } from "../src/i18n-core.ts";
import type { Workspace, Sample } from "../src/types";
import type { AnalysisTemplate } from "../src/template-file.ts";

const w = {
  samples: [{ id: "s1", events: 102, name: "Sample 2", plots: [], location: { plate: "P", well: "A3" } }],
  experiment_hierarchy: {
    nodes: [
      { id: "G", kind: "group", name: "Group", sample_ids: [] },
      { id: "spec", kind: "specimen", name: "Test", parent_id: "G", sample_ids: ["s1"] },
      { id: "root", kind: "specimen", name: "Test", parent_id: null, sample_ids: [] },
      { id: "ctrl", kind: "specimen", name: "C", control: { kind: "ordinary" }, sample_ids: ["s3"] },
    ],
  },
} as unknown as Workspace;
const l = (en: string) => en;
const well: PlannedWell = {
  id: "w",
  name: "Sample 1",
  specimen_id: "spec",
  location: { plate: "P", well: "A1" },
};
const empty: UnplacedSample = {
  id: "z",
  unplaced: true,
  name: "Sample 3",
  specimen_id: "spec",
  keywords: { Donor: "A" },
};
const pending: UnplacedSample = {
  id: "a",
  unplaced: true,
  name: "C",
  specimen_name: "Panel",
  parent_id: "G",
};
const t = {
  format: "flowforge-analysis-template",
  version: 3,
  labels: [""],
  channels: ["FL1"],
  plots: [{ id: "p1", name: "P" }],
  gates: [],
  keywords: { Site: "West" },
  active_plot_id: "p1",
} as unknown as AnalysisTemplate;
test("tree and plate sections never reclassify an occupied or missing well as unplaced", () => {
  const raw = archivePlatePlans([empty, pending])!;
  assert.deepEqual(readUnplaced(raw), [empty, pending]);
  assert.throws(() => readPlatePlans(raw));
  assert.throws(() => readUnplaced(archivePlatePlans([well])));
  for (const bad of [
    { unplaced: false },
    { unplaced: undefined },
    { location: well.location },
    { parent_id: "G" },
    { keywords: { $PAR: "1" } },
    { keywords: { x: 3 } },
    { file: new Uint8Array(5) },
  ]) {
    assert.throws(() => readUnplaced({ ...raw, rows: [{ ...raw.rows[0], ...bad }] }));
  }
  for (const bad of [{ name: "sample 1" }, { id: "w" }])
    assert.throws(() => readUnplaced(archivePlatePlans([{ ...empty, ...bad }]), [well]));
});
test("deduplicate template objects and keep only explicitly chosen keyword sets", () => {
  const one = fileSample(t, true),
    two = fileSample(t, false);
  assert.equal(two.template.version, 1);
  assert.equal(two.keywords, undefined);
  assert.deepEqual(one.keywords, { Site: "West" });
  assert.equal(one.template.keywords, undefined);
  assert.throws(() => fileSample({ ...t, labels: undefined }, false));
  const group = [
    { ...empty, ...one },
    { ...pending, ...one },
  ];
  const archive = archivePlatePlans(group)!;
  assert.equal(archive.templates.length, 1);
  assert.deepEqual(readUnplaced(JSON.parse(JSON.stringify(archive))), group);
});
test("field checks exclude reserved FCS and case-duplicate names before binding", () => {
  assert.deepEqual(
    keywordMap([
      [" STAGE20 ", "x"],
      ["Demo", "y"],
    ]),
    { STAGE20: "x", Demo: "y" },
  );
  for (const pairs of [
    [
      ["a", "b"],
      ["A", "c"],
    ],
    [["__proto__", "x"]],
    [["$DATE", "old"]],
    [["K", "x".repeat(1025)]],
  ])
    assert.equal(keywordMap(pairs), undefined);
  const rust = readFileSync("crates/flow-core/src/event_export.rs", "utf8")
    .split("const STANDARD: &[&str] = &[")[1]
    .split("];")[0];
  const reserved = Array.from(rust.matchAll(/"([^"]+)"/g), (m) => m[1]);
  assert.ok(reserved.length > 50);
  for (const k of [...reserved, "NcX", "#X", "FLOWFORGE", "P1A", "G1", "r5", "abcChecksum1", "DFC1"])
    assert.ok(reservedField(k.toLowerCase()), k);
  for (const k of ["DEMO", "ADT", "Stage20", "Treatment", "PANEL"]) assert.equal(reservedField(k), false);
});
test("planning protects extra acquisition aliases without altering existing projects or template values", () => {
  for (const key of [
    "SPECIMEN_ID", "SPECIMEN ID", "SPECIMENID", "GROUP_NAME", "GROUP NAME", "GROUPNAME",
    "GROUP_ID", "GROUP ID", "GROUPID", "PLATE_BARCODE", "PLATE BARCODE", "PLATEBARCODE",
    "PLATE_DESCRIPTION", "PLATE DESCRIPTION", "PLATEDESCRIPTION",
  ]) assert.ok(reservedField(key.toLowerCase()), key);
  const keys = { group_id:"mine", USER_GROUP_ID:"explicit", "USER_group_id(1)":"existing", Lot:"West" };
  const source = { ...t, version:3 as const, keywords:{ ...keys } };
  assert.equal(fileSample(source,false).keywords,undefined);
  assert.deepEqual(fileSample(source,true).keywords,{
    "USER_group_id(2)":"mine",USER_GROUP_ID:"explicit","USER_group_id(1)":"existing",Lot:"West",
  });
  assert.deepEqual(source.keywords,keys);
  const old = { ...empty, keywords:keys };
  assert.deepEqual(readUnplaced(archivePlatePlans([old])),[old]);
  const s = {...w.samples[0],annotations:{note:"",keywords:keys}};
  assert.deepEqual(duplicateKeywords(s), {
    keywords:{USER_GROUP_ID:"explicit","USER_group_id(1)":"existing",Lot:"West"},excluded:1,
  });
});
test("optional FCS keywords protect raw field names without blocking originals or another sample", () => {
  const sample = (id:string, keywords:Record<string,string>):Sample =>
    ({...w.samples[0],id,annotations:{note:"",keywords}});
  const safe = {working:undefined,statistic:undefined};
  const records = [
    {id:"a",date:null,keywords:{GROUP_ID:"Original",PLATE_BARCODE:"008"}},
    {id:"b",date:null,keywords:{GROUP_ID:"Other",PLATE_BARCODE:"009"}},
  ];
  const original = sample("a",{GROUP_ID:"Original",PLATE_BARCODE:"008",Site:"West",DATE:"rust reserved"});
  assert.deepEqual(sourceKeywordConflicts([original],records),safe);
  assert.deepEqual(sourceKeywordConflicts([sample("b",{})],records),safe);
  assert.deepEqual(sourceKeywordConflicts([sample("b",{GROUP_ID:"  ",USER_GROUP_ID:"mine"})],records),safe);
  assert.equal(sourceKeywordConflicts([original],[]).working,"GROUP_ID");
  const conflict = sample("b",{GROUP_ID:"Original","GROUP_ID(1)":"Other"});
  assert.deepEqual(sourceKeywordConflicts([original,conflict],records),{...safe,working:"GROUP_ID"});
  const stat = sample("a",{});
  stat.annotations!.statistics = {PlateBarcode:{uid:"X",table:"T",column:"Value"}};
  stat.statistical_keywords = {PlateBarcode:"5"};
  assert.deepEqual(sourceKeywordConflicts([stat],records),{...safe,statistic:"PlateBarcode"});
  assert.deepEqual(sourceKeywordConflicts([stat,conflict],records),{working:"GROUP_ID",statistic:"PlateBarcode"});
  assert.deepEqual(sourceKeywordConflicts([stat],[{id:"a",date:null,keywords:{PlateBarcode:"5"}}]),safe);
});
test("name preferences reject unsafe local values and preserve room for numbering", () => {
  for (const field of ["samplePrefix", "specimenPrefix"] as const) {
    for (const bad of [null, "", "   ", false, 4, {}, [], ".", "..", "a/b", "a\\b", "a<1",
      "\nX", "X\u202EY", "C:project", "a\0b", "+formula", "@cmd", "＝X", "=X", "CON", "aux.csv"])
      assert.equal(cleanPrefix(bad, field), undefined, JSON.stringify(bad));
    assert.equal(cleanPrefix("  Ne\u0301gatif - 管  ", field), "Négatif - 管");
  }
  const longest = cleanPrefix("L".repeat(110), "samplePrefix");
  assert.ok(longest);
  assert.equal(cleanPrefix("L".repeat(111), "samplePrefix"), undefined);
  assert.equal(cleanPrefix("管".repeat(23), "specimenPrefix"), undefined);
  const owner = cleanPrefix("管".repeat(22), "specimenPrefix")!;
  assert.equal(proposedNames(w, [well, empty], {specimen_id:"spec"}, longest, 2)[1], longest+" 2");
  assert.equal(suggestedSpecimen(w, [{...pending, specimen_name:owner}], owner, "G"), owner+" 2");
  assert.equal(plannedIssue(w, [{...pending, specimen_name:owner+" 4096 384", name:longest+" 1000000"}], l), "");
});

test("collisions checked against imported rows and both kinds of blanks in a single specimen", () => {
  assert.deepEqual(proposedNames(w, [well, empty], { specimen_id: "spec" }, "Sample", 2), [
    "Sample 4",
    "Sample 5",
  ]);
  assert.equal(plannedIssue(w, [well, empty, pending], l), "");
  for (const change of [
    { name: "Sample 2" },
    { name: "Sample 1" },
    { specimen_id: "ctrl" },
    { specimen_id: "missing" },
  ]) {
    assert.ok(plannedIssue(w, [{ ...empty, ...change }], l, [well]));
  }
  assert.ok(plannedIssue(w, [{ ...pending, parent_id: "spec" }], l));
  assert.equal(suggestedSpecimen(w, [pending], "Panel", "G"), "Panel 2");
  assert.equal(suggestedSpecimen(w, [pending], "Panel"), "Panel");
  assert.equal(plannedIssue(w, [{ ...pending, id: "x", name: "New" }], l, [pending], true), "");
});
test("a partial fill uses both parent ID and specimen name, never an identically named sibling", () => {
  const unplaced = { ...pending, specimen_name: "Test" };
  const another: UnplacedSample = { ...unplaced, id: "a2", name: "Next" };
  const root: UnplacedSample = { ...another, id: "a3", parent_id: undefined };
  const rest = afterFilling([unplaced, another, root], [unplaced], w);
  assert.equal(rest[0].specimen_id, "spec");
  assert.equal(rest[0].specimen_name, undefined);
  assert.equal(rest[1], root);
  assert.equal(afterFilling([unplaced], [root], w)[0], unplaced);
});
test("editing a blank preserves order and location, stale deletion refuses unrelated rows", () => {
  const rows: BlankRow[] = [well, empty, pending];
  const rename = replaceRows(rows, "z", [{ ...empty, name: "renamed" }]);
  assert.deepEqual(
    rename.map((r) => r.name),
    ["Sample 1", "renamed", "C"],
  );
  assert.deepEqual(splitRows(replaceRows(rows, "z", [])), { plate: [well], tree: [pending] });
  assert.throws(() => replaceRows(rows, "unknown", []));
  assert.equal(rows[1].name, "Sample 3");
});
test("copy events excludes specimens, controls and unavailable channels", () => {
  const s = w.samples[0];
  assert.ok(canCopyEvents(s, w));
  for (const x of [
    { id: "s3" },
    { events: 0 },
    { compensation_control: true },
    { plots: [{ kind: "spectrum" }] },
    { fcs_only_unmixed: true },
  ])
    assert.equal(canCopyEvents({ ...s, ...x } as Sample, w), false);
});
test("translating a planned import preserves the literal tube name", () => {
  assert.equal(
    translateDiagnostic("Day 1 · Control · Missing target channel SSC-A", "zh-CN"),
    "Day 1 · Control · 目标缺少通道 SSC-A。",
  );
  assert.match(translateDiagnostic("Bad.fcs · FCS header is truncated", "zh-CN"), /^Bad.fcs · FCS 文件头/);
  assert.match(translateDiagnostic("Sample · Use custom keywords only", "zh-CN"), /自定义关键字/);
});

function copyFixture() {
  const workspace = structuredClone(w);
  const one = workspace.samples[0];
  one.name = "one.fcs";
  one.display_name = "Tube";
  one.annotations = {
    note: "not transferable",
    keywords: { Donor: "A", GUID: "reserved", Bound: "cached", Transient: "computed" },
    statistics: { bound: { uid: "old-stat", column: "Mean", table: "T" } },
  };
  one.statistical_keywords = { transient: "reference" };
  one.plots = structuredClone(t.plots);
  one.gates = [];
  const two = { ...one, id: "s2", name: "two.fcs", location: { plate: "P", well: "B7" },
    annotations: { note: "original tube note", keywords: { Donor: "B" } } };
  workspace.samples.push(two);
  workspace.experiment_hierarchy!.nodes[1].sample_ids.push(two.id);
  return workspace;
}

test("sample duplicates preserve source order, gain, template and editable keywords without source events", async () => {
  const workspace = copyFixture();
  const original = structuredClone(workspace);
  const reads: string[] = [];
  const plain = fileSample(t, false).template;
  assert.equal(plain.version, 1);
  const sources = await readDuplicateSources(workspace, ["s2", "s1"], async id => {
    reads.push(id);
    return id === "s2" ? { ...plain, version: 2, post_gain: [1.15] } : plain;
  });
  assert.deepEqual(reads, ["s2", "s1"]);
  assert.match(sources[0].origin, /B7/);
  assert.deepEqual(sources.map(s => s.excluded), [0, 3]);
  const dest = { specimen_id: "spec" };
  const names = duplicateNames(workspace, [{ ...empty, name: "TUBE 1" }], dest, sources.map(s => s.name), 2);
  assert.deepEqual(names, ["Tube 2", "Tube 3", "Tube 4", "Tube 5"]);
  const planned = duplicateRows(sources, dest, names, "batch", true);
  assert.equal(plannedIssue(workspace, planned, l), "");
  assert.equal(new Set(planned.map(r => r.id)).size, 4);
  assert.deepEqual(planned.map(x => x.keywords), [{ Donor: "B" }, { Donor: "A" }, { Donor: "B" }, { Donor: "A" }]);
  assert.deepEqual(planned.map(x => x.template?.post_gain), [[1.15], undefined, [1.15], undefined]);
  assert.ok(planned.every(row => row.unplaced && row.location === undefined));
  const data = archivePlatePlans(planned)!;
  assert.equal(data.templates.length, 2);
  const encoded = JSON.stringify(data);
  assert.doesNotMatch(encoded, /"(?:events|column_bits|original|annotations|statistics|note|follow|location|compensation_state)"|GUID|cached|computed|old-stat|one.fcs|B7/);
  assert.deepEqual(readUnplaced(JSON.parse(encoded)), planned);
  planned[0].keywords!.Donor = "Changed";
  assert.equal(planned[2].keywords!.Donor, "B");
  assert.equal(sources[0].keywords.Donor, "B");
  assert.deepEqual(workspace, original);
  const alternate = duplicateRows(sources, { specimen_name: "New", parent_id: "G" }, names, "other", false);
  assert.ok(alternate.every(row => !row.keywords && row.specimen_name === "New" && row.parent_id === "G"));
  assert.equal(plannedIssue(workspace, alternate, l), "");
  assert.throws(() => duplicateRows(sources, dest, names.slice(1), "other", false));
});

test("note transfer is opt-in, ordered, independent from keywords, and retained in the pending archive", async () => {
  const w = copyFixture();
  const plain = fileSample(t, false).template;
  const sources = await readDuplicateSources(w, ["s2", "s1"], async () => plain);
  const dest = { specimen_id: "spec" };
  const names = ["T1", "T2", "T3", "T4"];
  const text = "line 1\n第二行  ";
  const planned = duplicateRows(sources, dest, names, "copy", false, [text, ""]);
  assert.deepEqual(planned.map(row => row.note), [text, undefined, text, undefined]);
  assert.equal(plannedIssue(w, planned, l), "");
  assert.deepEqual(readUnplaced(JSON.parse(JSON.stringify(archivePlatePlans(planned)))), planned);
  assert.ok(planned.every(row => !row.keywords));
  assert.ok(!JSON.stringify(sources).includes("original tube note"));
  const copy = duplicateRows(sources, dest, names, "copy", true);
  assert.ok(copy.every(row => row.note === undefined));
  assert.throws(() => duplicateRows(sources, dest, names, "copy", true, [text]), /note count/);
  for (const bad of ["x".repeat(4097), "n\0ull"])
    assert.ok(plannedIssue(w, duplicateRows(sources,dest,names,"bad",false,[bad,""]), l));
});

test("duplicate copy preflight rejects the entire selection on stale IDs, controls, static and bound gates", async () => {
  const workspace = copyFixture();
  const invalid = async () => { throw Error("unexpected template export"); };
  for (const ids of [[], ["s1", "s1"], ["s1", "missing"]]) {
    await assert.rejects(() => readDuplicateSources(workspace, ids, invalid), /ordinary plots/);
  }
  for (const patch of [
    { ordinary_control: {} }, { spectral_control: {} }, { compensation_source_id: "s1" },
    { control_gate_groups: [{}] }, { auto_compensation: {} }, { reference_spectra: {} },
    { gates: [{ quality: {} }] }, { plots: [{ kind: "spectrum" }] },
    { gates: [{ shape: {}, owner_plot_id: "p1", dynamic_axes: false }] },
    { gates: [{ shape: {} }] }, { plots: [], post_gain: [1.15] },
  ]) {
    const changed = copyFixture();
    Object.assign(changed.samples[1], patch);
    assert.equal(canDuplicateSample(changed.samples[1], changed), false);
    await assert.rejects(() => readDuplicateSources(changed, ["s1", "s2"], invalid), /ordinary plots/);
  }
  const noPlots = copyFixture();
  noPlots.samples[0].plots = [];
  const [copy] = await readDuplicateSources(noPlots, ["s1"], invalid);
  assert.equal(copy.template, undefined);
  assert.deepEqual(copy.keywords, { Donor: "A" });
});

test("a canceled or failed template read cannot create a partial batch or trust unsolicited fields", async () => {
  const workspace = copyFixture();
  const plain = fileSample(t, false).template;
  let reads = 0;
  assert.deepEqual(await readDuplicateSources(workspace, ["s1", "s2"], async () => {
    reads++;
    return plain;
  }, () => reads > 0), []);
  assert.equal(reads, 1);
  await assert.rejects(() => readDuplicateSources(workspace, ["s1", "s2"], async id => {
    if (id === "s2") throw Error("missing dependency");
    return plain;
  }), /missing dependency/);
  for (const bad of [t, { ...plain, labels: undefined }, { ...plain, events: 100 },
    { ...plain, gates: [{ name: "unrelated", id: "pending" }] }]) {
    await assert.rejects(() => readDuplicateSources(workspace, ["s1"], async () => bad as AnalysisTemplate));
  }
});

test("duplicate names skip normalized collisions and remain valid across new specimens, large counts and long labels", () => {
  const scope = { specimen_id: "spec" };
  const rows = [{ ...well, name: "Café 1" }, { ...empty, name: "CAFÉ 2" }];
  assert.deepEqual(duplicateNames(w, rows, scope, ["Cafe\u0301", "Café"]),
    ["Cafe\u0301 3", "Café 4"]);
  assert.deepEqual(duplicateNames(w, rows, { specimen_id: "root" }, ["Café"]), ["Café 1"]);
  const long = duplicateNames(w, rows, scope, ["🌼".repeat(141)], 1000);
  assert.equal(new Set(long).size, 1000);
  assert.ok(long.every(n => Array.from(n).length <= 120 && !/[\uD800-\uDFFF]/u.test(n)));
  for (const count of [0, -1, 2.5, NaN, Infinity, 2049])
    assert.throws(() => duplicateNames(w, rows, scope, ["A", "B"], count));
  const collision = duplicateNames(w, [well, empty], scope, ["Sample"], 2);
  assert.deepEqual(collision, ["Sample 4", "Sample 5"]);
});

test("only safe editable duplicate fields survive source notes, bindings, reserved and invalid keys", () => {
  const sample = copyFixture().samples[0];
  Object.assign(sample.annotations!.keywords, {
    "  Site ": "untrimmed", "donor": "duplicated", "Other": "x".repeat(1025),
    "Notes": "note", "Stage": "approved",
  });
  assert.deepEqual(duplicateKeywords(sample), { keywords: { Donor: "A", Stage: "approved" }, excluded: 7 });
});

import { copyInto, emptyLayout, insertWork, ownerKey, renamePlanned, restoreLayout, workLayoutFor } from "../src/work-list.ts";

test("work list insertions retain the anchor without reordering loaded samples",()=>{
  const first:BlankRow={id:"first",specimen_id:"spec",name:"Fresh",unplaced:true};
  const tail:BlankRow={id:"last",specimen_id:"spec",name:"Also fresh",unplaced:true};
  const step=insertWork(w,[tail],emptyLayout(),[first],"s1");
  const more=insertWork(w,step.rows,step.layout,[{...first,id:"new",name:"New"}],"first");
  assert.deepEqual(more.rows.map(r=>r.id),["new","first","last"]);
  assert.deepEqual([...more.layout.before],[["first","s1"],["new","s1"]]);
  assert.deepEqual(w.samples.map(s=>s.id),["s1"]);
  assert.throws(()=>insertWork(w,step.rows,step.layout,[first],"gone"));
  assert.equal(workLayoutFor(w,[tail],more.layout),undefined);
});

test("work list specimen numbers stay with the right group and reject dangling or malformed layout references",()=>{
  const a:BlankRow={id:"one",specimen_name:"Pair",name:"One",unplaced:true};
  const b:BlankRow={...a,id:"two",name:"Two"};
  const c:BlankRow={...a,id:"three",parent_id:"G"};
  const layout=emptyLayout();
  layout.numbers.set(ownerKey(a),"0004");
  const change=renamePlanned([a,b,c],layout,a,"Update");
  assert.deepEqual(change.rows.map(r=>r.specimen_name),["Update","Update","Pair"]);
  assert.equal(change.layout.numbers.get(ownerKey(change.rows[1])),"0004");
  const obj=workLayoutFor(w,change.rows,change.layout)!;
  assert.deepEqual(restoreLayout(w,change.rows,JSON.parse(JSON.stringify(obj))),change.layout);
  for(const invalid of [{...obj,before:[["one","gone"]]},{...obj,before:[["gone","s1"]]},
    {...obj,numbers:[["node:spec","x\n"]]},{...obj,numbers:[...obj.numbers,...obj.numbers]}])
    assert.throws(()=>restoreLayout(w,change.rows,invalid));
  assert.throws(()=>renamePlanned([...change.rows,a],change.layout,a,"Update"));
});

test("work list copies split into fresh specimens and never inherit event positions",()=>{
  const a={origin:"source",name:"Name",specimen:"Test",group:"spec",keywords:{CUSTOM:"1"},excluded:0};
  const b={...a,group:"root"};
  const output=copyInto(w,[],[a,b],{},true,undefined,"seed");
  assert.equal(plannedIssue(w,output,(en)=>en),"");
  assert.deepEqual(output.map(r=>r.specimen_name),["Test 2","Test 3"]);
  assert.ok(output.every(r=>r.unplaced && !r.location && !r.follow && !("origin" in r)));
  output[0].keywords!.CUSTOM="2";
  assert.equal(a.keywords.CUSTOM,"1");
  assert.equal(output[1].keywords!.CUSTOM,"1");
  const singles=copyInto(w,[],[a,b],{specimen_id:"spec"},false,"G","seed");
  assert.deepEqual(singles.map(r=>r.name),["Name 1","Name 2"]);
  assert.equal(plannedIssue(w,singles,en=>en),"");
});

import { makePlan, planIssue, filledPlans, readControlPlans, saveControlPlans, matchPlanFiles,
  pairedPlanChannels, reviseControlPlan, controlPlanRequest, type ControlPlanInput } from "../src/control-plan.ts";
const setup52:ControlPlanInput={name:"Controls",parent_id:null,statistic:"median",pulse:"A",unstained:true,link:true,
  controls:[{name:"First",parameter:"FL1-A"},{name:"Second",parameter:"FL2-A"}]};
const specimen52={id:"test-52",name:"Controls",kind:"specimen",parent_id:null,sample_ids:[],control:null};
const roster52=(ids:string[]=[])=>({samples:ids.map((id,i)=>({id,events:520,name:"tube"+i,display_name:["Second","First","Unstained"][i],
  original_channels:setup52.controls.map(({parameter})=>({name:parameter})),gates:[]})),
  experiment_hierarchy:{nodes:[{...specimen52,sample_ids:ids}]}} as unknown as Workspace);

test("Control plans require a consistent pulse, unique tube names and compatible slots",()=>{
  const w={samples:[],experiment_hierarchy:{nodes:[]}} as unknown as Workspace;
  assert.equal(planIssue(w,[],setup52,false),undefined);
  for(const change of [{name:" "},{pulse:"H" as const},{controls:[setup52.controls[0]]},{controls:setup52.controls.map(c=>({...c,name:"Unstained"}))}]){
    assert.ok(planIssue(w,[],{...setup52,...change},false));
  }
  assert.ok(planIssue(roster52(),[],setup52,true));
  const {plan}=makePlan(setup52,"test-52");
  assert.deepEqual(plan.slots.map(t=>t.parameter),[null,"FL1-A","FL2-A"]);
  const valid=saveControlPlans([plan],roster52())!;
  assert.deepEqual(readControlPlans(valid,roster52()),[plan]);
  for(const bad of [{...valid,plans:[plan,plan]},{...valid,version:2},{...valid,plans:[{...plan,slots:[...plan.slots,...plan.slots]}]},
    {...valid,plans:[{...plan,pulse:"H"}]},{...valid,plans:[{...plan,node_id:"other"}]}])assert.throws(()=>readControlPlans(bad,roster52()));
});
test("Auto compensation assignments reject ambiguous names and bind successful rows by identity",()=>{
  const {plan,pending}=makePlan(setup52,"test-52");
  const files=["Ctrl_FL2_A.fcs","Unstained.fcs","FL1-A_1.fcs","FL1-A_2.fcs","FL1-A_FL2-A.fcs","FL2-H.fcs","FMO.fcs"].map(name=>({name}));
  const pairs=matchPlanFiles(plan.slots,files);
  assert.deepEqual(plan.slots.map(t=>pairs.get(t.id)),[1,undefined,0]);
  const first=roster52(["loaded2"]);
  const [half]=filledPlans([plan],roster52(),[pending[2]],first);
  assert.equal(half.slots[2].sample_id,"loaded2");
  assert.equal(controlPlanRequest(half,first,pending.slice(0,2)),undefined);
  const w=roster52(["loaded2","loaded1","blank"]);
  const [full]=filledPlans([half],first,[pending[1],pending[0]],w);
  const request=controlPlanRequest(full,w,[])!;
  assert.deepEqual(request.input.controls.map(c=>c.sample_id),["loaded1","loaded2"]);
  assert.equal(request.input.universal_negative?.sample_id,"blank");
  assert.equal(request.input.target_sample_id,"loaded1");
  assert.equal(controlPlanRequest(full,w,[pending[0]]),undefined);
  assert.equal(controlPlanRequest(full,roster52(["loaded2","loaded1","other"]),[]),undefined);
  w.samples[1].original_channels.pop();
  assert.equal(controlPlanRequest(full,w,[]),undefined);
});


test("Changing a control plan preserves retained IDs, well reservations, notes and unrelated rows",()=>{
  const w=roster52(), {plan,pending}=makePlan(setup52,"test-52");
  const extra:BlankRow={id:"misc",name:"Not a control",unplaced:true,specimen_name:"Other"};
  const first={id:pending[1].id,specimen_id:plan.node_id,name:"Renamed",note:"Keep",
    location:{plate:"Plate",well:"A2"},keywords:{Tube:"1"}};
  const rows=[extra,pending[0],first,pending[2]];
  const draft:ControlPlanInput={...setup52,link:false,statistic:"mean",unstained:false,
    controls:[{parameter:"FL1-A",name:"Renamed I"},{parameter:"FL3-A",name:"Third"}]};
  const next=reviseControlPlan(w,rows,plan,draft,false,() => "new-slot");
  assert.deepEqual(next.removed,[pending[0],pending[2]]);
  assert.deepEqual(next.rows,[extra,{...first,name:"Renamed I"},{id:"new-slot",name:"Third",unplaced:true,specimen_id:"test-52"}]);
  assert.equal(next.plan.statistic,"mean");
  assert.equal(next.plan.link,false);
  assert.deepEqual(next.plan.slots.map(s=>s.id),[first.id,"new-slot"]);
  assert.deepEqual(readControlPlans(saveControlPlans([next.plan],w),w),[next.plan]);
  assert.equal(first.name,"Renamed");
  assert.equal(plan.slots[1].name,"First");
  assert.throws(()=>reviseControlPlan(w,rows.slice(1,3),plan,draft,false));
  assert.throws(()=>reviseControlPlan(w,[...rows,{...extra,id:"more",specimen_id:plan.node_id}],plan,draft,false));
  assert.throws(()=>reviseControlPlan(w,rows,plan,{...draft,parent_id:"changed"},false));
  assert.throws(()=>reviseControlPlan(w,rows,plan,{...draft,controls:[draft.controls[0],draft.controls[0]]},false));
});

test("Loaded controls stay bound across settings edits and unavailable channels cannot enter the plan",()=>{
  const w=roster52(["loaded2"]), {plan,pending}=makePlan(setup52,"test-52");
  const [half]=filledPlans([plan],roster52(),[pending[2]],w);
  const rows=pending.slice(0,2);
  const draft:ControlPlanInput={...setup52,statistic:"mean",link:false,unstained:false};
  const updated=reviseControlPlan(w,rows,half,draft,false);
  assert.deepEqual(updated.plan.slots[1],half.slots[2]);
  assert.deepEqual(updated.rows,[pending[1]]);
  const full=roster52(["loaded2","loaded1"]);
  const [complete]=filledPlans([updated.plan],w,updated.rows,full);
  const request=controlPlanRequest(complete,full,[])!;
  assert.deepEqual(request.input.controls.map(s=>[s.sample_id,s.statistic]),[["loaded1","mean"],["loaded2","mean"]]);
  assert.equal(request.link,false);
  assert.equal(request.input.universal_negative,null);
  const keep=reviseControlPlan(full,[],complete,{...draft,statistic:"median"},false);
  assert.deepEqual(keep.plan.slots,complete.slots);
  const extra={parameter:"FL3-A",name:"Third"};
  for (const changes of [{pulse:"H" as const},{controls:[draft.controls[0],extra]},
    {controls:[...draft.controls,extra]},{controls:[draft.controls[0],{...draft.controls[1],name:"Renamed"}]}]){
    assert.throws(()=>reviseControlPlan(w,rows,half,{...draft,...changes},true));
  }
  w.samples[0].unavailable_channels={1:"unavailable"};
  assert.throws(()=>reviseControlPlan(w,rows,half,draft,false),/FL2-A/);
  assert.throws(()=>reviseControlPlan(roster52(),rows,half,draft,false));
});

test("fresh pulse drafts pair exact detector stems and preserve deliberate tube names",()=>{
  const row=(p:string,name=p,selected=true)=>({parameter:p,name,selected});
  const prev=[row("PE-A","alpha"),row("FITC_Height"),row("APC-H","none",false),row("CD3-A")];
  const next=["PE-H","FITC_Area","APC-A","cd3-H","FL4-H"].map(p=>row(p,p,false));
  assert.deepEqual(pairedPlanChannels(prev,next),[row("PE-H","alpha"),row("FITC_Area"),...next.slice(2)]);
  assert.ok(next.every(r=>!r.selected));
  assert.equal(prev[0].name,"alpha");
});

test("pulse pairing ignores ambiguous, custom and imported control identities",()=>{
  const row=(p:string,selected=true)=>({parameter:p,name:p,selected,label:"same marker"});
  const prev=[row("A-A"),row("A_Area"),row("B-A"),{...row("C-A"),custom:true},{...row("D-A"),loaded:true}];
  const next=["A-H","B-H","B_Height","C-H","D-H","E-H"].map(p=>row(p,false));
  assert.deepEqual(pairedPlanChannels(prev,next),next);
});
