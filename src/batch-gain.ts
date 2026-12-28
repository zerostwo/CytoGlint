import type { BatchSample, ColumnCopy, Row } from "./batch-data";
import type { Sample } from "./types";
import { fieldId, needsChannel, type ChannelField } from "./batch-statistics.ts";
import { postGainFactor, type GainMark } from "./gain-indicator.ts";

// Direct rows know their channel index. Saved NCF measurements have no workspace
// gain, and a named statistic must never borrow a same-named sibling's factor.
export function batchGains(sample: Sample) {
  if (!sample.post_gain?.some((v) => v !== 1)) return;
  const indexed = new Map<number, number>(),
    named = new Map<string, number>(),
    seen = new Set<string>();
  sample.channels.forEach(({ name }, i) => {
    const gain = postGainFactor(sample, i);
    if (gain) indexed.set(i, gain);
    if (seen.has(name)) named.delete(name);
    else if (gain) named.set(name, gain);
    seen.add(name);
  });
  if (indexed.size) return { indexed, named };
}

// Valid event counts need a channel for their calculation, but do not
// represent a gain-adjusted measurement.
export const signalMetric = (key: string) => key !== "valid_count" && needsChannel(key);

function fieldGain(samples: BatchSample[], field: ChannelField): GainMark | undefined {
  if (!signalMetric(field.metric) && field.metric !== "stainIndex") return;
  const selected = field.sampleName ? samples.filter((s) => s.name === field.sampleName) : samples;
  if (selected.length === 1) return selected[0].gains?.named.get(field.parameter);
  if (selected.some((s) => s.gains?.named.has(field.parameter))) return true;
}

export function rowGains(row: Row, fields: ChannelField[], copies: ColumnCopy[]) {
  const sources = row.members ?? [row.sample];
  if (!sources.some((s) => s.gains)) return;
  const mark = new Map<string, GainMark>();
  if (row.signalGain) {
    for (const key of Object.keys(row.cells)) {
      if (row.cells[key] == null) continue;
      if (
        key === "parameter" ||
        signalMetric(key) ||
        key.startsWith("fit:") ||
        key === "low" ||
        key === "high"
      )
        mark.set(key, row.signalGain);
    }
  }
  for (const field of fields) {
    const id = fieldId(field);
    const gain = fieldGain(sources, field);
    if (row.cells[id] != null && gain) mark.set(id, gain);
  }
  for (const c of copies) {
    const gain = mark.get(c.of);
    if (gain) mark.set(c.id, gain);
  }
  return mark;
}

export function markedColumns(rows: Row[]) {
  const ids = new Set<string>();
  for (const r of rows) r.gains?.forEach((_, id) => ids.add(id));
  return ids;
}

export function heatGain(
  sample: BatchSample,
  primary: number | undefined,
  refs?: ReadonlySet<string>,
  fields?: ChannelField[],
): GainMark | undefined {
  if (!refs) return primary;
  if (primary && [...refs].some((key) => key === "value" || key.startsWith("fit:"))) return true;
  if (fields?.some((f) => refs.has(fieldId(f)) && fieldGain([sample], f))) return true;
}
