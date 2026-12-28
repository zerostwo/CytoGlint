import type { PlotData, ScaleAxisDetail } from "./types";
import type { AnalysisOptions } from "./analysis-options";

export type ScaleData = PlotData & {
  display_excluded?: number;
  sampled?: number;
  histogram?: NonNullable<PlotData["histogram"]> & { range_excluded?: number; transform_excluded?: number } | null;
};
const cache = new WeakMap<ScaleData, { outside: number; total: number; preview: boolean }>();
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
export function scaleCounts(data: ScaleData) {
  if (data.available === false || data.spectrum) return;
  const saved = cache.get(data);
  if (saved) return saved;
  const group = data.population_total, full = data.full_population_total;
  const sampled = !data.histogram && !data.contour && !data.scale_counts;
  if (!count(data.total) || (group != null && (!count(group) || group > data.total)) ||
      (!sampled && full != null && (!count(full) || full > data.total || group == null || full < group))) return;
  let total: number, outside: number;
  if (data.histogram) {
    total = data.histogram.included + data.histogram.excluded;
    outside = data.histogram.excluded;
  } else if (data.contour) {
    const c = data.contour;
    if (!count(c.excluded) || !count(c.transform_excluded ?? 0)) return;
    outside = c.excluded + (c.transform_excluded ?? 0);
    total = outside + c.included;
    if (c.population_total != null && c.population_total !== total) return;
  } else if (data.scale_counts !== undefined) {
    const exact = data.scale_counts;
    if (!exact || group == null || exact.total !== group) return;
    ({ outside, total } = exact);
  } else {
    const skipped = data.display_excluded ?? 0;
    total = data.sampled ?? data.points.length + skipped;
    if (!count(skipped) || total !== data.points.length + skipped) return;
    const [l, r, b, t] = data.bounds;
    if (![l, r, b, t].every(Number.isFinite) || l >= r || b >= t) return;
    outside = skipped;
    for (const [x, y] of data.points) if (!(x >= l && x <= r && y >= b && y <= t)) outside++;
  }
  if (!count(total) || !count(outside) || !total || outside > total || total > (group ?? data.total)) return;
  // The contour grid covers every event in the requested window, even if
  // only a few points were returned for drawing. Legacy points may be sampled.
  const preview = data.population_total_is_preview === true || total !== group ||
    (sampled && full != null && full !== total);
  const counts = { outside, total, preview };
  cache.set(data, counts);
  return counts;
}

// Only report a split when both components are present and reconcile. The
// combined scatter count can't be partitioned using the drawing preview.
export function scaleExclusions(data: ScaleData) {
  const value = scaleCounts(data);
  if (!value) return;
  const range = data.histogram?.range_excluded ?? data.contour?.excluded;
  const transform = data.histogram?.transform_excluded ?? data.contour?.transform_excluded;
  if (range == null || transform == null || !count(range) || !count(transform) ||
      range + transform !== value.outside) return;
  return { range, transform };
}

function validAxis(axis: ScaleAxisDetail, total: number) {
  if (!axis || !count(axis.below) || !count(axis.above) || !count(axis.invalid) ||
      axis.below + axis.above + axis.invalid > total) return false;
  if (axis.saturated !== null && (!count(axis.saturated) || axis.saturated > total)) return false;
  if (axis.limit === null) return axis.upper === null;
  return Number.isFinite(axis.limit) && axis.limit > 0 && axis.upper !== null &&
    count(axis.upper) && axis.upper <= total;
}

// Axis exclusions can overlap each other, raw upper limits and instrument flags.
// Their union must be supplied by the engine before discarding event identities.
function validUnion(total: number, union: number | null, parts: (number | null)[]) {
  const known = parts.filter((n): n is number => n !== null);
  if (!known.length) return union === null;
  return union !== null && count(union) && union <= total && union >= Math.max(...known) &&
    union <= known.reduce((sum, n) => sum + n, 0);
}

function checkedDetail(data: ScaleData, outside: number, total: number) {
  const d = data.scale_detail;
  if (!d || d.total !== total || d.outside !== outside || total !== data.population_total) return;
  if (!data.histogram && !data.contour && !data.scale_counts) return;
  if (!validAxis(d.x, total) || (data.histogram ? d.y !== null : !d.y || !validAxis(d.y, total))) return;

  const axes = d.y ? [d.x, d.y] : [d.x];
  if (!validUnion(total, outside, axes.map(a => a.below + a.above + a.invalid)) ||
      !validUnion(total, d.upper, axes.map(a => a.upper)) ||
      !validUnion(total, d.saturated, axes.map(a => a.saturated)) ||
      !validUnion(total, d.affected, [outside, d.upper, d.saturated])) return;
  if (data.histogram || data.contour) {
    const split = scaleExclusions(data);
    if (!split || !validUnion(total, split.transform, axes.map(a => a.invalid))) return;
  }
  return d;
}

export function scaleAlert(data: ScaleData, options: AnalysisOptions) {
  if (options.warning === "none") return;
  const value = scaleCounts(data);
  if (!value) return;
  // Legacy engines and bounded previews can still warn about display exclusions.
  const detail = value.preview ? undefined : checkedDetail(data, value.outside, value.total);
  const affected = detail?.affected ?? value.outside;
  if (!affected) return;
  const percent = (100 * affected) / value.total;
  if ((options.warning === "count" ? affected : percent) < options.threshold) return;
  return { ...value, affected, detail, percent };
}
