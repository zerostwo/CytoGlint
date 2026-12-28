import { fieldsForPlot, type HiddenStatistics, type Source } from "./PlotStatisticsData.ts";
import { gainTitle, postGainFactor } from "./gain-indicator.ts";
import { tableKey, type TableLayout } from "./style-archive.ts";
import type { PlotState, Sample } from "./types";

export type Layout = TableLayout & { hidden?: HiddenStatistics };
type Layouts = Map<string, Layout>;

// The base plot can be hidden or on a different detector index from a visible
// layer. Match the cells by using each rendered layer's mapped channel index.
export function layerGains(sources: Source[], axis: "x" | "y", zh: boolean) {
  return sources.flatMap(({ sample, plot, layer }) => {
    const gain = postGainFactor(sample, plot.settings[axis]);
    return gain ? [gainTitle(gain, zh, "#" + layer + " · " + sample.name)!] : [];
  });
}

export function statisticsTargets(sample: Sample) {
  return sample.plots.filter((plot) => plot.kind !== "spectrum");
}

// The menu is modal. Keep one reversible column change until the next edit or
// dismissal. An intervening edit or workspace restore supersedes the snapshot.
export function columnChange(
  before: Layouts,
  sample: Sample,
  fields: string[],
  source: PlotState,
  layers: boolean,
) {
  const changes = new Map<string, { previous?: Layout; applied: Layout }>();
  const origin = tableKey(sample.id, source.id, layers);
  for (const p of statisticsTargets(sample)) {
    const selected = p.kind === "histogram" ? fieldsForPlot(fields, p) : fields;
    for (const overlay of [false, true]) {
      const id = tableKey(sample.id, p.id, overlay);
      const previous = before.get(id);
      const hidden = id === origin ? previous?.hidden : undefined;
      // Do not reset the source selection or re-run matching tables.
      if (previous && previous.hidden === hidden && previous.fields.length === selected.length &&
          previous.fields.every((field, i) => field === selected[i])) continue;
      changes.set(id, { previous, applied: { open: previous?.open ?? false, fields: selected, hidden } });
    }
  }
  if (!changes.size) return;
  return {
    apply(current: Layouts) {
      const next = new Map(current);
      for (const [key, { previous, applied }] of changes)
        if (current.get(key) === previous) next.set(key, applied);
      return next;
    },
    undo(current: Layouts) {
      const next = new Map(current);
      for (const [key, { previous, applied }] of changes) {
        if (current.get(key) !== applied) continue;
        if (previous) next.set(key, previous);
        else next.delete(key);
      }
      return next;
    },
  };
}
