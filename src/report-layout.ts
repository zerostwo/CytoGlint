// Layouts store references and styling, never event arrays, plot captures,
// gate counts or compensation values. Content is rebound on every render.
import { fontFamilies } from "./plot-format.ts";
import { parseReportPlotOptions, type ReportPlotOptions } from "./report-plot-options.ts";
import { readAuditColumns } from "./file-audit.ts";
import { parseBinding, type TableBinding } from "./report-tables.ts";
export const reportFormat = "flowforge-report-layout-v1";
export type ItemKind =
  | "plot"
  | "table"
  | "audit"
  | "plotStats"
  | "fit"
  | "text"
  | "gates"
  | "matrix"
  | "gains"
  | "box"
  | "line"
  | "vertical"
  | "picture";
export type MatrixRef = {
  type: "specimen" | "sample";
  id: string;
  calculated: boolean;
  parameters: string[];
  first: number;
  count: number;
};
export type ReportItem = {
  matrixRef?: MatrixRef;
  id: string;
  // File audit records bind to the file, not to a sample or a specimen.
  ownerId?: string;
  kind: ItemKind;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  color: string;
  size: number;
  bold: boolean;
  font?: typeof fontFamilies[number];
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  textAlign?: "left" | "center" | "right";
  start: number;
  limit: number;
  columns?: string[];
  gateRows?: string[];
  flatGates?: boolean;
  table?: TableBinding;
  // Last automatic page follows added gates until the user sets an explicit row count.
  followGates?: boolean;
  stroke?: number;
  lineStyle?: "solid" | "dashed" | "dotted";
  bandAlign?: "left" | "center" | "right";
};
export type Band = "header" | "footer";
export type ReportLayout = {
  format: typeof reportFormat;
  // Optional on transferred single-sample layouts. Older templates follow
  // destination options. Null explicitly restores the source plot labels.
  appearance?: ReportPlotOptions | null;
  landscape: boolean;
  header: string;
  footer: string;
  /** The first text frame binds the existing header/footer string. */
  bands?: Partial<Record<Band, ReportItem[]>>;
  pages: ReportItem[][];
};
export const sheetSize = (landscape: boolean) => (landscape ? { w: 1074, h: 760 } : { w: 760, h: 1074 });
const kinds: ItemKind[] = [
  "plot",
  "table",
  "audit",
  "plotStats",
  "fit",
  "text",
  "gates",
  "matrix",
  "gains",
  "box",
  "line",
  "vertical",
  "picture",
];
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

// IDs are local React selection keys. They are regenerated on template import.
let nextItemId = 0;
export function reportItem(kind: ItemKind, values: Partial<ReportItem> = {}): ReportItem {
  return {
    id: String(++nextItemId),
    kind,
    x: 26,
    y: 60,
    w: 300,
    h: 52,
    text: "",
    color: "#173b56",
    size: 14,
    bold: false,
    start: 0,
    limit: 12,
    ...values,
  };
}

export function constrain(item: ReportItem, landscape: boolean): ReportItem {
  const sheet = sheetSize(landscape);
  const w = clamp(Math.round(item.w), 16, sheet.w - 24),
    h = clamp(Math.round(item.h), 16, sheet.h - 92);
  return {
    ...item,
    w,
    h,
    x: clamp(Math.round(item.x), 12, sheet.w - w - 12),
    y: clamp(Math.round(item.y), 46, sheet.h - h - 46),
  };
}

export function constrainBand(item: ReportItem, landscape: boolean): ReportItem {
  const width = sheetSize(landscape).w - 48;
  const w = clamp(Math.round(item.w), 8, width), h = clamp(Math.round(item.h), 8, 28);
  return {...item, w, h, x: clamp(Math.round(item.x), 0, width - w),
    y: clamp(Math.round(item.y), 0, 28 - h)};
}

export function bandRows(doc: ReportLayout, side: Band): ReportItem[] {
  const rows = doc.bands?.[side];
  const frame: ReportItem = rows?.[0] ?? {
    kind:"text", text:"", start:0, limit:12,
    id: "base-" + side, x:0, y:0, w:sheetSize(doc.landscape).w - 48, h:28,
    size:side === "footer" ? 12 : 15, bold: side === "header",
    bandAlign:side === "footer" ? "right" : "left", color:"#274c63",
  };
  return [{...frame,text:doc[side]}, ...(rows?.slice(1) ?? [])];
}

export function setBandRows(doc: ReportLayout, side: Band, rows: ReportItem[]): ReportLayout {
  return {...doc, [side]:rows[0].text, bands:{...doc.bands, [side]:[
    {...rows[0],text:""}, ...rows.slice(1),
  ]}};
}

// Validate dimensions from the container before handing untrusted template
// images to a decoder. The editor additionally requires a successful decode.
export function bandPicture(src: string) {
  if (src.length > 4_000_024 || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(src)) return false;
  try {
    const bytes = atob(src.slice(src.indexOf(",") + 1));
    if (bytes.length > 3_000_000) return false;
    const n = (at: number) => bytes.charCodeAt(at)*256 + bytes.charCodeAt(at+1);
    const valid = (w: number,h: number) => w > 0 && h > 0 && w <= 8192 && h <= 8192 && w*h <= 16_000_000;
    if (src.startsWith("data:image/png;")) {
      return bytes.startsWith("\x89PNG\r\n\x1a\n") && bytes.slice(12,16) === "IHDR" &&
        bytes.slice(-8,-4)==="IEND" &&
        valid(n(16)*65536+n(18),n(20)*65536+n(22));
    }
    if (n(0)!==0xffd8) return false;
    for (let i=2; i+8 < bytes.length;) {
      if (bytes.charCodeAt(i++) !== 255) break;
      while (bytes.charCodeAt(i) === 255) i++;
      const marker=bytes.charCodeAt(i++), length=n(i);
      if (length < 2 || i + length > bytes.length) break;
      if ([0xc0,0xc1,0xc2].includes(marker)) return length>=8 && valid(n(i+5),n(i+3));
      if (marker === 0xda) break;
      i += length;
    }
  } catch { return false; }
  return false;
}

export function rotateLayout(doc: ReportLayout): ReportLayout {
  const landscape = !doc.landscape,
    from = sheetSize(doc.landscape),
    to = sheetSize(landscape);
  return {
    ...doc,
    landscape,
    ...(doc.bands && {bands:Object.fromEntries(Object.entries(doc.bands).map(([side, rows]) => [
      side, rows.map(item => constrainBand({...item,
        x:item.x*(to.w-48)/(from.w-48), w:item.w*(to.w-48)/(from.w-48)},landscape))
    ]))}),
    pages: doc.pages.map((page) =>
      page.map((item) =>
        constrain(
          {
            ...item,
            x: (item.x * to.w) / from.w,
            y: ((item.y - 46) * (to.h - 92)) / (from.h - 92) + 46,
            w: (item.w * to.w) / from.w,
            h: (item.h * (to.h - 92)) / (from.h - 92),
          },
          landscape,
        ),
      ),
    ),
  };
}

// Keep sample references live when a layout is copied to another tube.
// File names and operator identities require a separate explicit opt-in.
export const runSummary = { text: "{runTime}   ·   {cytometer}   ·   {acquisitionSoftware}", h: 32 };
export function startSamplePage(page: ReportItem[], width: number, runInfo?: boolean) {
  if (!runInfo) return 54;
  page.push(reportItem("text", { ...runSummary, x: 24, y: 54, w: width, size: 12 }));
  return 54 + runSummary.h + 4;
}

export function automaticLayout(
  plotRefs: string[],
  gateCount: number,
  columns: number,
  landscape = false,
  analytics?: { plots?: Map<string, number>; fits?: string[]; runInfo?: boolean },
): ReportLayout {
  const sheet = sheetSize(landscape),
    count = clamp(Math.round(columns), 1, 4);
  const width = Math.floor((sheet.w - 48 - 10 * (count - 1)) / count);
  const height = Math.min(width + 24, sheet.h - 120);
  const pages: ReportItem[][] = [[]];
  const start = startSamplePage(pages[0], sheet.w - 48, analytics?.runInfo);
  let y = start;
  const space = (height: number) => {
    if (y + height <= sheet.h - 46) return;
    pages.push([]);
    y = 54;
  };
  for (let index = 0; index < plotRefs.length; index += count) {
    const refs = plotRefs.slice(index, index + count);
    const extra = analytics?.plots
      ? Math.min(
          Math.floor((sheet.h - 110) * 0.38),
          44 + Math.max(1, ...refs.map((key) => analytics.plots?.get(key) ?? 0)) * 17,
        )
      : 0;
    const plotHeight = Math.min(height, sheet.h - 110 - extra - (index === 0 ? start - 54 : 0));
    space(plotHeight + extra);
    refs.forEach((text, i) => {
      const x = 24 + i * (width + 10);
      pages.at(-1)!.push(reportItem("plot", { text, x, y, w: width, h: plotHeight }));
      if (extra)
        pages.at(-1)!.push(
          reportItem("plotStats", {
            text,
            x,
            y: y + plotHeight,
            w: width,
            h: extra,
            size: 11,
            limit: 1000,
          }),
        );
    });
    y += plotHeight + extra + 12;
  }
  for (const key of analytics?.fits ?? []) {
    const height = 368;
    space(height);
    pages.at(-1)!.push(reportItem("fit", { text: key, x: 24, y, w: sheet.w - 48, h: height, size: 12 }));
    y += height + 12;
  }
  for (let start = 0; start < gateCount;) {
    space(88);
    const limit = Math.min(gateCount - start, Math.floor((sheet.h - y - 92) / 21));
    const h = 44 + limit * 21;
    pages[pages.length - 1].push(
      reportItem("gates", {
        start,
        limit,
        followGates: start + limit === gateCount,
        x: 24,
        y,
        w: sheet.w - 48,
        h,
        size: 12,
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

// Continue the same table on new sheets without touching other objects.
export function continueTable(layout: ReportLayout, page: number, item: ReportItem, total: number) {
  if (item.kind !== "table" || !item.table || !Number.isSafeInteger(total) || item.limit < 1) return;
  const next = item.start + item.limit;
  if (total <= next || layout.pages.length + Math.ceil((total - next) / item.limit) > 200) return;
  const pages = layout.pages.slice(),
    extra: ReportItem[][] = [];
  const { id, ...base } = item;
  for (let start = next; start < total; start += item.limit)
    extra.push([reportItem("table", { ...base, start, y: 46 })]);
  pages.splice(page + 1, 0, ...extra);
  return { ...layout, pages };
}
export type Alignment = "left" | "top" | "right" | "bottom" | "width" | "height" | "size";
export function alignItems(page: ReportItem[], selected: string[], how: Alignment, landscape: boolean) {
  const first = page.find((item) => item.id === selected[0]);
  if (!first) return page;
  return page.map((item) => {
    if (item === first || !selected.includes(item.id)) return item;
    const patch =
      how === "left"
        ? { x: first.x }
        : how === "right"
          ? { x: first.x + first.w - item.w }
          : how === "top"
            ? { y: first.y }
            : how === "bottom"
              ? { y: first.y + first.h - item.h }
              : how === "width"
                ? { w: first.w }
                : how === "height"
                  ? { h: first.h }
                  : { w: first.w, h: first.h };
    return constrain({ ...item, ...patch }, landscape);
  });
}

export function parseReportTemplate(raw: string, mode: "sample" | "scope" = "sample"): ReportLayout {
  const fail = (): never => {
    throw Error("Invalid CytoGlint report layout");
  };
  if (raw.length > 16_000_000) fail();
  const doc: ReportLayout = JSON.parse(raw);
  if (
    !doc ||
    doc.format !== reportFormat ||
    typeof doc.landscape !== "boolean" ||
    typeof doc.header !== "string" ||
    typeof doc.footer !== "string" ||
    doc.header.length > 300 ||
    doc.footer.length > 300 ||
    !Array.isArray(doc.pages) ||
    !doc.pages.length ||
    doc.pages.length > 200
  )
    fail();
  const appearance = doc.appearance === null ? null : parseReportPlotOptions(doc.appearance);
  if (doc.appearance !== undefined && (mode === "scope" || appearance === undefined)) fail();
  const parsePage = (page: ReportItem[], band = false) => {
    if (!Array.isArray(page) || page.length > 120) fail();
    return page.map((item) => {
      if (
        !item ||
        !kinds.includes(item.kind) ||
        typeof item.text !== "string" ||
        typeof item.color !== "string" ||
        !/^#[0-9a-f]{6}$/i.test(item.color) ||
        typeof item.bold !== "boolean" ||
        ![item.x, item.y, item.w, item.h, item.start, item.limit, item.size].every(Number.isSafeInteger) ||
        item.start < 0 ||
        item.limit < 1 ||
        item.limit > 1000 ||
        item.size < 8 ||
        item.size > 72
      )
        fail();
      // Never load network URLs or markup from a template.
      if (
        item.kind === "picture"
          ? !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(item.text)
          : item.text.length > 5000
      )
        fail();
      const { text, x, y, w, h, start, limit, color, size, bold } = item;
      const checked = reportItem(item.kind, { text, x, y, w, h, start, limit, color, size, bold });
      if (item.kind === "audit") {
        // Store just the layout, field IDs and row bounds. Never accept
        // embedded audit rows, free text, sample identities or signatures.
        const fields = readAuditColumns(item.columns);
        if (band || mode !== "scope" || text || !fields || item.start + item.limit > 10000 ||
            Object.keys(item).some(key => key !== "columns" && !Object.hasOwn(checked, key))) fail();
        checked.columns = fields;
      } else if (band) {
        if (!["text","box","line","vertical","picture"].includes(item.kind) ||
            item.ownerId !== undefined || (item.kind === "picture" && !bandPicture(text)) ||
            (item.bandAlign !== undefined && !["left","center","right"].includes(item.bandAlign))) fail();
        if (item.bandAlign) checked.bandAlign = item.bandAlign;
      } else if (mode === "scope" && !["box", "line", "vertical", "picture"].includes(item.kind)) {
        if (typeof item.ownerId !== "string" || !item.ownerId.trim() || item.ownerId.length > 1024) fail();
        checked.ownerId = item.ownerId;
      } else if (item.ownerId !== undefined) fail();
      const strings = (v: unknown): v is string[] =>
        Array.isArray(v) &&
        v.length > 0 &&
        v.length <= 1000 &&
        v.every((a) => typeof a === "string" && a.length > 0 && a.length <= 1024) &&
        new Set(v).size === v.length;
      if (item.matrixRef !== undefined) {
        const ref = item.matrixRef;
        if (mode !== "scope" || item.kind !== "matrix" || text !== "" || !ref ||
            !["sample", "specimen"].includes(ref.type) ||
            typeof ref.id !== "string" || !ref.id.trim() || ref.id.length > 1024 ||
            typeof ref.calculated !== "boolean" || !strings(ref.parameters) ||
            !Number.isSafeInteger(ref.first) || ref.first < 0 ||
            !Number.isSafeInteger(ref.count) || ref.count < 1 ||
            ref.first + ref.count > ref.parameters.length) fail();
        const {type,id,calculated,parameters,first,count} = ref;
        checked.matrixRef = {type,id,calculated,parameters,first,count};
      }
      if (item.kind === "table") {
        if (!item.table || item.text !== "") fail();
        checked.table = parseBinding(item.table!);
      } else if (item.table !== undefined) fail();
      if (item.columns !== undefined && item.kind !== "audit") {
        if (!["gates", "plotStats", "fit", "table"].includes(item.kind) || !strings(item.columns)) fail();
        checked.columns = item.columns;
      }
      if (item.followGates !== undefined) {
        if (item.kind !== "gates" || typeof item.followGates !== "boolean") fail();
        checked.followGates = item.followGates;
      }
      if (item.flatGates !== undefined) {
        if (item.kind !== "gates" || typeof item.flatGates !== "boolean") fail();
        if (item.flatGates) checked.flatGates = true;
      }
      if (item.gateRows !== undefined) {
        if (item.kind !== "gates" || !strings(item.gateRows)) fail();
        checked.gateRows = item.gateRows;
      }
      if (item.font !== undefined) {
        if (item.kind !== "text" || !fontFamilies.includes(item.font)) fail();
        checked.font = item.font;
      }
      for (const style of ["italic", "underline", "strike"] as const) {
        if (item[style] === undefined) continue;
        if (item.kind !== "text" || typeof item[style] !== "boolean") fail();
        checked[style] = item[style];
      }
      if (item.textAlign !== undefined) {
        if (item.kind !== "text" || band || !["left", "center", "right"].includes(item.textAlign)) fail();
        checked.textAlign = item.textAlign;
      }
      if (item.lineStyle !== undefined) {
        if (!["solid", "dashed", "dotted"].includes(item.lineStyle)) fail();
        checked.lineStyle = item.lineStyle;
      }
      if (item.stroke !== undefined) {
        if (!Number.isInteger(item.stroke) || item.stroke < 1 || item.stroke > 12) fail();
        checked.stroke = item.stroke;
      }
      const bounded = (band ? constrainBand : constrain)(checked, doc.landscape);
      if (bounded.x !== x || bounded.y !== y || bounded.w !== w || bounded.h !== h) fail();
      return checked;
    });
  };
  const pages = doc.pages.map(page => parsePage(page));
  const bands: ReportLayout["bands"] = {};
  if (doc.bands !== undefined) {
    if (!doc.bands || typeof doc.bands !== "object" || Array.isArray(doc.bands)) fail();
    for (const [side, rows] of Object.entries(doc.bands)) {
      if ((side !== "header" && side !== "footer") || !Array.isArray(rows) ||
          rows[0]?.kind !== "text" || rows[0].text !== "") fail();
      bands[side as Band] = parsePage(rows,true);
    }
  }
  return { format: reportFormat, header: doc.header, footer: doc.footer, landscape: doc.landscape, pages,
    ...(doc.bands && {bands}),
    ...(appearance !== undefined ? { appearance } : {}) };
}
