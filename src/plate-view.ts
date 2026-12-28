import type { Sample, ExperimentNode } from "./types";
import { formats, type Layout } from "./heat-map.ts";

export type PlateType = Layout | "rack24" | "rack24v" | "rack40" | "rack40v";
export type PlateLabel = (en: string, zh: string) => string;

// Loaded rows require a valid active sample. A plan can also start with
// blank rows alone, including blanks that have not been assigned a well.
export function hasPlateTarget(active: boolean, loaded: number, planned: boolean) {
  return active || (loaded === 0 && planned);
}

export type Direction = "horizontal" | "vertical";
export const plateTypes: PlateType[] = [6, 12, 24, 48, 96, 384, "rack24", "rack24v", "rack40", "rack40v"];
export function dimensions(type: PlateType) {
  return typeof type === "number"
    ? formats[type]
    : ({ rack24: [4, 6], rack24v: [6, 4], rack40: [5, 8], rack40v: [8, 5] } as const)[type];
}
export function typeLabel(type: PlateType, l: PlateLabel) {
  const [r, c] = dimensions(type);
  const shape = r + "×" + c;
  return typeof type === "number" ? type + l(" wells", " 孔") : l("Rack ", "管架 ") + r * c + " · " + shape;
}
export function wellNames(type: PlateType, direction: Direction = "horizontal") {
  const [rows, cols] = dimensions(type);
  return Array.from({ length: rows * cols }, (_, i) => {
    const r = direction === "vertical" ? i % rows : Math.floor(i / cols);
    const c = direction === "vertical" ? Math.floor(i / rows) : i % cols;
    return String.fromCharCode(65 + r) + (1 + c);
  });
}
export const wells96 = wellNames(96);
export function defaultType(samples: Sample[], plate: string): PlateType {
  return samples.some((s) => s.location?.plate === plate && !wells96.includes(s.location.well)) ? 384 : 96;
}
export function canonicalWell(input: string, type: PlateType) {
  const value = input
    .trim()
    .toUpperCase()
    .replace(/^([A-P])0([1-9])$/, "$1$2");
  return wellNames(type).includes(value) ? value : undefined;
}
export function validPlate(name: string) {
  return (
    !!name.trim() && new TextEncoder().encode(name.trim()).length <= 160 && !/[\x00-\x1F\x7F-\x9F]/.test(name)
  );
}
export function region(
  a: string,
  b: string,
  rectangle: boolean,
  type: PlateType = 96,
  direction: Direction = "horizontal",
) {
  const wells = wellNames(type, direction);
  const i = wells.indexOf(a),
    j = wells.indexOf(b);
  if (i < 0 || j < 0) return [];
  if (!rectangle) return wells.slice(Math.min(i, j), Math.max(i, j) + 1);
  const x = Number(a.slice(1)),
    y = Number(b.slice(1));
  return wells.filter(
    (w) =>
      w[0] >= (a[0] < b[0] ? a[0] : b[0]) &&
      w[0] <= (a[0] < b[0] ? b[0] : a[0]) &&
      Number(w.slice(1)) >= Math.min(x, y) &&
      Number(w.slice(1)) <= Math.max(x, y),
  );
}
export function plateWells(samples: Sample[], plate?: string, type: PlateType = 96) {
  const map = new Map<string, Sample[]>(),
    valid = new Set(wellNames(type));
  for (const s of samples) {
    if (!s.location || s.location.plate !== plate || !valid.has(s.location.well)) continue;
    const w = s.location.well;
    map.set(w, [...(map.get(w) ?? []), s]);
  }
  return map;
}
// The offline work list enumerates tubes in plate order, including hidden
// tubes in a shared well. Changing the displayed tube must not reorder the list.
export function plateListOrder(valid: string[], wells: ReadonlyMap<string, Sample[]>) {
  const sequence = new Map<string, number>();
  for (const well of valid)
    for (const sample of wells.get(well) ?? []) sequence.set(sample.id, sequence.size + 1);
  return sequence;
}
export function specimenNumbers(nodes: ExperimentNode[]) {
  const numbers = new Map<string, { number: number; node: ExperimentNode }>();
  const ordered: ExperimentNode[] = [];
  const seen = new Set<string>();
  const children = new Map<string | null, ExperimentNode[]>();
  for (const node of nodes) {
    const siblings = children.get(node.parent_id);
    if (siblings) siblings.push(node);
    else children.set(node.parent_id, [node]);
  }
  function visit(parent: string | null) {
    for (const node of children.get(parent) ?? []) {
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      if (node.kind === "specimen") ordered.push(node);
      else visit(node.id);
    }
  }
  visit(null);
  ordered.forEach((node, index) =>
    node.sample_ids.forEach((id) => numbers.set(id, { number: index + 1, node })),
  );
  // Empty specimens still occupy a position in the experiment tree.
  return Object.assign(numbers, { ordered });
}
export function displaySample(list: Sample[], choice: string | undefined, activeId: string | null) {
  return list.find((s) => s.id === choice) ?? list.find((s) => s.id === activeId) ?? list[0];
}
export function metricValue(list: Sample[], gate: string, metric: string) {
  if (list.length !== 1) return null;
  if (metric === "events") return list[0].events;
  const matches = list[0].gates.filter((g) => g.name === gate);
  if (matches.length !== 1 || matches[0].available === false) return null;
  const g = matches[0];
  return metric === "count" ? g.count : metric === "parent" ? g.percent_parent : g.percent_total;
}
