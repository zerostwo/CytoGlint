// Boundary lines of linear polygons on the FCS float32 lattice. Very near a
// turn (e.g. a vertex on an axis), distinct signals can round to the same
// difference in double precision. A mirrored winding test alone then disagrees
// with Shape::contains. At a crossing both winding tests can also miss the
// intersection. Represent these lines using ordinary Gating-ML intervals.
type Point = [number, number];
type Box = [number, number, number, number];
type Axis = 0 | 1;
const tolerance = 8 * Number.EPSILON;
const f = new Float32Array(1);
const u = new Uint32Array(f.buffer);
function value(index: number) {
  u[0] = index < 0 ? 0x80000000 - index : index;
  return f[0];
}
function first(
  test: (v: number) => boolean,
  lo = -0x7f7fffff,
  hi = 0x7f800000,
) {
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (test(value(mid))) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

function line(
  points: Point[],
  fixed: Axis,
  level: number,
  low: number,
  high: number,
) {
  const moving: Axis = fixed === 0 ? 1 : 0;
  // Each crossing toggles parity. A closed edge overrides parity, including
  // when two different edges cross at precisely the same event.
  const changes: [number, number, number][] = [];
  function add(start: number, end: number, edge: boolean) {
    if (start >= end) return;
    changes.push(
      [start, edge ? 0 : 1, edge ? 1 : 0],
      [end, edge ? 0 : 1, edge ? -1 : 0],
    );
  }
  const from = first((t) => t >= low),
    to = first((t) => t > high);
  for (let i = 0; i < points.length; i++) {
    const a = points[i],
      b = points[(i + 1) % points.length];
    const dx = b[0] - a[0],
      dy = b[1] - a[1];
    const cross = (y: number) => (dx * (y - a[1])) / dy + a[0];
    if (fixed === 1) {
      if (a[1] > level !== b[1] > level) {
        const limit = cross(level);
        add(
          from,
          first((t) => t >= limit, from, to),
          false,
        );
      }
    } else if (dy) {
      const begin = first((y) => y >= Math.min(a[1], b[1]), from, to);
      const end = first((y) => y >= Math.max(a[1], b[1]), begin, to);
      if (begin < end) {
        if (level < cross(value(begin)))
          add(
            begin,
            first((t) => level >= cross(t), begin, end),
            false,
          );
        else
          add(
            first((t) => level < cross(t), begin, end),
            end,
            false,
          );
      }
    }
    if (
      level < Math.min(a[fixed], b[fixed]) ||
      level > Math.max(a[fixed], b[fixed])
    )
      continue;
    const begin = first((v) => v >= Math.min(a[moving], b[moving]), from, to);
    const end = first((v) => v > Math.max(a[moving], b[moving]), begin, to);
    const slope = fixed === 1 ? dy : dx;
    const constant = (level - a[fixed]) * (fixed === 1 ? dx : dy);
    const direction = slope < 0 ? -1 : 1;
    const term = (v: number) => (v - a[moving]) * slope;
    const margin = (v: number) =>
      tolerance * (Math.abs(term(v)) + Math.abs(constant));
    const delta = (v: number) => direction * (term(v) - constant);
    add(
      first((v) => delta(v) >= -margin(v), begin, end),
      first((v) => delta(v) > margin(v), begin, end),
      true,
    );
  }
  const runs: Box[] = [];
  let parity = 0,
    edges = 0,
    start = from;
  changes.sort((a, b) => a[0] - b[0]);
  for (let i = 0; i < changes.length;) {
    const index = changes[i][0],
      prior = !!(parity || edges);
    while (i < changes.length && changes[i][0] === index) {
      parity ^= changes[i][1];
      edges += changes[i++][2];
    }
    if (!prior && (parity || edges)) start = index;
    else if (prior && !parity && !edges) {
      const lo = value(start),
        hi = value(index - 1);
      runs.push(fixed === 0 ? [level, level, lo, hi] : [lo, hi, level, level]);
    }
  }
  return runs;
}

export function criticalSlices(points: Point[]) {
  // A single contour can have quadratically many crossings and cubic
  // auxiliary output. Keep the contour and ordinary edge gates in that case.
  const limited = { exclude: [] as Box[], include: [] as Box[], limited: true };
  if (points.length > 512) return limited;
  const levels = [new Set<number>(), new Set<number>()];
  const low = [Infinity, Infinity],
    high = [-Infinity, -Infinity];
  const exact = (v: number) => Number.isFinite(v) && Math.fround(v) === v;
  for (let i = 0; i < points.length; i++) {
    const a = points[i],
      b = points[(i + 1) % points.length];
    const dx = b[0] - a[0],
      dy = b[1] - a[1];
    for (const k of [0, 1] as const) {
      low[k] = Math.min(low[k], a[k]);
      high[k] = Math.max(high[k], a[k]);
      if (!dx || !dy) continue;
      const resolution = 2 * tolerance * Math.abs(b[k] - a[k]);
      for (const p of [a, b])
        if (
          exact(p[1 - k]) &&
          Math.fround(p[k] - resolution) !== Math.fround(p[k] + resolution)
        )
          levels[1 - k].add(p[1 - k]);
    }
    for (let j = i + 2; j < points.length; j++) {
      const c = points[j],
        d = points[(j + 1) % points.length];
      const ex = d[0] - c[0],
        ey = d[1] - c[1],
        det = dx * ey - dy * ex;
      if (!det) continue;
      const t = ((c[0] - a[0]) * ey - (c[1] - a[1]) * ex) / det;
      const u = ((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / det;
      if (t <= 0 || t >= 1 || u <= 0 || u >= 1) continue;
      const x = a[0] + t * dx,
        y = a[1] + t * dy;
      if (exact(x) && exact(y)) {
        levels[0].add(x);
        levels[1].add(y);
      }
    }
  }
  if (levels[0].size + levels[1].size > 128) return limited;
  const exclude: Box[] = [],
    include: Box[] = [];
  for (const k of [0, 1] as const) {
    for (const v of levels[k]) {
      const lo = low[1 - k],
        hi = high[1 - k];
      exclude.push(k === 0 ? [v, v, lo, hi] : [lo, hi, v, v]);
      include.push(...line(points, k, v, lo, hi));
      if (include.length > 4096) return limited;
    }
  }
  return { exclude, include, limited: false };
}
