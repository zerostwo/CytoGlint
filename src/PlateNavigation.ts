import { dimensions, type PlateType } from "./plate-view.ts";

// Grid coordinates include the row/column headers and the corner ("all").
// The unused part of a small plate's 8×12 reference grid is never focusable.
export function plateStep(type: PlateType, from: string, key: string, command: boolean, extend: boolean) {
  const [rows, cols] = dimensions(type);
  const match = from === "all" ? null : /^([A-P])?(\d+)?$/.exec(from);
  let row = match?.[1] ? match[1].charCodeAt(0) - 64 : 0;
  let col = Number(match?.[2] ?? 0);
  const minimum = extend && row && col ? 1 : 0;
  switch (key) {
    case "ArrowUp": row = Math.max(minimum, row - 1); break;
    case "ArrowDown": row = Math.min(rows, row + 1); break;
    case "ArrowLeft": col = Math.max(minimum, col - 1); break;
    case "ArrowRight": col = Math.min(cols, col + 1); break;
    case "Home":
      col = 1;
      if (command) row = 1;
      break;
    case "End":
      col = cols;
      if (command) row = rows;
      break;
    default: return;
  }
  return ((row ? String.fromCharCode(row + 64) : "") + (col || "")) || "all";
}

// Filter the ordered physical wells so a header can never include a grey
// placeholder, and the preview keeps the selected row/column direction.
export function plateHeaderWells(valid: string[], header: string) {
  if (header === "all") return valid;
  return valid.filter(w => w[0] === header || w.slice(1) === header);
}

// Display only. Identity is the sample object in this well, never its name.
export function stepTube<T>(tubes: T[], current: T, key: string) {
  const i = tubes.indexOf(current);
  const by = key === "PageDown" ? 1 : key === "PageUp" ? -1 : 0;
  if (!by || i < 0 || tubes.length < 2) return;
  return tubes[(i + by + tubes.length) % tubes.length];
}
