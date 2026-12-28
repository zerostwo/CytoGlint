import type { Transform } from "./types";
type Point = [number, number];

// A horizontal ray test includes only one side when the ray starts on an
// edge. Unioning the same contour viewed from the other direction accounts
// for the opposite side, without expanding the contour or moving its points.
// On a local Y extremum the ray can miss both ways. Horizontal edges (and
// isolated turns) have an exact, closed interval representation at that Y.
export function polygonBoundary(
  points: Point[],
  tx: Transform,
  ty: Transform,
  attainable: (tr: Transform, v: number) => boolean,
) {
  const zero = tx.type === "logicle" ? (tx.a + tx.w) / (tx.m + tx.a) : 0;
  const mirror = points.map(([x, y]): Point => [2 * zero - x, y]);
  const runs: [number, number, number][] = [];
  const vertices = points.filter(([x, y], i) => {
    const prev = points[(i + points.length - 1) % points.length];
    return prev[0] !== x || prev[1] !== y;
  });
  for (let i = 0; i < vertices.length; i++) {
    const prev = vertices[(i + vertices.length - 1) % vertices.length];
    const [x, y] = vertices[i],
      next = vertices[(i + 1) % vertices.length];
    if (y === next[1]) {
      if (attainable(ty, y))
        runs.push([Math.min(x, next[0]), Math.max(x, next[0]), y]);
    } else if (
      ((prev[1] < y && next[1] < y) || (prev[1] > y && next[1] > y)) &&
      attainable(ty, y) &&
      attainable(tx, x)
    ) {
      runs.push([x, x, y]);
    }
  }
  return { mirror, runs };
}
