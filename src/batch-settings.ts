import {
  extraRank,
  rankId,
  rankLimit,
  requestOptions,
  validAliases,
  validRank,
  type Alias,
} from "./batch-extras.ts";
import { isFitMode, fitSeries } from "./batch-fits.ts";
import { modelMetrics } from "./batch-fit-metrics.ts";
import {
  gateNames,
  plateNames,
  tableData,
  type BatchSource,
  type Label,
  type Metric,
  type Mode,
  type ColumnCopy,
} from "./batch-data.ts";
import { type ChannelField, fieldId, maxFields, parameterNames, channelMetrics } from "./batch-statistics.ts";
import { compileFormulas, type Formula } from "./batch-formula.ts";
import { heatInputs, palettes, type HeatOptions, type HeatTubes } from "./heat-map.ts";
import { validHeatLayout } from "./batch-heat.ts";
import type { PlateType } from "./plate-view";

export interface TableSettings {
  type: "table";
  mode: Mode;
  autoAdd?: boolean;
  knownSpecimens?: string[];
  removed?: string[];
  copies?: ColumnCopy[];
  ranks?: number[];
  aliases?: Alias[];
  formulas?: Formula[];
  fields?: ChannelField[];
  parameter?: string;
  metric: Metric;
  query: string;
  plate: string;
  gate: string;
  shown: string[];
  // Only source-bound layouts need to remember non-default slots of hidden columns.
  columnOrder?: string[];
  sort?: { id: string; dir: 1 | -1 };
  excluded: string[];
  only: boolean;
  summary?: boolean;
  validOnly?: boolean;
  series?: string;
}
export interface HeatSettings {
  type: "heat";
  plate: string;
  stats: HeatOptions[];
  splitWells?: boolean;
  layout: PlateType;
  tubes?: HeatTubes;
  index: number;
  labels: boolean;
  values: boolean;
  actual: boolean;
}
export type BatchSettings = TableSettings | HeatSettings;
export const limit = 2 * 1024 * 1024;

// Save only layout and source identities. Never serialize event values, statistics,
// or guessed replacements. A restored view always reads from its current source.
function identity(source: BatchSource) {
  return { id: source.id, samples: source.samples.map((s) => [s.id, s.name, s.plate, s.well]) };
}
export function saveSettings(source: BatchSource, settings: BatchSettings) {
  return JSON.stringify(
    { format: "flowforge-batch", version: 1, source: identity(source), settings },
    null,
    2,
  );
}
export function loadSettings(
  text: string,
  source: BatchSource,
  type: BatchSettings["type"],
  l: Label,
): BatchSettings {
  const invalid = Error(l("Invalid or incompatible view settings.", "配置无效或与当前视图不兼容。"));
  if (text.length > limit) throw invalid;
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw invalid;
  }
  if (value?.format !== "flowforge-batch" || value.version !== 1 || value.settings?.type !== type)
    throw invalid;
  const current = identity(source);
  const previous = value.source?.samples;
  // A manual layout can follow a strictly appended live experiment. Never
  // transfer settings across a different source, reordered IDs or NCF files.
  const appended =
    type === "table" &&
    !source.saved &&
    typeof value.settings.autoAdd === "boolean" &&
    Array.isArray(previous) &&
    previous.length > 0 &&
    previous.length < current.samples.length &&
    JSON.stringify(value.source) ===
      JSON.stringify({ ...current, samples: current.samples.slice(0, previous.length) });
  if (!appended && JSON.stringify(value.source) !== JSON.stringify(current))
    throw Error(l("Source or sample mapping differs.", "数据来源或样本映射不一致。"));
  const s = value.settings as BatchSettings;
  const plates = plateNames(source.samples),
    gates = gateNames(source.samples);
  const counts = ["count", "parent", "grandparent", "total"];
  const metrics = channelMetrics(source.saved, l, []);
  const validMetric = (id: unknown) =>
    metrics.some((m) => m.id === id) || (!source.saved && extraRank(id) !== undefined);
  const extras: string[] = [];
  function checkFields(fields?: ChannelField[], specimen = false) {
    if (fields === undefined) return;
    if (
      !Array.isArray(fields) ||
      fields.length > maxFields ||
      fields.some(
        (f) =>
          !f ||
          (f.copy !== undefined &&
            (s.type !== "table" || !Number.isInteger(f.copy) || f.copy < 2 || f.copy > 65)) ||
          typeof f.gate !== "string" ||
          typeof f.parameter !== "string" ||
          (specimen
            ? typeof f.sampleName !== "string" ||
              (f.sampleName !== "" && !source.samples.some((x) => x.specimenId && x.name === f.sampleName))
            : f.sampleName !== undefined) ||
          (f.metric !== "stainIndex" && f.otherGate !== undefined) ||
          (f.metric === "stainIndex"
            ? source.saved ||
              !f.gate ||
              !f.otherGate ||
              f.gate === f.otherGate ||
              !gates.includes(f.gate) ||
              !gates.includes(f.otherGate) ||
              !parameterNames(source, f.gate).includes(f.parameter) ||
              !parameterNames(source, f.otherGate).includes(f.parameter)
            : f.metric === "absolute"
              ? source.saved || f.parameter !== "" || (!!f.gate && !gates.includes(f.gate))
              : s.type === "table" && counts.includes(f.metric)
                ? f.parameter !== "" || (!!f.gate && !gates.includes(f.gate))
                : !validMetric(f.metric) || !parameterNames(source, f.gate).includes(f.parameter)),
      ) ||
      new Set(fields.map(fieldId)).size !== fields.length
    )
      throw invalid;
    extras.push(...fields.map((f) => f.metric));
  }
  if (s.type === "table") {
    checkFields(s.fields, s.mode === "specimens");
    if (s.ranks !== undefined) {
      if (
        source.saved ||
        s.mode !== "channels" ||
        !Array.isArray(s.ranks) ||
        s.ranks.length > rankLimit ||
        s.ranks.some((n) => !validRank(n) || extraRank(rankId(n)) === undefined) ||
        new Set(s.ranks).size !== s.ranks.length
      )
        throw invalid;
      extras.push(...s.ranks.map(rankId));
    }
    if (isFitMode(s.mode)) {
      if (
        source.saved ||
        (s.validOnly !== undefined && typeof s.validOnly !== "boolean") ||
        (s.series !== undefined &&
          s.series !== "" &&
          !fitSeries(source, s.mode, l).some((o) => o.id === s.series))
      )
        throw invalid;
    } else if (s.validOnly !== undefined || s.series !== undefined) throw invalid;
    if (s.mode === "samples" && (s.gate || s.parameter)) throw invalid;
    if (s.mode === "specimens" && (source.saved || s.plate || s.gate || s.parameter)) throw invalid;
    if (
      (s.autoAdd !== undefined && (typeof s.autoAdd !== "boolean" || source.saved)) ||
      !["samples", "rows", "gates", "channels", "cycle", "proliferation", "specimens"].includes(s.mode) ||
      !counts.includes(s.metric) ||
      (s.parameter !== undefined &&
        s.parameter !== "" &&
        !(isFitMode(s.mode)
          ? source.samples.some((x) => x.fits?.some((f) => f.mode === s.mode && f.parameter === s.parameter))
          : parameterNames(source).includes(s.parameter))) ||
      typeof s.query !== "string" ||
      (s.plate !== "" && !plates.includes(s.plate)) ||
      typeof s.only !== "boolean" ||
      (s.summary !== undefined && typeof s.summary !== "boolean") ||
      !["", "all", ...gates.map((n) => "#" + n)].includes(s.gate)
    )
      throw invalid;
    const { rows, columns } = tableData(
      { source, l, fields: s.fields, series: s.series, ranks: s.ranks, copies: s.copies },
      s.mode,
      s.metric,
      s.formulas,
    );
    const columnIds = new Set(columns.map((c) => c.id)),
      rowIds = new Set(rows.map((r) => r.id));
    const visibleIds = new Set(Array.isArray(s.shown) ? s.shown : []);
    if (
      (s.aliases !== undefined && !validAliases(s.aliases, columns)) ||
      !Array.isArray(s.shown) ||
      !s.shown.length ||
      visibleIds.size !== s.shown.length ||
      s.shown.some((id) => !columnIds.has(id)) ||
      (s.columnOrder !== undefined &&
        (!Array.isArray(s.columnOrder) ||
          s.columnOrder.length > columnIds.size ||
          new Set(s.columnOrder).size !== s.columnOrder.length ||
          s.columnOrder.some((id) => !columnIds.has(id)) ||
          JSON.stringify(s.columnOrder.filter((id) => visibleIds.has(id))) !== JSON.stringify(s.shown))) ||
      (s.removed !== undefined &&
        (!Array.isArray(s.removed) ||
          s.removed.some((id) => !rowIds.has(id)) ||
          new Set(s.removed).size !== s.removed.length)) ||
      !Array.isArray(s.excluded) ||
      s.excluded.some((id) => !rowIds.has(id)) ||
      (s.sort !== undefined && (!s.sort || !columnIds.has(s.sort.id) || ![1, -1].includes(s.sort.dir)))
    )
      throw invalid;
    if (s.knownSpecimens !== undefined) {
      if (
        s.mode !== "specimens" ||
        s.autoAdd !== false ||
        !Array.isArray(s.knownSpecimens) ||
        s.knownSpecimens.some((id) => typeof id !== "string" || !id)
      )
        throw invalid;
      const known = new Set(s.knownSpecimens);
      s.removed = [
        ...new Set([
          ...(s.removed ?? []),
          ...rows.filter((r) => !known.has(r.sample.specimenId!)).map((r) => r.id),
        ]),
      ];
    }
    if (appended && !s.autoAdd) {
      const known = new Set(source.samples.slice(0, previous.length).map((s) => s.id));
      s.removed = [
        ...new Set([
          ...(s.removed ?? []),
          ...rows.filter((r) => !(r.members ?? [r.sample]).some((m) => known.has(m.id))).map((r) => r.id),
        ]),
      ];
    }
  } else {
    if (
      !plates.includes(s.plate) ||
      !validHeatLayout(source.samples, s.plate, s.layout, s.tubes) ||
      !Array.isArray(s.stats) ||
      (s.splitWells !== undefined && typeof s.splitWells !== "boolean") ||
      s.stats.length > 4 ||
      !Number.isInteger(s.index) ||
      s.index < 0 ||
      s.index >= Math.max(1, s.stats.length) ||
      [s.values, s.labels, s.actual].some((x) => typeof x !== "boolean")
    )
      throw invalid;
    for (const c of s.stats) {
      if (
        !c ||
        (c.hidden !== undefined && typeof c.hidden !== "boolean") ||
        !["auto", "manual", "threshold"].includes(c.mode) ||
        typeof c.palette !== "string" ||
        !Object.hasOwn(palettes, c.palette) ||
        typeof c.gate !== "string" ||
        typeof c.parameter !== "string" ||
        [c.low, c.high, c.threshold].some((n) => typeof n !== "string" || n.length > 80) ||
        (c.mode === "manual" && (!number(c.low) || !number(c.high) || Number(c.low) >= Number(c.high))) ||
        (c.mode === "threshold" && !number(c.threshold))
      )
        throw invalid;
      checkFields(c.fields);
      extras.push(c.metric);
      const fit = c.fit;
      if (
        fit !== undefined &&
        (!fit ||
          source.saved ||
          !isFitMode(fit.mode) ||
          c.metric !== "events" ||
          c.gate ||
          c.parameter ||
          !modelMetrics[fit.mode].includes(fit.key) ||
          !fitSeries(source, fit.mode, l).some((o) => o.id === fit.series))
      )
        throw invalid;
      if (c.formula !== undefined)
        compileFormulas([c.formula], heatInputs(gates, l, c.fields, source.saved, c.fit), l, true);
      if (c.metric === "events") continue;
      if (counts.includes(c.metric)) {
        if (!gates.includes(c.gate)) throw invalid;
      } else if (
        !validMetric(c.metric) ||
        (c.gate && !gates.includes(c.gate)) ||
        !parameterNames(source, c.gate).includes(c.parameter)
      )
        throw invalid;
    }
  }
  if (requestOptions(extras).percentiles.length > rankLimit) throw invalid;
  return s;
}
function number(text: string) {
  return text.trim() !== "" && Number.isFinite(Number(text));
}
