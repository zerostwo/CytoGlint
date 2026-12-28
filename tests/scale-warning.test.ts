import { gridWarningData, type GridContext } from "../src/bivariate-statistics.ts";
import type { BiVariatePreview } from "../src/bivariate-compensation.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { factoryOptions } from "../src/analysis-options.ts";
import { scaleAlert, type ScaleData } from "../src/scale-warning.ts";
import type { ScaleDetail } from "../src/types";

const detail: ScaleDetail = {
  total: 100, outside: 15, upper: 6, saturated: 3, affected: 19,
  x: { below: 3, above: 4, invalid: 1, upper: 3, limit: 65536, saturated: null },
  y: { below: 1, above: 8, invalid: 2, upper: 5, limit: 1024, saturated: 3 },
};
const plot: ScaleData = {
  points: [[0, 0, true]], shown: 1, sampled: 1,
  bounds: [0, 1, 0, 1], total: 900, population_total: 100,
  scale_counts: { total: 100, outside: 15 }, scale_detail: detail,
};
const warn = (d: ScaleData, threshold = 1) => scaleAlert(d, { ...factoryOptions, threshold });
const clean = { below: 0, above: 0, invalid: 0, upper: null, limit: null, saturated: null };
const clear: ScaleData = { ...plot, scale_counts: { total: 100, outside: 0 }, scale_detail: {
  total: 100, outside: 0, affected: 0, x: clean, y: clean, upper: null, saturated: null,
} };

test("Scale detail applies inclusive thresholds to the deduplicated union in the plotted population", () => {
  const result = warn(plot, 19);
  assert.equal(result?.percent, 19);
  assert.equal(result?.affected, 19);
  assert.equal(result?.outside, 15);
  assert.equal(result?.detail, detail);
  assert.equal(result?.preview, false);
  assert.equal(warn(plot, 19.001), undefined);
  const options = { ...factoryOptions, warning: "count" as const };
  assert.equal(scaleAlert(plot, { ...options, threshold: 19 })?.affected, 19);
  assert.equal(scaleAlert(plot, { ...options, threshold: 20 }), undefined);
  assert.equal(scaleAlert(plot, { ...factoryOptions, warning: "none" }), undefined);
});

test("Scale detail warns on explicit saturation alone, without inferring it from a raw limit", () => {
  const flagged = { ...clear.scale_detail!, x: { ...clean, saturated: 8 }, saturated: 8, affected: 8 };
  assert.equal(warn({ ...clear, scale_detail: flagged })?.detail?.saturated, 8);
  const raw = { ...clear.scale_detail!, x: { ...clean, upper: 6, limit: 4096 }, upper: 6, affected: 6 };
  assert.equal(warn({ ...clear, scale_detail: raw })?.detail?.saturated, null);
  const zero = { ...raw, x: { ...raw.x, saturated: 0 }, saturated: 0 };
  assert.equal(warn({ ...clear, scale_detail: zero })?.detail?.saturated, 0);
  assert.equal(warn(clear), undefined);
});

test("Scale detail counts recent contour exclusions using their transformed grid and recent denominator", () => {
  const data: ScaleData = { ...plot, scale_counts: undefined, full_population_total: 800, contour: {
    population_total: 100, included: 85, excluded: 13, transform_excluded: 2,
    grid_size: 256, levels: [], lines: [], outliers: [],
  } };
  assert.equal(warn(data)?.detail, detail);
  assert.equal(warn(data)?.total, 100);
  assert.equal(warn(data)?.preview, false);
  for (const transform_excluded of [1, 4]) {
    const contour = { ...data.contour!, transform_excluded, excluded: 15 - transform_excluded };
    assert.equal(warn({ ...data, contour })?.detail, undefined);
    assert.equal(warn({ ...data, contour })?.affected, 15);
  }
});

test("Scale detail only uses the histogram signal axis and cross-checks transform counts", () => {
  const data: ScaleData = {
    ...plot, scale_counts: undefined,
    histogram: { bins: [], included: 92, excluded: 8, range_excluded: 7, transform_excluded: 1 },
    scale_detail: { ...detail, y: null, outside: 8, upper: 3, saturated: null, affected: 9 },
  };
  assert.equal(warn(data)?.detail?.y, null);
  assert.equal(warn(data)?.affected, 9);
  const unexpectedY = { ...data.scale_detail!, y: clean };
  assert.equal(warn({ ...data, scale_detail: unexpectedY })?.affected, 8);
  const wrongSplit = { ...data.histogram!, range_excluded: 6, transform_excluded: 2 };
  assert.equal(warn({ ...data, histogram: wrongSplit })?.detail, undefined);
  assert.equal(warn({ ...data, histogram: wrongSplit })?.affected, 8);
});

test("Scale detail rejects malformed counts, limits, overlaps and missing axes without suppressing legacy warnings", () => {
  for (const patch of [
    { total: 101 }, { outside: 14 }, { upper: 9 }, { saturated: 2 }, { upper: null }, { y: null },
    { affected: 14 }, { affected: 25 }, { affected: 17.2 }, { saturated: null },
    { x: { ...detail.x, above: -1 } }, { x: { ...detail.x, invalid: NaN } },
    { x: { ...detail.x, below: 20 } }, { x: { ...detail.x, upper: null } },
    { x: { ...detail.x, limit: Infinity } }, { y: { ...detail.y!, limit: null } },
    { x: { ...detail.x, limit: 0 } }, { y: { ...detail.y!, saturated: -3 } },
    { x: { ...detail.x, below: 0, above: 0 } },
  ]) {
    const data = { ...plot, scale_detail: { ...detail, ...patch } };
    assert.equal(warn(data)?.detail, undefined, JSON.stringify(patch));
    assert.equal(warn(data)?.affected, 15);
    assert.equal(warn(data, 16), undefined);
  }
  assert.equal(warn({ ...clear, scale_detail: detail }), undefined);
  assert.equal(warn({ ...plot, scale_detail: undefined })?.affected, 15);
  assert.equal(warn({ ...plot, available: false }), undefined);
});

test("Scale detail never treats a bounded candidate or ordinary sampled points as full raw signals", () => {
  const bounded = warn({ ...plot, population_total_is_preview: true });
  assert.equal(bounded?.detail, undefined);
  assert.equal(bounded?.preview, true);
  assert.equal(bounded?.affected, 15);
  const preview: ScaleData = { ...plot, scale_counts: undefined, points: [[0, 5, true]] };
  assert.equal(warn(preview)?.detail, undefined);
  assert.equal(warn(preview)?.affected, 1);
  assert.equal(warn(preview)?.preview, true);
  const points: ScaleData["points"] = Array.from({ length: 100 }, (_, i) => [0, i < 15 ? 5 : 0, true]);
  const all = warn({ ...preview, points, shown: 100, sampled: 100 });
  assert.equal(all?.preview, false);
  assert.equal(all?.detail, undefined);
  assert.equal(all?.affected, 15);
});

const ctx: GridContext = { sampleId: "s", sample: "Test", gate: "Box", plotType: "scatter", plotsOnly: false };
function grid(extra: Partial<ScaleData> = {}): BiVariatePreview {
  return { sample_id: "s", mode: "editing", sample_total: 900, population_total: 400, preview_events: 100,
    panels: [{ x: 1, y: 2, data: { ...plot, sample_id: "s", sample_total: 900, population_total: 400, ...extra } }] };
}

test("matrix thresholds compare the deduplicated union with the accepted window only", () => {
  const preview = grid();
  const d = gridWarningData(preview, ctx).get("1:2")!;
  assert.equal(preview.panels[0].data.population_total, 400);
  assert.equal(d.full_population_total, 400);
  assert.equal(warn(d, 19)?.percent, 19);
  assert.equal(warn(d, 19)?.detail, detail);
  assert.equal(warn(d, 19.1), undefined);
  assert.equal(scaleAlert(d, { ...factoryOptions, warning: "count", threshold: 19 })?.affected, 19);
  assert.equal(scaleAlert(d, { ...factoryOptions, warning: "none" }), undefined);
  assert.equal(warn(gridWarningData(grid({scale_detail: undefined}), ctx).get("1:2")!)?.affected, 15);
});

test("matrix warnings ignore missing, wrong-window, ambiguous and inconsistent counts", () => {
  const counts = Array(128**2).fill(0);
  counts[7] = 85;
  const event_grid = { size: 128, included: 85, invalid: 5, outside: 10, counts };
  assert.equal(warn(gridWarningData(grid({event_grid}), ctx).get("1:2")!)?.affected, 19);
  const duplicate = grid();
  duplicate.panels.push(duplicate.panels[0]);
  for (const preview of [duplicate, grid({scale_counts: undefined}), grid({sample_id:"other"}),
    grid({scale_counts:{total:400,outside:15}}), grid({event_grid, scale_counts:{total:100,outside:16}})]) {
    assert.equal(gridWarningData(preview, ctx).size, 0);
  }
});
