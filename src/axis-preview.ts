import type { AxisRanges, PlotLogicleSetting, PlotSettings, Transform } from "./types";

type Logicle = Extract<Transform, { type: "logicle" }>;
type Pair = [number, number];
type Axis = "x" | "y";
export type AxisPreview = Partial<AxisRanges> & {
  tip?: { axis: Axis; end: "lower" | "upper" };
  bi?: {
    axis: Axis;
    magnitude: number;
    transform: Logicle;
    project: (point: Pair) => Pair;
  };
};

// Display-only mirror of numerics.rs, including its normalized Logicle units.
// Neither these projections nor the sampled points are written to the project.
export function logicleScale({ t, w, m, a }: Logicle) {
  const width = w / (m + a),
    zero = (a + w) / (m + a),
    b = (m + a) * Math.LN10;
  let left = 0,
    right = b;
  for (let i = 0; i < 100; ++i) {
    const d = (left + right) / 2;
    if (2 * Math.log(d / b) + width * (b + d) > 0) right = d;
    else left = d;
  }
  const d = (left + right) / 2;
  const pa = Math.exp(b * zero);
  const na = Math.exp(((a + 2 * w) / (m + a)) * (b + d)) * Math.exp(-d * zero);
  const coefficient = t / (pa * Math.expm1(b * (1 - zero)) - na * Math.expm1(-d * (1 - zero)));
  const pos = coefficient * pa,
    neg = coefficient * na;
  const inverse = (x: number) => {
    const distance = Math.abs(x - zero);
    return Math.sign(x - zero) * (pos * Math.expm1(b * distance) - neg * Math.expm1(-d * distance));
  };
  const forward = (raw: number) => {
    if (!Number.isFinite(raw)) return NaN;
    if (!raw) return zero;
    const target = Math.abs(raw);
    let lo = zero,
      hi = zero + 1;
    while (inverse(hi) < target) hi = zero + 2 * (hi - zero);
    let x = (lo + hi) / 2;
    for (let i = 0; i < 100; ++i) {
      const y = inverse(x),
        u = x - zero;
      if (y < target) lo = x;
      else hi = x;
      const derivative = pos * b * Math.exp(b * u) + neg * d * Math.exp(-d * u);
      const candidate = x - (y - target) / derivative;
      const next = candidate > lo && candidate < hi ? candidate : (lo + hi) / 2;
      if (next === x || hi - lo < 4 * Number.EPSILON * (1 + Math.abs(x))) {
        x = next;
        break;
      }
      x = next;
    }
    return raw < 0 ? 2 * zero - x : x;
  };
  return { forward, inverse };
}

export const maxBelowZero = 2147483647;

// Match source_logicle_from_below in auto_gate_histogram.rs. The final edit
// sends just the source magnitude to Rust, which revalidates and fits it.
export function sourceLogicle(range: number, magnitude: number): Logicle {
  const span = Math.log10(range);
  const w = magnitude <= 1 ? 0 : (span - Math.log10(range / (magnitude * Math.E))) / 2;
  const m = Math.max(span, 2 * w);
  const relation = (p: number) => (2 * p * Math.log10(p)) / (p + 1);
  let lo = 1,
    hi = 1024;
  while (relation(hi) < w) hi *= 2;
  for (let i = 0; i < 100; i++) {
    const p = (lo + hi) / 2;
    if (relation(p) < w) lo = p;
    else hi = p;
  }
  const p = (lo + hi) / 2;
  const distance = (m - w) * Math.LN10;
  const t = range * 10 ** (w - span) * (Math.expm1(distance) - p * p * Math.expm1(-distance / p));
  return { type: "logicle", t, w, m, a: 0 };
}

export function belowZeroSource(transform: Transform, setting?: PlotLogicleSetting) {
  const cached = setting?.transform;
  return transform.type === "logicle" &&
    cached?.type === "logicle" &&
    !setting?.expired &&
    (["t", "w", "m", "a"] as const).every((k) => transform[k] === cached[k])
    ? setting?.source
    : undefined;
}

// Custom T/W/M/A transforms may have no saved Below Zero Value. In that case
// use a visual anchor only, never present the estimate as a stored parameter.
export function belowZeroAnchor(transform: Logicle, setting?: PlotLogicleSetting) {
  const source = belowZeroSource(transform, setting);
  const estimate = transform.w > 0 ? 10 ** (2 * transform.w) / Math.E : 0;
  return Math.min(maxBelowZero, Math.round(source?.below_zero ?? estimate));
}

export function belowZeroDrag(transform: Logicle, initial: number, delta: number, limits?: Pair): number {
  if (!delta) return initial;
  const scale = logicleScale(transform);
  // The visible handle can be pinned near an endpoint when the source value
  // is off scale. Inward motion must immediately respond at that pinned point.
  const x = scale.forward(initial);
  const start = !limits ? x : delta > 0 ? Math.max(x, limits[0]) : Math.min(x, limits[1]);
  const raw = scale.inverse(start + delta);
  return Math.max(0, Math.min(maxBelowZero, Math.round(raw)));
}

// Use a monotone lookup over the new display axis. Each interval spans at
// most 1/4 CSS pixel, independent of how many events are present in the plot.
function projection(from: Logicle, to: Logicle, lo: number, hi: number, pixels: number) {
  const oldScale = logicleScale(from),
    newScale = logicleScale(to);
  const exact = (x: number) => newScale.forward(oldScale.inverse(x));
  const bounds: Pair = [exact(lo), exact(hi)];
  const steps = Math.ceil(pixels * 4);
  const width = (bounds[1] - bounds[0]) / steps;
  const keys = new Float64Array(steps + 1);
  for (let i = 0; i <= steps; i++) keys[i] = oldScale.forward(newScale.inverse(bounds[0] + i * width));
  const project = (x: number) => {
    if (!(x > lo && x < hi)) return exact(x);
    let start = 0,
      end = steps;
    while (end - start > 1) {
      const mid = (start + end) >>> 1;
      if (keys[mid] <= x) start = mid;
      else end = mid;
    }
    const span = keys[end] - keys[start];
    if (!(span > 0)) return exact(x);
    return bounds[0] + (start + (x - keys[start]) / span) * width;
  };
  return { bounds, project };
}

export function previewBelowZero(
  axis: Axis,
  magnitude: number,
  channelRange: number,
  settings: PlotSettings,
  bounds: readonly number[],
  pixels: number,
  histogram: boolean,
): AxisPreview | null {
  if (!Number.isFinite(magnitude) || !(channelRange > 1 && Number.isFinite(channelRange))) return null;
  const transform = sourceLogicle(channelRange, magnitude);
  const sameChannel = settings.x === settings.y;
  const x =
    settings.x_transform.type === "logicle" && (axis === "x" || sameChannel)
      ? projection(settings.x_transform, transform, bounds[0], bounds[1], pixels)
      : null;
  const y =
    settings.y_transform.type === "logicle" && !histogram && (axis === "y" || sameChannel)
      ? projection(settings.y_transform, transform, bounds[2], bounds[3], pixels)
      : null;
  if ((!x && !y) || [x, y].some((p) => p && (!p.bounds.every(Number.isFinite) || p.bounds[0] >= p.bounds[1])))
    return null;
  return {
    x: x?.bounds,
    y: y?.bounds,
    bi: { axis, magnitude, transform, project: ([u, v]) => [x ? x.project(u) : u, y ? y.project(v) : v] },
  };
}
