// The engine tests full event rows. Scatter points are a projection, so even
// gates on unrelated channels must use acquisition indices rather than XY.
export type DisplayMasks = {
  sample_id: string;
  indices_count: number;
  masks: Record<string, string>;
};
export type EventLayer = { id: string; color: string };
type Input = { id: string; indices: number[]; count: number };
export function indexRows(plots: Input[]) {
  const rows = new Map<number, number>();
  const lookup = new Map<string, Uint32Array>();
  for (const plot of plots) {
    if (plot.count !== plot.indices.length || lookup.has(plot.id))
      throw Error("Invalid plot indices");
    const indices = new Uint32Array(plot.count);
    for (let i = 0; i < plot.count; i++) {
      const n = plot.indices[i];
      if (!Number.isSafeInteger(n) || n < 0) throw Error("Invalid event index");
      let j = rows.get(n);
      if (j === undefined) {
        j = rows.size;
        rows.set(n, j);
      }
      indices[i] = j;
    }
    lookup.set(plot.id, indices);
  }
  return { indices: [...rows.keys()], lookup };
}
export function validateMasks(
  value: DisplayMasks,
  sample: string,
  gates: string[],
  count: number,
) {
  if (
    value.sample_id !== sample ||
    value.indices_count !== count ||
    !value.masks ||
    Object.keys(value.masks).length !== gates.length
  )
    throw Error("Event colors unavailable for this sample");
  for (const id of gates) {
    const mask = value.masks[id];
    if (
      !Object.hasOwn(value.masks, id) ||
      typeof mask !== "string" ||
      mask.length !== Math.ceil(count / 4) ||
      /[^0-9a-f]/.test(mask)
    )
      throw Error("Incorrect gate mask");
    if (count % 4 && parseInt(mask.slice(-1), 16) >= 1 << (count % 4))
      throw Error("Unexpected event bits");
  }
  return value.masks;
}
// Highest priority first. Resolve a row only once per palette, even if it is
// shown on several differently scaled or gated plots.
export function rowColors(
  masks: Record<string, string>,
  layers: EventLayer[],
  count: number,
) {
  const colors: (string | undefined)[] = new Array(count).fill(undefined);
  for (const { id, color } of layers) {
    const mask = masks[id];
    for (let j = 0; j < mask.length; j++) {
      const c = mask.charCodeAt(j);
      const bits = c > 57 ? c - 87 : c - 48;
      if (!bits) continue;
      for (let k = 0; k < 4; k++) {
        if (bits & (1 << k)) colors[(j << 2) + k] ??= color;
      }
    }
  }
  return colors;
}
export async function fetchMasks(
  sample: string,
  gates: string[],
  indices: number[],
  request: (
    sample: string,
    gates: string[],
    indices: number[],
  ) => Promise<DisplayMasks>,
  cancelled: () => boolean,
) {
  const masks: Record<string, string> = Object.create(null);
  for (let g = 0; g < gates.length; g += 256) {
    const batch = gates.slice(g, g + 256);
    // Intermediate chunks end on a complete four-event boundary.
    for (let i = 0; i < indices.length; i += 80000) {
      if (cancelled()) return;
      const rows = indices.slice(i, i + 80000);
      const res = await request(sample, batch, rows);
      if (cancelled()) return;
      const next = validateMasks(res, sample, batch, rows.length);
      for (const id of batch) masks[id] = (masks[id] ?? "") + next[id];
    }
  }
  return masks;
}
