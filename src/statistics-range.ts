import type { CellPoint, Selection } from "./PlotStatisticsData";

export function nextCell(
  at: CellPoint,
  key: string,
  rows: number,
  cols: number,
  jump: boolean,
  page: number,
): CellPoint | undefined {
  if (!cols || !rows) return;
  const { r, c } = at;
  switch (key) {
    case "ArrowUp":
      return { r: jump ? 0 : Math.max(0, r - 1), c };
    case "ArrowDown":
      return { r: jump ? rows - 1 : Math.min(rows - 1, r + 1), c };
    case "ArrowLeft":
      return { r, c: jump ? 0 : Math.max(0, c - 1) };
    case "ArrowRight":
      return { r, c: jump ? cols - 1 : Math.min(cols - 1, c + 1) };
    case "PageUp":
      return { r: Math.max(0, r - page), c };
    case "PageDown":
      return { r: Math.min(rows - 1, r + page), c };
    case "Home":
      return { r: jump ? 0 : r, c: 0 };
    case "End":
      return { r: jump ? rows - 1 : r, c: cols - 1 };
  }
}

export function spanRange(
  anchor: CellPoint,
  end: CellPoint,
  rows: number,
  cols: number,
  mode: "rows" | "columns" | "all" | "cells",
): Selection {
  const allRows = mode === "columns" || mode === "all";
  const allCols = mode === "rows" || mode === "all";
  return {
    anchor: { r: allRows ? 0 : anchor.r, c: allCols ? 0 : anchor.c },
    end: { r: allRows ? rows - 1 : end.r, c: allCols ? cols - 1 : end.c },
  };
}
