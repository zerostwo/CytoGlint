import { reorderItems } from "./report-analysis.ts";
import { constrainBand, sheetSize, type Alignment, type ReportItem } from "./report-layout.ts";

export type BandOrder = Parameters<typeof reorderItems>[2];

// Row zero is permanently bound to the report's header/footer string. It can
// move or resize, but changing its layer would break the saved layout format.
export function orderBand(rows: ReportItem[], ids: string[], direction: BandOrder) {
  if (!ids.length || ids.includes(rows[0].id)) return rows;
  const next = reorderItems(rows.slice(1), ids, direction);
  return next.some((row, i) => row !== rows[i + 1]) ? [rows[0], ...next] : rows;
}

export function removeBandObjects(rows: ReportItem[], ids: string[]) {
  const [title, ...objects] = rows;
  const clear = ids.includes(title.id) && title.text.length > 0;
  const keep = objects.filter(item => !ids.includes(item.id));
  if (!clear && keep.length === objects.length) return rows;
  return [clear ? { ...title, text: "" } : title, ...keep];
}

// The body has 12/46 px margins and a 16 px minimum. Bands use their own
// coordinates and constraints. Repeated or fully clamped edits keep identity
// so that no-op gestures cannot add a step to the report history.
function changeFrames(
  rows: ReportItem[],
  ids: string[],
  landscape: boolean,
  change: (item: ReportItem) => Partial<ReportItem>,
) {
  const selected = new Set(ids);
  let changed = false;
  const next = rows.map(item => {
    if (!selected.delete(item.id)) return item;
    const frame = constrainBand({ ...item, ...change(item) }, landscape);
    if (frame.x === item.x && frame.y === item.y && frame.w === item.w && frame.h === item.h) return item;
    changed = true;
    return frame;
  });
  return !selected.size && changed ? next : rows;
}

export function alignBand(rows: ReportItem[], ids: string[], landscape: boolean, how: Alignment) {
  const first = rows.find(r => r.id === ids[0]);
  if (!first || ids.length < 2) return rows;
  return changeFrames(rows, ids.slice(1), landscape, item => {
    switch (how) {
      case "left": return { x: first.x };
      case "top": return { y: first.y };
      case "right": return { x: first.x + first.w - item.w };
      case "bottom": return { y: first.y + first.h - item.h };
      case "width": return { w: first.w };
      case "height": return { h: first.h };
      case "size": return { w: first.w, h: first.h };
    }
  });
}

export function dragBand(
  rows: ReportItem[], ids: string[], landscape: boolean, dx: number, dy: number, edge?: string,
) {
  const width = sheetSize(landscape).w - 48;
  let x = Math.round(dx), y = Math.round(dy);
  if (edge) {
    // Clamp each moving edge before constraining the frame so the opposite
    // edge stays put when the cursor leaves the band or crosses the minimum.
    return changeFrames(rows, ids, landscape, item => {
      const west = edge.includes("w") ? Math.min(item.w - 8, Math.max(-item.x, x)) : 0;
      const north = edge.includes("n") ? Math.min(item.h - 8, Math.max(-item.y, y)) : 0;
      return {
        x: item.x + west,
        y: item.y + north,
        w: edge.includes("e") ? Math.min(item.w + x, width - item.x) : item.w - west,
        h: edge.includes("s") ? Math.min(item.h + y, 28 - item.y) : item.h - north,
      };
    });
  }
  // Clamp the shared offset once, preserving gaps across the selection.
  for (const row of rows) {
    if (!ids.includes(row.id)) continue;
    x = Math.max(-row.x, Math.min(x, width - row.x - row.w));
    y = Math.max(-row.y, Math.min(y, 28 - row.y - row.h));
  }
  if (!x && !y) return rows;
  return changeFrames(rows, ids, landscape, item => ({ x: item.x + x, y: item.y + y }));
}
