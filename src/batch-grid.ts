import { batchMetadataFields } from "./batch-metadata.ts";
import { annotationColumn } from "./annotation-fields.ts";
import {
  delimited,
  gateNames,
  type BatchSource,
  type Cell,
  type Column,
  type Label,
  type Mode,
  type Row,
} from "./batch-data.ts";
import type { Alias } from "./batch-extras";
import type { ExperimentNode } from "./types";
import { fieldId, type ChannelField } from "./batch-statistics.ts";

export type GridKind = "rows" | "columns" | "cells";
export interface GridSelection {
  kind: GridKind;
  rows: Set<string>;
  columns: Set<string>;
}
export type GridPoint = { kind: GridKind; row: number; column: number };
function range(values: string[], first: number, last: number, previous: Set<string> | undefined, extend: boolean) {
  const result = new Set(previous);
  // Ctrl toggles a block. Ctrl+Shift extends the range from its anchor,
  // which normally is already selected and must not invert the entire range.
  const add = extend || !previous?.has(values[first]);
  for (let i = Math.max(0, Math.min(first, last)); i <= Math.max(first, last) && i < values.length; i++) {
    if (add) result.add(values[i]);
    else result.delete(values[i]);
  }
  return result;
}
export function selectRange(
  rows: string[],
  columns: string[],
  a: GridPoint,
  b: GridPoint,
  previous?: GridSelection,
  extend = false,
): GridSelection {
  const base = previous?.kind === a.kind ? previous : undefined;
  return {
    kind: a.kind,
    rows:
      a.kind === "columns"
        ? new Set(rows)
        : range(rows, a.row, b.row, a.kind === "rows" ? base?.rows : undefined, extend),
    columns:
      a.kind === "rows"
        ? new Set(columns)
        : range(columns, a.column, b.column, a.kind === "columns" ? base?.columns : undefined, extend),
  };
}
// Clipboard and selected-cell CSV use the same visible order and raw values.
// The checked-row export has its own source and summary columns.
export function gridText(
  rows: Row[],
  columns: Column[],
  selection: GridSelection,
  headers: boolean,
  delimiter: "\t" | "," = "\t",
) {
  const picked = columns.filter((c) => selection.columns.has(c.id));
  const data: Cell[][] = rows
    .filter((r) => selection.rows.has(r.id))
    .map((r) => picked.map((c) => r.cells[c.id]));
  if (!picked.length || !data.length) return;
  if (headers) data.unshift(picked.map((c) => c.name));
  return delimited(data, delimiter);
}

type FitItem = { fit: string; mode?: "cycle" | "proliferation"; records?: ReadonlyMap<string, string> };
export type SourceItem = { id: string; name: string; section: string } & (
  { samples: string[] } | { gate: string } | FitItem
);
export function sourceItems(source: BatchSource, nodes: ExperimentNode[], mode: Mode, l: Label) {
  const items: SourceItem[] = [];
  const sampleIds = new Set(source.samples.map((s) => s.id));
  const collect = (n: ExperimentNode, seen = new Set<string>()): string[] => {
    if (seen.has(n.id)) return [];
    seen.add(n.id);
    return [...n.sample_ids, ...nodes.filter((c) => c.parent_id === n.id).flatMap((c) => collect(c, seen))];
  };
  for (const n of nodes) {
    const samples = [...new Set(collect(n))].filter((id) => sampleIds.has(id));
    if (samples.length)
      items.push({
        id: "node:" + n.id,
        name: n.name,
        section: n.kind === "group" ? l("Groups", "分组") : l("Specimens", "标本"),
        samples,
      });
  }
  for (const s of source.samples)
    items.push({
      id: "sample:" + s.id,
      name: [s.name, s.well, s.id].filter(Boolean).join(" · "),
      section: l("Samples", "样本"),
      samples: [s.id],
    });
  if (mode === "cycle" || mode === "proliferation") {
    const names = new Set(
      source.samples.flatMap((s) => s.fits?.filter((f) => f.mode === mode).map((f) => f.name) ?? []),
    );
    for (const name of names) items.push({ id: "fit:" + name, name, section: l("Fits", "拟合"), fit: name, mode });
  } else {
    for (const name of gateNames(source.samples))
      items.push({ id: "gate:" + name, name, section: l("Gates", "门"), gate: name });
  }
  return items;
}
// All drop payloads resolve to current source items. Never deserialize rows, formulas or measurements.
export const itemMime = "application/x-flow-batch-item";
export const itemTypes = [
  itemMime,
  "application/x-flow-sample",
  "application/x-flow-samples",
  "application/x-flow-gate",
];
export function readDrop(get: (key: string) => string, source: BatchSource, items: SourceItem[]) {
  const internal = get(itemMime);
  if (internal) return items.find((i) => i.id === internal);
  if (source.saved) return;
  const gate = get(itemTypes[3]);
  if (gate) {
    const matches = source.samples.flatMap((s) => s.populations.filter((p) => p.id === gate));
    return matches.length === 1 ? items.find((i) => "gate" in i && i.gate === matches[0].name) : undefined;
  }
  const single = get(itemTypes[1]);
  try {
    const ids: unknown = single ? [single] : JSON.parse(get(itemTypes[2]));
    if (!Array.isArray(ids) || !ids.length || !ids.every((id) => source.samples.some((s) => s.id === id)))
      return;
    return { samples: ids as string[], id: "", name: "", section: "" };
  } catch {
    return;
  }
}
function fitMatches(r: Row, target: FitItem) {
  if (!target.records) return r.cells.fitName === target.fit;
  const id = target.records.get(r.sample.id);
  return id !== undefined && r.cells.fitId === id;
}
export function matchingRows(rows: Row[], item: SourceItem, mode?: Mode) {
  if ("gate" in item) return rows.filter((r) => mode === "gates"
    ? r.sample.populations.some(p => p.name === item.gate)
    : r.gate?.name === item.gate);
  if ("fit" in item) return rows.filter((r) => fitMatches(r, item));
  const samples = new Set(item.samples);
  return rows.filter((r) => (r.members ?? [r.sample]).some((s) => samples.has(s.id)));
}
// A series-filtered fit table has temporary "missing" rows for samples
// without this series. When a named fit requires a wider scope, carry over
// existing rows by ID, without adding unrelated fits or stale placeholder IDs.
export function includeNamedFits(
  rows: Row[], all: Row[], name: string | FitItem, removed: ReadonlySet<string>, excluded: ReadonlySet<string>,
) {
  const current = new Set(rows.map((r) => r.id));
  const target = typeof name === "string" ? { fit:name } : name;
  const matches = all.filter((r) => fitMatches(r, target));
  if (!matches.some((r) => !current.has(r.id))) return;
  const unchecked = new Set(rows.filter((r) => r.fitStatus === "missing" && excluded.has(r.id))
    .map((r) => r.sample.id));
  return {
    matches,
    hidden: new Set(all.filter((r) => !current.has(r.id) || removed.has(r.id)).map((r) => r.id)),
    excluded: new Set(all.filter((r) => excluded.has(r.id) || unchecked.has(r.sample.id)).map((r) => r.id)),
  };
}

export function nextField(field: ChannelField, used: Set<string>) {
  let copy = field,
    n = 2;
  while (used.has(fieldId(copy))) copy = { ...field, copy: n++ };
  used.add(fieldId(copy));
  return copy;
}
export function fieldCombinations(
  gates: string[],
  metrics: ChannelField["metric"][],
  channels: string[],
  available: (gate: string) => string[],
  specimen: boolean,
  limit: number,
) {
  const fields: ChannelField[] = [];
  // Stain index is symmetric: one column per shared channel for the pair.
  // Which gate is negative is determined independently for each sample.
  const compare = metrics.includes("stainIndex") && gates.length === 2 &&
    gates[0] && gates[1] && gates[0] !== gates[1] ? new Set(available(gates[1])) : undefined;
  for (const gate of gates) {
    const options = new Set(available(gate));
    for (const metric of metrics) {
      if (metric === "stainIndex") {
        if (compare && gate === gates[0]) {
          for (const parameter of channels) {
            if (!options.has(parameter) || !compare.has(parameter)) continue;
            fields.push({ gate, otherGate: gates[1], parameter, metric, ...(specimen ? { sampleName: "" } : {}) });
            if (fields.length > limit) return fields;
          }
        }
        continue;
      }
      const plain = ["count", "parent", "grandparent", "total", "absolute"].includes(metric);
      for (const parameter of plain ? [""] : channels.filter((c) => options.has(c))) {
        fields.push({ gate, parameter, metric, ...(specimen ? { sampleName: "" } : {}) });
        if (fields.length > limit) return fields;
      }
    }
  }
  return fields;
}

// User-authored names can be sensitive. Defaults only live in the current project
// session. Bind known metadata columns by ID, never by localized display labels.
const builtInMetadata = new Set([
  "sample",
  "id",
  "group",
  "specimenId",
  "specimenTime",
  "plate",
  "well",
  ...batchMetadataFields.map(([id]) => id),
  "gate",
  "gateId",
]);
export const metadataColumn = (id: string) => builtInMetadata.has(id) || annotationColumn(id);
type Preferences = { aliases: Alias[]; visible: string[] };
const preferences = new WeakMap<object, Map<string, Preferences>>();
export function columnPrefs(session: object, source: BatchSource, mode: Mode) {
  const key = JSON.stringify([mode, source.saved, source.id, source.samples.map((s) => s.id)]);
  const saved = preferences.get(session);
  return {
    value: saved?.get(key),
    save: (aliases: Alias[], visible: string[]) => {
      const map = saved ?? new Map<string, Preferences>();
      map.set(key, {
        aliases: aliases.filter((a) => metadataColumn(a.id)),
        visible: visible.filter((id) => metadataColumn(id)),
      });
      preferences.set(session, map);
    },
    remove: () => saved?.delete(key),
  };
}

// Keep the selected columns in table order, including Ctrl-click selections.
// A drop over another member of the selection is a no-op.
export function moveGridColumns(
  ids: string[], selected: ReadonlySet<string>, from: number, to: number,
) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 ||
      from >= ids.length || to >= ids.length || from === to) return ids;
  const moving = selected.has(ids[from]) ? selected : new Set([ids[from]]);
  if (moving.has(ids[to])) return ids;
  const rest = ids.filter(id => !moving.has(id));
  const at = rest.indexOf(ids[to]) + (to > from ? 1 : 0);
  rest.splice(at, 0, ...ids.filter(id => moving.has(id)));
  return rest;
}

// Shown order is authoritative. Weave the hidden columns back into their
// previous slots so Hide → Show does not send an identity column to the end.
export function gridColumnOrder(all: string[], shown: string[], previous: string[]) {
  const current = new Set(all), visible = new Set(shown);
  const order = [...new Set([...previous.filter(id => current.has(id)), ...all])];
  let i = 0;
  return order.map(id => visible.has(id) ? shown[i++] : id);
}
