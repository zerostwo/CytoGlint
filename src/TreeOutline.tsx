import {SquareMinus, SquarePlus} from "lucide-react";
import type {KeyboardEvent} from "react";
import "./styles/TreeOutline.css";

const opened = <SquareMinus className="tree-fold" size={13} aria-hidden/>;
const closed = <SquarePlus className="tree-fold" size={13} aria-hidden/>;
export function TreeFold({open}: {open: boolean}) {
  return open ? opened : closed;
}

function parentRow(row:HTMLElement) {
  const container = row.closest(".tree-children");
  if (container?.parentElement?.matches(".experiment-plot-node"))
    return container.parentElement.querySelector<HTMLElement>(".experiment-plot");
  const owner = container?.previousElementSibling ?? container?.closest(".ncf-analysis")?.previousElementSibling;
  if (owner instanceof HTMLElement)
    return owner.matches("button,summary") ? owner : owner.querySelector<HTMLElement>(".experiment-root");
}

// Native summaries and buttons retain Enter, Space and their context menus.
// Navigate visible rows only. Leave modified keys to range selection and moves.
export function treeArrows(event: KeyboardEvent<HTMLDivElement>) {
  if (event.defaultPrevented || event.altKey || event.shiftKey || event.ctrlKey || event.metaKey ||
      !["ArrowUp","ArrowDown","ArrowLeft","ArrowRight","Home","End"].includes(event.key)) return;
  const row = event.target;
  if (!(row instanceof HTMLElement) || !row.matches("summary,button") || !event.currentTarget.contains(row)) return;
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
    "summary,button:enabled:not(.sample-expander,.tree-plot-fold,.tree-add,.icon-button,.tree-comp-handle)",
  )).filter(item => item.getClientRects().length);
  const index = rows.indexOf(row);
  if (index < 0) return;
  event.preventDefault();
  event.stopPropagation();
  const dir = event.key;
  if (dir === "Home" || dir === "End") return rows[dir==="Home" ? 0 : rows.length-1].focus();
  if (dir === "ArrowDown" || dir === "ArrowUp") return rows[index + (dir==="ArrowDown" ? 1 : -1)]?.focus();
  // Activating a sample or plot and folding its children are separate actions.
  const control = row.matches(".experiment-plot")
    ? row.parentElement?.querySelector<HTMLButtonElement>(":scope > .tree-plot-fold") ?? row
    : row.matches(".ncf-tube")
      ? row.parentElement?.querySelector<HTMLButtonElement>(":scope > .sample-expander") ?? row
      : row.querySelector<HTMLButtonElement>(":scope > .sample-expander") ?? row;
  const branch = row.matches("summary") ? row.parentElement as HTMLDetailsElement : null;
  const open = branch?.open ?? (control.hasAttribute("aria-expanded") ? control.ariaExpanded==="true" : undefined);
  if (open !== undefined && open !== (dir==="ArrowRight")) {
    control.click();
  } else if (dir==="ArrowRight") {
    const child = rows[index+1];
    if (open && child && parentRow(child) === row) child.focus();
  } else {
    parentRow(row)?.focus();
  }
}
