import type { GridPoint } from "./batch-grid";
import { batchEdge } from "./batch-navigation";

type Position = { clientX: number; clientY: number };
type Drag = {
  pointer: number;
  move: (p: Position, release?: boolean) => void;
  finish: (accept: boolean) => void;
};

function bounds(host: HTMLElement) {
  const box = host.getBoundingClientRect();
  const label = host.querySelector("thead th")!.getBoundingClientRect();
  const first = host.querySelector<HTMLElement>("thead th[data-bt-col]")!;
  const pinned = getComputedStyle(first).position === "sticky";
  return {
    left: label.right,
    pinned: pinned ? first.getBoundingClientRect().right : label.right,
    right: box.left + host.clientLeft + host.clientWidth,
    top: label.bottom,
    bottom: box.top + host.clientTop + host.clientHeight,
  };
}

export function revealBatchCell(host: HTMLElement, point: GridPoint) {
  const el = host.querySelector<HTMLElement>(
    'td[data-bt-row="' + point.row + '"][data-bt-col="' + point.column + '"]',
  );
  if (!el) return;
  const b = el.getBoundingClientRect();
  const { pinned, right, top, bottom } = bounds(host);
  if (point.column === 0) host.scrollLeft = 0;
  else if (b.left < pinned) host.scrollLeft -= Math.ceil(pinned - b.left);
  else if (b.right > right) host.scrollLeft += Math.ceil(b.right - right);
  if (b.top < top) host.scrollTop -= Math.ceil(top - b.top);
  else if (b.bottom > bottom) host.scrollTop += Math.ceil(b.bottom - bottom);
}

// Binary search works even when the pointer is over a checkbox, the summary
// footer, outside the viewport or below the last row of a short final page.
function locate(
  nodes: HTMLCollectionOf<HTMLTableCellElement> | HTMLCollectionOf<HTMLTableRowElement>,
  start: number,
  axis: "bottom" | "right",
  value: number,
) {
  let lo = start,
    hi = nodes.length - 1;
  while (lo < hi) {
    const i = (lo + hi) >> 1;
    if (nodes[i].getBoundingClientRect()[axis] <= value) lo = i + 1;
    else hi = i;
  }
  return lo;
}

export function startBatchDrag(
  host: HTMLElement,
  target: HTMLElement,
  pointer: number,
  start: Position,
  origin: GridPoint,
  preview: (point: GridPoint) => void,
  complete: (accept: boolean, point: GridPoint) => void,
): Drag {
  const table = host.querySelector("table")!;
  const rows = table.tBodies[0].rows,
    cols = table.tHead!.rows[0].cells;
  const x0 = start.clientX,
    y0 = start.clientY;
  let last = origin,
    frame = 0,
    moved = false,
    ended = false,
    time = 0;
  function move(p: Position, release = false) {
    cancelAnimationFrame(frame);
    if (ended) return;
    const { clientX: x, clientY: y } = p;
    if (!moved && Math.hypot(x - x0, y - y0) < 3) return;
    moved = true;
    const { left, pinned, right, top, bottom } = bounds(host);
    const dx = origin.kind === "rows" ? 0 : batchEdge(x, pinned, right);
    const dy = origin.kind === "columns" ? 0 : batchEdge(y, top, bottom);
    // A pinned identity column can overlap several scrolled-out headers.
    // Its visual right edge no longer follows the order of those headers.
    const column =
      origin.kind === "rows"
        ? origin.column
        : pinned > left && x < pinned
          ? 0
          : locate(cols, 1, "right", Math.max(left, Math.min(x, right - 1))) - 1;
    const row =
      origin.kind === "columns"
        ? origin.row
        : Number(
            rows[locate(rows, 0, "bottom", Math.max(top, Math.min(y, bottom - 1)))].cells[0].dataset.btRow,
          );
    if (row !== last.row || column !== last.column) {
      last = { ...origin, row, column };
      if (!release) preview(last);
    }
    if (!release && (dx || dy))
      frame = requestAnimationFrame((now) => {
        if (ended) return;
        const amount = time ? Math.max(10, Math.min(55, now - time)) : 16;
        time = now;
        const sx = host.scrollLeft,
          sy = host.scrollTop;
        host.scrollBy(dx * amount * 1.45, dy * amount * 2.5);
        if (sx !== host.scrollLeft || sy !== host.scrollTop) move(p);
      });
  }
  const cancel = () => finish(false);
  function finish(accept: boolean) {
    if (ended) return;
    ended = true;
    cancelAnimationFrame(frame);
    window.removeEventListener("blur", cancel);
    window.removeEventListener("resize", cancel);
    if (target.hasPointerCapture(pointer)) target.releasePointerCapture(pointer);
    complete(accept, last);
  }
  target.setPointerCapture(pointer);
  window.addEventListener("blur", cancel);
  window.addEventListener("resize", cancel);
  return { pointer, move, finish };
}
