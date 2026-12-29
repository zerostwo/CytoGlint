import { fontFamilies, textStyle, type PlotFormat } from "./plot-format.ts";

// Only presentation overrides. A gate without an override keeps following its
// owner's plot and future changes to its defaults, including automatic colors.
export type GateAppearance = {
  font?: string;
  size?: number;
  bold?: boolean;
  italic?: boolean;
  text?: string; // "#rrggbb" or "gate" for the current ink
  lineWidth?: number;
  digits?: number;
};

export type GateStyle = GateAppearance & {
  color?: string;
  // A transferred palette entry is still automatic, not a manual ink.
  // It follows the plot's palette switch and never enables member coloring.
  paletteColor?: string;
  name?: boolean;
  percent?: boolean;
  colorMembers?: boolean;
  // A default outline color must not enable event coloring like a custom ink.
  blackOnCreate?: boolean;
};

const inks = [
  "#0978bc",
  "#cc381e",
  "#028466",
  "#8945bd",
  "#ba177c",
  "#966700",
  "#3161ab",
  "#279c9e",
];
export function gateInk(id: string) {
  const num = Number(id.match(/\d+$/)?.[0]);
  const key = Number.isSafeInteger(num)
    ? num
    : [...id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 0);
  return inks[key % inks.length];
}
export const resolveGateColor = (id: string, f: PlotFormat, style?: GateStyle, native?: string) =>
  style?.color ??
  (style?.blackOnCreate ? "#000000" : f.sourceColors ? (style?.paletteColor ?? native ?? gateInk(id)) : f.gateColor);

// Existing documents may rely on the original implicit event coloring.
// A new outline edit must preserve the effective switch for each target.
export const showsEventColor = (f: Pick<PlotFormat,"colorEvents">, style?: GateStyle) =>
  style?.colorMembers ?? (!!style?.color || f.colorEvents);

export function styleWithColor(f: Pick<PlotFormat,"colorEvents">, style: GateStyle | undefined, color: string): GateStyle {
  return { ...style, color, colorMembers: showsEventColor(f,style) };
}

export function validAppearanceEntry(key: string, value: unknown) {
  switch (key) {
    case "font": return fontFamilies.some(f => f === value);
    case "size": return typeof value === "number" && value >= 6 && value <= 20;
    case "bold":
    case "italic": return typeof value === "boolean";
    case "text": return value === "gate" || (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value));
    case "lineWidth": return typeof value === "number" && value >= 0.5 && value <= 4;
    case "digits": return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 4;
    default: return false;
  }
}

export function inheritGateAppearance(style: GateStyle) {
  const next = { ...style };
  for (const key of ["font", "size", "bold", "italic", "text", "lineWidth", "digits"] as const)
    delete next[key];
  return next;
}

export function gateAppearance(format: PlotFormat, ink: string, style?: GateStyle) {
  const label = textStyle(format, "gateLabel", ink);
  return {
    font: style?.font ?? label.font,
    size: style?.size ?? label.size,
    bold: style?.bold ?? label.bold,
    italic: style?.italic ?? label.italic,
    text: style?.text === "gate" ? ink : style?.text ?? label.text,
    lineWidth: style?.lineWidth ?? format.gateWidth,
    digits: style?.digits ?? format.digits,
  };
}
