import type { AnalysisOptions } from "./analysis-options";
import type { FitInput, FitKind, FitResult } from "./fit-record";

export const cycleFields = ["g1_mean", "g1_cv", "g2_mean", "g2_cv", "g2_g1_ratio"] as const;
export const divisionFields = ["generations", "parent_mean", "sigma", "ratio"] as const;
export type Constraint = (typeof cycleFields)[number] | (typeof divisionFields)[number];
export type PeakID = "g1" | "g2" | "parent";
export type Handle = "mean" | "left" | "right";
export type Peak = {
  id: PeakID;
  mean: number;
  sd: number;
  key: "g1_mean" | "g2_mean" | "parent_mean";
  width: "g1_cv" | "g2_cv" | "sigma";
  lower?: number;
  upper?: number;
};
export function isCycle(input: FitInput) {
  return input.kind === "djf" || input.kind === "watson";
}
export const isLog = (input: FitInput) =>
  input.kind === "proliferation" || (input.kind === "histogram" && !!input.log10);

export function asHistogram(input: FitInput): FitInput {
  const { sample_id, gate_id, channel, bins, min, max } = input;
  return {
    kind: "histogram",
    sample_id,
    gate_id,
    channel,
    bins,
    min,
    max,
    ...(isLog(input) ? { log10: true } : {}),
  };
}

/** New source, units or model family. Never transfer a previous gate's manual peak constraints. */
export function resetInput(input: FitInput, change: Partial<FitInput> = {}): FitInput {
  const { kind, sample_id, gate_id, channel, bins, model, s_shape, synchronous_s, tail_sd, log10 } = { ...input, ...change };
  return {
    kind,
    sample_id,
    gate_id,
    channel,
    bins,
    ...(kind === "proliferation" ? { model: model ?? "standard" } : {}),
    ...(kind === "djf" ? { s_shape: s_shape ?? "rectangle" } : {}),
    ...(kind === "djf" && synchronous_s ? { synchronous_s } : {}),
    ...((kind === "watson" || kind === "djf") && tail_sd != null && ("gate_id" in change || "channel" in change) ? { tail_sd } : {}),
    ...(kind === "histogram" && log10 ? { log10: true } : {}),
  };
}

/** Change cycle formulation while preserving the shared peaks, limits and locks. */
export function cycleModel(input: FitInput, kind: "watson" | "djf"): FitInput {
  const { s_shape, synchronous_s, ...common } = input;
  return kind === "djf"
    ? { ...common, kind, s_shape: s_shape ?? "rectangle", ...(synchronous_s ? { synchronous_s } : {}) }
    : { ...common, kind };
}

export function cycleIssue(input: FitInput, zh: boolean) {
  if (!isCycle(input)) return "";
  const tail = input.tail_sd ?? 2;
  if (!Number.isFinite(tail) || tail < 1 || tail > 6)
    return fitDiagnostic("Tail SD must be between 1 and 6", zh);
  for (const id of ["g1", "g2"] as const) {
    const min = input[`${id}_min`], max = input[`${id}_max`];
    if ((min != null && !Number.isFinite(min)) || (max != null && (!Number.isFinite(max) || max <= 0)) ||
        (min ?? input.min ?? -Infinity) >= (max ?? input.max ?? Infinity) ||
        (min != null && input.min != null && min < input.min) ||
        (max != null && input.max != null && max > input.max))
      return id.toUpperCase() + " · " + fitDiagnostic("Peak limits must be finite and ordered within the fit range", zh);
    const mean = input[`${id}_mean`];
    if (mean != null && ((min != null && mean < min) || (max != null && mean > max)))
      return id.toUpperCase() + (zh ? " 均值不在指定范围内。" : " mean is outside its limits.");
  }
  return "";
}

export function setConstraint(
  input: FitInput,
  key: Constraint,
  value?: number,
  lock = input.fixed?.includes(key) ?? false,
): FitInput {
  const fixed = input.fixed?.filter((k) => k !== key) ?? [];
  const next: FitInput = { ...input, fixed };
  if (value == null) delete next[key];
  else {
    next[key] = value;
    if (lock && key !== "generations") fixed.push(key);
  }
  if (!fixed.length) delete next.fixed;
  if (key === "generations" && value === 1) return setConstraint(next, "ratio");
  return next;
}

export function suggested(result: FitResult | undefined, key: Constraint) {
  const value = result?.status === "ok" ? result.metrics?.[key] : undefined;
  const suggestion = value ?? result?.initial?.[key];
  return typeof suggestion === "number" && Number.isFinite(suggestion) ? suggestion : undefined;
}

/** Only edit handles use fallback coordinates. They are never plotted as curves or used as results. */
export function peakTools(input: FitInput, result: FitResult): Peak[] {
  if (input.kind === "histogram") return [];
  const { min, max } = result,
    span = max - min;
  const value = (key: Constraint) =>
    input.fixed?.includes(key) ? input[key] : (suggested(result, key) ?? input[key]);
  if (input.kind === "proliferation") {
    return [
      {
        id: "parent",
        mean: value("parent_mean") ?? max - span * 0.14,
        sd: value("sigma") ?? span * 0.034,
        key: "parent_mean",
        width: "sigma",
      },
    ];
  }
  const lo = Math.max(0, min),
    width = max - lo;
  if (width <= 0) return [];
  return (["g1", "g2"] as const).map((id) => {
    const key = id === "g1" ? "g1_mean" : "g2_mean",
      cv = id === "g1" ? "g1_cv" : "g2_cv";
    const mean = value(key) ?? lo + width * (id === "g1" ? 0.32 : 0.64);
    let lower = input[`${id}_min`], upper = input[`${id}_max`];
    // With a fixed G2/G1, moving one peak also moves its partner.
    const ratio = input.g2_g1_ratio;
    if (ratio != null && ratio > 1 && input.fixed?.includes("g2_g1_ratio")) {
      const partner = id === "g1" ? "g2" : "g1";
      const project = (v: number) => id === "g1" ? v / ratio : v * ratio;
      const a = input[`${partner}_min`], b = input[`${partner}_max`];
      if (a != null) lower = Math.max(lower ?? -Infinity, project(a));
      if (b != null) upper = Math.min(upper ?? Infinity, project(b));
    }
    return { id, mean, key, width: cv, sd: (mean * (value(cv) ?? 6)) / 100, lower, upper };
  });
}

/** Dragging the centre fixes a mean. The side handles encode ±1 SD in the current axis units. */
export function movePeak(peak: Peak, handle: Handle, delta: number, peaks: Peak[], result: FitResult): Peak {
  const { min, max } = result,
    minimum = (max - min) / (4 * result.counts.length);
  const other = peaks.find((p) => p.id !== peak.id);
  if (handle === "mean") {
    const low = peak.id === "parent" ? min : peak.id === "g2" && other ? other.mean : Math.max(0, min);
    const high = peak.id === "g1" && other ? other.mean : max;
    const left = Math.max(low + minimum, peak.lower ?? -Infinity);
    const right = Math.min(high - minimum, peak.upper ?? Infinity);
    if (right < left) return peak;
    const mean = Math.min(right, Math.max(left, peak.mean + delta));
    return { ...peak, mean, sd: peak.id === "parent" ? peak.sd : (peak.sd * mean) / peak.mean };
  }
  const limit = other ? Math.abs(peak.mean - other.mean) * 0.4 : (max - min) * 0.5 - minimum;
  return { ...peak, sd: Math.max(minimum, Math.min(limit, peak.sd + (handle === "left" ? -delta : delta))) };
}
export function applyMove(input: FitInput, peak: Peak, handle: Handle) {
  return handle === "mean"
    ? setConstraint(input, peak.key, peak.mean, true)
    : setConstraint(input, peak.width, peak.id === "parent" ? peak.sd : (100 * peak.sd) / peak.mean, true);
}

export type Curve = { id: string; label: string; values: number[]; color: string };
export type Display = {
  sum: boolean;
  components: boolean;
  fill: boolean;
  stats: boolean;
  colors: Record<string, string>;
};
export const defaultDisplay: Display = { sum: true, components: true, fill: true, stats: true, colors: {} };
// The dialog can switch analyses without remounting. Keep edits local to
// each family and preserve a stored plot's explicit display when reopening.
export function fitFamily(kind: FitKind) {
  return kind === "djf" || kind === "watson" ? "cycle" : kind;
}
export function fitDisplays(
  kind: FitKind,
  options: Pick<AnalysisOptions, "fitLabels" | "proliferationFitLabels">,
  saved?: Display,
) {
  const displays = {
    cycle: { ...defaultDisplay, stats: options.fitLabels },
    proliferation: { ...defaultDisplay, stats: options.proliferationFitLabels },
    histogram: { ...defaultDisplay },
  };
  if (saved) displays[fitFamily(kind)] = saved;
  return displays;
}
export const seriesColors = [
  "#087e6e",
  "#ba7400",
  "#7056b4",
  "#ae4167",
  "#337492",
  "#548429",
  "#c55030",
  "#6a6a94",
];
export function curves(result: FitResult, display: Display, zh: boolean): Curve[] {
  const model = result.result;
  if (!model) return [];
  const out: Curve[] = [];
  const add = (id: string, label: string, values: unknown, color: string) => {
    if (Array.isArray(values) && values.length === result.counts.length && values.every(Number.isFinite))
      out.push({ id, label, values, color: display.colors[id] ?? color });
  };
  const phases = model.curves as Record<string, unknown> | undefined;
  if (phases) {
    for (const [i, id] of ["g1", "s", "g2"].entries()) add(id, id.toUpperCase(), phases[id], seriesColors[i]);
  }
  // The synchronous Gaussian is already part of S. Show it as a dashed guide only.
  if (result.kind === "djf" && model.synchronous_s)
    add("sync_s", zh ? "同步 S" : "Sync S", model.sync_s_curve, "#ac4276");
  if (Array.isArray(model.components))
    model.components.forEach((values, i) =>
      add("gen" + i, "G" + i, values, seriesColors[i % seriesColors.length]),
    );
  add("total", zh ? "拟合总和" : "Model sum", phases?.total ?? model.predicted_counts, "#254fc3");
  return out;
}

/** Exact event boundaries are supplemental to the modeled phase fractions.
 * A clipped boundary has an unavailable count and must not look like zero. */
export function tailRegions(data: FitResult) {
  if (!reviewable(data) || !isCycle(data)) return [];
  return (["sub_g1", "super_g2"] as const).flatMap(id => {
    const edge = data.metrics[id + "_limit"];
    const count = data.result?.[id + "_count"];
    const freq = data.metrics["freq_" + id];
    if (edge == null || !(edge > data.min && edge < data.max) || !Number.isInteger(count) ||
        count < 0 || count > data.included || freq == null || !Number.isFinite(freq)) return [];
    const left = id === "sub_g1";
    return [{
      id, edge, count, freq, start: left ? data.min : edge, end: left ? edge : data.max,
      label: left ? "Sub-G1" : "Super-G2", color: left ? "#a14b26" : "#5969a1",
    }];
  });
}

export function reviewable(result: FitResult) {
  return result.kind !== "histogram" && result.status === "ok" && result.result?.converged === true;
}
const diagnostics: Record<string, string> = {
  "Fit response does not match the population or histogram.": "拟合结果与当前群体或直方图不符。",
  "Tail SD must be between 1 and 6": "两侧分界须在 1–6 个标准差之间。",
  "Peak limits must be finite and ordered within the fit range": "峰位上下限须在拟合范围内，且下限小于上限。",
  "G1 and G2 limits conflict with peak positions or a fixed ratio": "G1、G2 峰位范围与均值或固定比值冲突。",
  "Synchronous S needs at least four bins between G1 and G2": "拟合同步 S 期时，G1 和 G2 之间至少需要 4 个分箱。",
  "Two positive peaks were not resolved. Specify G1 and G2 means or one mean and a ratio.":
    "未能分辨两个正峰。请指定 G1 和 G2 均值，或一个均值与 G2/G1。",
  "Fixed G1, G2 and G2/G1 conflict": "固定的 G1、G2 均值与 G2/G1 比值冲突。",
  "G2/G1 must be greater than 1 and no higher than 3.8": "G2/G1 必须大于 1 且不超过 3.8。",
  "Require positive, ordered in-range means with G2/G1 no higher than 3.8":
    "均值需在范围内，满足 0 < G1 < G2 且 G2/G1 不超过 3.8。",
  "Peak SD must be at least a quarter bin and no more than 40% of the peak separation":
    "峰标准差至少为分箱宽度的 1/4，且不超过两峰间距的 40%。",
  "Constrained means or widths left the fit range": "约束后的均值或峰宽超出拟合范围。",
  "An inner Watson peak fit reached its iteration limit": "Watson 内部峰拟合达到迭代上限。",
  "Fit did not converge. Do not use these estimates for reporting.": "拟合未收敛，请勿将估计值用于报告。",
  "Insufficient peak support, invalid fitted range or no improvement over a constant model":
    "峰数据不足、拟合范围无效，或拟合效果未优于常数模型。",
  "Invalid analysis channel or population": "分析通道或群体无效。",
  "Insufficient bins for free fitting parameters": "分箱数不足以估计自由拟合参数。",
  "Model residual overflowed": "模型残差溢出。",
  "Check the population and range. Automatic limits need finite values, positive for log10":
    "请检查群体与范围。自动范围需要有限值，对数范围还要求正值。",
  "Histogram range is too narrow": "直方图范围过窄。",
  "Fit requires at least 100 in-range events across three or more bins":
    "拟合需要范围内至少 100 个事件，分布在至少 3 个分箱内。",
  "Floating peaks have separate ratios": "浮动模型的相邻峰比值独立。",
  "Choose 1 to 16 peaks including the parent": "含亲代的峰数必须为 1 至 16。",
  "Specify a parent peak": "请指定亲代峰。",
  "Standard dilution ratio must be from 0.45 to 0.55": "标准模型峰位比必须在 0.45–0.55 之间。",
  "One peak has no dilution ratio": "仅有一个峰时无法设置峰位比。",
  "Initial generation peaks must descend within the log10 range": "各代峰初值必须在对数范围内依次降低。",
  "Log10 SD must be at least one quarter bin and less than half the range":
    "对数标准差不得低于分箱宽度的 1/4，且须小于整个范围的一半。",
  "Shared log10 SD. Generation areas integrate the modeled curves over the specified bins. Verify the parent assignment.":
    "各代共享对数标准差，面积由所选分箱中的模型曲线积分计算。请核对亲代峰。",
  "Proliferation fit did not converge; do not accept as successful": "增殖拟合未收敛，请勿作为有效结果。",
  "Overlapping or negligible peaks may be unidentifiable; convergence does not establish generation assignments":
    "重叠或过小的峰可能无法区分，收敛后仍须核实各代归属。",
  "A parameter is at its bound; inspect identifiability and range":
    "参数已达到边界，请检查峰的可辨识性和范围。",
};
export function fitDiagnostic(message: string, zh: boolean) {
  return zh && Object.hasOwn(diagnostics, message) ? diagnostics[message] : message;
}
