import test from "node:test";
import assert from "node:assert/strict";
import {
  addLayers,
  histogramProfile,
  overlayHistogram,
  matchingSampleLayers,
  maxOverlayLayers,
  overlaySources,
  overlayProjections,
  overlayAxisOptions,
} from "../src/overlay-data.ts";
import type { PlotData, PlotState, Sample, Workspace } from "../src/types";

function fixture(histogram = false) {
  const plot: PlotState = {
    id: "p",
    name: "Plot 1",
    visible: true,
    order: 0,
    kind: histogram ? "histogram" : "scatter",
    population_gate_id: null,
    selected_gate_id: histogram ? null : "g",
    settings: {
      x: 0,
      y: 1,
      max_points: 20000,
      x_transform: { type: "logicle", t: 262144, m: 4.5, w: 0.5, a: 0 },
      y_transform: { type: "asinh", cofactor: 150 },
    },
  };
  const sample = {
    id: "s",
    name: "Primary",
    plots: [plot],
    gates: [{ id: "g", name: "P1", parent_id: null }],
    channels: [
      { name: "A", label: "a", range: 262144 },
      { name: "B", label: "b", range: 262144 },
    ],
  } as Sample;
  const data: PlotData = {
    total: 5,
    shown: histogram ? 0 : 3,
    bounds: [0, 1, 0, 4],
    points: histogram
      ? []
      : [
          [0, 1, true],
          [1, 2, true],
          [0, 3, false],
        ],
    histogram: histogram
      ? {
          bins: [
            { x0: 0, x1: 0.5, count: 4 },
            { x0: 0.5, x1: 1, count: 1 },
          ],
          included: 5,
          excluded: 0,
        }
      : null,
  };
  const other = structuredClone(sample);
  other.id = "s2";
  other.plots[0].id = "p2";
  other.name = "Secondary";
  const second = structuredClone(data);
  second.bounds[1] = 2;
  if (second.histogram)
    second.histogram.bins = [
      { x0: 0, x1: 1, count: 4 },
      { x0: 1, x1: 2, count: 1 },
    ];
  const w = {
    samples: [sample, other],
    plot_views: [
      { id: "p", sample_id: "s", data, gates: [] },
      { id: "p2", sample_id: "s2", data: second, gates: [] },
    ],
  } satisfies Pick<Workspace, "plot_views" | "samples">;
  return { sample, plot, w, other, second };
}

test("scatter layers use only engine-provided population and gate previews, preserving source arrays", () => {
  const { sample, plot, w } = fixture();
  const original = structuredClone(w);
  const items = overlaySources(w, sample, plot);
  assert.deepEqual(
    items.map((i) => [i.sample.id, i.gate, i.count]),
    [
      ["s", null, 3],
      ["s", "P1", 2],
      ["s2", null, 3],
      ["s2", "P1", 2],
    ],
  );
  assert.deepEqual(matchingSampleLayers(items, ["s2", "s2", "unknown"]), [items[2].id]);
  assert.deepEqual(matchingSampleLayers(items.slice(1), ["s2"]), [items[3].id]);
  assert.deepEqual(matchingSampleLayers(items.slice(1, 3), ["s2"]), [items[2].id]);
  assert.deepEqual(w, original);
});

test("scatter overlays reject incompatible axes, malformed points and stale or unavailable data", () => {
  const { sample, plot, w, other, second } = fixture();
  const items = () => overlaySources(w, sample, plot).filter((item) => item.sample === other).length;
  const p = other.plots[0];
  assert.equal(items(), 2);
  p.settings.y_transform = { type: "asinh", cofactor: 5 };
  assert.equal(items(), 0);
  p.settings.y_transform = plot.settings.y_transform;
  p.settings.x_transform = { type: "logicle", t: 262144, m: 4.5, w: 0.6, a: 0 };
  assert.equal(items(), 0);
  p.settings.x_transform = plot.settings.x_transform;
  other.channels[0].label = "z";
  assert.equal(items(), 0);
  other.channels[0].label = "a";
  other.channels.reverse();
  p.settings.x = 1;
  p.settings.y = 0;
  assert.equal(items(), 2);
  other.channels.push({ ...other.channels[0] });
  assert.equal(items(), 0);
  other.channels.pop();
  other.unavailable_channels = { 1: "missing" };
  assert.equal(items(), 0);
  other.unavailable_channels = {};
  second.available = false;
  assert.equal(items(), 0);
  second.available = true;
  second.plot_id = "wrong";
  assert.equal(items(), 0);
  second.plot_id = "p2";
  second.points[1][0] = NaN;
  assert.equal(items(), 0);
});

test("histograms retain independent bin edges and reject inconsistent counts or overlaps", () => {
  const { sample, plot, w, other, second } = fixture(true);
  const items = () => overlaySources(w, sample, plot);
  other.plots[0].settings.y_transform = { type: "linear" };
  assert.equal(items().length, 2);
  assert.deepEqual(
    items().map((item) => item.data.histogram?.bins[1].x1),
    [1, 2],
  );
  const h = second.histogram!;
  h.bins[0].x1 = 1.5;
  assert.equal(items().length, 1);
  h.bins[0].x1 = 1;
  h.bins[0].count = 14;
  assert.equal(items().length, 1);
});

test("normalization uses each histogram's own peak, including after optional smoothing", () => {
  const h = fixture(true).second.histogram!;
  const original = structuredClone(h);
  assert.deepEqual(histogramProfile(h, true, false), { values: [100, 25], peak: 100 });
  assert.deepEqual(histogramProfile(h, false, true), { values: [3.25, 1.75], peak: 3.25 });
  assert.equal(histogramProfile(h, true, true).values[0], 100);
  assert.deepEqual(h, original);
});

test("overlay baselines span only visible profiles without changing their per-layer scale", () => {
  const a = fixture(true).second.histogram!;
  const b = structuredClone(a);
  b.bins[0].count = 2;
  b.bins[1].count = 8;
  const empty = structuredClone(a);
  empty.bins.forEach(bin => { bin.count = 0; });
  const data = [a, b, empty];
  const copy = structuredClone(data);
  for (const [style, shift, factor] of [["overlaid", 0, 1], ["half", .5, 2], ["offset", 1, 3]] as const) {
    const normalized = overlayHistogram(data, { style, normalize: true, smooth: false });
    assert.deepEqual([normalized.shift, normalized.factor, normalized.peak], [shift, factor, 100]);
    assert.deepEqual(normalized.profiles.map(p => p.values), [[100, 25], [25, 100], [0, 0]]);
    const counts = overlayHistogram(data, { style, normalize: false, smooth: true });
    assert.equal(counts.peak, 7);
    assert.deepEqual(counts.profiles.map(p => p.values), [[3.25, 1.75], [3.5, 6.5], [0, 0]]);
    assert.equal(overlayHistogram([a], { style, normalize: true, smooth: false }).factor, 1);
  }
  assert.deepEqual(data, copy);
});

test("adding layers is bounded, duplicate-free and immutable", () => {
  const initial = addLayers([], ["A", "B", "A"]);
  const rows = addLayers(
    initial,
    Array.from({ length: 50 }, (_, i) => String(i)),
  );
  assert.equal(rows.length, maxOverlayLayers);
  assert.equal(new Set(rows.map((row) => row.color)).size, maxOverlayLayers);
  assert.deepEqual(
    initial.map((r) => r.id),
    ["A", "B"],
  );
});

test("overlay selectors retain the other axis where possible and never invent unsampled channel pairs", () => {
  const { plot, sample, w } = fixture();
  const add = (id: string, x: number, y: number) => {
    const p = structuredClone(plot);
    p.id = id;
    p.settings.x = x;
    p.settings.y = y;
    sample.plots.push(p);
    w.plot_views.push({ ...w.plot_views[0], id });
    return p;
  };
  const y0 = add("y0", 0, 0);
  const both = add("both", 1, 0);
  add("same", 0, 0);
  add("hidden", 1, 1).visible = false;
  const invalid = add("invalid", 9, 1);
  const otherScale = add("different", 0, 1);
  otherScale.settings.x_transform = { type: "log10" };
  const original = structuredClone(w);
  const choices = overlayProjections(w, sample, plot);
  assert.deepEqual(
    choices.map((p) => p.id),
    [plot.id, y0.id, both.id, otherScale.id],
  );
  assert.deepEqual(overlayAxisOptions(choices, plot, "x"), [plot, both, otherScale]);
  assert.deepEqual(overlayAxisOptions(choices, y0, "x"), [y0, both, otherScale]);
  assert.deepEqual(overlayAxisOptions(choices, both, "y"), [plot, both]);
  assert.deepEqual(overlayAxisOptions(choices, otherScale, "y"), [otherScale, y0]);
  assert.deepEqual(w, original);
  assert.deepEqual(overlaySources(w, sample, invalid), []);
});

test("histogram axis choices use the X scale only and exclude unavailable or missing data", () => {
  const { plot, sample, w } = fixture(true);
  const next = structuredClone(plot);
  next.id = "q";
  next.settings.y = 0;
  sample.plots.push(next);
  assert.deepEqual(overlayAxisOptions([plot], plot, "y"), []);
  assert.deepEqual(overlayProjections(w, sample, plot), [plot]);
  const view = { ...w.plot_views[0], id: next.id, data: { ...w.plot_views[0].data, available: true } };
  w.plot_views.push(view);
  assert.deepEqual(overlayProjections(w, sample, plot), [plot]);
  next.settings.x = 1;
  assert.deepEqual(overlayProjections(w, sample, plot), [plot, next]);
  view.data.available = false;
  assert.deepEqual(overlayProjections(w, sample, plot), [plot]);
});
