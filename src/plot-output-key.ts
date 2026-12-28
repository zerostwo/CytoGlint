import type { KeyboardEvent as ReactKey } from "react";
import { studioShortcut } from "./studio-shortcuts.ts";

// Reuse the enabled bitmap action so keyboard and pointer commands take the
// same snapshot, close the same menu and obey the same plot readiness checks.
export function copyPlotFromMenu(event: ReactKey<HTMLElement>) {
  if (event.defaultPrevented || studioShortcut(event.nativeEvent) !== "Ctrl C") return false;
  if (!(event.target instanceof Element) ||
      event.target.closest("input,textarea,select,[contenteditable=true]") ||
      window.getSelection()?.toString()) return false;
  const button = event.currentTarget.querySelector<HTMLButtonElement>(
    'button[data-plot-quick=image],button[data-mode=image]',
  );
  if (!button) return false;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat && !button.disabled) button.click();
  return true;
}
