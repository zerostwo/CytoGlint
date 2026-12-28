import assert from "node:assert/strict";
import { test } from "node:test";
import { displaySample, plateWells, wellNames, type Direction } from "../src/plate-view.ts";
import {
  orderedPlateSelection,
  platePlanSelection,
  plateTemplateActions,
  matchesCopiedWells,
  readPlateSources,
  verifyPlateSources,
  type PlateMapping,
} from "../src/plate-template.ts";
import type { ExperimentNode, Sample } from "../src/types";
import { newPlateDraft, newPlateRecords, plateEventTarget } from "../src/plate-replication.ts";
import type { BlankRow, PlannedWell, PlatePlans } from "../src/plate-plans";
import type { AnalysisTemplate } from "../src/template-file";

const en = (english: string) => english;
const tube = (id: string, well: string, plate = "I") =>
  ({
    id,
    location: { plate, well },
    plots: [{ id: "p" + id, kind: "scatter" }],
    gates: [],
  }) as unknown as Sample;
const node = (id: string, sample_ids: string[]): ExperimentNode => ({
  id,
  sample_ids,
  name: "repeated name",
  kind: "specimen",
  parent_id: null,
  control: null,
});
function fixture() {
  const samples = [
    tube("first", "A1"),
    tube("second", "A2"),
    tube("third", "B1"),
    tube("fourth", "B2"),
    tube("hidden", "A1"),
    tube("one", "A1", "II"),
    tube("two", "A2", "II"),
    tube("three", "B1", "II"),
    tube("other", "B2", "II"),
  ];
  const nodes = [
    node("source", ["first", "hidden", "third"]),
    node("another", ["second", "fourth"]),
    node("target", ["one", "two", "three"]),
    node("different", ["other"]),
  ];
  const choices = new Map<string, string>();
  function actions(
    selection: string[],
    copied: PlateMapping[] = [],
    plate = "I",
    direction: Direction = "horizontal",
    reservations?: string[],
  ) {
    const grid = plateWells(samples, plate);
    const { selected, representatives } = orderedPlateSelection(
      wellNames(96, direction),
      selection,
      (well) => displaySample(grid.get(well) ?? [], choices.get(well), "first"),
    );
    return plateTemplateActions(
      { samples, experiment_hierarchy: { name: "test", nodes } },
      selected,
      representatives,
      copied,
      en,
      reservations &&
        platePlanSelection(selected, representatives, new Map(reservations.map((w) => [w, true]))),
    );
  }
  return { samples, nodes, choices, actions };
}
const ids = (rows: PlateMapping[]) => rows.map((r) => r.sample_id);

test("plate source order follows layout, skips empty wells, and keeps only the displayed tube", () => {
  const { actions, choices } = fixture();
  const selection = ["B1", "D1", "B2", "A2", "A1"];
  const horizontal = actions(selection);
  assert.equal(horizontal.copyReason, "");
  assert.deepEqual(ids(horizontal.wells), ["first", "second", "third", "fourth"]);
  assert.deepEqual(ids(actions(selection, [], "I", "vertical").wells), [
    "first",
    "third",
    "second",
    "fourth",
  ]);
  choices.set("A1", "hidden");
  const shown = actions(["A1", "A2"]);
  assert.deepEqual(ids(shown.wells), ["hidden", "second"]);
  assert.equal(shown.copyReason, "");
  assert.equal(actions(["A1"], horizontal.wells).pasteReason, "");
  choices.set("A1", "first");
  assert.equal(actions(["A1"], shown.wells).pasteReason, "");
  assert.deepEqual(ids(shown.wells), ["hidden", "second"]);
  assert.ok(actions([]).copyReason);
  assert.ok(actions(["F4", "F5"]).copyReason);
});

test("cross-plate paste keeps original source order and computes targets in their own direction", () => {
  const { actions } = fixture();
  const copy = actions(["A1", "B1", "A2"], [], "I", "vertical");
  assert.equal(copy.copyReason, "");
  assert.deepEqual(ids(copy.wells), ["first", "third", "second"]);
  const target = actions(["A2", "B1", "A1"], copy.wells, "II");
  assert.equal(target.pasteReason, "");
  assert.deepEqual(ids(target.wells), ["one", "two", "three"]);
  assert.deepEqual(ids(actions(["A1", "B1", "A2"], copy.wells, "II", "vertical").wells), [
    "one",
    "three",
    "two",
  ]);
  assert.ok(target.wells.every((w) => w.plate === "II"));
  assert.ok(copy.wells.every((w) => w.plate === "I"));
  assert.deepEqual(ids(copy.wells), ["first", "third", "second"]);
});

test("without plans, empty, mixed, cross-specimen or overlapping targets are disabled", () => {
  const { actions, nodes } = fixture();
  const copy = actions(["A1", "A2"]).wells;
  assert.match(actions(["A1"], [], "II").pasteReason, /Copy/);
  assert.ok(actions([], copy, "II").pasteReason);
  assert.ok(actions(["D4"], copy, "II").pasteReason);
  assert.match(actions(["A2", "C1"], copy, "II").pasteReason, /Each/);
  assert.match(actions(["A1", "B2"], copy, "II").pasteReason, /one specimen/);
  assert.match(actions(["A2", "B2"], copy).pasteReason, /copied/);
  nodes[2].sample_ids.push("one");
  assert.match(actions(["A1"], copy, "II").pasteReason, /Check/);
  nodes[2].sample_ids = [];
  assert.match(actions(["A1"], copy, "II").pasteReason, /Check/);
});

test("enabled plans permit empty targets without overwriting reservations or weakening loaded-well checks", () => {
  const { actions } = fixture();
  const copy = actions(["A1", "A2"]).wells;
  const planned = (selection: string[], reservations: string[] = []) =>
    actions(selection, copy, "II", "horizontal", reservations);
  const free = planned(["C2", "C1"]);
  assert.equal(free.pasteReason, "");
  assert.ok(free.copyReason);
  assert.deepEqual(free.wells, []);
  assert.match(actions(["C2"], [], "II", "horizontal", []).pasteReason, /Copy/);
  assert.ok(planned([]).pasteReason);
  assert.match(planned(["C1", "B1"]).pasteReason, /Each/);
  assert.match(planned(["C1"], ["C1"]).pasteReason, /plans/);
  assert.match(planned(["C1", "C2"], ["C1"]).pasteReason, /plans/);
  assert.match(planned(["C1", "A1"], ["C1"]).pasteReason, /plans/);
  assert.match(planned(["A1"], ["A1"]).pasteReason, /plans/);
  assert.deepEqual(ids(planned(["C1", "A1", "A2"], ["C1"]).wells), ["one", "two"]);
  assert.equal(planned(["A1", "A2"], ["C1"]).pasteReason, "");
  assert.match(planned(["A1", "B2"], ["C1"]).pasteReason, /one specimen/);
});

test("planned imports keep selected direction and never offer a conflicted reservation", () => {
  const plans = new Map([
    ["C2", "a"],
    ["D1", "b"],
    ["C1", "c"],
    ["E1", "elsewhere"],
  ]);
  const order = orderedPlateSelection(wellNames(96, "vertical"), ["D1", "C1", "D2", "C2"], () => undefined);
  const normal = platePlanSelection(order.selected, [], plans);
  assert.deepEqual(normal, { free: false, planned: ["C1", "D1", "C2"], conflict: false });
  assert.ok(platePlanSelection(order.selected, [tube("mapped", "C1")], plans).conflict);
  assert.ok(platePlanSelection(["D2"], [], plans).free);
  assert.equal(platePlanSelection([], [], plans).free, false);
  assert.equal(platePlanSelection(["D2"], [tube("mapped", "D2")], plans).free, false);
});

test("source identity and exact location must still match, while template edits do not replace the snapshot", () => {
  const { actions, samples } = fixture();
  const copy = actions(["A1", "A2"]).wells;
  const saved = structuredClone(copy);
  assert.ok(matchesCopiedWells(copy, saved));
  assert.ok(!matchesCopiedWells(copy, [saved[1], saved[0]]));
  assert.ok(!matchesCopiedWells(copy, [saved[1]]));
  assert.ok(!matchesCopiedWells(copy, [saved[0], saved[0]]));
  assert.ok(!matchesCopiedWells([], []));
  samples[0].plots = [];
  assert.equal(actions(["B1"], copy, "II").pasteReason, "");
  samples[0].location!.well = "C3";
  assert.deepEqual(copy, saved);
  assert.match(actions(["B1"], copy, "II").pasteReason, /again/);
  samples.shift();
  assert.match(actions(["B1"], copy, "II").pasteReason, /again/);
});

test("controls, linked tubes and spectrum plots are rejected as source or target", () => {
  for (const flags of [
    { compensation_control: true },
    { compensation_source_id: "s" },
    { ordinary_source: {} },
    { ordinary_control: {} },
    { spectral_control: {} },
    { control_gate_groups: [{}] },
    { auto_compensation: {} },
    { reference_spectra: {} },
    { plots: [{ kind: "spectrum" }] },
    { fcs_only_unmixed: true },
    { fcs_detector_spectral: true },
    { compensation_state: { method: "ls" } },
  ]) {
    const { actions, samples } = fixture();
    const copy = actions(["B1"]).wells;
    Object.assign(samples[0], flags);
    assert.match(actions(["A1", "A2"]).copyReason, /Controls/);
    assert.match(actions(["A1"], copy).pasteReason, /Controls/);
    Object.assign(samples[2], flags);
    assert.match(actions(["A1"], copy, "II").pasteReason, /again/);
  }
  const { actions, nodes } = fixture();
  nodes[0].control = { kind: "ordinary", source_id: "first" };
  assert.match(actions(["A1"]).copyReason, /Controls/);
  assert.match(actions(["B1"], actions(["A2"]).wells).pasteReason, /Controls/);
});

test("quality gates block replacement and copy, detached source gates block copy only", () => {
  const { actions, samples } = fixture();
  const copy = actions(["A2"]).wells;
  Object.assign(samples[0], { gates: [{ quality: {} }] });
  assert.match(actions(["A1"], copy).pasteReason, /quality/);
  assert.ok(actions(["A1"]).copyReason);
  for (const part of [{ plots: [] }, { gates: [{ shape: {}, owner_plot_id: "p", dynamic_axes: false }] }]) {
    Object.assign(samples[0], tube("first", "A1"), part);
    const choice = actions(["A1"], copy);
    assert.ok(choice.copyReason);
    assert.equal(choice.pasteReason, "");
  }
});

test("event paste and FCS fill require exactly one matching, vacant plate reservation", () => {
  const slot = {
    id: "pending",
    name: "Tube",
    specimen_id: "specimen",
    location: { plate: "I", well: "A1" },
  };
  const other = { ...slot, id: "elsewhere", location: { plate: "II", well: "A1" } };
  const plans = new Map([["A1", slot]]);
  const target = (rows: BlankRow[], selected = ["A1"], samples: Sample[] = []) =>
    plateEventTarget(samples, rows, "I", selected, plans);
  assert.equal(target([slot, other], ["A1"], [tube("else", "A1", "II")]), slot);
  for (const selected of [[], ["A1", "A2"], ["A1", "A1"], ["A2"]])
    assert.equal(target([slot], selected), undefined);
  assert.equal(target([other]), undefined);
  assert.equal(target([{ ...other, id: slot.id }]), undefined);
  assert.equal(target([slot, { ...slot, id: "shared" }]), undefined);
  assert.equal(target([slot, { ...other, id: slot.id }]), undefined);
  assert.equal(target([{ id: slot.id, name: slot.name, unplaced: true }]), undefined);
  assert.equal(target([slot], ["A1"], [tube(slot.id, "B2")]), undefined);
  assert.equal(target([slot], ["A1"], [tube("loaded", "A1"), tube("second", "A1")]), undefined);
});

function plannedSelection() {
  const { samples, nodes } = fixture();
  const workspace = { samples, experiment_hierarchy: { name: "test", nodes } };
  const template = { plots: [{ id: "p" }], gates: [], labels: ["A"] } as unknown as AnalysisTemplate;
  const row = (well: string, id: string, specimen_id: string): PlannedWell => ({
    id,
    location: { plate: "I", well },
    name: id,
    template,
    specimen_id,
  });
  const plans: PlatePlans = {
    rows: [row("D2", "p2", "source"), row("C1", "p1", "source"), row("C3", "p3", "another")],
    replace() {
      assert.fail("Selection should never commit");
    },
  };
  function choose(selection: string[], copied: PlateMapping[] = [], direction: Direction = "horizontal") {
    const { selected, representatives } = orderedPlateSelection(
      wellNames(96, direction),
      selection,
      (well) => samples.find((s) => s.location?.well === well && s.location?.plate === "I"),
    );
    const reserved = new Map(plans.rows.map((r) => [r.location.well, r]));
    return plateTemplateActions(
      workspace,
      selected,
      representatives,
      copied,
      en,
      platePlanSelection(selected, representatives, reserved),
      { plate: "I", plans },
    );
  }
  return { choose, plans, nodes, template, samples };
}

test("planned templates and displayed tubes interleave in plate order, skipping only true vacancies", async () => {
  const { choose, template, plans } = plannedSelection();
  const selected = ["D2", "A2", "D1", "C1", "A1"];
  const source = choose(selected, [], "vertical");
  assert.equal(source.copyReason, "");
  assert.deepEqual(ids(source.wells), ["first", "p1", "second", "p2"]);
  assert.deepEqual(ids(choose(selected).wells), ["first", "second", "p1", "p2"]);
  const copied = await readPlateSources(source.wells, async (loaded) => {
    assert.deepEqual(loaded, ["first", "second"]);
    return loaded.map((sample_id) => ({ sample_id, template }));
  });
  assert.deepEqual(
    copied.map((s) => s.sample_id),
    ids(source.wells),
  );
  const onlyPlanned = choose(["D2", "C1"]).wells;
  assert.equal((await readPlateSources(onlyPlanned, async () => assert.fail("No engine IDs"))).length, 2);
  await assert.rejects(
    readPlateSources(source.wells, async () => []),
    /selection/,
  );
  assert.equal(choose(["A2", "B2"], onlyPlanned).pasteReason, "");
  assert.equal(choose(["D1"], onlyPlanned).pasteReason, "");
  assert.match(choose(["C1"], onlyPlanned).pasteReason, /Exclude/);
  plans.rows[1] = { ...plans.rows[1], template: undefined };
  assert.match(choose(["D1"], onlyPlanned).pasteReason, /again/);
  assert.match(choose(selected).copyReason, /no template/);
  await assert.rejects(
    readPlateSources(choose(selected).wells, async (loaded) =>
      loaded.map((sample_id) => ({ sample_id, template })),
    ),
    /Invalid/,
  );
});

test("pending paste keeps same-specimen checks and refuses partial or ambiguous destinations", () => {
  const { choose, plans, nodes } = plannedSelection();
  const copy = choose(["A2"]).wells;
  assert.equal(choose(["C1", "D2"], copy).pasteReason, "");
  assert.match(choose(["C1", "C3"], copy).pasteReason, /one specimen/);
  assert.match(choose(["C1", "A1"], copy).pasteReason, /separately/);
  assert.match(choose(["C1", "D1"], copy).pasteReason, /Each/);
  const old = plans.rows[0];
  const disabled = () => {
    const action = choose(["D2", "C1"], copy);
    assert.ok(action.copyReason);
    assert.ok(action.pasteReason);
  };
  plans.rows.push({ ...old, id: "another" });
  disabled();
  plans.rows.pop();
  plans.rows.push({ ...old, location: { plate: "Other", well: "D2" } });
  disabled();
  plans.rows.pop();
  plans.rows[0] = { ...old, id: "second" };
  disabled();
  plans.rows[0] = { ...old, specimen_id: "lost" };
  disabled();
  plans.rows[0] = old;
  plans.controlChannels = new Map([[old.id, ["channel"]]]);
  disabled();
  plans.controlChannels.clear();
  nodes[0].control = { kind: "ordinary", source_id: "first" };
  disabled();
  nodes[0].control = null;
  plans.rows[0] = { ...old, location: { plate: "I", well: "A1" } };
  assert.ok(choose(["A1"], copy).copyReason);
  assert.ok(choose(["A1"], copy).pasteReason);
});

test("new plates reserve archived keys and all active IDs without renaming existing mappings", () => {
  const source = {plate:"Synthetic",id:38,name:"Pilot",type:"rack24v" as const};
  const saved = [source,{plate:"Synthetic 2",id:1,name:"Archived"}];
  const keys = ["Synthetic","Synthetic 3","8","Test"];
  const before = structuredClone({keys,saved});
  const draft = newPlateDraft(source,384,keys,saved);
  assert.equal(draft.plate,"Synthetic 4");
  assert.equal(draft.type,"rack24v");
  assert.equal(draft.name,"Pilot");
  assert.equal(draft.id,4);
  for (const id of ["1","2","3","8","38"])
    assert.match(newPlateRecords(draft,saved,id,"Pilot",["B1"],en).reason,/already in use/);
  for (const id of ["-3","0","2e1","1.2","","9007199254740992"])
    assert.match(newPlateRecords(draft,saved,id,"",["A1"],en).reason,/positive whole number/);
  assert.match(newPlateRecords(draft,saved,"51","界".repeat(54),["B1"],en).reason,/160 bytes/);
  assert.match(newPlateRecords(draft,saved,"51","",["A1","A5"],en).reason,/outside/);
  const added = newPlateRecords(draft,saved,"51","Pilot",["A1","F4"],en);
  assert.deepEqual(added.records,[...saved,{plate:"Synthetic 3",id:2,name:"Synthetic 3"},
    {plate:"8",id:8,name:""},{plate:"Test",id:3,name:"Test"},
    {plate:"Synthetic 4",id:51,name:"Pilot",type:"rack24v"}]);
  assert.deepEqual({keys,saved},before);
});

test("a legacy source with a maximum-length key can create a blank-name plate with a fitting layout", () => {
  const plate = "板".repeat(53)+"X";
  const source = {plate,id:1,name:plate};
  const draft = newPlateDraft(source,384,[plate,"Plate 2"],[]);
  assert.equal(draft.plate,"Plate 3");
  assert.equal(draft.id,3);
  const result = newPlateRecords(draft,[],"3","",["P24"],en);
  assert.deepEqual(result.records?.at(-1),{plate:"Plate 3",id:3,name:"",type:384});
  assert.deepEqual(result.records?.[0],source);
});

test("empty target paste verifies copied IDs, order and source analyses before planning", async () => {
  const wells = ["A1", "A2"].map((well, i) => ({ sample_id: "s" + i, well, plate: "P" }));
  const copied = wells.map(({ sample_id }) => ({
    sample_id, template: { version: 1, plots: [{ name: sample_id }] },
  })) as unknown as import("../src/plate-preview").PlateSource[];
  await verifyPlateSources(wells, copied, async () => structuredClone(copied));
  await assert.rejects(verifyPlateSources(wells, [...copied].reverse(), async () => copied), /selection changed/);
  await assert.rejects(verifyPlateSources(wells, copied, async () => copied.slice(0, 1)), /selection changed/);
  const changed = structuredClone(copied);
  changed[0].template.plots[0].name = "Edited";
  await assert.rejects(verifyPlateSources(wells, copied, async () => changed), /analysis changed/);
});
