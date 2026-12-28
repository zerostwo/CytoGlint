import type { BatchSample, BatchSource, Label, Population, Cell, Column, Row } from "./batch-data";
import { fitMetricDigits, fitMetricLabel, fitMetricValue, modelMetrics, type FitMode } from "./batch-fit-metrics.ts";
import { cycleResultMatches, type FitInput, type FitRecord } from "./fit-record.ts";
export type { FitMode };
export const isFitMode = (m: string): m is FitMode => m === "cycle" || m === "proliferation";

export type FitStatus = FitRecord["status"] | "missing" | "ambiguous";
export interface HeatFit {
  mode: FitMode;
  series: string;
  key: string;
}
const bounds = ["g1_min", "g1_max", "g2_min", "g2_max"] as const;
export const cycleSettingKeys = ["s_shape", "synchronous_s", "tail_sd", ...bounds] as const;
type CycleOptions = Pick<FitInput, (typeof cycleSettingKeys)[number]>;
export interface BatchFit {
  cycle?: CycleOptions;
  gain?: number;
  id: string;
  linkId?: string;
  plots?: string[];
  name: string;
  model: string;
  mode: FitMode;
  parameter: string;
  gateId: string | null;
  path: string[];
  status: FitStatus;
  series: string;
  values: Record<string, number | null>;
}
export function fitStatus(status: FitStatus, l: Label) {
  switch (status) {
    case "ok":
      return l("Valid", "有效");
    case "stale":
      return l("Stale", "已过期");
    case "missing":
      return l("Not run", "未计算");
    case "ambiguous":
      return l("Ambiguous", "不唯一");
    case "invalid_fit":
      return l("Invalid fit", "拟合无效");
    case "not_converged":
      return l("Not converged", "未收敛");
    default:
      return l("Failed", "计算失败");
  }
}
export function populationPath(s: BatchSample, g?: Population) {
  const seen = new Set<string>(),
    path: string[] = [];
  while (g?.id) {
    if (seen.has(g.id) || !g.name) return;
    path.unshift(g.name);
    seen.add(g.id);
    const parentId: string = g.parentId ?? "";
    g = s.populations.find((p) => p.id === parentId);
  }
  return g ? path : undefined;
}
const modelLabel = (kind: string, model?: string) =>
  kind === "djf"
    ? "Dean–Jett–Fox"
    : kind === "watson"
      ? "Watson"
      : model === "floating"
        ? "Floating"
        : "Standard";

function modelName(fit: BatchFit, l: Label) {
  if (fit.cycle?.synchronous_s) return l("DJF · Sync S", "DJF · 同步 S");
  const { model } = fit;
  return model === "Floating" ? l("Floating", "浮动") : model === "Standard" ? l("Standard", "标准") : model;
}

function cycleOptions(input: FitInput, tailSD?: number): CycleOptions {
  const { g1_min, g1_max, g2_min, g2_max } = input;
  return {
    g1_min, g1_max, g2_min, g2_max,
    tail_sd: tailSD ?? input.tail_sd,
    ...(input.kind === "djf"
      ? { synchronous_s: input.synchronous_s ?? false, s_shape: input.s_shape ?? "rectangle" }
      : {}),
  };
}

function cycleCells(q: CycleOptions, l: Label) {
  const shape = q.s_shape;
  return {
    s_shape: shape === "rectangle" ? l("Rectangle", "矩形")
      : shape === "trapezoid" ? l("Trapezoid", "梯形")
        : shape === "polynomial" ? l("Polynomial", "多项式") : null,
    synchronous_s: q.synchronous_s == null ? null : q.synchronous_s ? l("Yes", "是") : l("No", "否"),
    tail_sd: q.tail_sd ?? null,
    ...Object.fromEntries(bounds.map((key) => [key, q[key] ?? null])),
  };
}
export const fitKey = (mode: FitMode, k: string) => "fit:" + mode + ":" + k;
export function fitInputs(mode: FitMode, l: Label) {
  return modelMetrics[mode].map((key) => ({
    id: fitKey(mode, key),
    name: fitMetricLabel(key, l("en", "zh") === "zh", mode),
    digits: fitMetricDigits(key),
    hidden:
      mode === "cycle"
        ? ["g1_sd", "g2_sd", "reduced_chi_square", "sync_s_mean", "sync_s_sd"].includes(key) ||
          key.endsWith("_limit") || key.endsWith("_count")
        : key.startsWith("mean_g") ||
          key.startsWith("freq_g") ||
          key.startsWith("ratio_g") ||
          ["sigma", "parent_mean", "reduced_chi_square"].includes(key),
  }));
}

// A cross-sample series must have the same named analysis, model, gate lineage,
// parameter and requested fit options. Never group by the display name alone.
export function bindFits(
  s: BatchSample,
  records: readonly FitRecord[],
  channels: ({ name: string; label?: string } | undefined)[],
) {
  const fits: BatchFit[] = [];
  for (const record of records) {
    const { input, result } = record;
    if (
      input.sample_id !== s.id ||
      !(input.kind === "djf" || input.kind === "watson" || input.kind === "proliferation")
    )
      continue;
    const { sample_id, gate_id, kind, channel, ...options } = input;
    const mode = kind === "proliferation" ? "proliferation" : "cycle";
    const g = s.populations.find((p) => p.id === (gate_id ?? ""));
    const path = populationPath(s, g);
    const parameter = record.channel;
    const model = modelLabel(kind, input.model);
    const recipe = Object.entries(options)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    const identity = record.groupId ? ["group", record.groupId] : ["name", record.name];
    const series = JSON.stringify([
      mode,
      model,
      identity,
      recipe,
      parameter,
      channels[channel]?.label,
      path ?? [record.population],
    ]);
    let status: FitStatus = record.status;
    if (
      !g ||
      !path ||
      g.reason ||
      g.count == null ||
      channels[channel]?.name !== parameter ||
      !parameter ||
      !(gate_id === null || (typeof gate_id === "string" && !!gate_id))
    )
      status = "stale";
    else if (status === "ok") {
      if (
        !result ||
        result.status !== "ok" ||
        !result.metrics ||
        !result.result ||
        result.result.converged !== true
      )
        status = result?.status === "not_converged" ? "not_converged" : "invalid_fit";
      else if (
        result.sample_id !== sample_id ||
        result.gate_id !== gate_id ||
        result.kind !== kind ||
        result.channel !== channel ||
        result.channel_name !== parameter ||
        g.count !== result.selected_events ||
        result.bins !== (input.bins ?? 128) ||
        !Number.isFinite(result.min) ||
        !Number.isFinite(result.max) ||
        result.min >= result.max ||
        (input.min !== undefined && input.min !== result.min) ||
        (input.max !== undefined && input.max !== result.max) ||
        (kind === "proliferation" && result.result?.model?.type !== (input.model ?? "standard")) ||
        (mode === "cycle" && !cycleResultMatches(input, result))
      )
        status = "stale";
      else if (
        !Number.isSafeInteger(result.included) ||
        !Number.isSafeInteger(result.excluded) ||
        result.included <= 0 ||
        result.excluded < 0 ||
        result.included + result.excluded !== g.count ||
        !modelMetrics[mode].some((k) => fitMetricValue(result, k) != null)
      )
        status = "invalid_fit";
    }
    const valid = status === "ok" && result;
    const values: Record<string, number | null> = {
      included: valid ? valid.included : null,
      excluded: valid ? valid.excluded : null,
      low: valid ? valid.min : null,
      high: valid ? valid.max : null,
      bins: valid ? valid.bins : null,
    };
    for (const k of modelMetrics[mode])
      values[fitKey(mode, k)] = valid ? fitMetricValue(valid, k) : null;
    fits.push({
      gain: valid ? s.gains?.indexed.get(channel) : undefined,
      cycle: mode === "cycle" ? cycleOptions(input, valid ? valid.result?.tail_sd : undefined) : undefined,
      id: record.id,
      linkId: record.linkId,
      name: record.name,
      model,
      mode,
      parameter,
      gateId: gate_id,
      path: path ?? [record.population],
      status,
      series,
      values,
    });
  }
  return fits;
}
export function fitSeries(source: BatchSource, mode: FitMode, l: Label) {
  const map = new Map<string, { id: string; label: string; ready: boolean; fit: BatchFit }>();
  for (const s of source.samples) {
    const occurrences = new Map<string, number>();
    for (const f of s.fits ?? []) occurrences.set(f.series, (occurrences.get(f.series) ?? 0) + 1);
    for (const fit of s.fits ?? []) {
      if (fit.mode !== mode) continue;
      const ready = fit.status === "ok" && occurrences.get(fit.series) === 1;
      const prev = map.get(fit.series);
      if (prev) {
        prev.ready ||= ready;
        continue;
      }
      const label = [
        fit.name,
        modelName(fit, l),
        fit.parameter,
        fit.path.join(" / ") || l("All events", "全部事件"),
      ].join(" · ");
      map.set(fit.series, { id: fit.series, label, ready, fit });
    }
  }
  const all = Array.from(map.values());
  const labels = new Map<string, number>();
  for (const entry of all) labels.set(entry.label, (labels.get(entry.label) ?? 0) + 1);
  const duplicated = all.filter((entry) => labels.get(entry.label)! > 1);
  for (const entry of duplicated) entry.label += " · " + entry.fit.id;
  return all;
}
export function matchFit(sample: BatchSample, fit: HeatFit) {
  const choices = sample.fits?.filter((f) => f.series === fit.series && f.mode === fit.mode) ?? [];
  const record = choices.length === 1 ? choices[0] : undefined;
  const status: FitStatus = record?.status ?? (choices.length ? "ambiguous" : "missing");
  return {
    record,
    status,
    value: status === "ok" ? (record?.values[fitKey(fit.mode, fit.key)] ?? null) : null,
  };
}
export function fitColumns(mode: FitMode, l: Label): Column[] {
  return [
    { id: "fitPlot", name: l("Plot", "图"), hidden: true },
    { id: "fitName", name: l("Analysis", "分析名") },
    { id: "fitId", name: l("Fit ID", "拟合 ID") },
    { id: "model", name: l("Model", "模型") },
    { id: "parameter", name: l("Channel", "通道") },
    { id: "gate", name: l("Population", "群体") },
    { id: "gateId", name: l("Gate ID", "门 ID"), hidden: true },
    { id: "reason", name: l("Status", "状态") },
    { id: "included", name: l("Included", "纳入事件"), digits: 0 },
    { id: "excluded", name: l("Excluded", "排除事件"), digits: 0, hidden: true },
    { id: "bins", name: l("Bins", "分箱数"), digits: 0, hidden: true },
    {
      id: "low",
      name: l("Lower limit", "下限") + (mode === "cycle" ? "" : " (log₁₀)"),
      digits: 3,
      hidden: true,
    },
    {
      id: "high",
      name: l("Upper limit", "上限") + (mode === "cycle" ? "" : " (log₁₀)"),
      digits: 3,
      hidden: true,
    },
    ...fitInputs(mode, l),
    ...(mode === "cycle"
      ? cycleSettingKeys.map((id) => ({
          id,
          name: fitMetricLabel(id, l("en", "zh") === "zh"),
          hidden: true,
          digits: id === "s_shape" || id === "synchronous_s" ? undefined : fitMetricDigits(id),
        }))
      : []),
  ];
}
export function fitRows(
  s: BatchSample,
  mode: FitMode,
  l: Label,
  base: Record<string, Cell>,
  series?: string,
): Row[] {
  const hits = (s.fits ?? []).filter((f) => f.mode === mode && (!series || series === f.series));
  if (!hits.length)
    return [
      {
        id: JSON.stringify([mode, s.id, null]),
        sample: s,
        fitStatus: "missing",
        cells: {
          ...base,
          ...Object.fromEntries(fitColumns(mode, l).map((c) => [c.id, null])),
          reason: fitStatus("missing", l),
        },
      },
    ];
  return hits.map((f) => ({
    id: JSON.stringify([mode, s.id, f.id]),
    sample: s,
    series: f.series,
    gate: s.populations.find((p) => p.id === (f.gateId ?? "")),
    fitStatus: f.status,
    signalGain: f.gain,
    cells: {
      ...base,
      fitPlot: f.plots?.join(" / ") || null,
      fitName: f.name,
      fitId: f.id,
      model: modelName(f, l),
      ...(f.cycle ? cycleCells(f.cycle, l) : {}),
      parameter: f.parameter,
      gate: f.path.join(" / ") || l("All events", "全部事件"),
      gateId: f.gateId,
      reason: fitStatus(f.status, l),
      ...f.values,
    },
  }));
}
