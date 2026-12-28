// These are fields in the original NCF. Keep IDs and local times as source strings.
export const auditColumns = [
  "trailId", "time", "user", "action", "comments", "sampleIds", "computer", "version", "actionId",
] as const;
export type AuditColumn = typeof auditColumns[number];
export type AuditRow = Record<AuditColumn, string>;
export const defaultAuditColumns: AuditColumn[] = ["time", "user", "action", "comments", "sampleIds"];

const labels: Record<AuditColumn, [string, string]> = {
  trailId: ["Record ID", "记录 ID"],
  time: ["Time", "时间"],
  computer: ["Computer", "计算机"],
  version: ["Version", "版本"],
  user: ["User", "用户"],
  actionId: ["Action ID", "操作 ID"],
  action: ["Action", "操作"],
  comments: ["Comments", "备注"],
  sampleIds: ["Sample IDs", "样本 ID"],
};

export function auditLabel(col: AuditColumn, zh: boolean): string {
  return labels[col][zh ? 1 : 0];
}

export function readAuditColumns(value: unknown): AuditColumn[] | undefined {
  if (!Array.isArray(value) || !value.length || value.length > auditColumns.length) return;
  if (new Set(value).size !== value.length) return;
  for (const col of value) if (!auditColumns.includes(col)) return;
  return [...value];
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function identifier(text: string) {
  return /^(0|[1-9]\d{0,18})$/.test(text) && (text.length < 19 || text <= "9223372036854775807");
}

function validRow(row: unknown): row is AuditRow {
  if (!record(row) || Object.keys(row).length !== auditColumns.length) return false;
  for (const col of auditColumns) {
    const text = row[col];
    const max = col === "sampleIds" || col === "comments" ? 4096 : 256;
    if (!Object.hasOwn(row, col) || typeof text !== "string" || text.includes("\0")
      || (text.length > max && Array.from(text).length > max)) return false;
  }
  const { trailId, actionId, time, sampleIds, action } = row as AuditRow;
  return identifier(trailId) && identifier(actionId)
    && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01]) ([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(time)
    && (!sampleIds || /^\d+(?:,\d+)*$/.test(sampleIds)) && !!action.trim();
}

// Refuse incomplete responses as a whole, so a report cannot silently drop a record.
export function parseAudit(value: unknown, key: string, sha: string): AuditRow[] {
  if (!key || !sha || !record(value) || value.source !== key || value.sha !== sha
    || !Array.isArray(value.rows) || value.rows.length > 10000) {
    throw new Error("Invalid audit source");
  }
  const rows: AuditRow[] = [];
  for (const row of value.rows) {
    if (!validRow(row)) throw new Error("Invalid audit row");
    rows.push(row);
  }
  return rows;
}

export type AuditFilter = { user?: string; action?: string; search: string };
export type AuditSort = { column: AuditColumn; descending: boolean };

export function auditResults(rows: readonly AuditRow[], filter: AuditFilter, sort: AuditSort) {
  const term = filter.search.trim().toLowerCase();
  const matches = rows.filter(row =>
    (filter.user === undefined || row.user === filter.user)
    && (filter.action === undefined || row.action === filter.action)
    && (!term || auditColumns.some(col => row[col].toLowerCase().includes(term))),
  );
  const by = new Intl.Collator(undefined, { numeric: true });
  const { column, descending } = sort;
  return matches.sort((a, b) => (descending ? -1 : 1) * by.compare(a[column], b[column]));
}

export function csvCell(value: string) {
  // Check compatibility forms and leading invisible characters without rewriting the source text.
  const formula = /^[\s\p{Cc}\p{Cf}]*[=+@-]/u.test(value.normalize("NFKC"));
  return '"' + (formula ? "'" : "") + value.replaceAll('"', '""') + '"';
}

export function auditCsv(rows: readonly AuditRow[], columns: readonly AuditColumn[], zh: boolean) {
  const header = columns.map(col => csvCell(auditLabel(col, zh))).join(",");
  const body = rows.map(row => columns.map(col => csvCell(row[col])).join(","));
  return "\uFEFF" + [header, ...body].join("\r\n") + "\r\n";
}
