import { type BatchSample, type BatchSource, type Label } from "./batch-data.ts";
import { isFitMode, fitSeries, type FitMode, type BatchFit } from "./batch-fits.ts";
import { fitMetricLabel } from "./batch-fit-metrics.ts";
import { reference } from "./batch-formula.ts";
import type { BatchSettings } from "./batch-settings.ts";
import { fieldId, fieldInputs, maxFields } from "./batch-statistics.ts";
import { isInput } from "./fit-archive.ts";

// Fit series include private names/group IDs. Only the model input, channel,
// marker and population lineage can be compared across workspaces.
export type FitBinding = {
  mode: FitMode;
  model: string;
  parameter: string;
  marker: string;
  path: string[];
  options: [string, unknown][];
};
export type TargetOption = { value: string; title: string };
export type TemplateTarget = { key: string; label: string; detail: string; choices: TargetOption[] };
export type TargetSelection = Readonly<Record<string, string>>;
const tubeSlot = (n: number) => "@tube" + (n + 1);
const fitSlot = (n: number) => "@fit" + (n + 1);

function checkBinding(b: FitBinding) {
  if (
    !b ||
    !isFitMode(b.mode) ||
    typeof b.parameter !== "string" ||
    !b.parameter ||
    typeof b.marker !== "string" ||
    !Array.isArray(b.path) ||
    b.path.some((p) => typeof p !== "string" || !p) ||
    !Array.isArray(b.options) ||
    b.options.some(
      (e) =>
        !Array.isArray(e) ||
        e.length !== 2 ||
        typeof e[0] !== "string" ||
        ["channel", "kind", "sample_id", "gate_id"].includes(e[0]),
    ) ||
    new Set(b.options.map(([k]) => k)).size !== b.options.length ||
    Object.keys(b).length !== 6
  )
    return false;
  const kind =
    b.mode === "cycle"
      ? b.model === "Watson"
        ? "watson"
        : b.model === "Dean–Jett–Fox"
          ? "djf"
          : ""
      : "proliferation";
  const options = Object.fromEntries(b.options);
  if (kind === "proliferation" && (options.model === "floating" ? "Floating" : "Standard") !== b.model)
    return false;
  return isInput({ ...options, kind, sample_id: "target", gate_id: null, channel: 0 });
}
function signature(f: BatchFit): FitBinding | undefined {
  try {
    const [mode, model, , options, parameter, marker, path] = JSON.parse(f.series);
    const result = { mode, model, options, parameter, marker, path };
    if (
      checkBinding(result) &&
      mode === f.mode &&
      model === f.model &&
      parameter === f.parameter &&
      JSON.stringify(path) === JSON.stringify(f.path)
    )
      return result;
  } catch {
    /* Nonstandard or damaged records cannot be a portable target. */
  }
}
const signatureKey = (f: FitBinding) =>
  JSON.stringify([f.mode, f.model, f.parameter, f.marker, f.path, f.options]);

export function slots(s: BatchSettings) {
  const tubes =
    s.type === "table" ? [...new Set(s.fields?.flatMap((f) => (f.sampleName ? [f.sampleName] : [])))] : [];
  const fits = new Map<string, FitMode>();
  if (s.type === "table") {
    if (isFitMode(s.mode) && s.series) fits.set(s.series, s.mode);
  } else {
    for (const c of s.stats) if (c.fit) fits.set(c.fit.series, c.fit.mode);
  }
  return { tubes, fits: [...fits], fitting: s.type === "table" && isFitMode(s.mode) };
}
function validTubeColumns(s: Extract<BatchSettings, { type: "table" }>) {
  const allowed = new Set(s.fields?.map(fieldId));
  const known = (id: string) => !id.startsWith("stat:") || allowed.has(id);
  if (!s.shown.every(known) || (s.sort && !known(s.sort.id)) || s.aliases?.some((a) => !known(a.id)))
    return false;
  const validRefs = new Set([...allowed].map(reference));
  return !s.formulas?.some((f) =>
    f.expression.match(/\[(?:\\.|[^\\\]])+\]/g)?.some((t) => t.startsWith("[stat:") && !validRefs.has(t)),
  );
}

export function checkSlots(s: BatchSettings, bindings: FitBinding[]) {
  const { tubes, fits, fitting } = slots(s);
  if (
    !Array.isArray(bindings) ||
    bindings.length !== fits.length ||
    fits.length > 4 ||
    tubes.length > maxFields ||
    !(tubes.length || fits.length || fitting) ||
    (tubes.length && (s.type !== "table" || s.mode !== "specimens" || !validTubeColumns(s))) ||
    (s.type === "table" &&
      ((s.fields?.length ?? 0) > maxFields || (s.series !== undefined && typeof s.series !== "string"))) ||
    (s.type === "table" && !fitting && (s.series !== undefined || s.validOnly !== undefined)) ||
    (s.type === "heat" &&
      (s.stats.length > 4 ||
        s.stats.some(
          (c) =>
            c.fit &&
            (!c.fit.series ||
              !isFitMode(c.fit.mode) ||
              c.fit.mode !== fits.find(([series]) => series === c.fit?.series)?.[1]),
        )))
  )
    return false;
  return (
    tubes.every((t, i) => t === tubeSlot(i)) &&
    fits.every(
      ([series, mode], i) => series === fitSlot(i) && checkBinding(bindings[i]) && bindings[i].mode === mode,
    )
  );
}

// Replace field references atomically, including escaped IDs and the column
// list, so swaps and names containing brackets cannot alter formula meaning.
function remap(s: BatchSettings, tube: Map<string, string>, fit: Map<string, string>): BatchSettings {
  if (s.type === "heat")
    return {
      ...s,
      stats: s.stats.map((c) => (c.fit ? { ...c, fit: { ...c.fit, series: fit.get(c.fit.series)! } } : c)),
    };
  if (s.series) return { ...s, series: fit.get(s.series)! };
  if (!tube.size) return s;
  const ids = new Map<string, string>();
  const fields = s.fields!.map((f) => {
    if (!f.sampleName) return f;
    const changed = { ...f, sampleName: tube.get(f.sampleName)! };
    ids.set(fieldId(f), fieldId(changed));
    return changed;
  });
  const replace = (id: string) => ids.get(id) ?? id;
  const refs = new Map([...ids].map(([a, b]) => [reference(a), reference(b)]));
  return {
    ...s,
    fields,
    shown: s.shown.map(replace),
    aliases: s.aliases?.map((a) => ({ ...a, id: replace(a.id) })),
    sort: s.sort && { ...s.sort, id: replace(s.sort.id) },
    formulas: s.formulas?.map((f) => ({
      ...f,
      expression: f.expression.replace(/\[(?:\\.|[^\\\]])+\]/g, (token) => refs.get(token) ?? token),
    })),
  };
}

function uniqueTubes(samples: BatchSample[]) {
  const specimens = new Set(samples.map((s) => s.specimenId));
  if (!samples.length || specimens.has(undefined)) return [];
  const names = new Map<string, Set<string>>();
  const duplicates = new Set<string>();
  for (const s of samples) {
    if (!s.name) continue;
    const ids = names.get(s.name) ?? new Set<string>();
    if (ids.has(s.specimenId!)) duplicates.add(s.name);
    names.set(s.name, ids.add(s.specimenId!));
  }
  return [...names]
    .filter(([n, ids]) => !duplicates.has(n) && ids.size === specimens.size)
    .map(([value]) => ({ value, title: value }));
}

function exactSeries(source: BatchSource, mode: FitMode, l: Label) {
  const options = fitSeries(source, mode, l);
  return options.flatMap(({ id, label, fit }) => {
    const binding = signature(fit);
    if (
      !binding ||
      !source.samples.length ||
      source.samples.some((s) => {
        const records = s.fits?.filter((r) => r.series === id && r.mode === mode) ?? [];
        return records.length !== 1 || records[0].status !== "ok" || !signature(records[0]);
      })
    )
      return [];
    return [{ value: id, title: label, binding }];
  });
}
export function templateTargets(
  source: BatchSource,
  settings: BatchSettings,
  bindings: FitBinding[] | undefined,
  plate: string,
  l: Label,
): TemplateTarget[] {
  if (!bindings) return [];
  const { tubes, fits, fitting } = slots(settings);
  const scoped = { ...source, samples: source.samples.filter((s) => !plate || s.plate === plate) };
  if (fitting && !fits.length && settings.type === "table")
    return [
      {
        key: "@all",
        label: l("Fits", "拟合"),
        detail: settings.mode === "cycle" ? l("Cell cycle", "细胞周期") : l("Proliferation", "增殖"),
        choices: [{ value: "all", title: l("All target fits", "全部目标拟合") }],
      },
    ];
  const choices = tubes.length ? uniqueTubes(scoped.samples) : [];
  const aliases = new Map(settings.type === "table" ? settings.aliases?.map((a) => [a.id, a.name]) : []);
  return [
    ...tubes.map((key, i) => {
      const group =
        settings.type === "table" ? (settings.fields?.filter((f) => f.sampleName === key) ?? []) : [];
      const fields = fieldInputs(
        group.map((f) => ({ ...f, sampleName: undefined })),
        false,
        l,
      );
      return {
        key,
        label: l("Tube ", "样本管 ") + (i + 1),
        detail: fields
          .map((f, n) => [aliases.get(fieldId(group[n])), f.name].filter(Boolean).join(" · "))
          .join(" / "),
        choices,
      };
    }),
    ...fits.map(([key, mode], i) => {
      const b = bindings[i];
      const metrics =
        settings.type === "heat"
          ? settings.stats.flatMap((c) =>
              c.fit?.series === key ? [fitMetricLabel(c.fit.key, l("en", "zh") === "zh", mode)] : [],
            )
          : [];
      const detail = [
        b.model,
        b.parameter,
        b.marker,
        b.path.join(" › ") || l("All events", "全部事件"),
        ...metrics,
      ]
        .filter(Boolean)
        .join(" · ");
      const choices = exactSeries(scoped, mode, l).filter((c) => signatureKey(c.binding) === signatureKey(b));
      return { key, label: l("Fit ", "拟合 ") + (i + 1), detail, choices };
    }),
  ];
}

export function encodeTargets(source: BatchSource, settings: BatchSettings, l: Label) {
  const { tubes, fits, fitting } = slots(settings);
  if (!tubes.length && !fits.length && !fitting) return { settings };
  const scoped = {
    ...source,
    samples: source.samples.filter((s) => !settings.plate || s.plate === settings.plate),
  };
  const unique = uniqueTubes(scoped.samples);
  if (tubes.some((name) => !unique.some((t) => t.value === name)))
    throw Error(
      l(
        "Check named sample fields. Each specimen needs one matching tube.",
        "请核对指定样本列，每个标本须有且仅有一管匹配。",
      ),
    );
  const bindings = fits.map(([series, mode]) => {
    const found = exactSeries(scoped, mode, l).find((f) => f.value === series);
    if (!found)
      throw Error(l("Check the selected fits in every target sample.", "请核对各目标样本中的拟合。"));
    return found.binding;
  });
  return {
    bindings,
    settings: remap(
      settings,
      new Map(tubes.map((n, i) => [n, tubeSlot(i)])),
      new Map(fits.map(([id], i) => [id, fitSlot(i)])),
    ),
  };
}
// The export dialog alone displays the local names behind anonymous slots.
export function sourceSlots(source: BatchSource, settings: BatchSettings, l: Label) {
  const { tubes, fits } = slots(settings);
  return [
    ...tubes.map((name, i) => l("Tube ", "样本管 ") + (i + 1) + " · " + name),
    ...fits.map(
      ([series, mode], i) =>
        l("Fit ", "拟合 ") +
        (i + 1) +
        " · " +
        (fitSeries(source, mode, l).find((f) => f.id === series)?.label ?? "—"),
    ),
  ];
}

export function resolveTargets(
  settings: BatchSettings,
  targets: TemplateTarget[],
  selected: TargetSelection,
  l: Label,
) {
  const tubes = new Map<string, string>(),
    fits = new Map<string, string>();
  for (const { key, choices, label } of targets) {
    const value = selected[key];
    if (!choices.some((c) => c.value === value))
      throw Error(
        label +
          " · " +
          (choices.length
            ? l("Choose a target.", "请选择目标。")
            : l("No unique compatible target.", "缺少唯一匹配的目标。")),
      );
    if (key === "@all") continue;
    const map = key.startsWith("@tube") ? tubes : fits;
    if ([...map.values()].includes(value))
      throw Error(l("Choose distinct targets.", "请分别选择不同的目标。"));
    map.set(key, value);
  }
  return remap(settings, tubes, fits);
}
