import { runSummary, reportFormat, reportItem, sheetSize, type ReportLayout, type ReportItem } from "./report-layout.ts";
import { spilloverSources, spilloverItems } from "./report-spillover.ts";
import { reportView } from "./report-batch.ts";
import { reportPlotKey } from "./report-bindings.ts";
import { populations } from "./PlotStatisticsData.ts";
import {
  choosePlots,
  layoutRows,
  parseReportSelection,
  selectedGates,
  type ReportSelection,
} from "./report-selection.ts";
import { fileTablePages, readFileTable, type FileTable, type PreparedTable } from "./file-table.ts";
import { parseReportPlotOptions, type ReportPlotOptions } from "./report-plot-options.ts";
import type { Workspace, Sample } from "./types";

import type { AuditColumn, AuditRow } from "./file-audit";
import { readAuditColumns } from "./file-audit.ts";
import { auditPages } from "./audit-table.ts";

export type ScopeOptions = {
  audit?: AuditColumn[];
  landscape: boolean;
  perRow: number;
  pageBreak: boolean;
  plots: boolean;
  stats: boolean;
  gates: boolean;
  matrix: boolean;
  autoMatrix?: boolean;
  gains: boolean;
  acquisition: boolean;
  runInfo?: boolean;
  signatureInfo?: boolean;
  templateInfo?: boolean;
  plateInfo?: boolean;
  flatGates?: boolean;
  header: string;
  footer: string;
  selection?: ReportSelection;
  appearance?: ReportPlotOptions;
  statTable?: FileTable;
};
export const autoRules: ScopeOptions = {
  landscape: false,
  perRow: 2,
  pageBreak: true,
  plots: true,
  stats: true,
  gates: true,
  matrix: false,
  gains: false,
  acquisition: false,
  header: "{reportTitle}   ·   {sampleCount}",
  footer: "CytoGlint   ·   {page} / {pages}",
};

export function readRules(input: unknown): ScopeOptions | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  const value = input as Record<string, unknown>;
  const parsed = { ...autoRules };
  const flags = ["autoMatrix", "runInfo", "signatureInfo", "templateInfo", "plateInfo", "flatGates"] as const;
  if (Object.keys(value).some(k => !Object.hasOwn(parsed, k) &&
      !["selection", "appearance", "statTable", "audit", ...flags].includes(k)))
    return;
  for (const key of Object.keys(parsed) as (keyof Omit<ScopeOptions, "selection" | "appearance" | typeof flags[number] | "statTable" | "audit">)[]) {
    if (!Object.hasOwn(value, key)) return;
    const v = value[key];
    if (key === "perRow") {
      if (typeof v !== "number" || ![1, 2, 3, 4].includes(v)) return;
      parsed[key] = v;
    } else if (key === "header" || key === "footer") {
      if (typeof v !== "string" || v.length > 300) return;
      parsed[key] = v;
    } else {
      if (typeof v !== "boolean") return;
      parsed[key] = v;
    }
  }
  for (const key of flags) {
    if (value[key] === undefined) continue;
    if (typeof value[key] !== "boolean") return;
    if (value[key]) parsed[key] = true;
  }
  if (value.audit !== undefined) {
    const columns=readAuditColumns(value.audit);
    if (!columns) return;
    parsed.audit=columns;
  }
  if (value.statTable !== undefined) {
    const parsedTable = readFileTable(value.statTable);
    if (!parsedTable) return;
    parsed.statTable = parsedTable;
  }
  if (value.selection !== undefined) {
    const selection = parseReportSelection(value.selection);
    if (!selection) return;
    parsed.selection = selection;
  }
  if (value.appearance !== undefined) {
    const appearance = parseReportPlotOptions(value.appearance);
    if (!appearance) return;
    parsed.appearance = appearance;
  }
  return parsed;
}

// Preserve sample order on a specimen. At file level, break between specimens
// without treating two unassigned tubes as the same specimen.
function grouped(w: Workspace, samples: Sample[], file: boolean) {
  if (!file) return samples.map((s) => [s]);
  const used = new Set<string>();
  const byId = new Map(samples.map((s) => [s.id, s]));
  const groups: Sample[][] = [];
  for (const node of w.experiment_hierarchy?.nodes ?? []) {
    if (node.kind !== "specimen") continue;
    const group: Sample[] = [];
    for (const id of node.sample_ids) {
      const sample = byId.get(id);
      if (sample && !used.has(id)) {
        group.push(sample);
        used.add(id);
      }
    }
    if (group.length) groups.push(group);
  }
  return [...groups, ...samples.filter((s) => !used.has(s.id)).map((s) => [s])];
}

// Automatic layouts contain only dynamic references. Retain the owner on
// every item, even captions on a continuation page or two samples on one page.
export function scopeLayout(w: Workspace, samples: Sample[], file: boolean, o: ScopeOptions, prepared?: PreparedTable, audit?: readonly AuditRow[]) {
  const sheet = sheetSize(o.landscape);
  const width = sheet.w - 48,
    bottom = sheet.h - 48;
  const pages: ReportItem[][] = [[]];
  let y = 50;
  const newPage = () => {
    if (pages.at(-1)!.length) {
      pages.push([]);
      y = 50;
    }
  };
  let noData = 0,
    noMatrix = 0,
    noGains = 0;
  let noAutoMatrix = 0;
  if (file && o.autoMatrix) {
    const summary = spilloverSources(w, samples);
    noAutoMatrix = summary.missing;
    for (const source of summary.sources) {
      for (const calculated of source.edited ? [false,true] : [false]) {
        for (const item of spilloverItems(source,calculated,o.landscape)) {
          if (y + item.h > bottom) newPage();
          pages.at(-1)!.push({...item,y});
          y += item.h + 8;
        }
      }
    }
  }
  const info = [
    ...(o.runInfo ? [runSummary] : []),
    ...(o.acquisition ? [{
      text: o.runInfo ? "{file}   ·   {operator}" : "{file}   ·   {runTime}   ·   {operator}   ·   {cytometer}",
      h: 34,
    }] : []),
    ...(o.signatureInfo ? [{ text: "{signatureInfo}", h: 56 }] : []),
    ...(o.templateInfo ? [{ text: "{templateInfo}", h: 34 }] : []),
    ...(o.plateInfo ? [{ text: "{plateInfo}", h: 52 }] : []),
  ];
  const infoHeight = info.reduce((height, row) => height + row.h + 5, 0);
  for (const group of grouped(w, samples, file)) {
    if (o.pageBreak) newPage();
    for (const s of group) {
      const add = (kind: ReportItem["kind"], props: Partial<ReportItem>) =>
        pages.at(-1)!.push(reportItem(kind, { x: 24, y, w: width, ownerId: s.id, ...props }));
      const caption = () => {
        const text =
          file &&
          w.experiment_hierarchy?.nodes.some((n) => n.kind === "specimen" && n.sample_ids.includes(s.id))
            ? "{specimen}   /   {sample}   ·   {events}"
            : "{sample}   ·   {events}";
        add("text", { text, bold: true, h: 27, size: 14 });
        y += 31;
      };
      let started = false;
      const room = (h: number) => {
        if (y + h + (started ? 0 : 31) > bottom) {
          newPage();
          started = false;
        }
        if (!started) {
          caption();
          started = true;
        }
      };
      const m = s.compensation_state;
      const matrixSize =
        o.matrix &&
        m?.method === "compensation" &&
        m.channels.length === m.matrix.length &&
        m.matrix.every((row) => row.length === m.channels.length)
          ? m.channels.length
          : 0;
      const gain = s.native_acquisition?.channel_gains;
      const gainSize = o.gains && gain?.status === "decoded" ? Object.keys(gain.value).length : 0;
      const gates = selectedGates(s, o.selection);
      const find = o.selection && choosePlots(s, o.selection);
      const tables = [o.gates ? gates.length : 0, matrixSize, gainSize];
      const tableHeight = tables.reduce((h, n) => h + (n ? 52 + n * 20 : 0), 0);
      const plots = o.plots
        ? s.plots
            .filter((p) => p.visible)
            .flatMap((plot) => {
              const text = reportPlotKey(s.id, plot.id);
              if (find && !find(text)) return [];
              const view = reportView(w, s, plot);
              if (!view) {
                noData++;
                return [];
              }
              return [{ text, plot, rows: populations([{ sample: s, plot, view }]).length }];
            })
        : [];
      const plan = layoutRows(plots, width, o.perRow, o.stats, o.selection);
      const { tileWidth } = plan;
      const rows = plan.rows.map((r) => ({
        ...r,
        desired: Math.min(tileWidth + 18, bottom - 90 - r.extra),
        trailing: r.bands.slice(1).reduce((sum, b) => sum + b.h, 0),
      }));
      // A filtered-out tube should not consume a page just for the caption.
      if ((o.selection || (file && (o.statTable || o.autoMatrix || o.audit))) && !plots.length && !infoHeight && !tableHeight) {
        if (o.matrix) noMatrix++;
        if (o.gains) noGains++;
        continue;
      }
      // If a tube fits on one fresh page, avoid stranding just its gate
      // count or matrix on the next page below the repeated caption.
      const total =
        31 +
        infoHeight +
        tableHeight +
        rows.reduce((h, r) => h + r.desired + r.extra + r.trailing + 8, 0);
      if (y > 50 && total <= bottom - 50 && y + total > bottom) newPage();
      if (infoHeight) {
        // Keep the source line with its first content block.
        room(
          infoHeight +
            (o.selection
              ? rows.length
                ? Math.min(rows[0].desired, 215) + rows[0].extra
                : Math.min(tableHeight, 74)
              : o.plots && s.plots.some((p) => p.visible)
                ? o.stats
                  ? 450
                  : 250
                : Math.min(tableHeight, 74)),
        );
        for (const row of info) {
          add("text", { ...row, size: 12 });
          y += row.h + 5;
        }
      }
      for (const [index, { row, extra, desired, bands, trailing }] of rows.entries()) {
        const remaining = () => bottom - y - (started ? 0 : 31) - extra;
        if (remaining() < Math.min(desired, Math.max(200, Math.floor(desired * 0.62)))) room(desired + extra);
        // Shrink the LAST row only if the remaining tables can follow at
        // readable size. A busy matrix gets its own continuation page.
        const last = index === rows.length - 1;
        const reserve =
          last &&
          remaining() - tableHeight - trailing - 8 >=
            Math.min(desired, Math.max(220, Math.floor(desired * 0.5)))
            ? tableHeight + trailing + 8
            : 0;
        const h = Math.min(desired, remaining() - reserve);
        room(h + extra);
        row.forEach(({ text }, j) => {
          const x = 24 + j * (tileWidth + 10);
          add("plot", { x, text, w: tileWidth, h });
          const cell = bands[0]?.cells.find((c) => c.index === j);
          if (cell) {
            const { index: _, ...props } = cell;
            add("plotStats", { x, ...props, y: y + h, w: tileWidth, h: extra, size: 11 });
          }
        });
        y += h + extra;
        for (const band of bands.slice(1)) {
          room(band.h);
          for (const { index, ...props } of band.cells) {
            const x = 24 + index * (tileWidth + 10);
            add("plotStats", { x, ...props, w: tileWidth, h: band.h, size: 11 });
          }
          y += band.h;
        }
        y += 8;
      }
      const table = (kind: "gates" | "matrix" | "gains", n: number) => {
        for (let start = 0; start < n;) {
          room(64);
          const limit = Math.min(n - start, Math.floor((bottom - y - 44) / 20), 1000);
          const h = 44 + limit * 20;
          add(kind, {
            h,
            start,
            limit,
            size: 12,
            ...(kind === "gates" && start + limit === n && !o.selection?.gatePaths
              ? { followGates: true }
              : {}),
            ...(kind === "gates" && o.flatGates ? { flatGates: true } : {}),
            ...(kind === "gates" ? gates.page(start, limit) : {}),
          });
          y += h + 8;
          start += limit;
        }
      };
      if (o.gates) table("gates", gates.length);
      if (o.matrix) {
        if (matrixSize) table("matrix", matrixSize);
        else noMatrix++;
      }
      if (o.gains) {
        if (gainSize) table("gains", gainSize);
        else noGains++;
      }
      if (!started) room(0);
      y += 6;
    }
  }
  if (file && o.statTable && prepared && samples.length) {
    if (!pages.at(-1)!.length) pages.pop();
    pages.push(...fileTablePages(prepared, o.statTable, o.landscape, samples[0].id));
  }
  if (file && o.audit && audit?.length) {
    if (!pages.at(-1)!.length) pages.pop();
    pages.push(...auditPages(audit,o.audit,o.landscape));
  }
  if (pages.length > 1 && !pages.at(-1)!.length) pages.pop();
  const doc: ReportLayout = {
    format: reportFormat,
    header: o.header,
    footer: o.footer,
    landscape: o.landscape,
    pages,
  };
  return { doc, noData, noMatrix, noGains, noAutoMatrix };
}
