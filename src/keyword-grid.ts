import type { LocalNotes } from "./sample-details";
import { checkKey, maxKeys, maxValue } from "./sample-annotations.ts";
import { delimited } from "./batch-data.ts";

export type Cell = { row: number; col: number };
export type Rect = { top: number; left: number; bottom: number; right: number };
type Draft = Map<string, LocalNotes>;
export type Statistics = {
  start: number;
  values: Map<string, Record<string, string>>;
  pending: boolean;
};
export type Grid = { ids: string[]; columns: string[]; draft: Draft; statistics?: Statistics };
type Clip = { values: string[][]; columns?: string[]; statistic?: boolean };

export function bounds(a: Cell, b: Cell = a): Rect {
  return {
    top: Math.min(a.row, b.row),
    bottom: Math.max(a.row, b.row),
    left: Math.min(a.col, b.col),
    right: Math.max(a.col, b.col),
  };
}
export function contains(box: Rect | undefined, p: Cell) {
  return !!box && box.top <= p.row && p.row <= box.bottom && box.left <= p.col && p.col <= box.right;
}
export function workingColumns(ids: string[], draft: Draft) {
  // Filling a missing value in an earlier sample must not reorder columns
  // or remount the active editor in the middle of typing.
  return [...new Set(ids.flatMap((id) => Object.keys(draft.get(id)?.keywords ?? {})))].sort();
}
// A working field and a linked statistic can share a label on disjoint
// samples. Use the column's position and the row's own binding, never a label
// lookup across both namespaces.
export function statisticColumns(ids: string[], draft: Draft) {
  return [...new Set(ids.flatMap((id) => Object.keys(draft.get(id)?.statistics ?? {})))].sort();
}
export function statisticValue(draft: Draft, stats: Statistics, id: string, name: string) {
  if (stats.pending || !Object.hasOwn(draft.get(id)?.statistics ?? {}, name)) return null;
  const value = stats.values.get(id)?.[name];
  return value?.trim() && Number.isFinite(Number(value)) ? Number(value) : null;
}
export function gridValue({ ids, columns, draft, statistics }: Grid, p: Cell) {
  if (statistics && p.col >= statistics.start) {
    const value = statisticValue(draft, statistics, ids[p.row], columns[p.col]);
    return value === null ? "" : String(value);
  }
  const values = draft.get(ids[p.row])?.keywords;
  return values && Object.hasOwn(values, columns[p.col]) ? values[columns[p.col]] : "";
}
export function copyCells(grid: Grid, box: Rect) {
  const columns = grid.columns.slice(box.left, box.right + 1);
  const values = grid.ids
    .slice(box.top, box.bottom + 1)
    .map((_, i) => columns.map((_, j) => gridValue(grid, { row: box.top + i, col: box.left + j })));
  const start = grid.statistics?.start ?? grid.columns.length;
  const statistic = box.right >= start;
  const cells = statistic ? values.map(row => row.map((v, j) =>
    j + box.left >= start ? (v === "" ? null : Number(v)) : v,
  )) : values;
  return { columns, values, text: delimited(cells, "\t").slice(0, -2), ...(statistic && { statistic }) };
}
export function readCells(text: string, previous?: ReturnType<typeof copyCells>): Clip {
  const plain = text.replace(/\r\n?/g, "\n");
  if (previous && previous.text.replace(/\r\n?/g, "\n") === plain) return previous;
  if (!plain || plain.length > 8_000_000) throw Error("value");
  return {
    values: plain
      .replace(/\n$/, "")
      .split("\n")
      .map((line) => line.split("\t")),
  };
}

// A single destination anchors a block. An explicitly selected range must
// fit the whole block or repeat one source row down matching columns.
export function pasteCells({ ids, columns, draft, statistics }: Grid, target: Rect, clip: Clip) {
  const width = clip.values[0]?.length;
  const rows = clip.values.length;
  const { left, top } = target;
  const anchor = target.right === left && target.bottom === top;
  const right = anchor ? left + width - 1 : target.right;
  const bottom = anchor ? top + rows - 1 : target.bottom;
  if (
    !width ||
    top < 0 ||
    left < 0 ||
    right >= columns.length ||
    bottom >= ids.length ||
    width !== right - left + 1 ||
    (rows !== 1 && rows !== bottom - top + 1) ||
    clip.values.some((row) => row.length !== width)
  )
    throw Error("size");
  if (clip.statistic || (statistics && right >= statistics.start)) throw Error("statistic");
  if (
    clip.columns &&
    (clip.columns.length !== width || clip.columns.some((name, j) => name !== columns[left + j]))
  )
    throw Error("columns");
  const next = new Map(draft);
  for (let i = top; i <= bottom; i++) {
    const id = ids[i],
      original = draft.get(id);
    if (!original) throw Error("scope");
    const keywords = { ...original.keywords };
    clip.values[(i - top) % rows].forEach((value, j) => {
      const key = columns[left + j];
      if (value.length > maxValue || value.includes("\0")) throw Error("value");
      if (!value && !Object.hasOwn(keywords, key)) return;
      if (
        checkKey(key, Object.keys(keywords), key) !== key ||
        Object.keys(original.statistics ?? {}).some((k) => k.toUpperCase() === key.toUpperCase())
      )
        throw Error("conflict");
      keywords[key] = value;
    });
    if (Object.keys(keywords).length + Object.keys(original.statistics ?? {}).length > maxKeys)
      throw Error("limit");
    next.set(id, { ...original, keywords });
  }
  return { next, box: { top, left, right, bottom } };
}
