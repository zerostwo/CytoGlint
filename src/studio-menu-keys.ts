import type { KeyboardEvent as ReactKey } from "react";

// Only click a command on the focused menu page. Reuse the item's focus
// restoration, disabled state and confirmation path, including for File.
export function runMenuShortcut(e: ReactKey<HTMLElement>, chord?: string) {
  if (!chord || e.defaultPrevented || !(e.target instanceof HTMLButtonElement) ||
      e.target.parentElement !== e.currentTarget || window.getSelection()?.toString()) return false;
  const item = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>(":scope > button[data-menu-shortcut]"))
    .find(button => button.dataset.menuShortcut === chord);
  if (!item) return false;
  e.preventDefault();
  e.stopPropagation();
  if (!e.repeat && !item.disabled) item.click();
  return true;
}

// The File menu is adjacent to the nav, in the brand group. Keep their
// native buttons and menu focus behavior when passing between headings.
export function moveMenu(
  e: ReactKey,
  current: HTMLElement,
  close?: () => void,
) {
  if (
    e.defaultPrevented ||
    e.nativeEvent.isComposing ||
    e.altKey ||
    e.shiftKey ||
    e.metaKey ||
    e.ctrlKey
  )
    return;
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  const header = current.closest(".ff-studio .workbench-titlebar");
  if (!header) return;
  const headings = Array.from(
    header.querySelectorAll<HTMLButtonElement>(
      "button.ff-file-menu:enabled, .studio-menus button.studio-menu:enabled",
    ),
  ).filter((b) => b.getClientRects().length);
  const index = headings.findIndex((b) => b === current);
  if (index < 0 || headings.length < 2) return;
  e.preventDefault();
  e.stopPropagation();
  const target =
    headings[
      (index + headings.length + (e.key === "ArrowLeft" ? -1 : 1)) %
        headings.length
    ];
  close?.();
  target.focus();
  if (close) target.click();
}
