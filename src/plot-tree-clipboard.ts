import type { Sample } from "./types";

// A single-plot template fixes its active plot and normalizes visibility,
// including that of supporting plots (workbench/templates.rs, single).
// Whole analyses and sample bundles retain both window properties.
export function analysisSignature(s: Sample, plotId?: string) {
  const plots = plotId
    ? s.plots.map(p => ({ ...p, visible: p.id === plotId }))
    : s.plots;
  return JSON.stringify([
    s.id, s.sourceName ?? s.name, s.events, s.channels, s.post_gain,
    plotId ?? s.active_plot_id, plots, s.gates,
  ]);
}
