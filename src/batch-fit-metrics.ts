import type { FitResult } from "./fit-record";

export type FitMode = "cycle" | "proliferation";
const labels: Record<string, [string, string]> = {
  rms: ["RMS", "均方根误差"],
  reduced_chi_square: ["Reduced χ²", "约化 χ²"],
  iterations: ["Iterations", "迭代次数"],
  freq_g1: ["G0/G1 %", "G0/G1 %"],
  freq_s: ["S %", "S %"],
  freq_g2: ["G2/M %", "G2/M %"],
  freq_sub_g1: ["Sub-G1 %", "Sub-G1 %"],
  freq_super_g2: ["Super-G2 %", "Super-G2 %"],
  freq_sync_s: ["Sync S %", "同步 S %"],
  sub_g1_limit: ["Sub-G1 cutoff", "Sub-G1 界值"],
  super_g2_limit: ["Super-G2 cutoff", "Super-G2 界值"],
  sub_g1_count: ["Sub-G1 events", "Sub-G1 事件数"],
  super_g2_count: ["Super-G2 events", "Super-G2 事件数"],
  sync_s_mean: ["Sync S mean", "同步 S 均值"],
  sync_s_sd: ["Sync S SD", "同步 S 标准差"],
  tail_sd: ["Tail width (SD)", "尾部界值（SD）"],
  synchronous_s: ["Synchronous S phase", "同步 S 期"],
  s_shape: ["S phase shape", "S 期形状"],
  g1_min: ["G1 mean min", "G1 均值下限"],
  g1_max: ["G1 mean max", "G1 均值上限"],
  g2_min: ["G2 mean min", "G2 均值下限"],
  g2_max: ["G2 mean max", "G2 均值上限"],
  g1_mean: ["G1 mean", "G1 均值"],
  g2_mean: ["G2 mean", "G2 均值"],
  g2_g1_ratio: ["G2/G1", "G2/G1"],
  g1_cv: ["G1 CV %", "G1 CV %"],
  g2_cv: ["G2 CV %", "G2 CV %"],
  g1_sd: ["G1 SD", "G1 标准差"],
  g2_sd: ["G2 SD", "G2 标准差"],
  frequency_divided: ["Divided %", "分裂比例 %"],
  division_index: ["Division index", "分裂指数"],
  proliferation_index: ["Proliferation index", "增殖指数"],
  expansion_index: ["Expansion index", "扩增指数"],
  replication_index: ["Replication index", "复制指数"],
  generations: ["Peaks incl. parent", "峰数（含亲代）"],
  ratio: ["Peak Ratio", "峰位比"],
  sigma: ["SD (log₁₀)", "标准差 (log₁₀)"],
  parent_mean: ["Parent peak (log₁₀)", "亲代峰 (log₁₀)"],
};
const peakPair = /^ratio_g([1-9]|1[0-5])$/;
export function fitMetricLabel(key: string, zh: boolean, kind?: string) {
  const pair = peakPair.exec(key);
  if (pair) return (zh ? "峰位比 " : "Peak Ratio ") + "G" + pair[1] + "/G" + (Number(pair[1]) - 1);
  const m = /^(freq|mean)_g(\d+)$/.exec(key);
  if (m && (kind === "proliferation" || !(key in labels))) {
    const gen = m[2] === "0" ? (zh ? "亲代" : "Parent") : zh ? "第 " + m[2] + " 代" : "Gen " + m[2];
    return gen + (m[1] === "freq" ? " %" : zh ? " 峰值" : " peak");
  }
  return Object.hasOwn(labels, key) ? labels[key][zh ? 1 : 0] : key;
}
export const modelMetrics: Record<FitMode, string[]> = {
  cycle: [
    "freq_g1",
    "freq_s",
    "freq_g2",
    "freq_sub_g1",
    "freq_super_g2",
    "freq_sync_s",
    "g1_mean",
    "g2_mean",
    "g2_g1_ratio",
    "g1_cv",
    "g2_cv",
    "g1_sd",
    "g2_sd",
    "sub_g1_limit",
    "super_g2_limit",
    "sub_g1_count",
    "super_g2_count",
    "sync_s_mean",
    "sync_s_sd",
    "rms",
    "reduced_chi_square",
  ],
  proliferation: [
    "frequency_divided",
    "division_index",
    "proliferation_index",
    "expansion_index",
    "replication_index",
    "generations",
    "ratio",
    "sigma",
    "parent_mean",
    "rms",
    "reduced_chi_square",
    ...Array.from({ length: 16 }, (_, i) => ["freq_g" + i, "mean_g" + i]).flat(),
    ...Array.from({ length: 15 }, (_, i) => "ratio_g" + (i + 1)),
  ],
};

export function fitMetricDigits(key: string) {
  if (key === "generations" || key === "iterations" || key.endsWith("_count")) return 0;
  if (key === "rms") return 3;
  if (key.startsWith("ratio_g")) return 4;
  return ["sigma", "parent_mean", "ratio", "g2_g1_ratio"].includes(key) ? 4 : 2;
}

// The fit already supplies the arithmetic mean of adjacent ratios in
// metrics.ratio. Never use the initial spacing estimate as a fitted result.
// Per-generation ratios use the unrounded linear peaks, not log coordinates.
function peakRatio(data: FitResult, key: string) {
  if (data.kind !== "proliferation" || data.status !== "ok" || data.result?.converged !== true || !data.metrics)
    return null;
  const { generations, ratio } = data.metrics;
  if (generations == null || !Number.isInteger(generations) || generations < 2 || generations > 16) return null;
  if (key === "ratio") return ratio != null && Number.isFinite(ratio) && ratio > 0 && ratio < 1 ? ratio : null;
  const pair = peakPair.exec(key);
  if (!pair || Number(pair[1]) >= generations) return null;
  const current = data.metrics["mean_g" + pair[1]];
  const previous = data.metrics["mean_g" + (Number(pair[1]) - 1)];
  if (current == null || previous == null || !Number.isFinite(current) || !Number.isFinite(previous) ||
      current <= 0 || current >= previous) return null;
  const value = current / previous;
  return value > 0 ? value : null;
}

// Counts come from the observed in-range events, not integrated model curves.
// Preserve real zeros while leaving unavailable tails and optional fits blank.
export function fitMetricValue(data: FitResult, key: string): number | null {
  if (key === "ratio" || key.startsWith("ratio_g")) return peakRatio(data, key);
  if ((key.includes("sub_g1") || key.includes("super_g2")) && data.result?.tail_sd == null) return null;
  if (key === "sub_g1_count" || key === "super_g2_count") {
    const count = data.result?.[key];
    return Number.isSafeInteger(count) && count >= 0 && count <= data.included ? count : null;
  }
  const n = data.metrics[key];
  if (n == null || !Number.isFinite(n)) return null;
  if ((key.startsWith("freq_") || key === "frequency_divided") && (n < 0 || n > 100)) return null;
  if (key.includes("sync_s") && !(data.kind === "djf" && data.result?.synchronous_s === true)) return null;
  if (data.kind === "proliferation") {
    const generation = /^(?:mean|freq)_g(\d+)$/.exec(key);
    const peaks = data.metrics.generations;
    if (
      (generation || key === "generations") &&
      (peaks == null ||
        !Number.isInteger(peaks) ||
        peaks < 1 ||
        peaks > 16 ||
        (generation && Number(generation[1]) >= peaks))
    )
      return null;
  }
  return n;
}
