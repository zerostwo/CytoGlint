import { fitIdentifier } from "./fit-identifier.ts";
// Label layout uses CSS pixels. Store offsets as fractions of the plot area
// so they follow the gate when the grid or viewport changes size.
type Point = readonly [number, number];
type Area = { left: number; top: number; width: number; height: number };
export type LabelOffsets = ReadonlyMap<string, Point>;
export type LabelBox = Area & { id: string; anchor: Point; nameWidth?: number; fullLabel?: string; compactLabel?: string };
export type LabelDrag = { pointerId: number; box: LabelBox; start: Point };

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

export function labelBox(
  id: string,
  anchor: Point,
  textWidth: number,
  textHeight: number,
  area: Area,
  offset: Point = [0, 0],
): LabelBox {
  const width = Math.min(area.width, textWidth + 10);
  const height = Math.min(area.height, textHeight);
  const left = clamp(
    anchor[0] + 4 + offset[0] * area.width,
    area.left,
    area.left + area.width - width,
  );
  const top = clamp(
    anchor[1] + 4 + offset[1] * area.height,
    area.top,
    area.top + area.height - height,
  );
  return { id, anchor, left, top, width, height };
}

// Keep the complete percentage together. A partial number could imply a different
// population. If even that cannot fit, keep the name and offer the full label on hover.
export function fitGateLabel(name: string, value: string, width: number, measure: (s: string) => number) {
  const full = [name, value].filter(Boolean).join(" · ");
  if (measure(full) <= width) return { text: full, name };
  const suffix = value ? " · " + value : "";
  const compact = name && fitIdentifier(name, width, s => measure(s + suffix), true);
  if (compact) return { text: compact + suffix, name: compact, full };
  if (value && measure(value) <= width) return { text: value, name: "", full };
  const brief = fitIdentifier(name || "…", width, measure, true);
  return { text: brief, name: name ? brief : "", full };
}

// A narrower column must still identify the gate and show the entire value.
// Preserve the original anchor so dragging from a packed row uses the same
// coordinate system as the saved offset, including for quadrant labels.
export function compactGateLabel(box: LabelBox, name: string, value: string, width: number, measure: (s: string) => number) {
  if (box.width <= width) return box;
  const label = fitGateLabel(name, value, width - 10, measure);
  if (!label.text || (name && (!label.name || label.name === "…")) ||
      (value && !label.text.endsWith(value))) return;
  return {
    ...box, width: measure(label.text) + 10, compactLabel: label.text, fullLabel: label.full,
    nameWidth: box.nameWidth === undefined ? undefined : measure(label.name),
  };
}

// On an unnamed gate the percentage takes the place of the editable name.
// A hidden or truncated existing name must not expand its click target.
export function hitsGateName(box: LabelBox, x: number, unnamed = false) {
  const dx = x - box.left - 5;
  const width = unnamed ? box.width - 10 : box.nameWidth;
  return width != null && dx >= 0 && dx < width;
}

export function labelAt(
  boxes: LabelBox[],
  [x, y]: Point,
  handles: readonly Point[] = [],
) {
  // The last painted label is on top.
  for (let i = boxes.length - 1; i >= 0; i--) {
    const b = boxes[i];
    if (x < b.left || x > b.left + b.width || y < b.top || y > b.top + b.height)
      continue;
    // The painted handle (4px radius plus its stroke) is above the label.
    // Its extended 8px hit area must not steal a drag on visible text.
    if (handles.some(([hx, hy]) => Math.hypot(hx - x, hy - y) <= 5)) return;
    return b;
  }
}

export function draggedOffset(
  { box, start }: LabelDrag,
  point: Point,
  area: Area,
): Point | undefined {
  const dx = point[0] - start[0],
    dy = point[1] - start[1];
  if (Math.hypot(dx, dy) <= 4) return;
  // Start from the visible box, including any clamping at the plot edge.
  const left = clamp(
    box.left + dx,
    area.left,
    area.left + area.width - box.width,
  );
  const top = clamp(
    box.top + dy,
    area.top,
    area.top + area.height - box.height,
  );
  return [
    (left - box.anchor[0] - 4) / area.width,
    (top - box.anchor[1] - 4) / area.height,
  ];
}

const gap = 2;
type Caption = { box: LabelBox; fixed: boolean };

// At each candidate height, merge occupied spans from left to right. The
// nearest free rectangle touches an obstacle, an edge or the preferred y.
function place(box: LabelBox, occupied: Area[], area: Area, rows?: number[]) {
  const verticalGap = rows ? 0 : gap;
  const right = area.left + area.width;
  const bottom = area.top + area.height;
  const tops = rows ?? new Set([
    box.top,
    ...occupied.flatMap(b => [b.top + b.height + gap, b.top - box.height - gap]),
  ]);
  let best: LabelBox | undefined;
  let distance = Infinity;
  for (const top of tops) {
    if (top < area.top || top + box.height > bottom) continue;
    const dy = (top - box.top) ** 2;
    if (dy >= distance) continue;
    let start = area.left;
    function consider(end: number) {
      if (end - start < box.width) return;
      const last = end - box.width;
      // In a crowded plot, fill from the edges so a second label can fit.
      const left = rows
        ? (Math.abs(start - box.left) <= Math.abs(last - box.left) ? start : last)
        : clamp(box.left, start, last);
      const score = dy + (left - box.left) ** 2;
      if (score < distance) {
        distance = score;
        best = { ...box, left, top };
      }
    }
    for (const b of occupied) {
      if (top >= b.top + b.height + verticalGap || b.top >= top + box.height + verticalGap) continue;
      consider(b.left - gap);
      start = Math.max(start, b.left + b.width + gap);
    }
    consider(right);
    if (distance === 0) return box;
  }
  return best;
}

// Align dense rows so the square grips fall in the whitespace between lines.
// The top and bottom padding are part of each caption's hit area.
function compactRows(height: number, area: Area, handles: readonly Point[], count: number) {
  const levels = [...new Set(handles.map(([, y]) => y))].sort((a,b) => a - b);
  // Each row has its own padding. Reduce the extra spacing only if needed
  // to keep the same number of rows with the handles in between them.
  for (let margin = 3; margin >= 1; margin--) {
    for (let spacing = gap; spacing >= 0; spacing--) {
      const rows: number[] = [];
      let top = area.top;
      for (let i = 0; i < count; i++) {
        for (const y of levels) {
          if (y - margin >= top + height) break;
          top = Math.max(top, y + margin);
        }
        if (top + height > area.top + area.height) break;
        rows.push(top);
        top += height + spacing;
      }
      if (rows.length === count) return rows;
    }
  }
}

/** Manual placements are immutable. Try local displacements first. If those
 * fragment the space, retry in rows, placing wide captions first. Keep the
 * original paint and hit-test order, even if some captions cannot fit. */
export function layoutLabels(
  entries: Caption[], area: Area, handles: readonly Point[] = [], reserved?: Area,
  refit?: (index: number, width: number) => LabelBox | undefined,
): LabelBox[] {
  const pinned = entries.filter(e => e.fixed).map(e => e.box);
  const indices = entries.flatMap((e, i) => e.fixed ? [] : [i]);
  const original = entries.map(e => e.box);
  // On a small plot even a single caption can cover a resize handle.
  if (!indices.length || (entries.length < 2 && !reserved && !handles.length)) return original;
  const height = original.reduce((max, b) => Math.max(max, b.height), 0);
  const grips = handles.filter(([x,y]) => x >= area.left && x <= area.left + area.width && y >= area.top && y <= area.top + area.height);
  const obstacles = grips.map(([x, y]) => ({ left: x - 2, top: y - 2, width: 4, height: 4 }));
  // For very large imports, search only one y per row on collisions.
  const large = entries.length > 64;
  function arrange(compact: boolean, dense?: LabelBox[]) {
    const boxes = (dense ?? original).slice();
    const occupied: Area[] = compact && !dense ? pinned.slice() : [...pinned, ...obstacles];
    if (reserved) occupied.push(reserved);
    let rows: number[] | undefined;
    let trim = 0;
    if (dense) {
      const line = indices.reduce((max, i) => Math.max(max, boxes[i].height), 0);
      const count = Math.min(indices.length, Math.floor(area.height / line));
      rows = compactRows(line, area, grips, count) ?? compactRows(line, area, [], count);
    } else if (compact || large) {
      const count = Math.floor((area.height + gap) / (height + gap));
      rows = compactRows(height, area, grips, count);
      if (compact && !rows && height >= 15) {
        // Only reclaim background padding. Never shrink text or pinned boxes.
        rows = compactRows(height - 3, area, grips, count);
        if (rows) trim = 3;
      }
      rows ??= compactRows(height, area, [], count);
    }
    let missed = 0;
    for (const i of indices) {
      const source = boxes[i];
      const box = trim ? { ...source, height: Math.max(1, source.height - trim) } : source;
      if (!compact && !occupied.some(b =>
        box.left < b.left + b.width + gap && box.left + box.width + gap > b.left &&
        box.top < b.top + b.height + gap && box.top + box.height + gap > b.top
      )) {
        occupied.push(box);
        continue;
      }
      occupied.sort((a, b) => a.left - b.left);
      const next = place(box, occupied, area, rows);
      if (!next) missed++;
      boxes[i] = next ?? box;
      occupied.push(boxes[i]);
    }
    return { boxes, missed };
  }
  const local = arrange(false);
  if (!local.missed) return local.boxes;
  indices.sort((a, b) => original[b].width - original[a].width);
  const packed = arrange(true);
  const best = packed.missed < local.missed ? packed : local;
  if (!best.missed || !refit || large) return best.boxes;

  // Screen-only fallback for small, crowded plots. The normal rows reserve
  // 6px of padding plus a gap. Reclaim whitespace before shortening names.
  // Adopt a new layout only if *every* automatic label fits. Never move a
  // manual label or reduce the font, and bound retries during pointer moves.
  for (let columns = 1; columns <= Math.min(4, indices.length); columns++) {
    const width = (area.width + gap) / columns - gap;
    const fitted = original.slice();
    for (const i of indices) {
      if (fitted[i].width <= width) continue;
      const box = refit(i, width);
      if (!box) return best.boxes;
      fitted[i] = box;
    }
    indices.sort((a, b) => fitted[b].width - fitted[a].width);
    for (const padding of [0, 3, 5]) {
      const dense = fitted.map((box, i) => entries[i].fixed || !padding || box.height < 15
        ? box : { ...box, height: box.height - padding });
      const trial = arrange(true, dense);
      if (!trial.missed) return trial.boxes;
    }
  }
  return best.boxes;
}
