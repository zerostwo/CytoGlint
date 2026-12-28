import { validateMasks } from "./event-colors.ts";
import type { MergeInfo } from "./fcs-merge.ts";
import { removalIssue, removalProjectIssue } from "./sample-removal.ts";
import type { QualityGate, Sample, Workspace } from "./types.ts";

export interface SubsetRequest {
  sample_id: string;
  gate_id: string;
  mode: "inside" | "outside";
  events: number;
  /** Expected gate membership before removal, regardless of the side being kept. */
  count: number;
}

export function eventSubsetIssue(workspace: Workspace, sample: Sample, zh: boolean): string | undefined {
  const issue = removalIssue(workspace, [sample.id], "delete", zh);
  if (issue) return issue;
  if (
    !sample.gates.some(
      (g) => g.available !== false && g.count != null && g.count > 0 && g.count < sample.events,
    )
  )
    return zh ? "需要一个包含部分事件的门。" : "Choose a gate containing some but not all events.";
}

type Engine = { dispatch(command: string, payload: string): string };
type Data = {
  channels: unknown[];
  column_bits: number[][];
  metadata: Record<string, string>;
};
type Tube = {
  id: string;
  original: Data;
  working?: Data | null;
  gates: { id: string; quality?: QualityGate["quality"] }[];
};
const changed = "Event selection changed.";
const unavailable = "Event selection unavailable.";
const unsupported = "Unsupported event source.";

// Query original row numbers, including rows outside every plot, in batches
// bounded by the engine's 80,000-index limit. The prefix of retained events
// maps any old half-open interval [a,b) exactly to [prefix[a],prefix[b]).
function retainedRows(engine: Engine, { sample_id, gate_id, events, count, mode }: SubsetRequest) {
  const prefix = new Uint32Array(events + 1);
  const keepInside = mode === "outside";
  for (let base = 0; base < events; base += 80_000) {
    const length = Math.min(80_000, events - base);
    const request = {
      sample_id,
      gate_ids: [gate_id],
      indices: Array.from({ length }, (_, i) => base + i),
    };
    let mask: string;
    try {
      const reply = JSON.parse(engine.dispatch("gate_display_masks", JSON.stringify(request)));
      mask = validateMasks(reply, sample_id, request.gate_ids, length)[gate_id];
    } catch {
      // An absent mask represents an unavailable population, never an empty one.
      throw Error(unavailable);
    }
    for (let i = 0; i < mask.length; i++) {
      const bits = parseInt(mask[i], 16);
      for (let bit = 0, row = base + i * 4; bit < 4 && row < events; bit++, row++)
        prefix[row + 1] = prefix[row] + Number(Boolean(bits & (1 << bit)) === keepInside);
    }
  }
  if (prefix[events] !== (keepInside ? count : events - count)) throw Error(changed);
  return prefix;
}

function subsetQuality(q: QualityGate["quality"], prefix: Uint32Array) {
  if (q.events !== prefix.length - 1 || !Array.isArray(q.ranges)) throw Error(changed);
  const events = prefix[q.events];
  const ranges: typeof q.ranges = [];
  const counts = [0, 0, 0, 0];
  let previous = 0,
    flagged = 0;
  for (const [from, to, reason] of q.ranges) {
    if (
      ![from, to, reason].every(Number.isSafeInteger) ||
      from < previous ||
      from >= to ||
      to > q.events ||
      reason < 1 ||
      reason > 15
    )
      throw Error(unsupported);
    previous = to;
    const start = prefix[from],
      end = prefix[to];
    if (start === end) continue;
    const last = ranges.at(-1);
    if (last && last[1] === start && last[2] === reason) last[1] = end;
    else ranges.push([start, end, reason]);
    flagged += end - start;
    for (let i = 0; i < counts.length; i++) if (reason & (1 << i)) counts[i] += end - start;
  }
  // Keep the original window analysis as provenance only. Retaining events
  // projects an existing QC mask; it does not fit a new set of time windows.
  const report = {
    method: "smartqc-event-subset-v1",
    events,
    good: events - flagged,
    flagged,
    reason_counts: counts,
    reason_ranges: ranges,
    source_report: q.report?.method === "smartqc-event-subset-v1" ? q.report.source_report : q.report,
  };
  return { ...q, events, ranges, report };
}

function subsetMerge(raw: string, prefix: Uint32Array) {
  let info: MergeInfo;
  try {
    info = JSON.parse(raw);
  } catch {
    throw Error(unsupported);
  }
  if (
    info?.version !== 1 ||
    info.events !== prefix.length - 1 ||
    !Array.isArray(info.inputs) ||
    info.inputs.length < 2 ||
    info.inputs.length > 4096 ||
    info.gapSeconds !== 30
  )
    throw Error(unsupported);
  let previous = 0;
  const inputs: MergeInfo["inputs"] = [];
  for (const item of info.inputs) {
    if (
      !Number.isSafeInteger(item?.events) ||
      item.events <= 0 ||
      item.start !== previous + 1 ||
      item.end !== previous + item.events ||
      item.end > info.events
    )
      throw Error(unsupported);
    const start = prefix[previous] + 1,
      end = prefix[item.end];
    if (start <= end) inputs.push({ ...item, start, end, events: end - start + 1 });
    previous = item.end;
  }
  if (previous !== info.events) throw Error(unsupported);
  return { ...info, inputs, events: prefix[previous] };
}

function subsetMetadata(source: Record<string, string>, prefix: Uint32Array) {
  const metadata = { ...source };
  let total: string | undefined, merge: string | undefined;
  for (const key of Object.keys(source)) {
    const upper = key.toUpperCase();
    if (upper === "FLOWFORGE_MERGE_INFO") {
      if (merge) throw Error(unsupported);
      merge = key;
    }
    if (upper === "$TOT") {
      if (total || !/^\+?\d+$/.test(source[key].trim()) || Number(source[key]) !== prefix.length - 1)
        throw Error(changed);
      total = key;
    }
    // Byte offsets, checksums and vendor data locations describe the old FCS
    // payload. The FCS writer regenerates structural fields on export.
    if (/^\$(?:BEGINANALYSIS|ENDANALYSIS|CRC|NCFILTERED.*)$|BEGINDATA|ENDDATA|CHECKSUM/.test(upper))
      delete metadata[key];
  }
  metadata[total ?? "$TOT"] = String(prefix[prefix.length - 1]);
  if (merge) {
    const info = subsetMerge(source[merge], prefix);
    delete metadata[merge];
    if (info.inputs.length > 1) metadata.FLOWFORGE_MERGE_INFO = JSON.stringify(info);
    else {
      // A single surviving tube no longer qualifies as a multi-source merge.
      // Keep its identity without copying offsets that a second cut may invalidate.
      const { start, end, events, ...origin } = info.inputs[0];
      if (Object.hasOwn(source, "FLOWFORGE_SUBSET_SOURCE")) throw Error(unsupported);
      metadata.FLOWFORGE_SUBSET_SOURCE = JSON.stringify(origin);
    }
  }
  return metadata;
}

/**
 * The caller holds a serialized, detached export of this exact worker session
 * and publishes the draft only after a successful import into a fresh Analyzer.
 * This function never sends mutation commands to the live Analyzer.
 */
export function subsetEvents(engine: Engine, project: unknown, request: SubsetRequest) {
  const { sample_id, gate_id, mode, events, count } = request;
  if (
    typeof sample_id !== "string" ||
    !sample_id ||
    typeof gate_id !== "string" ||
    !gate_id ||
    (mode !== "inside" && mode !== "outside") ||
    !Number.isSafeInteger(events) ||
    events > 100_000_000 ||
    !Number.isSafeInteger(count) ||
    count <= 0 ||
    count >= events
  )
    throw Error(changed);
  const samples = (project as { session?: { samples?: Tube[] } } | null)?.session?.samples;
  const matches = Array.isArray(samples) ? samples.filter((s) => s.id === sample_id) : [];
  const sample = matches[0];
  if (
    matches.length !== 1 ||
    !Array.isArray(sample.gates) ||
    sample.gates.filter((g) => g.id === gate_id).length !== 1
  )
    throw Error(changed);
  if (removalProjectIssue(project, undefined, [sample_id], false)) throw Error(unsupported);

  const layers = sample.working ? [sample.original, sample.working] : [sample.original];
  for (const layer of layers) {
    if (
      !layer?.channels?.length ||
      layer.channels.length !== layer.column_bits?.length ||
      layer.column_bits.some((col) => !Array.isArray(col) || col.length !== events)
    )
      throw Error(changed);
    if (Object.keys(layer.metadata).some((k) => /^[$#]?FLOWFORGE_NATIVE_/i.test(k.trim())))
      throw Error(unsupported);
  }
  const prefix = retainedRows(engine, request);
  const retained = prefix[events];
  const gates = sample.gates.map((g) => (g.quality ? { ...g, quality: subsetQuality(g.quality, prefix) } : g));
  const metadata = layers.map((layer) => subsetMetadata(layer.metadata, prefix));

  // Compact the detached bit arrays in place. No conversion through a float,
  // CSV or comparison of raw values, even for duplicates, NaNs and signed zero.
  for (const [i, layer] of layers.entries()) {
    for (const col of layer.column_bits) {
      for (let row = 0; row < events; row++) if (prefix[row + 1] !== prefix[row]) col[prefix[row]] = col[row];
      col.length = retained;
    }
    layer.metadata = metadata[i];
  }
  sample.gates = gates;
  return { removed: events - retained, retained };
}
