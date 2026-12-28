import { test } from "node:test";
import assert from "node:assert/strict";
import { liveSource, tableData, delimited, sorted } from "../src/batch-data.ts";
import { fitSeries, fitKey, matchFit } from "../src/batch-fits.ts";
import { fitMetricLabel, fitMetricValue } from "../src/batch-fit-metrics.ts";
import { heatRows } from "../src/batch-heat.ts";
import { fitReportTable, reportCells } from "../src/fit-report.ts";
import { defaults, heatSeries, mapPlate } from "../src/heat-map.ts";
import { saveSettings, loadSettings } from "../src/batch-settings.ts";
import { localViews } from "../src/batch-views.ts";
import { projectedTable } from "../src/report-tables.ts";
import { fieldId, populationKey } from "../src/batch-statistics.ts";

const l = (en) => en;
const sample = (index, name, events, count) => ({
  id: "s" + index,
  name,
  events,
  gates: [{ id: "g" + index, name: "P", parent_id: null, count }],
  channels: [{ name: "F", label: "DNA" }],
  location: { plate: "plate", well: "A" + index },
});
const a = sample(1, "Ctrl", 2000, 500),
  b = sample(2, "Stim", 6000, 3000),
  c = sample(3, "Ctrl", 2500, 1000);
const samples = [a, b, c];
const workspace = {
  explicit_experiment_hierarchy: true,
  experiment_hierarchy: {
    nodes: [
      { kind: "specimen", id: "one", name: "Same name", sample_ids: ["s1", "s2"] },
      { kind: "specimen", id: "two", name: "Same name", sample_ids: ["s3"] },
    ],
  },
};
function fit(s, kind = "watson", id = s.id, groupId = "set") {
  const g = s.gates[0];
  const input = { sample_id: s.id, gate_id: g.id, kind, channel: 0, bins: 128 };
  const result = {
    ...input,
    status: "ok",
    channel_name: "F",
    min: 1,
    max: 100,
    selected_events: g.count,
    included: g.count - 10,
    excluded: 10,
    result: { converged: true, model: { type: "standard" } },
    metrics:
      kind === "proliferation"
        ? {
            frequency_divided: 38.18,
            generations: 2,
            freq_g0: 90,
            freq_g1: 10,
            freq_g2: 44,
            mean_g1: 124.117,
          }
        : { freq_g1: 45.231234, freq_s: 34.768766, freq_g2: 20, g1_mean: 42.9, g2_mean: 87.13 },
  };
  return {
    id,
    name: "Analysis",
    groupId,
    status: "ok",
    input,
    result,
    population: g.name,
    channel: "F",
    sample: s.name,
  };
}
const sourceOf = (records, ss = samples, ws = workspace) => liveSource(ss, ws, undefined, false, records);
const formula = (expression) => ({
  id: "formula1",
  format: "number",
  expression,
  name: "Result",
  decimals: 2,
  grouping: false,
});
const cycle = "fit:cycle:freq_g1",
  gen1 = "fit:proliferation:freq_g1";
const calc = (source, mode = "cycle", expression = "[" + cycle + "]*2", series) =>
  tableData({ source, l, series }, mode, "count", [formula(expression)]).rows;
const heat = (source, fit, expression) =>
  heatSeries(mapPlate(source.samples, "plate", 6), {
    ...defaults,
    fit,
    formula: expression ? formula(expression) : undefined,
  });
const heatOptions = (source, mode = "cycle", key = "freq_g1") => ({
  series: fitSeries(source, mode, l)[0].id,
  mode,
  key,
});
test("Cycle phases and proliferation generations are separate statistical variables", () => {
  const p = fit(a, "proliferation", "p");
  const src = sourceOf([fit(a), p, fit(a, "histogram", "h")]);
  assert.equal(fitKey("cycle", "freq_g1"), cycle);
  assert.equal(fitMetricLabel("freq_g1", false, "cycle"), "G0/G1 %");
  assert.equal(fitMetricLabel("freq_g1", true, "proliferation"), "第 1 代 %");
  const rows = calc(src);
  assert.equal(rows.length, 3);
  assert.deepEqual(
    rows.map((r) => r.fitStatus),
    ["ok", "missing", "missing"],
  );
  assert.equal(rows[0].cells.formula1, 45.231234 * 2);
  assert.equal(rows[0].cells[gen1], undefined);
  assert.equal(rows[1].cells[cycle], null);
  const [r] = calc(src, "proliferation", "[" + gen1 + "]*2");
  assert.equal(r.cells.formula1, 20);
  assert.equal(r.cells["fit:proliferation:freq_g2"], null);
  assert.throws(() => calc(src, "proliferation"));
  const cfg = heatOptions(src, "proliferation");
  assert.equal(heat(src, cfg).values[0], 10);
  assert.equal(heat(src, cfg, "[value]+[fit:proliferation:freq_g0]").values[0], 100);
  assert.equal(heat(src, { ...cfg, key: "freq_g2" }).valid, 0);
  assert.throws(() => heat(src, cfg, "[" + cycle + "]"));
});
test("Overlapping analyses separate by group, parameter settings, channel label, model and population", () => {
  const second = fit(b);
  const one = sourceOf([fit(a), second, fit(c, "watson", "other", "set2"), fit(a, "djf", "djf")]);
  assert.equal(fitSeries(one, "cycle", l).length, 3);
  const cfg = heatOptions(one);
  assert.equal(heat(one, cfg).valid, 2);
  assert.deepEqual(
    calc(one, "cycle", "[events]", cfg.series).map((r) => r.cells.formula1),
    [2000, 6000, null],
  );
  assert.equal(
    heat(sourceOf([fit(a), second], [a, { ...b, channels: [{ name: "F", label: "Other" }] }]), cfg).valid,
    1,
  );
  const renamed = structuredClone(b);
  renamed.gates[0].name = "Q";
  assert.equal(heat(sourceOf([fit(a), second], [a, renamed]), cfg).valid, 1);
  second.input.g1_mean = 35;
  assert.equal(heat(sourceOf([fit(a), second]), cfg).valid, 1);
  const repeated = sourceOf([fit(a), fit(a, "watson", "repeat")]);
  assert.equal(matchFit(repeated.samples[0], cfg).status, "ambiguous");
  assert.equal(fitSeries(repeated, "cycle", l)[0].ready, false);
  assert.equal(heat(repeated, cfg, "[events]").valid, 0);
  assert.deepEqual(
    calc(repeated)
      .slice(0, 2)
      .map((r) => r.cells.fitId),
    ["s1", "repeat"],
  );
});
test("Missing, failed, expired or mismatched fits never expose model values or a fallback formula", () => {
  const good = fit(a);
  for (const bad of [
    ...["stale", "not_converged", "error", "invalid_fit"].map((status) => ({ ...good, status })),
    { ...good, result: undefined },
    ...[
      { status: "not_converged" },
      { metrics: {} },
      { channel: 1 },
      { channel_name: "B" },
      { kind: "djf" },
      { sample_id: "s2" },
      { gate_id: "g2" },
      { selected_events: 400 },
      { included: 490.1 },
      { excluded: -1 },
      { bins: 32 },
      { result: null },
    ].map((x) => ({ ...good, result: { ...good.result, ...x } })),
    { ...good, channel: "wrong" },
  ]) {
    const src = sourceOf([bad]),
      cfg = heatOptions(src);
    const [r] = calc(src, "cycle", "[events]");
    assert.notEqual(r.fitStatus, "ok");
    assert.equal(r.cells[cycle], null);
    assert.equal(r.cells.formula1, null);
    assert.equal(heat(src, cfg, "[events]").valid, 0);
  }
  const different = fit(a, "proliferation");
  different.input.model = "floating";
  assert.equal(calc(sourceOf([different]), "proliferation", "[events]")[0].fitStatus, "stale");
  const src = sourceOf([good], [{ ...a, unavailable_channels: ["disabled"] }]);
  assert.notEqual(calc(src)[0].fitStatus, "ok");
});
test("Exact model values sort, formula, and export as numbers while missing or invalid cells remain blank", () => {
  const x = fit(a),
    y = fit(b);
  y.result.metrics.freq_g1 = 0;
  y.result.metrics.freq_s = NaN;
  y.result.metrics.freq_g2 = 120;
  const source = sourceOf([x, y]);
  const rows = sorted(calc(source), (row) => row.cells[cycle], 1);
  assert.deepEqual(
    rows.map((r) => r.cells.id),
    ["s2", "s1", "s3"],
  );
  assert.equal(rows[0].cells["fit:cycle:freq_s"], null);
  assert.equal(rows[0].cells["fit:cycle:freq_g2"], null);
  assert.equal(
    delimited(
      rows.map((r) => [r.cells[cycle], r.cells.formula1]),
      "\t",
    ),
    "0\t0\r\n45.231234\t90.462468\r\n\t\r\n",
  );
  const data = heat(source, heatOptions(source));
  assert.equal(data.valid, 2);
  assert.equal(data.low, 0);
  assert.equal(data.high, 45.231234);
});
test("One row per explicit specimen, equal weighting, per-name gate and channel selection, no partial estimates", () => {
  const source = sourceOf([]);
  for (const [index, s] of source.samples.entries())
    s.populations[1].measurements = [{ parameter: "F", median: 100 * (index + 1) }];
  const gate = { metric: "count", gate: "P", parameter: "", sampleName: "Stim" };
  const avg = { metric: "median", gate: "P", parameter: "F", sampleName: "" };
  const result = () =>
    tableData({ source, l, fields: [gate, avg] }, "specimens", "total", [formula("[gate:P]/100")]).rows;
  const rows = result();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].cells.events, 4000);
  assert.equal(rows[0].cells["gate:P"], 37.5);
  assert.equal(rows[0].cells.formula1, 0.375);
  assert.equal(rows[0].cells[fieldId(gate)], 3000);
  assert.equal(rows[0].cells[fieldId(avg)], 150);
  assert.equal(rows[1].cells[fieldId(gate)], null);
  source.samples[0].channelLabels.set("F", "different");
  assert.equal(result()[0].cells[fieldId(avg)], null);
  source.samples[0].name = "Stim";
  source.samples[1].populations[1].count = null;
  assert.equal(result()[0].cells["gate:P"], null);
  assert.equal(result()[0].cells[fieldId(avg)], null);
  assert.equal(result()[0].cells[fieldId(gate)], null);
  for (const ws of [
    { ...workspace, explicit_experiment_hierarchy: false },
    {
      ...workspace,
      experiment_hierarchy: {
        nodes: [
          ...workspace.experiment_hierarchy.nodes,
          { kind: "specimen", id: "dup", sample_ids: ["s2", "s3"] },
        ],
      },
    },
  ]) {
    assert.equal(tableData({ source: sourceOf([], samples, ws), l }, "specimens", "count").rows.length, 0);
  }
});
const settings = {
  type: "table",
  mode: "cycle",
  metric: "count",
  shown: [cycle, "formula1"],
  formulas: [formula("[" + cycle + "]*2")],
  excluded: [],
  plate: "",
  parameter: "F",
  gate: "#P",
  query: "",
  validOnly: true,
  only: false,
};
test("Named and JSON views round trip with identities only. A missing fit, incompatible mode or saved source is rejected", async () => {
  const source = sourceOf([fit(a)]);
  const cfg = heatOptions(source);
  const h = {
    type: "heat",
    stats: [{ ...defaults, fit: cfg, formula: formula("[" + cycle + "]/2") }],
    plate: "plate",
    layout: 6,
    index: 0,
    labels: false,
    values: true,
    actual: false,
  };
  const t = { ...settings, series: cfg.series };
  const field = { metric: "count", sampleName: "Ctrl", gate: "P", parameter: "" };
  const sp = {
    ...settings,
    parameter: "",
    gate: "",
    mode: "specimens",
    fields: [field],
    shown: [fieldId(field)],
    formulas: [],
  };
  delete sp.validOnly;
  const restore = (s, src = source) => loadSettings(saveSettings(src, s), src, s.type, l);
  for (const state of [t, h, sp]) {
    assert.deepEqual(restore(state), state);
    assert.doesNotMatch(saveSettings(source, state), /45\.231234/);
    assert.throws(() => restore(state, { ...source, saved: true }));
    const session = {};
    const open = () => localViews(source, state.type, session, undefined, l);
    const first = await open();
    await first.commit([{ name: "View", settings: state }]);
    const again = await open();
    assert.deepEqual(again.validate(again.views[0]), state);
  }
  for (const state of [t, h]) assert.throws(() => restore(state, sourceOf([])));
  for (const option of [
    { ...cfg, key: "ratio" },
    { ...cfg, mode: "proliferation" },
    { ...cfg, series: "none" },
  ])
    assert.throws(() => restore({ ...h, stats: [{ ...defaults, fit: option }] }));
  assert.throws(() => restore({ ...sp, fields: [{ ...field, sampleName: "Any" }] }));
});

test("Post gain follows the fitted channel, including derived fields and heat wells without changing numerical values", () => {
  const adjusted = { ...a, post_gain: [2] }, source = sourceOf([fit(adjusted), fit(b)], [adjusted, b]);
  const rows = calc(source);
  assert.deepEqual(rows.map((row) => row.cells[cycle]), [45.231234, 45.231234]);
  assert.equal(rows[0].gains.get(cycle), 2);
  assert.equal(rows[0].gains.get("parameter"), 2);
  assert.equal(rows[0].gains.get("formula1"), true);
  assert.equal(rows[0].gains.has("events"), false);
  assert.equal(rows[1].gains, undefined);
  const fitConfig = heatOptions(source);
  assert.deepEqual(heat(source, fitConfig).gains.slice(0, 2), [2, undefined]);
  assert.equal(heat(source, fitConfig, "[events]").gains[0], undefined);
  assert.equal(heat(source, fitConfig, "[value]*2").gains[0], true);
});

test("Only measured channels carry gain through field copies, dependent formulas, mixed specimens and reports", () => {
  const adjusted = { ...a, post_gain: [2] }, pair = [adjusted, b];
  const results = new Map(pair.map((s, i) => [populationKey(s.id, null), {
    status: "ready", statistics: [{ channel: "F", valid_count: s.events, mean: i ? 0 : 1.25 }],
  }]));
  const source = liveSource(pair, workspace, results);
  const copies = [{ id: "copy1", of: "mean" }];
  const formulas = [
    formula("[copy1]*2"),
    { ...formula("[formula1]+1"), id: "formula2", name: "Next" },
    { ...formula("[events]/2"), id: "formula3", name: "Unrelated" },
  ];
  const { rows } = tableData({ source, l, copies }, "channels", "count", formulas);
  assert.equal(rows[0].gains.get("mean"), 2);
  assert.equal(rows[0].cells.valid_count, adjusted.events);
  assert.equal(rows[0].gains.has("valid_count"), false);
  assert.equal(rows[0].gains.get("copy1"), 2);
  assert.equal(rows[0].gains.get("formula2"), true);
  assert.equal(rows[0].gains.has("formula3"), false);
  assert.equal(rows[1].cells.mean, null);
  assert.equal(rows[1].gains.has("mean"), false);
  assert.equal(rows[2].gains, undefined);
  const field = { parameter: "F", metric: "mean", gate: "" };
  const fields = ["", "Ctrl", "Stim"].map((sampleName) => ({ ...field, sampleName }));
  const specimen = tableData({ source, l, fields }, "specimens", "count").rows[0];
  assert.deepEqual(fields.map((f) => specimen.gains.get(fieldId(f))), [true, 2, undefined]);
  const table = projectedTable(source, {
    type: "table", mode: "channels", shown: ["parameter", "mean", "formula2"], metric: "count",
    gate: "all", query: "", plate: "", excluded: [], copies, formulas, summary: true,
  }, l, 2, "Live");
  assert.deepEqual(table.rows[0], ["", "F*", "1.25*", "3.50*"]);
  assert.deepEqual(table.rows[1], ["", "F", "0", "1.00"]);
  assert.deepEqual(table.raw[0], ["", "F", "1.25", "3.5"]);
  assert.equal(table.rows[2][2], "2");
  assert.ok(table.rows[3][2].endsWith("*"));
  const plate = mapPlate(source.samples, "plate", 6);
  const counts = heatSeries(plate, { ...defaults, metric: "valid_count", parameter: "F" });
  assert.equal(counts.values[0], adjusted.events);
  assert.equal(counts.gains[0], undefined);
  const validField = { ...field, metric: "valid_count" };
  const byField = tableData({ source, l, fields: [validField] }, "specimens", "count").rows[0];
  assert.equal(byField.gains?.has(fieldId(validField)) ?? false, false);
  const fromField = { ...defaults, metric: "events", fields: [field], formula: formula("[" + fieldId(field) + "]") };
  assert.deepEqual(heatSeries(plate, fromField).gains.slice(0, 2), [true, undefined]);
  source.samples[1].well = "A1";
  const chosen = mapPlate(source.samples, "plate", 6, [["A1", 2]]);
  const data = heatSeries(chosen, { ...defaults, metric: "mean", parameter: "F" });
  assert.equal(data.values[0], 0);
  assert.equal(data.gains[0], undefined);
});

function synchronousFit(s) {
  const record = fit(s, "djf");
  Object.assign(record.input, {
    synchronous_s: true, s_shape: "polynomial", tail_sd: 2.5,
    g1_min: 35, g1_max: 46, g2_min: 80, g2_max: 90,
  });
  Object.assign(record.result.result, {
    s_shape: "polynomial", synchronous_s: true, tail_sd: 2.5,
    sync_s_curve: Array(128).fill(0.5), sub_g1_count: 8, super_g2_count: null,
  });
  Object.assign(record.result.metrics, {
    g1_sd: 2, g2_sd: 6, sub_g1_limit: 37.9, super_g2_limit: 102.13,
    freq_sub_g1: 8 / record.result.included * 100, freq_super_g2: null,
    sync_s_mean: 62.125, sync_s_sd: 3.25, freq_sync_s: 14.375,
  });
  return record;
}
test("Synchronous DJF and observed tails retain precise values in cycle tables, formulas and reports", () => {
  const record = synchronousFit(a), src = sourceOf([record, fit(b)]);
  const key = (name) => fitKey("cycle", name);
  const { columns, rows } = tableData({ source: src, l }, "cycle", "count", [
    formula("[fit:cycle:sub_g1_count]/[included]*100"),
  ]);
  const r = rows[0].cells;
  assert.equal(r.formula1, record.result.metrics.freq_sub_g1);
  assert.equal(r[key("freq_sub_g1")], r.formula1);
  assert.equal(r[key("freq_super_g2")], null);
  assert.equal(r[key("super_g2_count")], null);
  assert.equal(r[key("super_g2_limit")], 102.13);
  assert.equal(r[key("freq_sync_s")], 14.375);
  assert.equal(r[key("sync_s_mean")], 62.125);
  assert.equal(r[key("sync_s_sd")], 3.25);
  assert.equal(r[key("freq_s")], 34.768766);
  assert.deepEqual([r.g1_min, r.g1_max, r.g2_min, r.g2_max, r.tail_sd], [35, 46, 80, 90, 2.5]);
  assert.equal(r.s_shape, "Polynomial");
  assert.equal(r.synchronous_s, "Yes");
  assert.equal(columns.find((c) => c.id === key("sub_g1_count")).digits, 0);
  for (const legacy of rows.slice(1)) {
    assert.equal(legacy.cells[key("freq_sync_s")], null);
    assert.equal(legacy.cells[key("freq_sub_g1")], null);
    assert.equal(legacy.cells.synchronous_s, null);
    assert.equal(legacy.cells.formula1, null);
  }
  const report = reportCells(record.result, true);
  assert.deepEqual(report.slice(0,3).map((c) => c.key), ["freq_g1", "freq_s", "freq_g2"]);
  assert.match(report.find((c) => c.key === "freq_sync_s").hint, /已计入/);
  assert.equal(report.find((c) => c.key === "freq_super_g2").value, "—");
  assert.equal(report.find((c) => c.key === "sub_g1_count").value, "8");
  assert.equal(report.find((c) => c.key === "sync_s_mean").raw, 62.125);
  assert.ok(!reportCells(fit(a).result, false).some((c) => c.key === "freq_sync_s"));
  assert.equal(fitMetricLabel("freq_super_g2", true, "cycle"), "Super-G2 %");
  const shown = [key("freq_sync_s"), key("freq_super_g2"), "tail_sd", "synchronous_s"];
  const config = { ...settings, shown, formulas: [] };
  assert.deepEqual(loadSettings(saveSettings(src, config), src, "table", l), config);
  const exported = projectedTable(src, config, l, 2, "Live");
  assert.deepEqual(exported.raw[0].slice(-4), ["14.375", "", "2.5", "Yes"]);
});
test("Heat map exports retain the chosen cycle recipe and distinguish clipped tails from zero", () => {
  const record = synchronousFit(a);
  record.result.result.sub_g1_count = 0;
  record.result.metrics.freq_sub_g1 = 0;
  const other = synchronousFit(b);
  other.input.tail_sd = other.result.result.tail_sd = 3;
  other.result.metrics.sub_g1_limit = 36.9;
  other.result.metrics.super_g2_limit = 105.13;
  const src = sourceOf([record, other]);
  assert.equal(fitSeries(src, "cycle", l).length, 2);
  const cfg = heatOptions(src, "cycle", "freq_sub_g1");
  assert.deepEqual(heat(src, cfg).values.slice(0, 2), [0, null]);
  assert.equal(heat(src, { ...cfg, key: "freq_super_g2" }).valid, 0);
  assert.equal(heat(src, cfg, "[value]+[fit:cycle:freq_sync_s]").values[0], 14.375);
  const grid = mapPlate(src.samples, "plate", 6);
  const stat = { ...defaults, fit: cfg };
  const rows = heatRows(src, "plate", 6, grid, [stat], [heatSeries(grid, stat)], () => "Sub-G1 %");
  assert.ok(rows.every((row) => row.length === rows[0].length));
  for (const [col, expected] of [["Sub-G1 %", 0], ["synchronous_s", "true"], ["s_shape", "polynomial"], ["g1_max", 46], ["tail_sd", 2.5]]) {
    const i = rows[0].indexOf("1 · " + col);
    assert.equal(rows[1][i], expected);
    assert.equal(rows[2][i], null);
  }
  const saved = {
    type: "heat", stats: [stat], plate: "plate", layout: 6,
    index: 0, labels: false, values: true, actual: false,
  };
  assert.deepEqual(loadSettings(saveSettings(src, saved), src, "heat", l), saved);
});
test("Sync and tail option mismatches cannot publish stale cycle values", () => {
  for (const patch of [
    { synchronous_s: false }, { tail_sd: 3 }, { s_shape: "rectangle" },
    { g1_max: 41 }, { g2_min: 89 },
  ]) {
    const record = synchronousFit(a);
    Object.assign(record.input, patch);
    const src = sourceOf([record]);
    const first = calc(src)[0];
    assert.equal(first.fitStatus, "stale");
    assert.equal(first.cells["fit:cycle:freq_sync_s"], null);
    assert.equal(first.cells["fit:cycle:sub_g1_count"], null);
    assert.equal(heat(src, heatOptions(src, "cycle", "freq_sub_g1")).valid, 0);
  }
});

test("Watson tails and a single clipped cutoff keep measured zeros, with no DJF-only values", () => {
  const record = fit(a);
  Object.assign(record.result.result, { tail_sd: 2, sub_g1_count: null, super_g2_count: 0 });
  Object.assign(record.result.metrics, {
    g1_mean: 4, g1_sd: 1.5, g2_mean: 9, g2_sd: 1, sub_g1_limit: 1, super_g2_limit: 11,
    freq_sub_g1: null, freq_super_g2: 0,
  });
  const src = sourceOf([record]);
  const [row] = calc(src);
  assert.equal(row.fitStatus, "ok");
  assert.equal(row.cells.tail_sd, 2);
  assert.equal(row.cells.synchronous_s, null);
  assert.equal(row.cells.s_shape, null);
  assert.equal(row.cells["fit:cycle:super_g2_count"], 0);
  assert.equal(heat(src, heatOptions(src, "cycle", "freq_super_g2")).values[0], 0);
  assert.equal(heat(src, heatOptions(src, "cycle", "freq_sub_g1")).valid, 0);
  const cells = reportCells(record.result, false);
  assert.ok(!cells.some((c) => c.key.includes("sync_s")));
  assert.equal(cells.find((c) => c.key === "freq_sub_g1").value, "—");
  assert.equal(cells.find((c) => c.key === "freq_super_g2").value, "0");
  record.result.result.super_g2_count = 1;
  assert.notEqual(calc(sourceOf([record]))[0].fitStatus, "ok");
});

// Four deliberately unequal peaks separate the arithmetic mean (0.5)
// from the geometric mean of the end positions (0.12 ** (1 / 3)).
function variablePeaks() {
  const row = fit(a, "proliferation", "floating-fit");
  row.input.model = row.result.result.model.type = "floating";
  row.result.initial = { ratio: 0.49 };
  row.result.metrics = {
    generations: 4, mean_g0: 1000, mean_g1: 600, mean_g2: 240, mean_g3: 120,
    freq_g0: 10, freq_g1: 20, freq_g2: 30, freq_g3: 40,
    sigma: 0.041, ratio: 0.5,
  };
  return row;
}

test("independent linear peak ratios are distinct from the fitted mean, initial and log SD", () => {
  const row = variablePeaks(), saved = structuredClone(row), result = row.result;
  const en = reportCells(result, false);
  const zh = reportCells(result, true);
  const avg = en.find(c => c.key === "ratio");
  assert.equal(avg.raw, 0.5);
  assert.equal(avg.label, "Peak Ratio");
  const pairs = en.filter(c => c.key.startsWith("ratio_g"));
  assert.deepEqual(pairs.map(c => c.raw), [0.6, 0.4, 0.5]);
  assert.deepEqual(pairs.map(c => c.label), ["Peak Ratio G1/G0", "Peak Ratio G2/G1", "Peak Ratio G3/G2"]);
  assert.equal(zh.find(c => c.key === "ratio_g2").label, "峰位比 G2/G1");
  assert.equal(zh.find(c => c.key === "sigma").label, "标准差 (log₁₀)");
  assert.ok(!en.some(c => /Log CV/.test(c.label)));
  assert.equal(pairs.reduce((sum, c) => sum + c.raw, 0) / pairs.length, avg.raw);
  assert.notEqual(Math.cbrt(result.metrics.mean_g3 / result.metrics.mean_g0), avg.raw);
  const output = fitReportTable(result, ["Synthetic"], false, 1.5);
  assert.ok(output.text(true).includes("Peak Ratio G1/G0\t0.6\r\n"));
  assert.ok(output.image.table.flat().includes("0.6*"));
  assert.deepEqual(row, saved);

  // Standard only needs the common ratio in the ordinary readout.
  const regular = structuredClone(result);
  regular.result.model.type = "standard";
  Object.assign(regular.metrics, { mean_g1: 500, mean_g2: 250, mean_g3: 125 });
  assert.ok(!reportCells(regular, false).some(c => c.key.startsWith("ratio_g")));
  assert.equal(fitMetricValue(regular, "ratio_g2"), 0.5);
});

test("peak ratios withhold invalid, absent or out-of-range data, and never borrow a seed", () => {
  const r = variablePeaks().result;
  const read = (key, fields, status = "ok") => fitMetricValue({ ...r, status, metrics: { ...r.metrics, ...fields } }, key);
  for (const n of [1, 0, null, 17, Infinity, 1.4]) {
    assert.equal(read("ratio", { generations: n }), null);
    assert.equal(read("ratio_g1", { generations: n }), null);
  }
  for (const v of [0, -10, NaN, Infinity, null, undefined]) {
    assert.equal(read("ratio", { ratio: v }), null);
    assert.equal(read("ratio_g2", { mean_g1: v }), null);
    assert.equal(read("ratio_g2", { mean_g2: v }), null);
  }
  for (const key of ["ratio_g0", "ratio_g4", "ratio_g16", "ratio_g01", "ratio_g1.5"])
    assert.equal(read(key, { [key]: 0.8 }), null);
  assert.equal(read("ratio_g3", { mean_g3: 240 }), null);
  assert.equal(read("ratio_g3", { mean_g3: 280 }), null);
  for (const key of ["ratio", "ratio_g1"]) {
    assert.equal(read(key, {}, "invalid_fit"), null);
    assert.equal(read(key, {}, "not_converged"), null);
    assert.equal(fitMetricValue({ ...r, kind: "watson" }, key), null);
  }
  assert.equal(read("ratio", { ratio: 0.531234567891 }), 0.531234567891);
  assert.equal(read("ratio_g15", { generations: 16, mean_g14: 10, mean_g15: 4 }), 0.4);
});

test("peak ratios keep existing series and settings, support table formulas, heat maps and stale protection", () => {
  const row = variablePeaks(), source = sourceOf([row]), mode = "proliferation";
  const mean = fitKey(mode,"ratio"), pair = fitKey(mode,"ratio_g2");
  const { columns } = tableData({ source, l }, mode, "count");
  assert.equal(columns.find(c => c.id === mean).hidden, false);
  assert.equal(columns.find(c => c.id === pair).hidden, true);
  const [first, missing] = calc(source,mode,"[" + pair + "]/[" + mean + "]");
  assert.equal(first.cells.formula1, 0.8);
  assert.equal(missing.cells[pair], null);
  const heatCfg = heatOptions(source,mode,"ratio_g2");
  assert.equal(heat(source, heatCfg).values[0], 0.4);
  assert.equal(heat(source, heatCfg, "[value]+[" + mean + "]").values[0], 0.9);
  const stale = sourceOf([{ ...row, status: "stale" }]);
  assert.equal(calc(stale, mode, "[" + pair + "]")[0].cells[pair], null);
  assert.equal(heat(stale, heatCfg).valid, 0);
  assert.equal(heat(sourceOf([row, { ...row, id: "duplicate" }]), heatCfg).valid, 0);
  for (const key of ["ratio", "ratio_g2"]) {
    const id = fitKey(mode,key);
    const table = { ...settings, mode, series: heatCfg.series, shown: [id], columnOrder: [id], formulas: [] };
    const map = {
      type: "heat", plate: "plate", layout: 6, index: 0, labels: false, values: true, actual: false,
      stats: [{ ...defaults, fit: { ...heatCfg, key } }],
    };
    for (const v of [table, map])
      assert.deepEqual(loadSettings(saveSettings(source, v), source, v.type, l), v);
  }
});
