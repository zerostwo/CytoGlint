import { aliasValues, type ChannelAliases } from "./channel-aliases.ts";
import { parameterGain } from "./ordinary-gain-check.ts";
import { bindSubjects, type SampleDetail, type Label } from "./sample-details.ts";
import { formatNumber } from "./display-number.ts";
import { delimited } from "./batch-data.ts";
import type { Sample, Workspace } from "./types";

type Signal = ReturnType<ReturnType<typeof parameterGain>> & {
  label: string;
  alias?: string;
  unavailable: boolean;
  ambiguous?: boolean;
};
export type ParameterRow = {
  sample: Sample;
  threshold?: string;
  start?: string;
  end?: string;
  signals: Map<string, Signal>;
};

// Retain only the three acquisition fields this table needs. Two spellings
// of a tag can disagree, so never pick a winner by insertion order.
function recorded(record: SampleDetail, tag: string) {
  const keys = Object.keys(record.keywords).filter(k => k.toUpperCase() === tag);
  if (keys.length === 1) return record.keywords[keys[0]].trim() || undefined;
}

export function workParameters(workspace: Workspace, ids: string[], records: SampleDetail[],
  aliases: ChannelAliases): ParameterRow[] {
  return bindSubjects(workspace, ids, records).map(({sample, record}) => {
    const gain = parameterGain(sample, record);
    const values = aliasValues(aliases, sample);
    const current = new Map<string, number>();
    sample.channels.forEach(({name}, i) => current.set(name, current.has(name) ? -1 : i));
    const signals = new Map<string, Signal>();
    // Acquisition channels come from the original basis. A synthetic
    // compensated output is never a detector or a substitute for one.
    for (const {name, label} of sample.original_channels) {
      const i = current.get(name);
      if (signals.has(name) || i === -1) {
        signals.set(name, {label: "", unavailable: true, ambiguous: true});
        continue;
      }
      signals.set(name, {
        label, alias: i === undefined ? undefined : values.get(i),
        unavailable: i !== undefined && sample.unavailable_channels?.[i] != null,
        ...gain(name),
      });
    }
    return { sample, signals, threshold: recorded(record, "$TR"),
      start: recorded(record, "$BTIM"), end: recorded(record, "$ETIM") };
  });
}

export function workChannels(rows: ParameterRow[], query: string, hideUnavailable: boolean) {
  const found = new Set<string>(), q = query.trim().toUpperCase();
  for (const {signals} of rows) for (const [name, signal] of signals) {
    if (hideUnavailable && signal.unavailable) continue;
    if ([name, signal.label, signal.alias, signal.detector].some(v => v?.toUpperCase().includes(q)))
      found.add(name);
  }
  return [...found];
}

// Only shorten a single numeric setting. Preserve compound vendor triggers
// verbatim, and always keep the original record available in the CSV.
export function thresholdCaption(raw?: string) {
  if (!raw) return "—";
  const parts = raw.split(",");
  const value = parts.at(-1)!.trim();
  if (parts.length > 2 || !/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) ||
      !Number.isFinite(Number(value))) return raw;
  return (parts.length === 2 ? parts[0].trim() + " · " : "") + formatNumber(Number(value));
}

export function workCompensation(s: Sample, l: Label) {
  const model = s.compensation_state;
  if (!model) return s.compensated ? l("Applied", "已应用") : l("None", "无");
  const methods = {compensation:l("Matrix","矩阵"),ls:"LS",wls:"WLS",wls_event:l("Event WLS","逐事件 WLS"),
    unmixed:l("Unmixed","已解混")};
  return methods[model.method] + " · " + model.channels.length;
}

// Long form preserves distinct quantities, unrounded values and exact
// channel names even on plates containing multiple acquisition panels.
export function parameterCsv(rows: ParameterRow[], names: string[], gains: boolean, hideUnavailable: boolean, l: Label) {
  const fields = [
    l("Sample ID","样本 ID"), l("Sample","样本"), l("Plate","孔板"), l("Well","孔位"),
    l("Events","事件"), "$BTIM", "$ETIM", "$TR", l("Compensation","补偿"),
    l("Plots","图数"), l("Gates","门数"), l("Parameter","参数"), l("Label","标记"),
    l("Working alias","工作别名"), l("Detector","检测器"), l("Status","状态"),
    ...(gains ? [l("Detector gain","检测器增益"), l("Linear gain","线性增益"), "$PnG", "$PnV"] : []),
  ];
  const chosen = new Set(names);
  const data = rows.flatMap(({sample:s, signals, threshold, start, end}) =>
    Array.from(signals).flatMap(([name, v]) => {
      if (!chosen.has(name) || (hideUnavailable && v.unavailable)) return [];
      return [[s.id, s.display_name ?? s.name, s.location?.plate ?? "", s.location?.well ?? "",
        s.events, start ?? "", end ?? "", threshold ?? "", workCompensation(s,l), s.plots.length, s.gates.length,
        name, v.label, v.alias ?? "", v.detector ?? "",
        v.ambiguous ? l("Ambiguous","重名") : v.unavailable ? l("Unavailable","不可用") : "",
        ...(gains ? [v.gain ?? null, v.linear == null ? "" : v.linear ? l("Yes","是") : l("No","否"),
          v.amplifier ?? null, v.voltage ?? null] : []),
      ]];
    }));
  return delimited([fields, ...data], ",");
}
