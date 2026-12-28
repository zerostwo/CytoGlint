import { gateMatches } from "./plot-math.ts";
import { isGeometricGate, type GeometricGate, type PlotState, type PlotView, type Sample } from "./types.ts";

// Mirror the canvas, not the sample's list of gates. The view can contain
// legacy gates without an owner and gates frozen on a different axis pair.
export function currentPlotGates(
  sample: Pick<Sample, "id" | "gates">,
  plot: PlotState,
  view?: Pick<PlotView, "id" | "sample_id" | "gates"> & { data: { available?: boolean } },
): GeometricGate[] {
  if (!plot.visible || plot.kind === "spectrum" || view?.id !== plot.id ||
      view.sample_id !== sample.id || view.data.available === false) return [];
  const matches = (g: GeometricGate) =>
    (g.owner_plot_id == null || g.owner_plot_id === plot.id) && gateMatches(g, plot.settings);
  const visible = new Set(view.gates.filter(isGeometricGate).filter(matches).map(g => g.id));
  return sample.gates.filter(isGeometricGate).filter(g => visible.has(g.id) && matches(g));
}

// The manager allows selections spanning different plots. Never silently
// apply a Home operation to just the matching subset, or fall back to the
// engine's previous single selection when a row was explicitly deselected.
export function resolvePlotSelection(
  available: GeometricGate[],
  current: string | null | undefined,
  picked?: string[],
) {
  const requested = picked ?? (current ? [current] : []);
  const selected = new Set(requested);
  const matches = available.filter(g => selected.has(g.id));
  const complete = selected.size === requested.length && matches.length === selected.size;
  const gates = complete ? matches : [];
  return {
    gates,
    ids: gates.map(g => g.id),
    marked: picked && matches.map(g => g.id),
    multi: requested.length > 1,
    canRemove: gates.length > 1 || (gates.length === 1 && gates[0].can_delete !== false),
  };
}
