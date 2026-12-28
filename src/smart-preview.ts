import type { Sample } from "./types";

export interface QcOptions {
  channels: number[];
  time: number | null;
  window: number;
  threshold: number;
}

export interface CompOptions {
  source: number;
  target: number;
  anchor_gate_id: string;
  confirmed_negative: boolean;
  max_change: number;
  ridge: number;
}

export function qcDefaults(sample: Pick<Sample,"source_original_channels"|"original_channels"|"events">): QcOptions {
  // smart_qc_preview and smart_qc_apply inspect the acquisition, including
  // when an imported basis exposes different working detector labels.
  const source = sample.source_original_channels ?? sample.original_channels;
  const time = source.findIndex((c) => /^time$/i.test(c.name.trim()));
  return {
    channels: source.map((_, i) => i).filter((i) => i !== time),
    time: time < 0 ? null : time,
    window: Math.max(50, Math.min(500, Math.floor(sample.events / 10))),
    threshold: 6,
  };
}

export function qcIssue(sample: Sample, { channels, time, window, threshold }: QcOptions) {
  if (sample.events < 400) return "smart.smallSample";
  if (!channels.length || (time !== null && channels.includes(time))) return "smart.pickChannels";
  if (!Number.isInteger(window) || window < 50 || window > 100000) return "smart.windowSize";
  if (Math.floor(sample.events / window) < 8) return "smart.diagnostic3";
  if (!Number.isFinite(threshold) || threshold < 3 || threshold > 20) return "smart.threshold";
  return null;
}

// Plot axes supply a starting pair only. They cannot establish target negativity.
export type CompTarget = { sampleId: string; plotId: string; source: number; target: number; gateId: string };
export function compDefaults(sample: Sample, picked?:CompTarget): CompOptions {
  const plot = sample.plots.find((p) => p.id === sample.active_plot_id);
  const channels = sample.compensation_state?.channels ?? [];
  const x = plot?.settings.x,
    y = plot?.settings.y;
  const source = x != null && channels.includes(x) ? x : channels[0];
  const target =
    y != null && channels.includes(y) && source !== y && plot?.kind !== "histogram"
      ? y
      : channels.find((c) => c !== source);
  // A comparison can be read in either direction. Never infer a negative
  // population from gate order, statistics, or a previously reviewed pair.
  const selection = picked && picked.sampleId === sample.id && plot?.id === picked.plotId &&
    plot.kind !== "histogram" && x !== y &&
    ((picked.source===x && picked.target===y) || (picked.source===y && picked.target===x)) &&
    channels.includes(picked.source) && channels.includes(picked.target) &&
    sample.gates.some(g=>g.id===picked.gateId && g.available!==false) ? picked : undefined;
  return {
    source: selection?.source ?? source ?? -1,
    target: selection?.target ?? target ?? -1,
    anchor_gate_id: selection?.gateId ?? plot?.selected_gate_id ?? plot?.population_gate_id ?? "",
    confirmed_negative: false,
    max_change: 0.05,
    ridge: 0.02,
  };
}

export function matrixIssue(sample: Sample) {
  if (sample.fcs_only_unmixed) return "smart.diagnostic7";
  if (sample.compensation_source_id || sample.spectral_control) return "smart.diagnostic5";
  const state = sample.compensation_state;
  if (!state) return "smart.diagnostic6";
  if (state.method !== "compensation") return "smart.diagnostic7";
  if (state.channels.length < 2) return "smart.needPair";
  if (state.matrix.some((row, i) => row[i] !== 1 || row.some((v) => v < 0))) return "smart.diagnostic10";
  return null;
}

export function compIssue(sample: Sample, input: CompOptions) {
  const issue = matrixIssue(sample);
  if (issue) return issue;
  const matrix = sample.compensation_state!;
  if (input.source === input.target) return "smart.needPair";
  if (!matrix.channels.includes(input.source)) return "smart.diagnostic8";
  if (!matrix.channels.includes(input.target)) return "smart.diagnostic9";
  if (sample.events < 200) return "smart.diagnostic13";
  if (!sample.gates.length) return "smart.createGate";
  const anchor = sample.gates.find((g) => g.id === input.anchor_gate_id);
  if (!anchor || anchor.available === false) return "smart.diagnostic11";
  if (anchor.count != null && anchor.count < 200) return "smart.diagnostic13";
  if (!(input.max_change >= 0.0001 && input.max_change <= 0.5)) return "smart.maxChange";
  if (!(input.ridge >= 0 && input.ridge <= 1)) return "smart.ridge";
  if (!input.confirmed_negative) return "smart.confirmNegative";
  return null;
}
