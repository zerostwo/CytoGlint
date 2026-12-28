import {SquareMinus, SquarePlus} from "lucide-react";
import type {KeyboardEvent} from "react";
import "./styles/TreeOutline.css";

export function TreeFold({open}: {open: boolean}) {
  const Icon = open ? SquareMinus : SquarePlus;
  return <Icon className="tree-fold" size={13} aria-hidden/>;
}

// Native summaries and buttons retain Enter, Space and their context menus.
// Navigate visible rows only. Leave modified keys to range selection and moves.
export function treeArrows(event: KeyboardEvent<HTMLDivElement>) {
  if (event.defaultPrevented || event.altKey || event.shiftKey || event.ctrlKey || event.metaKey ||
      !["ArrowUp","ArrowDown","ArrowLeft","ArrowRight","Home","End"].includes(event.key)) return;
  const row = event.target;
  if (!(row instanceof HTMLElement) || !row.matches("summary,button") || !event.currentTarget.contains(row)) return;
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
    "summary,button:enabled:not(.sample-expander,.tree-add,.icon-button,.tree-comp-handle)",
  )).filter(item => item.getClientRects().length);
  const index = rows.indexOf(row);
  if (index < 0) return;
  event.preventDefault();
  event.stopPropagation();
  const dir = event.key;
  if (dir === "Home" || dir === "End") return rows[dir==="Home" ? 0 : rows.length-1].focus();
  if (dir === "ArrowDown" || dir === "ArrowUp") return rows[index + (dir==="ArrowDown" ? 1 : -1)]?.focus();
  const branch = row.matches("summary") ? row.parentElement as HTMLDetailsElement : null;
  const open = branch?.open ?? (row.hasAttribute("aria-expanded") ? row.ariaExpanded==="true" : undefined);
  if (open !== undefined && open !== (dir==="ArrowRight")) {
    row.click();
  } else if (dir==="ArrowRight") {
    if (open) rows[index+1]?.focus();
  } else {
    const container = row.closest(".tree-children");
    const parent = container?.previousElementSibling ?? container?.closest(".ncf-analysis")?.previousElementSibling;
    if (parent instanceof HTMLElement) {
      (parent.matches("button,summary") ? parent : parent.querySelector<HTMLElement>(".experiment-root"))?.focus();
    }
  }
}
