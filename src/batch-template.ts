import { gateNames, uniquePopulation, type BatchSource, type BatchSample, type Label } from "./batch-data.ts";
import { populationPath, isFitMode } from "./batch-fits.ts";
import { reference, type Formula } from "./batch-formula.ts";
import type { ChannelField } from "./batch-statistics.ts";
import { limit, loadSettings, saveSettings, type BatchSettings } from "./batch-settings.ts";
import { dimensions, plateTypes } from "./plate-view.ts";
import { mapPlate } from "./heat-map.ts";
import {
  checkSlots,
  encodeTargets,
  resolveTargets,
  slots,
  templateTargets,
  type FitBinding,
  type TargetSelection,
} from "./batch-template-targets.ts";
import type { Workspace } from "./types";

const format = "flowforge-batch-template";
type Bindings = { gates: string[][]; channels: [string, string][]; fits?: FitBinding[] };
export type BatchTemplate = {
  format: typeof format;
  version: 1 | 2;
  usePlate: boolean;
  bindings: Bindings;
  settings: BatchSettings;
};
export type BatchPreview = { settings: BatchSettings; samples: number; names: string[]; bindings: Bindings };
const unavailable = (l: Label) => Error(l("Invalid portable template.", "跨项目模板无效。"));
const unsupported = (l: Label) =>
  Error(
    l(
      "Use a source-specific template for fits or named sample fields.",
      "拟合和指定样本列请使用原项目模板。",
    ),
  );
const sourceError = (l: Label) =>
  Error(l("Choose the current analysis for portable templates.", "跨项目模板请使用当前分析。"));

// Reconstruct the settings explicitly. Row ids, text filters, well selections,
// source labels and private extension fields must never leave the project.
function portable(s: BatchSettings, l: Label, extended = false): BatchSettings {
  const field = ({ metric, gate, parameter, otherGate, sampleName, copy }: ChannelField) => {
    if (sampleName && !extended) throw unsupported(l);
    return { metric, gate, parameter, otherGate, sampleName, copy };
  };
  const formula = ({ id, name, expression, format, decimals, grouping }: Formula) => ({
    id,
    name,
    expression,
    format,
    decimals,
    grouping,
  });
  if (s.type === "table") {
    if (!extended && (isFitMode(s.mode) || s.series !== undefined || s.validOnly !== undefined))
      throw unsupported(l);
    return {
      type: "table",
      mode: s.mode,
      ...(extended && isFitMode(s.mode) && { series: s.series, validOnly: s.validOnly }),
      metric: s.metric,
      autoAdd: s.autoAdd,
      summary: s.summary,
      shown: s.shown,
      ranks: s.ranks,
      parameter: s.parameter,
      gate: s.gate,
      fields: s.fields?.map(field),
      copies: s.copies?.map(({ id, of }) => ({ id, of })),
      aliases: s.aliases?.map(({ id, name }) => ({ id, name })),
      formulas: s.formulas?.map(formula),
      sort: s.sort && { id: s.sort.id, dir: s.sort.dir },
      plate: "",
      query: "",
      only: false,
      excluded: [],
    };
  }
  return {
    type: "heat",
    plate: "",
    layout: s.layout,
    index: s.index,
    labels: s.labels,
    values: s.values,
    actual: s.actual,
    ...(s.splitWells !== undefined && { splitWells: s.splitWells }),
    stats: s.stats.map((c) => {
      if (c.fit && !extended) throw unsupported(l);
      const { metric, gate, parameter, mode, low, high, threshold, palette } = c;
      return {
        metric,
        gate,
        parameter,
        mode,
        low,
        high,
        threshold,
        palette,
        ...(extended && c.fit && { fit: { mode: c.fit.mode, key: c.fit.key, series: c.fit.series } }),
        ...(c.hidden !== undefined && { hidden: c.hidden }),
        fields: c.fields?.map(field),
        formula: c.formula && formula(c.formula),
      };
    }),
  };
}
const distinct = (items: (string | undefined)[]) =>
  [...new Set(items.filter((v): v is string => !!v))].sort();

function requirements(settings: BatchSettings, source: BatchSource) {
  const table = settings.type === "table" ? settings : undefined;
  const stats = settings.type === "heat" ? settings.stats : [];
  const fields = table?.fields ?? stats.flatMap((c) => c.fields ?? []);
  const columns = table
    ? [
        ...table.shown,
        table.sort?.id ?? "",
        ...(table.aliases ?? []).map((a) => a.id),
        ...(table.copies ?? []).map((c) => c.of),
      ]
    : [];
  const expressions = table?.formulas ?? stats.flatMap((c) => (c.formula ? [c.formula] : []));
  const { fits } = slots(settings);
  const series = fits.map(([id]) =>
    source.samples.flatMap((s) => s.fits ?? []).find((f) => f.series === id)!,
  );
  const gates = distinct([
    ...series.map((f) => f.path.at(-1)),
    table?.gate.startsWith("#") ? table.gate.slice(1) : "",
    ...stats.map((c) => c.gate),
    ...columns.filter((id) => id.startsWith("gate:")).map((id) => id.slice(5)),
    ...fields.filter((f) => !f.sampleName).flatMap((f) => [f.gate, f.otherGate]),
    ...gateNames(source.samples).filter((name) =>
      expressions.some((f) => f.expression.includes(reference("gate:" + name))),
    ),
  ]);
  const parameters = distinct([
    table?.parameter,
    ...stats.map((c) => c.parameter),
    ...fields.filter((f) => !f.sampleName).map((f) => f.parameter),
    ...series.map((f) => f.parameter),
  ]);
  const named = fields.filter((f) => f.sampleName);
  return {
    gates: distinct([...gates, ...named.flatMap((f) => [f.gate, f.otherGate])]),
    parameters: distinct([...parameters, ...named.map((f) => f.parameter)]),
    gateScope: (s: BatchSample, g: string) =>
      gates.includes(g) || named.some((f) => f.sampleName === s.name && (f.gate === g || f.otherGate === g)),
    channelScope: (s: BatchSample, p: string) =>
      parameters.includes(p) || named.some((f) => f.sampleName === s.name && f.parameter === p),
  };
}

// Matching display names alone would conflate two different parent chains.
// Resolve all bound columns separately for every target, including hidden rows.
function describe(
  source: BatchSource,
  settings: BatchSettings,
  l: Label,
  workspace?: Workspace,
): BatchPreview {
  if (source.saved) throw sourceError(l);
  const samples = source.samples.filter((s) => !settings.plate || s.plate === settings.plate);
  if (
    !samples.length ||
    samples.some((s) => !s.id) ||
    new Set(samples.map((s) => s.id)).size !== samples.length
  )
    throw Error(l("Select a destination with unique samples.", "请选择包含唯一标识样本的目标。"));
  if (settings.type === "table" && settings.mode === "specimens" && samples.some((s) => !s.specimenId))
    throw Error(l("Assign the samples to specimens first.", "请先将样本分配至标本。"));
  if (settings.type === "heat") {
    const grid = mapPlate(samples, settings.plate, dimensions(settings.layout));
    if (grid.outside || grid.wells.some((w) => w.samples.length > 1 || w.status === "ambiguous"))
      throw Error(
        l("Match the plate size and assign one tube per well.", "请匹配孔板尺寸，并确保每孔只有一管。"),
      );
  }
  const { gates, parameters, gateScope, channelScope } = requirements(settings, source);
  if (settings.type === "table" && isFitMode(settings.mode) && !settings.series) {
    // All fits is a view of target records. Never apply to an empty selection.
    const anyFit = samples.some((s) =>
      s.fits?.some(
        (f) =>
          f.mode === settings.mode &&
          f.status === "ok" &&
          (!settings.parameter || f.parameter === settings.parameter) &&
          (!settings.gate ||
            (settings.gate === "all" ? !f.gateId : f.path.at(-1) === settings.gate.slice(1))),
      ),
    );
    if (!anyFit) throw Error(l("No valid fit for this selection.", "当前选择没有有效拟合。"));
  }
  const channels = new Map(workspace?.samples.map((s) => [s.id, s.channels]));
  const signatures: Bindings = { gates: [], channels: [] };
  for (const gate of gates) {
    let path: string[] | undefined;
    for (const s of samples) {
      if (!gateScope(s, gate)) continue;
      const g = uniquePopulation(s, gate);
      const chain = populationPath(s, g);
      if (
        !chain?.length ||
        chain.some((n) => {
          const match = uniquePopulation(s, n);
          return !match || match.count == null || !!match.reason;
        }) ||
        (path && JSON.stringify(path) !== JSON.stringify(chain))
      )
        throw Error(l("Check gate path", "请核对门路径") + " · " + gate + " · " + s.name);
      path = chain;
    }
    signatures.gates.push(path!);
  }
  for (const parameter of parameters) {
    let label: string | undefined;
    for (const s of samples) {
      if (!channelScope(s, parameter)) continue;
      const definitions = channels.get(s.id);
      const labels = definitions
        ? definitions.filter((c) => c.name === parameter).map((c) => c.label)
        : s.populations[0].measurements
            .filter((m) => m.parameter === parameter)
            .map(() => s.channelLabels?.get(parameter));
      if (
        labels.length !== 1 ||
        typeof labels[0] !== "string" ||
        (label !== undefined && label !== labels[0])
      )
        throw Error(l("Check channel and marker", "请核对通道和标记") + " · " + parameter + " · " + s.name);
      label = labels[0];
    }
    signatures.channels.push([parameter, label!]);
  }
  return { settings, samples: samples.length, names: samples.map((s) => s.name), bindings: signatures };
}
export function saveBatchTemplate(
  source: BatchSource,
  settings: BatchSettings,
  l: Label,
  workspace?: Workspace,
) {
  if (source.saved) throw sourceError(l);
  const validated = loadSettings(saveSettings(source, settings), source, settings.type, l);
  const encoded = encodeTargets(source, validated, l);
  const clean = portable(encoded.settings, l, !!encoded.bindings);
  const { bindings } = describe(source, validated, l, workspace);
  if (encoded.bindings) bindings.fits = encoded.bindings;
  const doc: BatchTemplate = {
    format,
    version: encoded.bindings ? 2 : 1,
    usePlate: !!validated.plate,
    settings: clean,
    bindings,
  };
  const json = JSON.stringify(doc, null, 2);
  if (new TextEncoder().encode(json).length > limit)
    throw Error(l("Template exceeds 2 MiB.", "模板超过 2 MiB。"));
  return json;
}
function canonical(x: unknown) {
  return JSON.stringify(x, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
}
export function readBatchTemplate(
  raw: string,
  type: BatchSettings["type"],
  l: Label,
): BatchTemplate | undefined {
  if (new TextEncoder().encode(raw).length > limit) throw unavailable(l);
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    throw unavailable(l);
  }
  if (input?.format !== format) return;
  try {
    if (
      Object.keys(input).length !== 5 ||
      ![1, 2].includes(input.version) ||
      input.settings?.type !== type ||
      typeof input.usePlate !== "boolean" ||
      Object.keys(input.bindings ?? {}).length !== (input.version === 2 ? 3 : 2) ||
      (input.version === 2 && !checkSlots(input.settings, input.bindings?.fits)) ||
      (type === "heat" && (!input.usePlate || !plateTypes.includes(input.settings.layout))) ||
      !Array.isArray(input.bindings?.gates) ||
      !Array.isArray(input.bindings?.channels) ||
      canonical(input.settings) !== canonical(portable(input.settings, l, input.version === 2))
    )
      throw unavailable(l);
  } catch {
    throw unavailable(l);
  }
  return input as BatchTemplate;
}
export function applyBatchTemplate(
  source: BatchSource,
  doc: BatchTemplate,
  plate: string,
  l: Label,
  workspace?: Workspace,
  selected: TargetSelection = {},
): BatchPreview {
  if (source.saved) throw sourceError(l);
  if (doc.usePlate !== !!plate) throw Error(l("Select a target plate.", "请选择目标孔板。"));
  if (doc.version === 2) {
    if (!doc.bindings.fits || !checkSlots(doc.settings, doc.bindings.fits)) throw unavailable(l);
  } else {
    const { tubes, fits, fitting } = slots(doc.settings);
    if (doc.version !== 1 || doc.bindings.fits || tubes.length || fits.length || fitting)
      throw unavailable(l);
  }
  const targets = templateTargets(source, doc.settings, doc.bindings.fits, plate, l);
  const next = { ...resolveTargets(doc.settings, targets, selected, l), plate };
  if (next.type === "table" && next.mode === "specimens" && next.autoAdd === false) {
    next.knownSpecimens = distinct(source.samples.map((s) => s.specimenId));
  }
  // Ordinary settings imports retain strict source identity. Only this explicit
  // portable format rebuilds the source envelope using current project IDs.
  const settings = loadSettings(saveSettings(source, next), source, next.type, l);
  const preview = describe(source, settings, l, workspace);
  if (JSON.stringify(preview.bindings.gates) !== JSON.stringify(doc.bindings.gates))
    throw Error(l("The gate paths differ.", "门路径不一致。"));
  if (JSON.stringify(preview.bindings.channels) !== JSON.stringify(doc.bindings.channels))
    throw Error(l("The channel or marker labels differ.", "通道或标记名称不一致。"));
  return preview;
}
