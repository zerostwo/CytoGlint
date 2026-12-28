import type { HeatOptions, heatSeries, mapPlate } from "./heat-map.ts";
import { formulaText } from "./batch-formula.ts";
import { formatEventPercent, formatFieldValue, formatNumber } from "./display-number.ts";

type Grid = Pick<ReturnType<typeof mapPlate>, "rows" | "columns" | "wells">;

// A well and its legend use the same geometry. The fourth (bottom) section
// stays white for three metrics, distinct from a missing observation in gray.
export function heatSection(count: number, slot: number, size: number) {
  const a = "0,0",
    b = size + ",0",
    c = size + "," + size,
    d = "0," + size;
  const mid = size / 2 + "," + size / 2;
  if (count === 1) return [a, b, c, d].join(" ");
  if (count === 2) return (slot === 0 ? [a, b, d] : [b, c, d]).join(" ");
  return [
    [a, mid, d],
    [a, b, mid],
    [b, c, mid],
    [d, mid, c],
  ][slot].join(" ");
}

// Make room for labels below each square, rather than squeezing numbers
// into triangles. Keeping all dimensions in the SVG also sizes image exports.
export function heatPlateSize(grid: Grid, count: number, labels: boolean, values: boolean) {
  const shared = grid.wells.some((w) => w.samples.length > 1);
  const captions = (labels ? 1 : 0) + (shared ? 1 : 0);
  const line = 15;
  const pitch = captions || (values && count) ? 68 : 44;
  const extent = pitch - 2;
  const width = Math.max(528, grid.columns * pitch + 36);
  const left = (width - grid.columns * pitch) / 2 + 10;
  const top = 54;
  const step = pitch + (captions + (values ? count : 0)) * line;
  const legend = top + grid.rows * step + 5;
  const keyHeight = 34;
  const height = legend + keyHeight * count + 23;
  return { width, height, top, left, pitch, extent, step, line, legend, keyHeight, shared };
}

// The threshold is a decision boundary. Use its significant digits for the
// legend and the unfocused input, even when ordinary wells show two decimals.
export function heatThresholdPrecision(raw: string) {
  const value = Math.abs(Number(raw));
  if (!Number.isFinite(value) || !value) return 2;
  const scientific = value >= 1e6 || value < 1e-3;
  const number = scientific ? value.toExponential().split("e")[0] : String(value);
  return Math.max(2, number.split(".")[1]?.length ?? 0);
}

// Manual mode may have inherited long floating-point readings from Auto.
// Preserve editable decimals without exposing their binary tail. The shared
// field formatter still adds digits if the two bounds would look identical.
export function heatLimitPrecision(raw: string) {
  return Math.min(8, heatThresholdPrecision(raw));
}

function thresholdText(value: number) {
  return formatFieldValue(String(value), undefined, heatThresholdPrecision(String(value)));
}

type HeatRange = Pick<ReturnType<typeof heatSeries>, "low" | "high">;

export function heatValue(n: number | null, c: HeatOptions, digits: number, range?: HeatRange) {
  if (n == null || !Number.isFinite(n)) return "—";
  if (c.formula) {
    // Respect the saved precision unless rounding conceals a threshold
    // crossing or collapses the entire gradient to a single label.
    const f = c.formula;
    const text = formulaText(n, f);
    const threshold = c.mode === "threshold";
    const low = threshold ? n : range?.low;
    const high = threshold ? Number(c.threshold.trim() || NaN) : range?.high;
    if (low == null || high == null || !Number.isFinite(low) || !Number.isFinite(high)) return text;
    if (low === high) {
      if (threshold && Number(n.toFixed(f.decimals)) !== n)
        return thresholdText(n) + (f.format === "percent" ? "%" : "");
      return text;
    }
    if (formulaText(low, f) !== formulaText(high, f)) return text;
    for (let decimals = Math.max(2, f.decimals + 1); decimals <= 8; decimals++) {
      const precise = { ...f, decimals };
      if (formulaText(low, precise) !== formulaText(high, precise)) return formulaText(n, precise);
    }
    return formatFieldValue(String(n), String(n === low ? high : low), 8) + (f.format === "percent" ? "%" : "");
  }
  const share = !c.fit && ["parent", "grandparent", "total"].includes(c.metric);
  const value = share ? formatEventPercent(n, digits) : formatNumber(n, digits);
  if (c.mode !== "threshold" || !c.threshold.trim()) return value;
  const limit = Number(c.threshold);
  if (!Number.isFinite(limit)) return value;
  if (n === limit) return digits === 0 && Number.isInteger(n) ? value : thresholdText(limit);
  // Show just enough precision to prevent opposite colors appearing equal.
  if (formatNumber(n, digits) === formatNumber(limit, digits))
    return formatFieldValue(String(n), c.threshold, Math.max(2, digits));
  return value;
}

// A narrow gradient can turn a group of visibly different wells into
// identical rounded numbers. Use the fewest extra digits that distinguish
// those colors. Clipped or identical shades do not demand extra precision.
// Explicit formula formats and threshold comparisons are handled by heatValue.
export function heatDisplayDigits(
  c: HeatOptions,
  digits: number,
  series: Pick<ReturnType<typeof heatSeries>, "values" | "paint" | "low" | "high">,
) {
  if (c.formula || c.mode === "threshold" ||
      (!c.fit && ["count", "events", "valid_count"].includes(c.metric))) return digits;
  const readings = c.mode === "manual" ? [...series.values, series.low, series.high] : series.values;
  const values = [...new Set(readings.filter((v): v is number => v != null && Number.isFinite(v)))];
  if (values.length < 2) return digits;
  for (let precision = digits; precision < 17; precision++) {
    const seen = new Map<string, number>();
    const conflict = values.some((value) => {
      const label = heatValue(value, c, precision);
      const previous = seen.get(label);
      if (previous !== undefined) return series.paint(previous).fill !== series.paint(value).fill;
      seen.set(label, value);
      return false;
    });
    if (!conflict) return precision;
  }
  return 17;
}

// Scale labels must agree across split wells, separate panels and their exports.
// Reserve both endpoints first, then label interior marks only when they fit.
export function heatTicks(
  s: Pick<ReturnType<typeof heatSeries>, "low" | "high" | "threshold">,
  c: HeatOptions,
  fmt: (n: number, c: HeatOptions) => string,
  span: number,
) {
  const { low, high, threshold } = s;
  const unit = c.formula?.format === "percent" ? "%" : "";
  if (c.mode === "threshold") {
    return ["< ", "≥ "].map((sign, pos) => ({
      pos,
      value: threshold,
      text: sign + thresholdText(threshold) + unit,
    }));
  }
  if (low == null || high == null) return [];
  const precise = (n: number, peer: number) =>
    formatFieldValue(String(n), String(peer), c.mode === "manual" ? heatLimitPrecision(String(n)) : undefined) + unit;
  const label = (n: number, peer: number) => (c.mode === "manual" ? precise(n, peer) : fmt(n, c));
  let a = label(low, high),
    b = label(high, low);
  if (low === high) return [{ pos: 0.5, value: low, text: a }];
  if (a === b) {
    a = precise(low, high);
    b = precise(high, low);
  }
  const endpoints = [
    { pos: 0, value: low, text: a },
    { pos: 1, value: high, text: b },
  ];
  const regular = (n: number) => (c.mode === "manual" ? formatNumber(n) + unit : fmt(n, c));
  if (regular(low) === regular(high)) return endpoints;
  const width = (str: string) => 8 * str.length + 7;
  for (const steps of [5, 4, 2]) {
    const middle = Array.from({ length: steps - 1 }, (_, i) => {
      const pos = (i + 1) / steps;
      const value = Number.isFinite(high - low) ? low + (high - low) * pos : low * (1 - pos) + high * pos;
      const text = regular(value);
      return { pos, value, text };
    });
    const ticks = [endpoints[0], ...middle, endpoints[1]];
    if (new Set(ticks.map((t) => t.text)).size !== ticks.length) continue;
    if (new Set(ticks.map((t) => t.value)).size !== ticks.length) continue;
    if (
      middle.some(
        ({ value }) =>
          !c.formula &&
          !c.fit &&
          ["count", "events", "valid_count"].includes(c.metric) &&
          c.mode !== "manual" &&
          !Number.isInteger(value),
      )
    )
      continue;
    if (
      ticks.every(
        (t, i) =>
          !i ||
          span / steps >=
            width(ticks[i - 1].text) * (i === 1 ? 1 : 0.5) + width(t.text) * (i === steps ? 1 : 0.5),
      )
    )
      return ticks;
  }
  return endpoints;
}

// A label occupies at most 64 viewBox units in either layout. Preserve the
// sample number at the end and disambiguate repeated captions by well.
export function heatSampleLabels(wells: readonly { id: string; selected?: { name: string } | null }[]) {
  const width = (c: string) =>
    /[^\x00-\x7f]|[MW]/.test(c) ? 12 : /[A-Z]/.test(c) ? 9 : /[ .il]/.test(c) ? 4 : 7;
  const caption = (name: string, prefix = "") => {
    const budget = 64 - Array.from(prefix).reduce((sum, c) => sum + width(c), 0);
    const fits = (text: string) => Array.from(text).reduce((n, c) => n + width(c), 0) <= budget;
    if (fits(name)) return prefix + name;
    const stem = name.replace(/\.fcs$/i, "");
    if (fits(stem)) return prefix + stem;
    const chars = Array.from(stem);
    let start = chars.length;
    let used = width("…");
    while (start > 0 && (used += width(chars[start - 1])) <= budget) start--;
    const tail = chars.slice(start).join("");
    // Skip a partial word when a complete distinguishing word fits.
    const word = tail.replace(/^\S*\s+/, "");
    return prefix + "…" + (word.length >= 3 ? word : tail.trimStart());
  };
  const counts = new Map<string, number>();
  const labels = wells.map(({ selected }) => {
    const label = caption(selected?.name ?? "");
    counts.set(label, (counts.get(label) ?? 0) + 1);
    return label;
  });
  return labels.map((text, i) =>
    text && (counts.get(text) ?? 0) > 1 ? caption(wells[i].selected?.name ?? "", wells[i].id + " ") : text,
  );
}

// Allow two lines within the existing 34-unit legend. Keep short channel
// names intact, including the pulse suffix. A static image has no tooltip.
export function heatCaptionLines(caption: string, pixels: number) {
  const units = (c: string) =>
    /[MWmw]|[^ -~·]/.test(c) ? 12 : /[A-Z]/.test(c) ? 9 : /[ iIl.,·]/.test(c) ? 4 : 7;
  const chars = Array.from(caption);
  const total = chars.reduce((n,c) => n + units(c), 0);
  if (total <= pixels) return [caption];
  // Prefer the boundary between fields over splitting inside a field.
  let split = 0, best = Infinity, left = 0;
  for (let i = 1; i < chars.length; i++) {
    left += units(chars[i - 1]);
    const width = Math.max(left, total - left);
    const score = width + (chars[i - 1] === "·" ? 0 : chars[i] === " " ? pixels / 4 : pixels / 2);
    if (score < best) {
      split = i;
      best = score;
    }
  }
  function fit(line: string[]) {
    const text = line.join("").trim();
    if (line.reduce((n,c) => n + units(c), 0) <= pixels) return text;
    // Bound very long formula and gate names, without dropping either end.
    let low = 0, high = line.length, free = pixels - units("…");
    while (low < high) {
      const first = low <= line.length - high;
      const next = units(line[first ? low : high - 1]);
      if (next > free) break;
      free -= next;
      if (first) low++;
      else high--;
    }
    return (line.slice(0, low).join("") + "…" + line.slice(high).join("")).trim();
  }
  return [fit(chars.slice(0,split)), fit(chars.slice(split))];
}
