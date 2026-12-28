import assert from "node:assert/strict";
import test from "node:test";
import type { Workspace } from "../src/types";
import type { PlateSource, PlateRow } from "../src/plate-preview";
import type { PlatePlans } from "../src/plate-plans";
import type { SpecimenPreview } from "../src/specimen-template";
import {
  platePayload,
  checkedPlateRows,
  plannedReplacement,
  plannedChanges,
  importedPlatePlan,
  importedPlateRows,
} from "../src/plate-preview.ts";

function sampleData() {
  const samples = ["A1", "A2", "B1", "B2", "B3", "B4", "B5"].map((well, i) => ({
    id: "s" + i,
    name: well,
    location: { plate: i < 2 ? "Start" : "Target", well },
    plots: [{}],
    gates: [],
  }));
  const wells = samples.map((s) => ({ ...s.location, sample_id: s.id }));
  const workspace = { samples } as unknown as Workspace;
  const sources = wells.slice(0, 2).map((w, i) => ({
    sample_id: w.sample_id,
    template: { plots: Array(i + 2).fill({}), gates: Array(i + 1).fill({}) },
  })) as PlateSource[];
  const sourceWells = wells.slice(0, 2),
    targets = wells.slice(2);
  const plan = platePayload(workspace, sources, sourceWells, targets);
  const rows: PlateRow[] = targets.map((t, i) => ({
    source_id: "s" + (i % 2),
    sample_id: t.sample_id,
    plots_before: 1,
    gates_before: 0,
    plots_after: 2 + (i % 2),
    gates_after: 1 + (i % 2),
    plot_count: 2 + (i % 2),
    gate_count: 1 + (i % 2),
    label_mismatches: [],
    gain_changes: [],
    keyword_changes: [],
  }));
  return { workspace, sources, sourceWells, targets, plan, rows };
}
test("template order is frozen across plates and a partial final cycle", () => {
  const { workspace, plan, rows } = sampleData();
  assert.deepEqual(plan.targets, ["s2", "s3", "s4", "s5", "s6"]);
  assert.deepEqual(
    checkedPlateRows(workspace, plan, { rows }).map((v) => v.source_id),
    ["s0", "s1", "s0", "s1", "s0"],
  );
  rows[1].gain_changes = [{ channel: "A", before: 1, after: 1.5 }];
  rows[2].label_mismatches = [{ channel: "A", source_label: "A0", target_label: "A2" }];
  assert.deepEqual(checkedPlateRows(workspace, plan, { rows }), rows);
});
test("block overlap, empty selections and moved, repeated or missing wells", () => {
  const { workspace, sources, sourceWells, targets } = sampleData();
  for (const bad of [
    [],
    [targets[0], ...targets],
    sourceWells,
    [{ ...targets[0], well: "C3" }],
    [{ ...targets[1], sample_id: "other" }],
  ]) {
    assert.throws(() => platePayload(workspace, sources, sourceWells, bad));
  }
  assert.throws(() => platePayload(workspace, sources, [...sourceWells].reverse(), targets));
  assert.throws(() => platePayload(workspace, sources, [sourceWells[0]], targets));
  workspace.samples[1].location!.plate = "Moved";
  assert.throws(() => platePayload(workspace, sources, sourceWells, targets));
});
test("reject stale IDs or counts and malformed or unexpected changes in the final row", () => {
  const { workspace, plan, rows } = sampleData();
  for (const invalid of [rows.slice(0, -1), [...rows].reverse(), [...rows, rows[0]]]) {
    assert.throws(() => checkedPlateRows(workspace, plan, { rows: invalid }));
  }
  for (const patch of [
    { source_id: "s1" },
    { sample_id: "s3" },
    { plots_after: 4 },
    { gates_before: 1 },
    { plots_before: 2 },
    { gate_count: 0 },
    { plot_count: 3 },
    { gates_after: 0 },
    { keyword_changes: [{ key: "k", after: "v" }] },
    { label_mismatches: [null] },
    { gain_changes: [{ channel: "A", after: NaN, before: 1 }] },
  ]) {
    const next = structuredClone(rows);
    Object.assign(next.at(-1)!, patch);
    assert.throws(() => checkedPlateRows(workspace, plan, { rows: next }));
  }
});

test("replace pending analyses as one ordered roster, preserving every other field and the prior snapshot", () => {
  const { workspace, sources, sourceWells, targets } = sampleData();
  for (const source of sources) source.template.labels = ["A"];
  const plans: PlatePlans = {
    rows: ["D3", "D5", "D6", "D1", "D4", "D2"].map((well) => ({
      id: "pending-" + well,
      location: { plate: "Plan", well },
      name: well,
      specimen_name: "Batch",
      note: "note" + well,
      keywords: { keep: well },
      template: well === "D1" ? sources[1].template : undefined,
    })),
    replace() {
      assert.fail("preview must not write");
    },
  };
  const existing = structuredClone(plans.rows);
  const wells = plans.rows
    .filter((r) => r.name !== "D6")
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((planned) => ({ ...planned.location, planned, sample_id: planned.id }));
  const plan = platePayload(workspace, sources, sourceWells, wells, plans);
  const { next, rows } = plannedReplacement(plans, plan, wells);
  assert.deepEqual(
    rows.map((row) => row.source_id),
    ["s0", "s1", "s0", "s1", "s0"],
  );
  assert.deepEqual(
    rows.map((row) => row.plots_before),
    [3, 0, 0, 0, 0],
  );
  assert.equal(next[2], plans.rows[2]);
  assert.deepEqual(plans.rows, existing);
  assert.deepEqual(
    next.map(({ template, ...other }) => other),
    existing.map(({ template, ...other }) => other),
  );
  assert.deepEqual(
    next.map((row) => row.template?.plots.length),
    [2, 2, undefined, 2, 3, 3],
  );
  assert.throws(() => platePayload(workspace, sources, sourceWells, [...wells, targets[0]], plans));
  const stale = { ...plans, rows: plans.rows.map((r) => ({ ...r })) };
  assert.throws(() => platePayload(workspace, sources, sourceWells, wells, stale));
  assert.throws(() => plannedReplacement(stale, plan, wells));
  plans.rows[0].specimen_name = "Different";
  assert.throws(() => plannedReplacement(plans, plan, wells));
});

test("the portable template transaction receives only loaded target IDs and checked replacement previews", () => {
  const { workspace, plan, rows } = sampleData();
  const payload = importedPlatePlan(plan);
  assert.deepEqual(
    payload.rows.map((row) => row.sample_id),
    plan.targets,
  );
  assert.deepEqual(
    payload.rows.map((row) => row.template.plots.length),
    [2, 3, 2, 3, 2],
  );
  assert.ok(payload.rows.every((r) => r.mode === "replace" && !r.keyword_names));
  const data: SpecimenPreview = { rows: rows.map(({ source_id, ...r }) => ({ ...r, mode: "replace" })) };
  assert.deepEqual(
    importedPlateRows(workspace, plan, data).map((r) => r.source_id),
    ["s0", "s1", "s0", "s1", "s0"],
  );
  data.rows[0].mode = "append";
  assert.throws(() => importedPlateRows(workspace, plan, data));
  data.rows[0].mode = "replace";
  data.rows.reverse();
  assert.throws(() => importedPlateRows(workspace, plan, data));
});

test("compare planned gains and markers by name, distinguish removal from an explicit unity gain", () => {
  const previous = {
    channels: ["FSC", "SSC", "Old"], labels: ["A", "B", "C"], post_gain: [3, 4, 5],
  } as PlateSource["template"];
  const next = {
    channels: ["SSC", "FSC", "Added"], labels: ["B", "New", ""], post_gain: [4, 1, 2],
  } as PlateSource["template"];
  const delta = plannedChanges(previous, next);
  assert.deepEqual(delta.label_mismatches, [{ channel: "FSC", source_label: "New", target_label: "A" }]);
  assert.deepEqual(delta.planned_channels, [{ channel: "Old", added: false }, { channel: "Added", added: true }]);
  assert.deepEqual(delta.planned_gains, [
    { channel: "FSC", before: 3, after: 1 },
    { channel: "Old", before: 5, after: undefined },
    { channel: "Added", before: undefined, after: 2 },
  ]);
  assert.deepEqual(plannedChanges(next, next).planned_gains, []);
  const clear = plannedChanges(next, { ...next, version: 1, post_gain: undefined, keywords: undefined });
  assert.equal(clear.planned_gains.length, 3);
  assert.ok(clear.planned_gains.every(change => change.after === undefined));
});
