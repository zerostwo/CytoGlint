import test from "node:test";
import assert from "node:assert/strict";
import {
  afterFilling,
  archivePlatePlans,
  readPlatePlans,
  plannedIssue,
  reassignFile,
  suggestedSpecimen,
  type PlannedWell,
  type PlatePlans,
} from "../src/plate-plans.ts";
import { translateDiagnostic } from "../src/i18n-core.ts";
import type { Sample, Workspace } from "../src/types";
import { planUndo } from "../src/plate-plan-undo.ts";
import { capturePlateCopies, reviewPlateCopies } from "../src/plate-replication.ts";
import { wellNames } from "../src/plate-view.ts";
import { orderedPlanWells, planTemplateRows, readPlanTemplates } from "../src/plate-plan-template.ts";
const l = (en: string) => en;
const w = {
  samples: [{ id: "s1", name: "original", display_name: "Known", location: { plate: "P", well: "A1" } }],
  experiment_hierarchy: {
    nodes: [
      { id: "n", name: "Panel", kind: "specimen", sample_ids: ["s1"] },
      { id: "ctrl", name: "Control", kind: "specimen", control: true, sample_ids: [] },
    ],
  },
} as unknown as Workspace;
const template = {
  version: 2,
  format: "flowforge-analysis-template",
  channels: ["A"],
  labels: [""],
  post_gain: [2],
  plots: [{ name: "Chart", id: "p" }],
  gates: [],
  active_plot_id: "p",
} as unknown as PlannedWell["template"];
const rows: PlannedWell[] = ["C3", "C4", "C5"].map((well) => ({
  location: { plate: "P", well },
  specimen_name: "New",
  id: "plan" + well,
  name: well,
  template,
}));
test("plans reuse one frozen template through JSON round trip", () => {
  const saved = archivePlatePlans(rows)!;
  assert.equal(saved.templates.length, 1);
  const result = readPlatePlans(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(result, rows);
  assert.equal(result[1].template, result[0].template);
  assert.equal(archivePlatePlans([]), undefined);
  assert.deepEqual(readPlatePlans(undefined), []);
});
test("reject corrupt plans, undeclared properties, invalid template references and duplicate positions", () => {
  const good = archivePlatePlans(rows)!;
  for (const change of [
    { id: rows[1].id },
    { location: rows[1].location },
    { location: { plate: "P", well: "A0" } },
    { templateIndex: -1 },
    { templateIndex: 1 },
    { file: "raw.fcs" },
    { specimen_id: "x" },
    { name: "c4" },
  ]) {
    const bad = { ...good, rows: [{ ...good.rows[0], ...change }, ...good.rows.slice(1)] };
    assert.throws(() => readPlatePlans(bad));
  }
  for (const change of [{ labels: undefined }, { version: 3, keywords: { a: "b" } }, { post_gain: [0] }]) {
    assert.throws(() => readPlatePlans({ ...good, templates: [{ ...template, ...change }] }));
  }
});
test("disallow occupied or reserved wells, controls, conflicting specimen and tube names", () => {
  assert.equal(plannedIssue(w, rows, l), "");
  assert.match(plannedIssue(w, [rows[0]], l, rows.slice(0, 1)), /already in use/);
  for (const change of [
    { location: { plate: "P", well: "A1" } },
    { id: "s1" },
    { specimen_name: "panel" },
    { specimen_name: "a/b" },
    { specimen_name: undefined, specimen_id: "ctrl" },
    { specimen_name: undefined, specimen_id: "n", name: "KNOWN" },
  ]) {
    assert.ok(plannedIssue(w, [{ ...rows[0], ...change }], l));
  }
  assert.equal(suggestedSpecimen(w, rows, "New"), "New 2");
});
test("partial import rebinds only matching placeholders to the new specimen ID", () => {
  const untouched = {
    ...rows[0],
    id: "other",
    specimen_name: "Other",
    location: { plate: "P", well: "F1" },
  };
  const next = {
    ...w,
    experiment_hierarchy: {
      nodes: [
        ...w.experiment_hierarchy!.nodes,
        { id: "target", kind: "specimen", sample_ids: ["s2"], name: "New" },
      ],
    },
  } as Workspace;
  const remaining = afterFilling([...rows, untouched], [rows[1]], next);
  assert.deepEqual(
    remaining.map((r) => r.id),
    [rows[0].id, rows[2].id, "other"],
  );
  assert.equal(remaining[0].specimen_id, "target");
  assert.equal(remaining[1].specimen_name, undefined);
  assert.equal(remaining[2], untouched);
  assert.equal(rows[0].specimen_name, "New");
});
test("file reassignment swaps the previous owner and leaves other bindings untouched", () => {
  const before = new Map([
    ["a", 0],
    ["b", 1],
    ["c", 2],
  ]);
  const after = reassignFile(before, "c", 0);
  assert.deepEqual([...after.values()], [2, 1, 0]);
  assert.deepEqual([...before.values()], [0, 1, 2]);
  assert.equal(reassignFile(after, "c", -1).has("c"), false);
});
test("planned import diagnostics preserve the channel and sample identity", () => {
  assert.equal(translateDiagnostic("C4 · Missing target channel SSC-A", "zh-CN"), "C4 · 目标缺少通道 SSC-A。");
  assert.equal(
    translateDiagnostic("s17: Missing target channel SSC-H", "zh-CN"),
    "s17: 目标缺少通道 SSC-H。",
  );
  assert.match(
    translateDiagnostic(
      "Marker labels differ. Import without templates or choose matching files.",
      "zh-CN",
    ),
    /套用模板/,
  );
});

function plateProject() {
  return {
    samples: ["A1", "A3", "B2"].map((well, i) => ({
      id: "s" + (i + 1),
      name: ["Original", "Mate", "Other"][i],
      location: { plate: "P", well },
      plots: [{ id: "p" + i, kind: "scatter" }],
      gates: [],
      events: i + 1,
    })),
    experiment_hierarchy: {
      nodes: [
        { id: "g", name: "Experiment", kind: "group", parent_id: null, sample_ids: [] },
        { id: "n", name: "Panel", kind: "specimen", parent_id: "g", sample_ids: ["s1", "s2"] },
        { id: "b", name: "Other", kind: "specimen", parent_id: "g", sample_ids: ["s3"] },
      ],
    },
  } as unknown as Workspace;
}
const reserved = (well:string, specimen="n"): PlannedWell => ({
  id: "plan-" + well,
  specimen_id: specimen,
  name: "First " + well,
  location: { plate: "P", well },
});
test("same-plate copies require defined wells in one specimen and enough free locations", () => {
  const data = plateProject();
  const [first, second, other] = data.samples;
  const review = (selection:string[], shown:Sample[], rows:PlannedWell[] = []) =>
    reviewPlateCopies(data, {rows}, "P", wellNames(6), selection, shown, l);
  assert.match(review([], []).reason, /Select wells/);
  assert.match(review(["A1", "A2"], [first]).reason, /Every/);
  assert.match(review(["A1", "B2"], [first, other]).reason, /one specimen/);
  assert.match(review(["A1", "A2"], [first], [reserved("A2","b")]).reason, /one specimen/);
  assert.match(review(["A1"], [first], [reserved("A1")]).reason, /contains data/);
  assert.match(review(["A1","A3"], [first, second], [reserved("A2"), reserved("B1")]).reason, /empty wells/);
  assert.ok(review(["A1","A1"], [first]).reason);
  assert.ok(review(["A1"], [second]).reason);
  assert.ok(review(["B2"], [{...other}]).reason);
  data.experiment_hierarchy!.nodes[2].control = {kind:"ordinary",source_id:other.id};
  assert.match(review(["B2"], [other]).reason, /Controls/);
  assert.ok(review(["A2"], [], [reserved("A2", "b")]).reason);
  first.plots = [];
  first.post_gain = [2];
  assert.match(review(["A1"], [first]).reason, /unsupported/);
});
test("a grid preview cannot enlarge the physical plate or expose reserved destinations", () => {
  const data = plateProject(), [first] = data.samples;
  const preview = (rows:PlannedWell[], type?: 6 | 96) =>
    reviewPlateCopies(data,{rows},"P",wellNames(384,"vertical"),["A1"],[first],l,type);
  const held = [reserved("A2"),reserved("B1")];
  assert.deepEqual(preview(held,6).copies?.free,["B3"]);
  assert.match(preview([...held,reserved("B3")],6).reason,/empty wells/);
  assert.equal(preview(held,96).copies?.free.length,91);
  assert.equal(preview(held).copies?.free.length,379);
  const smaller = reviewPlateCopies(data,{rows:held},"P",wellNames(6),["A1"],[first],l,96);
  assert.deepEqual(smaller.copies?.free,["B3"]);
});
test("a reserved control, duplicate ID or competing reservation is not a duplicate source", () => {
  const data = plateProject(), slot = reserved("A2");
  const attempt = (rows: PlannedWell[], controlChannels?: Map<string,string[]>) =>
    reviewPlateCopies(data,{rows, controlChannels},"P",wellNames(96),["A2"],[],l);
  assert.ok(attempt([slot]).copies);
  assert.match(attempt([slot], new Map([[slot.id,["FSC-A"]]])).reason,/controls/);
  assert.match(attempt([slot,{...slot,id:"duplicate"}]).reason,/planned/);
  assert.match(attempt([slot,{...reserved("A4"),id:slot.id}]).reason,/planned/);
  assert.match(attempt([{...slot,id:data.samples[0].id}]).reason,/planned/);
});
test("empty analysis remains a blank definition alongside ordinary templates", async () => {
  const data = plateProject();
  const [first, second] = data.samples;
  first.plots = [];
  const {copies} = reviewPlateCopies(data, {rows:[]}, "P", wellNames(6), ["A1","A3"], [first, second], l);
  assert.ok(copies?.separate);
  const next = await capturePlateCopies(copies, async ids => {
    assert.deepEqual(ids, ["s2"]);
    return [{sample_id:"s2",template:template!}];
  });
  assert.equal(next.sources[0].template, undefined);
  assert.equal(next.sources[1].template, template);
});
test("same-plate full selection creates a sibling specimen and follows the chosen layout", async () => {
  const data = plateProject();
  const [first, second] = data.samples;
  first.annotations = {
    note:"keep private",
    keywords:{Treatment:"Ctrl", Volume:"1", "SAMPLE NOTES":"note", Count:"123"},
    statistics:{Count:{uid:"a", column:"b", table:"c"}},
  };
  const prior: PlannedWell = {
    id:"pending", location:{plate:"P",well:"B1"}, name:"Pending", specimen_name:"Panel 2", parent_id:"g",
  };
  const {copies} = reviewPlateCopies(data, {rows:[prior]}, "P", wellNames(6, "vertical"),
    ["A3","A1"], [second,first], l);
  assert.ok(copies?.separate);
  assert.deepEqual(copies.destination,{specimen_name:"Panel 3",parent_id:"g"});
  assert.deepEqual(copies.sources.map(s=>s.name),["Original","Mate"]);
  assert.deepEqual(copies.free,["A2","B3"]);
  assert.deepEqual(copies.sources[0].keywords,{Treatment:"Ctrl",Volume:"1"});
  assert.equal(copies.excluded,2);
  assert.equal(JSON.stringify(copies).includes("keep private"),false);
  const read = async (ids: string[]) => {
    assert.deepEqual(ids,["s1","s2"]);
    return ids.map(sample_id=>({sample_id,template:template!}));
  };
  const captured = await capturePlateCopies(copies,read);
  assert.equal(captured.sources[0].template,template);
  assert.equal(copies.sources[0].template,undefined);
  await assert.rejects(capturePlateCopies(copies, async ids=>(await read(ids)).reverse()),/changed/);
  await assert.rejects(capturePlateCopies(copies, async () => []),/changed/);
  assert.deepEqual(data.samples.map(s => s.events), [1,2,3]);
  assert.equal(first.annotations.note, "keep private");
});
test("partial selections and one-sample specimens stay with the source, counting unplaced and off-plate peers", () => {
  const data=plateProject();
  const [first,second,other]=data.samples;
  first.display_name="Edited";
  const plans = {rows:[{...reserved("A2"),name:"Edited 1"}],other:[
    {id:"x",name:"Edited 2",specimen_id:"n",unplaced:true as const},
  ]};
  const {copies}=reviewPlateCopies(data,plans,"P",wellNames(96,"vertical"),["A1"],[first],l);
  assert.equal(copies?.separate,false);
  assert.deepEqual(copies?.destination,{specimen_id:"n"});
  assert.equal(copies?.sources[0].name,"Edited 3");
  assert.equal(copies?.free[0],"B1");
  const withPending = reviewPlateCopies(data,plans,"P",wellNames(96),["A1","A2","A3"],[first,second],l);
  assert.equal(withPending.copies?.separate,false);
  const single = reviewPlateCopies(data,{rows:[]},"P",wellNames(96),["B2"],[other],l);
  assert.equal(single.copies?.separate,false);
  assert.deepEqual(single.copies?.destination,{specimen_id:"b"});
  second.location = {plate:"Other",well:"A1"};
  const offPlate=reviewPlateCopies(data,{rows:[]},"P",wellNames(96),["A1"],[first],l);
  assert.equal(offPlate.copies?.separate,false);
});
test("pending wells participate alongside loaded samples and retain their own optional templates", async () => {
  const data=plateProject();
  const [first,second]=data.samples;
  const pending = [
    {...reserved("A2"),template,keywords:{Lot:"A",WELL:"A2"}},
    reserved("B3")
  ];
  const {copies}=reviewPlateCopies(data,{rows:pending},"P",wellNames(96),
    ["A1","A2","A3","B3"],[first,second],l);
  assert.ok(copies?.separate);
  assert.deepEqual(copies.sources.map(s=>s.well),["A1","A2","A3","B3"]);
  const next=await capturePlateCopies(copies,async ids=>{
    assert.deepEqual(ids,["s1","s2"]);
    return ids.map(sample_id=>({sample_id,template:template!}));
  });
  assert.equal(next.sources[1].template,template);
  assert.deepEqual(next.sources[1].keywords,{Lot:"A"});
  assert.equal(next.sources[3].template,undefined);
  assert.equal(next.free[0],"A4");
  assert.deepEqual(pending[0].keywords,{Lot:"A",WELL:"A2"});
});
test("pending-only copies preserve named placement and never request engine data", async () => {
  const data=plateProject();
  const planned = rows.slice(0,2).map(r=>({...r,parent_id:"g"}));
  const partial = reviewPlateCopies(data,{rows:planned},"P",wellNames(96),["C3"],[],l);
  assert.deepEqual(partial.copies?.destination,{specimen_name:"New",parent_id:"g"});
  assert.equal(partial.copies?.sources[0].name,"C3 1");
  const {copies}=reviewPlateCopies(data,{rows:planned},"P",wellNames(96),["C3","C4"],[],l);
  assert.ok(copies?.separate);
  assert.deepEqual(copies.destination,{specimen_name:"New 2",parent_id:"g"});
  assert.equal(await capturePlateCopies(copies,async()=>assert.fail("No export for an empty reservation")),copies);
  const mixed = [planned[0], {...planned[1],parent_id:undefined}];
  assert.match(reviewPlateCopies(data,{rows:mixed},"P",wellNames(96),["C3","C4"],[],l).reason,/one specimen/);
});

import { workListOrder, restoreWorkList, mergeWorkList, type BlankRow } from "../src/plate-plans.ts";
test("mixed pending list keeps assignment order on save and when filling rows", () => {
  const common = {name:"Pending",specimen_id:"p"};
  const free = [{...common, id:"a", unplaced:true as const},{...common,id:"c",unplaced:true as const}];
  const wells = [{...common,id:"b",location:{plate:"Plate",well:"A1"}}];
  const rows: BlankRow[] = [free[0],wells[0],free[1]];
  const order=workListOrder(rows);
  assert.equal(order,"UPU");
  assert.deepEqual(restoreWorkList(wells,free,order),rows);
  for(const invalid of [false,undefined,"UU","UUU","PPU","P?U"])
    assert.deepEqual(restoreWorkList(wells,free,invalid),[...wells,...free]);
  const added={...wells[0],id:"new"};
  assert.deepEqual(mergeWorkList(rows,[...wells,added,free[0]]),[free[0],...wells,added]);
});

test("horizontal and vertical specimen order use numeric well positions without mutating the selection", () => {
  const selected = ["B10", "A10", "B2", "A2"];
  assert.deepEqual(orderedPlanWells(selected, "horizontal"), ["A2", "A10", "B2", "B10"]);
  assert.deepEqual(orderedPlanWells(selected, "vertical"), ["A2", "B2", "A10", "B10"]);
  assert.deepEqual(selected, ["B10", "A10", "B2", "A2"]);
});

test("sample template choice preserves gains, strips private fields by default and rejects wrong formats", () => {
  const tagged = { ...template, version: 3, keywords: { Trial: "A" } };
  const raw = JSON.stringify({ format: "flowforge-analysis-set", version: 1, samples: [template, tagged] });
  const choices = readPlanTemplates("sample", raw);
  assert.equal(choices.length, 2);
  const repeated = planTemplateRows(choices[1], 4, false)!;
  assert.equal(repeated.length, 4);
  assert.ok(repeated.every((s) => s.template === repeated[0].template && !s.keywords));
  assert.deepEqual(repeated[0].template, template);
  assert.throws(() => readPlanTemplates("specimen", raw));
  for (const bad of ["", "not a template", "{}", JSON.stringify({ ...template, labels: undefined })])
    assert.throws(() => readPlanTemplates("sample", bad));
});

test("whole specimen templates repeat in file order and retain independent keywords through project JSON", () => {
  const slots = ["B", "A"].map((name, i) => ({
    name,
    template: { ...template, version: 3, keywords: { Trial: name }, post_gain: i ? undefined : [3] },
  }));
  const raw = JSON.stringify({
    format: "flowforge-specimen-set",
    version: 1,
    specimens: [{ name: "Panel", samples: slots }, { name: "One", samples: [slots[1]] }],
  });
  assert.throws(() => readPlanTemplates("sample", raw));
  const [pair, one] = readPlanTemplates("specimen", raw);
  assert.equal(planTemplateRows(pair, 3, true), undefined);
  assert.equal(planTemplateRows(pair, 1, true), undefined);
  assert.equal(planTemplateRows(one, 3, true)?.length, 3);
  const fields = planTemplateRows(pair, 4, true)!;
  fields[0].keywords!.Trial = "B2";
  assert.equal(fields[2].keywords!.Trial, "B");
  assert.equal(pair.samples[0].template.keywords!.Trial, "B");
  const added = fields.map((s, i) => ({
    ...s, id: "demo" + i, location: { plate: "P", well: "B" + (i + 1) },
    specimen_name: "Batch " + (1 + Math.floor(i / 2)), name: pair.samples[i % 2].name!,
  }));
  assert.equal(plannedIssue(w, added, l, rows), "");
  const saved = archivePlatePlans([...rows, ...added])!;
  assert.equal(saved.templates.length, 3);
  assert.ok(saved.templates.every((s) => !s.keywords));
  assert.deepEqual(saved.templates.map((s) => s.version), [2, 2, 1]);
  assert.deepEqual(readPlatePlans(JSON.parse(JSON.stringify(saved))), [...rows, ...added]);
});

test("undo of a plan requires the same project, reservations, layout and unchanged plate identity", () => {
  const data = plateProject();
  const before = [reserved("A2")], after = [...before, reserved("B3")];
  const layout = { before:new Map<string,string>(), numbers:new Map([["node:n","07"]]) };
  const writes: PlannedWell[][] = [];
  const plans: PlatePlans = {
    rows: before, other:[{id:"todo",name:"Free",unplaced:true,specimen_id:"n"}],
    identities: { records:[{plate:"P",id:1,name:"Plate"}],save:()=>assert.fail("no identity write") },
    replace: rows => writes.push(rows),
  };
  const undo = planUndo(data,plans,after,"copies",layout);
  const live = {...plans, rows:[...after], other:[...plans.other!]};
  assert.equal(undo.available(data,live,structuredClone(layout)),true);
  assert.equal(undo.available({...data},live,layout),false);
  assert.equal(undo.available(data,live,{...layout,numbers:new Map([["node:n","08"]])}),false);
  assert.equal(undo.available(data,live,{...layout,before:new Map([["plan-B3","s2"]])}),false);
  for (const changed of [{...live,rows:[...after].reverse()}, {...live,rows:[before[0],{...after[1]}]},
      {...live,other:[]}, {...live,identities:{...plans.identities!,records:[]}}]) {
    assert.equal(undo.available(data,changed,layout),false);
    assert.throws(()=>undo.restore(data,changed,layout),/changed/);
  }
  assert.throws(()=>undo.restore(data,{...live,validate:()=>{throw Error("invalid")}},layout),/invalid/);
  assert.equal(writes.length,0);
  undo.restore(data,live,layout);
  assert.deepEqual(writes,[before]);
});

test("undo a new plate and its wells together without releasing older reserved numbers", () => {
  const data = plateProject(), before = [reserved("B3")];
  const created = { ...reserved("C1"), location:{plate:"Copy",well:"C1"} };
  const original = [{plate:"Archived",id:2,name:"Retain"}];
  const records = [...original,{plate:"P",id:1,name:"Main"},{plate:"Copy",id:3,name:"Copy"}];
  const commits: unknown[] = [];
  const plans: PlatePlans = {
    rows:before, replace:()=>assert.fail("no partial write"),
    identities:{records:original,save:()=>assert.fail("no partial write"),
      create:(ids,rows)=>commits.push([ids,rows])},
  };
  const after = [...before,created];
  const undo = planUndo(data,plans,after,"plate",undefined,records);
  const live = {...plans,rows:after,identities:{...plans.identities!,records:structuredClone(records)}};
  assert.equal(undo.available(data,live),true);
  assert.equal(undo.available(data,{...live,identities:undefined}),false);
  live.identities.records[2].name = "Renamed";
  assert.throws(()=>undo.restore(data,live),/changed/);
  assert.deepEqual(commits,[]);
  live.identities.records[2].name = "Copy";
  undo.restore(data,live);
  assert.deepEqual(commits,[[original,before]]);
});
