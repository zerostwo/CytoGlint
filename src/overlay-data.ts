import type { PlotData, PlotState, Sample, Transform, Workspace } from "./types";

export const maxOverlayLayers = 8;
export interface OverlaySource {
  id: string;
  sample: Sample;
  plot: PlotState;
  gate: string | null;
  data: PlotData;
  selected: boolean;
  count: number;
}

export interface OverlayLayer {
  id: string;
  color: string;
  visible: boolean;
  opacity: number;
  marker?: "square" | "circle" | "cross";
  weight?: number;
}

const colors = ["#154fac", "#c54127", "#04865c", "#834baf", "#ad6806", "#158aa7", "#c43578", "#4c6526"];
export function addLayers(previous: OverlayLayer[], ids: string[]): OverlayLayer[] {
  const next = previous.slice();
  for (const id of ids) {
    if (next.length >= maxOverlayLayers || next.some((item) => item.id === id)) continue;
    const color = colors.find((color) => next.every((row) => row.color !== color)) ?? colors[next.length];
    next.push({ id, color, visible: true, opacity: 85 });
  }
  return next;
}

function sameScale(a: Transform, b: Transform) {
  if (a.type !== b.type) return false;
  if (a.type === "asinh") return b.type === "asinh" && a.cofactor > 0 && a.cofactor === b.cofactor;
  if (a.type === "logicle")
    return (
      b.type === "logicle" &&
      (["t", "w", "m", "a"] as const).every((k) => Number.isFinite(a[k]) && a[k] === b[k])
    );
  return a.type === "linear" || a.type === "log10";
}

function matchingAxis(a: Sample, p: PlotState, b: Sample, q: PlotState, axis: "x" | "y") {
  const ia = p.settings[axis],
    ib = q.settings[axis];
  const left = a.channels[ia],
    right = b.channels[ib];
  if (!left || !right || a.unavailable_channels?.[ia] || b.unavailable_channels?.[ib]) return false;
  if (!sameScale(p.settings[`${axis}_transform`], q.settings[`${axis}_transform`])) return false;
  if (a.id === b.id) return ia === ib;
  // Cross-sample channel order can differ. A repeated name with the same
  // marker is ambiguous and cannot safely identify a common measurement.
  const matches = (channel: typeof left) => channel.name === left.name && channel.label === left.label;
  return matches(right) && a.channels.filter(matches).length === 1 && b.channels.filter(matches).length === 1;
}

function validView(s: Sample, p: PlotState, d: PlotData) {
  if (
    !p.visible ||
    d.available === false ||
    (d.sample_id && d.sample_id !== s.id) ||
    (d.plot_id && d.plot_id !== p.id) ||
    d.contour ||
    d.spectrum
  )
    return false;
  if (p.population_gate_id && !s.gates.some((g) => g.id === p.population_gate_id && g.available !== false))
    return false;
  const [x0, x1, y0, y1] = d.bounds;
  if (!d.bounds.every(Number.isFinite) || x0 >= x1 || y0 >= y1) return false;
  if (p.kind === "scatter")
    return (
      !d.histogram &&
      d.points.length === d.shown &&
      d.points.length > 0 &&
      d.points.every(
        ([x, y, member]) => Number.isFinite(x) && Number.isFinite(y) && typeof member === "boolean",
      )
    );
  const h = d.histogram;
  if (!h || !h.bins.length || h.included <= 0) return false;
  let sum = 0;
  for (const [i, bin] of h.bins.entries()) {
    if (
      !Number.isFinite(bin.x0) ||
      !Number.isFinite(bin.x1) ||
      bin.x0 >= bin.x1 ||
      !Number.isSafeInteger(bin.count) ||
      bin.count < 0 ||
      (i && bin.x0 !== h.bins[i - 1].x1)
    )
      return false;
    sum += bin.count;
  }
  return sum === h.included;
}

// Overlay selectors switch between already rendered, compatible projections.
// Never splice two coordinate columns from independently sampled previews.
export function overlayProjections(w: Pick<Workspace, "plot_views">, sample: Sample, base: PlotState) {
  if (base.kind !== "scatter" && base.kind !== "histogram") return [];
  const results: PlotState[] = [];
  for (const p of [base, ...sample.plots]) {
    if (p.kind !== base.kind || results.some((q) => q.id === p.id)) continue;
    const d = w.plot_views.find((v) => v.id === p.id && v.sample_id === sample.id)?.data;
    if (
      !d ||
      !matchingAxis(sample, p, sample, p, "x") ||
      (p.kind === "scatter" && !matchingAxis(sample, p, sample, p, "y")) ||
      !validView(sample, p, d)
    )
      continue;
    if (
      !results.some(
        (q) =>
          matchingAxis(sample, q, sample, p, "x") &&
          (p.kind === "histogram" || matchingAxis(sample, q, sample, p, "y")),
      )
    )
      results.push(p);
  }
  return results;
}

export function overlayAxisOptions(plots: PlotState[], active: PlotState, axis: "x" | "y") {
  if (axis === "y" && active.kind === "histogram") return [];
  const other = axis === "x" ? "y" : "x";
  const matches = (p: PlotState, q: PlotState, a: "x" | "y") =>
    p.settings[a] === q.settings[a] && sameScale(p.settings[`${a}_transform`], q.settings[`${a}_transform`]);
  const choices: PlotState[] = [];
  for (const p of plots) {
    const i = choices.findIndex((q) => matches(p, q, axis));
    if (i === -1) choices.push(p);
    // Keep the opposite channel and exact transform when this pair exists.
    else if (matches(p, active, other)) choices[i] = p;
  }
  return choices;
}

// Only use immutable drawings provided by the current workspace. In particular,
// points[i][2] carries the engine's selected-gate flag, not arbitrary gate masks.
export function overlaySources(
  w: Pick<Workspace, "plot_views" | "samples">,
  base: Sample,
  plot: PlotState,
): OverlaySource[] {
  if (plot.kind !== "scatter" && plot.kind !== "histogram") return [];
  const result: OverlaySource[] = [];
  let primary: OverlaySource | undefined;
  for (const view of w.plot_views) {
    const sample = w.samples.find((s) => s.id === view.sample_id);
    const p = sample?.plots.find((p) => p.id === view.id);
    const d = view.data;
    if (
      !sample ||
      !p ||
      p.kind !== plot.kind ||
      !matchingAxis(base, plot, sample, p, "x") ||
      (p.kind === "scatter" && !matchingAxis(base, plot, sample, p, "y")) ||
      !validView(sample, p, d)
    )
      continue;
    const name = (gate: string | null) => sample.gates.find((g) => g.id === gate)?.name ?? null;
    const source: OverlaySource = {
      id: JSON.stringify([sample.id, p.id]),
      sample,
      plot: p,
      gate: name(p.population_gate_id),
      data: d,
      selected: false,
      count: d.histogram?.included ?? d.shown,
    };
    if (sample.id === base.id && plot.id === p.id) primary = source;
    else result.push(source);
    if (p.kind === "scatter" && p.selected_gate_id && p.selected_gate_id !== p.population_gate_id) {
      const gate = sample.gates.find((g) => g.id === p.selected_gate_id && g.available !== false);
      if (!gate || (p.population_gate_id && gate.parent_id !== p.population_gate_id)) continue;
      const count = d.points.reduce((n, point) => n + Number(point[2]), 0);
      if (count)
        result.push({
          ...source,
          id: JSON.stringify([sample.id, p.id, gate.id]),
          gate: gate.name,
          selected: true,
          count,
        });
    }
  }
  return primary ? [primary, ...result] : [];
}

export function matchingSampleLayers(sources: OverlaySource[], ids: string[]) {
  const matches: string[] = [];
  if (!sources.length || sources[0].gate === "") return matches;
  for (const id of new Set(ids)) {
    const candidates = sources.filter((s) => s.sample.id === id && s.id !== sources[0].id);
    const same = candidates.find((s) => s.gate === sources[0].gate);
    const pick = same ?? candidates.find((s) => s.gate === null);
    if (pick) matches.push(pick.id);
  }
  return matches;
}

export type OverlayStyle = "overlaid" | "offset" | "half";
export type OverlayFill = "none" | "filled" | "tinted";
export type OverlayHistogramFormat = {
  normalize: boolean;
  smooth: boolean;
  style: OverlayStyle;
  fill: OverlayFill;
};
export interface OverlayHistogram {
  values: number[];
  peak: number;
}
// Preserve each source's original bin edges. No rebinning or redistribution.
export function histogramProfile(
  h: NonNullable<PlotData["histogram"]>,
  normalize: boolean,
  smooth: boolean,
): OverlayHistogram {
  const values = h.bins.map(({ count }, i, bins) =>
    smooth ? ((bins[i - 1]?.count ?? count) + 2 * count + (bins[i + 1]?.count ?? count)) / 4 : count,
  );
  const peak = values.reduce((p, n) => Math.max(p, n), 0);
  if (!normalize || !peak) return { values, peak };
  return { values: values.map((n) => (100 * n) / peak), peak: 100 };
}

// The live plot, export stage, and layer editor use the same vertical span.
// Offsets move the baseline without changing each layer’s own peak scale.
export function overlayHistogram(
  data: NonNullable<PlotData["histogram"]>[],
  { normalize, smooth, style }: Pick<OverlayHistogramFormat, "normalize" | "smooth" | "style">,
) {
  const profiles = data.map(h => histogramProfile(h, normalize, smooth));
  const shift = style === "overlaid" ? 0 : style === "half" ? 0.5 : 1;
  const peak = normalize ? 100 : Math.ceil(Math.max(1, ...profiles.map(p => p.peak)) * 1.04);
  return { profiles, peak, shift, factor: 1 + Math.max(0, profiles.length - 1) * shift };
}
