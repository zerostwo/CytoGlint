import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { nextCell, spanRange } from "./statistics-range";
import type { CellPoint, Selection } from "./PlotStatisticsData";

type Drag = {
  id: number;
  move: (x: number, y: number, release?: boolean) => void;
  finish: (accept: boolean) => void;
};
type Pick = { token: object; range: Selection };

function speed(value: number, lo: number, hi: number) {
  const band = Math.min(14, (hi - lo) / 4);
  if (value < lo + band) return -Math.min(32, Math.ceil((lo + band - value) * 2));
  if (value > hi - band) return Math.min(32, Math.ceil((value - hi + band) * 2));
  return 0;
}

export function useStatisticsRange(
  token: object,
  rows: number,
  cols: number,
  locked: boolean,
  rowLabels = false,
  tapToSelect = rowLabels,
) {
  const grid = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [saved, save] = useState<Pick>();
  const [trial, preview] = useState<Pick>();
  const current = trial ?? saved;
  const range = current?.token === token ? current.range : undefined;
  // Never use row indices from another sample, layer order or column layout.
  useLayoutEffect(() => {
    save(undefined);
    return () => drag.current?.finish(false);
  }, [token, rows, cols, locked]);

  const start = (e: PointerEvent<HTMLDivElement>) => {
    if (!rows || locked || drag.current || !e.isPrimary || e.button !== 0) return;
    const host = e.currentTarget;
    const target = (e.target as Element).closest<HTMLElement>("[data-c]");
    if (!target || !host.contains(target)) return;
    const rowHeader = rowLabels && target.getAttribute("scope") === "row";
    const header = !rowHeader && target.tagName === "TH";
    const origin = { r: Number(target.dataset.r ?? 0), c: Number(target.dataset.c) };
    const anchor = e.shiftKey && range ? range.anchor : origin;
    const selection = (point: CellPoint) => ({
      token,
      range: spanRange(anchor, point, rows, cols, header ? "columns" : rowHeader ? "rows" : "cells"),
    });
    // On a touch screen allow native scrolling of the read-only matrix.
    // Commit on tap only. A swipe generates pointercancel instead of click.
    if (tapToSelect && e.pointerType === "touch") return;
    e.preventDefault();
    host.focus({ preventScroll: true });
    const id = e.pointerId;
    host.setPointerCapture(id);
    let point = origin,
      frame = 0;
    const initialX = e.clientX,
      initialY = e.clientY;
    let moving = false;
    const move = (x: number, y: number, release = false) => {
      cancelAnimationFrame(frame);
      if (!moving && Math.hypot(x - initialX, y - initialY) < 3) return;
      moving = true;
      const box = host.getBoundingClientRect();
      const left = box.left,
        right = left + host.clientWidth;
      const head = host.querySelector("th")!.getBoundingClientRect();
      const top = head.bottom,
        bottom = box.top + host.clientHeight;
      // The left scroll target is the edge of the moving data, just
      // beside the pinned name. A direct click still selects the name.
      const edge = Math.min(head.right, right - 1);
      const dx = rowHeader ? 0 : speed(x, edge, right),
        dy = header ? 0 : speed(y, top, bottom);
      const hitLeft = rowLabels || (host.scrollLeft > 0 && origin.c !== 0) ? edge : left;
      const px = rowHeader ? left + 2 : Math.max(hitLeft + 1, Math.min(right - 1, x));
      const py = header ? head.top + head.height / 2 : Math.max(top + 1, Math.min(bottom - 1, y));
      const cell = document.elementFromPoint(px, py)?.closest<HTMLElement>("[data-c]");
      if (cell && host.contains(cell)) {
        const next = { r: Number(cell.dataset.r ?? 0), c: Number(cell.dataset.c) };
        if (next.r !== point.r || next.c !== point.c) {
          point = next;
          if (!release) preview(selection(point));
        }
      }
      // Continue while held still at the edge, and hit-test after each scroll.
      if (!release && (dx || dy))
        frame = requestAnimationFrame(() => {
          const sx = host.scrollLeft,
            sy = host.scrollTop;
          host.scrollBy(dx, dy);
          if (sx !== host.scrollLeft || sy !== host.scrollTop) move(x, y);
        });
    };
    const cancel = () => finish(false);
    const finish = (accept: boolean) => {
      if (drag.current?.id !== id) return;
      drag.current = null;
      cancelAnimationFrame(frame);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("resize", cancel);
      if (host.hasPointerCapture(id)) host.releasePointerCapture(id);
      if (accept) save(selection(point));
      preview(undefined);
    };
    window.addEventListener("blur", cancel);
    window.addEventListener("resize", cancel);
    drag.current = { id, move, finish };
    preview(selection(point));
  };

  const stop = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id === e.pointerId) drag.current.finish(false);
  };
  const events = {
    onClick(e: React.MouseEvent<HTMLDivElement>) {
      if (
        !tapToSelect ||
        locked ||
        !rows ||
        (e.nativeEvent as globalThis.PointerEvent).pointerType !== "touch"
      )
        return;
      const target = (e.target as Element).closest<HTMLElement>("[data-c]");
      if (!target || !e.currentTarget.contains(target)) return;
      const point = { r: Number(target.dataset.r ?? 0), c: Number(target.dataset.c) };
      const mode =
        target.getAttribute("scope") === "row" ? "rows" : target.tagName === "TH" ? "columns" : "cells";
      if (!rowLabels) e.currentTarget.focus({ preventScroll: true });
      save({ token, range: spanRange(point, point, rows, cols, mode) });
    },
    onPointerDown: start,
    onPointerMove(e: PointerEvent<HTMLDivElement>) {
      if (drag.current?.id === e.pointerId) drag.current.move(e.clientX, e.clientY);
    },
    onPointerUp(e: PointerEvent<HTMLDivElement>) {
      if (drag.current?.id !== e.pointerId) return;
      drag.current.move(e.clientX, e.clientY, true);
      drag.current.finish(true);
    },
    onLostPointerCapture: stop,
    onPointerCancel: stop,
  };
  function navigate(e: KeyboardEvent<HTMLDivElement>) {
    if (!rows || locked || e.altKey || e.nativeEvent.isComposing || e.defaultPrevented) return;
    if (e.key === "Escape") {
      e.preventDefault();
      if (drag.current) drag.current.finish(false);
      else save(undefined);
      return;
    }
    if (drag.current) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const previous = range?.end ?? { r: 0, c: 0 };
    const anchor = range?.anchor ?? previous;
    if ((ctrl && e.key.toLowerCase() === "a") || (e.key === " " && (ctrl || e.shiftKey))) {
      e.preventDefault();
      const mode = e.key !== " " || (ctrl && e.shiftKey) ? "all" : ctrl ? "columns" : "rows";
      save({ token, range: spanRange(anchor, previous, rows, cols, mode) });
      return;
    }
    const host = e.currentTarget;
    const h = host.querySelector("th")!.offsetHeight;
    const page = Math.max(
      1,
      Math.floor((host.clientHeight - h) / (host.querySelector("td")?.offsetHeight || h)),
    );
    const end = nextCell(previous, e.key, rows, cols, ctrl, page);
    if (!end) return;
    e.preventDefault();
    save({ token, range: { anchor: e.shiftKey ? anchor : end, end } });
    const cell = host.querySelector<HTMLElement>('td[data-r="' + end.r + '"][data-c="' + end.c + '"]');
    if (!cell) return;
    // Keep the endpoint visible beside the frozen column. Do not scroll the worksheet.
    const b = cell.getBoundingClientRect(),
      view = host.getBoundingClientRect();
    const left = host.querySelector("th")!.getBoundingClientRect().right;
    if (end.c === 0) host.scrollLeft = 0;
    else if (b.left < left) host.scrollLeft -= Math.ceil(left - b.left);
    else if (b.right > view.left + host.clientWidth)
      host.scrollLeft += Math.ceil(b.right - view.left - host.clientWidth);
    if (b.top < view.top + h) host.scrollTop -= Math.ceil(view.top + h - b.top);
    else if (b.bottom > view.top + host.clientHeight)
      host.scrollTop += Math.ceil(b.bottom - view.top - host.clientHeight);
  }
  return { grid, range, events, navigate, dragging: !!trial };
}
