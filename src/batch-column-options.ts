import type { BatchSource, BatchSample } from "./batch-data";
import { fieldCombinations } from "./batch-grid.ts";
import { fieldId, maxFields, parameterName, parameterNames, type ChannelField } from "./batch-statistics.ts";

// Only structural inputs identify an open draft. In particular progressive
// statistics updates on the same tubes must not discard a typed expression.
export function columnScope(source: BatchSource, context: string) {
  return JSON.stringify([context, source.id, source.saved, source.samples.map(s => [
    s.id, s.name, s.specimenId,
    s.channelLabels ? [...s.channelLabels] : undefined,
    // Saved wells may record different channels on each population.
    s.populations.map(p => [p.id, p.name, source.saved ? p.measurements.map(parameterName) : undefined]),
    source.saved ? undefined : [...new Set(s.populations.flatMap(p => p.measurements.map(parameterName)))],
  ])]);
}

// When the statistics tab adds a field, keep unsaved insertions in the
// formula but surface the new column only once, using its committed identity.
export function formulaFields(committed: ChannelField[], draft: ChannelField[]) {
  const ids = new Set(committed.map(fieldId));
  return [...committed, ...draft.filter(f => !ids.has(fieldId(f)))];
}

// Resolve the sample list in displayed order, independently of Ctrl-click
// order. All is an explicit mean column, never a replacement for named tubes.
export function specimenColumns(source: BatchSource, names: string[], gates: string[],
  metrics: ChannelField["metric"][], channels: string[], limit = maxFields) {
  const selected = new Set(names);
  const groups = new Map<string,BatchSample[]>([["", []]]);
  for (const sample of source.samples) {
    if (!sample.specimenId) continue;
    if (selected.has("")) groups.get("")!.push(sample);
    if (!sample.name || !selected.has(sample.name)) continue;
    const list = groups.get(sample.name) ?? [];
    list.push(sample);
    groups.set(sample.name, list);
  }
  const result: ChannelField[] = [];
  for (const [sampleName, samples] of groups) {
    if (!samples.length) continue;
    const populations = new Set(samples.flatMap(s => s.populations.map(p => p.name)));
    const local = { ...source, samples };
    const fields = fieldCombinations(gates.filter(g => populations.has(g)), metrics, channels,
      gate => parameterNames(local, gate), true, limit - result.length);
    for (const field of fields) {
      result.push({ ...field, sampleName });
      // One sentinel is enough to disable Add. Do not construct or apply
      // a potentially huge Cartesian product or silently truncate it.
      if (result.length > limit) return result;
    }
  }
  return result;
}
