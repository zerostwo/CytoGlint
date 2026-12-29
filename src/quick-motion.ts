import { logicleScale } from "./axis-preview.ts";
import { compensationInverse } from "./ordinary-inverse.ts";
import type { PlotData, Transform, Workspace } from "./types";
import type { QuickInput } from "./quick-compensation";

type Points = PlotData["points"];
// Each animation frame owns only the changed axes. The opening drawing
// supplies membership and any unchanged axis without per-event allocations.
export type MotionFrame = { basis: Points; points: Points; x?: Float64Array; y?: Float64Array };
type Projection = (percent: number) => MotionFrame | undefined;

// A change d to A[target,source] updates the accepted solution z of A z = raw
// by z' = z - A^-1[:,target] * d * z[source] / (1 + d * A^-1[source,target]).
// This uses the full inverse, including indirect spillover through other dyes.
// Only the displayed event coordinates are projected. Membership, statistics,
// coefficient retries and the final multi-pulse solve belong to the engine.
export function motionPlan(base: Workspace, id: string, {source, target}: QuickInput) {
  const sample = base.samples.find(s => s.id === base.active_id);
  const model = sample?.compensation_state;
  if (!sample || (model && model.method !== "compensation")) return;
  const channels = model?.channels ?? [];
  const inverse = model && compensationInverse(model.matrix);
  if (inverse && !inverse.ok) return;
  const s = channels.indexOf(source), t = channels.indexOf(target);
  const opening = model && s >= 0 && t >= 0 ? model.matrix[t][s] : 0;
  // A channel absent from the opening matrix is appended as an identity row/column.
  const factor = (index: number) => {
    const i = channels.indexOf(index);
    const coefficient = inverse && t >= 0 && i >= 0 ? inverse.rows[t][i] : Number(index === target);
    // Displayed inputs already include their respective post-compensation gains.
    return coefficient * (sample.post_gain?.[index] ?? 1) / (sample.post_gain?.[source] ?? 1);
  };
  const feedback = factor(source);
  const plans = new Map<string, Projection>();
  const views = base.plot_views.filter(v => v.sample_id === sample.id && v.data.available !== false);
  const origin = views.find(v => v.id === id);
  const owner = sample.plots.find(p => p.id === id);
  if (!origin?.data.points?.length || !owner || source === target ||
      ![owner.settings.x, owner.settings.y].includes(source) ||
      ![owner.settings.x, owner.settings.y].includes(target)) return;
  let sourceByRow: (() => Map<number, number>) | undefined;
  for (const view of [origin, ...views.filter(v => v.id !== id)]) {
    const plot = sample.plots.find(p => p.id === view.id);
    if (!plot || !["scatter","density"].includes(plot.kind) || !view.data.points?.length) continue;
    const {bounds, indices, points} = view.data;
    const {x, y, x_transform, y_transform} = plot.settings;
    const fx = factor(x), fy = factor(y);
    if (!fx && !fy) continue;
    const sx = displayScale(x_transform, bounds[0], bounds[1]);
    const sy = displayScale(y_transform, bounds[2], bounds[3]);
    if (!sx || !sy) continue;
    // Bound the drawing work and sample across acquisition time. Retain
    // original ordinals for event color lookup even in a thinned drawing.
    const count = Math.min(20000, points.length);
    const ordinal = (i: number) => Math.floor(i * points.length / count);
    const openingPoints = count === points.length ? points :
      Array.from({length: count}, (_, i) => points[ordinal(i)]);
    const xs = new Float64Array(count), ys = new Float64Array(count);
    let valid = true;
    for (let i = 0; i < count; i++) {
      xs[i] = sx.inverse(openingPoints[i][0]);
      ys[i] = sy.inverse(openingPoints[i][1]);
      if (!Number.isFinite(xs[i]) || !Number.isFinite(ys[i])) { valid = false; break; }
    }
    if (!valid) continue;
    let signal: Float64Array;
    if (x === source) signal = xs;
    else if (y === source) signal = ys;
    else {
      // Build the row lookup only if another panel needs the source signal.
      // Never pair different subsamples by array position.
      if (!sourceByRow || !indices) continue;
      const rows = sourceByRow();
      signal = new Float64Array(count);
      for (let i = 0; i < count; i++) {
        const value = rows.get(indices[ordinal(i)]);
        if (value === undefined) { valid = false; break; }
        signal[i] = value;
      }
      if (!valid) continue;
    }
    if (view.id === id && indices && indices.length === points.length) {
      let rows: Map<number, number> | undefined;
      sourceByRow = () => {
        if (!rows) {
          rows = new Map();
          for (let i = 0; i < count; i++) rows.set(indices[ordinal(i)],signal[i]);
        }
        return rows;
      };
    }
    plans.set(view.id, percent => {
      const d = percent / 100 - opening;
      const denominator = 1 + d * feedback;
      if (!Number.isFinite(d) || Math.abs(denominator) < 1e-6) return;
      const k = d / denominator;
      const x = fx ? new Float64Array(count) : undefined;
      const y = fy ? new Float64Array(count) : undefined;
      if (x) for (let i = 0; i < count; i++) x[i] = sx.forward(xs[i] - fx * k * signal[i]);
      if (y) for (let i = 0; i < count; i++) y[i] = sy.forward(ys[i] - fy * k * signal[i]);
      return {basis: points, points: openingPoints, x, y};
    });
  }
  return plans.has(id) ? plans : undefined;
}

// Use the inverse scale to tabulate narrow display intervals once per drag.
// Linear interpolation stays within one interval, even across zero.
function displayScale(transform: Transform, lo: number, hi: number) {
  if (transform.type === "linear") return {inverse: Number, forward: Number};
  if (transform.type === "asinh") return {
    inverse: (x: number) => Math.sinh(x) * transform.cofactor,
    forward: (x: number) => Math.asinh(x / transform.cofactor),
  };
  // Nonpositive events stay off the log axis. A full solve can bring back
  // events that were not present in the accepted drawing.
  if (transform.type === "log10") return {
    inverse: (x: number) => 10 ** x,
    forward: (x: number) => x > 0 ? Math.log10(x) : NaN,
  };
  if (!(hi > lo)) return;
  const { inverse } = logicleScale(transform);
  const steps = 8192, step = (hi - lo) / steps;
  const keys = Float64Array.from({length: steps+1}, (_, i) => inverse(lo + step*i));
  return { inverse, forward(value: number) {
    if (value < keys[0]) return lo - (hi - lo);
    if (value > keys[steps]) return hi + (hi - lo);
    let a = 0, b = steps;
    while (b - a > 1) {
      const mid = (a + b) >>> 1;
      if (keys[mid] <= value) a = mid;
      else b = mid;
    }
    return lo + step * (a + (value - keys[a]) / (keys[b] - keys[a]));
  }};
}

// One display frame per animation tick. A motion update only wakes plots whose
// points changed, without rerendering the workbench or touching its saved view.
export class QuickMotion {
  private listeners = new Set<() => void>();
  private gesture?: {base: Workspace; id: string; source: number; target: number; plans?: Map<string, Projection>};
  private frame?: number;
  private percent?: number;
  private points = new Map<string, MotionFrame>();
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };
  read = (id: string) => this.points.get(id);
  clear = () => {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = this.gesture = this.percent = undefined;
    this.points.clear();
    this.listeners.forEach(notify => notify());
  };
  move(base: Workspace, id: string, input: QuickInput) {
    const {source, target, percent} = input;
    const old = this.gesture;
    if (!old || old.base !== base || old.id !== id || old.source !== source || old.target !== target) {
      this.clear();
      this.gesture = {base, id, source, target, plans: motionPlan(base, id, input)};
    }
    const plans = this.gesture?.plans;
    if (!plans) return false;
    if (percent === this.percent) return true;
    this.percent = percent;
    if (this.frame === undefined) this.frame = requestAnimationFrame(() => {
      this.frame = undefined;
      for (const [key, project] of plans) {
        const points = project(this.percent!);
        if (points) this.points.set(key, points);
      }
      this.listeners.forEach(notify => notify());
    });
    return true;
  }
}
