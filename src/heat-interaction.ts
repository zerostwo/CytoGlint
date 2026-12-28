import { delimited } from "./batch-data.ts";
import { heatMatrix } from "./batch-heat.ts";

// Keep the spreadsheet blocks in display order, each with the original
// statistic number, well headings and unrounded numeric values.
export function heatStatisticsText(
  grid: Parameters<typeof heatMatrix>[0],
  blocks: { series: Parameters<typeof heatMatrix>[1]; heading: string }[],
) {
  return blocks.map(({ series, heading }) => delimited(heatMatrix(grid, series, heading), "\t")).join("\r\n");
}

// One tab stop enters the map. Within the grid, Page Up / Down changes
// statistic while keeping the well. Hidden panels retain their numbering.
export function heatStep(
  key: string,
  rows: number,
  columns: number,
  panels: number[],
  panel: number | undefined,
  well: number,
) {
  if (!panels.length || !rows || !columns) return;
  const position = panel === undefined ? -1 : panels.indexOf(panel);
  let statistic = Math.max(position, 0);
  const current = position >= 0 && well >= 0 && well < rows * columns;
  let row = current ? Math.floor(well / columns) : 0;
  let column = current ? well % columns : 0;
  switch (key) {
    case "ArrowLeft": column--; break;
    case "ArrowRight": if (current) column++; break;
    case "ArrowUp": row--; break;
    case "ArrowDown": if (current) row++; break;
    case "Home": column = 0; break;
    case "End": column = columns - 1; break;
    case "PageDown": if (current) statistic++; break;
    case "PageUp": statistic--; break;
    default: return;
  }
  const limit = (n: number, size: number) => Math.min(size - 1, Math.max(0, n));
  return {
    panel: panels[limit(statistic, panels.length)],
    well: limit(row, rows) * columns + limit(column, columns),
  };
}
