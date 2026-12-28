import { csvCell } from "./file-audit.ts";

// Imported logs stay separate from authenticated NCF rows, sample state and report data.
// Keep every source field, including identifiers larger than Number.MAX_SAFE_INTEGER.
const aliases = {
  time: ["Time", "Date Time", "Timestamp", "时间", "日期时间", "操作时间"],
  rank: ["Rank", "Level", "Severity", "等级", "级别", "信息级别"],
  group: ["User Group", "用户组", "用户组名"],
  user: ["User", "User Name", "用户", "用户名"],
  category: ["Category", "类别", "分类", "操作类别"],
  action: ["Action", "操作", "动作"],
  status: ["Status", "状态"],
  description: ["Description", "描述", "说明", "操作描述"],
  reason: ["Reason", "原因", "理由", "操作原因"],
  batch: ["Batch", "批次"],
  id: ["ID", "记录 ID", "Record ID", "编号"],
};
export type LogKey = keyof typeof aliases;
export type LogKind = "system" | "file" | "local";
export type LogLine = { cells: string[]; stamp: string };
export type LogSheet = {
  kind: LogKind;
  headers: string[];
  index: Partial<Record<LogKey, number>>;
  lines: LogLine[];
};
export type LogFilters = {
  from: string; to: string; search: string;
  selected: Partial<Record<LogKey, string>>;
};
export const maxLogBytes = 16 * 1024 * 1024;
const maxRows = 50000;
export class LogError extends Error {
  line?: number;
  constructor(reason: "read" | "format" | "headers" | "limit" | "time", line?: number) {
    super(reason);
    this.line = line;
  }
}

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => [String(y).padStart(4, "0"), pad(m), pad(d)].join("-");
export function localStamp(at: number) {
  const t = new Date(at);
  return iso(t.getFullYear(), t.getMonth()+1, t.getDate()) + " " +
    [t.getHours(), t.getMinutes(), t.getSeconds()].map(pad).join(":") + "." + String(t.getMilliseconds()).padStart(3,"0");
}
export function lastMonth(now = new Date()) {
  const m = now.getMonth() || 12;
  const y = now.getFullYear() - Number(m === 12);
  const d = Math.min(now.getDate(), new Date(y, m, 0).getDate());
  return {from: iso(y, m, d), to: iso(now.getFullYear(), now.getMonth()+1, now.getDate())};
}

// Match the wall clock in the export, without a UTC conversion or browser locale guess.
function stamp(s: string, row: number) {
  const parts = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?$/.exec(s.trim());
  if (!parts) throw new LogError("time", row);
  const [y, m, d, hour, minute, second] = parts.slice(1,7).map(x => Number(x ?? 0));
  if (!y || m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(y < 100 ? y + 400 : y, m, 0)).getUTCDate() ||
    hour > 23 || minute > 59 || second > 59) throw new LogError("time", row);
  return iso(y,m,d) + " " + [hour,minute,second].map(pad).join(":") + "." + (parts[7] || "").padEnd(9, "0");
}
const norm = (s:string) => s.trim().toLowerCase().replace(/[\s_-]/g, "");
export function logSheet(kind: LogKind, headers: string[], values: string[][]): LogSheet {
  if (headers.length > 64 || values.length > maxRows) throw new LogError("limit");
  const seen = new Set<string>();
  const index: LogSheet["index"] = {};
  headers.forEach((s,i) => {
    const label = norm(s);
    if (!label || s.length > 128 || seen.has(label)) throw new LogError("headers");
    seen.add(label);
    for (const key of Object.keys(aliases) as LogKey[]) {
      if (aliases[key].some(alias => norm(alias) === label)) {
        if (index[key] !== undefined) throw new LogError("headers");
        index[key] = i;
      }
    }
  });
  const time = index.time;
  if (time === undefined || index.action === undefined) throw new LogError("headers");
  const lines = values.map((cells, i) => {
    if (cells.length !== headers.length) throw new LogError("format", i+2);
    return { cells, stamp: stamp(cells[time], i+2) };
  });
  return {kind, headers, index, lines};
}

// Strict delimiter reader. A quoted note can contain separators, doubled quotes and CRLF.
function readRows(text: string, delimiter: string) {
  const rows: string[][] = [];
  let i = 0;
  while (i < text.length) {
    if (rows.length > maxRows) throw new LogError("limit");
    const line: string[] = [];
    for (;;) {
      if (line.length >= 64) throw new LogError("limit");
      let cell = "";
      if (text[i] === '"') {
        i++;
        for (;;) {
          const end = text.indexOf('"',i);
          if (end < 0) throw new LogError("format",rows.length+1);
          cell += text.slice(i,end);
          i = end+1;
          if (text[i] !== '"') break;
          cell += '"';
          i++;
          if (cell.length > 32768) throw new LogError("limit");
        }
      } else {
        const start = i;
        while (i < text.length && text[i] !== delimiter && text[i] !== "\r" && text[i] !== "\n") {
          if (text[i] === '"') throw new LogError("format",rows.length+1);
          i++;
        }
        cell = text.slice(start,i);
      }
      if (cell.length > 32768) throw new LogError("limit");
      line.push(cell);
      if (text[i] !== delimiter) break;
      i++;
    }
    if (i < text.length && text[i] !== "\r" && text[i] !== "\n") throw new LogError("format",rows.length+1);
    if (text[i] === "\r") i++;
    if (text[i] === "\n") i++;
    rows.push(line);
  }
  return rows;
}
export function parseLog(bytes: Uint8Array, kind: Exclude<LogKind,"local">) {
  if (bytes.length > maxLogBytes) throw new LogError("limit");
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? "utf-16le"
    : bytes[0] === 254 && bytes[1] === 255 ? "utf-16be" : "utf-8";
  let text = "";
  try { text = new TextDecoder(encoding, { fatal:true }).decode(bytes); }
  catch { throw new LogError("read"); }
  if (!text || text.includes("\0")) throw new LogError("read");
  let quoted = false, delimiter = "";
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    if (!quoted && /[,\t;\r\n]/.test(c)) { delimiter = c; break; }
  }
  if (![",","\t",";"].includes(delimiter)) throw new LogError("headers");
  const [headers,...records] = readRows(text, delimiter);
  return logSheet(kind, headers, records);
}
export function logResults(source: LogSheet, filters: LogFilters, column: number, desc: boolean) {
  const keys = (Object.keys(filters.selected) as LogKey[]).filter(k => filters.selected[k] !== undefined);
  const term = filters.search.trim().toLowerCase();
  const rows = source.lines.filter(({stamp,cells}) => {
    const day = stamp.slice(0,10);
    if ((filters.from && day < filters.from) || (filters.to && day > filters.to)) return false;
    return keys.every(k => source.index[k] !== undefined && cells[source.index[k]!] === filters.selected[k]) &&
      (!term || cells.some(c => c.toLowerCase().includes(term)));
  });
  const compare = new Intl.Collator(undefined, { numeric: true }).compare;
  return rows.sort((a,b) => (desc ? -1 : 1) * (column === source.index.time ?
    (a.stamp < b.stamp ? -1 : a.stamp > b.stamp ? 1 : 0) : compare(a.cells[column],b.cells[column])));
}
export function logCsv(source: LogSheet, rows: LogLine[], columns: number[]) {
  const row = (values: string[]) => columns.map(c => csvCell(values[c])).join(",");
  return "\ufeff" + row(source.headers) + "\r\n" + rows.map(r => row(r.cells) + "\r\n").join("");
}
