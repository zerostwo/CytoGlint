import {
  layerPopulations,
  layerReader,
  type Projection,
  type OverlayTable,
  type ReadLayer,
} from "./PlotStatisticsLayers.ts";
import type { Gate, PlotState, PlotView, Sample, Statistic } from "./types";
import { gateMatches } from "./plot-math.ts";
import { validatedResult, populationKey, type Result } from "./batch-statistics.ts";
import { delimited, type Cell, type Label } from "./batch-data.ts";
import type { PopulationStatistics } from "./bridge";
import { absoluteCount, type AbsoluteSetting } from "./absolute-count.ts";
import { formatEventPercent, formatNumber } from "./display-number.ts";
import { gainStar, plotGain } from "./gain-indicator.ts";

export const initialFields = ["count", "parent", "total", "x.mean", "y.mean"];
export const axes = ["x", "y"] as const;
type Axis = (typeof axes)[number];
export const basicMetrics = {
  count: ["Count", "事件数"],
  absolute: ["Abs. count", "绝对计数"],
  parent: ["% Parent", "占父群 %"],
  grandparent: ["% Grandparent", "占上两级 %"],
  total: ["% All", "占总群 %"],
} as const;
export const channelMetrics = {
  mean: ["Mean", "均值"],
  median: ["Median", "中位数"],
  sd: ["SD", "标准差"],
  cv: ["CV %", "CV %"],
  robust_sd: ["rSD", "稳健 SD"],
  robust_cv: ["rCV %", "稳健 CV %"],
  hpcv: ["HPCV %", "HPCV %"],
  geometric_mean: ["Geo. mean", "几何均值"],
  min: ["Min", "最小值"],
  max: ["Max", "最大值"],
  valid_count: ["Valid", "有效数"],
} as const;
export const preset = [5, 10, 20, 25, 75, 80, 84, 90, 95];
const interpolated = [5, 25, 75, 95];
export const rankName = (n: number) => "p" + String(n).padStart(2, "0");
const axesFor = (p: PlotState): readonly Axis[] => (p.kind === "histogram" ? ["x"] : axes);
export const percentile = (key: string) => {
  const n = Number(key.slice(1));
  return key[0] === "p" && Number.isFinite(n) && n >= 0 && n <= 100 && rankName(n) === key ? n : undefined;
};
// Accept a pasted spreadsheet row/column as one edit, never its valid prefix.
export function parsePercentiles(text: string) {
  const values = new Set<number>();
  for (const raw of text.trim().split(/[\s,，;；]+/u)) {
    if (!/^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) return;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > 100) return;
    values.add(n);
  }
  return [...values].sort((a,b)=>a-b);
}
export function ranks(fields: string[]) {
  return Array.from(
    new Set(
      fields.flatMap((id) => {
        const n = percentile(id.slice(2));
        return n === undefined ? [] : [n];
      }),
    ),
  ).sort((a, b) => a - b);
}
export function layoutFields(raw: unknown) {
  if (!Array.isArray(raw)) return [...initialFields];
  const fields = Array.from(
    new Set(
      raw.filter((id): id is string => {
        if (typeof id !== "string") return false;
        if (Object.hasOwn(basicMetrics, id)) return true;
        if (!/^[xy]\./.test(id)) return false;
        const key = id.slice(2);
        return Object.hasOwn(channelMetrics, key) || percentile(key) !== undefined;
      }),
    ),
  );
  return fields.length && ranks(fields).filter((n) => !interpolated.includes(n)).length <= 16
    ? fields
    : [...initialFields];
}
export function fieldsForPlot(fields: string[], p: PlotState) {
  const list = fields.filter((f) => p.kind !== "histogram" || !f.startsWith("y."));
  return list.length ? list : ["count"];
}
// Saving, applying or reopening columns only preserves the visible fields.
// The axis undo buffer must never decide which axes receive a row or rank.
export function statisticRowAxes(fields: string[], kind: PlotState["kind"]) {
  const available = kind === "histogram" ? axes.slice(0, 1) : axes;
  const checked = available.filter((axis) => fields.some((field) => field.startsWith(axis + ".")));
  // A count-only layout still offers one-click access to the first metric.
  return checked.length ? checked : available;
}
export function statisticCheckState(fields: string[], targets: string[]) {
  const count = targets.filter((field) => fields.includes(field)).length;
  return count === 0 ? false : count === targets.length ? true : "mixed" as const;
}
// This undo buffer belongs to the open project only. Archives, preferences,
// exports and calculation requests contain just the selected statistics.
export type HiddenStatistics = Partial<Record<Axis, string[]>>;
export function switchStatisticAxis(fields: string[], hidden: HiddenStatistics, axis: Axis) {
  const own = (id: string) => id.startsWith(axis + ".");
  const selected = fields.filter(own);
  const next = { ...hidden };
  if (selected.length) {
    next[axis] = selected;
    return { fields: fields.filter((id) => !own(id)), hidden: next };
  }
  // A newly enabled axis mirrors its peer. A previously hidden one recovers
  // its own selections, including any asymmetric percentiles.
  const restore = next[axis] ?? fields.filter((id) => /^[xy]\./.test(id)).map((id) => axis + id.slice(1));
  delete next[axis];
  return { fields: [...fields, ...(restore.length ? restore : [axis + ".mean"])], hidden: next };
}
export function requests(fields: string[]) {
  return {
    percentiles: ranks(fields).filter((n) => !interpolated.includes(n)),
    hpcv: fields.some((f) => f.endsWith(".hpcv")),
    signals: fields.some((f) => /^[xy]\./.test(f)),
  };
}
export type RequestOptions = ReturnType<typeof requests>;
export interface Source {
  sample: Sample;
  plot: PlotState;
  view?: PlotView;
  // Overlay rows correspond only to visible layers, in rendered order.
  selected?: boolean;
  layer?: number;
  color?: string;
}
export interface Population extends Source {
  gate?: Gate;
  count: number | null;
  key: string;
  other: boolean;
  projection?: Projection;
}
const validCount = (n: number | null | undefined) =>
  n != null && Number.isSafeInteger(n) && n >= 0 ? n : null;
export function populations(sources: Source[], base?: OverlayTable): Population[] {
  if (base) return layerPopulations(sources, base);
  // The first visible layer can change without changing who owns the gates.
  if (sources.some((src) => src.layer != null)) return [];
  return sources.flatMap((src) => {
    const { sample: s, plot: p, view } = src;
    if (p.kind === "spectrum" || (view && (view.sample_id !== s.id || view.id !== p.id))) return [];
    const scope = src.selected ? p.selected_gate_id : p.population_gate_id;
    const ids = new Set<string | null>([null, scope]);
    for (const g of view?.gates ?? []) {
      if (gateMatches(g, p.settings)) ids.add(g.id);
    }
    return Array.from(ids).flatMap((id) => {
      const gate = id === null ? undefined : s.gates.find((g) => g.id === id);
      if (id !== null && !gate) return [];
      const count = gate ? (gate.available === false ? null : validCount(gate.count)) : validCount(s.events);
      return [
        {
          ...src,
          gate,
          count,
          key: populationKey(s.id, id),
          other: false,
        },
      ];
    });
  });
}

export type ReadPopulation = (
  sampleId: string,
  gateId: string | null,
  percentiles?: number[],
  hpcv?: boolean,
) => Promise<PopulationStatistics>;
export type Results = Map<string, Result & { count?: number }>;

// Each cache is bound to one immutable workspace revision. Serial reads avoid
// flooding the analysis worker. Failed reads are retryable, including stale replies.
export function makeReader(read: ReadPopulation, current: () => boolean, overlay?: ReadLayer) {
  const readLayers = layerReader(overlay);
  const cache = new Map<string, Promise<Result>>();
  async function request(row: Population, options: RequestOptions): Promise<Result> {
    if (row.count == null) return { status: "unavailable" };
    if (!current()) return { status: "stale" };
    const { sample, gate, count } = row;
    try {
      const data = await read(
        sample.id,
        gate?.id ?? null,
        options.percentiles.length ? options.percentiles : undefined,
        options.hpcv || undefined,
      );
      if (!current()) return { status: "stale" };
      const result = validatedResult({ sample, gate: gate ?? null, count, key: row.key }, data);
      if (result.status !== "ready") return result;
      for (const st of result.statistics) {
        if (st.available === false) continue;
        if (options.hpcv && st.hpcv === undefined) return { status: "stale" };
        if (
          options.percentiles.length &&
          (!Array.isArray(st.percentiles) || st.percentiles.length !== options.percentiles.length)
        )
          return { status: "stale" };
      }
      return result;
    } catch (error) {
      return { status: "failed", detail: String(error) };
    }
  }
  return async (rows: Population[], options: RequestOptions, visible = () => true) => {
    const values: Results = new Map();
    for (const row of rows) {
      if (!current() || !visible()) return;
      if (row.projection || !options.signals || values.has(row.key)) continue;
      const key = JSON.stringify([row.key, options.percentiles, options.hpcv]);
      const reply = cache.get(key) ?? request(row, options);
      cache.set(key, reply);
      const value = await reply;
      if (value.status !== "ready" && cache.get(key) === reply) cache.delete(key);
      if (!current() || !visible()) return;
      values.set(row.key, value);
    }
    await readLayers(rows, values, options, () => current() && visible());
    if (!current() || !visible()) return;
    return values;
  };
}

export interface Column {
  id: string;
  title: string;
  full: string;
  digits?: number;
}
export const metricName = (metric: string, l: Label) => {
  const k = metric as keyof typeof channelMetrics;
  const labels = channelMetrics[k];
  return labels ? l(labels[0], labels[1]) : metric.toUpperCase();
};
export function columns(source: Source, fields: string[], l: Label) {
  const { plot, sample } = source;
  const labels: Column[] = [];
  function add(id: string, title: string, digits?: number, full = title) {
    labels.push({ id, title, full, digits });
  }
  if (source.layer != null) {
    add("layer", "#");
    add("sample", l("Sample", "样本"));
  }
  add("gate", l("Gate", "门"));
  for (const key of Object.keys(basicMetrics) as (keyof typeof basicMetrics)[]) {
    if (!fields.includes(key)) continue;
    add(key, l(basicMetrics[key][0], basicMetrics[key][1]), key === "count" ? 0 : 2);
    if (key === "absolute") add("unit", l("Unit", "单位"));
  }
  for (const axis of axesFor(plot)) {
    const ch = sample.channels[plot.settings[axis]];
    const label = [ch?.name, ch?.label !== ch?.name && ch?.label].filter(Boolean).join(" · ");
    for (const k of [...Object.keys(channelMetrics), ...ranks(fields).map(rankName)]) {
      const id = axis + "." + k;
      if (!fields.includes(id)) continue;
      const title = axis.toUpperCase() + " " + metricName(k, l);
      add(id, title, k === "valid_count" ? 0 : k === "hpcv" ? 3 : 2, title + " · " + label);
    }
  }
  return labels;
}

const finite = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n : null);
export function metricValue(
  stat: Statistic | undefined,
  key: string,
  options: RequestOptions,
  useNcf = false,
) {
  if (!stat || stat.available === false || stat.valid_count == null) return null;
  if (key === "valid_count") return validCount(stat.valid_count);
  if (stat.valid_count === 0) return null;
  const ext = useNcf ? stat.ncf_156 : undefined;
  if (ext && Object.hasOwn(ext, key)) {
    const n = finite(ext[key as keyof typeof ext]);
    return n !== null && (key === "cv" || key === "robust_cv") ? 100 * n : n;
  }
  const rank = percentile(key);
  if (rank !== undefined && !interpolated.includes(rank)) {
    const idx = options.percentiles.indexOf(rank);
    return idx < 0 ? null : finite(stat.percentiles?.[idx]);
  }
  const n = finite(stat[key as keyof Statistic]);
  return n !== null && (key === "cv" || key === "robust_cv") ? 100 * n : n;
}
function percent(n: number | null, d: number | null | undefined) {
  return n !== null && d != null && d > 0 && n <= d ? (100 * n) / d : null;
}
export interface GridRow {
  population: Population;
  cells: Cell[];
  ncf: boolean;
  status: Result["status"] | "missing";
}
export function gridRows(
  rows: Population[],
  cols: Column[],
  values: Results,
  options: RequestOptions,
  preferNcf: boolean,
  l: Label,
  setting?: (id: string) => AbsoluteSetting | undefined,
): GridRow[] {
  return rows.map((population) => {
    const { sample, gate, plot, key, layer, other, projection } = population;
    const result = values.get(key);
    const count = projection
      ? result?.status === "ready"
        ? (result.count ?? null)
        : null
      : population.count;
    const status = projection
      ? (result?.status ?? "missing")
      : count === null
        ? "unavailable"
        : (result?.status ?? (options.signals ? "missing" : "ready"));
    const stats = result?.status === "ready" ? result.statistics : undefined;
    const parent = (g?: Gate) => (g?.parent_id ? sample.gates.find((p) => p.id === g.parent_id) : undefined);
    const base = (g?: Gate) =>
      !g
        ? null
        : g.parent_id == null
          ? sample.events
          : parent(g)?.available === false
            ? null
            : parent(g)?.count;
    const volume = setting?.(sample.id);
    const ncf = preferNcf && !!stats?.some((st) => st.ncf_156);
    const cells = cols.map(({ id }): Cell => {
      switch (id) {
        case "layer":
          return layer ?? null;
        case "sample":
          return sample.name;
        case "gate":
          return (projection?.name || gate?.name || gate?.id || l("All events", "全部事件")) + (other ? " *" : "");
        case "count":
          return count;
        case "parent":
          return percent(count, projection ? (projection.parent?.count ?? sample.events) : base(gate));
        case "grandparent":
          return percent(count, base(projection ? projection.parent : parent(gate)));
        case "total":
          return percent(count, sample.events);
        case "absolute":
          return absoluteCount(count, volume);
        case "unit":
          return volume ? "/" + (volume.unit === "uL" ? "µL" : volume.unit) : null;
        default: {
          const index = plot.settings[id[0] as Axis];
          if (sample.unavailable_channels?.[index] != null) return null;
          return metricValue(stats?.[index], id.slice(2), options, ncf);
        }
      }
    });
    return { population, cells, ncf, status };
  });
}
// A hidden grid uses the same human-readable values as its visible counterpart.
// TSV/CSV exports still use the unrounded numbers in GridRow.cells.
export function displayCell(value: Cell, column: Column, decimals: number) {
  if (typeof value === "number" && ["parent", "grandparent", "total"].includes(column.id))
    return formatEventPercent(value, column.digits);
  return value == null ? "—" : typeof value === "number"
    ? formatNumber(value, /[.](mean|median)$/.test(column.id) ? decimals : column.digits)
    : value;
}
export function completeTable(rows: GridRow[], layers?: Source[]) {
  if (!rows.length || rows.some(r => r.status !== "ready" && r.status !== "unavailable")) return false;
  // A stale parent or view can cause layerPopulations to skip a source.
  // Do not pair an image of N visible layers with a partial table.
  if (!layers) return true;
  const seen = new Set(rows.map(r => r.population.layer));
  return seen.size === layers.length && layers.every((src, i) => src.layer === i + 1 && seen.has(src.layer));
}
// Both plot menu commands resolve the same table, independently of whether
// the grid is mounted. A cell selection belongs only to the grid's Copy action.
export async function readPlotTable(
  owner: OverlayTable,
  fields: string[],
  read: ReturnType<typeof makeReader>,
  current: () => boolean,
  preferNcf: boolean,
  l: Label,
  setting?: (id: string) => AbsoluteSetting | undefined,
  layers?: Source[],
) {
  const { sample, plot, view } = owner;
  if (!current() || !view || view.id !== plot.id || view.sample_id !== sample.id ||
      plot.kind === "spectrum" || view.data.available === false) return;
  const sources = layers ?? [owner];
  const rows = populations(sources, layers ? owner : undefined);
  if (!rows.length) return;
  if (!layers) {
    // populations filters out unresolved IDs. Never export the remaining
    // rows as if the plot were complete after a gate or parent changed.
    const present = new Set(rows.map(r => r.gate?.id ?? null));
    if (!present.has(plot.population_gate_id) ||
        view.gates.some(g => gateMatches(g, plot.settings) && !present.has(g.id))) return;
  }
  const visible = fieldsForPlot(fields, plot);
  const options = requests(visible);
  const values = await read(rows, options, current);
  if (!values || !current()) return;
  const cols = columns(sources[0], visible, l);
  const grid = gridRows(rows, cols, values, options, preferNcf, l, setting);
  if (completeTable(grid, layers)) return { cols, grid, sources };
}
export function imageTable(cols: Column[], rows: GridRow[], sources: Source[], decimals: number) {
  const headings = cols.map(c => c.title + gainStar(sources.some(src => plotGain(src, c.id)) || undefined));
  const table = rows.map(({ population, cells, ncf }) => cols.map((c, j) => {
    const v = cells[j];
    return displayCell(v, c, decimals) + gainStar(v == null ? undefined : plotGain(population, c.id)) +
      (ncf && c.id === "gate" ? "†" : "");
  }));
  return { table: [headings, ...table], ncf: rows.some(r => r.ncf) };
}
export type CellPoint = { r: number; c: number };
export type Selection = { anchor: CellPoint; end: CellPoint };
export function bounds(s: Selection) {
  return {
    top: Math.min(s.anchor.r, s.end.r),
    bottom: Math.max(s.anchor.r, s.end.r),
    left: Math.min(s.anchor.c, s.end.c),
    right: Math.max(s.anchor.c, s.end.c),
  };
}
export function tableText(
  cols: Column[],
  rows: GridRow[],
  sep: "," | "\t",
  header = true,
  selection?: Selection,
) {
  const { top, bottom, left, right } = selection
    ? bounds(selection)
    : { top: 0, bottom: rows.length - 1, left: 0, right: cols.length - 1 };
  const labels = cols.slice(left, right + 1).map((c) => c.full);
  return delimited(
    [...(header ? [labels] : []), ...rows.slice(top, bottom + 1).map((r) => r.cells.slice(left, right + 1))],
    sep,
  );
}
