import { useLayoutEffect, useRef } from "react";
import { outputPosition } from "./plot-output-position";

// Hold an open branch while the pointer crosses other rows diagonally.
// Switching rows waits for a short pause. Click and keyboard are immediate.
export function useSubmenuHover() {
  const timer = useRef<number | undefined>(undefined);
  const cancel = () => window.clearTimeout(timer.current);
  useLayoutEffect(() => cancel, []);
  const schedule = (change: () => void) => {
    cancel();
    timer.current = window.setTimeout(change, 150);
  };
  return { schedule, cancel };
}

// Use the panel edges horizontally (no gap) and the trigger edge vertically.
// On a narrow screen the child scrolls above/below the trigger instead.
export function placePlotSubmenu(parent: HTMLElement, trigger: HTMLElement, child: HTMLElement, previous?: HTMLElement) {
  const panel = parent.getBoundingClientRect();
  const row = trigger.getBoundingClientRect();
  if (row.bottom <= panel.top || row.top >= panel.bottom) return false;
  // Measure scrollHeight in place. Temporarily removing the height cap
  // resets scrollTop and makes the last commands unreachable on short screens.
  const position = outputPosition(
    {left: panel.left, right: panel.right, top: row.top, bottom: row.bottom},
    child.offsetWidth, Math.min(window.innerHeight - 16, child.scrollHeight + 2),
    window.innerWidth, window.innerHeight, false, true,
  );
  // Keep a left-opening cascade going left when the third panel fits.
  if (previous && previous.getBoundingClientRect().left > panel.left && panel.left >= child.offsetWidth + 4) {
    position.left = panel.left - child.offsetWidth;
  }
  child.style.left = position.left + "px";
  child.style.top = position.top + "px";
  child.style.maxHeight = position.maxHeight >= window.innerHeight - 8 ? "" : position.maxHeight + "px";
  return true;
}
