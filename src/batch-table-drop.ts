import type { BatchSource } from "./batch-data";
import { fitPlotMime } from "./batch-fit-plot-drag.ts";
import type { ViewIndex } from "./fit-views";
import { itemMime, itemTypes, readDrop, type SourceItem } from "./batch-grid.ts";
import { droppedHeatGate, heatGateTypes, heatGateMime } from "./batch-heat.ts";

// The tree writes both its reorder marker and the more specific sample markers.
// Only a branch with no sample marker should resolve through the hierarchy.
const treeItem = "application/x-flow-tree-order";
const single = "application/x-flow-sample";
const multiple = "application/x-flow-samples";
const workspaceGates = heatGateTypes.filter((mime) => mime !== heatGateMime && mime !== itemMime);

const fitMime = "application/x-flow-fit";

export function acceptsTableDrop(types: readonly string[], saved: boolean, fitting = false) {
  if (types.includes(fitMime) || types.includes(fitPlotMime)) return fitting && !saved;
  return (
    types.includes(itemMime) ||
    workspaceGates.some((mime) => types.includes(mime)) ||
    (!saved && (types.includes(treeItem) || itemTypes.some((mime) => types.includes(mime))))
  );
}

export function tableGateItem(items: SourceItem[], name?: string) {
  return name ? items.find((i) => "gate" in i && i.gate === name) : undefined;
}

export type FitPlotSources = {
  samples: readonly { id: string; plots: readonly { id: string; name: string }[] }[];
  views: ViewIndex;
};

// The plot title, not the name of the underlying fit, identifies related plots.
// A same-name ordinary histogram or a stale binding must never contribute a row.
function plotItem(raw: string, source: BatchSource, items: SourceItem[], hosts?: FitPlotSources): SourceItem | undefined {
  if (!hosts || source.saved || raw.length > 4096) return;
  let key: unknown;
  try { key = JSON.parse(raw); } catch { return; }
  if (!Array.isArray(key) || key.length !== 3 || key.some(v => typeof v !== "string" || !v)) return;
  const [owner, plot, link] = key;
  const live = new Map(source.samples.map(s => [s.id, s]));
  const samples = new Map(hosts.samples.map(s => [s.id, s]));
  if (live.size !== source.samples.length || samples.size !== hosts.samples.length) return;
  const bindings = Array.from(hosts.views.values()).flatMap(v => {
    const p = samples.get(v.sample)?.plots.find(p => p.id === v.plot);
    const fits = live.get(v.sample)?.fits?.filter(f => f.id === v.record.id && f.linkId === v.link);
    if (!p?.name || fits?.length !== 1 || v.record.linkId !== v.link || v.record.input.sample_id !== v.sample)
      return [];
    return [{ sample:v.sample, plot:v.plot, link:v.link, title:p.name, fit:fits[0] }];
  });
  const donor = bindings.find(v => v.sample === owner && v.plot === plot && v.link === link);
  if (!donor) return;
  const item = items.find(i => "fit" in i && i.fit === donor.fit.name && i.mode === donor.fit.mode);
  if (!item || !("fit" in item)) return;
  const records = new Map([[owner, donor.fit.id]]);
  for (const v of bindings) {
    if (v.sample === owner || v.title !== donor.title || v.fit.mode !== donor.fit.mode) continue;
    // Distinct same-title fits in one peer cannot identify a single result.
    if (records.has(v.sample) && records.get(v.sample) !== v.fit.id) return;
    records.set(v.sample, v.fit.id);
  }
  return { ...item, name:donor.title, records };
}

// Resolve identifiers only. Counts, populations and group membership are always
// taken from the current table source. Never trust statistics from a drag.
export function tableDropItem(
  get: (mime: string) => string,
  source: BatchSource,
  items: SourceItem[],
  hosts?: FitPlotSources,
): SourceItem | undefined {
  const rawPlot = get(fitPlotMime);
  if (rawPlot) return plotItem(rawPlot, source, items, hosts);
  const rawFit = get(fitMime);
  if (rawFit) {
    if (source.saved || rawFit.length > 4096) return;
    try {
      const key: unknown = JSON.parse(rawFit);
      if (!Array.isArray(key) || key.length !== 3 || typeof key[0] !== "string" || typeof key[1] !== "string")
        return;
      const donors = source.samples.filter(s => s.id === key[0]);
      const records = donors.length === 1 ? donors[0].fits?.filter(f => f.id === key[1]) : undefined;
      if (records?.length !== 1 || (records[0].linkId ?? null) !== key[2]) return;
      const fit = records[0];
      // Resolve only within the current analysis type. No results arrive over the drag.
      return items.find(i => "fit" in i && i.fit === fit.name && i.mode === fit.mode);
    } catch {
      return;
    }
  }
  if (get(itemMime)) return readDrop(get, source, items);
  if (workspaceGates.some((mime) => get(mime))) {
    return tableGateItem(items, droppedHeatGate(source, get));
  }
  if (source.saved) return;
  if (get(multiple)) {
    // Tree drags carry the pressed sample as well as all the marked samples.
    // Reject stale selections as a whole instead of silently adding one row.
    const item = readDrop((k) => (k === multiple ? get(k) : ""), source, items);
    return item && "samples" in item && (!get(single) || item.samples.includes(get(single)))
      ? item
      : undefined;
  }
  if (get(single)) return readDrop(get, source, items);
  const node = get(treeItem);
  if (node) return items.find((i) => "samples" in i && i.id === "node:" + node);
}
