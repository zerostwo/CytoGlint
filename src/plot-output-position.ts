// Attach the menu to the split button so there is no dead gap for the pointer.
// Keep the trigger usable even when the list must scroll on a short screen.
export function outputPosition(
  anchor: Pick<DOMRect, "top" | "bottom" | "left" | "right">,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
  alignRight: boolean,
  beside = false,
) {
  // A menu bar should open beside its parent when there is room.
  // Fall back to the same above/below placement as a tile on small screens.
  if (beside && (anchor.right + width <= viewportWidth - 4 || anchor.left - width >= 4)) {
    const maxHeight = Math.max(0, viewportHeight - 8);
    const left = anchor.right + width <= viewportWidth - 4 ? anchor.right : anchor.left - width;
    const top = Math.max(4, Math.min(anchor.top, viewportHeight - height - 4));
    return { left, top, maxHeight };
  }
  const spaceAbove = Math.max(0, anchor.top - 4);
  const spaceBelow = Math.max(0, viewportHeight - 4 - anchor.bottom);
  const above = spaceBelow < height && spaceAbove > spaceBelow;
  const maxHeight = above ? spaceAbove : spaceBelow;
  const offset = alignRight ? anchor.right - width : anchor.left;
  const left = Math.max(4, Math.min(offset, viewportWidth - width - 4));
  const top = above ? anchor.top - Math.min(height, maxHeight) : anchor.bottom;
  return { left, top, maxHeight };
}
