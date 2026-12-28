import type { Sample, PlotState, Workspace } from "./types";
import { eligibleWindow, readEventWindow, type EventWindow } from "./recent-events.ts";
import type { LabelOffsets } from "./gate-labels";
import { maxOverlayLayers, type OverlayLayer } from "./overlay-data.ts";
import { overlayChoices, projectionKey, type OverlayShape, type OverlayGate } from "./overlay-query.ts";
import type { AppliedOverlay } from "./overlay-workspace";
import { polygon } from "./overlay-geometry.ts";
import { absoluteCount } from "./absolute-count.ts";
import type { AbsoluteInput } from "./absolute-settings";

function object(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function number(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}
function point(v: unknown): v is [number, number] {
  return Array.isArray(v) && v.length === 2 && v.every(number);
}
function shape(v: unknown, histogram: boolean): OverlayShape | undefined {
  if (!object(v)) return;
  if (histogram) {
    const { min, max } = v;
    if (v.type === "range" && number(min) && number(max) && min < max) return { type: "range", min, max };
    return;
  }
  if (v.type === "rectangle") {
    const { x_min, x_max, y_min, y_max } = v;
    if (number(x_min) && number(x_max) && number(y_min) && number(y_max) && x_max > x_min && y_max > y_min)
      return { type: "rectangle", x_min, x_max, y_min, y_max };
  }
  if (v.type === "ellipse") {
    const { cx, cy, rx, ry, angle } = v;
    if (number(cx) && number(cy) && number(rx) && number(ry) && rx > 0 && ry > 0 && angle === 0)
      return { type: "ellipse", cx, cy, rx, ry, angle };
  }
  if (
    v.type === "polygon" &&
    Array.isArray(v.vertices) &&
    v.vertices.length <= 128 &&
    v.vertices.every(point)
  )
    return polygon(v.vertices);
}
function layer(v: unknown): OverlayLayer | undefined {
  if (!object(v)) return;
  const { id, color, visible, opacity, weight, marker } = v;
  if (
    typeof id !== "string" ||
    typeof visible !== "boolean" ||
    typeof color !== "string" ||
    !/^#[0-9a-f]{6}$/i.test(color) ||
    !number(opacity) ||
    opacity < 5 ||
    opacity > 100 ||
    (marker !== undefined && marker !== "square" && marker !== "circle" && marker !== "cross") ||
    (weight !== undefined && (!number(weight) || weight < 1 || weight > 4))
  )
    return;
  return { id, color, visible, opacity, marker, weight };
}

// Recreate only display instructions. Never deserialize drawings or counts.
// A missing/duplicate source invalidates the entire applied overlay.
export function readOverlay(
  w: Workspace,
  s: Sample,
  p: PlotState,
  raw: unknown,
): AppliedOverlay | undefined {
  if (!object(raw) || raw.key !== projectionKey(s, p) || (p.kind !== "scatter" && p.kind !== "histogram"))
    return;
  const { key, layers, gates, legend, position, style, smooth, normalize, fill } = raw;
  if (
    typeof key !== "string" ||
    !Array.isArray(layers) ||
    !layers.length ||
    layers.length > maxOverlayLayers ||
    !Array.isArray(gates) ||
    gates.length > 8 ||
    typeof legend !== "boolean" ||
    typeof normalize !== "boolean" ||
    typeof smooth !== "boolean" ||
    (fill !== "none" && fill !== "filled" && fill !== "tinted") ||
    (style !== "overlaid" && style !== "half" && style !== "offset")
  )
    return;
  const choices = overlayChoices(w, s, p.visible ? p : { ...p, visible: true });
  const checked: OverlayLayer[] = [],
    regions: OverlayGate[] = [];
  for (const item of layers) {
    const l = layer(item);
    if (!l || checked.some((c) => c.id === l.id) || choices.filter((c) => c.id === l.id).length !== 1)
      return;
    checked.push(l);
  }
  if (!checked.some((l) => l.visible)) return;
  for (const item of gates) {
    if (
      !object(item) ||
      typeof item.name !== "string" ||
      !/^M[1-9]\d*$/.test(item.name) ||
      item.name.length > 12 ||
      regions.some((r) => r.name === item.name)
    )
      return;
    const valid = shape(item.shape, p.kind === "histogram");
    if (!valid) return;
    regions.push({ name: item.name, shape: valid });
  }
  const config: AppliedOverlay = {
    key,
    legend,
    style,
    smooth,
    fill,
    normalize,
    layers: checked,
    gates: regions,
  };
  if (position !== undefined) {
    if (!object(position) || !number(position.x) || !number(position.y)) return;
    config.position = { x: position.x, y: position.y };
  }
  return config;
}

type PlotRow = { sample: string; plot: string; value: unknown };
function plotRows(w: Workspace, items: unknown, put: (s: Sample, p: PlotState, value: unknown) => boolean) {
  if (items === undefined) return 0;
  if (!Array.isArray(items)) return 1;
  const samples = new Map(w.samples.map((s) => [s.id, s]));
  const seen = new Set<string>();
  let skipped = 0;
  for (const row of items) {
    if (!object(row) || typeof row.sample !== "string" || typeof row.plot !== "string") {
      skipped++;
      continue;
    }
    const owner = samples.get(row.sample),
      plot = owner?.plots.find((p) => p.id === row.plot);
    const id = JSON.stringify([row.sample, row.plot]);
    if (!owner || !plot || seen.has(id) || !put(owner, plot, row.value)) skipped++;
    seen.add(id);
  }
  return skipped;
}
// A Bi adjustment changes the projection key. Carry only layer choices and
// appearance into a fresh query. Guides have coordinates in the old space.
export function overlayAfterBi(
  next: Workspace, owner: Sample, before: PlotState, prior: AppliedOverlay,
): AppliedOverlay | undefined {
  if (prior.gates.length || prior.key !== projectionKey(owner, before)) return;
  const sample = next.samples.find(s => s.id === owner.id);
  const plot = sample?.plots.find(p => p.id === before.id);
  if (!sample || !plot || sample.events !== owner.events || plot.kind !== before.kind) return;
  const { x_transform, y_transform } = before.settings;
  const original = { ...plot, settings: { ...plot.settings, x_transform, y_transform } };
  if (projectionKey(sample, original) !== prior.key) return;
  const key = projectionKey(sample, plot);
  if (key === prior.key) return;
  for (const axis of ["x_transform","y_transform"] as const) {
    const a=before.settings[axis], b=plot.settings[axis];
    if (JSON.stringify(a)!==JSON.stringify(b) && (a.type!=="logicle" || b.type!=="logicle")) return;
  }
  return readOverlay(next, sample, plot, { ...prior, key });
}

export const overlayKey = (well: string | undefined, key: string) => JSON.stringify([well, key]);
export const labelKey = (well: string | undefined, s: Sample, p: PlotState) =>
  JSON.stringify([well, s.id, p.id]);

export function archivePlots(
  w: Workspace,
  well: string | undefined,
  offsets: Map<string, LabelOffsets>,
  layers: Map<string, AppliedOverlay>,
  volume: (id: string) => AbsoluteInput | undefined,
  limits?: ReadonlyMap<string, EventWindow>,
) {
  const eventWindows: PlotRow[] = [],
    labels: PlotRow[] = [],
    overlays: PlotRow[] = [],
    volumes: { sample: string; value: AbsoluteInput }[] = [];
  for (const s of w.samples) {
    const setting = volume(s.id);
    if (setting) volumes.push({ sample: s.id, value: setting });
    if (!offsets.size && !layers.size && !limits?.size) continue;
    for (const p of s.plots) {
      const win = limits?.get(p.id);
      if (win && eligibleWindow(p.kind))
        eventWindows.push({ sample: s.id, plot: p.id, value: { kind: p.kind, window: win } });
      const entries = offsets.get(labelKey(well, s, p));
      if (entries?.size) {
        const values = [...entries].filter(([gate]) => s.gates.some((g) => g.id === gate));
        if (values.length) labels.push({ sample: s.id, plot: p.id, value: values });
      }
      const config = layers.size ? layers.get(overlayKey(well, projectionKey(s, p))) : undefined;
      if (config) overlays.push({ sample: s.id, plot: p.id, value: config });
    }
  }
  return {
    labels: labels.length ? labels : undefined,
    eventWindows: eventWindows.length ? eventWindows : undefined,
    overlays: overlays.length ? overlays : undefined,
    volumes: volumes.length ? volumes : undefined,
  };
}

export function restorePlots(
  w: Workspace,
  well: string | undefined,
  data: { overlays?: unknown; labels?: unknown; volumes?: unknown; eventWindows?: unknown },
) {
  const layers = new Map<string, AppliedOverlay>(),
    offsets = new Map<string, LabelOffsets>(),
    volumes = new Map<string, AbsoluteInput>();
  let skipped = plotRows(w, data.overlays, (s, p, raw) => {
    const config = readOverlay(w, s, p, raw);
    if (!config) return false;
    layers.set(overlayKey(well, config.key), config);
    return true;
  });
  skipped += plotRows(w, data.labels, (s, p, raw) => {
    if (!Array.isArray(raw)) return false;
    const rows = new Map<string, [number, number]>();
    for (const entry of raw) {
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        !point(entry[1]) ||
        rows.has(entry[0]) ||
        !s.gates.some((g) => g.id === entry[0])
      )
        return false;
      rows.set(entry[0], entry[1]);
    }
    offsets.set(labelKey(well, s, p), rows);
    return true;
  });
  const limits = new Map<string, EventWindow>();
  if (data.eventWindows !== undefined) {
    const plots = new Set<string>(), duplicates = new Set<string>();
    for (const sample of w.samples) for (const p of sample.plots) {
      if (plots.has(p.id)) duplicates.add(p.id);
      plots.add(p.id);
    }
    skipped += plotRows(w, data.eventWindows, (_, p, raw) => {
      if (duplicates.has(p.id) || !eligibleWindow(p.kind) || !object(raw) || raw.kind !== p.kind) return false;
      const win = readEventWindow(raw.window);
      if (!win) return false;
      limits.set(p.id, win);
      return true;
    });
  }
  if (data.volumes !== undefined) {
    if (!Array.isArray(data.volumes)) skipped++;
    else
      for (const row of data.volumes) {
        if (
          !object(row) ||
          !object(row.value) ||
          typeof row.sample !== "string" ||
          volumes.has(row.sample)
        ) {
          skipped++;
          continue;
        }
        const owner = w.samples.find((s) => s.id === row.sample);
        const { volume, dilution, unit } = row.value;
        if (
          !owner ||
          (volume !== null && !number(volume)) ||
          !number(dilution) ||
          dilution < 1 ||
          (unit !== "uL" && unit !== "mL" && unit !== "L") ||
          (volume !== null && absoluteCount(owner.events, { volume, dilution, unit }) === null)
        ) {
          skipped++;
          continue;
        }
        volumes.set(row.sample, { volume, dilution, unit });
      }
  }
  return { layers, offsets, volumes, limits, skipped };
}

// Swap just the incoming well, including the empty case after evicting a
// discarded draft from the engine's two-well cache.
export function replaceWell<T>(current: Map<string, T>, well: string | undefined, entries: Map<string, T>) {
  if (!well) return entries;
  const next = new Map(current);
  for (const key of next.keys()) if (JSON.parse(key)[0] === well) next.delete(key);
  for (const [key, value] of entries) next.set(key, value);
  return next;
}
