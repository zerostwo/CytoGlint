import test from "node:test";
import assert from "node:assert/strict";
import { savedSource, liveSource, delimited, sorted, measure, relative } from "../src/batch-data.ts";
import { heatSeries, mapPlate, defaults } from "../src/heat-map.ts";

const gate = (id, name, inGate, parentId = null, extra = {}) => ({
  id,
  name,
  parentId,
  stat: { total: 100, inGate, expired: false, ...extra },
});
const plot = {
  name: "Plot1",
  gateId: 1,
  x: { name: "A" },
  y: { name: "B" },
  savedStats: { median_x: 0, mean_y: 5.25 },
  inGate: 40,
};
const tube = {
  id: "1",
  name: "=formula",
  spec: { plate: "1" },
  well: "B2",
  events: 100,
  gates: [
    gate(1, "P1", 40),
    gate(2, "P2", 0, 1),
    gate(3, "P3", 0, 2),
    gate(4, "P4", 56, null, { expired: true }),
    gate(5, "P5", 20, null, { calculating: true }),
    gate(6, "P6", 4, null, { total: 59 }),
    gate(7, "P7", 20),
    gate(8, "P7", 21),
  ],
  plots: [plot],
};
const s = savedSource({ samples: [tube], name: "test", sha: "test" }).samples[0];

test("Saved counts, zero numerators, missing denominators, and distinct source IDs", () => {
  assert.equal(measure(s, "P1", "count"), 40);
  assert.equal(measure(s, "P1", "total"), 40);
  assert.equal(measure(s, "P2", "parent"), 0);
  assert.equal(measure(s, "P3", "parent"), null);
  assert.equal(measure(s, "P3", "grandparent"), 0);
  for (const g of ["P4", "P5", "P6", "P7", "P8", "p1"]) assert.equal(measure(s, g, "count"), null);
  assert.equal(relative(s, s.populations[2]).parentCount, 40);
});
test("A saved channel statistic requires the exact plot and population", () => {
  assert.equal(measure(s, "P1", "median", "A · Plot1 · X"), 0);
  assert.equal(measure(s, "P1", "mean", "B · Plot1 · Y"), 5.25);
  assert.equal(measure(s, "P1", "mean", "A · Plot1 · X"), null);
  assert.equal(measure(s, "P2", "mean", "B · Plot1 · Y"), null);
  const wrong = savedSource({ samples: [{ ...tube, plots: [{ ...plot, inGate: 2 }] }] }).samples[0];
  assert.equal(measure(wrong, "P1", "mean", "B · Plot1 · Y"), null);
});
test("Live measurements appear only at their true sample and population, unavailable gates stay blank", () => {
  const a = {
    id: "a",
    events: 10,
    gates: [
      { id: "g1", name: "P1", count: 4 },
      { id: "g2", name: "P2", count: 0, available: false },
    ],
    active_plot_id: "p",
    plots: [{ id: "p", population_gate_id: "g1" }],
  };
  const [first, second] = liveSource([a, { ...a, id: "b" }], {
    active_id: "a",
    selected_gate: null,
    statistics: [{ channel: "A", valid_count: 4, mean: -4.7 }],
  }).samples;
  assert.equal(measure(first, "P1", "mean", "A"), -4.7);
  assert.equal(measure(first, "", "mean", "A"), null);
  assert.equal(measure(second, "P1", "mean", "A"), null);
  assert.equal(measure(first, "P2", "count"), null);
});
test("Heat never infers wells, fills conflicts or counts missing values as zero", () => {
  const other = { ...s, events: 0, id: "2", well: "A1" };
  const a = mapPlate([s, other, { ...other, plate: "another" }], "1", 96);
  const b = heatSeries(a, defaults);
  assert.equal(b.low, 0);
  assert.equal(b.high, 100);
  assert.equal(b.values[1], null);
  assert.notEqual(b.paint(0).fill, b.paint(null).fill);
  assert.equal(heatSeries(mapPlate([s, s], "1", 96), defaults).valid, 0);
  assert.equal(heatSeries(mapPlate([s], "1", 96), defaults).low, 100);
  assert.equal(heatSeries(mapPlate([{ ...s, plate: "" }], "", 96), defaults).valid, 0);
  assert.equal(mapPlate([{ ...s, well: "H12" }], "1", 24).outside, 1);
  assert.equal(heatSeries(a, { ...defaults, mode: "manual", low: "10", high: "2" }).invalid, true);
  const t = heatSeries(a, { ...defaults, mode: "threshold", threshold: "40" });
  assert.notEqual(t.paint(40).fill, t.paint(39).fill);
  assert.equal(t.paint(40).fill, t.paint(60).fill);
});
test("Exports preserve text, raw precision, zeros, blanks and neutralize formulas", () => {
  assert.equal(
    delimited([["=x", -1.2345678901234, 0, null, NaN]], ","),
    '\uFEFF"\'=x",-1.2345678901234,0,,\r\n',
  );
  assert.equal(delimited([["tt\n-xx", "+f", 0, null]], "\t"), "tt -xx\t'+f\t0\t\r\n");
  assert.deepEqual(
    sorted([null, 1, 10, 2], (n) => n, -1),
    [10, 2, 1, null],
  );
});

import { tableData } from "../src/batch-data.ts";
import { loadSettings, saveSettings } from "../src/batch-settings.ts";
const source = { id: "NCF · fixture", saved: true, samples: [s] };
const l = (en) => en;
test("Population, gate-column and channel views preserve identities with replicated names", () => {
  const args = { source, l };
  const { rows, columns } = tableData(args, "rows", "count");
  assert.equal(rows.length, tube.gates.length + 1);
  assert.equal(new Set(rows.map((r) => r.id)).size, rows.length);
  assert.ok(columns.find((c) => c.id === "parentCount"));
  assert.equal(rows[3].cells.percentParent, null);
  assert.equal(rows[1].cells.percentTotal, 40);
  assert.equal(rows[4].cells.count, null);
  const gates = tableData(args, "gates", "count");
  assert.equal(gates.rows.length, 1);
  assert.equal(gates.rows[0].cells["gate:P1"], 40);
  assert.equal(gates.rows[0].cells["gate:P7"], null);
  const channels = tableData(args, "channels", "count");
  assert.deepEqual(
    channels.rows.map((r) => [r.cells.axis, r.cells.parameter, r.cells.median]),
    [
      ["X", "A", 0],
      ["Y", "B", null],
    ],
  );
});
test("A table preset restores filters, row choice, sort, column order but no statistical values", () => {
  const prefs = {
    type: "table",
    mode: "rows",
    metric: "count",
    query: "text",
    plate: "1",
    gate: "#P1",
    shown: ["count", "sample"],
    sort: { id: "count", dir: -1 },
    excluded: ['["1","2"]'],
    only: true,
  };
  const raw = saveSettings(source, prefs);
  assert.equal(raw.includes("measurements"), false);
  assert.deepEqual(loadSettings(raw, source, "table", l), prefs);
  assert.throws(() => loadSettings(raw, source, "heat", l));
  assert.throws(() => loadSettings(raw, { ...source, id: "workspace" }, "table", l));
  assert.throws(() => loadSettings(raw, { ...source, samples: [{ ...s, well: "B5" }] }, "table", l));
  for (const diff of [
    { mode: "bad" },
    { shown: [] },
    { shown: ["other"] },
    { excluded: ["missing"] },
    { gate: "#bad" },
    { sort: { id: "count", dir: 0 } },
  ])
    assert.throws(() => loadSettings(saveSettings(source, { ...prefs, ...diff }), source, "table", l));
});
test("Heat settings round-trip independently and reject unusable scales, unknown columns and bad layouts", () => {
  const prefs = {
    type: "heat",
    plate: "1",
    stats: [
      defaults,
      {
        ...defaults,
        metric: "median",
        gate: "P1",
        parameter: "A · Plot1 · X",
        mode: "threshold",
        threshold: "-4.2",
        palette: "split",
      },
    ],
    layout: 96,
    index: 1,
    labels: true,
    values: false,
    actual: true,
  };
  assert.deepEqual(loadSettings(saveSettings(source, prefs), source, "heat", l), prefs);
  const bad = (diff) =>
    assert.throws(() => loadSettings(saveSettings(source, { ...prefs, ...diff }), source, "heat", l));
  for (const diff of [{ layout: 99 }, { plate: "Z" }, { index: 4 }, { stats: Array(5).fill(defaults) }])
    bad(diff);
  for (const diff of [
    { threshold: "NaN" },
    { mode: "manual", low: "70", high: "9" },
    { gate: "absent" },
    { parameter: "missing" },
    { palette: "__proto__" },
  ])
    bad({ stats: [defaults, { ...prefs.stats[1], ...diff }] });
  assert.throws(() => loadSettings("not JSON", source, "heat", l));
});

import { compileExpression, compileFormulas, formulaText, reference } from "../src/batch-formula.ts";
const derived = {
  id: "formula1",
  name: "Fraction",
  expression: "[count]/[events]",
  format: "percent",
  grouping: false,
  decimals: 2,
};
test("Formula expressions have bounded arithmetic, clear precedence and escaped column identifiers", () => {
  const key = "gate:A] / B\\C";
  const allowed = new Set(["x", "y", key]);
  const evalAt = (expr, values = { x: 4, y: 3 }) => compileExpression(expr, allowed)(values);
  assert.equal(evalAt("=[x] + [y] * -2.5e+1"), -71);
  assert.equal(evalAt("-([x] + [y]) * -.5 / 2"), 1.75);
  assert.equal(evalAt("[x]-[y]-1"), 0);
  assert.equal(evalAt("−[x] × 2 ÷ 4 − [y]"), -5);
  assert.equal(evalAt("[x] / [y] / 4"), 1 / 3);
  assert.equal(evalAt(reference(key), { [key]: 42 }), 42);
  for (const expr of [
    "[x].name",
    "x",
    "[x]; 3",
    "[x][y]",
    "[x] + 1e999",
    "[unknown]",
    "[]",
    "[x[",
    "3+2",
    "1+([x]",
    "([x]))",
    "[x] + Math.abs(3)",
    "[constructor]",
    "[__proto__]",
    "[x]**2",
    "[x] +",
    "(".repeat(50) + "[x]" + ")".repeat(50),
    "[x]".repeat(1024),
  ]) {
    assert.throws(() => evalAt(expr), Error, expr);
  }
});
test("Missing values, zero denominators, and numeric overflow never produce measured zeros", () => {
  const read = compileExpression("[x] / ([y] - 2)", new Set(["x", "y"]));
  for (const values of [
    { x: -1, y: 2 },
    { x: 5 },
    { x: 1, y: null },
    { x: null, y: 3 },
    { x: "0", y: 4 },
    { x: NaN, y: 2 },
    { x: Infinity, y: 4 },
  ]) {
    assert.equal(read(values), null);
  }
  assert.equal(read({ x: 0, y: 3 }), 0);
  assert.equal(compileExpression("[x]*1e308", new Set(["x"]))({ x: 100 }), null);
});
test("Formula columns read selected statistics, retain units and reject invalid dependencies", () => {
  const chained = {
    ...derived,
    id: "formula2",
    name: "Contrast",
    expression: "([formula1] - 10) / 3",
    format: "number",
    grouping: true,
  };
  const defs = [derived, chained];
  const { rows, columns } = tableData({ source, l }, "rows", "count", defs);
  assert.equal(columns.at(-2).name, "Fraction (%)");
  assert.equal(rows[1].cells.formula1, 40);
  assert.equal(rows[1].cells.formula2, 10);
  assert.equal(rows[4].cells.formula2, null);
  assert.equal(formulaText(40, derived), "40.00%");
  assert.equal(formulaText(1234.5, chained), "1,234.50");
  assert.equal(
    tableData({ source, l }, "channels", "count", [{ ...derived, expression: "[median]+[events]" }]).rows[0]
      .cells.formula1,
    10000,
  );
  assert.equal(
    tableData({ source, l }, "gates", "count", [{ ...derived, format: "text", expression: "[gate:P1]*2" }])
      .rows[0].cells.formula1,
    "80",
  );
  for (const bad of [
    [chained, derived],
    [derived, derived],
    [{ ...derived, format: "text" }, chained],
    [{ ...derived, expression: "[formula1]" }],
    [{ ...derived, id: "__proto__" }],
  ]) {
    assert.throws(() => tableData({ source, l }, "rows", "count", bad));
  }
  assert.throws(() => compileFormulas(Array(100).fill(derived), []));
});
test("Formula settings round-trip without results, including colored, derived heat-map values", () => {
  const table = {
    type: "table",
    mode: "rows",
    metric: "count",
    query: "",
    plate: "1",
    gate: "",
    shown: ["formula1"],
    formulas: [derived],
    only: false,
    excluded: [],
  };
  assert.deepEqual(loadSettings(saveSettings(source, table), source, "table", l), table);
  for (const bad of [
    { expression: "[count] + [unavailable]" },
    { format: "html" },
    { decimals: 1000 },
    { expression: "() => 42" },
    { expression: "[sample] + 1" },
  ])
    assert.throws(() =>
      loadSettings(
        saveSettings(source, { ...table, formulas: [{ ...derived, ...bad }] }),
        source,
        "table",
        l,
      ),
    );
  const heat = {
    type: "heat",
    plate: "1",
    stats: [{ ...defaults, formula: { ...derived, expression: "[gate:P1] / [value]" } }],
    layout: 96,
    index: 0,
    labels: true,
    values: true,
    actual: false,
  };
  const cfg = loadSettings(saveSettings(source, heat), source, "heat", l);
  assert.deepEqual(cfg, heat);
  const plot = heatSeries(mapPlate([s], "1", 96), cfg.stats[0]);
  assert.equal(plot.valid, 1);
  assert.equal(plot.values[13], 40);
  assert.equal(plot.values[0], null);
  assert.equal(heatSeries(mapPlate([s, s], "1", 96), cfg.stats[0]).valid, 0);
  assert.throws(() =>
    loadSettings(
      saveSettings(source, { ...heat, stats: [{ ...defaults, formula: derived }] }),
      source,
      "heat",
      l,
    ),
  );
});

import {
  populations,
  readPopulations,
  validatedResult,
  fieldId,
  channelMetrics,
} from "../src/batch-statistics.ts";
const currentSamples = ["A1", "A2"].map((well, i) => ({
  id: "s" + i,
  name: "sample" + i,
  location: { plate: "Live", well },
  events: 100,
  gates: [
    { id: "g" + i, name: "P1", count: 5 + i },
    { id: "x" + i, name: "Hidden", available: false, count: 10 },
  ],
  channels: [{ name: "A" }, { name: "B" }],
}));
const jobs = populations(currentSamples);
function answer(job) {
  const { sample, gate, count } = job;
  const x = (sample.id === "s1" ? 20 : 10) + (gate ? 1 : 0);
  return {
    sample_id: sample.id,
    gate_id: gate?.id ?? null,
    count,
    available: true,
    statistics: [
      {
        channel: "A",
        count,
        valid_count: count - 1,
        mean: x,
        median: x - 1,
        sd: 4,
        cv: 0.34,
        robust_cv: 0.28,
        robust_sd: 1.9,
        p05: 1,
        p25: 2,
        p75: 6,
        p95: 12,
        min: -2,
        max: 40,
        geometric_mean: null,
      },
      { channel: "B", count, valid_count: count, mean: 3, median: 2 },
    ],
  };
}
const current = liveSource(
  currentSamples,
  undefined,
  new Map(jobs.map((j) => [j.key, validatedResult(j, answer(j))])),
);
const fields = [
  { gate: "P1", metric: "mean", parameter: "A" },
  { gate: "", metric: "median", parameter: "B" },
];
const expression = fields.map((f) => reference(fieldId(f))).join("/");
const formula = { ...derived, format: "number", name: "Ratio", expression };

test("Current batch reads all loaded samples and scopes in order, ignores late replies and isolates errors", async () => {
  assert.equal(jobs.length, 4);
  const seen = [];
  let active = false;
  const results = await readPopulations(
    jobs,
    async (id, g) => {
      assert.equal(active, false);
      active = true;
      await Promise.resolve();
      active = false;
      const j = jobs[seen.length];
      seen.push([id, g]);
      if (id === "s0" && g) throw Error("timeout");
      if (id === "s1" && !g) return { ...answer(j), gate_id: "wrong" };
      return answer(j);
    },
    () => true,
    () => {},
  );
  assert.deepEqual(seen, [
    ["s0", null],
    ["s0", "g0"],
    ["s1", null],
    ["s1", "g1"],
  ]);
  assert.deepEqual(
    [...results.values()].map((v) => v.status),
    ["ready", "failed", "stale", "ready"],
  );
  const pending = liveSource(
    currentSamples,
    { active_id: "s0", statistics: [{ channel: "A", mean: 985 }] },
    results,
  );
  assert.equal(measure(pending.samples[0], "P1", "mean", "A"), null);
  assert.equal(measure(pending.samples[1], "", "mean", "A"), null);
  assert.equal(measure(pending.samples[1], "P1", "mean", "A"), 21);
  assert.equal(measure(pending.samples[0], "Hidden", "mean", "A"), null);
  const rows = tableData({ source: pending, l }, "channels", "count").rows;
  assert.deepEqual(
    rows.filter((r) => r.cells.parameter === "A").map((r) => r.cells.reason),
    [null, "Failed", "Unavailable", "Stale result", null, "Unavailable"],
  );
  let calls = 0,
    updates = 0;
  assert.equal(
    await readPopulations(
      jobs,
      async () => {
        calls++;
        return answer(jobs[0]);
      },
      () => !calls,
      () => updates++,
    ),
    undefined,
  );
  assert.equal(calls, 1);
  assert.equal(updates, 0);
});
test("A stale scope, channel mismatch, wrong count or invalid finite count cannot be accepted", () => {
  const job = jobs[0],
    r = answer(job);
  for (const patch of [
    { sample_id: "wrong" },
    { gate_id: "" },
    { count: 1 },
    { statistics: [] },
    { statistics: [...r.statistics].reverse() },
    ...[{ count: 1 }, { valid_count: 101 }, { valid_count: -1 }, { valid_count: null }].map((x) => ({
      statistics: [{ ...r.statistics[0], ...x }, r.statistics[1]],
    })),
  ])
    assert.equal(validatedResult(job, { ...r, ...patch }).status, "stale");
  assert.equal(validatedResult(job, { ...r, available: false, count: null }).status, "unavailable");
  const empty = {
    ...r,
    statistics: [
      { ...r.statistics[0], valid_count: 0 },
      { channel: "B", available: false },
    ],
  };
  const src = liveSource(currentSamples, undefined, new Map([[job.key, validatedResult(job, empty)]]));
  assert.equal(measure(src.samples[0], "", "mean", "A"), null);
  assert.equal(measure(src.samples[0], "", "valid_count", "A"), 0);
  assert.equal(measure(src.samples[0], "", "median", "B"), null);
  assert.equal(measure(src.samples[0], "", "valid_count", "B"), null);
});
test("Cross-sample channel columns, raw finite counts, multiple statistics, sorting and derived heat cells agree", () => {
  const first = current.samples[0];
  assert.equal(measure(first, "P1", "valid_count", "A"), 4);
  assert.equal(measure(first, "P1", "robust_cv", "A"), 0.28);
  assert.equal(measure(first, "P1", "p95", "A"), 12);
  assert.equal(measure(first, "P1", "geomean", "A"), null);
  assert.equal(channelMetrics(true, l).length, 5);
  assert.equal(channelMetrics(false, l).length, 14);
  const table = tableData({ source: current, l, fields }, "gates", "count", [formula]);
  assert.deepEqual(
    table.rows.map((r) => r.cells.formula1),
    [5.5, 10.5],
  );
  assert.deepEqual(
    sorted(table.rows, (r) => r.cells[fieldId(fields[0])], -1).map((r) => r.id),
    ["s1", "s0"],
  );
  const heat = heatSeries(mapPlate(current.samples, "Live", 96), { ...defaults, fields, formula });
  assert.equal(heat.valid, 2);
  assert.deepEqual(heat.values.slice(0, 3), [5.5, 10.5, null]);
  const raw = heatSeries(mapPlate(current.samples, "Live", 96), {
    ...defaults,
    gate: "P1",
    metric: "robust_sd",
    parameter: "A",
  });
  assert.equal(raw.values[1], 1.9);
  const duplicate = { ...first, populations: [...first.populations, first.populations[1]] };
  assert.equal(heatSeries(mapPlate([duplicate], "Live", 96), { ...defaults, fields, formula }).valid, 0);
  assert.notEqual(
    fieldId({ ...fields[0], gate: "a:b", parameter: "x" }),
    fieldId({ ...fields[0], gate: "a", parameter: "b:x" }),
  );
});
test("Channel selection and formulas survive local settings with validation and no saved measurements", () => {
  const view = {
    type: "table",
    fields,
    formulas: [formula],
    mode: "channels",
    metric: "count",
    plate: "Live",
    query: "",
    gate: "#P1",
    parameter: "A",
    shown: ["parameter", fieldId(fields[1]), "formula1"],
    excluded: [],
    only: false,
    sort: { id: fieldId(fields[1]), dir: -1 },
  };
  const heat = {
    type: "heat",
    plate: "Live",
    stats: [{ ...defaults, fields, formula }],
    layout: 96,
    index: 0,
    labels: true,
    values: true,
    actual: false,
  };
  for (const v of [view, heat]) {
    const doc = saveSettings(current, v);
    assert.ok(!doc.includes("measurements"));
    assert.deepEqual(loadSettings(doc, current, v.type, l), v);
    assert.throws(() => loadSettings(doc, source, v.type, l));
    assert.throws(() =>
      loadSettings(doc.replace('"parameter": "B"', '"parameter": "missing"'), current, v.type, l),
    );
  }
  const cfg = (x) => loadSettings(saveSettings(current, { ...view, ...x }), current, "table", l);
  for (const invalid of [
    { parameter: "no" },
    { fields: [...fields, ...fields] },
    { fields: [null] },
    { fields: [] },
    { fields: [{ ...fields[0], metric: "hacked" }] },
  ])
    assert.throws(() => cfg(invalid));
  const savedField = { gate: "P1", metric: "mean", parameter: "B · Plot1 · Y" };
  const old = tableData({ source, l, fields: [savedField] }, "gates", "count");
  assert.equal(old.rows[0].cells[fieldId(savedField)], 5.25);
});
