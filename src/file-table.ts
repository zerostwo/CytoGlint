import type { TableSettings } from "./batch-settings";
import type { ReportTable } from "./report-assets";
import { reportItem, sheetSize, type ReportItem } from "./report-layout.ts";
import { parseBinding, type TableBinding } from "./report-tables.ts";

export type FileTable = {
  preset: "samples" | "rows" | "gates";
  size: number;
  color: string;
  bold: boolean;
  binding?: TableBinding;
};
export const defaultFileTable: FileTable = {
  preset:"rows", size:12, color:"#173b56", bold:false,
};
// This value belongs only to the current preview or print transaction.
// Report options and manual layouts hold bindings, never computed cell values.
export type PreparedTable = {
  ref: TableBinding;
  settings: TableSettings;
  table: ReportTable;
};

export function readFileTable(raw: unknown): FileTable | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
      Object.keys(raw).some(k=>!["preset","size","color","bold","binding"].includes(k))) return;
  const { preset,size,color,bold,binding } = raw as FileTable;
  if (!["samples","rows","gates"].includes(preset) || !Number.isInteger(size) || size<8 || size>18 ||
      typeof color!=="string" || !/^#[0-9a-f]{6}$/i.test(color) || typeof bold!=="boolean") return;
  const style = {preset,size,color,bold};
  if (binding===undefined) return style;
  try {
    // File reports are scoped to the live workspace, not an NCF snapshot.
    const parsed = parseBinding(binding);
    if (!parsed.saved) return {...style,binding:parsed};
  } catch { return; }
}

// Horizontal sections repeat the first identity column. Paginate the full
// selected table, including any summary rows. The renderer still checks actual
// text overflow and stops printing for a value too large for a complete page.
export function fileTablePages(
  prepared: PreparedTable, style: FileTable, landscape: boolean, ownerId: string,
) {
  const {ref,settings,table}=prepared;
  const {size,color,bold}=style;
  const sheet = sheetSize(landscape);
  const w = sheet.w - 48, h = sheet.h - 98;
  const ids = settings.shown;
  const extra = table.columns.length - ids.length;
  const per = Math.max(2, Math.floor(w / (size*9)) - extra);
  const pages: ReportItem[][]=[];
  if (!ids.length || !table.rows.length || (extra!==0 && extra!==1)) return pages;
  // Prefer enough width for long labels. Wide characters consume more of a
  // line. The reserve includes padding, title and a border around each row.
  for (let i=1; i<Math.max(ids.length,2); i+=per-1) {
    const columns=[ids[0], ...ids.slice(i,i+per-1)];
    const indices=columns.map((_,n)=>extra+(n===0 ? 0 : i+n-1));
    if (extra) indices.unshift(0);
    const capacity=Math.max(4, Math.floor(w/indices.length/size)-1);
    const lineHeight=Math.ceil(size*1.35)+2;
    const height=(row: string[]) => {
      let lines=1;
      for (const j of indices) {
        let units=0;
        for (const c of row[j]??"") units += c.codePointAt(0)!>255 ? 1 : .65;
        lines = Math.max(lines,Math.ceil(units/capacity));
      }
      return lines*lineHeight;
    };
    const heading=height(table.columns)+lineHeight+16;
    for (let start=0; start<table.rows.length;) {
      let used=heading, limit=0;
      while (start+limit<table.rows.length) {
        const next=height(table.rows[start+limit]);
        // Keep ReportGrid's fit-to-height safeguard from shrinking the
        // font chosen by the user, even for compact one-line rows.
        if (limit && (used+next>h || (limit+3)*size>(h-5)*.61)) break;
        used+=next;
        limit++;
      }
      pages.push([reportItem("table",{
        ownerId, table:ref, x:24, y:50, w, h, size, color, bold, start, limit,
        ...(columns.length<ids.length ? {columns} : {}),
      })]);
      if (pages.length>200) return pages;
      start += limit;
    }
  }
  return pages;
}

export function fileTableSection({ table,settings }: PreparedTable, item: ReportItem): ReportTable {
  const section = {
    ...table,
    rows:table.rows.slice(item.start,item.start+item.limit),
    raw:table.raw?.slice(item.start,item.start+item.limit),
  };
  if (!item.columns) return section;
  const extra=table.columns.length-settings.shown.length;
  const indices=item.columns.map(id=>extra+settings.shown.indexOf(id));
  if (extra) indices.unshift(0);
  const pick=(row:string[])=>indices.map(i=>row[i]);
  return {...table, columns:pick(table.columns), rows:section.rows.map(pick), raw:section.raw?.map(pick)};
}
