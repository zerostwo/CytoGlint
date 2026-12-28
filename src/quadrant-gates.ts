import type { Shape } from "./types";

export type Quadrant = Extract<Shape, { type: "quadrant" }>;
type Point = [number, number];
type Segment = [Point, Point];
type Bounds = readonly number[];
const edge = Number.MAX_VALUE;
const cross = (a: Point, b: Point) => a[0] * b[1] - a[1] * b[0];
const difference = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];

// The lower/left rectangles end one representable number before the split.
// Restore that split exactly, including the interval around zero.
function nextUp(value: number) {
  if (value === 0) return Number.MIN_VALUE;
  const f = new Float64Array([value]),
    bits = new BigUint64Array(f.buffer);
  bits[0] += value > 0 ? 1n : -1n;
  return f[0];
}
const nextDown = (v: number) => -nextUp(-v);
export function resetQuadrant(q: Pick<Quadrant, "center" | "part">): Quadrant {
  return {
    type: "quadrant",
    center: q.center,
    part: q.part,
    rays: [
      [1, 0],
      [0, 1],
      [-1, 0],
      [0, -1],
    ],
  };
}
export function quadrant(shape: Shape): Quadrant | undefined {
  if (shape.type === "quadrant") return shape;
  if (shape.type !== "rectangle") return;
  const right = shape.x_max === edge,
    top = shape.y_max === edge;
  if (right === (shape.x_min === -edge) || top === (shape.y_min === -edge))
    return;
  return resetQuadrant({
    center: [
      right ? shape.x_min : nextUp(shape.x_max),
      top ? shape.y_min : nextUp(shape.y_max),
    ],
    part: (right ? 1 : 0) + (top ? 0 : 2),
  });
}
// Match the engine's stable partition identity even after labels are edited.
export function quadrantGroup(id: string, q: Quadrant | undefined) {
  const suffix = "_Q" + ((q?.part ?? -1) + 1);
  return q && id.startsWith("g") && id.endsWith(suffix)
    ? id.slice(0, -suffix.length)
    : undefined;
}
export function moveQuadrant(shape: Shape, dx: number, dy: number): Shape {
  const q = quadrant(shape);
  if (!q || (!dx && !dy)) return shape;
  const x = q.center[0] + dx,
    y = q.center[1] + dy;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return shape;
  if (shape.type === "quadrant") return { ...shape, center: [x, y] };
  const right = q.part % 2 === 1,
    top = q.part < 2;
  return {
    type: "rectangle",
    x_min: right ? x : -edge,
    x_max: right ? edge : nextDown(x),
    y_min: top ? y : -edge,
    y_max: top ? edge : nextDown(y),
  };
}
export function tiltArm(shape: Shape, arm: number, point: Point): Shape {
  const q = quadrant(shape);
  if (!q || arm < 0 || arm > 3) return shape;
  const v = difference(point, q.center);
  if (
    !v.every(Number.isFinite) ||
    !(
      cross(q.rays[(arm + 3) % 4], v) > 0 && cross(v, q.rays[(arm + 1) % 4]) > 0
    )
  )
    return shape;
  if (cross(q.rays[arm], v) === 0) return shape;
  const rays: Quadrant["rays"] = [...q.rays];
  rays[arm] = v;
  return { ...q, rays };
}
// Sector i is counterclockwise from ray i to ray i+1.
const parts = [1, 0, 2, 3],
  onRay = [1, 1, 0, 3];
export function quadrantPart(q: Quadrant, p: Point) {
  const v = difference(p, q.center);
  if (!v[0] && !v[1]) return 1;
  for (let i = 0; i < 4; i++) {
    const r = q.rays[i],
      side = cross(r, v);
    if (side === 0 && r[0] * v[0] + r[1] * v[1] > 0) return onRay[i];
    if (side > 0 && cross(v, q.rays[(i + 1) % 4]) > 0) return parts[i];
  }
  return -1;
}
export function sectorArms(q: Quadrant): [number, number] {
  const i = parts.indexOf(q.part);
  return [i, (i + 1) % 4];
}
// Only for filling the visible sector and positioning its caption. Never serialize
// this viewport intersection as gate geometry, or stroke the artificial outer edges.
export function sectorVertices(q: Quadrant, [x0, x1, y0, y1]: Bounds): Point[] {
  let vertices: Point[] = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
  const [start, end] = sectorArms(q);
  for (const index of [start, end]) {
    const signed = (p: Point) =>
      cross(q.rays[index], difference(p, q.center)) *
      (index === start ? 1 : -1);
    const clipped: Point[] = [];
    for (let i = 0; i < vertices.length; i++) {
      const p = vertices[i],
        next = vertices[(i + 1) % vertices.length];
      const a = signed(p),
        b = signed(next);
      if (a >= 0) clipped.push(p);
      if ((a < 0 && b > 0) || (a > 0 && b < 0)) {
        const t = a / (a - b);
        clipped.push([
          p[0] + t * (next[0] - p[0]),
          p[1] + t * (next[1] - p[1]),
        ]);
      }
    }
    vertices = clipped;
  }
  return vertices;
}
export function sectorAnchor(q: Quadrant, bounds: Bounds): Point | undefined {
  const vertices = sectorVertices(q, bounds);
  if (vertices.length < 3) return;
  return vertices.reduce<Point>(
    (a, p) => [a[0] + p[0] / vertices.length, a[1] + p[1] / vertices.length],
    [0, 0],
  );
}
// Slab clipping handles centers outside the viewport, including parallel rays.
export function armSegment(
  q: Quadrant,
  i: number,
  bounds: Bounds,
): Segment | undefined {
  let lo = 0,
    hi = Infinity;
  const d = q.rays[i],
    c = q.center;
  for (let j = 0; j < 2; j++) {
    const min = bounds[2 * j],
      max = bounds[2 * j + 1];
    if (!d[j]) {
      if (c[j] < min || c[j] > max) return;
    } else {
      const a = (min - c[j]) / d[j],
        b = (max - c[j]) / d[j];
      lo = Math.max(lo, Math.min(a, b));
      hi = Math.min(hi, Math.max(a, b));
    }
  }
  if (lo >= hi || !Number.isFinite(hi)) return;
  const point = (t: number): Point => [c[0] + t * d[0], c[1] + t * d[1]];
  return [point(lo), point(hi)];
}
// Handle 0 is the center, 1..4 rotate the rays, 5..8 translate a divider.
export function quadrantHandles(
  q: Quadrant,
  bounds: Bounds,
  pixel: (p: Point) => Point,
): Point[] {
  return [
    pixel(q.center),
    ...q.rays.map((_, i): Point => {
      const seg = armSegment(q, i, bounds);
      if (!seg) return [NaN, NaN];
      const a = pixel(seg[0]),
        b = pixel(seg[1]),
        v = difference(b, a),
        len = Math.hypot(...v);
      if (len < 12) return [NaN, NaN];
      return [b[0] - (v[0] * 5) / len, b[1] - (v[1] * 5) / len];
    }),
  ];
}
export function dividerAt(
  q: Quadrant,
  bounds: Bounds,
  pixel: (p: Point) => Point,
  p: Point,
) {
  let nearest = -1,
    distance = 5;
  for (let i = 0; i < 4; i++) {
    const line = armSegment(q, i, bounds);
    if (!line) continue;
    const a = pixel(line[0]),
      d = difference(pixel(line[1]), a),
      v = difference(p, a);
    const len = Math.hypot(...d),
      along = (v[0] * d[0] + v[1] * d[1]) / len;
    const offset = Math.abs(cross(v, d)) / len;
    if (along >= 0 && along <= len && offset < distance) {
      distance = offset;
      nearest = i;
    }
  }
  return nearest;
}
// Project the drag onto the line normal in screen pixels. This keeps the offset
// under the pointer even when X and Y have very different transformed spans.
export function slideDivider(
  shape: Shape,
  index: number,
  delta: Point,
  sx: number,
  sy: number,
): Shape {
  const q = quadrant(shape);
  if (!q) return shape;
  const ray = q.rays[index],
    x = ray[0] * sx,
    y = ray[1] * sy;
  const amount = (x * delta[1] * sy - y * delta[0] * sx) / (x * x + y * y);
  return moveQuadrant(shape, (-amount * y) / sx, (amount * x) / sy);
}
