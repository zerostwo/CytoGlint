import { axisMultiplier, axisTickPixel, layoutAxisTickLabels, previewAxisTicks } from "./axis-ticks.ts";
import { textStyle, type PlotFormat, type TextStyle } from "./plot-format.ts";
import type { Curve, Display } from "./fit-panel";
import type { StoredFit } from "./fit-record";
import type { ViewIndex } from "./fit-views";

export type FitFormats = { views: ViewIndex; get: (id: string) => PlotFormat; base: PlotFormat };

// A manual report refers to a reviewed fit, not a specific tile. Borrow a
// plot's appearance only if the record and its host are uniquely identified.
export function reportFitAppearance(styles: FitFormats | null, record: StoredFit) {
  if (!styles) return;
  const match = record.linkId ? [...styles.views.values()].filter(view =>
    view.sample === record.input.sample_id && view.link === record.linkId &&
    view.record.id === record.id && view.record.status === "ok") : [];
  return match.length === 1
    ? { format: styles.get(match[0].plot), display: match[0].display }
    : { format: styles.base, display: undefined };
}

// Measured histograms follow the plot appearance. A deliberate observation
// override in fit settings wins without affecting the component palette.
export function fitHistogram(f: PlotFormat, d: Display) {
  return {
    color: d.colors.observed ?? f.histogram,
    opacity: f.fill === "none" ? 0 : f.fill === "solid" ? 1 : 0.38,
  };
}

export function fitHeight(counts: readonly number[], shown: Curve[]) {
  let high = Math.max(1, ...counts);
  for (const curve of shown) high = Math.max(high, ...curve.values);
  return Math.ceil(high * 1.08);
}

export const lineHeight = (s: {size: number}) => Math.ceil(s.size * 1.7);

export function fitText(format: PlotFormat) {
  return {
    xLabel: textStyle(format, "xLabel"),
    yLabel: textStyle(format, "yLabel"),
    xTicks: textStyle(format, "xTicks"),
    yTicks: textStyle(format, "yTicks"),
  };
}

// SVG and canvas share the same limits, factors and ticks. A label may be
// shifted away from the edge, but the grid and tick stay at the data value.
export function fitAxis(
  format: PlotFormat,
  vertical: boolean,
  bounds: [number, number],
  pixels: [number, number],
  extent: [number, number],
  log: boolean,
  measure: (style: TextStyle, text: string) => number,
  maxWidth?: number,
) {
  const style = textStyle(format, vertical ? "yTicks" : "xTicks");
  const logarithmic = !vertical && log;
  const amount = axisMultiplier(bounds, !vertical && !logarithmic && textStyle(format, "xLabel").visible);
  const ticks = previewAxisTicks({type: logarithmic ? "log10" : "linear"}, ...bounds,
    Math.abs(pixels[1] - pixels[0]) < 250 ? 3 : 5);
  const labels = layoutAxisTickLabels({
    ticks, bounds, sourceBounds: bounds, vertical, pixels,
    extent: vertical ? [extent[0], Math.max(extent[1], pixels[0] + lineHeight(style)/2)] : extent,
    scale: 1, factor: amount.factor, logarithmic, maxWidth,
    measure: text => ({ width: measure(style, text), height: lineHeight(style) }),
  });
  return {
    caption: amount.caption,
    weight: style.weight ?? format.weight,
    labels: style.visible ? labels : [],
    marks: ticks.map(t => ({ major: t.major, pixel: axisTickPixel(t.position, bounds, pixels) })),
  };
}
