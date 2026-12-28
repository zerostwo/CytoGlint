import { gainStar, measurementGain } from "./gain-indicator.ts";
import {analysisOptions} from "./analysis-options.ts";
import type { Statistic, Channel } from "./types";
import { formatAvailableNumber } from "./availability";

export const columns = {
  valid_count: ["Valid", "有效数"],
  median: ["Median", "中位数"],
  mean: ["Mean", "均值"],
  sd: ["SD", "标准差"],
  cv: ["CV %", "CV %"],
  p05: ["P05", "P05"],
  p95: ["P95", "P95"],
  count: ["Events", "事件数"],
  min: ["Min", "最小值"],
  max: ["Max", "最大值"],
  geometric_mean: ["Geo. mean", "几何均值"],
  robust_sd: ["Robust SD", "稳健标准差"],
  robust_cv: ["Robust CV %", "稳健 CV %"],
  p25: ["P25", "P25"],
  p75: ["P75", "P75"],
  p10: ["P10", "P10"],
  p20: ["P20", "P20"],
  p80: ["P80", "P80"],
  p84: ["P84", "P84"],
  p90: ["P90", "P90"],
};
export type Column = keyof typeof columns;
export const keys = Object.keys(columns) as Column[];
export const standard = keys.slice(0, 7);
export type SortOrder = { key: Column | "channel"; reverse: boolean };
export function signalLabel(stat: Statistic, channel?: Channel) {
  return channel?.name === stat.channel &&
    channel.label &&
    channel.label !== stat.channel
    ? " · " + channel.label
    : "";
}
export function statisticValue(stat: Statistic, key: Column, useNcf = false) {
  if (stat.available === false) return null;
  const row = useNcf && stat.ncf_156 ? { ...stat, ...stat.ncf_156 } : stat;
  const value = (row as Partial<Record<Column, number | null>>)[key];
  if (value == null || !Number.isFinite(value)) return null;
  return key === "cv" || key === "robust_cv" ? value * 100 : value;
}
export function statisticText(stat: Statistic, key: Column, useNcf = false) {
  const value = statisticValue(stat, key, useNcf);
  return formatAvailableNumber(
    value,
    stat.available,
    key === "valid_count" || key === "count" ? 0 : key==="mean"||key==="median"?analysisOptions().decimals:2,
  );
}
// Human-readable channel summaries use exactly the same text as the dock.
export function statisticCell(stat: Statistic, key: Column, useNcf: boolean | undefined, gain?: number) {
  const value = statisticValue(stat, key, useNcf);
  const text = statisticText(stat, key, useNcf);
  const mark = measurementGain(gain, value, key);
  return { text: text + gainStar(mark), mark, raw: value != null && String(value) !== text ? String(value) : undefined };
}
export function sortedRows(
  data: Statistic[],
  order?: SortOrder,
  useNcf = false,
) {
  const result = data.map((stat, i) => ({ stat, i }));
  if (!order) return result;
  const sign = order.reverse ? -1 : 1;
  return result.sort(({ stat: a }, { stat: b }) => {
    if (order.key === "channel")
      return (
        sign * a.channel.localeCompare(b.channel, undefined, { numeric: true })
      );
    const x = statisticValue(a, order.key, useNcf),
      y = statisticValue(b, order.key, useNcf);
    return x == null ? Number(y != null) : y == null ? -1 : (x - y) * sign;
  });
}
