import { annotationCells, annotationFields, projectNumberField } from "./annotation-fields.ts";
import { batchGains, rowGains } from "./batch-gain.ts";
import { batchMetadata, batchMetadataFields, type BatchMetadata, type BatchMetadataInput } from "./batch-metadata.ts";
import type { GainMark } from "./gain-indicator";
import type { RankId } from "./batch-extras";
import { absoluteCount, type AbsoluteSetting } from "./absolute-count.ts";
import type { ViewIndex } from "./fit-views";
import type { FitRecord } from "./fit-record";
import {
  bindFits,
  fitColumns,
  fitRows,
  isFitMode,
  populationPath,
  type BatchFit,
  type FitMode,
  type FitStatus,
} from "./batch-fits.ts";
import { compileFormulas, formulaTitle, type Formula } from "./batch-formula.ts";
import {
  type ChannelField,
  type Results,
  channelMetrics,
  channelValue,
  fieldId,
  fieldInputs,
  liveMetrics,
  parameterName,
  populationKey,
  savedMetrics,
  statusLabel,
} from "./batch-statistics.ts";
export { parameterName };
import type { Snapshot } from "./ncf-data";
import type { Sample, Workspace } from "./types";

export type Cell = string | number | null;
export type Label = (en: string, zh: string) => string;
export type ChannelMetric = (typeof liveMetrics)[number] | "hpcv" | RankId;
export type Metric = "events" | "count" | "parent" | "grandparent" | "total" | ChannelMetric;
export interface Measurement extends Partial<Record<ChannelMetric, number | null>> {
  reason?: string | null;
  parameter: string;
  plot: string;
  axis: string;
}
export interface Population {
  id: string;
  name: string;
  parentId: string | null;
  count: number | null;
  reason: string | null;
  measurements: Measurement[];
}
export interface BatchSample {
  metadata?: BatchMetadata;
  annotations?: Sample["annotations"];
  statistical_keywords?: Sample["statistical_keywords"];
  gains?: ReturnType<typeof batchGains>;
  absolute?: AbsoluteSetting;
  id: string;
  name: string;
  group: string;
  specimenId?: string;
  projectSpecimenNo?: string;
  fits?: BatchFit[];
  channelLabels?: Map<string, string>;
  plate: string;
  well: string;
  time: string;
  events: number | null;
  populations: Population[];
}
export interface BatchSource {
  id: string;
  saved: boolean;
  samples: BatchSample[];
}

export const finite = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
const count = (x: unknown) => (typeof x === "number" && Number.isSafeInteger(x) && x >= 0 ? x : null);
const all = (events: number | null): Population => ({
  id: "",
  name: "",
  parentId: null,
  count: events,
  reason: null,
  measurements: [],
});

// Keep a stable channel schema while loading. The batch path never fills a
// missing result with the active plot statistics or NCF file values.
export function liveSource(
  samples: Sample[],
  workspace?: Workspace,
  results?: Results,
  cancelled = false,
  records: readonly FitRecord[] = [],
  setting?: (id: string) => AbsoluteSetting | undefined,
  info?: BatchMetadataInput,
  views?: ViewIndex,
): BatchSource {
  const metadata = info?.metadata ?? batchMetadata(workspace, info);
  const nodes = (workspace?.experiment_hierarchy?.nodes ?? []).filter((n) => n.kind === "specimen");
  const owners = new Map<string, typeof nodes>();
  for (const n of nodes) for (const id of n.sample_ids) owners.set(id, [...(owners.get(id) ?? []), n]);
  const ids = new Set(samples.map((s) => s.id));
  const nodeIds = new Map<string, number>();
  for (const n of nodes) nodeIds.set(n.id, (nodeIds.get(n.id) ?? 0) + 1);
  // A fit may appear in more than one plot. Use the validated bindings of
  // this sample and link; names alone must not join otherwise unrelated fits.
  const plotNames = new Map<string, string[]>();
  if (views?.size) {
    const hosts = new Map(samples.map(s => [s.id, new Map(s.plots.map(p => [p.id, p.name]))]));
    for (const v of views.values()) {
      const name = hosts.get(v.sample)?.get(v.plot);
      if (!name || v.record.input.sample_id !== v.sample || v.record.linkId !== v.link) continue;
      const key = JSON.stringify([v.sample, v.record.id, v.link]);
      const names = plotNames.get(key) ?? [];
      names.push(name);
      plotNames.set(key, names);
    }
  }
  const fitsBySample = new Map<string, FitRecord[]>();
  for (const fit of records) {
    const bucket = fitsBySample.get(fit.input.sample_id) ?? [];
    bucket.push(fit);
    fitsBySample.set(fit.input.sample_id, bucket);
  }
  const complete = new Set(
    nodes.filter(
      (n) =>
        workspace?.explicit_experiment_hierarchy &&
        nodeIds.get(n.id) === 1 &&
        n.sample_ids.every((id) => ids.has(id) && owners.get(id)?.length === 1),
    ),
  );
  return {
    id: "workspace",
    saved: false,
    samples: samples.map((s) => {
      const events = count(s.events);
      const populations: Population[] = [
        all(events),
        ...s.gates.map((g) => ({
          id: g.id,
          name: g.name,
          parentId: g.parent_id,
          count: g.available === false ? null : count(g.count),
          reason: g.available === false ? g.unavailable_reason || "unavailable" : null,
          measurements: [],
        })),
      ];
      if (results) {
        for (const g of populations) {
          const result = results.get(populationKey(s.id, g.id || null));
          const reason =
            g.reason ||
            (result?.status === "ready"
              ? undefined
              : (result?.status ?? (cancelled ? "cancelled" : "calculating")));
          g.measurements = s.channels.map((c, i) =>
            channelValue(
              c.name,
              result?.status === "ready" ? result.statistics[i] : undefined,
              reason,
              result?.status === "ready" ? result.ranks : undefined,
            ),
          );
        }
      } else if (workspace?.active_id === s.id) {
        const plot = s.plots.find((p) => p.id === s.active_plot_id);
        const scope = plot?.selected_gate_id ?? workspace.selected_gate ?? plot?.population_gate_id ?? "";
        const pop = populations.find((g) => g.id === scope);
        if (pop && pop.count != null && pop.count > 0) {
          pop.measurements = workspace.statistics.map((stat) => channelValue(stat.channel, stat));
        }
      }
      const owner = owners.get(s.id);
      const specimen = owner?.length === 1 ? owner[0] : undefined;
      const sample: BatchSample = {
        metadata: metadata.get(s),
        projectSpecimenNo: specimen ? s.projectSpecimenNo : undefined,
        ...(s.annotations ? { annotations: s.annotations } : {}),
        ...(s.statistical_keywords ? {statistical_keywords:s.statistical_keywords} : {}),
        absolute: setting?.(s.id),
        gains: batchGains(s),
        id: s.id,
        name: s.name,
        group: specimen?.name ?? "",
        specimenId: specimen && complete.has(specimen) ? specimen.id : undefined,
        channelLabels:
          specimen && complete.has(specimen) ? new Map(s.channels?.map((c) => [c.name, c.label])) : undefined,
        plate: s.location?.plate ?? "",
        well: s.location?.well ?? "",
        time: metadata.get(s)?.time ?? "",
        events,
        populations,
      };
      sample.fits = bindFits(
        sample,
        fitsBySample.get(s.id) ?? [],
        (s.channels ?? []).map((c, i) => (s.unavailable_channels?.[i] == null ? c : undefined)),
      );
      if (plotNames.size) for (const f of sample.fits)
        if (f.linkId) f.plots = plotNames.get(JSON.stringify([sample.id, f.id, f.linkId]));
      return sample;
    }),
  };
}

// NCF snapshot rows are immutable file records. Do not combine their denominators
// or plot measurements with session edits, including edits to the current well.
export function savedSource(snapshot: Snapshot): BatchSource {
  return {
    id: "NCF · " + snapshot.name + " · " + snapshot.sha,
    saved: true,
    samples: snapshot.samples.map((t) => {
      const events = count(t.events);
      const populations: Population[] = [
        all(events),
        ...t.gates.map((g) => {
          const stat = g.stat;
          const reason = stat.expired
            ? "expired"
            : stat.calculating
              ? "calculating"
              : count(stat.inGate) == null ||
                  events == null ||
                  stat.inGate > events ||
                  (stat.total != null && stat.total !== events)
                ? "unavailable"
                : null;
          return {
            id: String(g.id),
            name: g.name,
            parentId: g.parentId == null ? null : String(g.parentId),
            count: reason ? null : stat.inGate,
            reason,
            measurements: [],
          };
        }),
      ];
      for (const p of t.plots) {
        if (p.gateId == null) continue;
        const pop = populations.find((g) => g.id === (p.gateId === 0 ? "" : String(p.gateId)));
        if (!pop || pop.count == null || p.inGate !== pop.count || pop.count === 0) continue;
        for (const axis of ["x", "y"] as const) {
          const read = (key: (typeof savedMetrics)[number]) => finite(p.savedStats[key + "_" + axis]);
          pop.measurements.push({
            parameter: p[axis].name,
            plot: p.name,
            axis: axis.toUpperCase(),
            median: read("median"),
            mean: read("mean"),
            std: read("std"),
            cv: read("cv"),
            geomean: read("geomean"),
          });
        }
      }
      return {
        id: t.id,
        name: t.name,
        group: t.group,
        time: t.time,
        plate: t.spec.plate ?? "",
        well: t.well,
        events,
        populations,
      };
    }),
  };
}

export function relative(s: BatchSample, g: Population) {
  const parent = g.id ? s.populations.find((p) => p.id === (g.parentId ?? "")) : undefined;
  const grandparent = parent?.id ? s.populations.find((p) => p.id === (parent.parentId ?? "")) : undefined;
  const percent = (base?: number | null) =>
    g.count == null || base == null || base <= 0 || g.count > base ? null : (100 * g.count) / base;
  return {
    parent,
    parentCount: parent?.count ?? null,
    percentParent: percent(parent?.count),
    percentGrandparent: percent(grandparent?.count),
    percentTotal: percent(s.events),
  };
}

export function uniquePopulation(s: BatchSample, name: string) {
  if (!name) return s.populations[0];
  const matches = s.populations.filter((p) => p.id && p.name === name);
  return matches.length === 1 ? matches[0] : undefined;
}
export function stainIndex(a: Measurement | undefined, b: Measurement | undefined) {
  if (
    !a ||
    !b ||
    a.reason ||
    b.reason ||
    a.mean == null ||
    b.mean == null ||
    !Number.isFinite(a.mean) ||
    !Number.isFinite(b.mean) ||
    a.mean === b.mean
  )
    return null;
  const negative = a.mean < b.mean ? a : b;
  if (negative.std == null || !Number.isFinite(negative.std) || negative.std <= 0) return null;
  return finite(Math.abs(a.mean - b.mean) / 2 / negative.std);
}
function fieldValue(s: BatchSample, f: ChannelField) {
  if (f.metric === "absolute")
    return absoluteCount(uniquePopulation(s, f.gate)?.count, s.absolute && { ...s.absolute, unit: "uL" });
  if (f.metric !== "stainIndex") return measure(s, f.gate, f.metric, f.parameter);
  if (!f.gate || !f.otherGate || f.gate === f.otherGate) return null;
  const read = (name: string) => {
    const g = uniquePopulation(s, name);
    if (!g?.count) return;
    const matches = g.measurements.filter((m) => parameterName(m) === f.parameter);
    return matches.length === 1 ? matches[0] : undefined;
  };
  return stainIndex(read(f.gate), read(f.otherGate));
}
export function fieldCells(s: BatchSample, fields: ChannelField[]) {
  return Object.fromEntries(fields.map((f) => [fieldId(f), fieldValue(s, f)]));
}
export function measure(s: BatchSample, name: string, metric: Metric, parameter = "") {
  if (metric === "events") return s.events;
  const g = uniquePopulation(s, name);
  if (g?.count == null) return null;
  switch (metric) {
    case "count":
      return g.count;
    case "parent":
      return relative(s, g).percentParent;
    case "grandparent":
      return relative(s, g).percentGrandparent;
    case "total":
      return relative(s, g).percentTotal;
    default: {
      const matches = g.measurements.filter((m) => parameterName(m) === parameter);
      return matches.length === 1 ? finite(matches[0][metric]) : null;
    }
  }
}

export const gateNames = (samples: BatchSample[]) => [
  ...new Set(samples.flatMap((s) => s.populations.map((g) => g.name).filter(Boolean))),
];
export const plateNames = (samples: BatchSample[]) => [
  ...new Set(samples.map((s) => s.plate).filter(Boolean)),
];

export function sorted<T>(rows: T[], read: (row: T) => Cell, direction: 1 | -1) {
  const collator = new Intl.Collator(undefined, { numeric: true });
  return [...rows].sort((a, b) => {
    const x = read(a),
      y = read(b);
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
    return (
      (typeof x === "number" && typeof y === "number" ? x - y : collator.compare(String(x), String(y))) *
      direction
    );
  });
}

// Keep measurements unrounded, blanks empty, and text cells safe to paste in a spreadsheet.
export function delimited(rows: Cell[][], sep: "," | "\t") {
  const csv = sep === ",";
  const encode = (value: Cell) => {
    if (typeof value !== "string") return value == null || !Number.isFinite(value) ? "" : String(value);
    const text = /^\s*[=+@-]/.test(value) ? "'" + value : value;
    return csv ? '"' + text.replaceAll('"', '""') + '"' : text.replace(/[\r\n\t]/g, " ");
  };
  return (csv ? "\uFEFF" : "") + rows.map((row) => row.map(encode).join(sep)).join("\r\n") + "\r\n";
}

export type Mode = "samples" | "rows" | "gates" | "channels" | "specimens" | FitMode;
export interface Row {
  signalGain?: number;
  gains?: Map<string, GainMark>;
  fitStatus?: FitStatus;
  series?: string;
  members?: BatchSample[];
  id: string;
  sample: BatchSample;
  gate?: Population;
  cells: Record<string, Cell>;
}
export interface Column {
  id: string;
  name: string;
  digits?: number;
  eventPercent?: boolean;
  hidden?: boolean;
  formula?: Formula;
}
export interface ColumnCopy {
  id: string;
  of: string;
}
interface Props {
  copies?: ColumnCopy[];
  source: BatchSource;
  l: Label;
  fields?: ChannelField[];
  series?: string;
  ranks?: number[];
}

export function tableData(
  { source, l, fields = [], series, ranks = [], copies = [] }: Props,
  mode: Mode,
  metric: Metric,
  formulas: Formula[] = [],
) {
  const { samples, saved } = source;
  const names = gateNames(samples);
  const all = l("All events", "全部事件");
  const columns: Column[] = [
    { id: "sample", name: l("Sample", "样本") },
    { id: "id", name: saved ? "SD" : l("Sample ID", "样本 ID"), hidden: !saved && mode === "samples" },
    {
      id: "group",
      name: saved ? l("Group", "组") : l("Specimen", "标本"),
      hidden: !samples.some((s) => s.group),
    },
    { id: "plate", name: l("Plate", "孔板"), hidden: !samples.some((s) => s.plate) },
    { id: "well", name: l("Well", "孔位"), hidden: !samples.some((s) => s.well) },
    { id: "events", name: l("Total events", "总事件"), digits: 0, hidden: mode === "channels" },
    ...(saved ? [{ id: "time", name: l("Run time", "采集时间"), hidden: mode !== "samples" }] : []),
  ];
  if (mode === "samples" && !saved)
    columns.splice(2, 0, {
      id: "specimenId",
      name: l("Specimen ID", "标本 ID"),
      hidden: true,
    });
  if (!saved && mode !== "specimens")
    for (const [id, en, zh] of batchMetadataFields)
      columns.push({ id, name: l(en, zh), hidden: mode !== "samples" || (id !== "time" && id !== "specimenNo") });
  if (mode === "specimens") {
    columns.splice(
      0,
      columns.length,
      { id: "group", name: l("Specimen", "标本") },
      { id: "specimenId", name: l("Specimen ID", "标本 ID") },
      { id: "specimenTime", name: l("Run time", "采集时间"), hidden: true },
      { id: "members", name: l("Samples", "样本数"), digits: 0 },
      { id: "sample", name: l("Sample names", "样本名") },
      { id: "id", name: l("Sample IDs", "样本 ID"), hidden: true },
      { id: "plate", name: l("Plates", "孔板"), hidden: true },
      { id: "well", name: l("Wells", "孔位"), hidden: true },
      { id: "events", name: l("Mean total events", "平均总事件"), digits: 2 },
    );
  }
  // A saved statistics view must remain readable during rebinding even
  // when a live reader has no specimen labels yet. Only the values are optional.
  if (!saved) {
    const [id, en, zh] = projectNumberField;
    const index = columns.findIndex(c => c.id === "group");
    const visible = (mode === "samples" || mode === "specimens") && samples.some(s => s.projectSpecimenNo);
    columns.splice(index, 0, { id, name: l(en, zh), hidden: !visible });
  }
  if (isFitMode(mode)) {
    // Keep the model outputs visible on a standard workstation. Identity
    // columns remain selectable for detailed exports.
    for (const col of columns) if (["plate", "events", "group"].includes(col.id)) col.hidden = true;
    columns.push(...fitColumns(mode, l));
  } else if (mode === "gates" || mode === "specimens") {
    const suffix = {
      count: l("Count", "事件数"),
      parent: l("Parent %", "占父群 %"),
      grandparent: l("Grandparent %", "占上两级 %"),
      total: l("Total %", "占总群 %"),
    };
    names.forEach((name) =>
      columns.push({
        id: "gate:" + name,
        name:
          (mode === "specimens" ? l("All · mean · ", "全部 · 平均 · ") : "") +
          name +
          " · " +
          suffix[metric as keyof typeof suffix],
        digits: metric === "count" && mode !== "specimens" ? 0 : 2,
        eventPercent: metric === "parent" || metric === "grandparent" || metric === "total",
      }),
    );
  } else if (mode !== "samples") {
    columns.push(
      { id: "gate", name: l("Gate", "门") },
      { id: "gateId", name: l("Gate ID", "门 ID"), hidden: true },
    );
    if (mode === "channels") {
      if (saved) columns.push({ id: "plot", name: l("Plot", "图") }, { id: "axis", name: l("Axis", "轴") });
      columns.push({ id: "parameter", name: l("Channel", "通道") });
    }
    columns.push({ id: "count", name: l("Count", "事件数"), digits: 0 });
    if (mode === "rows")
      columns.push(
        { id: "parent", name: l("Parent", "父群") },
        { id: "parentId", name: l("Parent ID", "父群 ID"), hidden: true },
        { id: "parentCount", name: l("Parent events", "父群事件"), digits: 0 },
        { id: "percentParent", eventPercent: true, name: l("Parent %", "占父群 %"), digits: 2 },
        { id: "percentGrandparent", eventPercent: true, name: l("Grandparent %", "占上两级 %"), digits: 2, hidden: true },
        { id: "percentTotal", eventPercent: true, name: l("Total %", "占总群 %"), digits: 2 },
        {
          id: "reason",
          name: l("Status", "状态"),
          hidden: !samples.some((s) => s.populations.some((g) => g.reason)),
        },
      );
    else {
      const showStatus = samples.some((s) => s.populations.some((p) => p.measurements.some((m) => m.reason)));
      columns.push(
        ...channelMetrics(saved, l, ranks).map((c) => ({
          ...c,
          hidden: !["median", "mean", "std", "cv", "geomean", "valid_count"].includes(c.id),
        })),
      );
      if (!saved) columns.push({ id: "reason", name: l("Status", "状态"), hidden: !showStatus });
    }
  }
  // Live annotations are opt-in text columns. A specimen aggregate has no
  // single owning sample and saved NCF rows represent the immutable source.
  const annotated = mode !== "specimens" && !saved && samples.some((s) => s.annotations);
  if (annotated)
    for (const [id, en, zh] of annotationFields(samples))
      if (id !== projectNumberField[0]) columns.push({ id, name: l(en, zh), hidden: true });
  // Duplicates of fixed metadata or built-in metrics stay tied to the current measurement.
  const fixed = new Map(columns.map((c) => [c.id, c]));
  const copyIds = new Set<string>();
  if (!Array.isArray(copies) || copies.length > 64) throw Error(l("Invalid column copies.", "重复列无效。"));
  for (const item of copies) {
    const src = fixed.get(item?.of);
    if (!src || typeof item.id !== "string" || !/^copy[1-9]\d{0,3}$/.test(item.id) || copyIds.has(item.id))
      throw Error(l("Invalid column copy.", "重复列无效。"));
    copyIds.add(item.id);
    columns.push({
      ...src,
      id: item.id,
      name: src.name + " · " + l("Copy ", "副本 ") + item.id.slice(4),
      hidden: false,
    });
  }
  columns.push(...fieldInputs(fields, saved, l));
  const inputs = columns.filter((c) => c.digits != null);
  const compiled = compileFormulas(formulas, inputs, l);
  for (const f of formulas) columns.push({ id: f.id, name: formulaTitle(f), formula: f });
  const rows: Row[] = mode === "specimens" ? specimenRows(samples, names, metric, fields) : [];
  if (mode !== "specimens")
    for (const s of samples) {
      const base = {
        ...fieldCells(s, fields),
        ...(!saved ? Object.fromEntries(batchMetadataFields.map(([id]) => [id, s.metadata?.[id] ?? null])) : {}),
        ...(annotated ? annotationCells(s) : {}),
        ...(!saved ? { projectSpecimenNo: s.projectSpecimenNo ?? null } : {}),
        sample: s.name,
        id: s.id,
        group: s.group || null,
        ...(mode === "samples" ? { specimenId: s.specimenId ?? null } : {}),
        plate: s.plate || null,
        well: s.well || null,
        time: s.time || null,
        events: s.events,
      };
      if (isFitMode(mode)) {
        rows.push(...fitRows(s, mode, l, base, series));
        continue;
      }
      if (mode === "samples") {
        rows.push({ id: s.id, sample: s, cells: base });
        continue;
      }
      if (mode === "gates") {
        const cells: Record<string, Cell> = { ...base };
        for (const name of names) cells["gate:" + name] = measure(s, name, metric);
        rows.push({ id: s.id, sample: s, cells });
        continue;
      }
      for (const g of s.populations) {
        const id = JSON.stringify([s.id, g.id]);
        const common = { ...base, gate: g.id ? g.name : all, gateId: g.id || null, count: g.count };
        if (mode === "channels") {
          g.measurements.forEach((m, i) =>
            rows.push({
              id: id + "-" + i,
              signalGain: s.gains?.indexed.get(i),
              sample: s,
              gate: g,
              cells: { ...common, ...m, reason: statusLabel(m.reason, l) },
            }),
          );
          continue;
        }
        const { parent, ...values } = relative(s, g);
        const reason = statusLabel(g.reason, l);
        rows.push({
          id,
          sample: s,
          gate: g,
          cells: {
            ...common,
            ...values,
            reason,
            parent: parent ? (parent.id ? parent.name : all) : null,
            parentId: parent?.id || null,
          },
        });
      }
    }
  for (const row of rows) {
    for (const c of copies) row.cells[c.id] = row.cells[c.of];
    const gains = rowGains(row, fields, copies);
    compiled.forEach((read, i) => {
      const value = row.fitStatus && row.fitStatus !== "ok" ? null : read(row.cells),
        f = formulas[i];
      row.cells[f.id] = value !== null && f.format === "text" ? String(value) : value;
      if (gains?.size && value !== null && [...read.refs].some((id) => gains.has(id))) gains.set(f.id, true);
    });
    if (gains?.size) row.gains = gains;
  }
  return { columns, rows, inputs };
}

// With specimen as column (guide pp. 274–275): each specimen is a row.
// "All" is the arithmetic mean across samples, never a pooled event ratio.
function specimenValue(
  members: BatchSample[],
  sampleName: string,
  gate: string,
  metric: Metric | ChannelField,
) {
  const field = typeof metric === "object" ? metric : undefined;
  const parameter = field?.parameter ?? "";
  const selected = sampleName ? members.filter((s) => s.name === sampleName) : members;
  if (!selected.length || (sampleName && selected.length !== 1)) return null;
  // Guide p. 275: a specimen average is undefined across different reporting units.
  if (field?.metric === "absolute" && !sampleName && new Set(selected.map((s) => s.absolute?.unit)).size > 1)
    return null;
  const paths = new Set<string>();
  let result = 0;
  for (const s of selected) {
    const g = uniquePopulation(s, gate);
    const path = populationPath(s, g);
    if (!path || g?.count == null) return null;
    const other = field?.otherGate ? populationPath(s, uniquePopulation(s, field.otherGate)) : undefined;
    if (field?.otherGate && !other) return null;
    paths.add(JSON.stringify([path, other, parameter ? s.channelLabels?.get(parameter) : null]));
    const n = typeof metric === "object" ? fieldValue(s, metric) : measure(s, gate, metric);
    if (n == null) return null;
    result += n / selected.length;
  }
  return paths.size === 1 && Number.isFinite(result) ? result : null;
}
function specimenRows(
  samples: BatchSample[],
  names: string[],
  metric: Metric,
  fields: ChannelField[],
): Row[] {
  const groups = new Map<string, BatchSample[]>();
  for (const s of samples)
    if (s.specimenId) {
      const bucket = groups.get(s.specimenId) ?? [];
      bucket.push(s);
      groups.set(s.specimenId, bucket);
    }
  return Array.from(groups, ([specimenId, members]) => {
    const [first] = members;
    const cells: Record<string, Cell> = {
      specimenId,
      projectSpecimenNo: members.every(s => s.projectSpecimenNo === first.projectSpecimenNo)
        ? first.projectSpecimenNo ?? null : null,
      // Never imply the first tube's time applies to a whole specimen.
      specimenTime: first.time && members.every(s => s.time === first.time) ? first.time : null,
      group: first.group,
      members: members.length,
      sample: members.map((s) => s.name).join(" / "),
      id: members.map((s) => s.id).join(" / "),
      plate: [...new Set(members.map((s) => s.plate).filter(Boolean))].join(" / "),
      well: members.map((s) => s.well || "—").join(" / "),
      events: specimenValue(members, "", "", "events"),
    };
    for (const name of names) cells["gate:" + name] = specimenValue(members, "", name, metric);
    for (const f of fields) cells[fieldId(f)] = specimenValue(members, f.sampleName ?? "", f.gate, f);
    return { id: JSON.stringify(["specimen", specimenId]), sample: first, members, cells };
  });
}
