import type { PlotView, Sample } from "./types";

// The engine stores visibility for every loaded sample. Opening one branch of
// the tree must not expose every other sample that has a visible plot.
type Windows = ReadonlyMap<string, "sample" | ReadonlySet<string>>;
export type PlotWindows = "current" | "all" | Windows;
export type WindowAction =
  | { type: "open"; ids: string[]; plot: string }
  | { type: "owner"; id: string; plot: string }
  | { type: "close"; ids: string[] };

export function updateWindows(current: PlotWindows, active: string | undefined, action: WindowAction): PlotWindows {
  if (current === "all") return current;
  const next = new Map(current === "current" ? [] : current);
  if (action.type === "close") {
    for (const id of action.ids) next.delete(id);
  } else {
    // Keep the displayed sample when another one is opened. Gate → Open
    // requests the owning plot instead of all its siblings.
    if (active && !next.has(active)) next.set(active, "sample");
    if (action.type === "open") {
      for (const id of action.ids) next.set(id, "sample");
    } else {
      const prior = next.get(action.id);
      if (prior !== "sample") next.set(action.id, new Set([...(prior ?? []), action.plot]));
    }
  }
  return !next.size || (next.size === 1 && active && next.get(active) === "sample") ? "current" : next;
}

export function includesWindow(
  mode: PlotWindows, view: Pick<PlotView,"id"|"sample_id">, active?: string, activePlot?: string,
) {
  if (mode === "all") return true;
  const local = view.sample_id === active;
  if (mode === "current") return local;
  const plots = mode.get(view.sample_id);
  if (!plots) return local;
  return plots === "sample" || plots.has(view.id) || (local && view.id === activePlot);
}

// Navigation follows the actual grid order. Check both identities and the
// live visibility flag, as activating a minimized plot would reopen it.
export function windowList(samples: readonly Sample[], views: readonly PlotView[]) {
  const byPlot = new Map(samples.flatMap(s => s.plots.filter(p => p.visible)
    .map(p => [p.id, {sample: s, plot: p}] as const)));
  return views.flatMap(view => {
    const item = byPlot.get(view.id);
    return item && item.sample.id === view.sample_id ? [item] : [];
  });
}
