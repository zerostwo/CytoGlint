export type PlateCommands = {
  view: () => void;
  list?: () => void;
  renameLayout?: () => import("./plate-edit").RenameLayout;
};
export type PlateControl = {
  open: boolean;
  change: (open:boolean) => void;
  commands?: import("react").Ref<PlateCommands | null>;
};
// Percentages refer to the original 560px normal size, independently of
// how far the manual range extends below 50%. Keep prior sizes pixel-exact.
const normalTile = 560;
const minimumZoom = 33;
const maximumZoom = 150;
export const zoomPixels = (percent:number) => !Number.isFinite(percent) || percent <= 0
  ? 0 : Math.round(Math.max(minimumZoom, Math.min(maximumZoom,percent)) * normalTile / 100);
export const zoomPercent = (width:number) => !Number.isFinite(width) || width <= 0
  ? 0 : Math.max(minimumZoom, Math.min(maximumZoom,Math.round(width * 100 / normalTile)));
export const minimumTile = zoomPixels(minimumZoom);
export const maximumTile = zoomPixels(maximumZoom);
export const defaultTile = zoomPixels(45);
// Zero represents an explicit Auto selection. The slider also accepts odd pixel widths.
export function initialTile(stored: string | null) {
  if (stored === "0") return 0;
  const n = Number(stored);
  return Number.isInteger(n) && n >= minimumTile && n <= maximumTile ? n : defaultTile;
}
// Scale the actual tile, including automatically sized sheets. Do not
// increase an already smaller auto-fit tile or promise an impossible step.
export function compactTile(width:number) {
  if (!Number.isFinite(width) || width <= minimumTile) return;
  return Math.min(maximumTile, Math.max(minimumTile, Math.round(width * 2 / 3)));
}
export function stepZoom(width:number, direction: -1 | 1) {
  // Auto-fit may be outside the manual range. Only move in the requested direction.
  if (width > 0 && width < minimumTile) return direction === 1 ? minimumTile : 0;
  if (width > maximumTile) return direction === -1 ? maximumTile : 0;
  return zoomPixels((zoomPercent(width) || 100) + direction);
}
export function zoomChoices(value:number) {
  const items = [minimumZoom, 35, 40, 45, 50, 60, 70, 75, 80, 90, 100, 110, 120, 125, 130, 140, maximumZoom];
  if (value && !items.includes(value)) items.push(value);
  return items.sort((a,b)=>a-b);
}

// Auto-fit can lie outside the manual 33–150% range. Only the thumb is
// clamped. Never snap to the opposite direction at a boundary.
export function plotScale(size: number, measured: number) {
  const manual = size > 0;
  const width = manual ? size : Number.isFinite(measured) && measured > 0 ? measured : 0;
  const step = (direction: -1 | 1) => {
    const next = stepZoom(width, direction);
    return next && (!width || (next - width) * direction > 0) ? next : undefined;
  };
  return {
    manual,
    pixels: Math.round(width),
    percent: Math.round(width * 100 / normalTile),
    thumb: Math.min(maximumTile, Math.max(minimumTile, Math.round(width) || zoomPixels(100))),
    smaller: step(-1),
    larger: step(1),
  };
}
