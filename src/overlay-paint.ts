import { fitIdentifier } from "./fit-identifier.ts";
import { legendLabels, placeLegend } from "./overlay-workspace";
import { drawAxisFrame, plotFont, textStyle, type PlotFormat } from "./plot-format";
import { axisCaptionText, axisMultiplier, axisTickPixel, overlayHistogramTicks, layoutAxisTickLabels, plotAxisMultiplier, previewAxisTicks } from "./axis-ticks";
import {
  overlayHistogram,
  type OverlayHistogram,
  type OverlayHistogramFormat,
  type OverlayLayer,
  type OverlaySource,
} from "./overlay-data";
import type { Transform } from "./types";

import { chartWidth, chartHeight, left, right, top, bottom } from "./overlay-geometry";
import type { OverlayGate, OverlayShape } from "./overlay-query";
export { chartWidth, chartHeight };
export type LegendPoint = { x: number; y: number };
export type LegendBox = LegendPoint & { w: number; h: number; labels: string[] };
export type VisibleLayer = OverlayLayer & { source: OverlaySource; title: string };
type RenderOptions = OverlayHistogramFormat & {
  format: PlotFormat;
  legend: boolean;
  position?: LegendPoint;
  xTitle: string;
  yTitle: string;
  caption: string;
  gates?: OverlayGate[];
  draft?: OverlayShape;
  trail?: Pair[];
};
type Pair = [number, number];

function fit(ctx: CanvasRenderingContext2D, text: string, width: number) {
  if (ctx.measureText(text).width <= width) return text;
  let n = text.length;
  while (n > 0 && ctx.measureText(text.slice(0, n) + "…").width > width) n--;
  return text.slice(0, n) + "…";
}

function drawAxis(
  ctx: CanvasRenderingContext2D,
  transform: Transform,
  title: string,
  bounds: Pair,
  pixels: Pair,
  vertical: boolean,
  format: PlotFormat,
  percent = false,
  profile?: ReturnType<typeof overlayHistogram>,
) {
  const ticks = profile
    ? overlayHistogramTicks(profile)
    : previewAxisTicks(transform, bounds[0], bounds[1], 5);
  const unit = profile ? axisMultiplier([0, profile.peak], !percent) : plotAxisMultiplier(bounds, transform);
  const numbers = textStyle(format, vertical ? "yTicks" : "xTicks");
  const axis = textStyle(format, vertical ? "yLabel" : "xLabel");
  // Preserve the chart's bounds and the coordinate mapping of drawn gates.
  // Fit unusually large pairs of text objects inside the fixed PNG gutter.
  const multiplier = numbers.visible ? unit.caption : "";
  const total = (numbers.visible ? numbers.size : 0) + (axis.visible || multiplier ? axis.size : 0);
  const scale = vertical ? 1 : Math.min(1, 33 / total);
  const tickHeight = numbers.size * scale * 4 / 3;
  const axisHeight = axis.size * scale * 4 / 3;
  ctx.font = plotFont({ ...numbers, size: numbers.size * scale });
  ctx.fillStyle = numbers.text;
  ctx.strokeStyle = numbers.text;
  ctx.lineWidth = numbers.weight ?? format.weight;
  const labels = layoutAxisTickLabels({
    ticks,
    bounds,
    pixels,
    scale: 1,
    vertical,
    factor: unit.factor,
    sourceBounds: profile || transform.type === "log10" ? undefined : bounds,
    percent: percent && !axis.visible,
    logarithmic: transform.type === "logicle" || transform.type === "log10",
    asinh: !profile && transform.type === "asinh",
    extent: vertical ? [pixels[1] - 9, pixels[0] + 9] : [left - 22, chartWidth - 3],
    maxWidth: vertical ? left - Math.max(28, axisHeight + 11) : undefined,
    measure: (text) => ({ width: ctx.measureText(text).width, height: tickHeight + 1 }),
  });
  ctx.textBaseline = "middle";
  for (const { tick, label, pixel, rotated } of labels) {
    const p = axisTickPixel(tick.position, bounds, pixels);
    if (format.grid) {
      ctx.save();
      ctx.strokeStyle = format.gridColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (vertical) {
        ctx.moveTo(left, p);
        ctx.lineTo(right, p);
      } else {
        ctx.moveTo(p, top);
        ctx.lineTo(p, bottom);
      }
      ctx.stroke();
      ctx.restore();
    }
    ctx.beginPath();
    if (vertical) {
      ctx.moveTo(left - 4, p);
      ctx.lineTo(left, p);
    } else {
      ctx.moveTo(p, bottom);
      ctx.lineTo(p, bottom + 4);
    }
    ctx.stroke();
    if (!numbers.visible) continue;
    ctx.save();
    ctx.textAlign = vertical ? "right" : "center";
    if (rotated) {
      ctx.translate(left - 8 - tickHeight / 2, pixel);
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = "center";
      ctx.fillText(label, 0, 0);
    } else ctx.fillText(label, vertical ? left - 7 : pixel, vertical ? pixel : bottom + 6 + tickHeight / 2);
    ctx.restore();
  }
  if (!axis.visible && !multiplier) return;
  ctx.save();
  ctx.fillStyle = axis.text;
  ctx.font = plotFont({ ...axis, size: axis.size * scale });
  ctx.textAlign = "center";
  if (vertical) {
    ctx.translate(2 + axisHeight / 2, (top + bottom) / 2);
    ctx.rotate(-Math.PI / 2);
  } else ctx.translate((left + right) / 2, bottom + 8 + (numbers.visible ? tickHeight : 0) + axisHeight / 2);
  ctx.fillText(
    axisCaptionText(axis.visible ? title : "", multiplier, vertical ? bottom - top : right - left,
      text => ctx.measureText(text).width),
    0,
    0,
  );
  ctx.restore();
}

export function fillMarker(
  ctx: CanvasRenderingContext2D,
  marker: OverlayLayer["marker"],
  cx: number,
  cy: number,
  size: number,
) {
  const half = size / 2;
  if (marker === "circle") {
    ctx.beginPath();
    ctx.arc(cx, cy, half, 0, 2 * Math.PI);
    ctx.fill();
  } else if (marker === "cross") {
    const bar = size / 3;
    ctx.fillRect(cx - half, cy - bar / 2, size, bar);
    ctx.fillRect(cx - bar / 2, cy - half, bar, bar);
    ctx.fillRect(cx - bar / 2, cy + bar / 2, bar, bar);
  } else ctx.fillRect(cx - half, cy - half, size, size);
}

export function drawOverlay(
  ctx: CanvasRenderingContext2D,
  layers: VisibleLayer[],
  options: RenderOptions,
  layout?: LegendBox,
): LegendBox | undefined {
  if (!layers.length) return;
  const { format } = options;
  ctx.fillStyle = format.background;
  ctx.fillRect(0, 0, chartWidth, chartHeight);
  const base = layers[0].source.plot;
  const hist = base.kind === "histogram";
  const xBounds: Pair = [
    Math.min(...layers.map((r) => r.source.data.bounds[0])),
    Math.max(...layers.map((r) => r.source.data.bounds[1])),
  ];
  const profile = hist ? overlayHistogram(layers.map(l => l.source.data.histogram!), options) : undefined;
  const span = (bottom - top) / (profile?.factor ?? 1);
  const yBounds: Pair = profile
    ? [0, profile.peak * profile.factor]
    : [
        Math.min(...layers.map((r) => r.source.data.bounds[2])),
        Math.max(...layers.map((r) => r.source.data.bounds[3])),
      ];
  const x = (p: number) => axisTickPixel(p, xBounds, [left, right]);
  const y = (p: number) => axisTickPixel(p, yBounds, [bottom, top]);
  const yScale = hist ? { type: "linear" as const } : base.settings.y_transform;
  drawAxis(ctx, base.settings.x_transform, options.xTitle, xBounds, [left, right], false, format);
  drawAxis(
    ctx,
    yScale,
    options.yTitle,
    yBounds,
    [bottom, top],
    true,
    format,
    hist && options.normalize,
    profile,
  );
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top, right - left, bottom - top);
  ctx.clip();
  drawLayers(ctx, layers, options, profile?.profiles ?? [], profile?.shift ?? 0, span, x, y, left, right, bottom);
  ctx.globalAlpha = 1;
  const gateText = textStyle(format, "gateLabel", format.gateColor);
  const gateLabels: [number,number][] = [];
  const drawGate = (shape: OverlayShape, name?: string) => {
    ctx.save();
    ctx.strokeStyle = format.gateColor;
    ctx.lineWidth = format.gateWidth;
    if (!name) ctx.setLineDash([5, 3]);
    ctx.fillStyle = "rgba(28,102,122,.07)";
    let a = left,
      b = top;
    ctx.beginPath();
    if (shape.type === "range") {
      a = x(shape.min);
      ctx.rect(a, top, x(shape.max) - a, bottom - top);
    } else if (shape.type === "rectangle") {
      a = x(shape.x_min);
      b = y(shape.y_max);
      ctx.rect(a, b, x(shape.x_max) - a, y(shape.y_min) - b);
    } else if (shape.type === "ellipse") {
      a = x(shape.cx);
      b = y(shape.cy + shape.ry);
      ctx.ellipse(
        a,
        y(shape.cy),
        Math.abs(x(shape.cx + shape.rx) - a),
        Math.abs(y(shape.cy) - b),
        0,
        0,
        2 * Math.PI,
      );
    } else {
      const points = shape.vertices;
      a = x(points[0][0]);
      b = y(points[0][1]);
      ctx.moveTo(a, b);
      for (const [u, v] of points.slice(1)) ctx.lineTo(x(u), y(v));
      ctx.closePath();
    }
    ctx.fill();
    ctx.stroke();
    if (name && gateText.visible && format.gateName) {
      ctx.font = plotFont(gateText);
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      const label = fitIdentifier(name, right - left - 7, text => ctx.measureText(text).width, true);
      const width = ctx.measureText(label).width;
      const xx = Math.max(left + 3, Math.min(right - width - 4, a + 3)),
        yy = Math.max(top + 3, Math.min(bottom - 2 - gateText.size * 4 / 3, b + 2));
      // A solid label plate works on both transparent vectors and raster copies.
      const labelHeight = gateText.size * 4 / 3;
      ctx.fillStyle = format.background;
      gateLabels.push([xx, yy + labelHeight / 2], [xx + width, yy + labelHeight / 2]);
      ctx.fillRect(xx - 2, yy - 1, width + 4, labelHeight + 2);
      ctx.fillStyle = gateText.text;
      ctx.fillText(label, xx, yy + labelHeight / 2);
    }
    ctx.restore();
  };
  options.gates?.forEach((g) => drawGate(g.shape, g.name));
  if (options.draft) drawGate(options.draft);
  if (options.trail?.length) {
    ctx.strokeStyle = "#083f58";
    ctx.fillStyle = "#083f58";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    options.trail.forEach(([u, v], i) => {
      ctx.fillRect(x(u) - 2, y(v) - 2, 4, 4);
      if (i === 0) ctx.moveTo(x(u), y(v));
      else ctx.lineTo(x(u), y(v));
    });
    ctx.stroke();
  }
  ctx.restore();
  drawAxisFrame(ctx, format, left, top, right, bottom);
  ctx.font = plotFont({ ...format, size: Math.min(format.size, 14) });
  ctx.fillStyle = format.text;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(fit(ctx, options.caption, right - left), left, 12);
  if (!options.legend) return;
  ctx.font = plotFont(format);
  const step = Math.max(16, Math.ceil(format.size * 4 / 3) + 4);
  const w = layout?.w ?? Math.min(248, Math.ceil(Math.max(...layers.map((r) => ctx.measureText(r.title).width))) + 29);
  const h = step * layers.length + 8;
  const x0 = Math.max(left + 1, Math.min(right - w - 1, options.position?.x ?? right - w - 6));
  const y0 = Math.max(top + 1, Math.min(bottom - h - 1, options.position?.y ?? top + 6));
  const box = { left: x0, top: y0, width: w, height: h };
  const { left: lx, top: ly } = layout ? {left: layout.x, top: layout.y} : options.position ? box :
    placeLegend({left, top, width: right - left, height: bottom - top}, box, gateLabels);
  ctx.fillStyle = format.background + "ed";
  ctx.fillRect(lx, ly, w, h);
  ctx.strokeStyle = "#c1ced8";
  ctx.strokeRect(lx, ly, w, h);
  // Detached export canvases can resolve fallback CJK fonts differently.
  // Reuse the measured on-screen legend instead of abbreviating it twice.
  const labels = layout?.labels ?? legendLabels(
    layers.map(({ title }) => ({title})), text => ctx.measureText(text).width <= w - 27,
  );
  layers.forEach(({ color, marker, weight }, i) => {
    const row = ly + (i + 0.5) * step + 4;
    ctx.fillStyle = color;
    if (hist) ctx.fillRect(lx + 5, row - (weight ?? 1.45) / 2, 11, weight ?? 1.45);
    else fillMarker(ctx, marker, lx + 10.5, row, 9);
    ctx.fillStyle = format.text;
    ctx.fillText(labels[i], lx + 21, row);
  });
  return { x: lx, y: ly, w, h, labels };
}

// Shared by the overlay editor and the live plot so bin edges, opacity and
// point styles also match on high resolution and vector copies.
export function drawLayers(ctx:CanvasRenderingContext2D,layers:VisibleLayer[],
  options:Pick<RenderOptions,"fill" | "smooth">,profiles:OverlayHistogram[],
  shift:number, span:number, x:(n:number)=>number,y:(n:number)=>number,
  left:number,right:number,bottom:number) {
  ctx.save();
  layers.forEach(({ source, color, opacity, marker, weight }, index) => {
    ctx.fillStyle = ctx.strokeStyle = color;
    ctx.globalAlpha = opacity / 100;
    const data = source.data;
    if (!data.histogram) {
      const size = weight ?? 1.7;
      for (const [u, v, member] of data.points) {
        if (source.selected && !member) continue;
        const cx = x(u),
          cy = y(v);
        fillMarker(ctx, marker, cx, cy, size);
      }
      return;
    }
    const offset = index * shift * span;
    const bins = data.histogram.bins;
    ctx.beginPath();
    ctx.moveTo(x(bins[0].x0), bottom - offset);
    for (const [i, bin] of bins.entries()) {
      const h = y(profiles[index].values[i]) - offset;
      // Match the ordinary histogram. The profile already contains the
      // smoothed heights, so only the path geometry changes here.
      if (options.smooth) ctx.lineTo(x((bin.x0 + bin.x1) / 2), h);
      else {
        ctx.lineTo(x(bin.x0), h);
        ctx.lineTo(x(bin.x1), h);
      }
    }
    ctx.lineTo(x(bins[bins.length - 1].x1), bottom - offset);
    if (options.fill !== "none") {
      ctx.save();
      if (options.fill === "tinted") ctx.globalAlpha *= 0.16;
      ctx.fill();
      ctx.restore();
    }
    ctx.lineWidth = weight ?? 1.45;
    ctx.stroke();
    if (offset > 0) {
      ctx.globalAlpha = 0.5;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(left, bottom - offset);
      ctx.lineTo(right, bottom - offset);
      ctx.stroke();
    }
  });
  ctx.restore();
}
