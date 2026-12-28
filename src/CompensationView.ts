import { formatNumber } from "./display-number.ts";
import type { Sample } from "./types";
import { sampleIsSpectral } from "./experiment-hierarchy.ts";
import { coefficientTable, compensationInverse } from "./ordinary-inverse.ts";

export type MatrixTab = "spillover" | "inverse";

// Linked, control and independent samples all use the effective matrix.
// Never infer a saved matrix from the editor's default identity draft.
export function matrixPresence(sample: Sample) {
  if (sample.fcs_detector_spectral || sampleIsSpectral(sample)) return;
  if (sample.compensation_state) return "filled";
  return sample.compensated ? "legacy" : "empty";
}

export function openingInverse(sample: Sample, tab: MatrixTab, draft: number[][] | null) {
  if (tab !== "inverse") return null;
  switch (matrixPresence(sample)) {
    case "filled":
      return compensationInverse(sample.compensation_state!.matrix);
    case "empty":
      return compensationInverse(draft);
    case "legacy":
      // Previously compensated events without a source matrix are not an
      // identity transform. Don't offer to copy an invented inverse.
      return compensationInverse(null);
    default:
      return null;
  }
}

export interface NamedSpillover {
  // Engine order is [receiver][source]. Keep the full parameter model here,
  // since one displayed detector can stand for several different pulse pairs.
  labels: string[];
  matrix: number[][];
}

function usable({ labels, matrix }: NamedSpillover) {
  return labels.length > 0 && new Set(labels).size === labels.length &&
    labels.every(label => label?.trim()) && matrix.length === labels.length &&
    matrix.every(row => row.length === labels.length && row.every(n => Number.isFinite(n * 100)));
}

/** Match both axes by exact parameter name, never by display order or alias. */
export function spilloverComparison(draft: NamedSpillover, reference: NamedSpillover) {
  if (!usable(draft) || !usable(reference) || draft.labels.length !== reference.labels.length) return null;
  const positions = new Map(reference.labels.map((label, i) => [label, i]));
  const order = draft.labels.map(label => positions.get(label) ?? -1);
  if (order.includes(-1)) return null;
  let changed = 0;
  const rows = order.map((s, source) => order.map((t, target) => {
    const baseline = reference.matrix[t][s];
    const current = draft.matrix[target][source];
    if (baseline !== current) changed++;
    return { before: baseline * 100, difference: (current - baseline) * 100 };
  }));
  return { rows, changed };
}

export function spilloverCsv(draft: NamedSpillover) {
  if (!usable(draft)) return null;
  const rows = draft.labels.map((_, source) => draft.matrix.map(row => row[source]));
  return coefficientTable(draft.labels, rows, true, ",", "Source -> Receiver");
}

/** Place a floating preview on the side opposite the active plot.
 * At phone widths the panel can switch between the top and bottom edges.
 */
export function previewAtStart(
  plot: Pick<DOMRect, "left" | "right" | "top" | "bottom"> | undefined,
  width: number, height: number,
) {
  if (!plot) return false;
  return width <= 760
    ? plot.top + plot.bottom > height
    : plot.left + plot.right > width;
}

// Keep identical values compact. Distinguish close edits when possible within
// the width of the input. The full values, delta and CSV keep their precision.
export function comparisonDigits(cell?: {before: number; difference: number}) {
  if (!cell?.difference) return 2;
  for (const digits of [2, 3]) {
    if (formatNumber(cell.before, digits) !== formatNumber(cell.before + cell.difference, digits))
      return digits;
  }
  return 4;
}
