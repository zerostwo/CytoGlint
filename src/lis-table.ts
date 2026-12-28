import { delimited, tableData, plateNames, type BatchSource, type Cell, type Label } from "./batch-data.ts";
import { columnPrefs, metadataColumn } from "./batch-grid.ts";
import { validAliases } from "./batch-extras.ts";
import { loadSettings, type TableSettings } from "./batch-settings.ts";
import { templateTargets, type TargetSelection, type TemplateTarget } from "./batch-template-targets.ts";
import { applyBatchTemplate, readBatchTemplate } from "./batch-template.ts";
import { displayTableCell, tableColumns, tableSelection } from "./report-tables.ts";
import { tableDefaults, type TableDefaults } from "./table-defaults.ts";
import type { Workspace } from "./types";

export type LisResult = {
  csv: string;
  rows: number;
  columns: number;
  name: string;
  saved: boolean;
  sampleIds: string[];
};

// Resolve the same session and browser column choices as an unsaved batch table.
export function lisDefaults(
  source: BatchSource,
  mode: "rows" | "samples" | "gates",
  session: object,
  configured: TableDefaults | undefined,
  l: Label,
): TableSettings {
  const { columns } = tableData({ source, l }, mode, "count");
  // Keep the original default LIS column positions. A project number is a
  // separate field, not a replacement for the instrument specimen number.
  // Explicit table choices, including named and imported views, still win.
  const prefs = columnPrefs(session, source, mode).value ?? tableDefaults(columns, source.saved, {
    ...configured,
    projectSpecimenNo: {visible:false, ...configured?.projectSpecimenNo},
  });
  const aliases = prefs.aliases.filter((a) => columns.some((c) => c.id === a.id));
  return {
    type: "table", mode, metric: "count", query: "", gate: "", plate: "", excluded: [], only: false,
    aliases: validAliases(aliases, columns) ? aliases : [],
    shown: columns.filter((c) => metadataColumn(c.id) ? prefs.visible.includes(c.id) : !c.hidden).map((c) => c.id),
  };
}

// Portable files resolve their own bindings on the live workspace. Source-
// specific settings keep the exact original sample roster and filters.
export function lisTemplate(text: string, source: BatchSource, l: Label, workspace?: Workspace, plate = "", selected:TargetSelection = {}):{
  plates:string[]; plate:string; settings?:TableSettings; targets?:TemplateTarget[]; error?:string;
} {
  const portable = readBatchTemplate(text, "table", l);
  const plates = portable?.usePlate ? plateNames(source.samples) : [];
  if (source.saved && portable)
    throw Error(l("Choose the workspace for portable templates.", "跨项目模板请选择当前工作区。"));
  if (portable?.usePlate) {
    if (!plates.length) throw Error(l("No assigned plate.", "样本未分配孔板。"));
    if (!plate && plates.length === 1) plate = plates[0];
    if (!plates.includes(plate)) return { plates, plate: "" };
  }
  const targets = portable?.bindings.fits && templateTargets(source,portable.settings,portable.bindings.fits,plate,l);
  if (targets?.some(t=>t.choices.length&&!selected[t.key])) return {plates,plate,targets};
  let settings;
  try {
    settings = portable
      ? applyBatchTemplate(source, portable, plate, l, workspace,selected).settings
      : loadSettings(text, source, "table", l);
  } catch (e) {
    if (!targets?.length) throw e;
    return {plate,plates,targets,error:e instanceof Error?e.message:l("Check the mapping.","请核对映射。")};
  }
  if (settings.type !== "table") throw Error(l("Select a statistical table.", "请选择统计表。"));
  return { settings, plates, plate, ...(targets&&{targets}) };
}

function safe(value: Cell) {
  // Keep actual numeric measurements numeric, including negatives. Check
  // compatibility forms and leading hidden characters in every text field.
  return typeof value === "string" && /^[\s\p{Cc}\p{Cf}]*[=+@-]/u.test(value.normalize("NFKC"))
    ? "'" + value : value;
}

export function lisTable(source: BatchSource, s: TableSettings, name: string, l: Label, decimals: number) {
  const { columns, rows } = tableData(
    { source, l, fields: s.fields, series: s.series, ranks: s.ranks, copies: s.copies },
    s.mode, s.metric, s.formulas,
  );
  const named = tableColumns(columns, s.aliases ?? [], s.copies ?? [], decimals);
  const byId = new Map(named.map((c) => [c.id, c]));
  const visible = s.shown.map((id) => byId.get(id)!);
  if (!visible.length || visible.some((c) => !c) || new Set(s.shown).size !== s.shown.length)
    throw Error(l("Check the table columns.", "请核对统计表列。"));
  const header = [l("Source", "数据来源"), ...visible.map((c) => c.name)];
  if (new Set(header.map((h) => String(safe(h)).trim().normalize("NFKC").toLowerCase())).size !== header.length)
    throw Error(l("Use distinct column titles.", "请使用不同的列名。"));
  const { selected, mixed, footer } = tableSelection(rows, visible, s, false, l);
  if (!selected.length) throw Error(l("No selected rows.", "没有勾选的行。"));
  if (selected.some((r) => r.fitStatus && r.fitStatus !== "ok"))
    throw Error(l("Filter to valid fits.", "请筛选有效拟合。"));
  if (mixed && s.summary) throw Error(l("Mixed fits cannot be summarized.", "无法汇总不同拟合。"));

  // Bind plots to every selected member of a specimen, not just the first
  // sample. File SD identifiers never refer to live workspace sample IDs.
  const ids = new Set(source.samples.map((s) => s.id));
  if (ids.size !== source.samples.length || ids.has(""))
    throw Error(l("Ambiguous sample IDs.", "样本 ID 不唯一。"));
  const sampleIds = source.saved ? [] : [...new Set(selected.flatMap((r) =>
    (r.members ?? [r.sample]).map((m) => m.id),
  ))];
  const sourceId = safe(source.id);
  const cells = selected.map((r) => [sourceId, ...visible.map((c) => safe(r.cells[c.id]))]);
  for (const row of footer) cells.push([l("Selected rows", "已选行") + " · " + row.title, ...row.cells.map(safe)]);
  // delimited adds the spreadsheet BOM. The LIS output layer owns encoding.
  const csv = delimited([header.map(safe), ...cells], ",").slice(1);
  const result: LisResult = { csv, name, rows: cells.length, columns: header.length, saved: source.saved, sampleIds };
  const preview = selected.slice(0, 3).map((row) => [
    source.id,
    ...visible.map((c) => displayTableCell(row.cells[c.id], c, decimals)),
  ]);
  return { result, header, preview };
}
