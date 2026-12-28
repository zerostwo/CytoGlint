import { formatAxisTick } from "./axis-ticks.ts";
import { plotFont, textStyle, type PlotFormat, type TextStyle } from "./plot-format.ts";
import type { SpectrumData } from "./types";

// Fit annotations inside their gutters without moving the detector columns,
// range markers or bin edges. Both SVG replay and live view use this layout.
export function spectrumLabels(
  format: PlotFormat, data: SpectrumData | null | undefined, caption: string,
  width: number, height: number, left: number, bottom: number,
) {
  const ctx = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  function fit(style: TextStyle, names: string[], space: number) {
    if (ctx) ctx.font = plotFont(style);
    const measure = (s: string) => ctx?.measureText(s).width ?? Array.from(s).length * style.size;
    const max = names.reduce((prev, name) => Math.max(prev, measure(name)), 1);
    const size = Math.min(style.size, Math.max(6, Math.floor(10 * style.size * space / max) / 10));
    return { ...style, size };
  }

  const title = fit(textStyle(format, "yLabel"), [caption], height - 4);
  const titleX = Math.max(13, Math.ceil(title.size * 1.4) + 2);
  const labels = (data?.ticks ?? []).map(({ label }) =>
    label.trim() && Number.isFinite(Number(label)) ? formatAxisTick(Number(label), 4) : label);
  const gutter = left - 11 - (title.visible ? titleX + Math.ceil(title.size / 2) + 3 : 0);
  const y = fit(textStyle(format, "yTicks"), labels, gutter);
  const edges = data?.y_edges ?? [];
  const span = edges[edges.length - 1] - edges[0];
  const rows = new Set<number>();
  const shown = new Set<string>();
  // The engine supplies screen positions and separate inverse-scaled labels.
  // Keep the upper limit and zero first if two labels would collide.
  const order = labels.map((_, i) => i).sort((a, b) =>
    Number(labels[b] === "0") - Number(labels[a] === "0") || b - a);
  const py = (i: number) => (data!.ticks[i].value - edges[0]) * height / span;
  for (const i of order) {
    if (!Number.isFinite(py(i)) || !labels[i] || shown.has(labels[i])) continue;
    if ([...rows].some(j => Math.abs(py(i) - py(j)) < y.size * 1.6 + 2)) continue;
    rows.add(i);
    shown.add(labels[i]);
  }

  const detectors = data?.detectors ?? [];
  const x = fit(textStyle(format, "xTicks"), detectors, bottom - 14);
  const cell = width / Math.max(1, detectors.length);
  const columns = new Map<number, string>();
  const step = Math.max(1, Math.ceil((x.size * 1.6 + 2) / cell));
  const intervals = Math.floor((detectors.length - 1) / step);
  if (ctx) ctx.font = plotFont(x);
  for (let j = 0; j <= intervals; j++) {
    const i = intervals ? Math.round((detectors.length - 1) * j / intervals) : 0;
    const name = detectors[i];
    const fits = (s: string) => (ctx?.measureText(s).width ?? s.length * x.size) <= bottom - 11;
    if (fits(name)) {
      columns.set(i, name);
      continue;
    }
    // Preserve the detector number and pulse suffix on very long names.
    const suffix = Array.from(name).slice(-5).join("");
    const prefix = Array.from(name).slice(0, -5);
    while (prefix.length && !fits(prefix.join("") + "…" + suffix)) prefix.pop();
    columns.set(i, prefix.join("") + "…" + suffix);
  }
  return { x, y, title, titleX, columns, rows, labels };
}
