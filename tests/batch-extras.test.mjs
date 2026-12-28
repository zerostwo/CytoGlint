import test from "node:test";
import assert from "node:assert/strict";
import { liveSource, tableData, measure } from "../src/batch-data.ts";
import { populations, readPopulations, validatedResult, fieldId } from "../src/batch-statistics.ts";
import { rankId, rankOf, requestOptions } from "../src/batch-extras.ts";
import { defaults, heatSeries, mapPlate } from "../src/heat-map.ts";
import { loadSettings, saveSettings } from "../src/batch-settings.ts";
import { localViews } from "../src/batch-views.ts";

const samples = ["Ctrl", "Stim"].map((name, i) => ({
  name,
  id: name,
  gates: [],
  channels: [{ name: "X" }],
  events: 400 + i * 100,
  location: { well: "A" + (i + 1), plate: "1" },
}));
const workspace = {
  explicit_experiment_hierarchy: true,
  experiment_hierarchy: {
    nodes: [{ kind: "specimen", name: "Specimen", id: "s", sample_ids: ["Ctrl", "Stim"] }],
  },
};
const jobs = populations(samples);
const opts = requestOptions(["hpcv", "p75", "p88", "p17.5", "p88"]);
const response = (job, stats = {}) => ({
  sample_id: job.sample.id,
  gate_id: null,
  available: true,
  count: job.count,
  statistics: [
    {
      channel: "X",
      count: job.count,
      valid_count: job.count,
      hpcv: job === jobs[0] ? 3.25 : null,
      p75: 99,
      percentiles: [-5.25, 12.778],
      ...stats,
    },
  ],
});
const results = new Map(jobs.map((j) => [j.key, validatedResult(j, response(j), opts)]));
const l = (en) => en;
const source = liveSource(samples, workspace, results);
const field = (metric) => ({ metric, gate: "", parameter: "X" });
const fields = [field("p17.5"), field("hpcv")];
const formula = (expression) => ({
  id: "formula1",
  expression,
  name: "Total",
  format: "number",
  grouping: false,
  decimals: 1,
});
const settings = {
  type: "table",
  mode: "channels",
  ranks: opts.percentiles,
  fields,
  metric: "count",
  query: "",
  plate: "",
  gate: "",
  shown: ["p88", "hpcv", "formula1"],
  aliases: [{ id: "p88", name: "Upper" }],
  formulas: [formula("[p88]-[hpcv]")],
  excluded: [],
  only: false,
};
const heat = {
  type: "heat",
  layout: 6,
  labels: false,
  values: true,
  actual: false,
  plate: "1",
  index: 0,
  stats: [
    {
      ...defaults,
      metric: "p88",
      parameter: "X",
      fields,
      formula: formula("[value]+[" + fieldId(fields[1]) + "]"),
    },
  ],
};
const roundtrip = (data, scope = source) => loadSettings(saveSettings(scope, data), scope, data.type, l);

test("Custom rank keys preserve decimals and never conflate fixed quantiles with requested ranks", () => {
  for (const n of [0, 0.125, 1, 37.5, 99, 100]) assert.equal(rankOf(rankId(n)), n);
  for (const id of ["pNaN", "p101", "p-1", "p1", "p100.0", "p", "p2x", null])
    assert.equal(rankOf(id), undefined);
  assert.deepEqual(opts, { percentiles: [17.5, 88], hpcv: true });
  assert.deepEqual(requestOptions(["p05", "p25", "p75", "p95"]), { percentiles: [], hpcv: false });
  assert.equal(measure(source.samples[0], "", "p17.5", "X"), -5.25);
  assert.equal(measure(source.samples[0], "", "p88", "X"), 12.778);
  assert.equal(measure(source.samples[0], "", "p75", "X"), 99);
  assert.equal(measure(source.samples[0], "", "p20", "X"), null);
});
test("Additional statistics are bound to the request; stale, missing or malformed responses stay unavailable", async () => {
  const j = jobs[0];
  for (const stats of [
    { hpcv: undefined },
    { hpcv: NaN },
    { percentiles: [1] },
    { percentiles: [null, Infinity] },
    { percentiles: null },
  ])
    assert.equal(validatedResult(j, response(j, stats), opts).status, "stale");
  assert.equal(
    validatedResult(j, response(j, { hpcv: null, percentiles: [null, null] }), opts).status,
    "ready",
  );
  let current = true;
  const cancelled = await readPopulations(
    jobs,
    async (id, gate, ranks, hpcv) => {
      assert.deepEqual([id, gate, ranks, hpcv], ["Ctrl", null, [17.5, 88], true]);
      current = false;
      return response(j);
    },
    () => current,
    () => assert.fail("late response"),
    opts,
  );
  assert.equal(cancelled, undefined);
});
test("HPCV remains a percentage, absent peaks stay blank in formula, specimen and heat views", () => {
  const tab = tableData(
    { source, l, fields, ranks: opts.percentiles },
    "channels",
    "count",
    settings.formulas,
  );
  const [a, b] = tab.rows.map((r) => r.cells);
  assert.equal(a.hpcv, 3.25);
  assert.equal(a.formula1, 12.778 - 3.25);
  assert.equal(b.formula1, null);
  assert.equal(a[fieldId(fields[0])], -5.25);
  const fx = heatSeries(mapPlate(source.samples, "1", 6), heat.stats[0]);
  assert.deepEqual(fx.values.slice(0, 2), [12.778 + 3.25, null]);
  const specimenFields = fields.map((f) => ({ ...f, sampleName: "" }));
  const specimen = tableData({ source, l, fields: specimenFields }, "specimens", "count").rows[0].cells;
  assert.equal(specimen[fieldId(specimenFields[1])], null);
  assert.equal(specimen[fieldId(specimenFields[0])], -5.25);
});
test("Specimen All requires matching absolute-count units; selecting one named sample still works", () => {
  const f = { metric: "absolute", sampleName: "", gate: "", parameter: "" };
  const read = (unit, name = "") => {
    const source = liveSource(samples, workspace, results, false, [], (id) => ({
      unit: id === "Ctrl" ? "uL" : unit,
      volume: 100,
      dilution: 1,
    }));
    const field = { ...f, sampleName: name };
    return tableData({ source, l, fields: [field] }, "specimens", "count").rows[0].cells[fieldId(field)];
  };
  assert.equal(read("uL"), 4.5);
  assert.equal(read("mL"), null);
  assert.equal(read("L", "Stim"), 5);
});
test("Table and heat JSON and named views preserve rank options, aliases and formulas without numerical data", async () => {
  for (const config of [settings, heat]) {
    assert.deepEqual(roundtrip(config), config);
    const session = {};
    const store = await localViews(source, config.type, session, undefined, l);
    await store.commit([{ name: "Test", settings: config }]);
    const restored = await localViews(source, config.type, session, undefined, l);
    assert.deepEqual(restored.validate(restored.views[0]), config);
    assert(!JSON.stringify(restored.views).includes("12.778"));
    assert.throws(() => roundtrip(config, { ...source, saved: true }));
  }
  for (const diff of [
    { ranks: [17.5, 88, 88] },
    { ranks: [25, 88] },
    { ranks: [101, 88] },
    { ranks: Array.from({ length: 17 }, (_, i) => i + 30) },
    { aliases: [{ id: "unknown", name: "alias" }] },
    { aliases: [{ id: "p88", name: "HPCV %" }] },
    { fields: [field("p999")] },
  ])
    assert.throws(() => roundtrip({ ...settings, ...diff }));
  assert.throws(() => roundtrip({ ...heat, stats: [{ ...heat.stats[0], metric: "p7" }] }));
});
