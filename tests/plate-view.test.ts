import assert from "node:assert/strict";
import { checkSampleLocation, plateSpecimens, type RenameLayout } from "../src/plate-edit.ts";
import { plannedNames } from "../src/planned-names.ts";
import type { BlankRow, PlannedWell } from "../src/plate-plans";
import { test } from "node:test";
import {
  hasPlateTarget,
  wells96,
  region,
  plateWells,
  plateListOrder,
  metricValue,
  canonicalWell,
  validPlate,
  displaySample,
  specimenNumbers,
  wellNames,
  defaultType,
} from "../src/plate-view.ts";
import { orderedTargets, pastedNames, planChanges, type WorkPlan } from "../src/plate-view-work.ts";
import { emptyLayout, ownerKey, reconcileLayout, workNumbers, withSpecimenNumbers, withWorkNumber, workLayoutFor, restoreLayout } from "../src/work-list.ts";
import type { ExperimentNode, Sample, Workspace } from "../src/types";
const sample = (id: string, well?: string, plate = "I") =>
  ({
    id,
    name: "A3",
    events: 123,
    location: well ? { plate, well } : null,
    gates: [{ name: "P1", count: 0, percent_total: 0, percent_parent: null }],
  }) as unknown as Sample;
test("the work list has a target for loaded samples and planned-only workspaces", () => {
  assert.equal(hasPlateTarget(false, 0, false), false);
  assert.equal(hasPlateTarget(false, 0, true), true);
  assert.equal(hasPlateTarget(false, 2, true), false);
  assert.equal(hasPlateTarget(true, 1, false), true);
});
test("96 wells, rectangular and row-major ranges", () => {
  assert.equal(new Set(wells96).size, 96);
  assert.deepEqual(region("C3", "B2", true), ["B2", "B3", "C2", "C3"]);
  assert.deepEqual(region("B2", "A12", false), ["A12", "B1", "B2"]);
  assert.deepEqual(region("A0", "Z12", false), []);
});
test("no inference from sample names, missing wells, other plates, invalid coordinates or duplicate assignments", () => {
  const s = sample("a", "A1"),
    others = [sample("d", "A1"), sample("e"), sample("f", "H13"), sample("g", "A1", "II")];
  const map = plateWells([s, ...others], "I");
  assert.deepEqual([...map.keys()], ["A1"]);
  assert.equal(map.get("A1")!.length, 2);
  assert.equal(metricValue(map.get("A1")!, "P1", "count"), null);
  assert.equal(metricValue([], "P1", "events"), null);
});
test("list order counts every tube and follows plate direction independent of the displayed choice", () => {
  const samples = [
    sample("a", "A1"), sample("b", "A2"), sample("c", "A1"), sample("d", "B1"),
    sample("elsewhere", "A1", "II"), sample("unplaced"),
  ];
  const wells = plateWells(samples, "I");
  const list = wells.get("A1")!;
  const row = plateListOrder(wellNames(96), wells);
  assert.deepEqual([...row], [["a", 1], ["c", 2], ["b", 3], ["d", 4]]);
  assert.equal(row.get(displaySample(list, "c", "a").id), 2);
  assert.equal(row.get(displaySample(list, "elsewhere", "a").id), 1);
  assert.deepEqual([...plateListOrder(wellNames(96, "vertical"), wells)], [["a", 1], ["c", 2], ["d", 3], ["b", 4]]);
  assert.deepEqual([...plateListOrder(["A1", "A3"], wells)], [["a", 1], ["c", 2]]);
});
test("exact named gate, distinguishing true zero, undefined, unavailable, ambiguous", () => {
  const s = sample("a", "A1");
  assert.equal(metricValue([s], "P1", "count"), 0);
  assert.equal(metricValue([s], "P1", "parent"), null);
  assert.equal(metricValue([s], "p1", "count"), null);
  s.gates.push({ ...s.gates[0] });
  assert.equal(metricValue([s], "P1", "total"), null);
  s.gates.pop();
  s.gates[0].available = false;
  assert.equal(metricValue([s], "P1", "count"), null);
});

const l = (en: string) => en;
const group: ExperimentNode = {
  id: "g",
  name: "Group",
  kind: "group",
  parent_id: null,
  sample_ids: [],
  control: null,
};
const node: ExperimentNode = {
  ...group,
  id: "case",
  kind: "specimen",
  parent_id: "g",
  name: "Case 1",
  sample_ids: ["x", "y"],
};
const samples = [sample("x", "A1"), sample("y", "A2"), sample("z", "B1"), sample("t", "B2")];
const initial: WorkPlan = {
  plate: "Test",
  type: 96,
  direction: "horizontal",
  targets: ["A1", "A2", "B1", "B2"],
  position: "keep",
  naming: "keep",
  names: "",
  edits: new Map(),
  samplePrefix: "Tube-",
  specimen: "keep",
  specimenPrefix: "Case-",
  perSpecimen: 2,
  existing: "",
  parent: "",
  start: 1,
};
const evaluate = (update: Partial<WorkPlan>, chosen = samples, all = samples, nodes = [node, group]) =>
  planChanges({ ...initial, ...update }, chosen, all, nodes, l);
test("Explicit plate layouts, rectangular racks, valid identifiers and disabled positions", () => {
  for (const [t, n, last] of [
    [6, 6, "B3"],
    [12, 12, "C4"],
    [24, 24, "D6"],
    [48, 48, "F8"],
    [96, 96, "H12"],
    [384, 384, "P24"],
    ["rack24", 24, "D6"],
    ["rack40", 40, "E8"],
    ["rack40v", 40, "H5"],
    ["rack24v", 24, "F4"],
  ] as const) {
    const wells = wellNames(t);
    assert.equal(new Set(wells).size, n);
    assert.equal(wells.at(-1), last);
    assert.equal(wellNames(t, "vertical")[1], "B1");
  }
  assert.equal(defaultType([sample("A", "P24")], "I"), 384);
  assert.equal(defaultType([sample("A", "P24")], "II"), 96);
  assert.equal(canonicalWell(" a01 ", 6), "A1");
  assert.equal(canonicalWell("P24", 96), undefined);
  assert.equal(canonicalWell("P24", 384), "P24");
  assert.equal(canonicalWell("P25", 384), undefined);
  assert.equal(canonicalWell("A1.0", 96), undefined);
  assert.equal(canonicalWell("E9", "rack40"), undefined);
  assert.equal(validPlate(" "), false);
  assert.equal(validPlate("孔".repeat(54)), false);
  assert.deepEqual(region("P24", "O23", true, 384, "vertical"), ["O23", "P23", "O24", "P24"]);
  assert.deepEqual(region("C1", "A2", false, 12, "vertical"), ["C1", "A2"]);
});
test("Shown tube choice and specimen number use stable sample IDs and existing hierarchy", () => {
  const duplicate = [sample("x", "A1"), sample("z", "A1")];
  assert.equal(displaySample(duplicate, "z", "x").id, "z");
  assert.equal(displaySample(duplicate, "missing", "x").id, "x");
  assert.equal(displaySample([], undefined, null), undefined);
  assert.equal(metricValue(duplicate, "P1", "count"), null);
  const index = specimenNumbers([node, group, { ...node, id: "second", sample_ids: ["z"] }]);
  assert.equal(index.get("z")?.number, 2);
  assert.equal(index.get("x")?.number, 1);
  assert.equal(index.has("missing"), false);
});
test("A 2D spreadsheet paste keeps well coordinates in vertical work order and refuses partial rectangles", () => {
  const layout = [samples[0], samples[2], samples[1], samples[3]].map((s) => s.location);
  assert.deepEqual(pastedNames("a\tb\r\nc\td\r\n", layout), ["a", "c", "b", "d"]);
  assert.deepEqual(pastedNames("a\nb\nc\nd\n", layout), ["a", "b", "c", "d"]);
  for (const text of ["a\t\nc\td", "a\tb\nc", "a\tb\nc\td\n\n", "a\nb\nc"])
    assert.equal(pastedNames(text, layout), undefined);
  assert.equal(pastedNames("a\tb\nc\td", [...layout.slice(0, 3), layout[2]]), undefined);
  assert.equal(pastedNames("a\tb\nc\td", [...layout.slice(0, 3), { plate: "II", well: "B2" }]), undefined);
});
test("Horizontal and vertical placement, shared well confirmation and swaps are planned atomically", () => {
  assert.deepEqual(orderedTargets(96, "vertical", initial.targets, 4), ["A1", "B1", "A2", "B2"]);
  assert.deepEqual(orderedTargets(96, "horizontal", ["H11"], 4), ["H11", "H12"]);
  const full = evaluate({ position: "assign", direction: "vertical", naming: "prefix", specimen: "new" });
  assert.deepEqual(full.errors, []);
  assert.deepEqual(full.shared, []);
  assert.deepEqual(
    full.changes.map((r) => [r.location?.well, r.name, r.new_specimen]),
    [
      ["A1", "Tube-1", "Case-1"],
      ["B1", "Tube-2", "Case-1"],
      ["A2", "Tube-3", "Case-2"],
      ["B2", "Tube-4", "Case-2"],
    ],
  );
  const one = evaluate({ plate: "I", position: "assign", targets: ["A2"] }, samples.slice(0, 1));
  assert.deepEqual(one.shared, ["A2"]);
  const swap = evaluate({ plate: "I", position: "assign", targets: ["A1", "A2"] }, [samples[1], samples[0]]);
  assert.deepEqual(swap.shared, []);
  assert.equal(swap.changes.length, 2);
  assert.ok(evaluate({ position: "assign", targets: ["H12"] }).errors.length);
  assert.deepEqual(
    samples.map((s) => s.location?.well),
    ["A1", "A2", "B1", "B2"],
  );
});
test("work list assignments and moves respect pending import slots across plates", () => {
  const reservations = [{location:{plate:"Test", well:"B1"}}, {}];
  const attempt = (update:Partial<WorkPlan>, pending = reservations) =>
    planChanges({ ...initial, ...update }, samples, samples, [node, group], l, pending);
  for (const position of ["assign", "preserve"] as const) {
    const preview = attempt({position});
    assert.match(preview.errors[0], /B1.*Reserved/);
    assert.equal(preview.changes.length, 4);
    assert.deepEqual(attempt({ position, plate:"Other" }).errors, []);
    assert.deepEqual(attempt({ position, plate:"I" }, [{location:{plate:"I",well:"A1"}}]).errors, []);
  }
  assert.deepEqual(attempt({naming:"prefix"}).errors, []);
  const shared = planChanges({ ...initial, position:"assign", targets:["A2"], plate:"I" },
    [samples[0]], samples, [node, group], l, reservations);
  assert.deepEqual(shared.shared, ["A2"]);
  assert.deepEqual(shared.errors, []);
  assert.deepEqual(samples.map(s=>s.location?.plate), ["I","I","I","I"]);
});
test("Sparse edits never reset omitted fields, restore applies only to manual locations", () => {
  assert.deepEqual(evaluate({}).changes, []);
  assert.ok(evaluate({}, [samples[0], samples[0]]).errors.length);
  assert.ok(evaluate({}, [sample("missing")]).errors.length);
  assert.deepEqual(
    evaluate({ position: "restore" }, [{ ...samples[0], manual_location: true }, samples[1]]).changes,
    [{ sample_id: "x", location: null }],
  );
  assert.deepEqual(evaluate({ naming: "custom", edits: new Map([["x", "New"]]) }).changes, [
    { sample_id: "x", name: "New" },
  ]);
  assert.deepEqual(evaluate({ specimen: "move", existing: "case" }).changes, [
    { sample_id: "z", specimen_id: "case" },
    { sample_id: "t", specimen_id: "case" },
  ]);
  assert.ok(evaluate({ specimen: "new", specimenPrefix: "Case ", parent: "g" }).errors.length);
  assert.ok(evaluate({ specimen: "new", specimenPrefix: "S".repeat(32) }).errors.length);
  assert.ok(evaluate({ specimen: "new", perSpecimen: 0 }).errors.length);
  assert.ok(evaluate({ specimen: "new" }, [{ ...samples[0], compensation_control: true }]).errors.length);
  assert.ok(evaluate({ position: "preserve" }, [sample("x")]).errors.length);
  assert.ok(evaluate({ specimen: "move", existing: "missing" }).errors.length);
});

test("work list overrides and fallback specimen numbers share one index across wells", () => {
  const owners = specimenNumbers([node, group, {...node,id:"zCase",sample_ids:["z"]}]);
  const layout=emptyLayout();
  const byId={specimen_id:"case"};
  const newSpec={specimen_name:node.name,parent_id:"other"};
  layout.numbers.set(ownerKey(byId),"A-003");
  layout.numbers.set(ownerKey(newSpec),"007");
  const labels=workNumbers(owners,layout);
  assert.equal(labels.get(ownerKey(byId)),"A-003");
  assert.equal(labels.get(ownerKey(newSpec)),"007");
  assert.equal(labels.get(ownerKey({specimen_id:"zCase"})),"2");
  assert.equal(labels.get(ownerKey({specimen_name:node.name,parent_id:"g"})),undefined);
  assert.equal(layout.numbers.size,2,"fallback numbers are not persisted as overrides");
  assert.equal(owners.get("x")?.number,1,"original tree order is untouched");
  assert.equal(workNumbers(owners).get(ownerKey(byId)),"1");
});

test("partial and complete planned imports migrate numbers only to unique scoped specimens", () => {
  const original={id:"plan1",name:"Tube",specimen_name:node.name,parent_id:"g",unplaced:true as const};
  const remaining={...original,id:"plan2",name:"Remaining"};
  const other={...original,id:"plan3",parent_id:"g2"};
  const w={samples,experiment_hierarchy:{nodes:[node,group,{...group,id:"g2"}]}} as unknown as Workspace;
  const old=emptyLayout();
  old.numbers.set(ownerKey(original),"AB-002");
  old.numbers.set(ownerKey(other),"XY-003");
  old.before.set("plan1","x");
  old.before.set("plan2","x");
  const result=reconcileLayout(w,[{id:remaining.id,unplaced:true,name:remaining.name,specimen_id:node.id},other],old,[original]);
  assert.deepEqual([...result.numbers],[[ownerKey(other),"XY-003"],["node:case","AB-002"]]);
  assert.deepEqual([...result.before],[["plan2","x"]]);
  assert.equal(old.numbers.size,2);
  assert.equal(old.before.size,2);
  assert.equal(reconcileLayout(w,[],old,[original]).numbers.get("node:case"),"AB-002");
  assert.equal(reconcileLayout(w,[],old).numbers.size,0,"removing a plan cannot claim a similarly named specimen");
  assert.equal(reconcileLayout(w,[],old,[other]).numbers.size,0,"no ambiguous assignment outside the parent");
  const ambiguous={...w,experiment_hierarchy:{...w.experiment_hierarchy!,nodes:[node,{...node,id:"b"},group]}};
  assert.equal(reconcileLayout(ambiguous,[],old,[original]).numbers.size,0);
  old.numbers.set("node:case","KEEP");
  assert.equal(reconcileLayout(w,[],old,[original]).numbers.get("node:case"),"KEEP");
});

test("number edits follow explicit specimen IDs across moves, clearing restores tree order and empty nodes count", () => {
  const empty = { ...node, id:"empty", sample_ids:[] };
  const second = { ...node, id:"other", name:"Other", sample_ids:["z"] };
  const hierarchy = {name:"Demo", nodes:[empty, node, group, second]};
  const w = { samples, experiment_hierarchy:hierarchy } as Workspace;
  const key = ownerKey({specimen_id:node.id});
  const layout = withWorkNumber(emptyLayout(), key, "0007-B");
  const saved = workLayoutFor(w, [], layout);
  assert.deepEqual(saved, {before:[], numbers:[[key, "0007-B"]]});
  const read = restoreLayout(w, [], JSON.parse(JSON.stringify(saved)));
  const numbers = workNumbers(specimenNumbers(hierarchy.nodes), read);
  assert.equal(numbers.get(ownerKey({specimen_id:empty.id})), "1");
  const codes = (workspace: Workspace, edited = read) =>
    withSpecimenNumbers(workspace, edited).samples.map(s => s.projectSpecimenNo);
  assert.deepEqual(codes(w), ["0007-B", "0007-B", "3", undefined]);
  const moved = { ...w, experiment_hierarchy:{ ...hierarchy, nodes:[second, node, group, empty] } };
  assert.deepEqual(codes(moved), ["0007-B", "0007-B", "1", undefined]);
  const reset = withWorkNumber(read, key, "");
  assert.deepEqual(codes(moved, reset), ["2", "2", "1", undefined]);
  assert.equal(read.numbers.get(key), "0007-B");
  assert.equal(workLayoutFor(w, [], reset), undefined);
  assert.ok(w.samples.every(s => !("projectSpecimenNo" in s)));
  for (const wrong of ["a".repeat(33), "x\ty", " leading"]) assert.throws(() => withWorkNumber(read, key, wrong));
  assert.deepEqual(codes({ ...w, experiment_hierarchy:{ ...hierarchy, nodes:[
    ...hierarchy.nodes, { ...node, id:"conflict", sample_ids:["y"] },
  ] }}), ["0007-B", undefined, "3", undefined]);
});

test("rename keeps the recorded location and checks layout, occupied wells and reservations", () => {
  const layout: RenameLayout = {
    workspace: { samples } as Workspace,
    reservations: [
      { id: "r", name: "Reserved", specimen_id: "case", location: { plate: "I", well: "A3" } },
      { id: "r2", name: "Large", specimen_id: "case", location: { plate: "II", well: "P24" } },
    ],
    layouts: new Map([["I", 6]]),
  };
  const check = (plate: string, well: string, s = samples[0]) => checkSampleLocation(layout, s, plate, well);
  assert.deepEqual(check("I", " a01 "), {});
  assert.deepEqual(check("", "", sample("none")), {});
  assert.deepEqual(check("I", "H10", sample("hidden", "H10")), {});
  assert.equal(check("I", "A3").issue, "reserved");
  assert.equal(check("I", "C1").issue, "well");
  assert.equal(check("I", "").issue, "well");
  assert.equal(check("", "A2").issue, "plate");
  assert.equal(check("I", "A2").shared, 1);
  assert.deepEqual(check("II ", "p23"), { location: { plate: "II", well: "P23" }, shared: 0 });
  assert.equal(check("II", "P24").issue, "reserved");
  assert.deepEqual(check("New", "P24").location, {plate:"New", well:"P24"});
  assert.deepEqual(check("I", " b03 "), { location: { plate: "I", well: "B3" }, shared: 0 });
  assert.equal(samples[0].location?.well, "A1");
});

test("plate deletion selects displayed owners once and counts the entire specimen across plates", () => {
  const member = sample("outside", "A1", "II");
  const hidden = sample("hidden", "A1");
  const nodes = [
    group, { ...node, sample_ids: ["x", "y", member.id] },
    { ...node, id: "other", sample_ids: [hidden.id, "z", "t"] },
  ];
  const workspace = { samples: [...samples, member, hidden], experiment_hierarchy: { nodes } } as Workspace;
  const pending: BlankRow[] = [
    { id: "a", name: "Slot", specimen_id: "case", location: { plate: "I", well: "C1" } },
    { id: "b", name: "Blank", specimen_id: "case", unplaced: true },
    { id: "c", name: "Extra", specimen_id: "other", unplaced: true },
  ];
  const pick = (wells: string[], shown: Sample[]) =>
    plateSpecimens(workspace, "I", wells, shown, pending, false);
  const groupOne = { roots: ["case"], total: 5 };
  assert.deepEqual(pick(["A1", "A2"], samples.slice(0, 2)), groupOne);
  assert.deepEqual(pick(["A1", "C1"], [samples[0]]), groupOne);
  assert.deepEqual(pick(["A1", "B1"], [hidden, samples[2]]), { roots: ["other"], total: 4 });
  assert.deepEqual(pick(["A1", "A2"], [hidden, samples[1]]), { roots: ["case", "other"], total: 9 });
  for (const bad of [pick(["A1", "A2"], [member, samples[1]]), pick(["A1", "A2"], [samples[0]]),
    pick(["A1", "A2"], [{...samples[0]}, samples[1]]), pick(["A1", "A1"], [samples[0], hidden])])
    assert.ok(bad.issue && !bad.roots);
  const collision = { id: "shadow", name: "Hidden", specimen_id: "other", location: { plate: "I", well: "A2" } };
  assert.ok(plateSpecimens(workspace,"I",["A1","A2"],[hidden],[collision],false).issue);
  member.compensation_control = true;
  assert.match(pick(["A1", "A2"], samples.slice(0,2)).issue ?? "", /control/);
});

test("addressed plate blocks use the exact selected rows and columns, in any order", () => {
  const locations = ["B2", "D2", "B10", "D10"].map(well => ({ plate: "I", well }));
  const block = "\t10\t2\r\nd\tD-ten\tD-two\r\nB\tB-ten\tB-two\r\n";
  assert.deepEqual(pastedNames(block, locations), ["B-two","D-two","B-ten","D-ten"]);
  assert.deepEqual(pastedNames("\t2\t10\nB\tB2\tB10", [locations[2],locations[0]]), ["B10","B2"]);
  assert.deepEqual(pastedNames("\t2\nB\tOnly", [locations[0]]), ["Only"]);
  for (const invalid of [
    block.replace("10", "1"), block.replace("10","2"), block.replace("d","B"),
    block.replace("B-ten", ""), block.replace("D-two", "x".repeat(121)),
    block.replace("D-ten", "bad\u0000name"), block.replace("10","1e1"), block.replace("d","C"),
  ]) assert.equal(pastedNames(invalid, locations), undefined);
  assert.equal(pastedNames(block, [null,...locations.slice(1)]), undefined);
  assert.equal(pastedNames(block, [{...locations[0], plate:"II"},...locations.slice(1)]), undefined);
  const ids = wellNames(384, "vertical").reverse();
  const matrix = "\t" + Array.from({length:24},(_,i)=>i+1).join("\t") + "\n" +
    [..."ABCDEFGHIJKLMNOP"].map(r=>r+"\t"+Array.from({length:24},(_,i)=>"Test "+r+(i+1)).join("\t")).join("\n");
  assert.deepEqual(pastedNames(matrix, ids.map(well=>({plate:"384",well}))), ids.map(id=>"Test "+id));
});

test("planned name paste permits swaps and preserves order, notes, keywords, templates and stable IDs", () => {
  const w = { samples, experiment_hierarchy: { nodes: [node,group] } } as Workspace;
  const rows: PlannedWell[] = ["C2","C1","C3"].map((well, i) => ({
    id:"pending"+i, name:"Tube "+well, specimen_id:node.id, location:{plate:"I",well},
    note:"keep "+well, keywords:{Ref:well}, template:{ plots:[], gates:[] } as unknown as PlannedWell["template"],
  }));
  const before = structuredClone(rows);
  const targets = [rows[1],rows[0]];
  const run = (text:string) => plannedNames(w, {rows}, targets, text, l);
  const swapped = run("Tube C2\nTube C1");
  assert.equal(swapped.count, 2);
  assert.deepEqual(swapped.next?.map(r=>r.name), ["Tube C1","Tube C2","Tube C3"]);
  assert.equal(swapped.next?.[2],rows[2]);
  for (const [i,row] of swapped.next!.entries()) {
    assert.deepEqual({ ...row,name:rows[i].name },rows[i]);
    assert.equal(row.template,rows[i].template);
  }
  for (const bad of ["", "one", "x\nX", "a3\nB", "Tube C3\nB", "É\ne\u0301", "Tube C1\nTube C2"])
    assert.equal(run(bad).next, undefined);
  assert.equal(plannedNames(w,{rows},[...targets,targets[0]],"one\ntwo\nthree",l).next, undefined);
  assert.equal(plannedNames(w,{rows},structuredClone(targets),"one\ntwo",l).next, undefined);
  const pending = {id:"p7",name:"off plate",specimen_id:node.id,unplaced:true as const};
  assert.equal(plannedNames(w,{rows,other:[pending]},targets,"off plate\nnew",l).next, undefined);
  assert.deepEqual(rows,before);
});

test("Sparse plate rectangles keep each name on its own well, including vertical order", () => {
  const sites = ["A1","B2","A3"].map(well => ({plate:"I",well}));
  const names = ["one",'two "quote"',"three"];
  for (const sheet of ['one\t\tthree\n\t"two ""quote"""\t', '\t3\t1\t2\r\nb\t\t\t"two ""quote"""\r\na\tthree\tone\t\r\n']) {
    assert.deepEqual(pastedNames(sheet,sites),names);
    assert.deepEqual(pastedNames(sheet,sites.slice().reverse()),names.slice().reverse());
  }
  assert.deepEqual(pastedNames('"one"\n"two ""quote"""\nthree',sites),names);
  assert.deepEqual(pastedNames('\t1\t2\t3\nA\t\t\tthree\nB\t\ttwo\t',sites.slice(1)),['two','three']);
});

test("Sparse paste refuses ambiguous addresses, misplaced values and broken fields", () => {
  const sites = ["A1","B2","A3"].map(well => ({plate:"I",well}));
  const block = '\t1\t2\t3\nA\tone\t\tthree\nB\t\ttwo\t';
  for (const invalid of [block.replace('one',''),block.replace('1\t2','1\t1'),block.replace('three',''),
    block.replace('B\t','a\t'),block.replace('B\t','Q\t'),block.replace('1\t','25\t'),block.replace('1\t','01\t'),
    block.replace('B\t\t','B\thidden\t'),block.replace('B\t\ttwo','B\ttwo\t'),block.replace('two','"unclosed'),
    block.replace('two','"bad\tfield"'),block.replace('one','"bad\nfield"'),block.replace('three','a'.repeat(121)),
    block.replace('one','one\x00'),block.replace('two','""'), 'one\t\tthree\n\ttwo\t\n\t\t',
    'one\t\tthree\t\n\ttwo\t\t', 'one\tthree\ntwo\t', '"one\ntwo"\nthree']) {
    assert.equal(pastedNames(invalid,sites),undefined,JSON.stringify(invalid));
  }
  assert.equal(pastedNames(block,[sites[0],sites[1],sites[0]]),undefined);
  assert.equal(pastedNames(block,[sites[0],sites[1],{...sites[2],plate:"II"}]),undefined);
});
