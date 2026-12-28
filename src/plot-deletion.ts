import { reportGateKey, reportPlotKey } from "./report-bindings.ts";
import type { AppliedOverlay } from "./overlay-workspace";
import type { ArchivedReports } from "./report-library";
import type { ScopeArchive } from "./scope-book";
import type { PlotState, Sample, SamplePlotsImpact } from "./types";

export type PlotLinks = {
  reports?: ArchivedReports;
  scope?: ScopeArchive;
  overlay?: (sample: Sample, plot: PlotState) => AppliedOverlay | undefined;
};

// The engine owns the deletion plan. Report and overlay references live in
// the presentation layer and need explicit warning even for hidden plots.
export function describePlotDeletion(samples: Sample[], plan: SamplePlotsImpact, links: PlotLinks) {
  const sample = samples.find(s => s.id === plan.sample_id);
  const ids = new Set(plan.plot_ids);
  const removed = new Set([...plan.owned_gate_ids, ...plan.dependent_logical_gate_ids,
    ...plan.legacy_descendant_gate_ids]);
  if (!sample || !ids.size || ids.size !== plan.plot_ids.length || ids.size !== sample.plots.length ||
      sample.plots.some(p => !ids.has(p.id)) || plan.protected_plot_ids.some(id => !ids.has(id))) return;
  const plots = [...sample.plots].sort((a,b) => a.order - b.order);
  const gates = sample.gates.filter(g => removed.has(g.id));
  if (gates.length !== removed.size) return;
  const blocked = new Set(plan.protected_plot_ids);
  for (const plot of plots) if (plot.can_delete === false) blocked.add(plot.id);
  const plotRefs = new Set(plots.map(p => reportPlotKey(sample.id, p.id)));
  const gateRefs = new Set(gates.map(g => reportGateKey(sample.id, g.id, g.parent_id)));
  const layouts = [...(links.reports?.items ?? []), ...(links.scope?.manual?.items ?? [])];
  let references = 0;
  for (const doc of layouts) {
    for (const page of doc.layout.pages) {
      for (const item of page) {
        if ((item.ownerId ?? doc.id) !== sample.id) continue;
        if ((item.kind === "plot" || item.kind === "plotStats") && plotRefs.has(item.text)) references++;
        if (item.kind === "gates" && item.gateRows?.some(id => gateRefs.has(id))) references++;
      }
    }
  }
  let overlays = 0;
  // An all-events projection can be redrawn without any source plot. A
  // specific gate or an explicitly selected variant requires its original ID.
  const lost = new Set(gates.map(g => JSON.stringify([sample.id, g.id])));
  for (const p of plots) lost.add(JSON.stringify([sample.id, p.population_gate_id, p.id]));
  if (links.overlay) for (const s of samples) {
    if (s.id === sample.id) continue;
    for (const p of s.plots) {
      if (links.overlay(s, p)?.layers.some(row => lost.has(row.id))) overlays++;
    }
  }
  return { sample, plots, gates, blocked, references, overlays, plotNames: new Map(plots.map(p => [p.id,p.name])) };
}
