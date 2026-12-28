import type { BiVariateAxis, BiVariateDraft } from "./bivariate-compensation";
import {
  detectorCellKey, detectorCellPair, detectorCellRatio, detectorDisplayNames,
  type DetectorMatrixLayout,
} from "./detector-matrix.ts";

export const gridParameterKey = (source: number, target: number) => "parameter:" + source + ":" + target;

export type SpilloverCell = {
  key: string;
  label: string;
  source: number;
  target: number;
  value: number;
};

// The table shows source rows, while the draft stores source columns.
// Resolve the displayed ratio and writable pair separately for grouped detectors.
export function gridSpillover(
  draft: Pick<BiVariateDraft, "editable" | "spectral">,
  matrix: number[][],
  axes: BiVariateAxis[],
  layout: DetectorMatrixLayout | null,
  indices: ReadonlyMap<number, number>,
  selected: string | null,
): SpilloverCell | undefined {
  if (draft.spectral) return;
  const editable = (target: number, source: number) =>
    source !== target && !!draft.editable[target]?.[source] && Number.isFinite(matrix[target]?.[source]);
  let first: SpilloverCell | undefined;
  if (layout) {
    const names = detectorDisplayNames(layout.detectors);
    for (const from of layout.detectors) for (const to of layout.detectors) {
      const key = detectorCellKey(from, to);
      if (first && selected !== key) continue;
      const pair = detectorCellPair(from, to, layout, indices, editable);
      if (!pair) continue;
      const label = names.get(from.id) + " → " + names.get(to.id);
      const value = detectorCellRatio(from, to, matrix, indices) * 100;
      const cell = { key, label, value, source: pair.source, target: pair.target };
      if (!selected || selected === key) return cell;
      first ??= cell;
    }
  } else {
    for (const from of axes) for (const to of axes) {
      const source = from.matrix_index, target = to.matrix_index;
      if (source == null || target == null || from.visible === false || to.visible === false || !editable(target, source)) continue;
      const key = gridParameterKey(from.index, to.index);
      if (first && selected !== key) continue;
      const label = from.name + " → " + to.name;
      const cell = { key, label, source, target, value: matrix[target][source] * 100 };
      if (!selected || selected === key) return cell;
      first ??= cell;
    }
  }
  return first;
}
