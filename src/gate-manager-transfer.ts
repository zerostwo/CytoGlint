import { duplicateTarget, gateForRow, type GateCopy } from "./gate-transfer.ts";
import { copySelection } from "./home-clipboard.ts";
import type { Gate, PlotState, Sample } from "./types.ts";

type Transfer = { owner: PlotState; copy?: GateCopy; duplicate?: GateCopy };

// A manager row may belong to an inactive plot. Never use the chart's current
// selection as a fallback or silently drop gates from a mixed-owner selection.
export function managerTransfer(sample: Sample, gates: readonly Gate[]): Transfer | undefined {
  const [gate] = gates;
  if (!gate?.owner_plot_id) return;
  const owner = sample.plots.find(plot => plot.id === gate.owner_plot_id);
  if (!owner || gates.some(g => g.owner_plot_id !== owner.id || !sample.gates.includes(g))) return;
  if (gates.length > 1) {
    const duplicate = copySelection(owner, sample, gates.map(g => g.id));
    return duplicate ? {owner, duplicate} : undefined;
  }
  const target = duplicateTarget(owner, sample, gate.id);
  if (target.kind === "gate" || target.kind === "group")
    return {owner, copy: target.item, duplicate: target.item};
  // Copying into another plot can be valid even if the source plot's
  // current population no longer permits a duplicate in place.
  const copy = gateForRow(sample, gate);
  return copy ? {owner, copy} : undefined;
}

// Only a single selected gate name takes Ctrl+C. The toolbar, value columns,
// multi-selection and every Shift variant keep their statistics shortcuts.
export function managerShortcut(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
  singleName: boolean,
) {
  if (event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey)) return;
  if (event.key.toLowerCase() === "d") return "duplicate";
  if (singleName && event.key.toLowerCase() === "c") return "copy";
}
