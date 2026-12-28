import { isLogicalGate, type Sample } from "./types.ts";
import type { MultiGateImpact } from "./bridge";

function validIds(ids: string[], known: { has: (key: string) => boolean }) {
  return Array.isArray(ids) && new Set(ids).size === ids.length && ids.every((id) => known.has(id));
}

// The engine owns the dependency closure. Never approximate it from the visible
// rows: collapsed descendants, logical operands and hidden plots still matter.
export function gateRemovalReview(
  sample: Pick<Sample, "id" | "gates" | "plots">,
  ids: string[],
  impact: MultiGateImpact,
  scope: "selection" | "logical" = "selection",
) {
  const gates = new Map(sample.gates.map((g) => [g.id, g]));
  const plots = new Map(sample.plots.map((p) => [p.id, p]));
  const selected = new Set(ids);
  if (scope === "logical") {
    const expected = sample.gates.filter(isLogicalGate);
    if (!expected.length || ids.length !== expected.length || expected.some((gate) => !selected.has(gate.id)))
      return;
  } else if (ids.length < 2) return;
  if (
    !impact ||
    !validIds(ids, gates) ||
    impact.sample_id !== sample.id ||
    impact.gate_id !== ids[0] ||
    !validIds(impact.gate_ids, selected) ||
    impact.gate_ids.length !== ids.length ||
    !validIds(impact.removed_gate_ids, gates) ||
    typeof impact.can_delete !== "boolean"
  )
    return;
  const removed = new Set(impact.removed_gate_ids);
  if (
    ids.some((id) => !removed.has(id)) ||
    !validIds(impact.dependent_logical_gate_ids, removed) ||
    !validIds(impact.protected_gate_ids, removed) ||
    !validIds(impact.affected_reference_gate_ids, removed) ||
    !validIds(impact.dependent_plot_ids, plots) ||
    !validIds(impact.affected_plot_ids, plots)
  )
    return;
  const logical = new Set(impact.dependent_logical_gate_ids);
  const protectedIds = new Set(impact.protected_gate_ids);
  const references = new Set(impact.affected_reference_gate_ids);
  const affected = [...new Set([...impact.dependent_plot_ids, ...impact.affected_plot_ids])];
  const reset = new Set(impact.dependent_plot_ids);
  const rows = [...ids, ...impact.removed_gate_ids.filter((id) => !selected.has(id))].map((id) => {
    const gate = gates.get(id)!;
    return {
      gate,
      selected: selected.has(id),
      logical: logical.has(id),
      reference: references.has(id),
      protected: protectedIds.has(id) || gate.can_delete === false,
    };
  });
  const protectedRows = rows.filter((row) => row.protected);
  // Dynamic gates follow their owning plot's population. They can remain
  // present but move to All events when the parent is removed.
  const retained = sample.gates.filter(
    (g) =>
      g.dynamic_axes &&
      g.owner_plot_id &&
      reset.has(g.owner_plot_id) &&
      !removed.has(g.id) &&
      g.parent_id != null &&
      removed.has(g.parent_id),
  );
  return {
    rows,
    protectedRows,
    retained,
    plots: affected.map((id) => ({ plot: plots.get(id)!, reset: reset.has(id) })),
    canDelete: impact.can_delete && protectedRows.length === 0,
    references: references.size,
    removed: impact.removed_gate_ids,
  };
}
