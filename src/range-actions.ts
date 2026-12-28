import type { AxisRanges, PlotData, PlotState, Sample } from "./types";
export type ViewTool = ZoomTool | "pan";
// A view tool belongs to the current worksheet. In a comparison view the
// other samples remain selectable, without applying an edit to the wrong tube.
export function plotViewTool(
  tool: ViewTool | undefined,
  owner: string,
  activeSample: string | undefined,
  plot: Pick<PlotState, "visible" | "kind">,
  available: boolean | undefined,
  fitted: boolean,
): ViewTool | undefined {
  if (owner !== activeSample || !plot.visible || available === false ||
      plot.kind === "spectrum" || fitted) return;
  return tool;
}

export type RangeCommand = ViewTool | "auto" | "full" | "center-in" | "center-out";

// Shift is required to type "+" on many keyboards. Avoid interpreting other
// shifted shortcuts, IME input, or AltGr as plot commands.
export function rangeShortcut(
  e: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey" | "isComposing">,
): RangeCommand | undefined {
  if (e.isComposing || e.altKey || e.ctrlKey === e.metaKey) return;
  if (e.key === "+" || e.code === "Equal" || e.code === "NumpadAdd") return "in";
  if (e.shiftKey) return;
  if (e.key === "-" || e.code === "Minus" || e.code === "NumpadSubtract") return "out";
  if (!e.ctrlKey) return;
  if (e.code === "KeyA") return "auto";
  if (e.code === "KeyF") return "full";
  if (e.code === "KeyM") return "pan";
}

export function fullRange(sample: Sample, plot: PlotState): AxisRanges | undefined {
  const axis = (a: "x" | "y"): [number, number] | null => {
    const lower = plot.settings[a === "x" ? "x_transform" : "y_transform"].type === "log10" ? 1 : 0;
    const upper = sample.channels[plot.settings[a]]?.range;
    return Number.isFinite(upper) && upper > lower ? [lower, upper] : null;
  };
  const x = axis("x"),
    y = plot.kind === "histogram" ? null : axis("y");
  return !x || (!y && plot.kind !== "histogram") ? undefined : { x, y };
}
export function zoomBounds(data: PlotData, factor: number): AxisRanges {
  const [x0, x1, y0, y1] = data.bounds;
  const zoom = (a: number, b: number, counts = false): [number, number] => {
    const size = (b - a) * factor;
    let lo = (a + b - size) / 2;
    if (counts) lo = Math.max(0, lo);
    return [lo, lo + size];
  };
  return { x: zoom(x0, x1), y: zoom(y0, y1, !!data.histogram) };
}

export type ZoomTool = "in" | "out";
export type ZoomDirection = "x" | "y" | "both";
export type ZoomPoint = { x: number; y: number };
export type ZoomBox = { left: number; top: number; width: number; height: number };

// Rebinning a histogram changes the height of its highest bin. When the
// user works on X alone, keep the displayed count interval through rebinning.
// A layered histogram instead scales its Y axis from the layer peaks. An X
// gesture must not pin or change the underlying plot's hidden count range.
export function preserveCountRange(
  data: Pick<PlotData, "bounds" | "histogram">,
  ranges: Partial<AxisRanges>,
  profileAxis = false,
): Partial<AxisRanges> {
  if (profileAxis) return { x: ranges.x };
  return data.histogram && ranges.x && ranges.y === undefined
    ? { ...ranges, y: [data.bounds[2], data.bounds[3]] }
    : ranges;
}

const clamp = (value: number, size: number) => Math.min(size, Math.max(0, value));

/**
 * Work in the same transformed coordinates as PlotData.bounds. An omitted axis
 * remains untouched, including its automatic-range state. Moving a few pixels
 * on a click is fine, but a collapsed drag never turns into a click to zoom.
 */
export function pointerZoom(
  data: Pick<PlotData, "bounds" | "histogram">,
  tool: ZoomTool,
  dir: ZoomDirection,
  start: ZoomPoint,
  end: ZoomPoint,
  width: number,
  height: number,
  dragged = false,
  profileAxis = false,
): { ranges: Partial<AxisRanges>; box?: ZoomBox } | undefined {
  if (width <= 0 || height <= 0 || ![width, height, start.x, start.y, end.x, end.y].every(Number.isFinite))
    return;
  // Both the rubber band and the submitted interval use only editable axes.
  // A flat horizontal drag is valid on a peak-scaled histogram overlay.
  if (profileAxis && dir === "y") return;
  const horizontal = dir !== "y",
    vertical = dir !== "x" && !profileAxis;
  const x = clamp(start.x, width),
    y = clamp(start.y, height);
  const u = clamp(end.x, width),
    v = clamp(end.y, height);
  const dx = end.x - start.x,
    dy = end.y - start.y;
  const selecting = dragged || Math.hypot(dx, dy) >= 4;
  const box = selecting
    ? {
        left: horizontal ? Math.min(x, u) : 0,
        top: vertical ? Math.min(y, v) : 0,
        width: horizontal ? Math.abs(x - u) : width,
        height: vertical ? Math.abs(y - v) : height,
      }
    : undefined;
  if (box && (tool === "out" || box.width < 4 || box.height < 4)) return;
  const [x0, x1, y0, y1] = data.bounds;
  const ranges: Partial<AxisRanges> = {};
  function scale(
    a: number,
    b: number,
    pivot: number,
    lo: number,
    hi: number,
    countAxis = false,
  ): [number, number] {
    const span = b - a;
    if (box) return [lo === 0 ? a : a + lo * span, hi === 1 ? b : a + hi * span];
    // A click keeps the pointed value under the cursor. Histogram counts
    // cannot go below zero, so translate that axis when the lower edge binds.
    const factor = tool === "in" ? 0.5 : 1.2;
    const lower = a + span * pivot * (1 - factor);
    const first = countAxis ? Math.max(0, lower) : lower;
    return [first, first + span * factor];
  }
  if (horizontal) ranges.x = scale(x0, x1, x / width, Math.min(x, u) / width, Math.max(x, u) / width);
  if (vertical)
    ranges.y = scale(
      y0,
      y1,
      1 - y / height,
      1 - Math.max(y, v) / height,
      1 - Math.min(y, v) / height,
      !!data.histogram,
    );
  for (const pair of Object.values(ranges))
    if (!pair || !pair.every(Number.isFinite) || pair[0] >= pair[1]) return;
  if (
    (!ranges.x || (ranges.x[0] === x0 && ranges.x[1] === x1)) &&
    (!ranges.y || (ranges.y[0] === y0 && ranges.y[1] === y1))
  )
    return;
  return { box, ranges };
}
