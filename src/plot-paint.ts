import type { ReportPlotOptions } from "./report-plot-options";
import { copyBorderPadding, drawCopyBorder, type PlotFormat } from "./plot-format.ts";

// Replay the two drawing layers at export resolution without capturing editing controls.
type Paint = (ctx: CanvasRenderingContext2D, printing: boolean, report?: ReportPlotOptions, paper?: boolean) => void;
type PaperSize = { width: number; height: number };
export type PlotScene = {
  width: number;
  height: number;
  list: readonly { paint: Paint; paper?: PaperSize }[];
  axisDescription?: string;
};
export type PlotSource = Element | PlotScene;
type EventLayer = { plots: number; data: object; inputs: readonly unknown[] };

// A change in the per-plot preview budget can cause the engine to send a
// fresh drawing even when the point cap and every value are unchanged.
// Compare only wire data (dense arrays and plain objects), never the sample,
// live workspace, statistics, or a subset of the displayed coordinates.
function sameValues(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameValues(a[i], b[i])) return false;
    return true;
  }
  if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k =>
    Object.hasOwn(b, k) && sameValues(Reflect.get(a, k), Reflect.get(b, k)));
}

const layers = new WeakMap<
  HTMLCanvasElement,
  { width: number; height: number; paint: Paint; axisDescription?: string; paper?: PaperSize; events?: EventLayer; dpr: number }
>();
export function paintLayer(
  node: HTMLCanvasElement,
  size: { width: number; height: number },
  paint: Paint,
  axisDescription?: string,
  paper?: PaperSize,
  events?: EventLayer,
) {
  const { width, height } = size;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(width * dpr),
    h = Math.round(height * dpr);
  const previous = events && layers.get(node);
  const unchangedSize = node.width === w && node.height === h;
  if (node.width !== w) node.width = w;
  if (node.height !== h) node.height = h;
  const ctx = node.getContext("2d");
  if (!ctx) return;
  // Exports always replay the latest accepted drawing, even when the
  // existing screen pixels need no update. Never skip a resize or DPR change.
  layers.set(node, { width, height, paint, axisDescription, paper, events, dpr });
  const old = previous?.events;
  if (events && old && events.plots > old.plots && unchangedSize &&
      previous.dpr === dpr && previous.width === width && previous.height === height &&
      old.inputs.length === events.inputs.length &&
      old.inputs.every((input, i) => Object.is(input, events.inputs[i])) &&
      sameValues(old.data, events.data)) return;
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  paint(ctx, false);
  ctx.restore();
}
export function plotLayers(tile: PlotSource | null): PlotScene | undefined {
  if (tile && !("matches" in tile)) return tile;
  if (tile?.matches('[data-report-unavailable="true"]')) return;
  const list = Array.from(
    tile?.querySelectorAll<HTMLCanvasElement>(".plot-frame > canvas") ?? [],
  ).map((n) => layers.get(n));
  const base = list[0];
  if (
    !base ||
    list.length !== 2 ||
    list.some(
      (layer) => layer?.width !== base.width || layer.height !== base.height,
    )
  )
    return;
  // A raw series is painted above both preview layers. Do not publish a
  // partial figure while the observer is still resizing its overlay.
  if (tile?.matches(".bi-thumbnail")) {
    const raw = tile.querySelector<HTMLCanvasElement>(":scope > canvas.bi-raw-layer");
    if (raw) {
      const layer = layers.get(raw);
      if (!layer || layer.width !== base.width || layer.height !== base.height) return;
      list.push(layer);
    }
  }
  const { width, height, axisDescription } = base;
  return { width, height, axisDescription, list: list.map(layer => ({ paint: layer!.paint, paper: layer!.paper })) };
}
export function renderPlot(
  tile: PlotSource | null = document.querySelector(".plot-tile.active"),
  scale = 3,
  border?: Pick<PlotFormat, "text" | "background">,
  report?: ReportPlotOptions,
  maxEdge = 6000,
) {
  const base = plotLayers(tile);
  if (!base) return;
  const canvas = document.createElement("canvas");
  const margin = border ? copyBorderPadding : 0;
  const width = base.width + margin * 2, height = base.height + margin * 2;
  const factor = Math.min(scale, maxEdge / Math.max(width, height));
  canvas.width = Math.round(width * factor);
  canvas.height = Math.round(height * factor);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(factor, factor);
  if (border) {
    drawCopyBorder(ctx, width, height, border);
    ctx.translate(margin, margin);
  }
  for (const layer of base.list) {
    ctx.save();
    layer!.paint(ctx, true, report);
    ctx.restore();
  }
  return canvas;
}
// Report figures have their own logical drawing size. Only request it if
// every layer supports the same frame. Clipboard and normal export keep the
// exact screen scene; special plots without a paper painter keep theirs too.
export function renderReportPlot(tile: Element, options?: ReportPlotOptions) {
  const scene = plotLayers(tile);
  if (!scene) return;
  const frame = scene.list[0]?.paper;
  if (!frame) return scene.list.some(layer => layer.paper) ? undefined : renderPlot(scene, 2, undefined, options);
  if (!scene.list.every(l => l.paper?.width === frame.width && l.paper.height === frame.height)) return;
  return renderPlot({
    width: frame.width,
    height: frame.height,
    list: scene.list.map(layer => ({
      paint: (ctx, printing, report) => layer.paint(ctx, printing, report, true),
    })),
  }, 2, undefined, options);
}
export function capturePlot(tile?: Element | null, report?: ReportPlotOptions) {
  return renderPlot(tile, 2, undefined, report)?.toDataURL("image/png");
}
