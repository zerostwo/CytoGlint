import type { OverlayShape } from "./overlay-query";
export type Point = { x: number; y: number };
export type Pair = [number, number];
export const chartWidth = 560,
  chartHeight = 350,
  left = 76,
  right = chartWidth - 22,
  top = 24,
  bottom = chartHeight - 54;
export type OverlayTool = OverlayShape["type"] | "select";
export function frame(data: { bounds: [number, number, number, number] }[]) {
  const x0 = Math.min(...data.map((d) => d.bounds[0])),
    x1 = Math.max(...data.map((d) => d.bounds[1]));
  const y0 = Math.min(...data.map((d) => d.bounds[2])),
    y1 = Math.max(...data.map((d) => d.bounds[3]));
  const width = right - left,
    height = bottom - top;
  return {
    inside: (p: Point) => p.x >= left && p.x <= right && p.y >= top && p.y <= bottom,
    point: (p: Point): Pair => [
      x0 + ((Math.min(right, Math.max(left, p.x)) - left) / width) * (x1 - x0),
      y0 + ((bottom - Math.min(bottom, Math.max(top, p.y))) / height) * (y1 - y0),
    ],
  };
}
export function dragShape(tool: OverlayTool, start: Pair, end: Pair): OverlayShape | undefined {
  const [a, b] = start,
    [c, d] = end;
  if (a === c || !start.every(Number.isFinite) || !end.every(Number.isFinite)) return;
  if (tool === "range") return { type: tool, min: Math.min(a, c), max: Math.max(a, c) };
  if (b === d) return;
  if (tool === "rectangle")
    return {
      type: tool,
      x_min: Math.min(a, c),
      x_max: Math.max(a, c),
      y_min: Math.min(b, d),
      y_max: Math.max(b, d),
    };
  if (tool === "ellipse")
    return {
      type: tool,
      cx: (a + c) / 2,
      cy: (b + d) / 2,
      rx: Math.abs(a - c) / 2,
      ry: Math.abs(b - d) / 2,
      angle: 0,
    };
}
export function polygon(vertices: Pair[]): OverlayShape | undefined {
  if (vertices.length < 3 || vertices.length > 128) return;
  const area = vertices.reduce((n, [x, y], i) => {
    const [u, v] = vertices[(i + 1) % vertices.length];
    return n + x * v - y * u;
  }, 0);
  if (Number.isFinite(area) && area !== 0) return { type: "polygon", vertices };
}
