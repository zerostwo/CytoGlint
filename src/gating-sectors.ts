import { logicleScale } from "./axis-preview.ts";
import type { Quadrant } from "./quadrant-gates.ts";
import type { Transform } from "./types.ts";

// The target is the full, current-layer FCS (32-bit floats). Scale linear
// dimensions by an exact power of two before extending the dividers so even
// extreme signals fit in the polygon without overflowing its coordinates.
export const linearT = 2 ** 126;
export const fcsLimit = (2 - 2 ** -23) * 2 ** 127;
type Point = [number, number];
type Axis = 0 | 1;
type Divider = { axis: Axis; mirror: boolean; halves: Point[][] };
type Side = { divider: Divider; complement: boolean };

function extent(tr: Transform) {
  switch (tr.type) {
    case "linear":
      return fcsLimit / linearT;
    case "log10":
      return 46; // log10(2^-149) through log10(max float)
    case "asinh":
      return Math.asinh(fcsLimit / tr.cofactor);
    case "logicle": {
      const { forward } = logicleScale(tr);
      return Math.max(
        Math.abs(forward(-fcsLimit)),
        Math.abs(forward(fcsLimit)),
      );
    }
  }
}

function point(p: number[] | undefined): p is Point {
  return !!p && p.length === 2 && p.every(Number.isFinite);
}
const cross = (a: Point, b: Point) => a[0] * b[1] - a[1] * b[0];

// Each partition is the intersection of two decisions (above/below and
// right/left). Split at the center so BOTH sloping edges point outwards:
// a winding test subtracting a distant vertex loses near-center precision.
// The first dimension increases into the closed side, including on a ray.
export function sectorSides(q: Quadrant, x: Transform, y: Transform): Side[] {
  const { center, rays, part } = q;
  if (
    !point(center) ||
    !Number.isInteger(part) ||
    part < 0 ||
    part > 3 ||
    !Array.isArray(rays) ||
    rays.length !== 4 ||
    !rays.every(point) ||
    !rays.every((r, i) => {
      const d = cross(r, rays[(i + 1) % 4]);
      return Number.isFinite(d) && d > 0;
    })
  )
    throw Error("Invalid quadrant");
  const domain = [extent(x), extent(y)];
  const scale = ([u, v]: Point): Point => [
    x.type === "linear" ? u / linearT : u,
    y.type === "linear" ? v / linearT : v,
  ];
  const c = scale(center);
  function half(axis: Axis, ray: Point, mirror = false): Point[] {
    const v = 1 - axis;
    const d = scale(ray);
    const tr = axis === 0 ? x : y;
    const zero = tr.type === "logicle" ? (tr.a + tr.w) / (tr.m + tr.a) : 0;
    const u0 = mirror ? 2 * zero - c[axis] : c[axis];
    if (mirror) d[axis] *= -1;
    const span = Math.abs(c[v]) + domain[v];
    const k = 2 ** (1 + Math.ceil(Math.log2(span) - Math.log2(Math.abs(d[v]))));
    const u1 = u0 + k * d[axis],
      v1 = c[v] + k * d[v];
    const edge = 2 * Math.max(domain[axis], Math.abs(u0), Math.abs(u1));
    if (
      ![k, u1, v1, edge].every(Number.isFinite) ||
      Math.abs(v1) <= domain[v] ||
      (d[axis] !== 0 && u1 === u0)
    )
      throw Error("Unrepresentable divider");
    return [
      [u0, c[v]],
      [u1, v1],
      [edge, v1],
      [edge, c[v]],
    ];
  }
  // Adjacent sectors share exactly the same helpers, with opposite Boolean
  // polarities. Prefer a single pair of arms for the whole divider. When a
  // ray crosses its original axis, use the two lines bounding this sector.
  const paired = (a: Point, b: Point, positive: Axis) =>
    (a[positive] > 0 && b[positive] < 0) ||
    (a[1 - positive] < 0 && b[1 - positive] > 0);
  const shared = paired(rays[0], rays[2], 0) && paired(rays[1], rays[3], 1);
  function side(horizontal: boolean): Side {
    const first = horizontal ? 0 : 1;
    const complement = horizontal ? part >= 2 : part % 2 === 0;
    const a = rays[first],
      b = rays[first + 2];
    const options: Axis[] = horizontal ? [1, 0] : [0, 1];
    function closed(axis: Axis, d: Point) {
      return (axis === options[0] ? 1 : -1) * d[1 - axis] > 0;
    }
    for (const axis of options)
      if (shared && closed(axis, a) && !closed(axis, b) && b[1 - axis] !== 0)
        return {
          divider: {
            axis,
            mirror: false,
            halves: [half(axis, a), half(axis, b)],
          },
          complement,
        };
    const positive = horizontal ? part % 2 === 1 : part < 2;
    const r: Point = positive ? a : [-b[0], -b[1]];
    const forward = options.find((i) => closed(i, r));
    // A divider can be dragged past vertical. If neither coordinate
    // increases into the closed side, reflect one coordinate before testing.
    const mirror = forward === undefined;
    const rank = (i: Axis) => {
      const tr = i === 0 ? x : y;
      return tr.type === "log10" ? 2 : tr.type === "logicle" ? 1 : 0;
    };
    const axis =
      forward ??
      options.sort((i, j) => rank(i) - rank(j)).find((i) => r[1 - i] !== 0)!;
    return {
      divider: {
        axis,
        mirror,
        halves: [half(axis, r, mirror), half(axis, [-r[0], -r[1]], mirror)],
      },
      complement,
    };
  }
  return [side(true), side(false)];
}
