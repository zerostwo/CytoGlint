import { columnChange, layerGains, type Layout } from "../src/PlotStatisticsScope.ts";
import { tableKey } from "../src/style-archive.ts";
import { nextCell, spanRange } from "../src/statistics-range.ts";
import { channelGain, measurementGain, gainStar, gainText, gainTitle, plotGain } from "../src/gain-indicator.ts";
import { test } from "node:test";
import type { OverlayRequest, OverlayResponse } from "../src/overlay-query.ts";
import assert from "node:assert/strict";
import type { PlotState, PlotView, Sample, Statistic } from "../src/types";
import {
  columns,
  completeTable,
  fieldsForPlot,
  gridRows,
  imageTable,
  initialFields,
  layoutFields,
  makeReader,
  metricValue,
  populations,
  parsePercentiles,
  readPlotTable,
  requests,
  statisticCheckState,
  statisticRowAxes,
  switchStatisticAxis,
  tableText,
  type Source,
  type ReadPopulation,
} from "../src/PlotStatisticsData.ts";

const l = (en: string) => en;
const transform = { type: "linear" as const };
const settings = { x: 0, y: 1, x_transform: transform, y_transform: transform, max_points: 120 };
function source(id = "a", flipped = false) {
  const plot = {
    id: "plot",
    name: "Plot",
    kind: "scatter",
    settings: flipped ? { ...settings, x: 1, y: 0 } : settings,
    population_gate_id: "child",
    selected_gate_id: "leaf",
    visible: true,
    order: 1,
  } as PlotState;
  const gates = [
    ["parent", null, 80],
    ["child", "parent", 40],
    ["leaf", "child", 20],
    ["hidden", null, 8],
  ].map(([gid, parent, count]) => ({
    ...plot.settings,
    id: gid,
    name: gid,
    parent_id: parent,
    count,
    shape: { type: "rectangle", x_min: 1, x_max: 2, y_min: 1, y_max: 2 },
    percent_parent: null,
    percent_total: null,
  }));
  const sample = {
    id,
    name: "=" + id,
    events: 100,
    plots: [plot],
    gates,
    channels: (flipped ? ["B", "A"] : ["A", "B"]).map((name) => ({ name, label: "Signal", range: 100 })),
  } as unknown as Sample;
  const view = {
    sample_id: id,
    id: plot.id,
    gates: sample.gates.slice(2, 3),
    data: { shown: 1, total: 100, population_total: 5 },
  } as PlotView;
  return { sample, plot, view };
}
const stat = (channel: string, count: number, mean: number) =>
  ({
    channel,
    count,
    valid_count: count,
    mean,
    sd: 3,
    cv: 0.3,
    robust_cv: 0.15,
    median: 5,
    p25: 3,
    hpcv: 12.25,
    percentiles: [4, 6],
    ncf_156: { mean: 42, p25: 50, p10: 2, cv: 0.04 },
  }) as Statistic;
const read: ReadPopulation = async (sample_id, gate_id) => {
  const count = gate_id === "child" ? 40 : gate_id === "leaf" ? 20 : 100;
  const statistics = [stat("A", count, 10), stat("B", count, 20)];
  return {
    sample_id,
    gate_id,
    count,
    available: true,
    unavailable_reason: null,
    statistics: sample_id === "b" ? statistics.reverse() : statistics,
  };
};

test("Rows use complete events, plotted parent and matching gates. Preview and off-axis gates cannot substitute", () => {
  const src = source();
  src.view.gates.push({ ...src.sample.gates[3], x: 5 } as (typeof src.sample.gates)[number]);
  const jobs = populations([src]);
  assert.deepEqual(
    jobs.map((r) => r.count),
    [100, 40, 20],
  );
  const fields = ["count", "parent", "grandparent", "total", "absolute"];
  const cols = columns(src, fields, l);
  const rows = gridRows(jobs, cols, new Map(), requests(fields), false, l, () => ({
    volume: 20,
    dilution: 2,
    unit: "uL",
  }));
  assert.deepEqual(
    rows.map((r) => r.cells),
    [
      ["All events", 100, 10, "/µL", null, null, 100],
      ["child", 40, 4, "/µL", 50, 40, 40],
      ["leaf", 20, 2, "/µL", 50, 25, 20],
    ],
  );
  const changed = source();
  changed.sample.gates[2].available = false;
  const invalid = gridRows(populations([changed]), cols, new Map(), requests(fields), false, l);
  assert.equal(invalid[2].status, "unavailable");
  assert.equal(invalid[2].cells[1], null);
  assert.equal(invalid[2].cells[4], null);
  assert.equal(invalid[0].cells[2], null);
  assert.equal(populations([{ ...src, view: { ...src.view, sample_id: "bad" } }]).length, 0);
});
test("unnamed rows retain distinct gate IDs, counts and parent denominators", () => {
  const src = source();
  for (const gate of src.sample.gates) gate.name = "";
  const fields = ["count", "parent", "total"];
  const rows = gridRows(populations([src]), columns(src, fields, l), new Map(), requests(fields), false, l);
  assert.deepEqual(rows.map(row => row.cells), [
    ["All events", 100, null, 100],
    ["child", 40, 50, 40],
    ["leaf", 20, 50, 20],
  ]);
  assert.equal(src.sample.gates[1].name, "");
});

function projected(req: OverlayRequest): OverlayResponse {
  const parent_count = req.gate_id === "leaf" ? 20 : 40;
  const x = {
    ...stat("A", 10, 35),
    geometric_mean: 1,
    p05: 2,
    p95: 7,
    min: 1,
    max: 8,
    hpcv: req.hpcv ? 8.345676 : undefined,
    percentiles: req.percentiles?.map((rank) => ({ 0: 1, 50: 5, 100: 8 }[rank] ?? rank / 10)),
    ncf_156: undefined,
  };
  return {
    ...req,
    total: 100,
    parent_count,
    kind: "scatter",
    settings: req.sample_id === "b" ? { ...settings, x: 1, y: 0 } : settings,
    preview: null,
    results: req.shapes.map((shape) => ({
      shape,
      count: 10,
      percent_parent: 1000 / parent_count,
      percent_total: 10,
      x,
      y: { ...x, mean: 55, hpcv: req.hpcv ? null : undefined },
    })),
  };
}
test("Overlay uses one gate definition on reversed channels and different parents, including same-sample layers", async () => {
  const sources: Source[] = [
    { ...source(), layer: 1 },
    { ...source("b", true), layer: 2 },
    { ...source(), layer: 3, selected: true },
  ];
  // A colliding local gate ID must not substitute for the base plot definition.
  sources[1].sample.gates[2].name = "unrelated";
  const fields = ["count", "x.mean", "y.mean"];
  const opts = requests(fields),
    jobs = populations(sources, sources[0]);
  assert.deepEqual(populations(sources), []); // No gate owner, no projection.
  const calls: OverlayRequest[] = [];
  const resolve = makeReader(
    read,
    () => true,
    async (req) => {
      calls.push(req);
      return projected(req);
    },
  );
  const values = await resolve(jobs, opts);
  const cols = columns(sources[0], fields, l);
  const rows = gridRows(jobs, cols, values!, opts, false, l);
  assert.deepEqual(
    rows.map((r) => r.cells),
    [
      [1, "=a", "child", 40, 10, 20],
      [1, "=a", "leaf", 20, 10, 20],
      [2, "=b", "child *", 40, 10, 20],
      [2, "=b", "leaf", 10, 35, 55],
      [3, "=a", "leaf", 20, 10, 20],
      [3, "=a", "leaf", 10, 35, 55],
    ],
  );
  assert.equal(values?.size, 5);
  assert.deepEqual(
    calls.map((c) => [c.base_sample_id, c.sample_id, c.gate_id, c.preview]),
    [
      ["a", "b", "child", false],
      ["a", "a", "leaf", false],
    ],
  );
  assert.equal(
    tableText(cols, rows, "\t", false, { anchor: { r: 3, c: 2 }, end: { r: 2, c: 1 } }),
    "'=b\tchild *\r\n'=b\tleaf\r\n",
  );
  assert.match(
    tableText(cols, rows, ","),
    /^\uFEFF"#","Sample","Gate","Count","X Mean · A · Signal","Y Mean · B · Signal"/,
  );
  // Changing fixed columns reuses the base summary. Extra ranks and HPCV
  // require a new request on the correct parent, cached separately.
  const subset = populations([sources[1]], sources[0]);
  const other = ["parent", "grandparent", "total", "x.p00", "x.p50", "x.p100", "x.p37.5", "x.hpcv"];
  await resolve(subset, requests(["x.mean", "x.p25"]));
  assert.equal(calls.length, 2);
  const options = requests(other);
  const more = gridRows(
    subset,
    columns(sources[1], other, l),
    (await resolve(subset, options))!,
    options,
    false,
    l,
  );
  assert.deepEqual(more[1].cells, [2, "=b", "leaf *", 25, 12.5, 10, 8.345676, 1, 3.75, 5, 8]);
  assert.equal(calls[2].hpcv, true);
  assert.deepEqual(calls[2].percentiles, [0, 37.5, 50, 100]);
  await resolve(subset, options);
  assert.equal(calls.length, 3);
  await resolve(subset, requests(["x.hpcv", "x.p12.5", "x.p00", "x.p50", "x.p100"]));
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[3].percentiles, [0, 12.5, 50, 100]);
});

test("Plot copy reads the current gate rows and visible columns without mounting a grid", async () => {
  const src = source();
  src.sample.post_gain = [2, 1];
  const fields = ["count", "x.mean", "y.median"];
  const ready = () => true;
  const asked: (string | null)[] = [];
  const resolve = makeReader(async (id, gate) => {
    asked.push(gate);
    const reply = await read(id, gate);
    reply.statistics[0].mean = 11.19823;
    return reply;
  }, ready);
  const table = await readPlotTable(src, fields, resolve, ready, false, l);
  assert.ok(table);
  assert.deepEqual(asked, [null, "child", "leaf"]);
  const { cols, grid, sources } = table;
  assert.deepEqual(sources, [src]);
  const body = "All events\t100\t11.19823\t5\r\nchild\t40\t11.19823\t5\r\nleaf\t20\t11.19823\t5\r\n";
  assert.equal(tableText(cols, grid, "\t", false), body);
  assert.equal(tableText(cols, grid, "\t"), "Gate\tCount\tX Mean · A · Signal\tY Median · B · Signal\r\n" + body);
  assert.deepEqual(imageTable(cols, grid, sources, 2), {
    ncf: false,
    table: [
      ["Gate", "Count", "X Mean*", "Y Median"],
      ["All events", "100", "11.2*", "5"],
      ["child", "40", "11.2*", "5"],
      ["leaf", "20", "11.2*", "5"],
    ],
  });
  const ncf = await readPlotTable(src, fields, resolve, ready, true, l);
  assert.ok(ncf);
  assert.deepEqual(imageTable(ncf.cols, ncf.grid, ncf.sources, 2).table.at(-1),
    ["leaf†", "20", "42*", "5"]);
  assert.equal(asked.length, 3);
});

test("Histogram copy filters Y fields and uses complete counts even when no channel summary is available", async () => {
  const src = source();
  src.plot.kind = "histogram";
  const ready = () => true;
  let calls = 0;
  const resolve = makeReader(async () => { calls++; throw Error("unneeded"); }, ready);
  const table = await readPlotTable(src, ["y.mean"], resolve, ready, false, l);
  assert.ok(table);
  assert.equal(calls, 0);
  assert.deepEqual(table.cols.map(c => c.id), ["gate", "count"]);
  assert.deepEqual(table.grid.map(r => r.cells[1]), [100, 40, 20]);
});

test("Plot copy rejects failed and stale reads, changed owners and partial gate tables", async () => {
  const src = source();
  let attempt = 0;
  let active = true;
  const resolve = makeReader(async (id, gate) => {
    const reply = await read(id, gate);
    if (gate === "child") {
      if (++attempt === 1) throw Error("read failed");
      if (attempt === 2) reply.sample_id = "another";
      if (attempt === 3) active = false;
    }
    return reply;
  }, () => true);
  const copy = (owner: Source) => readPlotTable(owner, initialFields, resolve, () => active, false, l);
  assert.equal(await copy(src), undefined);
  assert.equal(await copy(src), undefined);
  assert.equal(await copy(src), undefined);
  active = true;
  assert.equal((await copy(src))?.grid.length, 3);
  assert.equal(await copy({ ...src, view: undefined }), undefined);
  assert.equal(await copy({ ...src, view: { ...src.view, sample_id: "other" } }), undefined);
  for (const id of ["child", "leaf"]) {
    const sample = { ...src.sample, gates: src.sample.gates.filter(g => g.id !== id) };
    assert.equal(await copy({ ...src, sample }), undefined);
  }
});

test("Overlay image statistics use visible layer order, projected gates, display decimals and gain marks", async () => {
  const owner = source();
  const layer = { ...source("b", true), layer: 1 };
  layer.sample.post_gain = [1, 2];
  const fields = ["count", "x.mean", "x.hpcv", "y.mean"];
  const opts = requests(fields), jobs = populations([layer], owner);
  const resolve = makeReader(read, () => true, async req => {
    const reply = projected(req);
    reply.results[0].x.mean = 35.187321;
    return reply;
  });
  const cols = columns(layer, fields, l);
  const rows = gridRows(jobs, cols, (await resolve(jobs, opts))!, opts, true, l);
  assert.equal(completeTable(rows, [layer]), true);
  assert.deepEqual(imageTable(cols, rows, [layer], 3), {
    ncf: true,
    table: [
      ["#", "Sample", "Gate", "Count", "X Mean*", "X HPCV %*", "Y Mean"],
      ["1", "=b", "child†", "40", "42*", "12.25*", "42"],
      ["1", "=b", "leaf *", "10", "35.187*", "8.346*", "55"],
    ],
  });
  assert.ok(tableText(cols, rows, "\t").includes("35.187321\t8.345676\t55"));
  assert.ok(tableText(cols, rows, ",").includes("8.345676"));
});
test("Overlay copies refuse missing layers, stale replies and failed reads", async () => {
  const layer = { ...source("b", true), layer: 1 };
  const layers = [layer, { ...source(), layer: 2 }];
  const jobs = populations(layers, source());
  const fields = ["count"], opts = requests(fields), cols = columns(layer, fields, l);
  const resolve = makeReader(read, () => true, async req => projected(req));
  const rows = gridRows(jobs, cols, (await resolve(jobs, opts))!, opts, false, l);
  assert.ok(completeTable(rows, layers));
  assert.equal(completeTable([], layers), false);
  assert.equal(completeTable(rows.slice(2), layers), false);
  for (const status of ["stale","failed","missing"] as const)
    assert.equal(completeTable([{ ...rows[0], status }, ...rows.slice(1)], layers), false);
  assert.equal(await resolve(jobs, opts, () => false), undefined);
});
test("Counts-only projections batch by target and never cache a failed, stale or mismatched reply", async () => {
  const origin = source();
  const guides = Array.from({ length: 8 }, (_, i) => ({
    name: "marker" + i,
    shape: { type: "rectangle" as const, x_min: i, x_max: i + 1, y_min: 1, y_max: 3 },
  }));
  const target = { ...source("b", true), layer: 1 };
  const jobs = populations([target], { ...origin, guides });
  const opts = requests(["count"]);
  const calls: number[] = [];
  let current = true;
  const resolve = makeReader(
    async () => {
      throw Error("No native summaries needed");
    },
    () => current,
    async (req) => {
      calls.push(req.shapes.length);
      const data = projected(req);
      if (calls.length === 1) data.parent_count--;
      if (calls.length === 3) current = false;
      return data;
    },
  );
  const first = await resolve(jobs, opts);
  assert.deepEqual(calls, [8, 1]);
  const rows = gridRows(jobs, columns(target, ["count"], l), first!, opts, false, l);
  assert.equal(rows[0].cells.at(-1), 40);
  assert.equal(rows[1].status, "failed");
  assert.equal(rows[1].cells.at(-1), null);
  assert.equal(rows.at(-1)?.cells.at(-1), 10);
  assert.equal(await resolve(jobs, opts), undefined);
  current = true;
  const retried = await resolve(jobs, opts);
  assert.equal(retried?.size, 9);
  assert([...retried!.values()].every((v) => v.status === "ready"));
  assert.deepEqual(calls, [8, 1, 8, 8]);
});
test("Mixed grid and continuous polygons project on reversed detectors with distinct rules and cache keys", async () => {
  const base = source();
  const layer = { ...source("b", true), layer: 1 };
  const polygon = { type: "polygon", vertices: [[0, 0], [256.0000000001, 256], [0, 256]] };
  const child = base.view.gates[0];
  Object.assign(child, { shape: structuredClone(polygon), polygon_rule: "ncf_grid_v1" });
  base.view.gates.push(Object.assign({ ...child }, { id: "other", polygon_rule: undefined }));
  const snapshot = structuredClone(base);
  const jobs = populations([layer], base);
  const fields = ["count", "x.mean", "y.mean"];
  const opts = requests(fields);
  const calls: OverlayRequest[] = [];
  const resolve = makeReader(read, () => true, async req => {
    calls.push(structuredClone(req));
    const response = projected(req);
    if (calls.length === 1) response.results[0].shape = structuredClone(response.results[1].shape);
    return response;
  });
  // Missing echoed membership rule must not lead to apparent success or a cached value.
  const stale = await resolve(jobs, opts);
  assert.equal(stale?.get(jobs[1].key)?.status, "failed");
  const values = await resolve(jobs, opts);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].shapes, [{ ...polygon, polygon_rule: "ncf_grid_v1" }, polygon]);
  const rows = gridRows(jobs, columns(layer, fields, l), values!, opts, false, l);
  assert.deepEqual(rows[1].cells, [1, "=b", "leaf *", 10, 35, 55]);
  assert.deepEqual(base, snapshot);
  Object.assign(child, { polygon_rule: undefined });
  const plain = populations([layer], base);
  assert.notEqual(plain[1].key, jobs[1].key);
  await resolve(plain, opts);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2].shapes, [polygon]);
});
test("Unmapped markers and special native shapes have no projected count, even when a local child exists", async () => {
  const base = source();
  const target = { ...source("b", true), layer: 1 };
  const opts = requests(["count", "parent", "total"]);
  const resolve = makeReader(
    read,
    () => true,
    async (req) => projected(req),
  );
  const checkMissing = async () => {
    const jobs = populations([target], base);
    const rows = gridRows(
      jobs,
      columns(target, ["count", "parent", "total"], l),
      (await resolve(jobs, opts))!,
      opts,
      false,
      l,
    );
    assert.equal(rows[1].status, "unavailable");
    assert.deepEqual(rows[1].cells.slice(3), [null, null, null]);
  };
  target.sample.channels[1].label = "different";
  await checkMissing();
  target.sample.channels[1].label = "Signal";
  Object.assign(base.view.gates[0], { polygon_rule: "ncf_grid_v1" });
  await checkMissing(); // A rectangle cannot carry a grid rule.
  Object.assign(base.view.gates[0], {
    shape: {
      type: "polygon",
      vertices: [
        [0, 0],
        [2, 1],
        [1, 1],
      ],
    },
    polygon_rule: "unknown",
  });
  await checkMissing();
  Object.assign(base.view.gates[0], { polygon_rule: "ncf_grid_v1", available: false });
  await checkMissing();
  Object.assign(base.view.gates[0], { available: true, shape: { type: "quadrant" }, polygon_rule: undefined });
  await checkMissing();
});
test("Projected native shapes retain the full polygon, tilted rays and exact part", async () => {
  const base = source();
  const layer = { ...source("b", true), layer: 1 };
  const tilted = { type: "quadrant", center: [2, 4], rays: [[1, 1], [0, 1], [-1, 0], [0, -1]], part: 3 };
  const polygon = { type: "polygon", vertices: [
    ...Array.from({ length: 512 }, (_, i) => [i, 0]), [511, 1], [0, 1],
  ] };
  const child = base.view.gates[0];
  Object.assign(child, { shape: tilted });
  base.view.gates.push(Object.assign({ ...child }, { id: "polygon", shape: polygon }));
  const jobs = populations([layer], base);
  const resolve = makeReader(read, () => true, async req => {
    assert.deepEqual(req.shapes, [tilted, polygon]);
    return projected(req);
  });
  const rows = await resolve(jobs, requests(["count"]));
  assert.deepEqual(jobs.slice(1).map(j => rows?.get(j.key)?.count), [10, 10]);
});

test("Projected ranks and HPCV reject missing or invalid fields but allow explicitly unresolved peaks", async () => {
  const layer = { ...source("b", true), layer: 1 };
  const jobs = populations([layer], source());
  const fields = ["x.hpcv", "y.hpcv", "x.p37.5"];
  const opts = requests(fields);
  const cols = columns(layer, fields, l);
  let attempts = 0;
  const resolve = makeReader(read, () => true, async req => {
    const reply = projected(req);
    const x = reply.results[0].x;
    switch (++attempts) {
      case 1: delete x.hpcv; break;
      case 2: x.hpcv = Number.NaN; break;
      case 3: x.hpcv = -1; break;
      case 4: x.percentiles = []; break;
      case 5: x.percentiles = [Infinity]; break;
    }
    return reply;
  });
  for (let i = 0; i < 5; i++) {
    const values = await resolve(jobs, opts);
    assert.equal(values!.get(jobs[1].key)?.status, "failed");
  }
  const rows = gridRows(jobs, cols, (await resolve(jobs, opts))!, opts, false, l);
  assert.equal(rows[1].status, "ready");
  assert.deepEqual(rows[1].cells.slice(3), [8.345676, 3.75, null]);
  assert.match(tableText(cols, rows, "\t"), /8\.345676\t3\.75\t\r\n$/);
  assert.match(tableText(cols, rows, ","), /8\.345676"?,"?3\.75"?,(?:"")?\r\n$/);
});

test("Hiding one axis keeps its asymmetric metrics out of requests and restores them on demand", () => {
  const selected = ["count", "x.mean", "y.hpcv", "y.p37.5"];
  const first = switchStatisticAxis(selected, {}, "y");
  assert.deepEqual(first, { fields: ["count", "x.mean"], hidden: { y: ["y.hpcv", "y.p37.5"] } });
  assert.deepEqual(requests(first.fields), { signals: true, hpcv: false, percentiles: [] });
  const both = switchStatisticAxis(first.fields, first.hidden, "x");
  assert.deepEqual(both.fields, ["count"]);
  assert.equal(requests(both.fields).signals, false);
  const one = switchStatisticAxis(both.fields, both.hidden, "x");
  assert.deepEqual(one, first);
  assert.deepEqual(switchStatisticAxis(one.fields, one.hidden, "y"), { fields: selected, hidden: {} });
  assert.deepEqual(both.hidden, { x: ["x.mean"], y: ["y.hpcv", "y.p37.5"] });
});

test("metric and percentile rows use checked axes after apply, archive or individual edits", () => {
  const src = source("alpha");
  src.sample.plots.push({ ...src.plot, id: "second" }, { ...src.plot, kind: "histogram", id: "hist" });
  const single = ["count", "x.mean", "x.p37.5"];
  const change = columnChange(new Map(), src.sample, single, src.plot, false)!;
  const applied = change.apply(new Map());
  for (const overlay of [true, false]) {
    const saved = applied.get(tableKey(src.sample.id, "second", overlay))!;
    assert.deepEqual(statisticRowAxes(layoutFields(saved.fields), "scatter"), ["x"]);
  }
  assert.deepEqual(statisticRowAxes(["count", "y.p10"], "density"), ["y"]);
  assert.deepEqual(statisticRowAxes(["count", "x.mean", "y.sd"], "contour"), ["x", "y"]);
  assert.deepEqual(statisticRowAxes(["count"], "scatter"), ["x", "y"]);
  assert.deepEqual(statisticRowAxes(["count", "y.p10"], "histogram"), ["x"]);
  assert.deepEqual(statisticRowAxes(["count"], "histogram"), ["x"]);
});

test("parameter controls distinguish complete and mixed rows from empty rows", () => {
  const selected = ["count", "x.mean", "x.p37.5", "y.mean", "y.sd"];
  assert.equal(statisticCheckState(selected, ["x.mean", "y.mean"]), true);
  assert.equal(statisticCheckState(selected, ["x.median", "y.median"]), false);
  assert.equal(statisticCheckState(selected, ["x.sd", "y.sd"]), "mixed");
  assert.equal(statisticCheckState(selected, ["x.p37.5", "y.p37.5"]), "mixed");
  assert.equal(statisticCheckState(selected, ["x.p37.5"]), true);
  assert.equal(statisticCheckState(selected, []), false);
});

test("New axis mirrors only peer statistics, with Mean as the fallback", () => {
  const fields = ["count", "absolute", "y.median", "y.p37.5"];
  assert.deepEqual(switchStatisticAxis(fields, {}, "x").fields, [...fields, "x.median", "x.p37.5"]);
  assert.deepEqual(switchStatisticAxis(["total"], {}, "y").fields, ["total", "y.mean"]);
  const histogram = source().plot;
  histogram.kind = "histogram";
  const visible = fieldsForPlot(fields, histogram);
  assert.deepEqual(visible, ["count", "absolute"]);
  assert.deepEqual(switchStatisticAxis(visible, {}, "x").fields, ["count", "absolute", "x.mean"]);
});

test("Stored column settings are bounded, histogram omits Y and identifiers preserve fractional percentiles", () => {
  assert.deepEqual(layoutFields(["x.p05", "x.p05", "x.p0", "y.p37.5", "x.p110", "count", "wrong"]), [
    "x.p05",
    "y.p37.5",
    "count",
  ]);
  assert.deepEqual(layoutFields(Array.from({ length: 17 }, (_, i) => "x.p" + (41 + i))), initialFields);
  const src = source();
  src.plot.kind = "histogram";
  assert.deepEqual(fieldsForPlot(["y.mean"], src.plot), ["count"]);
  assert.deepEqual(
    columns(src, initialFields, l).map((c) => c.id),
    ["gate", "count", "parent", "total", "x.mean"],
  );
  assert.deepEqual(
    requests(["x.p95", "y.p37.5", "x.p37.5", "x.p10", "x.p25", "x.p00", "x.p100"]).percentiles,
    [0, 10, 37.5, 100],
  );
});
test("NCF rank rules apply only to available NCF rows. CV and HPCV use their declared scales", () => {
  const opts = requests(["x.p10", "x.p37.5", "x.hpcv", "x.p25"]);
  const s = stat("A", 10, 15);
  const read = (k: string, ncf = false) => metricValue(s, k, opts, ncf);
  assert.equal(read("p10"), 4);
  assert.equal(read("p10", true), 2);
  assert.equal(read("p25"), 3);
  assert.equal(read("p25", true), 50);
  assert.equal(read("p37.5", true), 6);
  assert.equal(read("p50"), null);
  assert.equal(read("cv"), 30);
  assert.equal(read("cv", true), 4);
  assert.equal(read("robust_cv"), 15);
  assert.equal(read("hpcv"), 12.25);
  s.valid_count = 0;
  assert.equal(read("median"), null);
  assert.equal(read("valid_count"), 0);
  s.available = false;
  assert.equal(read("mean", true), null);
});
test("Caching deduplicates exact requests but never keeps missing, failed or stale results", async () => {
  const jobs = populations([source()]);
  let calls = 0;
  const reader = makeReader(
    async (id, gate) => {
      calls++;
      if (calls === 1) throw Error("not ready");
      if (calls === 2) return { ...(await read(id, gate)), sample_id: "other" };
      return read(id, gate);
    },
    () => true,
  );
  const opts = requests(initialFields);
  const first = await reader(jobs, opts);
  assert.deepEqual(
    [...first!.values()].map((v) => v.status),
    ["failed", "stale", "ready"],
  );
  await reader(jobs, opts);
  assert.equal(calls, 5);
  await reader(jobs, opts);
  assert.equal(calls, 5);
  const missing = await reader(jobs, requests(["x.p33"]));
  assert([...missing!.values()].every((v) => v.status === "stale"));
  const valid = await reader(jobs, requests(["x.p10", "x.p33"]));
  assert([...valid!.values()].every((v) => v.status === "ready"));
  let active = true;
  const late = makeReader(
    async (id, gate) => {
      active = false;
      return read(id, gate);
    },
    () => active,
  );
  assert.equal(await late(jobs, opts), undefined);
  assert.equal(await reader(jobs, opts, () => false), undefined);
});

test("Post gain stars use each projected axis, never the histogram Y count or the first layer's column order", () => {
  const a = source(),
    b = source("b", true);
  a.sample.post_gain = [1, 1];
  b.sample.post_gain = [1, 1.25];
  assert.equal(plotGain(a, "x.mean"), undefined);
  assert.equal(plotGain(b, "x.mean"), 1.25);
  assert.equal(gainTitle(plotGain(b, "x.mean"), true), "* 后增益 ×1.25");
  assert.equal(gainStar(plotGain(b, "y.mean")), "");
  assert.equal(plotGain(b, "count"), undefined);
  assert.equal(plotGain(b, "x.valid_count"), undefined);
  assert.notEqual(gainText(1.0000001), "1");
  b.sample.post_gain = [2, 1];
  assert.equal(gainStar(plotGain(b, "y.mean")), "*");
  b.plot.kind = "histogram";
  assert.equal(plotGain(b, "y.mean"), undefined);
});

test("only the original channel position can carry a post gain label after sorting or aliasing", () => {
  const s = { channels: [{name:"X"}, {name:"Y"}, {name:"Z"}], post_gain: [1,1.25,0.5] } as Sample;
  assert.equal(channelGain(s, 1, { channel: "Y" }), 1.25);
  assert.equal(channelGain(s, 1, { channel: "Z" }), undefined);
  assert.equal(channelGain(s, 2, { channel: "Z" }), 0.5);
  assert.equal(channelGain(s, 0, { channel: "X" }), undefined);
  assert.equal(channelGain(undefined, 1, { channel: "Y" }), undefined);
});

test("keep gain on a zero or negative measurement, never on an absent value or an event count", () => {
  for (const n of [0, -1, 1.25]) {
    assert.equal(gainStar(measurementGain(2, n, "median")), "*");
    assert.equal(gainStar(measurementGain(2, n, "count")), "");
    assert.equal(gainStar(measurementGain(2, n, "valid_count")), "");
  }
  for (const n of [null, undefined, NaN, Infinity]) assert.equal(measurementGain(2, n), undefined);
  assert.equal(gainTitle(measurementGain(1.25, -1), true, "CD45"), "CD45 · * 后增益 ×1.25");
});

test("spreadsheet percentiles validate the complete list, retain decimals and share built-in ranks",()=>{
  const values=parsePercentiles(" 95，25.00\t.5\n0 100；25,30.125 ");
  assert.deepEqual(values,[0,0.5,25,30.125,95,100]);
  for (const text of ["", "25,FAIL,90", "50,101", "-1", "0x10", "25,NaN", "1e309"])
    assert.equal(parsePercentiles(text),undefined);
  assert.deepEqual(requests(values!.map(n=>"x.p"+String(n).padStart(2,"0"))).percentiles,[0,.5,30.125,100]);
});

test("plot statistics keyboard navigation clamps to visible table bounds",()=>{
  const at={r:5,c:4};
  const step=(key:string,ctrl=false)=>nextCell(at,key,9,8,ctrl,6);
  assert.deepEqual(step("Home"),{r:5,c:0});
  assert.deepEqual(step("End",true),{r:8,c:7});
  assert.deepEqual(step("PageUp"),{r:0,c:4});
  assert.deepEqual(step("PageDown"),{r:8,c:4});
  assert.deepEqual(step("ArrowLeft",true),{r:5,c:0});
  assert.deepEqual(step("ArrowDown"),{r:6,c:4});
  assert.equal(step("Delete"),undefined);
  assert.equal(nextCell(at,"End",0,2,true,1),undefined);
});

test("reversed column and row selections copy exact populations, including unavailable blanks",()=>{
  const src=source("a"), f=["count","parent","total"];
  const cols=columns(src,f,l), rows=gridRows(populations([src]),cols,new Map(),requests(f),false,l);
  const first={r:1,c:2},last={r:0,c:1};
  const range=(mode:"columns"|"rows"|"cells"|"all")=>spanRange(first,last,rows.length,cols.length,mode);
  const clip=(mode:"columns"|"rows"|"cells"|"all")=>tableText(cols,rows,"\t",false,range(mode));
  assert.equal(clip("columns"),"100\t\r\n40\t50\r\n20\t50\r\n");
  assert.equal(clip("cells"),"100\t\r\n40\t50\r\n");
  assert.equal(clip("rows"),"All events\t100\t\t100\r\nchild\t40\t50\t40\r\n");
  assert.equal(clip("all"),tableText(cols,rows,"\t",false));
});

test("Gate fractions keep strict display bounds while TSV and clipboard retain raw percentages", () => {
  const s = source();
  s.sample.events = 32768;
  s.sample.gates[0].count = 32768;
  s.sample.gates[1].count = 32767;
  const fields = ["count", "parent", "grandparent", "total"];
  const cols = columns(s, fields, l);
  const rows = gridRows(populations([s]), cols, new Map(), requests(fields), false, l);
  assert.deepEqual(imageTable(cols, rows, [s], 2).table[2].slice(2), [">99.99", ">99.99", ">99.99"]);
  const exact = String(100 * 32767 / 32768);
  for (const sep of [",", "\t"] as const) {
    assert.ok(tableText(cols, rows, sep).includes([exact, exact, exact].join(sep)));
  }
});

test("the statistics picker marks only the mapped detectors of the displayed layers", () => {
  const a = source("alpha"), b = source("beta", true);
  a.sample.post_gain = [1, 2];
  b.sample.post_gain = [1, 1.25];
  const displayed = [{ ...b, layer: 1 }, { ...a, layer: 2 }];
  assert.deepEqual(layerGains(displayed, "x", false), ["#1 · =beta · * Post gain ×1.25"]);
  assert.deepEqual(layerGains(displayed, "y", true), ["#2 · =alpha · * 后增益 ×2"]);
  assert.deepEqual(layerGains(displayed.slice(1), "x", false), []);
});

test("a reversible sample application protects hidden axes, other samples, and later edits", () => {
  const { plot, sample } = source("alpha");
  sample.plots.push(
    { ...plot, kind: "histogram", id: "hist", visible: false },
    { ...plot, kind: "spectrum", id: "spectrum" },
  );
  const origin = tableKey(sample.id, plot.id, true);
  const plain = tableKey(sample.id, plot.id, false);
  const histogram = tableKey(sample.id, "hist", false);
  const other = tableKey("beta", plot.id, false);
  const saved = { open: true, fields: ["x.median"], hidden: { y: ["y.sd"] } };
  const selected = { open: true, fields: ["y.mean"], hidden: { x: ["x.sd"] } };
  const before = new Map<string, Layout>([[origin, selected], [plain, saved], [other, saved]]);
  const change = columnChange(before, sample, selected.fields, plot, true)!;
  const after = change.apply(before);
  assert.equal(after.get(origin), selected);
  assert.deepEqual(after.get(plain), { open: true, fields: ["y.mean"], hidden: undefined });
  assert.deepEqual(after.get(histogram)?.fields, ["count"]);
  assert.equal(after.get(other), saved);
  assert.equal(after.has(tableKey(sample.id, "spectrum", false)), false);
  assert.equal(columnChange(after, sample, selected.fields, plot, true), undefined);
  assert.deepEqual(change.undo(after), before);
  const later = { open: true, fields: ["x.sd"] };
  assert.equal(change.undo(after.set(plain, later)).get(plain), later);
  assert.equal(change.apply(before.set(plain, later)).get(plain), later);
});
