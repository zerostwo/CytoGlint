import { auditLabel, readAuditColumns, type AuditColumn, type AuditRow } from "./file-audit.ts";
import { reportItem, sheetSize, type ReportItem, type ReportLayout } from "./report-layout.ts";

// Fixed relative widths keep a given field in the same place on each page.
// Always repeat every selected column, including on landscape sheets.
const widths: Record<AuditColumn, number> = {
  trailId: 66, time: 140, user: 100, action: 172, comments: 196,
  sampleIds: 96, computer: 108, version: 80, actionId: 66,
};
export function auditWidths(columns: readonly AuditColumn[]) {
  const sum = columns.reduce((n, id) => n + widths[id], 0);
  return columns.map(id => widths[id] / sum);
}

// Allow for manual line breaks, CJK labels, and long unbroken actions. The
// live renderer additionally checks the actual glyph metrics before printing.
function lines(value: string, capacity: number) {
  let lines = 1, used = 0;
  for (const c of value.replace(/\r\n?/g, "\n")) {
    if (c === "\n") { lines++; used = 0; continue; }
    const units = c === "\t" ? 8 : /[0-9]/.test(c) ? .61 : /[a-z .,:;/-]/.test(c) ? .69 :
      /[A-Z]/.test(c) && c !== "W" ? .84 : 1.1;
    if (used && used + units > capacity) { lines++; used = 0; }
    used += units;
  }
  return lines;
}

function bounds(landscape: boolean) {
  const sheet = sheetSize(landscape);
  return { x: 24, y: 50, w: sheet.w - 48, h: sheet.h - 98, size: 10 };
}

export function auditPages(
  rows: readonly AuditRow[], columns: readonly AuditColumn[], landscape: boolean,
): ReportItem[][] {
  const selected = readAuditColumns(columns);
  if (!rows.length || !selected) return [];
  const frame = bounds(landscape);
  const capacity = auditWidths(selected).map(f => Math.max(1, (frame.w * f - 10) / frame.size));
  const height = (cells: string[]) =>
    4 + 13 * Math.max(...cells.map((text, j) => lines(text, capacity[j])));
  const head = 30 + Math.max(...[false, true].map(zh => height(selected.map(k => auditLabel(k, zh)))));
  const pages: ReportItem[][] = [];
  let start = 0, used = head;
  const addPage = (end: number) => {
    pages.push([reportItem("audit", { ...frame, columns: [...selected], start, limit: end - start })]);
    start = end;
    used = head;
  };
  for (let i = 0; i < rows.length; i++) {
    const next = height(selected.map(k => rows[i][k]));
    if (i > start && used + next > frame.h) {
      addPage(i);
      // This sentinel is rejected by both report editors and the PDF job.
      if (pages.length > 200) return pages;
    }
    used += next;
  }
  addPage(rows.length);
  return pages;
}

export function auditSlice(item: ReportItem, rows: readonly AuditRow[] | undefined) {
  const columns = readAuditColumns(item.columns);
  if (item.kind !== "audit" || item.ownerId !== undefined || !columns || !rows ||
      !Number.isSafeInteger(item.start) || item.start < 0 ||
      !Number.isSafeInteger(item.limit) || item.limit < 1 || item.start + item.limit > rows.length) return;
  const values = rows.slice(item.start, item.start + item.limit);
  if (values.some(row => !row || columns.some(key => typeof row[key] !== "string"))) return;
  return { columns, values };
}

// Infer a complete generated sequence only when its dedicated pages still
// have the same geometry, columns and continuous bounds. Never replace pages
// containing unrelated objects, or discard manually moved/resized items.
function sequence(layout: ReportLayout, page: number, item: ReportItem, total: number) {
  const frame = bounds(layout.landscape);
  const single = (i: number) => {
    const items = layout.pages[i];
    if (items?.length !== 1) return;
    const r = items[0];
    if (r.kind === "audit" && r.x === frame.x && r.y === frame.y && r.w === frame.w &&
        r.h === frame.h && r.size === frame.size && r.color === item.color && r.bold === item.bold &&
        JSON.stringify(r.columns) === JSON.stringify(item.columns)) return r;
  };
  if (!single(page)) return;
  let first = page, end = page + 1;
  while (layout.pages[first][0].start > 0) {
    const previous = single(first - 1);
    if (!previous || previous.start + previous.limit !== layout.pages[first][0].start) return;
    first--;
  }
  let count = item.start + item.limit;
  while (count < total) {
    const next = single(end++);
    if (!next || next.start !== count) return;
    count += next.limit;
  }
  if (count === total) return { first, length: end - first };
}

export type AuditEdit = { doc: ReportLayout; page: number; id: string } | "pages" | "missing";

export function editAuditPages(
  layout: ReportLayout, page: number, rows: readonly AuditRow[], columns: readonly AuditColumn[], target?: string,
): AuditEdit {
  const selected = readAuditColumns(columns);
  const current = layout.pages[page];
  if (!rows.length || !selected || !current) return "missing";
  const pages = layout.pages.slice();
  let first = page + Number(!!current.length), length = Number(!current.length), anchor = 0;
  if (target !== undefined) {
    const item = current.find(r => r.id === target);
    if (!item || !auditSlice(item, rows)) return "missing";
    if (JSON.stringify(item.columns) === JSON.stringify(selected)) return { doc: layout, page, id: target };
    const group = sequence(layout, page, item, rows.length);
    if (!group) {
      pages[page] = current.map(r => r.id === target ? { ...r, columns: selected } : r);
      return { doc: { ...layout, pages }, page, id: target };
    }
    ({ first, length } = group);
    anchor = item.start;
  }
  const added = auditPages(rows, selected, layout.landscape);
  if (pages.length - length + added.length > 200) return "pages";
  if (target !== undefined) {
    const { color, bold } = current[0];
    for (const [item] of added) Object.assign(item, { color, bold });
  }
  pages.splice(first, length, ...added);
  const offset = added.findIndex(([r]) => anchor >= r.start && anchor < r.start + r.limit);
  if (offset < 0) return "missing";
  return { doc: { ...layout, pages }, page: first + offset, id: added[offset][0].id };
}
