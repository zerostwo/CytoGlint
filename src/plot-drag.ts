import type { DragEvent } from "react";

const mime = "application/x-flow-plot";

// Positions belong to the original grid slots. Using the translated event
// target instead makes the insertion point oscillate under a stationary mouse.
export function followPlot(e: DragEvent<HTMLElement>, commit: (id: string) => Promise<boolean>) {
  const tile = e.currentTarget.closest<HTMLElement>(".plot-tile");
  const grid = tile?.closest<HTMLElement>(".plots-grid");
  if (!grid || !tile) return;
  const rect = tile.getBoundingClientRect();
  e.dataTransfer.setDragImage(tile, e.clientX - rect.left, e.clientY - rect.top);
  const tiles = Array.from(grid.querySelectorAll<HTMLElement>(":scope > .plot-tile")).filter(
    (t) => t.dataset.sampleId === tile.dataset.sampleId,
  );
  const from = tiles.indexOf(tile);
  if (from < 0 || tiles.length < 2) return;
  // Keep the native drop target fixed as cards slide past the pointer.
  // Chromium cancels a drop if the hit element changes after the last dragover.
  const root = grid.getBoundingClientRect();
  const sx = grid.scrollLeft,
    sy = grid.scrollTop;
  const slots = tiles.map((t) => t.getBoundingClientRect());
  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  // Start after native drag initialization, before the first accepted
  // dragover. Changing the target during dragstart can abort the native
  // drag, and changing it on dragover can invalidate the ensuing drop.
  // The native handoff cancels the pointer before hit-testing the first
  // destination. A one-step drag may have no second dragover if we wait
  // until dragenter to change the hit target. Keep that event as a fallback.
  const arm = () => grid.classList.add("plot-drag-active");
  document.addEventListener("pointercancel", arm, { ...options, once:true });
  document.addEventListener("dragenter", arm, { ...options, once:true });
  const title = tile.querySelector(".plot-titlebar");
  let index = -1;
  const order = (to: number) => {
    const next = tiles.slice();
    next.splice(from, 1);
    next.splice(to, 0, tile);
    return next;
  };
  const show = (to: number) => {
    if (index === to) return;
    index = to;
    const moving = to >= 0 && to !== from;
    title?.classList.toggle("plot-reorder-target", moving);
    tile.classList.toggle("plot-insertion", moving);
    const next = moving ? order(to) : tiles;
    tiles.forEach((node, i) => {
      const dest = slots[next.indexOf(node)],
        src = slots[i];
      // Animate cards returning to their slot as well. Leave stationary
      // cards out of the compositor promotion and transition.
      node.classList.toggle("plot-shifting", moving && (dest !== src || !!node.style.translate));
      node.style.translate = dest === src ? "" : dest.left - src.left + "px " + (dest.top - src.top) + "px";
    });
  };
  const clear = () => {
    events.abort();
    grid.classList.remove("plot-drag-active");
    show(-1);
  };
  const slot = (event: globalThis.DragEvent) => {
    if (
      !event.dataTransfer?.types.includes(mime) ||
      !grid.isConnected ||
      !grid.contains(event.target as Node)
    )
      return -1;
    const area = grid.getBoundingClientRect();
    if (area.width !== root.width || area.height !== root.height) return -1;
    const x = event.clientX - area.left + root.left + grid.scrollLeft - sx;
    const y = event.clientY - area.top + root.top + grid.scrollTop - sy;
    return slots.findIndex((r) => x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1);
  };
  document.addEventListener(
    "dragover",
    (event) => {
      const to = slot(event);
      show(to);
      if (to < 0) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer!.dropEffect = "move";
    },
    options,
  );
  document.addEventListener(
    "dragleave",
    (event) => {
      if (!event.relatedTarget || !grid.contains(event.relatedTarget as Node)) show(-1);
    },
    options,
  );
  document.addEventListener(
    "drop",
    (event) => {
      const to = slot(event);
      events.abort();
      grid.classList.remove("plot-drag-active");
      if (to < 0) return clear(); // keep report and statistics drops intact
      event.preventDefault();
      event.stopPropagation();
      if (to === from || event.dataTransfer?.getData(mime) !== tile.dataset.plotId) return clear();
      show(to);
      // Keep the preview until React moves the keyed nodes, then clear transforms
      // in the same frame, before the new positions can be painted twice.
      const next = order(to);
      const observer = new MutationObserver(() => {
        const now = Array.from(grid.querySelectorAll<HTMLElement>(":scope > .plot-tile")).filter(
          (t) => t.dataset.sampleId === tile.dataset.sampleId,
        );
        if (!grid.isConnected || next.every((n, i) => n === now[i])) finish();
      });
      observer.observe(grid, { childList: true });
      let timer = 0;
      let finished = false;
      function finish() {
        finished = true;
        observer.disconnect();
        clearTimeout(timer);
        clear();
      }
      void commit(tiles[to].dataset.plotId!).then((ok) => {
        if (!ok) finish();
        else if (!finished) timer = window.setTimeout(finish, 500);
      }, finish);
    },
    options,
  );
  document.addEventListener("dragend", clear, options);
  window.addEventListener("blur", clear, options);
  window.addEventListener("resize", clear, options);
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape") clear();
    },
    options,
  );
}
