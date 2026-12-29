import type { PlotData, Workspace } from "./types";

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
  if (!count) return colors;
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

// A scatter or density drawing already carries the selected gate's exact
// membership for its sampled acquisition rows. Join by row within this one
// engine response. Never match by coordinate, array position or gate count.
// A missing gate or subsampled row leaves that plot to the full mask reader.
export function drawingColors(
  workspace: Workspace,
  sampleId: string,
  plots: [string, EventLayer[]][],
) {
  const result = new Map<PlotData, (string | undefined)[]>();
  const sample = workspace.samples.find(s => s.id === sampleId);
  if (!sample) return result;
  const gates = new Map(sample.gates.filter(g => g.available !== false).map(g => [g.id, g]));
  const wanted = new Set(plots.flatMap(([, layers]) => layers.map(l => l.id)));
  // A child plot need not draw rows outside its parent. An observed parent
  // exclusion rules out membership in every descendant on the same row.
  for (const id of wanted) {
    const parent = gates.get(id)?.parent_id;
    if (parent) wanted.add(parent);
  }
  const views = new Map<string, PlotData>();
  for (const {id, sample_id, data} of workspace.plot_views) {
    if (sample_id !== sampleId || data.available === false ||
        (data.plot_id != null && data.plot_id !== id) ||
        (data.sample_id != null && data.sample_id !== sampleId) ||
        !data.indices || data.indices.length !== data.points.length) continue;
    views.set(id, data);
  }
  const membership = new Map<string, Map<number, boolean>>();
  const valid = (row: number) => Number.isSafeInteger(row) && row >= 0 && row < sample.events;
  for (const id of wanted) if (gates.has(id)) membership.set(id, new Map());
  for (const plot of sample.plots) {
    if (plot.kind !== "scatter" && plot.kind !== "density") continue;
    const selected = membership.get(plot.selected_gate_id ?? "");
    const parent = membership.get(plot.population_gate_id ?? "");
    const data = views.get(plot.id);
    if (!data?.indices || (!selected && !parent)) continue;
    for (let i = 0; i < data.indices.length; i++) {
      const row = data.indices[i], inside = data.points[i][2];
      if (!valid(row)) continue;
      parent?.set(row, true);
      if (typeof inside === "boolean") selected?.set(row, inside);
    }
  }
  // Only a complete set of distinct positive rows in this very solve permits
  // treating unseen rows as negatives. Matching counts across solves do not.
  const complete = new Set<string>();
  for (const [id, rows] of membership) {
    const count = gates.get(id)?.count;
    if (count == null || count > rows.size) continue;
    let hits = 0;
    for (const inside of rows.values()) if (inside) hits++;
    if (hits === count) complete.add(id);
  }
  function member(id: string, row: number) {
    // Bound the walk even for an invalid legacy hierarchy.
    for (let i = 0; i < gates.size; i++) {
      const inside = membership.get(id)?.get(row);
      if (inside === false) return false;
      if (inside === true) return i === 0 ? true : undefined;
      if (complete.has(id)) return false;
      const parent = gates.get(id)?.parent_id;
      if (!parent) return;
      id = parent;
    }
  }
  plot: for (const [id, layers] of plots) {
    const data = views.get(id);
    if (!data?.indices) continue;
    const colors: (string | undefined)[] = [];
    for (const row of data.indices) {
      if (!valid(row)) continue plot;
      let color;
      for (const layer of layers) {
        const inside = member(layer.id, row);
        if (inside === undefined) continue plot;
        if (inside) {
          color = layer.color;
          break;
        }
      }
      colors.push(color);
    }
    result.set(data, colors);
  }
  return result;
}
