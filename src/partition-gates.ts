import type { Shape } from "./types";

/**
 * Partitions are ordinary persisted gates with finite, open-ended outer
 * limits. Clip those edges for canvas/label drawing only. Hit testing and
 * edits always use the stored shape, including data outside the viewport.
 */
export function visibleGateShape(
  shape: Shape,
  bounds: readonly number[],
): Shape {
  const edge = Number.MAX_VALUE;
  if (shape.type === "range") {
    if (shape.min === -edge)
      return { ...shape, min: Math.min(bounds[0], shape.max) };
    if (shape.max === edge)
      return { ...shape, max: Math.max(bounds[1], shape.min) };
  }
  if (
    shape.type === "rectangle" &&
    (shape.x_min === -edge || shape.x_max === edge) &&
    (shape.y_min === -edge || shape.y_max === edge)
  ) {
    return {
      type: "rectangle",
      x_min:
        shape.x_min === -edge ? Math.min(bounds[0], shape.x_max) : shape.x_min,
      x_max:
        shape.x_max === edge ? Math.max(bounds[1], shape.x_min) : shape.x_max,
      y_min:
        shape.y_min === -edge ? Math.min(bounds[2], shape.y_max) : shape.y_min,
      y_max:
        shape.y_max === edge ? Math.max(bounds[3], shape.y_min) : shape.y_max,
    };
  }
  return shape;
}

export const cdMarker = (alias?: string) => alias?.match(/\bCD\d+[a-z]?\b/i)?.[0];

// Only linked ranges and quadrant shapes have a meaningful positive/negative side.
export function partitionLabel(shape: Shape, x?: string, y?: string) {
  const side = (lo: number, hi: number) =>
    lo === -Number.MAX_VALUE ? "−" : hi === Number.MAX_VALUE ? "+" : null;
  const a = cdMarker(x),
    b = cdMarker(y);
  if (!a) return;
  if (shape.type === "quadrant" && b)
    return a + (shape.part % 2 ? "+" : "−") + " " + b + (shape.part < 2 ? "+" : "−");
  if (shape.type === "range") {
    const sign = side(shape.min, shape.max);
    if (sign) return a + sign;
  }
  if (shape.type === "rectangle" && b) {
    const sx = side(shape.x_min, shape.x_max),
      sy = side(shape.y_min, shape.y_max);
    if (sx && sy) return a + sx + " " + b + sy;
  }
}
