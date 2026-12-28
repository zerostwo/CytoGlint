import type { PlotFormat } from "./plot-format";

// Keep shared properties (e.g. axis and contour weight) out of a limited
// transfer. This same allowlist drives live preview, Apply and Set as default.
const definitions = {
  page: ["Background & frame", "背景与边框", ["background", "frame"]],
  grid: ["Grid", "网格", ["grid", "gridColor"]],
  dots: ["Scatter dots", "散点", ["point", "outside", "pointShape", "dotSize", "opacity"]],
  palette: ["Color scale", "密度色带", ["gradient", "cold", "hot"]],
  density: ["Density cells", "密度色块", ["binSize", "smoothDensity"]],
  histogram: ["Histogram", "直方图", ["histogram", "fill", "smoothHistogram"]],
  contour: ["Contour color", "等高线颜色", ["contour"]],
  gates: ["Gate colors & lines", "门配色与线条", ["gateColor", "gateWidth", "sourceColors", "colorEvents"]],
  values: ["Gate values", "门名与百分比", ["gateName", "percent", "digits"]],
} as const satisfies Record<string,readonly [string,string,readonly (keyof PlotFormat)[]]>;

export type GraphicObject = keyof typeof definitions;
export const graphics = Object.keys(definitions) as GraphicObject[];
export function graphicName(group:GraphicObject, zh:boolean) {
  return definitions[group][zh ? 1 : 0];
}
export function acceptsGraphic(group: GraphicObject, kind: string) {
  switch (group) {
    case "page":
    case "grid": return true;
    case "dots": return kind === "scatter";
    case "palette": return kind === "density" || kind === "spectrum";
    case "gates":
    case "values": return kind !== "spectrum";
    default: return group === kind;
  }
}

export function copyGraphic(to:PlotFormat, from:PlotFormat, group:GraphicObject) {
  const result = { ...to };
  for (const key of definitions[group][2]) {
    // A built-in scale must not replace the recipient's saved custom stops.
    if ((key === "cold" || key === "hot") && from.gradient !== "custom") continue;
    Object.assign(result, { [key]: from[key] });
  }
  return result;
}
