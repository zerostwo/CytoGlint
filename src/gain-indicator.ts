import { formatFieldValue } from "./display-number.ts";
import type { PlotState, Sample, Statistic } from "./types";

// Post gain changes the analysis values, never the identity of a channel.
// Keep the suffix out of numeric data, filter keys, templates and raw table exports.
export function postGainFactor(sample: Sample | undefined, channel: number) {
  const gain = sample?.post_gain?.[channel];
  return gain != null && gain > 0 && gain !== 1 && Number.isFinite(gain) ? gain : undefined;
}

export type GainMark = number | true;
// Keep very small changes distinguishable from an unadjusted value of 1.
export const gainText = (gain: number) => formatFieldValue(String(gain), "1", 4);
export function gainTitle(gain: GainMark | undefined, zh: boolean, base?: string) {
  if (!gain) return base;
  const factor = gain === true ? "" : " ×" + gainText(gain);
  return [base, (zh ? "* 后增益" : "* Post gain") + factor].filter(Boolean).join(" · ");
}
export const gainStar = (gain?: GainMark) => (gain ? "*" : "");

// Statistics are indexed by the original channel position, even when sorted.
// Display aliases must not make a row inherit another detector's gain.
export function channelGain(sample: Sample | undefined, index: number, stat: Pick<Statistic,"channel">) {
  return sample?.channels[index]?.name === stat.channel ? postGainFactor(sample, index) : undefined;
}

export function measurementGain(gain: number | undefined, value: number | null | undefined, field?: string) {
  if (value == null || !Number.isFinite(value) || field === "count" || field === "valid_count") return;
  return gain;
}

export function plotGain({ sample, plot }: { sample: Sample; plot: PlotState }, field: string) {
  if (field.endsWith(".valid_count")) return;
  if (field.startsWith("x.")) return postGainFactor(sample, plot.settings.x);
  if (plot.kind !== "histogram" && field.startsWith("y.")) return postGainFactor(sample, plot.settings.y);
}

export function gainControl(sample: Sample) {
  return !!(sample.compensation_control || sample.ordinary_control || sample.spectral_control || sample.control_gate_groups?.length);
}

type GainLayer = { source: { sample: Sample; plot: PlotState }; color: string };

// The layer projection maps a detector to the source sample's channel order.
// Multiple populations from the same sample share one adjustment.
export function axisGainRows(sample: Sample, plot: PlotState, axis: "x" | "y", layers?: readonly GainLayer[]) {
  if (axis === "y" && plot.kind === "histogram") return [];
  const rows: { sample: Sample; index: number; key: string; value: number; color?: string }[] = [];
  function add(owner: Sample, index: number, color?: string) {
    const value = postGainFactor(owner, index);
    if (!value || !owner.channels[index] || gainControl(owner)) return;
    const key = JSON.stringify([owner.id, index]);
    if (!rows.some(row => row.key === key)) rows.push({ sample: owner, key, index, value, color });
  }
  for (const { source, color } of layers ?? []) add(source.sample, source.plot.settings[axis], color);
  add(sample, plot.settings[axis]);
  return rows.map(row => {
    const s = row.sample;
    const duplicate = rows.some(other => other.key !== row.key && other.sample.name === s.name);
    const label = [s.location?.well, duplicate && s.id, s.name].filter(Boolean).join(" · ");
    return { ...row, label };
  });
}
