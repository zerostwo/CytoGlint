import { isGeometricGate, isLogicalGate, type Sample, type Workspace } from "./types.ts";
import type { BlankRow } from "./plate-plans";
export type { BlankRow } from "./plate-plans";
export type BlankAction = {
  kind: "duplicate" | "new" | "load" | "edit" | "remove" | "import" | "pasteEvents" | "pasteAnalysis";
  node?: string;
  id?: string;
  source?: string;
  sources?: string[];
  plot?: string;
  // Only the Work List passes a commit handler for its current insertion point.
  workImport?: { destination?: import("./work-list").Destination | null; insert: (added: BlankRow[]) => void };
  follow?: import("./plate-plans").NextSettings;
};
export type BlankTree = {
  rows: BlankRow[];
  layout?: import("./work-list").WorkLayout;
  setPositions?: (next: BlankRow[], layout?: import("./work-list").WorkLayout) => void;
  open: (action: BlankAction) => void;
  session: object;
  copyExperiment?: () => void;
  exportExperiment?: (scope: import("./experiment-copy").TemplateScope) => void;
  fromTemplate?: () => void;
  removeBranches?: (roots: string[]) => void;
  remove?: (ids: string[], action: "sample" | "events") => void;
  advance?: (inherit:boolean) => void;
};

export function canCopyEvents(s: Sample, workspace: Workspace) {
  const owner = workspace.experiment_hierarchy?.nodes.find(
    (n) => n.kind === "specimen" && n.sample_ids.includes(s.id),
  );
  return (
    !!owner &&
    !owner.control &&
    s.events > 0 &&
    !s.spectral_control &&
    !s.ordinary_control &&
    !s.compensation_control &&
    !s.compensation_source_id &&
    !s.ordinary_source &&
    !s.auto_compensation &&
    !s.reference_spectra &&
    !s.control_gate_groups?.length &&
    !s.fcs_only_unmixed &&
    !s.fcs_detector_spectral &&
    !s.plots.some((p) => p.kind === "spectrum") &&
    (!s.compensation_state || s.compensation_state.method === "compensation")
  );
}

// Duplicating a tube creates a pending template, never another event dataset.
// Empty analyses have no template to export but may still carry custom fields.
export function canDuplicateSample(s: Sample, workspace: Workspace) {
  if (!canCopyEvents(s, workspace)) return false;
  if (!s.plots.length) return !s.gates.length && !s.post_gain;
  return s.gates.every(gate =>
    isLogicalGate(gate) || (isGeometricGate(gate) && gate.dynamic_axes !== false && !!gate.owner_plot_id)
  );
}
