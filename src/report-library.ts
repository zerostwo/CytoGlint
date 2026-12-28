import { parseReportTemplate, type Band, type ReportLayout, type ReportItem } from "./report-layout.ts";
import type { Workspace } from "./types";

export type ReportBook = ReadonlyMap<string, ReportLayout>;
type Change = { id: string; before?: ReportLayout; after?: ReportLayout };
export type ReportState = {
  docs: ReportBook;
  past: Change[][];
  future: Change[][];
};
export const reportState = (docs: ReportBook = new Map()): ReportState => ({ docs, past: [], future: [] });

// Keep experiment tree transactions separate from gate history and from the
// editor's per-keystroke history. An edit invalidates overlapping transactions.
export function changeReports(
  state: ReportState,
  changes: ReadonlyMap<string, ReportLayout | undefined>,
  editor = false,
) {
  const docs = new Map(state.docs);
  const rows: Change[] = [];
  for (const [id, after] of changes) {
    const before = docs.get(id);
    if (before === after) continue;
    rows.push({ id, before, after });
    if (after) docs.set(id, after);
    else docs.delete(id);
  }
  if (!rows.length) return state;
  const past = editor
    ? state.past.filter((batch) => !batch.some((row) => changes.has(row.id)))
    : [...state.past.slice(-11), rows];
  return { docs, past, future: [] };
}

export function travelReports(
  state: ReportState,
  available: Set<string>,
  redo: boolean,
): ReportState | undefined {
  const stack = redo ? state.future : state.past;
  const rows = stack.at(-1);
  if (
    !rows ||
    rows.some((r) => !available.has(r.id) || state.docs.get(r.id) !== (redo ? r.before : r.after))
  )
    return;
  const docs = new Map(state.docs);
  for (const row of rows) {
    const doc = redo ? row.after : row.before;
    if (doc) docs.set(row.id, doc);
    else docs.delete(row.id);
  }
  return {
    docs,
    past: redo ? [...state.past, rows] : stack.slice(0, -1),
    future: redo ? stack.slice(0, -1) : [...state.future, rows],
  };
}

type StoredItem = Omit<ReportItem,"id">;
type StoredLayout = Omit<ReportLayout,"pages"|"bands"> & {
  pages: StoredItem[][];
  bands?: Partial<Record<Band,StoredItem[]>>;
};
export function archiveLayout(doc: ReportLayout, pages: StoredItem[][]): StoredLayout {
  const {bands,...layout}=doc;
  if (!bands) return {...layout,pages};
  return {...layout,pages,bands:Object.fromEntries(Object.entries(bands).map(([side,rows])=>[
    side, rows.map(({id:_, ...item})=>item),
  ]))};
}
export type ArchivedReports = {
  version: 1;
  items: { id: string; layout: StoredLayout }[];
  pictures?: string[];
};

// A project is identity-bound. Persist live plot/gate references, never
// search by display name when a deleted source disappears. A shared image
// consumes the presentation budget only once even for a whole plate.
export function archiveReports(w: Workspace, docs: ReportBook): ArchivedReports | undefined {
  if (!docs.size) return;
  const images = new Map<string, number>();
  const items: ArchivedReports["items"] = [];
  for (const sample of w.samples) {
    const doc = docs.get(sample.id);
    if (!doc) continue;
    const pages = doc.pages.map((page) =>
      page.map((item) => {
        const { id: _, ...value } = item;
        if (value.kind === "picture") {
          if (!images.has(value.text)) images.set(value.text, images.size);
          value.text = "@" + images.get(value.text);
        }
        // Omit transient item ids. parseReportTemplate reissues fresh ones.
        return value;
      }),
    );
    items.push({ id: sample.id, layout: archiveLayout(doc, pages) });
  }
  if (items.length) return { version: 1, items, ...(images.size ? { pictures: [...images.keys()] } : {}) };
}

function owned(key: string, id: string, length: number) {
  if (key === "" || key.startsWith("@unavailable:")) return true;
  const path = JSON.parse(key);
  return Array.isArray(path) && path.length === length && path[0] === id;
}

export function readReports(w: Workspace, raw: unknown) {
  const docs = new Map<string, ReportLayout>();
  if (raw === undefined) return { docs, skipped: 0 };
  const data = raw as ArchivedReports;
  if (
    data?.version !== 1 ||
    !Array.isArray(data.items) ||
    data.items.length > w.samples.length ||
    (data.pictures !== undefined && !Array.isArray(data.pictures))
  )
    return { docs, skipped: 1 };
  const valid = new Set(w.samples.map((s) => s.id));
  const counts = new Map<string, number>();
  for (const row of data.items) counts.set(row?.id, (counts.get(row?.id) ?? 0) + 1);
  const pictures =
    data.pictures?.map((src) =>
      typeof src === "string" && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(src)
        ? src
        : undefined,
    ) ?? [];
  for (const row of data.items) {
    if (!valid.has(row?.id) || counts.get(row.id) !== 1) continue;
    try {
      // Check shapes and limits before dereferencing shared image data.
      const mapped = row.layout.pages.map((page) =>
        page.map((item) =>
          item.kind === "picture" ? { ...item, text: "data:image/png;base64,AA==" } : item,
        ),
      );
      const layout = parseReportTemplate(JSON.stringify({ ...row.layout, pages: mapped }));
      layout.pages.forEach((page, i) =>
        page.forEach((item, j) => {
          if (item.kind === "picture") {
            const key = row.layout.pages[i][j].text;
            if (typeof key !== "string" || !/^@(0|[1-9]\d*)$/.test(key)) throw Error();
            const src = pictures[Number(key.slice(1))];
            if (!src) throw Error();
            item.text = src;
          } else if ((item.kind === "plot" || item.kind === "plotStats") && !owned(item.text, row.id, 2))
            throw Error();
          if (item.gateRows?.some((key) => !owned(key, row.id, 3))) throw Error();
        }),
      );
      docs.set(row.id, layout);
    } catch {
      // Never discard valid siblings because one optional report is damaged.
    }
  }
  return { docs, skipped: data.items.length - docs.size };
}
