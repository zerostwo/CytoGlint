import { hasSampleMatrix } from "./report-spillover.ts";
import { reportItem, sheetSize, type ReportLayout } from "./report-layout.ts";
import type { ReportSource } from "./report-assets";
import type { Sample, Workspace } from "./types";
import { reportGateKey, reportPlotKey } from "./report-bindings.ts";
import { reportView } from "./report-batch.ts";

export type ReportInsert =
  | { kind: "plot" | "plotStats" | "plotWithStats"; sampleId: string; plotId: string }
  | { kind: "matrix" | "gains"; sampleId: string }
  | { kind: "gates"; sampleId: string; gateId?: string };

export const insertMime = "application/x-flowforge-report-insert";

// Only sources already captured by this editor may be inserted. In particular,
// the full workspace supplied to a single-tube report includes other reports.
export type InsertOwner = {
  source: ReportSource;
  plots: ReportSource["plots"];
  tables: ("matrix" | "gains")[];
  gates: { id: string; label: string; keys: string[] }[];
};
export function reportInsertSources(
  w: Workspace,
  byId: ReadonlyMap<string, ReportSource | undefined>,
  sampleOnly?: string,
) {
  const result = new Map<string, InsertOwner>();
  const owners = unique(w.samples);
  for (const s of w.samples) {
    if (s.id.startsWith("@unavailable:") || (sampleOnly !== undefined && s.id !== sampleOnly)) continue;
    const source = byId.get(s.id);
    if (!source || source.sample !== s || owners.get(s.id) !== s) continue;
    const ids = unique(s.plots);
    const gates = unique(s.gates);
    const ancestry = (id: string) => {
      const keys: string[] = [],
        names: string[] = [],
        seen = new Set<string>();
      let next: string | null = id;
      while (next !== null) {
        const g: Sample["gates"][number] | undefined = gates.get(next);
        if (!g || seen.has(next) || g.available === false) return;
        seen.add(next);
        keys.push(reportGateKey(s.id, g.id, g.parent_id));
        names.push(g.name);
        next = g.parent_id;
      }
      return { id, label: names.reverse().join(" › "), keys: keys.reverse() };
    };
    const plots = source.plots.filter((p) => {
      const plot = p.source.plot;
      if (
        !p.url ||
        p.source.sample !== s ||
        ids.get(plot.id) !== plot ||
        p.key !== reportPlotKey(s.id, plot.id) ||
        source.plots.filter((q) => q.key === p.key).length !== 1 ||
        (plot.population_gate_id !== null && !ancestry(plot.population_gate_id))
      )
        return false;
      const view = reportView(w, s, plot);
      return !!view && p.source.view === view;
    });
    const rows = s.gates.flatMap((g) => ancestry(g.id) ?? []);
    const tables = sampleDataTables(s);
    if (plots.length || rows.length || tables.length) result.set(s.id, { source, plots, gates: rows, tables });
  }
  return result;
}

function unique<T extends { id: string }>(rows: T[]) {
  const byId = new Map<string, T | undefined>();
  for (const row of rows) byId.set(row.id, byId.has(row.id) ? undefined : row);
  return byId;
}

export function insertBinding(
  sources: ReadonlyMap<string, InsertOwner>,
  request: ReportInsert,
  stats: boolean,
): { source: ReportSource; text: string; label: string; gateRows?: string[] } | undefined {
  const owner = sources.get(request.sampleId);
  if (!owner) return;
  const { source, gates, plots } = owner;
  if (request.kind === "matrix" || request.kind === "gains") {
    if (!owner.tables.includes(request.kind) || !sampleDataTables(source.sample).includes(request.kind)) return;
    return { source, text: "", label: "" };
  }
  if (request.kind === "gates") {
    if (!gates.length) return;
    if (request.gateId === undefined) {
      // An unavailable gate still occupies its own labelled row with dashes.
      // Never let duplicate IDs turn a partial table into a different binding.
      if (unique(source.sample.gates).size !== source.sample.gates.length) return;
      return { source, text: "", label: "" };
    }
    const row = gates.find((g) => g.id === request.gateId);
    if (!row || row.keys.length > 1000) return;
    return { source, text: "", label: row.label, gateRows: row.keys };
  }
  if (request.kind !== "plot" && !((request.kind === "plotStats" || request.kind === "plotWithStats") && stats)) return;
  const key = reportPlotKey(request.sampleId, request.plotId);
  const plot = plots.find((p) => p.key === key);
  if (plot) return { source, text: key, label: plot.label };
}

export function insertKey(item: ReportInsert) {
  return JSON.stringify([item.sampleId, item.kind, "plotId" in item ? item.plotId : item.kind === "gates" ? item.gateId : null]);
}

// Both objects use the same display key and have independent editor handles.
// Plan the whole insertion before committing so a full page cannot leave an
// orphaned plot or a partially inserted table. Only the last band follows new gates.
export function placePlotPair(
  doc: ReportLayout, page: number, text: string, ownerId: string | undefined,
  count: number, fields: number, point?: { x: number; y: number },
) {
  const items = doc.pages[page];
  if (!items || !Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(fields) || fields < 1) return;
  const sheet = sheetSize(doc.landscape);
  const w = Math.min(sheet.w - 48, Math.max(350, fields * 76));
  const ph = 336;
  const first = Math.min(count, Math.floor((sheet.h - 110 - ph - 46) / 18));
  const continuation = Math.floor((sheet.h - 110 - 46) / 18);
  const h = ph + 46 + first * 18;
  let position: { x: number; y: number } | undefined;
  if (point) {
    if (items.length > 118) return;
    position = {
      x: Math.max(12, Math.min(Math.round(point.x), sheet.w - w - 12)),
      y: Math.max(46, Math.min(Math.round(point.y), sheet.h - h - 46)),
    };
  } else if (items.length <= 118) {
    // Test edges of existing frames so two equally wide pairs fit side-by-side.
    const xs = [24, ...items.map(r => r.x + r.w + 6)].sort((a,b) => a-b);
    const ys = [54, ...items.map(r => r.y + r.h + 6)].sort((a,b) => a-b);
    seek: for (const y of ys) for (const x of xs) {
      if (x + w > sheet.w - 12 || y + h > sheet.h - 46) continue;
      if (items.some(r => x < r.x+r.w+4 && x+w+4 > r.x && y < r.y+r.h+4 && y+h+4 > r.y)) continue;
      position = { x, y };
      break seek;
    }
  }
  const startPage = page + Number(!position);
  if (doc.pages.length + Number(!position) + Math.ceil((count-first)/continuation) > 200) return;
  const binding = { text, ...(ownerId !== undefined ? { ownerId } : {}) };
  const { x, y } = position ?? { x: 24, y: 54 };
  const plot = reportItem("plot", { ...binding, x, y, w, h: ph });
  const band = (start: number, n: number) => reportItem("plotStats", {
    ...binding, x: start ? 24 : x, y: start ? 54 : y+ph, w, h: 46 + 18*n, size: 11,
    start, limit: start+n === count ? 1000 : n,
  });
  const pages = doc.pages.slice();
  const stats = band(0, first);
  if (position) pages[page] = [...items, plot, stats];
  else pages.splice(startPage, 0, [plot, stats]);
  let index = startPage;
  for (let start = first; start < count; start += continuation)
    pages.splice(++index, 0, [band(start, Math.min(continuation, count-start))]);
  return { layout: { ...doc, pages }, page: startPage, id: plot.id };
}

export function insertReportField(text: string, field: string, start: number, end: number) {
  const token = "{" + field + "}";
  const value = text.slice(0, start) + token + text.slice(end);
  if (value.length > 5000) return;
  return { value, position: start + token.length };
}

export type SampleTableKind = "gates" | "matrix" | "gains";

// Keep menu and source drawer eligibility identical. A tube may only have
// acquisition information, with no available gate or plot.
function sampleDataTables(sample: Sample) {
  const result: ("matrix" | "gains")[] = [];
  if (hasSampleMatrix(sample)) result.push("matrix");
  const gain = sample.native_acquisition?.channel_gains;
  if (gain?.status === "decoded" && Object.keys(gain.value).length) result.push("gains");
  return result;
}

// byId already excludes unresolved tubes and maps duplicate IDs to undefined.
// Never infer an owner from its name, well, current selection or array index.
export function sampleTableSources(byId: ReadonlyMap<string, ReportSource | undefined>, only?: string) {
  const result: Record<SampleTableKind, ReportSource[]> = { gates: [], matrix: [], gains: [] };
  for (const [id, source] of byId) {
    if (!source || source.sample.id !== id || id.startsWith("@unavailable:") ||
        (only !== undefined && id !== only)) continue;
    const { sample } = source;
    if (sample.gates.length && unique(sample.gates).size === sample.gates.length) result.gates.push(source);
    for (const kind of sampleDataTables(sample)) result[kind].push(source);
  }
  return result;
}

// A toolbar insertion has no drop point. Keep it clear of existing frames,
// paginate long tables in a single undo step and never overwrite a later sheet.
export function placeSampleTable(
  doc: ReportLayout, page: number, kind: SampleTableKind, ownerId: string | undefined, count: number,
  point?: { x: number; y: number },
) {
  const items = doc.pages[page];
  if (!items || !Number.isSafeInteger(count) || count < 1) return;
  const sheet = sheetSize(doc.landscape);
  const capacity = Math.floor((sheet.h - 54 - 46 - 52) / 20);
  const w = sheet.w - 56;
  const firstHeight = 52 + Math.min(capacity, count) * 20;
  // Explicit placements can overlap by user choice. Only the first band
  // follows the drop point. Continue on new pages before existing sheets.
  if (point && (items.length >= 120 || !Number.isFinite(point.x) || !Number.isFinite(point.y))) return;
  const firstX = point ? Math.max(12, Math.min(sheet.w - w - 12, Math.round(point.x))) : 24;
  const free = point ? Math.max(46, Math.min(sheet.h - firstHeight - 46, Math.round(point.y)))
    : items.length < 120 ? [54, ...items.map(r => r.y + r.h + 6)]
    .sort((a,b) => a-b).find(y => y + firstHeight <= sheet.h - 46 &&
      items.every(r => firstX + w + 4 <= r.x || firstX >= r.x + r.w + 4 ||
        y + firstHeight + 4 <= r.y || y >= r.y + r.h + 4)) : undefined;
  const added = Math.ceil(count / capacity) - Number(free !== undefined);
  if (doc.pages.length + added > 200) return;
  const pages = doc.pages.slice();
  const first = page + Number(free === undefined);
  let id = "";
  for (let start = 0, index = first; start < count; start += capacity, index++) {
    const limit = Math.min(capacity, count - start);
    const row = reportItem(kind, {
      ...(ownerId !== undefined ? { ownerId } : {}),
      x: index === page ? firstX : 24, y: index === page ? free! : 54, w, h: 52 + limit * 20, size: 11, start, limit,
      ...(kind === "gates" && start + limit === count ? { followGates: true } : {}),
    });
    if (!start) id = row.id;
    if (index === page) pages[page] = [...items, row];
    else pages.splice(index, 0, [row]);
  }
  return { layout: { ...doc, pages }, page: first, id };
}
