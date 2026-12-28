import {
  alignItems,
  constrain,
  reportItem,
  sheetSize,
  type Alignment,
  type ReportItem,
  type ReportLayout,
} from "./report-layout.ts";
import { pasteOffset } from "./report-bindings.ts";
import { reorderItems } from "./report-analysis.ts";

export type ReportSelection = { rows: ReportItem[][]; first: string; page: number };

// Traversal follows paper order, but the initial selection remains the reference
// for alignment. Object IDs survive edits and never stand in for sample IDs.
export function selectObjects(layout: ReportLayout, initial?: ReportItem, similar = false) {
  const ids = initial ? [initial.id] : [];
  for (const page of layout.pages)
    for (const row of page)
      if (row.id !== initial?.id && (!similar || row.kind === initial?.kind)) ids.push(row.id);
  return ids;
}

// Keyboard menus use the first selection visible on this sheet. Page and
// stacking order never change the reference used to align the entire group.
export function reportMenuAnchor(items: ReportItem[], ids: string[]) {
  const local = new Map(items.map(item => [item.id, item]));
  for (const id of ids) {
    const item = local.get(id);
    if (item) return item;
  }
}

export function pickedObjects(layout: ReportLayout, ids: string[]): ReportSelection {
  const picked = new Set(ids);
  const rows = layout.pages.map((page) => page.filter((item) => picked.has(item.id)));
  const page = rows.findIndex((p) => p.length);
  let end = rows.length;
  while (end && !rows[end - 1].length) end--;
  return { rows: rows.slice(Math.max(0, page), end), first: ids[0], page };
}

export function editObjects(
  layout: ReportLayout,
  ids: string[],
  change: (item: ReportItem) => Partial<ReportItem> | null,
) {
  const picked = new Set(ids);
  return {
    ...layout,
    pages: layout.pages.map((page) =>
      !page.some((r) => picked.has(r.id))
        ? page
        : page.flatMap((item) => {
            if (!picked.has(item.id)) return [item];
            const patch = change(item);
            return patch === null ? [] : [constrain({ ...item, ...patch }, layout.landscape)];
          }),
    ),
  };
}

// All selected objects, including those on other sheets, share one movement.
// Clamping their final coordinates individually would collapse gaps at a margin.
export function moveObjects(layout: ReportLayout, ids: string[], dx: number, dy: number) {
  const picked = new Set(ids);
  const { w, h } = sheetSize(layout.landscape);
  let x = Math.round(dx), y = Math.round(dy);
  for (const page of layout.pages) {
    for (const item of page) {
      if (!picked.delete(item.id)) continue;
      x = Math.max(12 - item.x, Math.min(x, w - 12 - item.w - item.x));
      y = Math.max(46 - item.y, Math.min(y, h - 46 - item.h - item.y));
    }
  }
  if (!ids.length || picked.size || (!x && !y)) return layout;
  return editObjects(layout, ids, (item) => ({ x: item.x + x, y: item.y + y }));
}

// At 40% one screen pixel can step over two document coordinates. Probe
// nearby integer offsets against this sheet only. Keep exact half-unit
// centres when both objects have odd dimensions. Let moveObjects/resizeObjects
// enforce the paper limits and draw guides only at the final, actual edges.
export function reportSnapOffset(
  items: ReportItem[], ids: string[], edge: string | undefined, dx: number, dy: number, scale: number,
) {
  const picked = new Set(ids);
  const sources = items.filter(item => picked.has(item.id));
  const targets = items.filter(item => !picked.has(item.id));
  const radius = Math.min(6, Math.floor(3 / scale));
  const snap = (delta: number, pos: "x" | "y", length: "w" | "h", low: string, high: string) => {
    const step = Math.round(delta);
    if (!step || !sources.length || !targets.length || (edge && !edge.includes(low) && !edge.includes(high)))
      return delta;
    const anchors = (item: ReportItem) =>
      [item[pos], item[pos] + item[length], item[pos] + item[length] / 2];
    const marks = new Set(targets.flatMap(anchors));
    const moving = edge
      ? sources.map(item => item[pos] + (edge.includes(high) ? item[length] : 0))
      : sources.flatMap(anchors);
    // Resolve equal distances toward the starting point, never against the drag.
    const sign = Math.sign(step);
    for (let gap = 0; gap <= radius; gap++) {
      const near = step - sign * gap, far = step + sign * gap;
      if (near * sign >= 0 && moving.some(v => marks.has(v + near))) return near;
      if (gap && moving.some(v => marks.has(v + far))) return far;
    }
    return delta;
  };
  return { dx: snap(dx, "x", "w", "w", "e"), dy: snap(dy, "y", "h", "n", "s") };
}

// Size the editable frame to the decoded image. For very thin images the
// minimum grip area still applies and object-fit:contain keeps the pixels intact.
export function pictureFrame(width: number, height: number) {
  const scale = Math.min(280 / width, 290 / height, 1);
  return { w: Math.max(16, Math.round(width * scale)), h: Math.max(16, Math.round(height * scale)) };
}

// Only geometry-changing commands use this path. Repeating an alignment or
// dragging a grip against the minimum size must not consume an undo step.
function updateFrames(
  layout: ReportLayout,
  picked: Set<string>,
  transform: (item: ReportItem) => ReportItem,
) {
  let changed = false;
  const pages = layout.pages.map((page) => {
    if (!page.some((item) => picked.has(item.id))) return page;
    let moved = false;
    const result = page.map((item) => {
      if (!picked.has(item.id)) return item;
      const next = transform(item);
      if (item.x === next.x && item.y === next.y && item.w === next.w && item.h === next.h) return item;
      moved = true;
      return next;
    });
    if (!moved) return page;
    changed = true;
    return result;
  });
  return changed ? { ...layout, pages } : layout;
}

export function alignObjects(layout: ReportLayout, ids: string[], how: Alignment) {
  const picked = new Set(ids);
  if (picked.size < 2) return layout;
  const first = layout.pages.flat().find((item) => item.id === ids[0]);
  if (!first) return layout;
  // The reference can be on another sheet and is never itself a target.
  picked.delete(first.id);
  return updateFrames(layout, picked, (item) =>
    alignItems([first, item], [first.id, item.id], how, layout.landscape)[1],
  );
}

export function resizeObjects(layout: ReportLayout, ids: string[], edge: string, dx: number, dy: number) {
  const size = sheetSize(layout.landscape);
  return updateFrames(layout, new Set(ids), (item) =>
    constrain({ ...item, ...resizeObject(item, edge, dx, dy, size) }, layout.landscape),
  );
}

export function orderObjects(
  layout: ReportLayout,
  ids: string[],
  direction: Parameters<typeof reorderItems>[2],
) {
  const picked = new Set(ids);
  return {
    ...layout,
    pages: layout.pages.map((page) =>
      reorderItems(
        page,
        page.filter((r) => picked.has(r.id)).map((r) => r.id),
        direction,
      ),
    ),
  };
}

// Preview on the destination sheet only. Other sheets still constrain the
// shared offset, so the outlines match the resulting group near a margin.
export function pastePreview(from: ReportSelection, at: { x: number; y: number }, landscape: boolean) {
  const delta = pasteOffset(from.rows.flat(), at, sheetSize(landscape));
  return (from.rows[0] ?? []).map(item =>
    constrain({ ...item, x: item.x + delta.x, y: item.y + delta.y }, landscape),
  );
}

// A repeated paste continues from the previous result, not the original
// source. At the bottom-right corner restart at the top-left printable edge.
export function nextPastePoint(layout: ReportLayout, ids: string[]) {
  const rows = pickedObjects(layout, ids).rows.flat();
  if (!rows.length) return;
  const delta = pasteOffset(rows, undefined, sheetSize(layout.landscape));
  if (!delta.x && !delta.y) return { x: 12, y: 46 };
  return {
    x: Math.min(...rows.map(row => row.x)) + delta.x,
    y: Math.min(...rows.map(row => row.y)) + delta.y,
  };
}

export function pasteObjects(
  layout: ReportLayout,
  from: ReportSelection,
  start: number,
  at?: { x: number; y: number },
) {
  if (
    !from.rows.length ||
    start < 0 ||
    start + from.rows.length > 200 ||
    from.rows.some((rows, i) => rows.length + (layout.pages[start + i]?.length ?? 0) > 120)
  )
    return;
  const size = sheetSize(layout.landscape);
  const pages = layout.pages.slice();
  const selected: string[] = [];
  const delta = pasteOffset(from.rows.flat(), at, size);
  for (const [i, rows] of from.rows.entries()) {
    const added = rows.map(({ id, ...item }) => {
      const copy = constrain(
        reportItem(item.kind, { ...item, x: item.x + delta.x, y: item.y + delta.y }),
        layout.landscape,
      );
      if (id === from.first) selected.unshift(copy.id);
      else selected.push(copy.id);
      return copy;
    });
    pages[start + i] = [...(pages[start + i] ?? []), ...added];
  }
  return { layout: { ...layout, pages }, selected };
}

// Keep the opposite edge stationary, even past the minimum size or paper margin.
export function resizeObject(
  item: ReportItem,
  edge: string,
  dx: number,
  dy: number,
  size: { w: number; h: number },
) {
  const west = edge.includes("w"),
    north = edge.includes("n");
  const dw = west ? Math.min(item.w - 16, Math.max(12 - item.x, Math.round(dx))) : 0;
  const dh = north ? Math.min(item.h - 16, Math.max(46 - item.y, Math.round(dy))) : 0;
  return {
    x: item.x + dw,
    y: item.y + dh,
    w: edge.includes("e") ? Math.max(16, Math.min(item.w + dx, size.w - 12 - item.x)) : item.w - dw,
    h: edge.includes("s") ? Math.max(16, Math.min(item.h + dy, size.h - 46 - item.y)) : item.h - dh,
  };
}
