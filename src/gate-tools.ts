import type { Shape } from "./types";

type Point = [number, number];
type Rectangle = Extract<Shape, { type: "rectangle" }>;

// Coordinates are transformed display units. A null side stays fixed on that axis.
const sides = [
  [-1, 1], [0, 1], [1, 1], [1, 0],
  [1, -1], [0, -1], [-1, -1], [-1, 0],
] as const;

function extent(vertices: Point[]) {
  let left = Infinity, right = -Infinity, low = Infinity, high = -Infinity;
  for (const [x, y] of vertices) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    low = Math.min(low, y);
    high = Math.max(high, y);
  }
  return { left, right, low, high };
}

// Left, right, bottom, top. For small gates, leave room for the corners
// and a center drag by nudging the grips outward along their resize axis.
export function rectangleGrips(corners: Point[]): Point[] {
  const { left, right, low: top, high: bottom } = extent(corners);
  if (![left, right, top, bottom].every(Number.isFinite)) return [];
  const width = right - left, height = bottom - top;
  const cx = left + width / 2, cy = top + height / 2;
  const dx = Math.max(0, 11 - width / 2, 18 - height);
  const dy = Math.max(0, 11 - height / 2, 18 - width);
  return [[left - dx, cy], [right + dx, cy], [cx, bottom + dy], [cx, top - dy]];
}

/** The drag starts anywhere in the hit area. Only its perpendicular displacement counts. */
export function resizeRectangleEdge(shape: Rectangle, grip: number, delta: Point): Rectangle {
  const edge = (["x_min", "x_max", "y_min", "y_max"] as const)[grip];
  if (!edge) return shape;
  const x = grip < 2, value = shape[edge] + delta[x ? 0 : 1];
  const fixed = [shape.x_max, shape.x_min, shape.y_max, shape.y_min][grip];
  if (!Number.isFinite(value) || value === shape[edge] || value === fixed) return shape;
  return x
    ? { ...shape, x_min: Math.min(value, fixed), x_max: Math.max(value, fixed) }
    : { ...shape, y_min: Math.min(value, fixed), y_max: Math.max(value, fixed) };
}

/** Extra grips sit just outside the vertex handles. Screen Y increases downwards. */
export function scaleGrips(pixels: Point[]): Point[] {
  const { left, right, low: top, high: bottom } = extent(pixels);
  if (![left, right, top, bottom].every(Number.isFinite) ||
      left === right || top === bottom) return [];
  return sides.map(([x, y]) => [
    x === 0 ? (left + right) / 2 : x < 0 ? left - 11 : right + 11,
    y === 0 ? (top + bottom) / 2 : y > 0 ? top - 11 : bottom + 11,
  ]);
}

/** Use pointer displacement, not the absolute grip location. The opposite edge is fixed. */
export function scalePolygon(vertices: Point[], grip: number, delta: Point): Point[] {
  const direction = sides[grip];
  if (!direction) return vertices;
  const [x, y] = direction;
  const { left, right, low, high } = extent(vertices);
  const sx = x ? 1 + x * delta[0] / (right - left) : 1;
  const sy = y ? 1 + y * delta[1] / (high - low) : 1;
  if (![sx, sy].every((s) => Number.isFinite(s) && s > 0)) return vertices;
  const ax = x < 0 ? right : left, ay = y < 0 ? high : low;
  const result = vertices.map(([a, b]): Point => [
    sx === 1 ? a : ax + (a - ax) * sx,
    sy === 1 ? b : ay + (b - ay) * sy,
  ]);
  return result.every((v) => v.every(Number.isFinite)) ? result : vertices;
}

export function finishFreehand(points: Point[]): Point[] | null {
  const path = points.slice();
  const start = path[0], end = path.at(-1);
  if (!end || path.length < 3) return null;
  if (path.length > 3 && Math.hypot(start[0] - end[0], start[1] - end[1]) < 3)
    path.pop();
  const area2 = path.reduce((v, [x, y], i) => {
    const next = path[(i + 1) % path.length];
    return v + x * next[1] - y * next[0];
  }, 0);
  return Math.abs(area2) > 32 ? path : null;
}
