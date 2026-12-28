import { basicMetrics, channelMetrics, preset, rankName } from "./PlotStatisticsData.ts";
import { reportGateKey, reportPlotKey } from "./report-bindings.ts";
import {
  automaticLayout,
  startSamplePage,
  reportFormat,
  reportItem,
  sheetSize,
  type ReportItem,
  type ReportLayout,
} from "./report-layout.ts";
import type { Sample, PlotState } from "./types";

// Absent = follow the report/plot defaults. An empty list means none.
// Concrete plots are local to the project; name/path rules can be reused.
export type ReportSelection = {
  plots?: string[];
  plotNames?: string[];
  plotColumns?: string[];
  gateColumns?: string[];
  gatePaths?: string[];
};
export const gateColumnNames = {
  gate: ["Gate", "门"],
  parent: ["Parent", "父群"],
  count: ["Count", "事件数"],
  percentParent: ["% parent", "占父群"],
  percentTotal: ["% total", "占总数"],
} as const;
export const standardPlotColumns = ["gate", "count", "parent", "x.mean", "y.mean"] as const;
export const plotColumnNames = new Map<string, readonly [string, string]>([
  ["gate", ["Gate", "门"]],
  ...Object.entries(basicMetrics),
]);
for (const axis of ["X", "Y"]) {
  for (const [metric, labels] of Object.entries(channelMetrics))
    plotColumnNames.set(axis.toLowerCase() + "." + metric, [axis + " " + labels[0], axis + " " + labels[1]]);
  for (const p of preset) {
    const name = axis + " " + rankName(p).toUpperCase();
    plotColumnNames.set(axis.toLowerCase() + "." + rankName(p), [name, name]);
  }
}
const checks: Record<keyof ReportSelection, (v: string) => boolean> = {
  plots: (v) => tuple(v, true),
  plotNames: (v) => v.length <= 1024,
  plotColumns: (v) => plotColumnNames.has(v) || v === "unit",
  gateColumns: (v) => Object.hasOwn(gateColumnNames, v),
  gatePaths: (v) => tuple(v, false),
};
function tuple(v: string, pair: boolean): boolean {
  try {
    const parts = JSON.parse(v);
    return (
      Array.isArray(parts) &&
      (pair ? parts.length === 2 : parts.length > 0) &&
      parts.every((x) => typeof x === "string" && x.trim() && x.length <= 1024) &&
      JSON.stringify(parts) === v
    );
  } catch {
    return false;
  }
}
export function parseReportSelection(v: unknown): ReportSelection | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return;
  const out: ReportSelection = {};
  const keys = Object.keys(v) as (keyof ReportSelection)[];
  if (!keys.length || keys.some((k) => !Object.hasOwn(checks, k))) return;
  for (const key of keys) {
    const items = (v as Record<string, unknown>)[key];
    if (
      !Array.isArray(items) ||
      items.length > 10000 ||
      new Set(items).size !== items.length ||
      Array.from(items).some((i) => typeof i !== "string" || !i.trim() || i.length > 8192 || !checks[key](i))
    )
      return;
    out[key] = items.slice();
  }
  if (out.plots && out.plotNames) return;
  if (out.plotColumns?.includes("absolute") !== out.plotColumns?.includes("unit")) return;
  return out;
}

// Each path must resolve at every level. Do not choose the first duplicate,
// descend through ambiguous siblings or let a missing parent turn into a root.
export function reportGatePaths(sample: Sample) {
  const ids = new Map<string, Sample["gates"][number] | null>();
  const seen = new Set<string>(),
    duplicates = new Set<string>();
  const sibling = (g: Sample["gates"][number]) => JSON.stringify([g.parent_id, g.name]);
  for (const g of sample.gates) {
    ids.set(g.id, ids.has(g.id) ? null : g);
    const k = sibling(g);
    if (seen.has(k)) duplicates.add(k);
    seen.add(k);
  }
  return sample.gates.map((g) => {
    const path: string[] = [],
      visited = new Set<string>();
    let id: string | null = g.id;
    while (id !== null) {
      const gate = ids.get(id);
      if (!gate || visited.has(id) || !gate.name?.trim() || duplicates.has(sibling(gate))) return;
      visited.add(id);
      path.push(gate.name);
      id = gate.parent_id;
    }
    const key = JSON.stringify(path.reverse());
    if (key.length <= 8192) return key;
  });
}
export function selectedGates(sample: Sample, selection?: ReportSelection, count = sample.gates.length) {
  const columns = selection?.gateColumns;
  const paths = selection?.gatePaths && new Set(selection.gatePaths);
  const keys =
    paths && count
      ? reportGatePaths(sample).flatMap((path, i) => {
          if (!path || !paths.has(path)) return [];
          const gate = sample.gates[i];
          return [reportGateKey(sample.id, gate.id, gate.parent_id)];
        })
      : undefined;
  const length = columns && !columns.length ? 0 : (keys?.length ?? count);
  return {
    length,
    // Keep each explicit slice local to the page. In particular don't create
    // an unbounded gateRows array on every page of a very large project.
    page: (start: number, limit: number): Partial<ReportItem> => ({
      ...(columns ? { columns } : {}),
      ...(keys ? { gateRows: keys.slice(start, start + limit), start: 0 } : {}),
    }),
  };
}

export function choosePlots(sample: Sample, selection?: ReportSelection) {
  const selected = selection?.plots && new Set(selection.plots);
  const names = selection?.plotNames && new Set(selection.plotNames);
  const byKey = new Map<string, PlotState | undefined>();
  for (const plot of sample.plots) {
    const key = reportPlotKey(sample.id, plot.id);
    byKey.set(key, byKey.has(key) ? undefined : plot);
  }
  return (key: string) => {
    const plot = byKey.get(key);
    if (
      !plot?.visible ||
      plot.kind === "spectrum" ||
      (selected && !selected.has(key)) ||
      (names && !names.has(plot.name))
    )
      return;
    return plot;
  };
}

function columnWidth(columns: readonly string[]) {
  // Keep the standard five columns under a two-up portrait plot. Wider
  // selections (e.g. absolute counts with units) retain their full width.
  return columns.length === standardPlotColumns.length && standardPlotColumns.every(id => columns.includes(id))
    ? 70 : 83;
}
// Wide selections repeat the selected gate label. Keep counts with their units.
function columnGroups(plot: PlotState, columns: string[] | undefined, width: number) {
  if (!columns) return [undefined];
  const max = Math.max(3, Math.floor(width / columnWidth(columns)));
  const ids = new Set(columns);
  const prefix = ids.has("gate") ? ["gate"] : [];
  const groups: string[][] = [];
  let group = prefix.slice();
  for (const key of plotColumnNames.keys()) {
    if (key === "gate" || !ids.has(key) || (plot.kind === "histogram" && key.startsWith("y."))) continue;
    const next = key === "absolute" ? ["absolute", "unit"] : [key];
    if (group.length + next.length > max) {
      groups.push(group);
      group = prefix.slice();
    }
    group.push(...next);
  }
  if (group.length) groups.push(group);
  return groups;
}
type PlotEntry = { plot: PlotState; text: string; rows: number };
type BandCell = { index: number; text: string; start: number; limit: number; columns?: string[] };
export function layoutRows(
  entries: PlotEntry[],
  width: number,
  perRow: number,
  stats: boolean,
  selection?: ReportSelection,
) {
  const columns = stats && selection?.plotColumns;
  const minWidth = columns && columns.length ? Math.max(160, columns.length * columnWidth(columns)) : 0;
  const count = selection
    ? Math.min(perRow, Math.max(1, entries.length), Math.max(1, Math.floor((width + 10) / (minWidth + 10))))
    : perRow;
  const tileWidth = Math.floor((width - 10 * (count - 1)) / count);
  const rows = Array.from({ length: Math.ceil(entries.length / count) }, (_, i) => {
    const row = entries.slice(i * count, (i + 1) * count);
    const bands: { cells: BandCell[]; h: number }[] = [];
    if (stats)
      row.forEach((p, index) => {
        let band = 0;
        const total = Math.max(1, p.rows);
        // Preserve the exact previous layout (including the uncapped last
        // table) if the user has not configured any selection rules.
        const step = selection ? 10 : total;
        for (const cols of columnGroups(p.plot, selection?.plotColumns, tileWidth)) {
          for (let start = 0; start < total; start += step) {
            const n = Math.min(step, total - start);
            const line = (bands[band++] ??= { cells: [], h: 0 });
            line.h = Math.max(line.h, Math.min(236, 46 + n * 18));
            line.cells.push({
              index,
              text: p.text,
              start,
              limit: !selection ? 1000 : n,
              ...(cols ? { columns: cols } : {}),
            });
          }
        }
      });
    return { row, bands, extra: bands[0]?.h ?? 0 };
  });
  return { rows, tileWidth };
}

// Single-tube automatic reports use the same projections and table bands.
// With no selection preserve the legacy function down to pagination and keys.
export function selectedAutomaticLayout(
  sample: Sample,
  selection: ReportSelection | undefined,
  ...args: Parameters<typeof automaticLayout>
): ReportLayout {
  if (!selection) return automaticLayout(...args);
  const [refs, gateCount, perRow, landscape = false, analytics] = args;
  const sheet = sheetSize(landscape),
    width = sheet.w - 48;
  const find = choosePlots(sample, selection);
  const entries = refs.flatMap((text) => {
    const plot = find(text);
    return plot ? [{ text, plot, rows: analytics?.plots?.get(text) ?? 0 }] : [];
  });
  const { rows, tileWidth } = layoutRows(
    entries,
    width,
    Math.max(1, Math.min(4, Math.round(perRow))),
    !!analytics?.plots,
    selection,
  );
  const pages: ReportItem[][] = [[]];
  const start = startSamplePage(pages[0], width, analytics?.runInfo);
  let y = start;
  function room(h: number) {
    if (y + h > sheet.h - 46) {
      pages.push([]);
      y = 54;
    }
  }
  const x = (i: number) => 24 + i * (tileWidth + 10);
  for (const { row, bands, extra } of rows) {
    const h = Math.min(tileWidth + 24, sheet.h - 110 - extra - (y === start ? start - 54 : 0));
    room(h + extra);
    row.forEach(({ text }, i) =>
      pages.at(-1)!.push(reportItem("plot", { text, x: x(i), y, w: tileWidth, h })),
    );
    y += h;
    for (const band of bands) {
      room(band.h);
      for (const { index, ...cell } of band.cells)
        pages
          .at(-1)!
          .push(reportItem("plotStats", { ...cell, x: x(index), y, w: tileWidth, h: band.h, size: 11 }));
      y += band.h;
    }
    y += 12;
  }
  for (const text of analytics?.fits ?? []) {
    room(368);
    pages.at(-1)!.push(reportItem("fit", { text, x: 24, y, w: width, h: 368, size: 12 }));
    y += 380;
  }
  const gates = selectedGates(sample, selection, gateCount);
  for (let start = 0; start < gates.length;) {
    room(88);
    const limit = Math.min(gates.length - start, Math.floor((sheet.h - y - 92) / 21));
    const h = 44 + limit * 21;
    pages
      .at(-1)!
      .push(
        reportItem("gates", {
          start,
          limit,
          x: 24,
          y,
          w: width,
          h,
          size: 12,
          ...(!selection.gatePaths && start + limit === gates.length ? { followGates: true } : {}),
          ...gates.page(start, limit),
        }),
      );
    y += h + 12;
    start += limit;
  }
  return {
    format: reportFormat,
    landscape,
    header: "{sample}   ·   {location}",
    footer: "CytoGlint   ·   {page} / {pages}",
    pages,
  };
}

// Work only with the eligible rows supplied by the report, never a row
// number in the sorted or filtered list. A name can match multiple plots.
export function reportNamePreview<Row extends { key: string; name?: string }>(
  rows: Row[], selection: ReportSelection,
) {
  const source = selection.plots;
  if (!source?.length || selection.plotNames) return;
  const selected = new Set(source);
  if (selected.size !== source.length) return;
  const names = new Set<string>(), seen = new Set<string>();
  for (const { key, name } of rows) {
    if (seen.has(key)) return;
    seen.add(key);
    if (!selected.has(key)) continue;
    if (!name?.trim() || name.length > 1024) return;
    names.add(name);
  }
  if (source.some(key => !seen.has(key))) return;
  const { plots: _, ...rest } = selection;
  const next = { ...rest, plotNames: [...names] };
  if (!parseReportSelection(next)) return;
  const matches = rows.filter(r => r.name && names.has(r.name));
  return { selected, matches, next };
}

// A repeated specimen name can represent unrelated branches. Unassigned
// or multiply claimed tubes remain selectable as separate samples.
export function reportPlotBranches<Row extends { sampleId?: string }>(
  rows: Row[], nodes: { kind: string; id: string; name: string; sample_ids: string[] }[],
) {
  type Owner = { id: string; name: string };
  const owners = new Map<string, Owner | undefined>();
  const branches = new Map<string | undefined, {
    specimen?: Owner; rows: Row[]; tubes: Map<string, Row[]>;
  }>();
  for (const node of nodes) {
    if (node.kind !== "specimen") continue;
    for (const id of node.sample_ids) owners.set(id, owners.has(id) ? undefined : node);
  }
  for (const row of rows) {
    if (!row.sampleId) continue;
    const specimen = owners.get(row.sampleId);
    let branch = branches.get(specimen?.id);
    if (!branch) {
      branch = { specimen, rows: [], tubes: new Map() };
      branches.set(specimen?.id, branch);
    }
    const children = branch.tubes.get(row.sampleId) ?? [];
    children.push(row);
    branch.tubes.set(row.sampleId, children);
    branch.rows.push(row);
  }
  return [...branches.values()];
}
