import type { GridPoint } from "./batch-grid.ts";
import { nextCell } from "./statistics-range.ts";

export const batchPageSize = 250;
export type BatchCursor = { anchor: GridPoint; end: GridPoint };

export function navigateBatch(
  current: BatchCursor | undefined,
  page: number,
  rows: number,
  columns: number,
  key: string,
  ctrl: boolean,
  shift: boolean,
  step: number,
): BatchCursor | undefined {
  if (!rows || !columns) return;
  const first = page * batchPageSize;
  const active = current?.end;
  const r = active && Math.floor(active.row / batchPageSize) === page ? active.row : first;
  const c = Math.max(0, active?.column ?? 0);
  if ((ctrl && key.toLowerCase() === "a") || (key === " " && ctrl && shift)) {
    return {
      anchor: { row: 0, column: 0, kind: "cells" },
      end: { row: rows - 1, column: columns - 1, kind: "cells" },
    };
  }
  const span = key === " " && (ctrl || shift);
  // Extending a header selection must keep its type. In particular a normal
  // cell rectangle never becomes a removable row selection by pressing End.
  const kind = span ? (ctrl ? "columns" : "rows") : shift && active ? active.kind : "cells";
  const origin: GridPoint = { row: r, column: c, kind };
  const anchor = (shift || span) && current?.anchor.kind === kind ? current.anchor : origin;
  if (span) return { anchor, end: origin };
  const next = nextCell({ r, c }, key, rows, columns, ctrl, step);
  if (!next) return;
  const end: GridPoint = { row: next.r, column: next.c, kind };
  return { anchor: shift ? anchor : end, end };
}

export function batchEdge(p: number, low: number, high: number) {
  const band = Math.min(24, (high - low) / 4);
  if (band <= 0) return 0;
  return Math.max(
    -1,
    Math.min(1, p < low + band ? (p - low - band) / band : p > high - band ? (p - high + band) / band : 0),
  );
}
