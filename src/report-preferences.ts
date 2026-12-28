import {preferences as spacePreferences} from "./space-context.ts";
import { reportPlate } from "./report-fields.ts";
import { defaultAuditColumns, readAuditColumns, type AuditColumn } from "./file-audit.ts";
import { standardPlotColumns } from "./report-selection.ts";
import { reportPlotKey } from "./report-bindings.ts";
import { autoRules, readRules, type ScopeOptions } from "./scope-layout.ts";
import { fileScope, scopeTargets } from "./scope-tree.ts";
import { hasReportScope, scopeMembers } from "./scope-transfer.ts";
import type { ScopeBook, ScopeDoc } from "./scope-book.ts";
import type { Workspace } from "./types";
import { sampleSequence } from "./sample-sequence.ts";

// Options for single tubes share the same transaction as specimen and file
// options. Their editable layouts remain in the existing single-tube library.
const prefix = "@sample-options/";
export const sampleOptionKey = (id: string) => prefix + id;
export const sampleOptionId = (key: string) =>
  key.startsWith(prefix) ? key.slice(prefix.length) : undefined;
export const optionKind = (key: string) =>
  key === fileScope ? "file" : sampleOptionId(key) !== undefined ? "sample" : "specimen";
export function knownOptionKey(w: Workspace, key: string) {
  const id = sampleOptionId(key);
  return id === undefined
    ? hasReportScope(w, key)
    : !!id && w.samples.filter((s) => s.id === id).length === 1 && !hasReportScope(w, key);
}
export const sampleRules: ScopeOptions = {
  ...autoRules,
  runInfo: true,
  selection: { plotColumns: [...standardPlotColumns] },
  header: "{sample}   ·   {location}",
};
export function builtInOptions(key: string) {
  return optionKind(key) === "sample" ? sampleRules : autoRules;
}
const auditKey = "flowforge.report-options.v1.audit-columns";
// Only store the selected column names. Enabling an audit table must still
// happen in the context of the original file and its current audit rows.
export function readDefaultAuditColumns() {
  try {
    const raw = spacePreferences.getItem(auditKey);
    if (raw) return readAuditColumns(JSON.parse(raw)) ?? defaultAuditColumns;
  } catch { /* Storage unavailable */ }
  return defaultAuditColumns;
}

export function saveDefaultAuditColumns(columns: AuditColumn[]) {
  const parsed = readAuditColumns(columns);
  if (!parsed) throw Error("Invalid audit columns");
  if (JSON.stringify(parsed) === JSON.stringify(defaultAuditColumns)) spacePreferences.removeItem(auditKey);
  else spacePreferences.setItem(auditKey, JSON.stringify(parsed));
}

// Keep object identity stable while an editor reads the same default across
// renders. Workspace Settings and the open experiment share this revision.
let revision = 0;
export function optionDefaultRevision() { return revision; }

const storageKey = (key: string) => "flowforge.report-options.v1." + optionKind(key);

export function carryAppearance(from: ScopeOptions, to: ScopeOptions): ScopeOptions {
  const next = { ...to };
  if (from.appearance) next.appearance = from.appearance;
  else delete next.appearance;
  return next;
}

export function portableRules(options: ScopeOptions, zh: boolean) {
  if (options.audit)
    throw Error(zh ? "审计表仅适用于当前文件，请先取消勾选。" : "The audit trail belongs to this file. Deselect it first.");
  if (options.statTable?.binding)
    throw Error(zh ? "独立表和链接表仅属于当前项目。请先选择通用统计表。" :
      "Custom and linked tables belong to this project. Choose a preset table first.");
  if (options.selection?.plots?.length)
    throw Error(
      zh
        ? "选中的图仅属于当前报告。请按图名选择或选择全部图后重试。"
        : "These plots belong to this report. Select plots by name or select all plots first.",
    );
  return options;
}

// Column choices are portable and independent of the named plot/path
// filters the editor can save for this kind of report.
export function clearDefaultFilters(options: ScopeOptions) {
  const { selection, ...rest } = options;
  if (!selection) return options;
  const { plotColumns, gateColumns } = selection;
  if (!plotColumns && !gateColumns) return rest;
  return { ...rest, selection: { ...(plotColumns && { plotColumns }), ...(gateColumns && { gateColumns }) } };
}

export function clearOptionDefault(key: string) {
  spacePreferences.removeItem(storageKey(key));
  revision++;
}

export function loadOptionDefault(key: string): ScopeOptions {
  try {
    const raw = spacePreferences.getItem(storageKey(key));
    const parsed = raw && readRules(JSON.parse(raw));
    if (parsed && !parsed.audit && !parsed.selection?.plots?.length && !parsed.statTable?.binding &&
      (key === fileScope || !(parsed.statTable || parsed.autoMatrix))) return parsed;
  } catch {
    /* Browser storage can be disabled. */
  }
  return builtInOptions(key);
}

export function saveOptionDefault(key: string, options: ScopeOptions, appearanceOnly: boolean, zh: boolean) {
  const saved = appearanceOnly
    ? carryAppearance(options, loadOptionDefault(key))
    : portableRules(options, zh);
  const parsed = readRules(saved);
  if (!parsed || (key !== fileScope && (parsed.statTable || parsed.autoMatrix))) throw Error(zh ? "报告选项无效" : "Invalid report options");
  try {
    spacePreferences.setItem(storageKey(key), JSON.stringify(parsed));
    revision++;
  } catch {
    throw Error(zh ? "无法写入浏览器设置" : "Could not save browser preferences");
  }
  return parsed;
}

// A report-specific list cannot be rebound by index in a different tube.
// A named filter, in contrast, deliberately follows names in each destination.
export function planAllOptions(
  w: Workspace,
  docs: ScopeBook,
  current: string,
  draft: ScopeDoc,
  manual: boolean,
  singleWell: boolean,
  zh: boolean,
  getDefault: (key: string) => ScopeOptions = builtInOptions,
) {
  // File-only options stay on the file. A bound table therefore never
  // crosses a scope, even when applying the rest of the options to all levels.
  const { statTable: _table, autoMatrix: _matrix, audit: _audit, ...shared } = draft.options;
  if (!manual) portableRules(shared, zh);
  const byId = new Map(w.samples.map((s) => [s.id, s]));
  const ids = scopeTargets(w.experiment_hierarchy, byId).get(null) ?? [];
  const targets = [
    ...(!singleWell ? [fileScope, ...ids] : []),
    ...w.samples.map((s) => sampleOptionKey(s.id)),
  ];
  const names =
    !manual && draft.options.selection?.plotNames ? new Set(draft.options.selection.plotNames) : undefined;
  const error = zh ? "报告来源缺失或不唯一" : "Missing or ambiguous report source";
  if (new Set(targets).size !== targets.length || !targets.includes(current) || !byId.size)
    throw Error(error);
  const changes = new Map<string, ScopeDoc>();
  for (const key of targets) {
    const id = sampleOptionId(key);
    if (!knownOptionKey(w, key) || (id === undefined && !scopeMembers(w, key).length)) throw Error(error);
    // Apply options, never the editor's unsaved layout or pending mode switch.
    // This also protects the source report when its user later chooses Discard.
    const prev = docs.get(key) ?? { options: getDefault(key) };
    let options = manual ? carryAppearance(draft.options, prev.options) : draft.options;
    if (!manual && key !== current) {
      options = shared;
      if (key === fileScope) {
        options = { ...shared };
        if (prev.options.statTable) options.statTable = prev.options.statTable;
        if (prev.options.autoMatrix) options.autoMatrix = true;
        if (prev.options.audit) options.audit=prev.options.audit;
      }
    }
    if (key !== fileScope && (options.statTable || options.autoMatrix || options.audit)) {
      options = { ...options };
      delete options.audit;
      delete options.statTable;
      delete options.autoMatrix;
    }
    if (id && names) {
      // The single-tube selector has no by-name mode. Resolve only visible
      // matching plots from this tube, without borrowing a neighbouring plot.
      const selection = { ...options.selection };
      delete selection.plotNames;
      selection.plots = byId
        .get(id)!
        .plots.filter((plot) => plot.visible && plot.kind !== "spectrum" && names.has(plot.name))
        .map((plot) => reportPlotKey(id, plot.id));
      options = { ...options, selection };
    }
    changes.set(key, { ...prev, options, pinned: true });
  }
  return changes;
}


// An open report is bound to its owning tube, including while the main view
// temporarily switches for plot editing. Never navigate from a parked report.
export function reportTargets(w: Workspace, owner: string) {
  if (w.active_id !== owner || w.samples.length < 2) return;
  const seen = new Set<string>();
  for (const sample of w.samples) {
    if (!sample.id || seen.has(sample.id)) return;
    seen.add(sample.id);
  }
  const { order, index } = sampleSequence(w);
  if (index < 0) return;
  return {
    index,
    options: order.map(({ sample, path }) => {
      const { id, location, display_name, name } = sample;
      const label = [sample.project_plate && reportPlate(sample),location?.well, display_name || name, path, id].filter(Boolean).join(" · ");
      return { id, label };
    }),
  };
}
