import { logicleScale } from "./axis-preview.ts";
import { gainFromDrag } from "./post-gain.ts";
import type { PlotData, Transform } from "./types";

type Point = [number, number];
type Histogram = NonNullable<PlotData["histogram"]>;

// The pointer lives on the transformed axis. Multiply the compensated event
// value, never its display coordinate (especially around the Bi zero).
export function gainAxis(transform: Transform, lo: number, hi: number, width: number) {
  const scale = transform.type === "logicle" ? logicleScale(transform)
    : transform.type === "log10" ? { forward: Math.log10, inverse: (x: number) => 10 ** x }
    : transform.type === "asinh" ? {
      forward: (x: number) => Math.asinh(x / transform.cofactor),
      inverse: (x: number) => Math.sinh(x) * transform.cofactor,
    } : { forward: (x: number) => x, inverse: (x: number) => x };
  const pixel = (x: number) => (x - lo) * width / (hi - lo);
  const raw = (px: number) => scale.inverse(lo + px / width * (hi - lo));
  const zero = pixel(scale.forward(0));
  const usable = (px: number) => {
    const value = Math.fround(raw(px));
    return Math.abs(px - zero) > .5 && Number.isFinite(value) && value !== 0;
  };
  return {
    pixel, raw,
    factor(original: number, start: number, end: number) {
      if (usable(start) && usable(end)) return gainFromDrag(original, raw(start), raw(end));
    },
    project(px: number, ratio: number) {
      return pixel(scale.forward(raw(px) * ratio));
    },
  };
}

// Use exactly the same positions as drawHistogram and drawLayers. This keeps
// non-uniform bins, smoothing, normalization, and per-layer offsets intact.
export function peakPath(
  histogram: Histogram, heights: ArrayLike<number>, smooth: boolean,
  x: (value: number) => number, y: (value: number) => number,
) {
  const points: Point[] = [], bins = histogram.bins;
  const base = y(0);
  if (bins.length) {
    points.push([x(bins[0].x0), base]);
    bins.forEach((bin, i) => {
      const h = y(heights[i]);
      if (smooth) points.push([x((bin.x0 + bin.x1) / 2), h]);
      else points.push([x(bin.x0), h], [x(bin.x1), h]);
    });
    points.push([x(bins[bins.length - 1].x1), base]);
  }
  return { points, base };
}

type Curve = ReturnType<typeof peakPath> & { target: string; top: number };

// An offset stack owns distinct strips. In a partial or full overlay, prefer
// a unique outline. Overlapping interiors alone do not identify a sample.
export function peakAt<T extends Curve>(curves: T[], x: number, y: number): T | "ambiguous" | undefined {
  const outline = new Map<string, T>(), inside = new Map<string, T>(), edge = new Map<string, T>();
  for (const curve of curves) {
    const { points, base, top } = curve;
    // A normalized peak touches the preceding strip's baseline. Accept
    // the painted stroke across that seam, never the adjacent row's fill.
    const acrossSeam = y < top;
    if (y < top - 2 || y > base) continue;
    for (let i = 1; i < points.length; i++) {
      const [x0, y0] = points[i-1], [x1, y1] = points[i];
      if (Math.min(y0, y1) >= base) continue;
      // Thin spikes can be narrower than a CSS pixel. Allow a nearby
      // vertical stroke only where no other curve is under the pointer.
      if (x0 === x1) {
        if (Math.abs(x - x0) <= 2 && y >= Math.min(y0, y1) && y <= Math.max(y0, y1))
          edge.set(curve.target, curve);
        continue;
      }
      // At narrow peaks a subpixel horizontal miss can move the interpolated
      // height by tens of pixels. Measure against the actual sloping segment.
      if (y0 !== y1 && x >= x0 - 2 && x <= x1 + 2) {
        const dx = x1 - x0, dy = y1 - y0;
        const u = Math.min(1, Math.max(0, ((x-x0)*dx + (y-y0)*dy) / (dx*dx + dy*dy)));
        if ((x-x0-u*dx)**2 + (y-y0-u*dy)**2 <= 4) outline.set(curve.target, curve);
      }
      if (x1 < x || x0 > x) continue;
      const h = y0 + (x - x0) / (x1 - x0) * (y1 - y0);
      if (Math.abs(h-y) <= (acrossSeam ? 2 : 5)) outline.set(curve.target, curve);
      if (y >= h) inside.set(curve.target, curve);
    }
  }
  const candidates = outline.size ? outline : inside.size ? inside : edge;
  if (candidates.size > 1) return "ambiguous";
  return candidates.values().next().value;
}
