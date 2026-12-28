import { heatAssignments } from "../src/heat-assignments.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { type BatchSample, type BatchSource } from "../src/batch-data.ts";
import { defaults, heatSeries, mapPlate } from "../src/heat-map.ts";
import { heatFitSeries, heatPlotNames, heatMetricStatus, heatFitHint } from "../src/heat-fits.ts";
import { fitKey, matchFit, type BatchFit } from "../src/batch-fits.ts";
import type { FitView } from "../src/fit-views";
import type { Sample } from "../src/types";
import { bmp24 } from "../src/image-formats.ts";
import {
  droppedHeatGate,
  workspaceHeatGate,
  startHeatGateDrag,
  endHeatGateDrag,
  heatGateTypes,
  heatCountChange,
  heatGateMime,
  heatRows,
  validHeatLayout,
  heatDefault,
  heatOutsideLayout,
  heatFilePrefix,
  heatDuplicateName,
} from "../src/batch-heat.ts";
import { plateTypes, dimensions } from "../src/plate-view.ts";
import { loadSettings, saveSettings, type HeatSettings } from "../src/batch-settings.ts";
import { localViews } from "../src/batch-views.ts";
const sample = (id: string, events: number | null, well = "A1"): BatchSample => ({
  id,
  name: id,
  events,
  well,
  plate: "P",
  group: "",
  time: "",
  populations: [],
});
const samples = [sample("z", 1), sample("a", 0), sample("c", null), sample("d", 6, "P24")];
const source: BatchSource = { id: "workspace", saved: false, samples };
const l = (s: string) => s;
test("Shared wells use first in source order, never pool or substitute missing results", () => {
  const first = mapPlate(samples, "P", 96);
  assert.equal(first.wells[0].selected?.id, "z");
  assert.equal(heatSeries(first, defaults).values[0], 1);
  for (const [tube, value] of [
    [2, 0],
    [3, null],
    [4, null],
  ] as const) {
    const grid = mapPlate(samples, "P", 96, [["A1", tube]]);
    assert.equal(heatSeries(grid, defaults).values[0], value);
  }
  assert.equal(heatSeries(mapPlate([samples[0], samples[0]], "P", 96), defaults).valid, 0);
});
test("Rack geometry and CSV attribution agree with heat color and missing values", () => {
  assert.equal(heatDefault(samples, "P"), 384);
  for (const type of plateTypes) {
    const [r, c] = dimensions(type);
    const grid = mapPlate(samples, "P", [r, c], [["A1", 2]]);
    assert.equal(grid.wells.length, r * c);
    assert.equal(grid.outside, type === 384 ? 0 : 1);
    const cfg = { ...defaults, mode: "threshold" as const, threshold: "0" };
    const series = heatSeries(grid, cfg);
    const rows = heatRows(source, "P", type, grid, [cfg], [series], () => "Total");
    assert.equal(rows.length, r * c + 1);
    assert.deepEqual(rows[1].slice(3, 14), [
      "a",
      "a",
      "selected",
      0,
      type,
      r,
      c,
      grid.outside,
      2,
      3,
      '["z","a","c"]',
    ]);
    assert.deepEqual(rows[1].slice(-2), [0, series.paint(0).fill]);
    assert.equal(rows[2][6], null);
  }
});
test("JSON and named views retain tube choices only with unchanged source mapping", async () => {
  const cfg: HeatSettings = {
    type: "heat",
    plate: "P",
    layout: "rack40v",
    stats: [defaults],
    labels: true,
    values: true,
    index: 0,
    actual: false,
    tubes: [["A1", 2]],
  };
  const text = saveSettings(source, cfg);
  assert.deepEqual(loadSettings(text, source, "heat", l), cfg);
  assert.throws(() => loadSettings(text, { ...source, samples: [...samples].reverse() }, "heat", l));
  for (const bad of [
    [["A1", 0]],
    [["A1", 4]],
    [["P24", 1]],
    [
      ["A1", 1],
      ["A1", 2],
    ],
    [["A1", 1.5]],
  ])
    assert.equal(validHeatLayout(samples, "P", cfg.layout, bad as [string, number][]), false);
  const session = {};
  const views = () => localViews(source, "heat", session, undefined, l);
  await (await views()).commit([{ name: "A", settings: cfg }]);
  assert.deepEqual((await views()).views[0].settings, cfg);
});
test("Filenames and BMP rows are portable", () => {
  assert.equal(
    heatFilePrefix({ ...source, id: "NCF · 文件.ncf · hash", saved: true }, "A/B", "P"),
    "文件_A_B_P",
  );
  assert.equal(heatFilePrefix(source, "Map", "P", "Trial.ncf"), "Trial_Map_P");
  const bmp = bmp24(1, 2, new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 255]));
  assert.equal(bmp.length, 62);
  assert.deepEqual([...bmp.slice(54)], [255, 0, 0, 0, 0, 0, 255, 0]);
});

test("Heat map copies keep distinct window and file names even at the length limit", () => {
  for (const title of ["Map", "A".repeat(58) + "🧪Test", "板".repeat(64)]) {
    for (const label of ["copy", "副本"]) {
      const first = heatDuplicateName(title, label, [title]);
      const second = heatDuplicateName(title, label, [title, first.toUpperCase()]);
      assert.ok(first.endsWith(" " + label) && second.endsWith(" " + label + " 2"));
      const names = [title, first, second, heatDuplicateName(first, label, [title, first, second])];
      assert.ok(names.every((n) => n.length <= 64 && !/[\ud800-\udfff]/u.test(n)));
      assert.equal(new Set(names.map((n) => heatFilePrefix(source, n, "Synthetic"))).size, 4);
    }
  }
});

test("Heat-map gate drops verify IDs and names in the current source", () => {
  const gate = { id: "g1", name: "T cells", count: 2, measurements: [], parentId: null, reason: null };
  const input = { ...source, samples: [{ ...samples[0], populations: [gate] }] };
  const read = (type: string, value: string, scope = input) =>
    droppedHeatGate(scope, (key) => (key === type ? value : ""));
  assert.equal(read(heatGateMime, "T cells"), gate.name);
  assert.equal(read("application/x-flow-batch-item", "gate:T cells"), gate.name);
  assert.equal(read("application/x-flow-gate", "g1"), gate.name);
  assert.equal(read("application/x-flow-gate", "g1", { ...input, saved: true }), undefined);
  assert.equal(
    read("application/x-flow-gate", "g1", { ...input, samples: [...input.samples, ...input.samples] }),
    undefined,
  );
  assert.equal(read(heatGateMime, "unknown"), undefined);
  assert.equal(read("text/plain", "T cells"), undefined);
});
test("Workspace gate drops bind the owner, gate ID and unique name before choosing counts", () => {
  const gate = { id: "g1", name: "P1", count: 2, measurements: [], parentId: null, reason: null };
  const a = { ...sample("one", 10), populations: [gate] };
  const b = { ...sample("two", 50, "A2"), populations: [{ ...gate, name: "Other", count: 20 }] };
  const live = { ...source, samples: [a, b] };
  assert.equal(workspaceHeatGate(live, a.id, gate), gate.name);
  assert.equal(workspaceHeatGate(live, b.id, gate), undefined);
  assert.equal(workspaceHeatGate(live, a.id, { ...gate, id: "g2" }), undefined);
  assert.equal(workspaceHeatGate(live, a.id, { ...gate, available: false }), undefined);
  assert.equal(workspaceHeatGate(live, a.id, { ...gate, name: "p1" }), undefined);
  for (const extra of [{ ...gate, id: "g2" }, { ...gate, name: "Other" }]) {
    const ambiguous = { ...source, samples: [{ ...a, populations: [gate, extra] }] };
    assert.equal(workspaceHeatGate(ambiguous, a.id, gate), undefined);
  }
  assert.equal(workspaceHeatGate({ ...source, samples: [a, a] }, a.id, gate), undefined);
  const data = new Map<string, string>([["application/x-flow-gate", gate.id]]);
  const transfer = { setData: (k: string, v: string) => { data.set(k, v); } };
  startHeatGateDrag(transfer, a.id, gate);
  const read = (k: string) => data.get(k) ?? "";
  assert.equal(droppedHeatGate(live, read), gate.name);
  assert.equal(read("application/x-flow-gate"), gate.id);
  assert.equal([...data.keys()].every((key) => heatGateTypes.includes(key)), true);
  const marker = [...data.values()][1];
  assert.ok(marker && !marker.includes(a.id) && !marker.includes(gate.name));
  const changed = { ...live, samples: [b] };
  assert.equal(droppedHeatGate(changed, read), undefined, "must not fall back to unrelated ID");
  startHeatGateDrag({ setData() {} }, b.id, b.populations[0]);
  assert.equal(droppedHeatGate(changed, read), undefined, "prior gesture invalidated");
  endHeatGateDrag();
  assert.equal(droppedHeatGate({ ...source, samples: [a] }, read), undefined, "expired marker rejected");
});
test("NCF drops bind the imported gate to its saved SD and ID, leaving raw values independent", () => {
  const gate = { id: "3", name: "P1", count: 10, measurements: [], parentId: null, reason: null };
  const a = { ...sample("1", 50), populations: [gate] };
  const b = { ...sample("2", 70, "A2"), populations: [{ ...gate, name: "Other" }] };
  const saved = { ...source, saved: true, samples: [a, b] };
  const ref = { id: "ncf-1-g3", name: gate.name, count: 42 };
  const name = workspaceHeatGate(saved, "workspace", ref);
  assert.equal(name, gate.name);
  const change = heatCountChange([defaults], 0, name!, false)!;
  const series = heatSeries(mapPlate(saved.samples, "P", 96), change.stats[0]);
  assert.deepEqual(series.values.slice(0, 2), [10, null]);
  for (const id of ["ncf-2-g3", "ncf-1-g4", "ncf-9-g3", "g3", "3"]) {
    assert.equal(workspaceHeatGate(saved, "workspace", { ...ref, id }), undefined);
  }
  assert.equal(workspaceHeatGate(saved, "workspace", { ...ref, name: "Other" }), undefined);
  const dup = { ...a, populations: [gate, { ...gate, id: "4" }] };
  assert.equal(workspaceHeatGate({ ...saved, samples: [dup] }, "workspace", ref), undefined);
});
test("Drops replace the indicated statistic or append, never mutate other slots or exceed four", () => {
  const items = [
    defaults,
    { ...defaults, palette: "warm" as const, parameter: "VL1", metric: "median" as const },
  ];
  const change = heatCountChange(items, 1, "T cells", false)!;
  assert.equal(change.index, 1);
  assert.equal(change.stats[0], items[0]);
  assert.equal(items[1].metric, "median");
  assert.deepEqual(change.stats[1], { ...defaults, metric: "count", gate: "T cells", palette: "warm" });
  assert.equal(heatCountChange([], 0, "first", false)?.stats.length, 1);
  assert.equal(heatCountChange(items, 0, "T cells", true)?.index, 2);
  assert.equal(heatCountChange([...items, ...items], 1, "T cells", true), undefined);
  assert.equal(heatCountChange(items, 99, "T cells", false), undefined);
});

import { heatExtension, heatFormats, heatRasterSize } from "../src/heat-output.ts";
test("heat map output keeps all legacy extensions and offers SVG and PowerPoint", () => {
  assert.deepEqual(heatFormats.map(heatExtension), ["png","jpg","bmp","gif","tif","emf","svg","pptx"]);
});
test("heat map clipboard and slide fallbacks use the same bounded dimensions", () => {
  assert.deepEqual(heatRasterSize(740, 316), {width:1480, height:632});
  for (const [w,h] of [[6900,7400], [500,12400], [19000,310], [600,1600]]) {
    const {width,height} = heatRasterSize(w,h);
    assert.ok(width * height <= 16000000 && width <= 16384 && height <= 16384);
    assert.ok(Math.abs(width*h-height*w) < w+h);
  }
  for (const n of [0, -1, NaN, Infinity]) assert.throws(() => heatRasterSize(100,n));
});

function proliferation(id: string, g3: number | null, status: BatchFit["status"] = "ok"): BatchFit {
  return {
    id, name: "Study", linkId: "link-" + id, mode: "proliferation", model: "Standard",
    parameter: "FL1", gateId: null, path: [], series: "series", status,
    values: {
      [fitKey("proliferation", "freq_g0")]: 10,
      [fitKey("proliferation", "freq_g3")]: g3,
    },
  };
}

test("Heat fit choices use measured generations on selected tubes, including true zeros", () => {
  const a = proliferation("a", null), b = proliferation("b", 0);
  const tubes = [
    { ...sample("a", 5), fits: [a] },
    { ...sample("b", 6), fits: [b] },
    { ...sample("c", 3, "A2"), fits: [proliferation("c", 7, "stale")] },
    { ...sample("d", 8, "A3"), fits: [proliferation("d", 9), proliferation("e", 3)] },
  ];
  const choices = (tube: number) => {
    const grid = mapPlate(tubes, "P", 6, [["A1", tube]]);
    const selected = grid.wells.flatMap(w => w.selected ? [w.selected] : []);
    return heatFitSeries({ ...source, samples: selected }, "proliferation", l)[0];
  };
  assert.deepEqual(choices(1).metrics, ["freq_g0"]);
  assert.deepEqual(choices(2).metrics, ["freq_g0", "freq_g3"]);
  const invalid = heatFitSeries({ ...source, samples: tubes.slice(2) }, "proliferation", l)[0];
  assert.equal(invalid.ready, false);
  assert.deepEqual(invalid.metrics, []);
});

test("A missing generation leaves a valid fit intact and is identifiable in CSV and tooltips", () => {
  const a = proliferation("a", null), b = proliferation("b", 0);
  const src = {
    ...source, samples: [
      { ...sample("a", 5), fits: [a] },
      { ...sample("b", 6, "A2"), fits: [b] },
      { ...sample("c", 7, "A3"), fits: [proliferation("c", 9, "stale")] },
    ],
  };
  const plots = new Map([[a, "Plot A"], [b, "Plot B"]]);
  const grid = mapPlate(src.samples, "P", 6);
  const fit = { mode: "proliferation" as const, series: "series", key: "freq_g3" };
  const stat = { ...defaults, fit };
  const series = heatSeries(grid, stat);
  const rows = heatRows(src, "P", 6, grid, [stat], [series], () => "Gen 3", [2], plots);
  assert.deepEqual(series.values.slice(0, 3), [null, 0, null]);
  assert.deepEqual(rows[0].slice(-2), ["3 · fit_plot", "3 · metric_status"]);
  assert.equal(rows[1][rows[0].indexOf("3 · fit_status")], "ok");
  assert.deepEqual(rows[1].slice(-2), ["Plot A", "metric_unavailable"]);
  assert.deepEqual(rows[2].slice(-2), ["Plot B", "ok"]);
  assert.deepEqual(rows[3].slice(-2), [null, "stale"]);
  assert.deepEqual(rows[4].slice(-2), [null, null]);
  const match = matchFit(src.samples[0], fit);
  assert.equal(heatFitHint(match, null, false, l), "Metric unavailable");
  assert.equal(heatMetricStatus(match, null, true), "formula_unavailable");
  assert.equal(heatMetricStatus(match, 0, true), "ok");
});

test("Plot labels follow a unique visible host for the same sample, record and link only", () => {
  const a = proliferation("a", 4), b = proliferation("b", 6);
  const src = {
    ...source, samples: [
      { ...sample("a", 5), fits: [a] },
      { ...sample("b", 6, "A2"), fits: [b] },
    ],
  };
  const plot = (name: string, id = "1", visible = true) => ({ id, name, visible });
  const owners = (first = [plot("Plot A")], second = [plot("Plot B")]) =>
    [{ id: "a", plots: first }, { id: "b", plots: second }] as Sample[];
  const view = (sample: string, fit: BatchFit, plot = "1") => ({
    sample, plot, link: fit.linkId,
    record: { id: fit.id, linkId: fit.linkId, input: { sample_id: sample } },
  }) as FitView;
  const views = new Map([["a", view("a", a)], ["b", view("b", b)]]);
  const plots = heatPlotNames(src, owners(), views);
  assert.deepEqual([...plots], [[a, "Plot A"], [b, "Plot B"]]);
  const shared = (map: Map<BatchFit, string>) => heatFitSeries(src, "proliferation", l, map)[0].plot;
  assert.equal(shared(plots), undefined);
  assert.equal(shared(heatPlotNames(src, owners(undefined, [plot("Plot A")]), views)), "Plot A");
  assert.equal(shared(heatPlotNames(src, owners(undefined, []), views)), undefined);
  assert.equal(heatPlotNames(src, owners([plot("Plot A"), plot("Plot A", "2")]), views).has(a), false);
  assert.equal(heatPlotNames(src, owners([plot("Plot A", "1", false)]), views).has(a), false);
  assert.equal(heatPlotNames(src, owners(), new Map([["a", view("a", b)]])).size, 0);
  assert.equal(heatPlotNames(src, owners(), new Map([["a", view("a", { ...a, id: "old" })]])).size, 0);
  assert.equal(heatPlotNames(src, owners(), new Map([["a", view("a", { ...a, linkId: "other" })]])).size, 0);
  assert.equal(heatPlotNames({ ...src, saved: true }, owners(), views).size, 0);
  views.set("a2", view("a", a, "2"));
  assert.equal(heatPlotNames(src, owners([plot("Plot A"), plot("Also A", "2")]), views).has(a), false);
});

test("live heat map keeps the user-selected tube through alias edits, adjacent moves and insertions", () => {
  const session = {};
  const list = [sample("front", 10, "A3"), sample("first", 20), sample("chosen", 30), sample("other", 40, "B2")];
  const origin = { ...source, samples: list };
  const pane = heatAssignments(origin, session, list);
  const second = pane.remember("P", 6, [["A1", 2]]);
  const first = pane.remember("P", 12, []);
  const renamed = list.map(s => ({ ...s, name: "Twin", sourceName: s.name }));
  const state = (samples: typeof renamed) => heatAssignments({ ...source, samples }, session, samples);
  assert.deepEqual(state(renamed).resolve("P", second), { layout: 6, tubes: [["A1", 2]], moved: [] });
  renamed[3].well = "B3";
  assert.deepEqual(state(renamed).resolve("P", second), { layout: 6, tubes: [["A1", 2]], moved: [] });
  renamed[0].well = "A1";
  assert.deepEqual(state(renamed).resolve("P", first), { layout: 12, tubes: [], moved: [] });
  const moved = state(renamed).resolve("P", second)!;
  assert.deepEqual(moved.tubes, [["A1", 3]]);
  const grid = mapPlate(renamed, "P", 6, moved.tubes);
  assert.equal(grid.wells[0].selected?.id, "chosen");
  assert.equal(heatSeries(grid, defaults).values[0], 30);
  renamed[2].well = "B1";
  assert.deepEqual(state(renamed).resolve("P", second), { layout: 6, tubes: [], moved: ["A1"] });
  renamed[2].well = "A1";
  assert.deepEqual(state(renamed).resolve("P", second), moved);
});

test("heat selection belongs to a source, its plate and session, never a matching label or another snapshot", () => {
  const session = {};
  const index = heatAssignments(source, session, samples);
  const chosen = index.remember("P", 384, [["A1", 2]]);
  assert.deepEqual(index.resolve("P", index.remember("P", 6, [["A1", 1]]))?.tubes, [["A1", 1]]);
  assert.equal(index.resolve("Q", chosen), undefined);
  assert.equal(heatAssignments(source, {}, samples).resolve("P", chosen), undefined);
  for (const changed of [
    { ...source, id: "new source" },
    { ...source, saved: true },
    { ...source, samples: samples.slice(1) },
    { ...source, samples: [...samples].reverse() },
    { ...source, samples: samples.map(s => ({ ...s, name: s.name + " replacement" })) },
  ]) assert.equal(heatAssignments(changed, session, changed.samples).resolve("P", chosen), undefined);
  const saved = { ...source, saved: true };
  const snapshot = heatAssignments(saved, session, samples);
  const otherLive = samples.map(s => ({ ...s, name: "New label" }));
  const fileSelected = snapshot.remember("P", 96, [["A1", 2]]);
  assert.deepEqual(heatAssignments(saved, session, otherLive).resolve("P", fileSelected),
    { layout: 96, tubes: [["A1", 2]], moved: [] });
});

test("Outside wells suggest a containing plate without changing source, order, shared tubes or other plates", () => {
  const s = [sample("one", 1), sample("two", 2, "B12"), sample("three", 3, "B12"),
    { ...sample("other", 4, "P24"), plate: "Q" }];
  const copy = structuredClone(s);
  assert.deepEqual(heatOutsideLayout(s, "P", 6), { wells: ["B12"], fit: 96 });
  assert.deepEqual(heatOutsideLayout(s, "P", 96), { wells: [], fit: undefined });
  assert.deepEqual(heatOutsideLayout(s, "Q", 96), { wells: ["P24"], fit: 384 });
  assert.equal(heatOutsideLayout([sample("wide", 2, "A8")], "P", "rack40v").fit, 96);
  assert.equal(heatOutsideLayout([...s, sample("bad", 0, "Q7")], "P", 6).fit, undefined);
  assert.equal(heatOutsideLayout([...s, sample("missing", 0, "")], "P", 6).fit, undefined);
  assert.deepEqual(s, copy);
});
