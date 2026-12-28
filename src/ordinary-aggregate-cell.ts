import { detectorCellPair, detectorCellRatio, detectorDisplayNames } from "./detector-matrix.ts";
import type { AggregateNumericEdit, OrdinaryAggregateOpening } from "./ordinary-aggregate-draft";
import type { NamedOrdinaryMatrix } from "./ordinary-specimen-types";

export type AggregateCell = {
  source: number;
  target: number;
  scope: AggregateNumericEdit["scope"];
  key: string;
  label: string;
  ratio: number;
  editable: boolean;
};

// A display row is the source. Storage is receiver-major. In detector mode
// the displayed fallback and the first writable pulse need not be the same.
// Both input methods must address the exact pair selected by the engine grid.
export function aggregateGrid(opening: OrdinaryAggregateOpening, model: NamedOrdinaryMatrix, collapsed: boolean) {
  const { parameters, matrix } = model;
  const assigned = new Set(opening.editable_parameters);
  const layout = collapsed ? opening.detector_layout : null;
  const detectors = layout?.detectors ?? [];
  const names = detectorDisplayNames(detectors);
  const labels = layout ? detectors.map(d => names.get(d.id)!) : parameters;
  const indices = new Map(parameters.map((_, i) => [i, i]));
  const owned = detectors.map(d => d.parameters.some(i => i !== null && assigned.has(parameters[i])));
  const rows = labels.map((from, s) => labels.map((to, r): AggregateCell => {
    const key = JSON.stringify([layout ? "detector" : "parameter", s, r]);
    const label = from + " → " + to;
    if (layout) {
      const source = detectors[s], target = detectors[r];
      const pair = owned[s] && owned[r] ? detectorCellPair(source, target, layout, indices) : null;
      return {
        key, label, scope: "detector", source: pair?.source ?? -1, target: pair?.target ?? -1,
        editable: !!pair, ratio: detectorCellRatio(source, target, matrix, indices),
      };
    }
    return {
      key, label, scope: "parameter", source: s, target: r, ratio: matrix[r][s],
      editable: s !== r && assigned.has(from) && assigned.has(to),
    };
  }));
  return { labels, rows };
}

// Selecting a diagonal or unassigned cell must not redirect an edit to the
// previous cell. Default to the first editable pair only on initial display.
export function aggregateSelection(rows: AggregateCell[][], key: string | null) {
  for (const row of rows) {
    const cell = row.find(c => key === null ? c.editable : c.key === key);
    if (cell) return cell.editable ? cell : undefined;
  }
}

export function aggregateSliderEnabled(cell: AggregateCell | undefined) {
  return !!cell?.editable && Number.isFinite(cell.ratio) && cell.ratio >= 0 && cell.ratio <= 8;
}
