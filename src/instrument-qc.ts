import { formatNumber } from "./display-number.ts";
import { delimited, type Cell } from "./batch-data.ts";

// Offline review only. An instrument report has no Sample, workspace or
// SmartQC identity. A blank source result remains blank on every export.
export type BeadReading = {
  laser: string;
  channel: string;
  gain: number | null;
  cv: number | null; // percent points, never a 0–1 fraction
  linearity: number | null;
  mfi: number | null;
  status: string;
  target: string;
  difference: string;
  electronic: string;
  optical: string;
};
export type InstrumentReport = {
  tested: string;
  serial: string;
  lot: string;
  operator: string;
  model: string;
  optics: string;
  software: string;
  particles: number | null;
  result: string;
  notes: string;
  message?: string;
  review: string;
  source: string;
  dataFile: string;
  readings: BeadReading[];
};
type Metadata = Omit<InstrumentReport, "readings">;
type Key = keyof Metadata | keyof BeadReading | "format";
type Fields = Partial<Record<Key, string>>;
const version = "FlowForge instrument QC 1";
const MAX_RECORDS = 800,
  MAX_READINGS = 12000;
export const MAX_QC_BYTES = 4 * 1024 * 1024;
export const REVIEW_LIMIT = 2048;
function requireField(valid: unknown, reason = "invalid"): asserts valid {
  if (!valid) throw new Error(reason);
}
const fields: Record<Key, string[]> = {
  format: ["Format"],
  tested: [
    "Testing Date",
    "Test Date",
    "Testing Date/Time",
    "Date Time",
    "检测日期",
    "测试日期",
    "检测时间",
    "测试时间",
  ],
  serial: [
    "Instrument Serial Number",
    "Instrument SN",
    "Instrument S/N",
    "Serial Number",
    "仪器序列号",
    "仪器编号",
  ],
  lot: [
    "QC Particles Lot ID",
    "QC Particle Lot ID",
    "Lot ID",
    "QC Lot ID",
    "质控微球批号",
    "质控颗粒批号",
    "批号",
  ],
  operator: ["Operator", "操作员", "操作者"],
  model: ["Product Model", "Instrument Model", "产品型号", "仪器型号"],
  software: ["Software Version", "软件版本"],
  optics: ["Optical Configuration", "光学配置", "光路配置"],
  particles: ["QC Particles Count", "QC Particle Count", "质控微球数", "质控颗粒数"],
  result: ["Overall Result", "QC Result", "Test Result", "总体结果", "质控结果"],
  notes: ["QC Notes", "Notes", "质控备注", "备注"],
  message: ["Message", "消息", "仪器消息"],
  review: ["Review Notes", "复核备注"],
  source: ["Source File", "源文件"],
  dataFile: ["Data File", "QC Data File", "Data File Name", "QC Data File Name", "数据文件", "质控数据文件", "数据文件名", "质控数据文件名"],
  laser: ["Laser", "激光", "激光器"],
  channel: ["Parameter", "Channel", "参数", "通道"],
  gain: ["Gain", "增益"],
  cv: ["CV (%)", "CV", "CV%", "变异系数", "变异系数 (%)"],
  linearity: ["Linearity", "线性度", "线性"],
  mfi: ["MFI", "平均荧光强度"],
  status: ["Result", "Channel Result", "结果", "通道结果"],
  target: ["MFI Target", "MFI 目标值"],
  difference: ["MFI Target Difference", "MFI 目标差异", "目标差异"],
  electronic: ["Electronic Noise", "电子噪声"],
  optical: ["Optical Noise", "光学噪声"],
};
const keys = Object.keys(fields) as Key[];
const norm = (s: string) => s.replace(/[\s:：]+/g, "").toLowerCase();
const aliases = new Map(keys.flatMap((k) => fields[k].map((v) => [norm(v), k] as const)));
const measurement = new Set<Key>([
  "laser",
  "channel",
  "gain",
  "cv",
  "linearity",
  "mfi",
  "status",
  "target",
  "difference",
  "electronic",
  "optical",
]);

// Read quoted delimiters, CRLF and multiline notes. No guessing of decimal
// separators. Reject malformed quotes and ragged measurement rows.
function records(source: string, sep: string) {
  const rows: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false,
    closed = false;
  const push = () => {
    requireField(row.length < 40 && cell.length <= 8192, "size");
    row.push(cell.trim());
    cell = "";
    closed = false;
  };
  for (let i = 0; i <= source.length; i++) {
    const c = source[i] ?? "\n";
    if (quoted) {
      if (c !== '"') cell += c;
      else if (source[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (c === sep) push();
    else if (c === "\n" || c === "\r") {
      push();
      if (row.some(Boolean)) rows.push(row);
      requireField(rows.length <= MAX_READINGS + 64, "size");
      row = [];
      if (c === "\r" && source[i + 1] === "\n") i++;
    } else if (c === '"') {
      requireField(!closed && !cell.trim());
      cell = "";
      quoted = true;
    } else if (closed) requireField(c === " ");
    else cell += c;
  }
  requireField(!quoted);
  requireField(rows.length, "empty");
  return rows;
}

// The report uses instrument-local calendar time. Do not let the browser's
// time zone, locale, DST normalization or permissive Date.parse change it.
function timestamp(value: string) {
  const m =
    /^(\d{4}|\d{1,2})[-/](\d{1,2})[-/](\d{4}|\d{1,2})(?:[T ](\d{1,2}):(\d\d)(?::(\d\d))?\s*(am|pm)?)?$/i.exec(
      value,
    );
  requireField(m && (m[1].length === 4) !== (m[3].length === 4), "date");
  const [y, mo, d] = m[1].length === 4 ? [+m[1], +m[2], +m[3]] : [+m[3], +m[1], +m[2]];
  const hour = +(m[4] || "0"),
    min = +(m[5] || "0"),
    sec = +(m[6] || "0");
  requireField(
    y >= 1900 &&
      mo >= 1 &&
      mo <= 12 &&
      d >= 1 &&
      d <= new Date(Date.UTC(y, mo, 0)).getUTCDate() &&
      (m[7] ? hour >= 1 && hour <= 12 : hour < 24) &&
      min < 60 &&
      sec < 60,
    "date",
  );
  const h = m[7] ? (hour % 12) + (m[7].toLowerCase() === "pm" ? 12 : 0) : hour;
  const pad = (n: number) => String(n).padStart(2, "0");
  return [y, pad(mo), pad(d)].join("-") + (m[4] ? " " + [h, min, sec].map(pad).join(":") : "");
}
function number(raw = "", percent = false) {
  if (/^(?:n\/?a|—|-|未检测)?$/i.test(raw)) return null;
  const s = percent ? raw.replace(/\s*[%％]$/, "") : raw;
  requireField(/^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s), "number");
  const n = Number(s.replaceAll(",", ""));
  requireField(
    Number.isFinite(n) &&
      Math.abs(n) <= 1e15 &&
      (Math.abs(n) >= 1e-12 || (n === 0 && !/[1-9]/.test(s.split(/[eE]/)[0]))),
    "number",
  );
  return n;
}
function text(s = "", multiline = false) {
  requireField(
    s.length <= (multiline ? REVIEW_LIMIT : 256) &&
      !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(multiline ? s.replace(/[\t\r\n]/g, "") : s),
  );
  return s;
}
// Reports can include the originating workstation's full path. Preserve
// only a filename hint, never a path, URL, handle or instruction to open it.
function dataName(value = "") {
  if (!value) return "";
  const name = value.split(/[\\/]/).pop()?.trim();
  requireField(name && name !== "." && name !== "..", "header");
  return text(name);
}
export function matchesDataName(reported: string, chosen: string) {
  return !!chosen && !/[\\/\p{Cc}\p{Cf}\p{Cs}]/u.test(chosen) && /\.(?:fcs|ncf)$/i.test(chosen) &&
    (!reported || reported.normalize("NFC").toLowerCase() === chosen.normalize("NFC").toLowerCase());
}
// NovoExpress uses the instrument's test time, not the browser's clock.
// Keep date-only precision when the source does not report a time.
export function instrumentCsvName(tested: string) {
  return tested.slice(2).replace(" ", "_").replace(/[-:]/g, "");
}
function metadata(row: Fields, file: string): Metadata {
  const particles = number(row.particles);
  requireField(particles === null || (Number.isSafeInteger(particles) && particles >= 0), "number");
  return {
    tested: timestamp(row.tested ?? ""),
    serial: text(row.serial),
    lot: text(row.lot),
    operator: text(row.operator),
    model: text(row.model),
    optics: text(row.optics),
    software: text(row.software),
    particles,
    result: text(row.result),
    notes: text(row.notes, true),
    ...(row.message ? { message: text(row.message, true) } : {}),
    review: text(row.review, true),
    source: text(row.source || file),
    dataFile: dataName(row.dataFile),
  };
}
function reading(row: Fields): BeadReading {
  const cv = number(row.cv, true);
  requireField(cv === null || cv >= 0, "number");
  requireField(row.channel, "header");
  return {
    laser: text(row.laser),
    channel: text(row.channel),
    gain: number(row.gain),
    cv,
    linearity: number(row.linearity),
    mfi: number(row.mfi),
    status: text(row.status),
    target: text(row.target),
    difference: text(row.difference),
    electronic: text(row.electronic),
    optical: text(row.optical),
  };
}
export const runKey = (r: Metadata) => JSON.stringify([r.serial, r.tested]);
export const channelKey = (r: BeadReading) => JSON.stringify([r.laser, r.channel]);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// Accept both a metadata block around a channel table and a rectangular
// table with run identifiers on each row. Never synthesize an overall result.
export function readInstrumentCsv(source: string, file: string): InstrumentReport[] {
  requireField(source.length <= MAX_QC_BYTES, "size");
  source = source.replace(/^\uFEFF/, "");
  const line = source.split(/[\r\n]/, 12).find((line) => line.includes("\t") || line.includes(",")) ?? "";
  const table = records(source, line.includes("\t") ? "\t" : ",");
  const headerIndex = table.findIndex((row) => {
    const k = row.map((s) => aliases.get(norm(s)));
    return k.includes("channel") && k.includes("cv") && k.includes("mfi");
  });
  requireField(headerIndex >= 0, "columns");
  const headers = table[headerIndex].map((s) => aliases.get(norm(s)));
  while (headers.length && !table[headerIndex][headers.length - 1]) headers.pop();
  requireField(headers.every(Boolean) && new Set(headers).size === headers.length, "header");
  const rectangular = headers.includes("tested");
  const meta: Fields = {};
  const items: Fields[] = [];
  let footer = false;
  for (const [i, row] of table.entries()) {
    if (i === headerIndex) continue;
    const first = aliases.get(norm(row[0].split(/[:：]/, 1)[0]));
    if (
      i < headerIndex ||
      (!rectangular && first && (!measurement.has(first) || first === "status") && i > headerIndex)
    ) {
      if (i > headerIndex) footer = true;
      if (/^(qctestreport|质控测试报告|质控报告)$/.test(norm(row[0])) && !row.slice(1).some(Boolean))
        continue;
      for (let c = 0; c < row.length; c++) {
        if (!row[c]) continue;
        const colon = row[c].search(/[:：]/);
        const k = aliases.get(norm(colon < 0 ? row[c] : row[c].slice(0, colon)));
        const key = k === "status" ? "result" : k;
        requireField(
          key && !measurement.has(key) && key !== "format" && !(key in meta) && !headers.includes(key),
          "header",
        );
        const inline = colon < 0 ? "" : row[c].slice(colon + 1).trim();
        meta[key] = inline || row[++c] || "";
      }
      continue;
    }
    requireField(
      !footer && row.length >= headers.length && !row.slice(headers.length).some(Boolean),
      "header",
    );
    const item = { ...meta };
    const own = headers.includes("format");
    for (const [c, k] of headers.entries()) {
      const v = row[c];
      item[k!] = own ? v.replace(/^'(?=['=+@-])/, "") : v;
    }
    requireField(!own || item.format === version, "header");
    items.push(item);
  }
  // Run identifiers can be provided separately from the measurement table.
  // Check both layouts before suggesting that a blank template needs data.
  for (const key of ["tested", "serial", "lot"] as const)
    requireField(headers.includes(key) || key in meta, "columns");
  requireField(items.length, "no-data");
  const groups = new Map<string, { info: Metadata; channels: Map<string, BeadReading> }>();
  for (const fields of items) {
    const row = { ...fields, ...meta };
    const info = metadata(row, file);
    requireField(info.serial && info.lot, "header");
    const id = runKey(info),
      item = reading(row),
      channel = channelKey(item);
    const group = groups.get(id) ?? { info, channels: new Map() };
    requireField(same(group.info, info) && !group.channels.has(channel), "conflict");
    group.channels.set(channel, item);
    groups.set(id, group);
    requireField(group.channels.size <= 256 && groups.size <= MAX_RECORDS, "size");
  }
  return Array.from(groups.values(), (g) => ({ ...g.info, readings: [...g.channels.values()] }));
}

export function mergeInstrumentRuns(existing: InstrumentReport[], incoming: InstrumentReport[]) {
  const runs = new Map(existing.map((r) => [runKey(r), r]));
  for (const report of incoming) {
    const id = runKey(report);
    const prev = runs.get(id);
    if (prev) {
      // Same run from a renamed file is a duplicate; never overwrite
      // a different result or locally edited note.
      requireField(same({ ...prev, source: undefined }, { ...report, source: undefined }), "conflict");
    } else runs.set(id, report);
  }
  const result = [...runs.values()];
  requireField(
    result.length <= MAX_RECORDS && result.reduce((n, r) => n + r.readings.length, 0) <= MAX_READINGS,
    "size",
  );
  return result.sort((a, b) => b.tested.localeCompare(a.tested) || a.serial.localeCompare(b.serial));
}
export function instrumentCsv(runs: InstrumentReport[]) {
  // delimited() guards formula prefixes. Quote literal leading apostrophes
  // too, so a repeated round trip preserves both forms.
  const protect = (v: Cell) => (typeof v === "string" && v.startsWith("'") ? "'" + v : v);
  // A short block of notes can expand substantially when emitting one
  // rectangular record per channel. Check the encoded size as we go.
  // Keep the existing export schema for reports without a source message.
  const columns = runs.some(r => r.message) ? keys : keys.filter(k => k !== "message");
  const lines = [delimited([columns.map((k) => fields[k][0])], ",")];
  const encoder = new TextEncoder();
  let size = encoder.encode(lines[0]).byteLength;
  for (const r of runs)
    for (const item of r.readings) {
      const record = { ...r, ...item, format: version };
      const line = delimited([columns.map((k) => protect(record[k] ?? null))], ",").slice(1);
      size += encoder.encode(line).byteLength;
      requireField(size <= MAX_QC_BYTES, "size");
      lines.push(line);
    }
  return lines.join("");
}
export const instrumentHeader = () =>
  delimited([keys.filter((k) => !["format", "source", "review"].includes(k)).map((k) => fields[k][0])], ",");

export function instrumentQuery(
  runs: InstrumentReport[],
  filter: { from: string; to: string; lot: string; serial: string; query: string },
) {
  const term = filter.query.trim().toLowerCase();
  return runs.filter((r) => {
    const day = r.tested.slice(0, 10);
    return (
      (!filter.from || day >= filter.from) &&
      (!filter.to || day <= filter.to) &&
      (!filter.lot || r.lot === filter.lot) &&
      (!filter.serial || r.serial === filter.serial) &&
      (!term ||
        [r.operator, r.notes, r.message ?? "", r.review, r.source, r.dataFile, r.model, r.optics, r.lot, r.serial, r.tested].some((v) =>
          v.toLowerCase().includes(term),
        ))
    );
  });
}

export function instrumentSeries(runs: InstrumentReport[], current: InstrumentReport, channel: BeadReading) {
  // Serial, lot, model and optical settings are run-level. A channel is
  // identified by laser AND parameter. Keep gaps for missing or changed gain.
  const subset = runs
    .filter(
      (r) =>
        r.lot === current.lot &&
        r.serial === current.serial &&
        r.model === current.model &&
        r.optics === current.optics,
    )
    .sort((a, b) => a.tested.localeCompare(b.tested));
  return subset.map((run) => {
    const item = run.readings.find((c) => channelKey(c) === channelKey(channel));
    return { run, item: item?.gain === channel.gain ? item : undefined };
  });
}
export function instrumentStats(values: (number | undefined | null)[]) {
  // Welford's update avoids spurious SD bands for a constant series.
  let n = 0,
    mean = 0,
    m2 = 0;
  for (const value of values) {
    if (value == null) continue;
    const delta = value - mean;
    mean += delta / ++n;
    m2 += delta * (value - mean);
  }
  return { mean: n ? mean : null, sd: n > 1 ? Math.sqrt(m2 / (n - 1)) : null, n };
}

// Increase precision only when the normal report format hides differences.
// Keep one precision within a column and do not round the exported readings.
export function trendPrecision(values: (number | null | undefined)[], minimum = 2) {
  const distinct = [...new Set(values.filter((v): v is number => v != null))];
  for (let digits = minimum; digits < 16; digits++) {
    if (new Set(distinct.map(v => formatNumber(v, digits))).size === distinct.length) return digits;
  }
  return 16;
}

export function trendEndpoints(first: string, last: string) {
  // A date-only record must not be labelled as a midnight measurement.
  const sameDay = first.slice(0, 10) === last.slice(0, 10);
  return [first, last].map(t => sameDay && t.length > 10 ? t.slice(11) : t.slice(0, 10));
}
