import {preferences as spacePreferences} from "./space-context.ts";
// Plot appearance is independent of gate definitions, event masks and engine settings.
export const fontFamilies = [
  "Arial",
  "Microsoft Sans Serif",
  "Helvetica",
  "Calibri",
  "Verdana",
  "Tahoma",
  "Times New Roman",
  "Georgia",
  "Courier New",
  "Microsoft YaHei",
  "PingFang SC",
] as const;
export const gradients = {
  spectral: ["#273db4", "#00a2de", "#1abb85", "#ecea29", "#ff9400", "#c61915"],
  viridis: ["#440154", "#3b528b", "#21918c", "#5ec962", "#fde725"],
  inferno: ["#160b39", "#57106e", "#bc3754", "#f98e09", "#fcffa4"],
  gray: ["#dfdfdf", "#111111"],
  custom: ["#b7e0fa", "#003974"],
};
export const textParts = [
  "title",
  "xLabel",
  "yLabel",
  "xTicks",
  "yTicks",
  "gateLabel",
] as const;
export type TextPart = (typeof textParts)[number];
export type TextStyle = {
  font: string;
  size: number;
  italic: boolean;
  bold: boolean;
  text: string;
  visible: boolean;
  autoColor?: true;
  weight?: number; // Only the two tick objects own axis strokes.
};
export type TextOverrides = Partial<Record<TextPart, Partial<TextStyle>>>;
export type PlotFormat = {
  objects?: TextOverrides;
  font: string;
  size: number;
  bold: boolean;
  italic: boolean;
  text: string;
  background: string;
  point: string;
  outside: string;
  dotSize: number;
  opacity: number;
  pointShape: "circle" | "square";
  gradient: keyof typeof gradients;
  cold: string;
  hot: string;
  smoothDensity: boolean;
  binSize: number;
  histogram: string;
  fill: "solid" | "tint" | "none";
  smoothHistogram: boolean;
  contour: string;
  weight: number;
  grid: boolean;
  gridColor: string;
  frame: boolean;
  labels: boolean;
  numbers: boolean;
  title: boolean;
  gateName: boolean;
  percent: boolean;
  gateColor: string;
  sourceColors: boolean;
  colorEvents: boolean;
  gateWidth: number;
  digits: number;
};
export const defaultFormat: PlotFormat = {
  font: "Arial",
  size: 8,
  bold: false,
  italic: false,
  text: "#000000",
  background: "#ffffff",
  point: "#2355d4",
  outside: "#a1aec1",
  dotSize: 1.8,
  opacity: 55,
  pointShape: "square",
  gradient: "spectral",
  cold: "#b7e0fa",
  hot: "#003974",
  smoothDensity: false,
  binSize: 4,
  histogram: "#306bb4",
  fill: "tint",
  smoothHistogram: false,
  contour: "#2563a6",
  weight: 1,
  grid: false,
  gridColor: "#dae1e8",
  frame: true,
  labels: true,
  numbers: true,
  title: false,
  gateName: true,
  percent: true,
  gateColor: "#00776f",
  sourceColors: true,
  colorEvents: false,
  gateWidth: 1.5,
  digits: 1,
};
export const formatKey = "flowforge.plot.appearance.v1";
const limits: Partial<Record<keyof PlotFormat, [number, number]>> = {
  size: [6, 20],
  dotSize: [0.5, 6],
  opacity: [5, 100],
  binSize: [1, 10],
  weight: [0.5, 4],
  gateWidth: [0.5, 4],
  digits: [0, 4],
};
const choices: Partial<Record<keyof PlotFormat, readonly string[]>> = {
  font: fontFamilies,
  gradient: Object.keys(gradients),
  fill: ["none", "solid", "tint"],
  pointShape: ["square", "circle"],
};
const visibility: Record<TextPart, "labels" | "numbers" | "title" | null> = {
  title: "title",
  xLabel: "labels",
  yLabel: "labels",
  xTicks: "numbers",
  yTicks: "numbers",
  gateLabel: null,
};
export const textKeys = [
  "font",
  "size",
  "bold",
  "italic",
  "text",
  "visible",
] as const;
// Keep the manual swatch in the saved style. Resolve the active ink only when
// drawing, so recoloring a gate never writes a snapshot to another plot.
export function textStyle(f: PlotFormat, part: TextPart, gateInk?: string): TextStyle {
  const { font, size, bold, italic, text } = f;
  const key = visibility[part];
  return {
    font,
    size,
    bold,
    italic,
    text,
    visible: key ? f[key] : true,
    ...f.objects?.[part],
    ...(f.objects?.[part]?.autoColor
      ? {text: ((part === "title" || part === "gateLabel") && gateInk) || "#000000"}
      : {}),
  };
}
/** A gate override can hide a component but cannot re-enable hidden plot labels. */
export function allowsGateLabel(f: PlotFormat, key: "name" | "percent") {
  return f.objects?.gateLabel?.visible !== false && (key === "name" ? f.gateName : f.percent);
}
function cleanTextStyles(source: unknown, strict = false) {
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    if (strict) throw Error("Text style");
    return;
  }
  const result: TextOverrides = {};
  for (const [name, entry] of Object.entries(source)) {
    if (
      !textParts.includes(name as TextPart) ||
      !entry ||
      typeof entry !== "object" ||
      Array.isArray(entry)
    ) {
      if (strict) throw Error("Text object");
      continue;
    }
    const part: Partial<TextStyle> = {};
    for (const [k, v] of Object.entries(entry)) {
      const valid =
        k === "font"
          ? fontFamilies.some((font) => font === v)
          : k === "text"
            ? typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v)
            : k === "size"
              ? typeof v === "number" &&
                Number.isFinite(v) &&
                v >= 6 &&
                v <= 20
              : k === "weight" ? (name === "xTicks" || name === "yTicks") &&
                  typeof v === "number" && v >= 0.5 && v <= 4
              : k === "autoColor" ? v === true
              : ["italic", "bold", "visible"].includes(k) &&
                typeof v === "boolean";
      if (valid) Object.assign(part, { [k]: v });
      else if (strict) throw Error("Invalid text property");
    }
    if (Object.keys(part).length) result[name as TextPart] = part;
  }
  return Object.keys(result).length ? result : undefined;
}
// The saved style contains only leaf overrides. Group edits therefore round-trip
// through existing style files, even on clients without the object picker.
const textBranches = {
  axes: ["xLabel", "xTicks", "yLabel", "yTicks"],
  xAxis: ["xLabel", "xTicks"],
  yAxis: ["yLabel", "yTicks"],
  labels: ["xLabel", "yLabel"],
  ticks: ["xTicks", "yTicks"],
} as const;
export type TextTarget = TextPart | keyof typeof textBranches | "all";
export function textChildren(target: TextTarget): readonly TextPart[] {
  if (target === "all") return textParts;
  if (target in textBranches) return textBranches[target as keyof typeof textBranches];
  return [target as TextPart];
}
export function inheritTextStyle(f: PlotFormat, target: TextTarget): PlotFormat {
  const objects = { ...f.objects };
  for (const key of textChildren(target)) delete objects[key];
  const next: PlotFormat = { ...f, objects };
  if (!Object.keys(objects).length) delete next.objects;
  return next;
}

export function updateTextStyle(
  f: PlotFormat,
  part: TextTarget,
  key: Exclude<keyof TextStyle, "autoColor">,
  value: string | number | boolean,
): PlotFormat {
  const objects = { ...f.objects };
  if (part === "all") {
    if (key === "visible") {
      let next = f;
      for (const field of ["title","labels","numbers"] as const)
        next = setGroupVisibility(next, field, !!value);
      return updateTextStyle(next, "gateLabel", "visible", value);
    }
    for (const id of textParts) {
      const patch = { ...objects[id] };
      delete patch[key];
      if (key === "text") delete patch.autoColor;
      if (Object.keys(patch).length) objects[id] = patch;
      else delete objects[id];
    }
  } else {
    for (const id of textChildren(part)) {
      if (key === "weight" && id !== "xTicks" && id !== "yTicks") continue;
      const patch = { ...objects[id], [key]: value };
      if (key === "text") delete patch.autoColor;
      objects[id] = patch;
    }
  }
  const next: PlotFormat = {
    ...f,
    ...(part === "all" ? { [key]: value } : {}),
    objects,
  };
  if (!Object.keys(objects).length) delete next.objects;
  return next;
}
export function setAutomaticColor(f: PlotFormat, part: TextTarget, value: boolean): PlotFormat {
  const objects = { ...f.objects };
  for (const id of textChildren(part)) {
    const patch = { ...objects[id] };
    if (value) patch.autoColor = true;
    else delete patch.autoColor;
    if (Object.keys(patch).length) objects[id] = patch;
    else delete objects[id];
  }
  const next: PlotFormat = { ...f, objects };
  if (!Object.keys(objects).length) delete next.objects;
  return next;
}
export function setGroupVisibility(
  f: PlotFormat,
  key: "labels" | "numbers" | "title",
  value: boolean,
): PlotFormat {
  const objects = { ...f.objects };
  for (const part of textParts) {
    if (visibility[part] !== key || !objects[part]) continue;
    const patch = { ...objects[part] };
    delete patch.visible;
    if (Object.keys(patch).length) objects[part] = patch;
    else delete objects[part];
  }
  const next: PlotFormat = { ...f, [key]: value, objects };
  if (!Object.keys(objects).length) delete next.objects;
  return next;
}
export function parseFormat(source: unknown): PlotFormat {
  if (!source || typeof source !== "object") return { ...defaultFormat };
  const result = { ...defaultFormat };
  for (const k of Object.keys(defaultFormat) as (keyof PlotFormat)[]) {
    const v = (source as Record<string, unknown>)[k];
    if (typeof v !== typeof defaultFormat[k]) continue;
    if (typeof v === "number") {
      const [min, max] = limits[k]!;
      if (!Number.isFinite(v) || v < min || v > max) continue;
      if ((k === "digits" || k === "binSize") && !Number.isInteger(v)) continue;
    }
    if (
      typeof v === "string" &&
      !(choices[k]?.includes(v) ?? /^#[0-9a-f]{6}$/i.test(v))
    )
      continue;
    Object.assign(result, { [k]: v });
  }
  const objects = cleanTextStyles((source as PlotFormat).objects);
  if (objects) result.objects = objects;
  return result;
}
export function readFormat() {
  try {
    return parseFormat(JSON.parse(spacePreferences.getItem(formatKey) ?? "null"));
  } catch {
    return { ...defaultFormat };
  }
}
// This is a clipboard preference. Never store it in a plot or a style file.
// Opposite edges follow their axis. Keep a single joined rectangle only
// when both strokes match, including in vector and print replays.
export function drawAxisFrame(
  ctx: CanvasRenderingContext2D, format: PlotFormat,
  left: number, top: number, right: number, bottom: number,
  x = textStyle(format, "xTicks"), y = textStyle(format, "yTicks"),
) {
  const xWidth = x.weight ?? format.weight, yWidth = y.weight ?? format.weight;
  ctx.strokeStyle = x.text;
  ctx.lineWidth = xWidth;
  if (format.frame && xWidth === yWidth && x.text === y.text) {
    ctx.strokeRect(left, top, right - left, bottom - top);
    return;
  }
  ctx.beginPath();
  ctx.moveTo(left, bottom);
  ctx.lineTo(right, bottom);
  if (format.frame) {
    ctx.moveTo(left, top);
    ctx.lineTo(right, top);
  }
  ctx.stroke();
  ctx.strokeStyle = y.text;
  ctx.lineWidth = yWidth;
  ctx.beginPath();
  ctx.moveTo(left, top);
  ctx.lineTo(left, bottom);
  if (format.frame) {
    ctx.moveTo(right, top);
    ctx.lineTo(right, bottom);
  }
  ctx.stroke();
}

// Reserve space outside the plot so a frame cannot obscure ticks or statistics.
export const copyBorderPadding = 4;
export function drawCopyBorder(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  style: Pick<PlotFormat, "text" | "background">,
) {
  const inset = copyBorderPadding / 2;
  ctx.save();
  ctx.fillStyle = style.background;
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = style.text;
  ctx.lineWidth = 1;
  ctx.lineCap = "round";
  ctx.setLineDash([0, 3]);
  ctx.strokeRect(inset, inset, width - 2 * inset, height - 2 * inset);
  ctx.restore();
}

export function plotFont(
  style: Pick<TextStyle, "font" | "size" | "bold" | "italic">,
) {
  return (
    (style.italic ? "italic " : "") +
    (style.bold ? "bold " : "") +
    style.size +
    'pt "' +
    style.font +
    '", sans-serif'
  );
}
export function palette(format: PlotFormat) {
  const colors =
    format.gradient === "custom"
      ? [format.cold, format.hot]
      : gradients[format.gradient];
  return colors.map((hex) =>
    [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)),
  );
}
export function densityRamp(style: PlotFormat) {
  const stops = palette(style);
  return Array.from({ length: 256 }, (_, n) => {
    const offset = ((stops.length - 1) * n) / 255;
    const a = Math.min(stops.length - 2, Math.floor(offset));
    return (
      "rgb(" +
      stops[a]
        .map((v, c) => Math.round(v + (stops[a + 1][c] - v) * (offset - a)))
        .join(",") +
      ")"
    );
  });
}
// Symmetric display filter. Edges replicate their nearest bin. The engine bins are immutable.
export function smoothBins(bins: ArrayLike<number>, width: number, height = 1) {
  const out = new Float64Array(bins.length);
  for (let i = 0; i < bins.length; i++)
    out[i] =
      (bins[i % width ? i - 1 : i] +
        2 * bins[i] +
        bins[i % width < width - 1 ? i + 1 : i]) /
      4;
  if (height === 1) return out;
  return out.map(
    (v, i) =>
      (out[i < width ? i : i - width] +
        2 * v +
        out[i + width < bins.length ? i + width : i]) /
      4,
  );
}
export function drawHistogram(
  ctx: CanvasRenderingContext2D,
  bins: { x0: number; x1: number; count: number }[],
  toPixel: (p: [number, number]) => [number, number],
  format: PlotFormat,
) {
  if (!bins.length) return;
  const counts = bins.map((b) => b.count),
    values = format.smoothHistogram
      ? smoothBins(counts, counts.length)
      : counts;
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = format.histogram;
  ctx.lineWidth = format.weight;
  ctx.beginPath();
  ctx.moveTo(...toPixel([bins[0].x0, 0]));
  bins.forEach((b, i) => {
    if (format.smoothHistogram)
      ctx.lineTo(...toPixel([(b.x0 + b.x1) / 2, values[i]]));
    else {
      ctx.lineTo(...toPixel([b.x0, values[i]]));
      ctx.lineTo(...toPixel([b.x1, values[i]]));
    }
  });
  ctx.lineTo(...toPixel([bins[bins.length - 1].x1, 0]));
  if (format.fill !== "none") {
    ctx.globalAlpha = format.fill === "tint" ? 0.35 : 1;
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  ctx.stroke();
  ctx.restore();
}

const templateType = "flowforge.plot-style.v1";
export const serializeStyle = (format: PlotFormat) =>
  JSON.stringify({ type: templateType, format: parseFormat(format) }, null, 2);
export function loadStyle(text: string) {
  if (text.length > 16384) throw Error("Style size");
  const template = JSON.parse(text);
  if (template?.type !== templateType || !template.format)
    throw Error("Style version");
  // Presets from the initial appearance release predate event colouring.
  if (
    template.format &&
    typeof template.format === "object" &&
    !("colorEvents" in template.format)
  )
    template.format.colorEvents = false;
  const value = parseFormat(template.format);
  if ("objects" in template.format)
    cleanTextStyles(template.format.objects, true);
  for (const key of Object.keys(defaultFormat) as (keyof PlotFormat)[])
    if (template.format[key] !== value[key]) throw Error("Style: " + key);
  return value;
}
