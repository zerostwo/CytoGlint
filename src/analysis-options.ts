import { defaultFormat, gradients, type PlotFormat } from "./plot-format.ts";
import { fitIdentifier } from "./fit-identifier.ts";
import {preferences as spacePreferences} from "./space-context.ts";
import type { Gate, PlotState, Sample, Workspace } from "./types";

export interface AnalysisOptions {
  suggestGateAxes: boolean;
  synchronizeScale: boolean;
  showGateNames: boolean;
  showGatePercent: boolean;
  previousPalette: Exclude<PlotFormat["gradient"], "gray">;
  decimals: number;
  unit: "uL" | "mL" | "L";
  dilution: number;
  fluorescenceScale: "auto" | "logicle" | "log10" | "linear";
  contour: 2 | 5 | 10;
  outliers: boolean;
  normalize: boolean;
  legend: boolean;
  fitLabels: boolean;
  proliferationFitLabels: boolean;
  titleSample: boolean;
  titleSpecimen: boolean;
  titleGate: boolean;
  titlePath: boolean;
  warning: "percent" | "count" | "none";
  threshold: number;
  warningLimits: { count: number; percent: number };
}
export const factoryOptions: AnalysisOptions = {
  suggestGateAxes: true,
  synchronizeScale: false,
  showGateNames: true,
  showGatePercent: true,
  previousPalette: "spectral",
  decimals: 2,
  unit: "uL",
  dilution: 1,
  fluorescenceScale: "logicle",
  contour: 10,
  outliers: true,
  normalize: false,
  legend: true,
  fitLabels: true,
  proliferationFitLabels: true,
  titleSample: false,
  titleSpecimen: false,
  titleGate: false,
  titlePath: false,
  warning: "percent",
  threshold: 5,
  warningLimits: { count: 100, percent: 5 },
};
export function validWarningLimit(unit: "count" | "percent", value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 &&
    (unit === "count" ? Number.isSafeInteger(value) : value <= 100);
}

export function warningPatch(warning: AnalysisOptions["warning"], limits: AnalysisOptions["warningLimits"]) {
  return { warning, threshold: warning === "none" ? factoryOptions.threshold : limits[warning], warningLimits: limits };
}

const storageKey = "flowforge.analysis.options.v1";
export function parseOptions(input: unknown): AnalysisOptions {
  const defaults = { ...factoryOptions };
  if (!input || typeof input !== "object") return defaults;
  const raw = input as Record<string, unknown>;
  for (const k of [
    "suggestGateAxes",
    "synchronizeScale",
    "showGateNames",
    "showGatePercent",
    "outliers",
    "normalize",
    "legend",
    "fitLabels",
    "proliferationFitLabels",
    "titleSample",
    "titleSpecimen",
    "titleGate",
    "titlePath",
  ] as const) {
    if (typeof raw[k] === "boolean") defaults[k] = raw[k];
  }
  if (
    typeof raw.decimals === "number" &&
    Number.isInteger(raw.decimals) &&
    raw.decimals >= 0 &&
    raw.decimals <= 6
  )
    defaults.decimals = raw.decimals;
  if (typeof raw.dilution === "number" && Number.isFinite(raw.dilution) && raw.dilution >= 1)
    defaults.dilution = raw.dilution;
  if (typeof raw.previousPalette === "string" && raw.previousPalette !== "gray" && Object.hasOwn(gradients, raw.previousPalette))
    defaults.previousPalette = raw.previousPalette as AnalysisOptions["previousPalette"];
  if (raw.unit === "mL" || raw.unit === "L" || raw.unit === "uL") defaults.unit = raw.unit;
  // A saved Auto preference still follows reference axes, including on older installations.
  if (raw.fluorescenceScale === "auto" || raw.fluorescenceScale === "linear" ||
      raw.fluorescenceScale === "log10" || raw.fluorescenceScale === "logicle")
    defaults.fluorescenceScale = raw.fluorescenceScale;
  if (raw.contour === 2 || raw.contour === 5 || raw.contour === 10) defaults.contour = raw.contour;
  if (raw.warning === "count" || raw.warning === "none" || raw.warning === "percent")
    defaults.warning = raw.warning;
  // Keep the active threshold readable by older clients. Remember both units,
  // including when the user temporarily turns warnings off.
  const limits = { ...factoryOptions.warningLimits };
  if (raw.warningLimits && typeof raw.warningLimits === "object") {
    const stored = raw.warningLimits as Record<string, unknown>;
    for (const unit of ["count", "percent"] as const)
      if (validWarningLimit(unit, stored[unit])) limits[unit] = stored[unit];
  }
  if (defaults.warning !== "none") {
    if (validWarningLimit(defaults.warning, raw.threshold)) limits[defaults.warning] = raw.threshold;
    else if (raw.threshold !== undefined) limits[defaults.warning] = factoryOptions.threshold;
  }
  Object.assign(defaults, warningPatch(defaults.warning, limits));
  return defaults;
}
let active: AnalysisOptions | undefined;
export function analysisOptions() {
  if (!active) {
    try {
      active = parseOptions(JSON.parse(spacePreferences.getItem(storageKey) ?? "{}"));
    } catch {
      active = { ...factoryOptions };
    }
  }
  return active;
}
export function saveOptions(next: AnalysisOptions) {
  active = parseOptions(next);
  try {
    spacePreferences.setItem(storageKey, JSON.stringify(active));
  } catch {
    /* Session-only when storage is blocked. */
  }
  return active;
}

// Display restrictions are applied at read time. A hidden label must not be
// written into plot formatting, individual gate preferences or a saved template.
export function gateLabelView(names: boolean, percentages: boolean) {
  const cache = new WeakMap<PlotFormat, PlotFormat>();
  return (format: PlotFormat) => {
    if ((names || !format.gateName) && (percentages || !format.percent)) return format;
    const existing = cache.get(format);
    if (existing) return existing;
    const view = { ...format, gateName: names && format.gateName, percent: percentages && format.percent };
    cache.set(format, view);
    return view;
  };
}

export function gateLabelHint(key: "name" | "percent" | "colorMembers", zh: boolean, many = false) {
  const prefs = analysisOptions();
  if ((key === "name" && !prefs.showGateNames) || (key === "percent" && !prefs.showGatePercent))
    return zh ? "请在设置 → 分析中开启该标签" : "Enable this label in Settings → Analysis";
  if (many) return zh ? "请先在所有所选图的图形格式中启用此标签" : "Enable this label in Plot format for all selected plots first";
  return zh ? "请先在图形格式中启用此标签" : "Enable this label in Plot format first";
}

// Reset only the plot properties controlled on the Analysis page.
export function resetPlotDisplay(style: PlotFormat): PlotFormat {
  return {
    ...style,
    fill: defaultFormat.fill,
    smoothHistogram: defaultFormat.smoothHistogram,
    smoothDensity: defaultFormat.smoothDensity,
    gradient: defaultFormat.gradient,
  };
}

export function caption(
  p: PlotState,
  s: Sample,
  workspace: Workspace | undefined | null,
  opts: AnalysisOptions,
  zh: boolean,
) {
  const parts = [p.name];
  if (opts.titleSpecimen) {
    const nodes = workspace?.experiment_hierarchy?.nodes.filter(
      (n) => n.kind === "specimen" && n.sample_ids.includes(s.id),
    );
    if (nodes?.length === 1 && nodes[0].name) parts.push(nodes[0].name);
  }
  if (opts.titleSample) parts.push(s.name);
  if (opts.titleGate || opts.titlePath) {
    const names: string[] = [],
      visited = new Set<string>();
    let id: string | null | undefined = p.population_gate_id;
    while (id && !visited.has(id)) {
      visited.add(id);
      const g: Gate | undefined = s.gates.find((g) => g.id === id);
      if (!g) break;
      names.unshift(g.name);
      if (!opts.titlePath) break;
      id = g.parent_id;
    }
    if (!p.population_gate_id || opts.titlePath) names.unshift(zh ? "全部事件" : "All events");
    if (names.length) parts.push(names.join(" › "));
  }
  return parts.join(" · ");
}

/** Keep the plot and leaf population legible. The title bar retains the full caption. */
export function fitPlotTitle(text: string, width: number, measure: (s: string) => number) {
  if (!text || measure(text) <= width) return text;
  if (measure("…") > width) return "";
  const first = text.indexOf(" · ");
  const last = Math.max(text.lastIndexOf(" › "), text.lastIndexOf(" · "));
  if (first > 0 && last > first) {
    const name = text.slice(0, first), leaf = text.slice(last + 3);
    const brief = name + " … " + leaf;
    if (measure(brief) <= width) return brief;
  }
  return fitIdentifier(text, width, measure);
}
