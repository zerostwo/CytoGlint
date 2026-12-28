import { projectReportId } from "./project-views.ts";
import { markedColumns } from "./batch-gain.ts";
import {
  type BatchSource,
  type Label,
  type Row,
  type Column,
  type ColumnCopy,
  type Cell,
  sorted,
  tableData,
} from "./batch-data.ts";
import { type Alias, rankId } from "./batch-extras.ts";
import { isFitMode } from "./batch-fits.ts";
import { summaryRows } from "./batch-summary.ts";
import { needsChannel } from "./batch-statistics.ts";
import { formatEventPercent, formatNumber } from "./display-number.ts";
import { formulaText } from "./batch-formula.ts";
import type { TableSettings } from "./batch-settings";
import type { View } from "./batch-views";
import type { ReportTable } from "./report-assets";

// Standalone configurations follow their sample schema. Links follow a
// stable view ID in this experiment, including after a rename. Neither stores results.
export type TableBinding = { saved: boolean; scope: string } & (
  { uid: string; settings?: never } | { uid?: never; settings: TableSettings }
);
const keys = [
  "type",
  "mode",
  "formulas",
  "fields",
  "autoAdd",
  "removed",
  "copies",
  "of",
  "copy",
  "knownSpecimens",
  "aliases",
  "ranks",
  "parameter",
  "sampleName",
  "otherGate",
  "metric",
  "query",
  "plate",
  "gate",
  "shown",
  "sort",
  "excluded",
  "only",
  "summary",
  "series",
  "validOnly",
  "id",
  "dir",
  "expression",
  "format",
  "decimals",
  "grouping",
  "name",
];
export function parseBinding(raw: TableBinding): TableBinding {
  const invalid = new Error("Invalid report table reference");
  if (
    !raw ||
    typeof raw.saved !== "boolean" ||
    typeof raw.scope !== "string" ||
    !/^[a-f0-9]{64}$/.test(raw.scope)
  )
    throw invalid;
  const { saved, scope, uid, settings } = raw;
  if (uid !== undefined) {
    if (
      typeof uid !== "string" ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(uid) ||
      settings !== undefined
    )
      throw invalid;
    return { saved, scope, uid };
  }
  if (
    !settings ||
    settings.type !== "table" ||
    !Array.isArray(settings.shown) ||
    !settings.shown.length ||
    !Array.isArray(settings.excluded)
  )
    throw invalid;
  // Validate the mode, formulas, channel references and rows against the current
  // dataset using loadSettings at binding time, never using embedded measurements.
  const plain = JSON.stringify(settings, keys);
  if (plain.length > 2_000_000) throw invalid;
  return { saved, scope, settings: JSON.parse(plain) };
}

const sessions = new WeakMap<object, string>();
const temporaryScopes = new WeakMap<object, Map<string, string>>();
const hex = (bytes: Uint8Array) => Array.from(bytes, (n) => n.toString(16).padStart(2, "0")).join("");
const temporaryId = () => hex(crypto.getRandomValues(new Uint8Array(32)));
export async function tableScopes(source: BatchSource, session: object, stable?: string) {
  let token = stable ?? sessions.get(session);
  if (!token) {
    token = temporaryId();
    sessions.set(session, token);
  }
  const hash = async (value: unknown) => {
    const key = JSON.stringify(value);
    if (crypto.subtle)
      return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key))));
    // In insecure contexts the existing manager is session-only as well.
    const local = temporaryScopes.get(session) ?? new Map<string, string>();
    const id = local.get(key) ?? temporaryId();
    local.set(key, id);
    temporaryScopes.set(session, local);
    return id;
  };
  // An explicitly saved local table stays linked inside its project file.
  // Library and NCF identities remain bound to their existing source scope.
  const linked = !stable && !source.saved && source.id === "workspace"
    ? projectReportId(session)
    : await hash(["report-link-v1", token, source.saved]);
  const independent = await hash([
    linked,
    source.id,
    source.samples.map((s) => [
      s.id,
      s.name,
      s.plate,
      s.well,
      s.group,
      s.specimenId,
      s.populations.map((p) => [
        p.id,
        p.name,
        p.parentId,
        p.measurements.map((m) => [m.parameter, m.plot, m.axis]),
      ]),
    ]),
  ]);
  return { linked, independent };
}

export function linkedView(views: readonly View[], uid: string) {
  const hits = views.filter((v) => v.uid === uid && v.settings.type === "table");
  return hits.length === 1 ? hits[0] : undefined;
}

// Shared by BatchTable and report export. Selection follows export semantics
// (checked rows across pages) even when unchecked rows are visible in the editor.
export function tableColumns(original: Column[], aliases: Alias[], copies: ColumnCopy[], decimals: number) {
  const columns = original.map((c) => {
    const alias = aliases.find((a) => a.id === c.id);
    const meanOrMedian = /^(?:stat:)?(?:mean|median|geomean)(?:[:#]|$)/.test(
      copies.find((d) => d.id === c.id)?.of ?? c.id,
    );
    return { ...c, name: alias?.name ?? c.name, digits: meanOrMedian ? decimals : c.digits };
  });

  return columns;
}
export function tableRequests(settings: TableSettings) {
  const { mode, shown: ids, fields = [], copies = [], formulas = [], ranks = [] } = settings;
  const channelIds = ranks.map(rankId);
  const needHpcv =
    mode === "channels" &&
    (ids.includes("hpcv") ||
      copies.some((c) => c.of === "hpcv") ||
      formulas.some((f) => f.expression.includes("[hpcv]")));
  const required = [
    ...fields.filter((f) => f.metric === "stainIndex" || needsChannel(f.metric)).map((f) => f.metric),
    ...(mode === "channels" ? ["mean", ...channelIds] : []),
    ...(needHpcv ? ["hpcv"] : []),
  ];

  return required;
}

export function tableSelection(
  rows: Row[],
  visible: Column[],
  settings: TableSettings,
  pending: boolean,
  l: Label,
) {
  const { mode, query, plate, parameter, gate, validOnly, sort, shown: ids, summary } = settings;
  const fitting = isFitMode(mode),
    removed = new Set(settings.removed),
    excluded = new Set(settings.excluded);
  const needle = query.toLowerCase().trim();
  const filtered = rows.filter(
    (r) =>
      !removed.has(r.id) &&
      (!plate || r.sample.plate === plate) &&
      (!fitting || !validOnly || r.fitStatus === "ok") &&
      ((mode !== "channels" && !fitting) ||
        !parameter ||
        [r.cells.parameter, r.cells.plot, r.cells.axis].filter(Boolean).join(" · ") === parameter) &&
      (mode === "gates" || !gate || (gate === "all" ? r.gate?.id === "" : r.gate?.name === gate.slice(1))) &&
      (!needle ||
        [
          r.sample.name,
          r.sample.id,
          r.sample.group,
          r.sample.well,
          r.cells.gate,
          r.cells.parameter,
          r.cells.plot,
          r.cells.fitName,
          r.cells.fitId,
          r.cells.model,
          r.cells.reason,
          r.cells.specimenId,
          r.cells.projectSpecimenNo,
          r.cells.sample,
          r.cells.id,
          r.cells.plate,
          r.cells.well,
        ]
          .join(" ")
          .toLowerCase()
          .includes(needle)),
  );
  const ordered =
    sort && ids.includes(sort.id) ? sorted(filtered, (r) => r.cells[sort.id], sort.dir) : filtered;
  const selected = ordered.filter((r) => !excluded.has(r.id));
  const valid = fitting ? selected.filter((r) => r.fitStatus === "ok") : selected;
  const mixed =
    fitting &&
    (new Set(valid.map((r) => r.series)).size > 1 ||
      new Set(valid.map((r) => r.sample.id)).size < valid.length);
  const footer = summary && !pending && !mixed ? summaryRows(valid, visible, l) : [];

  return { ordered, selected, valid, mixed, footer };
}

export function displayTableCell(v: Cell, c: Column, decimals: number, summary?: number) {
  if (v == null)
    return summary === undefined ||
      c.digits != null ||
      c.formula?.format === "number" ||
      c.formula?.format === "percent"
      ? "—"
      : "";
  if (summary === 0) return formatNumber(Number(v), 0);
  if (c.formula) return formulaText(Number(v), c.formula);
  if (typeof v !== "number") return v;
  if (summary === undefined && c.eventPercent) return formatEventPercent(v, c.digits);
  return formatNumber(
    v,
    summary === undefined ? c.digits : summary === 1 || summary === 2 ? decimals : Math.max(2, c.digits ?? 2),
  );
}
export function reportFields(source: BatchSource, s: TableSettings, l: Label) {
  const { columns } = tableData(
    { source, l, fields: s.fields, series: s.series, ranks: s.ranks, copies: s.copies },
    s.mode,
    s.metric,
    s.formulas,
  );
  const byId = new Map(tableColumns(columns, s.aliases ?? [], s.copies ?? [], 2).map((c) => [c.id, c.name]));
  return s.shown.map((id) => ({ id, title: byId.get(id) ?? id }));
}
export function projectedTable(
  source: BatchSource,
  s: TableSettings,
  l: Label,
  decimals: number,
  title: string,
  columnsShown?: string[],
): ReportTable {
  const { columns, rows } = tableData(
    { source, l, fields: s.fields, series: s.series, ranks: s.ranks, copies: s.copies },
    s.mode,
    s.metric,
    s.formulas,
  );
  const byId = new Map(
    tableColumns(columns, s.aliases ?? [], s.copies ?? [], decimals).map((c) => [c.id, c]),
  );
  if (columnsShown?.some((id) => !s.shown.includes(id)))
    throw Error(l("Source columns changed. Reset report fields.", "来源列已变化，请重置报告显示项。"));
  const visible = s.shown
    .filter((id) => !columnsShown || columnsShown.includes(id))
    .map((id) => byId.get(id)!);
  if (!visible.length || visible.some((c) => !c)) throw Error("Unknown columns");
  const { selected, footer, mixed } = tableSelection(rows, visible, s, false, l);
  if (!selected.length) throw Error(l("No selected rows.", "没有勾选的行。"));
  if (selected.some((r) => r.fitStatus && r.fitStatus !== "ok"))
    throw Error(l("Invalid fit rows. Filter to valid fits.", "含无效拟合，请仅选有效拟合。"));
  if (mixed && s.summary) throw Error(l("Mixed fits cannot be summarized.", "无法汇总不同拟合。"));
  const marked = markedColumns(selected);
  const table: ReportTable = {
    name: title,
    columns: visible.map((c) => c.name + (c.id.startsWith("stat:") && marked.has(c.id) ? "*" : "")),
    rows: [],
    raw: [],
  };
  if (footer.length) table.columns.unshift(l("Summary", "汇总"));
  const add = (cells: Cell[], label: string, summary?: number, row?: Row) => {
    const values = cells.map((v, i) => {
      const column = visible[i];
      const gain = row ? row.gains?.has(column.id) : summary !== 0 && marked.has(column.id);
      return displayTableCell(v, column, decimals, summary) + (v != null && gain ? "*" : "");
    });
    const raw = cells.map((v) => String(v ?? ""));
    if (footer.length) {
      values.unshift(label);
      raw.unshift(label);
    }
    table.rows.push(values);
    table.raw!.push(raw);
  };
  for (const row of selected)
    add(
      visible.map((c) => row.cells[c.id]),
      "",
      undefined,
      row,
    );
  footer.forEach((row, i) => add(row.cells, row.title, i));
  return table;
}
