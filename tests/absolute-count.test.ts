import assert from "node:assert/strict";
import test from "node:test";
import { absoluteCount, type AbsoluteSetting } from "../src/absolute-count.ts";
import { fieldCells, stainIndex, type BatchSample, type Measurement } from "../src/batch-data.ts";
import { fieldId, type ChannelField } from "../src/batch-statistics.ts";
import {
  absoluteLayouts,
  countDraft,
  defaultInput,
  effectiveRow,
  nextVisibility,
  readAbsolute,
  specimenSamples,
} from "../src/absolute-settings.ts";
import { archivePlots, restorePlots } from "../src/plot-archive.ts";
import { tableKey } from "../src/style-archive.ts";
import type { Sample, Workspace } from "../src/types";

const input: AbsoluteSetting = { dilution: 2, volume: 50, unit: "uL" };
test("Absolute count requires a measured volume, dilution and a finite result", () => {
  assert.equal(absoluteCount(250, input), 10);
  assert.equal(absoluteCount(0, input), 0);
  assert.equal(absoluteCount(250, { ...input, unit: "mL" }), 10000);
  assert.equal(absoluteCount(250, { ...input, unit: "L" }), 10000000);
  assert.equal(absoluteCount(250), null);
  for (const count of [null, undefined, -2, NaN, Infinity]) assert.equal(absoluteCount(count, input), null);
  for (const v of [0, -1, NaN, Infinity]) {
    assert.equal(absoluteCount(1, { ...input, volume: v }), null);
    assert.equal(absoluteCount(1, { ...input, dilution: v }), null);
  }
  assert.equal(absoluteCount(1, { ...input, volume: Number.MIN_VALUE }), null);
});
const m = (mean: number, std: number): Measurement => ({
  parameter: "F",
  plot: "",
  axis: "",
  mean,
  std,
  reason: null,
});
test("Stain index uses the lower mean's standard deviation and never substitutes an absent gate", () => {
  assert.equal(stainIndex(m(3, 2), m(11, 4)), 2);
  assert.equal(stainIndex(m(11, 4), m(3, 2)), 2);
  assert.equal(stainIndex(m(3, 0), m(11, 4)), null);
  assert.equal(stainIndex(m(3, 2), m(3, 4)), null);
  assert.equal(stainIndex(m(3, 2), m(NaN, 4)), null);
  assert.equal(stainIndex(undefined, m(3, 2)), null);
});
test("Batch output uses one unit per column and requires unambiguous gate and channel matches", () => {
  const f: ChannelField = { metric: "stainIndex", parameter: "F", gate: "A", otherGate: "B" };
  const a: ChannelField = { metric: "absolute", parameter: "", gate: "A" };
  const s = {
    id: "x",
    absolute: { ...input, unit: "mL" },
    populations: [
      { id: "1", name: "A", count: 250, measurements: [m(3, 2)] },
      { id: "2", name: "B", count: 100, measurements: [m(11, 4)] },
    ],
  } as BatchSample;
  assert.deepEqual(fieldCells(s, [a, f]), { [fieldId(a)]: 10, [fieldId(f)]: 2 });
  assert.notEqual(fieldId(f), fieldId({ ...f, otherGate: "other" }));
  s.populations[0].measurements.push(m(2, 1));
  assert.equal(fieldCells(s, [f])[fieldId(f)], null);
  s.populations.push(s.populations[0]);
  assert.equal(fieldCells(s, [a])[fieldId(a)], null);
});
const samples = ["A", "B", "C", "D"].map((id) => ({
  id,
  events: 310,
  plots: [
    { id: "base", kind: "scatter", visible: true },
    { id: "other", kind: "histogram", visible: false },
    { id: "spectrum", kind: "spectrum", visible: true },
  ],
})) as Sample[];
const experiment = {
  samples,
  experiment_hierarchy: {
    nodes: [
      { kind: "group", id: "group", name: "X", sample_ids: ["A", "C"] },
      { kind: "specimen", id: "s1", name: "X", sample_ids: ["A", "B", "D", "unloaded"] },
      { kind: "specimen", id: "s2", name: "X", sample_ids: ["D", "C"] },
    ],
  },
} as Workspace;

test("Absolute settings only follow unique specimen IDs and loaded sample membership", () => {
  assert.deepEqual(specimenSamples(experiment, "A"), samples.slice(0, 2));
  assert.deepEqual(specimenSamples(experiment, "C"), [samples[2]]);
  assert.deepEqual(specimenSamples(experiment, "D"), []);
  assert.deepEqual(specimenSamples(experiment, "unloaded"), []);
  assert.deepEqual(specimenSamples({ ...experiment, experiment_hierarchy: undefined }, "A"), []);
});

test("Dilution and unit copy without propagating volume or inventing an absolute count", () => {
  const measured = { volume: 25, dilution: 11, unit: "mL" } as const;
  const source = countDraft(measured);
  const absent = countDraft(defaultInput(input));
  const unmeasured = effectiveRow(absent, source, true);
  assert.deepEqual(unmeasured, { volume: "", dilution: "11", unit: "mL" });
  assert.deepEqual(readAbsolute(4600, unmeasured), { ...measured, volume: null });
  assert.deepEqual(effectiveRow(absent, source, false), absent);
  const target = effectiveRow(countDraft(input), source, true);
  assert.deepEqual(readAbsolute(310, target), { ...measured, volume: 50 });
  for (const value of ["0x11", "  ", "xyz", "1e900", "0", "-1", "NaN", "1,22"]) {
    assert.equal(readAbsolute(310, { ...target, volume: value }), undefined);
    assert.equal(readAbsolute(310, { ...absent, dilution: value }), undefined);
  }
  assert.equal(readAbsolute(310, { ...target, volume: "1.23e-3" })?.volume, 0.00123);
});

test("Absolute statistics visibility preserves other fields, overlay layouts and closed plots", () => {
  const key = tableKey("A", "base", false);
  const overlay = tableKey("A", "base", true);
  const sibling = tableKey("C", "other", true);
  const prior = new Map([
    [key, { open: true, fields: ["x.mean", "count", "parent"] }],
    [overlay, { open: false, fields: ["absolute"] }],
    [sibling, { open: true, fields: ["count"] }],
  ]);
  const defaults = ["count", "parent"];
  const scoped = specimenSamples(experiment, "A");
  assert.equal(nextVisibility.keep, "show");
  assert.equal(nextVisibility.show, "hide");
  assert.equal(nextVisibility.hide, "keep");
  assert.equal(absoluteLayouts(prior, scoped, defaults, "keep"), prior);
  const shown = absoluteLayouts(prior, scoped, defaults, "show");
  assert.deepEqual(shown.get(key), { open: true, fields: ["x.mean", "count", "absolute", "parent"] });
  assert.deepEqual(shown.get(overlay), prior.get(overlay));
  assert.deepEqual(shown.get(tableKey("B", "other", true)), {
    open: false,
    fields: ["count", "absolute", "parent"],
  });
  assert.equal(shown.size, 9);
  assert.equal(shown.has(tableKey("A", "spectrum", false)), false);
  const hidden = absoluteLayouts(shown, scoped, defaults, "hide");
  assert.deepEqual(hidden.get(key), prior.get(key));
  assert.deepEqual(hidden.get(overlay), { open: false, fields: ["count"] });
  assert.equal(hidden.get(sibling), prior.get(sibling));
  assert.deepEqual(defaults, ["count", "parent"]);
});

test("Absolute defaults without acquisition volume round-trip with measured rows, invalid rows rejected", () => {
  const missing = defaultInput({ dilution: 2.1, unit: "L" });
  const archived = archivePlots(experiment, undefined, new Map(), new Map(), (id) =>
    id === "A" ? missing : id === "B" ? input : undefined,
  );
  const restored = restorePlots(experiment, undefined, JSON.parse(JSON.stringify(archived)));
  assert.equal(restored.skipped, 0);
  assert.equal(restored.volumes.size, 2);
  assert.deepEqual(restored.volumes.get("A"), missing);
  assert.deepEqual(restored.volumes.get("B"), input);
  for (const patch of [
    { volume: 0 },
    { volume: "" },
    { volume: undefined },
    { unit: "bad" },
    { dilution: 0.1 },
    { dilution: "1" },
  ]) {
    const bad = restorePlots(experiment, undefined, {
      volumes: [{ sample: "A", value: { ...missing, ...patch } }],
    });
    assert.equal(bad.skipped, 1);
    assert.equal(bad.volumes.size, 0);
  }
});

test("Sample settings interpret a full 1:N ratio as the stored factor without copying volume", () => {
  for (const dilution of ["10", "1:10", " 1 ： 10 ", "1 ∶ 1e1"]) {
    const row = { dilution, volume: "50", unit: "mL" as const };
    assert.deepEqual(readAbsolute(32768, row), { volume: 50, dilution: 10, unit: "mL" });
    assert.deepEqual(readAbsolute(32768, { ...row, volume: "" }), { volume: null, dilution: 10, unit: "mL" });
  }
  for (const dilution of ["2:10", "1:0.5", "1:", "1:1:2", "1:1e999", "1:-5", "1:10\n1:3", "1:0xff"]) {
    assert.equal(readAbsolute(12, { volume: "1", dilution, unit: "L" }), undefined);
  }
  assert.equal(readAbsolute(12, { volume: "1:50", dilution: "1:3", unit: "uL" }), undefined);
});
