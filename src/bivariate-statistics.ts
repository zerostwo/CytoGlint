import type { BiVariatePreview, BiVariatePreviewRequest } from "./bivariate-compensation";
import type { PlotData } from "./types";
import { validGrid } from "./event-grid.ts";
import { formatEventShare, formatNumber } from "./display-number.ts";

export interface GridContext {
  sampleId: string;
  sample: string;
  gate: string | null;
  plotType: BiVariatePreviewRequest["plot_type"];
  plotsOnly: boolean;
}
export interface GridSummary {
  sample: string;
  gate: string;
  plot: string;
  mode: string;
  type: string;
  overlay: boolean;
  total: number;
  population: number;
  window: number;
  included: number;
}

// Rust draws the accepted tail of the original gate mask. Neither the number
// of marks nor the number of occupied bins counts all events in that window.
function inView(data: PlotData, window: number) {
  const { histogram, contour, event_grid: grid, scale_counts: scale } = data;
  if ([histogram, contour, grid].filter(Boolean).length > 1) return;
  if (histogram) {
    if (!count(histogram.excluded) || histogram.included + histogram.excluded !== window) return;
    return histogram.included;
  }
  if (contour) {
    const invalid = contour.transform_excluded ?? 0;
    if (
      !count(invalid) ||
      !count(contour.excluded) ||
      contour.population_total !== window ||
      contour.included + contour.excluded + invalid !== window
    )
      return;
    return contour.included;
  }
  if (grid) {
    if (scale && (scale.total !== window || scale.outside !== grid.outside + grid.invalid)) return;
    return validGrid(grid, window) ? grid.included : undefined;
  }
  if (scale?.total === window && count(scale.outside)) return window - scale.outside;
}
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;

// The engine preserves the entire gate in population_total, but scale_detail
// describes the recent acquisition window. Keep the original result untouched
// for selection, reporting and image export. Never guess from sampled marks.
export function gridWarningData(preview: BiVariatePreview, context: GridContext) {
  const windows = new Map<string, PlotData>();
  const seen = new Set<string>();
  for (const panel of preview.panels) {
    const { x, y, data } = panel;
    const pair = x + ":" + y;
    if (seen.has(pair)) {
      windows.delete(pair);
      continue;
    }
    seen.add(pair);
    const s = panelCounts(preview, context, panel);
    if (!s || !s.window) continue;
    windows.set(pair, {
      ...data,
      population_total: s.window,
      full_population_total: s.population,
      scale_counts: data.event_grid
        ? { total: s.window, outside: s.window - s.included }
        : data.scale_counts,
    });
  }
  return windows;
}

function panelCounts(preview: BiVariatePreview, context: GridContext, panel: BiVariatePreview["panels"][number]) {
  const { data, x, y } = panel;
  const { sample_total: total, population_total: population, preview_events: window } = preview;
  if (
    !context.sample ||
    context.sampleId !== preview.sample_id ||
    data.sample_id !== preview.sample_id ||
    data.available === false ||
    data.population_total_is_preview ||
    data.population_total !== population ||
    data.sample_total !== total ||
    ![total, population, window].every(count) ||
    population > total ||
    window > population ||
    (context.gate === null && population !== total) ||
    (x === y) !== !!data.histogram ||
    (x !== y && (context.plotType === "contour") !== !!data.contour)
  )
    return;
  const included = inView(data, window);
  if (included === undefined || !count(included) || included > window) return;
  return { total, population, window, included };
}

export function gridSummary(
  preview: BiVariatePreview,
  pair: string,
  context: GridContext,
  plot: string,
  overlay: boolean,
  zh: boolean,
): GridSummary | undefined {
  const panels = preview.panels.filter((p) => p.x + ":" + p.y === pair);
  if (panels.length !== 1) return;
  const counts = panelCounts(preview, context, panels[0]);
  if (!counts) return;
  const { data } = panels[0];
  const { total, population, window, included } = counts;
  const mode = context.plotsOnly
    ? zh
      ? "当前样本"
      : "Current sample"
    : preview.mode === "editing"
      ? zh
        ? "补偿草稿"
        : "Draft matrix"
      : preview.mode === "pre_editing"
        ? zh
          ? "编辑前"
          : "Before edits"
        : zh
          ? "空白矩阵"
          : "Blank matrix";
  const type = data.histogram
    ? zh
      ? "直方图"
      : "Histogram"
    : data.contour
      ? zh
        ? "等高线"
        : "Contour"
      : context.plotType === "density"
        ? zh
          ? "密度图"
          : "Density"
        : zh
          ? "散点图"
          : "Scatter";
  return {
    sample: context.sample,
    gate: context.gate ?? (zh ? "全部事件" : "All events"),
    plot,
    mode,
    type,
    overlay,
    total,
    population,
    window,
    included,
  };
}

export function gridRows(s: GridSummary, zh: boolean) {
  return [
    [zh ? "样本事件" : "Sample events", formatNumber(s.total, 0)],
    [zh ? "群体事件" : "Population events", formatNumber(s.population, 0)],
    [zh ? "占样本" : "% of sample", formatEventShare(s.population, s.total)],
    [zh ? "预览事件" : "Preview events", formatNumber(s.window, 0)],
    [zh ? "预览内计入" : "Preview included", formatNumber(s.included, 0)],
    [zh ? "预览内排除" : "Preview excluded", formatNumber(s.window - s.included, 0)],
  ];
}

function cell(text: string) {
  const clean = text.replace(/[\t\n\r]+/g, " ");
  return /^\s*[=+@-]/.test(clean) ? "'" + clean : clean;
}

export function gridTSV(s: GridSummary, zh: boolean, headers: boolean) {
  const fields = [
    ...(zh
      ? ["样本", "群体", "图", "类型", "数据", "未补偿叠加（仅显示）"]
      : ["Sample", "Population", "Plot", "Type", "Data", "Uncompensated overlay (display only)"]),
    ...gridRows(s, zh).map((row) => row[0]),
  ];
  const row = [
    ...[s.sample, s.gate, s.plot, s.type, s.mode].map(cell),
    s.overlay ? (zh ? "是" : "Yes") : zh ? "否" : "No",
    s.total,
    s.population,
    s.total ? (100 * s.population) / s.total : "",
    s.window,
    s.included,
    s.window - s.included,
  ];
  return (headers ? fields.join("\t") + "\n" : "") + row.join("\t");
}
