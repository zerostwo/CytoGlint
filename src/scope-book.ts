import {
  hasResults, linkedTemplate, makeLinked, readLinked, resultRows, bindLinked,
  type Catalog, type LinkedClip, type ResultRow, type ScopeResults,
} from "./scope-linked.ts";
import { knownOptionKey, portableRules, sampleOptionId } from "./report-preferences.ts";
import { autoRules, readRules, type ScopeOptions } from "./scope-layout.ts";
import type { ReportLayout } from "./report-layout";
import type { Workspace } from "./types";
import { fileScope } from "./scope-tree.ts";
import {
  archiveScopeReports,
  readScopeReports,
  scopeMembers,
  type ArchivedScopeReports,
  copyScopeReport,
  fileScopeReport,
  previewScopeReport,
  type ScopeClip,
  type ScopeTube,
} from "./scope-transfer.ts";

export type ScopeDoc = { manual?: ReportLayout; options: ScopeOptions; pinned?: boolean };
export type ScopeBook = ReadonlyMap<string, ScopeDoc>;
export type ScopeHistory = { docs: ScopeBook; past: ScopeBook[]; future: ScopeBook[] };
export const scopeHistory = (docs: ScopeBook = new Map()): ScopeHistory => ({ docs, past: [], future: [] });
export type ScopeArchive = {
  version: 1;
  manual?: ArchivedScopeReports;
  rules?: Array<{ key: string; options: ScopeOptions }>;
};
const plain = (o: ScopeOptions) =>
  !o.appearance &&
  !o.audit &&
  !o.statTable &&
  !o.autoMatrix &&
  !o.flatGates &&
  !o.signatureInfo &&
  !o.templateInfo &&
  !o.plateInfo &&
  !o.runInfo &&
  !o.selection &&
  (Object.keys(autoRules) as (keyof ScopeOptions)[]).every((k) => autoRules[k] === o[k]);
export const defaultDoc: ScopeDoc = { options: autoRules };
export function updateScopeBook(state: ScopeHistory, changes: ScopeBook): ScopeHistory {
  const docs = new Map(state.docs);
  let changed = false;
  for (const [key, value] of changes) {
    const prev = docs.get(key) ?? defaultDoc;
    if (
      prev === value ||
      (!!value.pinned === !!prev.pinned &&
        value.manual === prev.manual &&
        JSON.stringify(prev.options) === JSON.stringify(value.options))
    )
      continue;
    if (!value.manual && !value.pinned && plain(value.options)) docs.delete(key);
    else docs.set(key, value);
    changed = true;
  }
  return changed ? { docs, past: [...state.past.slice(-11), state.docs], future: [] } : state;
}
export function travelScopes(state: ScopeHistory, redo: boolean) {
  const { past, future, docs } = state;
  if (redo && future.length)
    return { past: [...past, docs], docs: future.at(-1)!, future: future.slice(0, -1) };
  if (!redo && past.length) return { past: past.slice(0, -1), docs: past.at(-1)!, future: [...future, docs] };
}
export const scopeTitle = (w: Workspace, key: string, zh: boolean) =>
  key === fileScope
    ? w.experiment_hierarchy?.name?.trim() || (zh ? "实验文件" : "Experiment")
    : w.experiment_hierarchy?.nodes.find((n) => n.kind === "specimen" && n.id === key)?.name || key;
export function archiveBook(w: Workspace, docs: ScopeBook): ScopeArchive | undefined {
  if (!docs.size) return;
  const rules: NonNullable<ScopeArchive["rules"]> = [],
    layouts = new Map<string, ReportLayout>();
  for (const [key, doc] of docs) {
    if (!knownOptionKey(w, key)) continue;
    if (doc.options.audit && key !== fileScope) throw Error("Audit table requires a file report");
    if (doc.manual) layouts.set(key, doc.manual);
    if (doc.pinned || !plain(doc.options)) rules.push({ key, options: doc.options });
  }
  const manual = archiveScopeReports(w, layouts);
  return rules.length || manual
    ? { version: 1, ...(manual ? { manual } : {}), ...(rules.length ? { rules } : {}) }
    : undefined;
}
export function readBook(w: Workspace, raw: unknown) {
  const docs = new Map<string, ScopeDoc>();
  let skipped = 0;
  if (raw === undefined) return { docs, skipped };
  const data = raw as ScopeArchive;
  if (data?.version !== 1) return { docs, skipped: 1 };
  if (data.rules !== undefined) {
    if (
      Array.isArray(data.rules) &&
      data.rules.length <= (w.experiment_hierarchy?.nodes.length ?? 0) + 1 + w.samples.length
    ) {
      const seen = new Set<string>();
      for (const row of data.rules) {
        const key = row?.key,
          options = readRules(row?.options);
        if (typeof key !== "string" || !options || !knownOptionKey(w, key) ||
          (key !== fileScope && (options.statTable || options.autoMatrix || options.audit))) {
          skipped++;
          continue;
        }
        const id = sampleOptionId(key);
        if (
          id &&
          (options.selection?.plotNames || options.selection?.plots?.some((k) => JSON.parse(k)[0] !== id))
        ) {
          skipped++;
          continue;
        }
        if (seen.has(key)) {
          docs.delete(key);
          skipped++;
          continue;
        }
        seen.add(key);
        docs.set(key, { options, ...(plain(options) ? { pinned: true } : {}) });
      }
    } else skipped++;
  }
  if (data.manual !== undefined) {
    const read = readScopeReports(w, data.manual);
    skipped += read.skipped;
    for (const [key, manual] of read.docs)
      docs.set(key, { manual, options: docs.get(key)?.options ?? autoRules });
  }
  return { docs, skipped };
}

const format = "flowforge-scope-auto-v1";
type AutoClip = {
  kind: "specimen" | "file";
  options: ScopeOptions;
  sourceId?: string;
  name: string;
  raw: string;
  staticContent: boolean;
};
export type ScopeSource = ScopeClip | LinkedClip | AutoClip;
export function scopeSource(w: Workspace, key: string, doc: ScopeDoc, zh: boolean, catalog?: Catalog): ScopeSource {
  if (doc.manual && catalog && hasResults(doc.manual))
    return makeLinked(doc.manual, scopeMembers(w,key),key,scopeTitle(w,key,zh),catalog,zh,doc.options.appearance);
  if (doc.manual) return copyScopeReport(doc.manual, w, key, zh, doc.options.appearance);
  const name = scopeTitle(w, key, zh);
  const kind = key === fileScope ? "file" : "specimen";
  const options = portableRules(doc.options, zh);
  return {
    kind,
    name,
    sourceId: key,
    options,
    raw: JSON.stringify({ format, kind, options }),
    staticContent: options.header !== autoRules.header || options.footer !== autoRules.footer,
  };
}
export function importScopeSource(raw: string, filename: string, zh: boolean): ScopeSource {
  const invalid = zh
    ? "请选择匹配的标本或文件报告模板。"
    : "Choose a matching specimen or file report template.";
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw Error(invalid);
  }
  if (data?.format === linkedTemplate) return { ...readLinked(raw,zh),name:filename };
  if (data?.format !== format) return { ...fileScopeReport(raw, zh), name: filename };
  const options = readRules(data.options);
  if (!options || !["specimen", "file"].includes(data.kind) ||
      (data.kind !== "file" && (options.statTable || options.autoMatrix || options.audit))) throw Error(invalid);
  return {
    kind: data.kind,
    name: filename,
    options: portableRules(options, zh),
    raw,
    staticContent: options.header !== autoRules.header || options.footer !== autoRules.footer,
  };
}
// Match only exact, unambiguous names. Report positions refer to the full
// source roster, which may include tubes with no objects on any page.
export function matchTubes(
  source: readonly ScopeTube[],
  targets: readonly ScopeTube[],
  mode: "name" | "order",
) {
  const result = new Map<string, string>();
  if (mode === "order") {
    for (const row of source) result.set(row.id, targets[row.index]?.id ?? "");
    return result;
  }
  const byName = new Map<string, string>();
  for (const t of targets) byName.set(t.name, byName.has(t.name) ? "" : t.id);
  const names = new Set<string>();
  for (const t of source) {
    if (names.has(t.name)) byName.set(t.name, "");
    names.add(t.name);
  }
  for (const t of source) result.set(t.id, byName.get(t.name) ?? "");
  return result;
}

export type TubeChoices = ReadonlyMap<string, ReadonlyMap<string, string>>;
type PlanRow = {
  key: string;
  name: string;
  automatic: boolean;
  pages?: number;
  error?: string;
  extra?: number;
  targets?: ScopeTube[];
  results?: ResultRow[];
  choices?: ReadonlyMap<string, string>;
};
export function planScopes(
  w: Workspace,
  state: ScopeHistory,
  keys: string[],
  source: ScopeSource | undefined,
  zh: boolean,
  assignments?: TubeChoices,
  links?: ScopeResults,
) {
  const changes = new Map<string, ScopeDoc>();
  const rows: PlanRow[] = [];
  for (const key of new Set(keys)) {
    if ((source?.sourceId === key && keys.length > 1) || (!source && !state.docs.has(key))) continue;
    const row: PlanRow = { key, name: scopeTitle(w, key, zh), automatic: !source || "options" in source };
    try {
      const samples = scopeMembers(w, key);
      if (!samples.length) throw Error(zh ? "找不到标本中的样本" : "No loaded samples");
      if (!source) changes.set(key, defaultDoc);
      else if ((key === fileScope) !== (source.kind === "file"))
        throw Error(zh ? "标本和文件报告不能互相套用" : "Specimen and file reports cannot be interchanged");
      else if ("options" in source) changes.set(key, { options: source.options });
      else {
        row.pages = source.pages;
        row.targets = samples.map((s, index) => ({ id: s.id, name: s.display_name || s.name || s.id, index }));
        row.choices = assignments?.get(key) ?? matchTubes(source.tubes, row.targets, "name");
        let manual: ReportLayout;
        if ("plan" in source) {
          row.results = resultRows(source,row.choices,links?.catalogs.get(key),links?.choices.get(key));
          manual = bindLinked(source,samples,row.choices,row.results,zh,links?.embed);
          row.extra = samples.length-source.tubes.length;
        } else {
          const result = previewScopeReport(source,w,key,zh,row.choices);
          row.extra = result.extra;
          manual = result.layout;
        }
        const options = { ...(state.docs.get(key)?.options ?? autoRules) };
        if (source.appearance) options.appearance = source.appearance;
        changes.set(key, { manual, options });
      }
    } catch (e) {
      row.error = e instanceof Error ? e.message : String(e);
    }
    rows.push(row);
  }
  return {
    rows,
    next: !rows.length || rows.some((r) => r.error) ? undefined : updateScopeBook(state, changes),
  };
}
