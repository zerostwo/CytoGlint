import { validAppearanceEntry, type GateStyle } from "./gate-appearance.ts";
import { gatePriority } from "./gate-manager.ts";
import { layoutFields } from "./PlotStatisticsData.ts";
import { gradients, parseFormat, setGroupVisibility, type PlotFormat } from "./plot-format.ts";
import type { Workspace } from "./types";

type Project = Workspace | undefined | null;
type Color = Exclude<PlotFormat["gradient"], "gray">;
export type PlotAppearance = { format: PlotFormat; previous?: Color };
export type WorkspaceTitles = Map<string | undefined, boolean>;

// Undefined denotes the standalone project. NCF wells reuse local plot IDs.
export function restoreWorkspaceTitle(old: WorkspaceTitles, well: string | undefined, visible: unknown) {
  const next = new Map(old);
  if (typeof visible === "boolean") next.set(well, visible);
  else next.delete(well);
  return next;
}

export function titleVisibility(format: PlotFormat) {
  return format.objects?.title?.visible ?? format.title;
}

export function changeTitleVisibility(styles: ReadonlyMap<string, PlotAppearance>, visible: boolean) {
  const result = new Map(styles);
  for (const [id, style] of styles) {
    if (titleVisibility(style.format) !== visible)
      result.set(id, {...style, format:setGroupVisibility(style.format,"title",visible)});
  }
  return result;
}
export type TableLayout = { open: boolean; fields: string[] };
export const tableKey = (sample: string, plot: string, overlay: boolean) =>
  JSON.stringify([sample, plot, overlay]);

// Only persist overrides attached to live owners. The project loader verifies
// the source well. Runtime well IDs are not portable to a standalone project.
type PlotRef = { sample: string; plot: string };
function plotRefs(workspace: Project, includeSpectrum = false) {
  const refs: PlotRef[] = [];
  for (const sample of workspace?.samples ?? [])
    for (const plot of sample.plots)
      if (includeSpectrum || plot.kind !== "spectrum") refs.push({ sample: sample.id, plot: plot.id });
  return refs;
}

export function archiveAppearance(workspace: Project, custom: ReadonlyMap<string, PlotAppearance>) {
  const plots: Array<PlotRef & PlotAppearance> = [];
  for (const ref of plotRefs(workspace, true)) {
    const value = custom.get(ref.plot);
    if (value) plots.push({ ...ref, ...structuredClone(value) });
  }
  return plots.length ? { version: 1, plots } : undefined;
}

// Called only after explicit gate creation. A workspace diff on every update
// would also recolor pasted gates, imported templates and restored history.
export function blackGateDefaults(
  styles: Map<string, Map<string, GateStyle>>,
  before: Workspace,
  after: Workspace,
) {
  const previous = new Map(before.samples.map(s => [s.id, s]));
  const next = new Map(styles);
  for (const sample of after.samples) {
    const owner = previous.get(sample.id);
    if (!owner || owner.gates.length >= sample.gates.length) continue;
    const existing = new Set(owner.gates.map(g => g.id));
    const map = new Map(styles.get(sample.id));
    for (const gate of sample.gates) {
      if (existing.has(gate.id) || map.get(gate.id)?.color) continue;
      map.set(gate.id, { ...map.get(gate.id), blackOnCreate: true });
    }
    next.set(sample.id, map);
  }
  return next;
}

export function archiveGateStyles(
  workspace: Project,
  styles: ReadonlyMap<string, ReadonlyMap<string, GateStyle>>,
  orders: ReadonlyMap<string, string[]>,
) {
  const gates: { sample: string; gate: string; style: GateStyle }[] = [];
  const priorities: { sample: string; order: string[] }[] = [];
  for (const sample of workspace?.samples ?? []) {
    const map = styles.get(sample.id);
    for (const gate of sample.gates) {
      const style = map?.get(gate.id);
      if (style && Object.keys(style).length)
        gates.push({ sample: sample.id, gate: gate.id, style: { ...style } });
    }
    const order = orders.get(sample.id);
    if (order?.length) {
      // New gates and gates left behind by undo/delete follow the same rule as the manager.
      const ids = new Set(order);
      if (sample.gates.some((g) => ids.has(g.id)))
        priorities.push({ sample: sample.id, order: gatePriority(sample.gates, order) });
    }
  }
  return gates.length || priorities.length ? { version: 1, gates, priorities } : undefined;
}

export function archiveTables(workspace: Project, layouts: ReadonlyMap<string, TableLayout>) {
  const tables: Array<PlotRef & TableLayout & { overlay: boolean }> = [];
  for (const ref of plotRefs(workspace)) {
    for (const overlay of [false, true]) {
      const layout = layouts.get(tableKey(ref.sample, ref.plot, overlay));
      if (layout) tables.push({ ...ref, overlay, open: layout.open, fields: [...layout.fields] });
    }
  }
  return tables.length ? { version: 1, tables } : undefined;
}

type Dict = Record<string, unknown>;
function record(v: unknown): v is Dict {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
}
function exact(v: unknown, keys: string[]): v is Dict {
  return record(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
}

// Compare only against the bounded tree produced by parseFormat. Silent fallback
// is useful for old UI preferences but not for untrusted project records.
function matches(raw: unknown, clean: unknown): boolean {
  if (!record(clean)) return clean === raw;
  return exact(raw, Object.keys(clean)) && Object.entries(clean).every(([k, v]) => matches(raw[k], v));
}

// One invalid count per malformed record. Never let a later duplicate replace
// an earlier record or let an invalid version partially update the view.
function unpack(raw: unknown, readers: Record<string, (row: Dict) => boolean>) {
  if (raw === undefined) return 0;
  const keys = Object.keys(readers);
  if (!exact(raw, ["version", ...keys]) || raw.version !== 1 || !keys.every((k) => Array.isArray(raw[k])))
    return 1;
  let invalid = 0;
  for (const [key, read] of Object.entries(readers)) {
    for (const row of raw[key] as unknown[]) if (!record(row) || !read(row)) invalid++;
  }
  return invalid;
}

export function restoreAppearance(raw: unknown, workspace: Workspace) {
  const custom = new Map<string, PlotAppearance>();
  const owners = new Map(plotRefs(workspace, true).map(({ sample, plot }) => [plot, sample]));
  const invalid = unpack(raw, {
    plots(row) {
      const hasColor = Object.hasOwn(row, "previous");
      if (
        !exact(row, hasColor ? ["sample", "plot", "format", "previous"] : ["sample", "plot", "format"]) ||
        typeof row.plot !== "string" ||
        typeof row.sample !== "string" ||
        owners.get(row.plot) !== row.sample ||
        custom.has(row.plot) ||
        !record(row.format)
      )
        return false;
      const format = parseFormat(row.format);
      if (!matches(row.format, format)) return false;
      if (hasColor) {
        if (
          format.gradient !== "gray" ||
          typeof row.previous !== "string" ||
          row.previous === "gray" ||
          !Object.hasOwn(gradients, row.previous)
        )
          return false;
        custom.set(row.plot, { format, previous: row.previous as Color });
      } else custom.set(row.plot, { format });
      return true;
    },
  });
  return { custom, invalid };
}

function validStyle(v: unknown): v is GateStyle {
  return (
    record(v) &&
    Object.keys(v).length > 0 &&
    Object.entries(v).every(([key, value]) =>
      key === "color" || key === "paletteColor"
        ? typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value)
        : ["name", "percent", "colorMembers", "blackOnCreate"].includes(key)
          ? typeof value === "boolean"
          : validAppearanceEntry(key, value),
    )
  );
}
export function restoreGateStyles(raw: unknown, workspace: Workspace) {
  const styles = new Map<string, Map<string, GateStyle>>(),
    orders = new Map<string, string[]>();
  const members = new Map(workspace.samples.map((s) => [s.id, new Set(s.gates.map((g) => g.id))]));
  const invalid = unpack(raw, {
    gates(row) {
      if (
        !exact(row, ["sample", "gate", "style"]) ||
        typeof row.sample !== "string" ||
        typeof row.gate !== "string" ||
        !members.get(row.sample)?.has(row.gate) ||
        !validStyle(row.style)
      )
        return false;
      const map = styles.get(row.sample) ?? new Map<string, GateStyle>();
      if (map.has(row.gate)) return false;
      map.set(row.gate, { ...row.style });
      styles.set(row.sample, map);
      return true;
    },
    priorities(row) {
      if (
        !exact(row, ["sample", "order"]) ||
        typeof row.sample !== "string" ||
        !Array.isArray(row.order) ||
        !row.order.length ||
        orders.has(row.sample)
      )
        return false;
      const ids = members.get(row.sample);
      if (
        !ids ||
        row.order.length !== ids.size ||
        !row.order.every((id) => ids.has(id)) ||
        new Set(row.order).size !== ids.size
      )
        return false;
      orders.set(row.sample, [...row.order]);
      return true;
    },
  });
  return { styles, orders, invalid };
}

export function restoreTables(raw: unknown, workspace: Workspace) {
  const layouts = new Map<string, TableLayout>();
  const valid = new Set(plotRefs(workspace).map(({ sample, plot }) => tableKey(sample, plot, false)));
  const invalid = unpack(raw, {
    tables(row) {
      if (
        !exact(row, ["sample", "plot", "overlay", "open", "fields"]) ||
        typeof row.sample !== "string" ||
        typeof row.plot !== "string" ||
        typeof row.overlay !== "boolean" ||
        typeof row.open !== "boolean" ||
        !valid.has(tableKey(row.sample, row.plot, false)) ||
        !Array.isArray(row.fields) ||
        !row.fields.length ||
        row.fields.length > 96
      )
        return false;
      const key = tableKey(row.sample, row.plot, row.overlay),
        fields = layoutFields(row.fields);
      if (
        layouts.has(key) ||
        fields.length !== row.fields.length ||
        row.fields.some((f, i) => fields[i] !== f)
      )
        return false;
      layouts.set(key, { open: row.open, fields });
      return true;
    },
  });
  return { layouts, invalid };
}
