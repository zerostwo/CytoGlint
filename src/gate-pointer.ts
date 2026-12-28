import { labelAt, type LabelBox } from "./gate-labels.ts";
import { dividerAt, quadrant, quadrantPart, sectorArms } from "./quadrant-gates.ts";
import type { GeometricGate, Shape } from "./types";

type Point = [number, number];
type Project = (value: Point) => Point;
type Hit = { gate: GeometricGate; edge: boolean; divider?: number };
const margin = 4; // CSS pixels on either side of the visible stroke.

// Gate controls are painted on top of the title. Resolve the same topmost
// object both for a context click and for a gate arriving from another plot.
export function plotOverlayHit(
  point: Point,
  title: { x: number; y: number; w: number; h: number } | undefined,
  labels: LabelBox[],
  handles: readonly Point[],
) {
  const [x, y] = point;
  if (handles.some(([hx, hy]) => Math.hypot(hx - x, hy - y) <= 5))
    return { kind: "handle" } as const;
  const label = labelAt(labels, point);
  if (label) return { kind: "label", id: label.id } as const;
  if (title && x >= title.x && x < title.x + title.w && y >= title.y && y < title.y + title.h)
    return { kind: "title" } as const;
}

function nearSegment([x, y]: Point, [a, b]: Point, [c, d]: Point) {
  const dx = c - a, dy = d - b;
  const t = Math.min(1, Math.max(0, ((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - a - t * dx, y - b - t * dy) <= margin;
}

// The first point is a close target only after three vertices exist. A
// premature return to the start or a repeated endpoint must not add an edge.
export function polygonVertexAction(vertices: readonly Point[], point: Point) {
  const last = vertices.at(-1);
  if (!last) return "append";
  const distance = ([x,y]: Point) => Math.hypot(x-point[0],y-point[1]);
  const first = distance(vertices[0]);
  if (vertices.length >= 3 && first <= 6) return "close";
  if (first < 3 || distance(last) < 3) return "skip";
  return "append";
}

// Use the same line segments as the renderer, including rotated ellipses on
// unequal axes. The radius of the hit area is independent of display scaling.
export function ellipsePoint(shape: Extract<Shape, { type: "ellipse" }>, index: number): Point {
  const t = (index / 100) * Math.PI * 2;
  const a = shape.rx * Math.cos(t), b = shape.ry * Math.sin(t);
  return [
    shape.cx + a * Math.cos(shape.angle) - b * Math.sin(shape.angle),
    shape.cy + a * Math.sin(shape.angle) + b * Math.cos(shape.angle),
  ];
}

function hitShape(
  shape: Exclude<Shape, { type: "quadrant" }>,
  point: Point,
  [x, y]: Point,
  pixel: Project,
): "edge" | "area" | undefined {
  if (shape.type === "range") {
    // A bi-range sentinel is not a control point at the edge of the canvas.
    if ([shape.min, shape.max].some(a => Math.abs(a) < Number.MAX_VALUE &&
        Math.abs(pixel([a, y])[0] - point[0]) <= margin)) return "edge";
    return x >= shape.min && x <= shape.max ? "area" : undefined;
  }
  if (shape.type === "rectangle") {
    const [left, bottom] = pixel([shape.x_min, shape.y_min]);
    const [right, top] = pixel([shape.x_max, shape.y_max]);
    if (point[0] < left - margin || point[0] > right + margin ||
        point[1] < top - margin || point[1] > bottom + margin) return;
    return point[0] <= left + margin || point[0] >= right - margin ||
      point[1] <= top + margin || point[1] >= bottom - margin ? "edge" : "area";
  }
  const polygon = shape.type === "polygon";
  const length = polygon ? shape.vertices.length : 100;
  if (!length) return;
  const vertex = (i: number) => pixel(polygon ? shape.vertices[i] : ellipsePoint(shape, i));
  let a = vertex(length - 1), inside = false;
  for (let i = 0; i < length; ++i) {
    const b = vertex(i);
    if (nearSegment(point, a, b)) return "edge";
    if (a[1] > point[1] !== b[1] > point[1] &&
        point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
    a = b;
  }
  return inside ? "area" : undefined;
}

export function gateHit(
  gates: readonly GeometricGate[],
  selected: string | null,
  point: Point,
  position: Point,
  bounds: readonly number[],
  pixel: Project,
): Hit | undefined {
  let edge: Hit | undefined, area: Hit | undefined, region: Hit | undefined;
  for (let i = gates.length - 1; i >= 0; --i) {
    const gate = gates[i], active = gate.id === selected;
    const q = quadrant(gate.shape);
    if (q) {
      // A shared divider manipulates the linked group. Keep the selected
      // quadrant as its owner even if the exact pixel belongs to a sibling.
      const divider = dividerAt(q, bounds, pixel, point);
      if (divider >= 0 && active) return { gate, edge: true, divider };
      if (quadrantPart(q, position) !== q.part) continue;
      if (sectorArms(q).includes(divider)) edge ??= { gate, edge: true, divider };
      else region ??= { gate, edge: false };
      continue;
    }
    if (gate.shape.type === "quadrant") continue;
    const hit = hitShape(gate.shape, point, position, pixel);
    if (hit === "edge") {
      if (active) return { gate, edge: true };
      edge ??= { gate, edge: true };
    } else if (hit === "area" && (active || !area)) area = { gate, edge: false };
  }
  return edge ?? area ?? region;
}
