import type { Channel, Sample } from "./types";
import type { SmartReport } from "./SmartAnalysis";
import type { QcOptions } from "./smart-preview";
import { delimited, type Cell } from "./batch-data.ts";

export const QC_MAX_ROWS = 1000;
export const QC_TEXT_LIMIT = 128;
export const QC_NOTE_LIMIT = 2048;
const MAX_CHANNELS = 1024;
const MAX_EVENTS = 100_000_000;
const METHOD = "smartqc-window-v1";
const FORMAT = "flowforge-qc-history";
const encoder = new TextEncoder();
export type QcMetric = "flagged" | "good" | "rate" | number;
type QcMeta = { id: string; createdAt: string; operator: string; batch: string; note: string };
export type QcEntry = QcMeta & {
  imported: boolean;
  sampleId: string;
  sampleName: string;
  sourceName: string;
  method: typeof METHOD;
  events: number;
  good: number;
  flagged: number;
  reasons: [number, number, number, number];
  windows: number;
  rateWindows: number | null;
  options: QcOptions;
  channels: Channel[];
  signals: { index: number; flagged: number }[];
};

function check(condition: unknown): asserts condition {
  if (!condition) throw Error("Invalid SmartQC history");
}
function fields(value: unknown, keys: string[]): void {
  check(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length === keys.length &&
      keys.every((k) => Object.hasOwn(value, k)),
  );
}
function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}
function text(value: unknown, length: number, required = false, multiline = false) {
  check(typeof value === "string" && value.length <= length && (!required || value.trim().length > 0));
  check(!/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(multiline ? value.replace(/[\t\r\n]/g, "") : value));
}
function checkChannels(channels: Channel[]) {
  check(Array.isArray(channels) && integer(channels.length, 1, MAX_CHANNELS));
  for (const c of channels) {
    fields(c, ["name", "label", "range"]);
    text(c.name, 4096, true);
    text(c.label, 4096);
    check(encoder.encode(c.name).length <= 4096 && encoder.encode(c.label).length <= 4096);
    check(Number.isFinite(c.range) && c.range > 0);
  }
}
function checkOptions(o: QcOptions, events: number, channels: number) {
  fields(o, ["channels", "window", "threshold", "time"]);
  check(integer(events, 400, MAX_EVENTS) && integer(o.window, 50, 100000) && events >= 8 * o.window);
  check(Number.isFinite(o.threshold) && o.threshold >= 3 && o.threshold <= 20);
  check(o.time === null || integer(o.time, 0, channels - 1));
  check(Array.isArray(o.channels) && integer(o.channels.length, 1, channels));
  check(new Set(o.channels).size === o.channels.length);
  for (const i of o.channels) check(integer(i, 0, channels - 1) && i !== o.time);
}

const rowFields = [
  "id",
  "createdAt",
  "operator",
  "batch",
  "note",
  "imported",
  "sampleId",
  "sampleName",
  "sourceName",
  "method",
  "events",
  "good",
  "flagged",
  "reasons",
  "windows",
  "rateWindows",
  "options",
  "channels",
  "signals",
];
function checkRow(r: QcEntry) {
  fields(r, rowFields);
  text(r.id, 128, true);
  text(r.sampleId, 256, true);
  text(r.sourceName, 4096, true);
  text(r.sampleName, 4096, true);
  text(r.operator, QC_TEXT_LIMIT);
  text(r.batch, QC_TEXT_LIMIT);
  text(r.note, QC_NOTE_LIMIT, false, true);
  check(typeof r.imported === "boolean" && r.method === METHOD);
  check(
    typeof r.createdAt === "string" &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(r.createdAt) &&
      Number.isFinite(Date.parse(r.createdAt)) &&
      new Date(r.createdAt).toISOString() === r.createdAt,
  );
  checkOptions(r.options, r.events, r.channels.length);
  check(integer(r.good, 0, r.events) && integer(r.flagged, 0, r.events) && r.good + r.flagged === r.events);
  check(Array.isArray(r.reasons) && r.reasons.length === 4);
  let sum = 0;
  for (const n of r.reasons) {
    check(integer(n, 0, r.flagged));
    sum += n;
  }
  // A single event can carry several flags. Their counts are not additive.
  check(sum >= r.flagged);
  const width = r.options.window;
  check(r.windows === Math.floor(r.events / width));
  // The last complete window absorbs all remaining events.
  function covered(n: number) {
    const count = Math.floor(n / width);
    check(
      (n === count * width && count < r.windows) || (count > 0 && n === count * width + (r.events % width)),
    );
    return count;
  }
  const signalWindows = covered(r.reasons[2]);
  if (r.options.time === null) check(r.rateWindows === null && r.reasons[3] === 0);
  else check(r.rateWindows === covered(r.reasons[3]));
  // Window flags cover entire windows. For a partial tail, whether the
  // longer last window was flagged can be inferred exactly from each sum.
  const tail = r.events % width;
  const ordinary = r.windows - Number(tail > 0);
  const a = Math.floor(r.reasons[2] / width) - Number(r.reasons[2] % width !== 0);
  const b = Math.floor(r.reasons[3] / width) - Number(r.reasons[3] % width !== 0);
  const last = r.reasons[2] % width || r.reasons[3] % width ? width + tail : 0;
  const minUnion = Math.max(a, b) * width + last;
  const maxUnion = Math.min(ordinary, a + b) * width + last;
  const largestFit = Math.min(maxUnion, Math.floor((r.flagged - last) / width) * width + last);
  check(largestFit >= minUnion && largestFit + r.reasons[0] + r.reasons[1] >= r.flagged);
  check(Array.isArray(r.signals) && r.signals.length === r.options.channels.length);
  let total = 0;
  for (const [i, s] of r.signals.entries()) {
    fields(s, ["index", "flagged"]);
    check(s.index === r.options.channels[i] && integer(s.flagged, 0, signalWindows));
    total += s.flagged;
  }
  check(total >= signalWindows);
}

// Both SmartQC preview and apply read Sample::original. An FCS identity
// restoration can change base_data().channels before any compensation.
const original = (s: Sample) => s.source_original_channels ?? s.original_channels;
export function qcMatches(entry: QcEntry, sample: Sample) {
  const channels = original(sample);
  return (
    !entry.imported &&
    entry.sampleId === sample.id &&
    entry.sourceName === (sample.sourceName ?? sample.name) &&
    entry.events === sample.events &&
    channels.length === entry.channels.length &&
    entry.channels.every(
      (c, i) =>
        c.name === channels[i].name && c.label === channels[i].label && c.range === channels[i].range,
    )
  );
}

export function makeQcEntry(
  sample: Sample,
  report: SmartReport,
  options: QcOptions,
  meta: QcMeta,
): QcEntry {
  const channels = original(sample).map(({ name, label, range }) => ({ name, label, range }));
  checkChannels(channels);
  checkOptions(options, sample.events, channels.length);
  check(report.method === METHOD && report.sample_id === sample.id && report.events === sample.events);
  const data = report as SmartReport & { basis: string; input: QcOptions };
  check(data.basis === "original");
  checkOptions(data.input, sample.events, channels.length);
  check(
    data.input.window === options.window &&
      data.input.threshold === options.threshold &&
      data.input.time === options.time &&
      data.input.channels.length === options.channels.length &&
      data.input.channels.every((v, i) => v === options.channels[i]),
  );
  check(
    Array.isArray(report.windows) && report.windows.length === Math.floor(sample.events / options.window),
  );
  const signals = options.channels.map((index) => ({ index, flagged: 0 }));
  const flags = new Uint8Array(report.windows.length);
  let rateWindows = 0;
  for (const [i, w] of report.windows.entries()) {
    check(
      w.start === i * options.window &&
        w.end === (i + 1 === flags.length ? sample.events : (i + 1) * options.window),
    );
    check(
      Array.isArray(w.channels) && w.channels.length === signals.length && typeof w.rate_flag === "boolean",
    );
    if (options.time === null) check(w.rate === null && !w.rate_flag);
    else check(w.rate === null ? w.rate_flag : Number.isFinite(w.rate) && w.rate > 0);
    if (w.rate_flag) {
      rateWindows++;
      flags[i] |= 8;
    }
    for (const [j, c] of w.channels.entries()) {
      check(c.channel === signals[j].index && typeof c.flagged === "boolean");
      if (c.flagged) {
        signals[j].flagged++;
        flags[i] |= 4;
      }
    }
  }
  // Verify the engine's half-open, non-overlapping flag ranges against both
  // per-window summaries and full-event totals, then discard every range.
  const reasons: QcEntry["reasons"] = [0, 0, 0, 0];
  let flagged = 0,
    previous = 0;
  check(Array.isArray(report.reason_ranges) && report.reason_ranges.length <= sample.events);
  for (const range of report.reason_ranges) {
    check(Array.isArray(range) && range.length === 3);
    const [a, b, mask] = range;
    check(
      integer(a, previous, sample.events - 1) && integer(b, a + 1, sample.events) && integer(mask, 1, 15),
    );
    previous = b;
    flagged += b - a;
    for (let i = 0; i < 4; i++) if (mask & (1 << i)) reasons[i] += b - a;
    for (let start = a; start < b;) {
      const i = Math.min(flags.length - 1, Math.floor(start / options.window));
      check((mask & 12) === flags[i]);
      start = report.windows[i].end;
    }
  }
  for (const [bit, n] of [
    [4, 2],
    [8, 3],
  ]) {
    let expected = 0;
    for (const [i, mask] of flags.entries())
      if (mask & bit) expected += report.windows[i].end - report.windows[i].start;
    check(expected === reasons[n]);
  }
  check(
    Array.isArray(report.reason_counts) &&
      report.reason_counts.length === 4 &&
      reasons.every((n, i) => report.reason_counts![i] === n),
  );
  check(report.flagged === flagged && report.good === sample.events - flagged);
  const entry: QcEntry = {
    id: meta.id,
    createdAt: meta.createdAt,
    operator: meta.operator,
    batch: meta.batch,
    note: meta.note,
    imported: false,
    sampleId: sample.id,
    sampleName: sample.name,
    sourceName: sample.sourceName ?? sample.name,
    method: METHOD,
    events: sample.events,
    good: report.good,
    flagged,
    reasons,
    windows: flags.length,
    rateWindows: options.time === null ? null : rateWindows,
    options: { ...options, channels: [...options.channels] },
    channels,
    signals,
  };
  checkRow(entry);
  return entry;
}

// Cross-well summaries have no navigation authority in the active well.
export function checkExternalQc(entry: QcEntry) {
  check(entry.imported);
  checkChannels(entry.channels);
  checkRow(entry);
}

// Store a shared channel dictionary once, not once per report. Signals have the
// same order as options.channels. Keep no opaque tokens, events or plot data.
type Panel = [string, string, number][];
type Packed = Omit<QcEntry, "channels" | "signals"> & { channels: number; signals: number[] };
type Archive = { format: typeof FORMAT; version: 1; panels: Panel[]; rows: Packed[] };
const tuple = (c: Channel): [string, string, number] => [c.name, c.label, c.range];
function bounded(value: unknown) {
  const json = JSON.stringify(value);
  if (json.length > 1048576 || encoder.encode(json).length > 1048576)
    throw Error("SmartQC history exceeds 1 MiB");
}
export function saveQcHistory(rows: readonly QcEntry[]): Archive | undefined {
  if (!rows.length) return;
  check(rows.length <= QC_MAX_ROWS);
  const ids = new Set<string>();
  const panels = new Map<string, number>();
  const archive: Archive = { format: FORMAT, version: 1, panels: [], rows: [] };
  for (const item of rows) {
    checkRow(item);
    check(!ids.has(item.id));
    ids.add(item.id);
    checkChannels(item.channels);
    const panel = item.channels.map(tuple);
    const key = JSON.stringify(panel);
    let index = panels.get(key);
    if (index === undefined) {
      index = archive.panels.length;
      archive.panels.push(panel);
      panels.set(key, index);
    }
    archive.rows.push({
      ...item,
      channels: index,
      signals: item.signals.map((s) => s.flagged),
      options: { ...item.options, channels: [...item.options.channels] },
      reasons: [...item.reasons],
    });
  }
  bounded(archive);
  return archive;
}

export function restoreQcHistory(raw: unknown): QcEntry[] {
  if (raw === undefined) return [];
  fields(raw, ["format", "version", "panels", "rows"]);
  const a = raw as Archive;
  check(
    a.format === FORMAT &&
      a.version === 1 &&
      Array.isArray(a.rows) &&
      integer(a.rows.length, 1, QC_MAX_ROWS),
  );
  check(Array.isArray(a.panels) && integer(a.panels.length, 1, a.rows.length));
  bounded(raw);
  const defined = new Set<string>();
  const panels: Channel[][] = [];
  for (const p of a.panels) {
    check(Array.isArray(p) && integer(p.length, 1, MAX_CHANNELS));
    const channels = p.map((c) => {
      check(Array.isArray(c) && c.length === 3);
      return { name: c[0], label: c[1], range: c[2] };
    });
    checkChannels(channels);
    const key = JSON.stringify(p);
    check(!defined.has(key));
    defined.add(key);
    panels.push(channels);
  }
  const ids = new Set<string>(),
    used = new Set<number>();
  const result: QcEntry[] = [];
  for (const row of a.rows) {
    fields(row, rowFields);
    check(integer(row.channels, 0, panels.length - 1) && !ids.has(row.id));
    ids.add(row.id);
    used.add(row.channels);
    const channels = panels[row.channels];
    checkOptions(row.options, row.events, channels.length);
    check(Array.isArray(row.reasons) && row.reasons.length === 4);
    check(Array.isArray(row.signals) && row.signals.length === row.options.channels.length);
    const entry: QcEntry = {
      ...row,
      channels,
      reasons: [...row.reasons],
      options: { ...row.options, channels: [...row.options.channels] },
      signals: row.signals.map((flagged, i) => ({ index: row.options.channels[i], flagged })),
    };
    checkRow(entry);
    result.push(entry);
  }
  check(used.size === panels.length);
  return result;
}

function signature(r: QcEntry) {
  const { window, threshold, time, channels } = r.options;
  return JSON.stringify(
    rowFields
      .filter((k) => k !== "imported")
      .map((k) => {
        if (k === "options") return [window, threshold, time, channels];
        if (k === "channels") return r.channels.map(tuple);
        if (k === "signals") return r.signals.map((c) => [c.index, c.flagged]);
        return r[k as keyof QcEntry];
      }),
  );
}

// A portable JSON file has no authority to navigate to a local sample, even
// if all fields (including sample ID) happen to coincide with a local run.
export function importQcHistory(raw: unknown, current: readonly QcEntry[] = []): QcEntry[] {
  check(raw !== undefined);
  const incoming = restoreQcHistory(raw);
  const prior = new Map(current.map((r) => [r.id, r]));
  const result = [...current];
  for (const entry of incoming) {
    const old = prior.get(entry.id);
    if (old) check(signature(old) === signature(entry));
    else result.push({ ...entry, imported: true });
  }
  saveQcHistory(result);
  return result;
}

function localDate(iso: string) {
  const d = new Date(iso);
  return [
    d.getFullYear().toString().padStart(4, "0"),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}
export function filterQcHistory(
  rows: readonly QcEntry[],
  query: { from?: string; to?: string; batch?: string } = {},
) {
  return rows
    .filter((r) => {
      const day = localDate(r.createdAt);
      return (
        (!query.from || day >= query.from) &&
        (!query.to || day <= query.to) &&
        (!query.batch || query.batch === r.batch)
      );
    })
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

function group(r: QcEntry) {
  const { window, threshold, time, channels } = r.options;
  const selected = time === null ? channels : [...channels, time];
  const names = new Set(selected.map((i) => r.channels[i].name));
  if (r.channels.filter((c) => names.has(c.name)).length !== names.size) return;
  const signalKeys = channels.map((i) => JSON.stringify(tuple(r.channels[i]))).sort();
  return JSON.stringify([
    r.method,
    r.batch,
    window,
    threshold,
    time === null ? null : tuple(r.channels[time]),
    signalKeys,
  ]);
}
const percent = (n: number, total: number) => (n * 100) / total;
export function qcTrend(rows: readonly QcEntry[], reference: QcEntry, metric: QcMetric = "flagged") {
  const key = group(reference);
  const points: { entry: QcEntry; value: number }[] = [];
  for (const entry of rows) {
    if (key === undefined || group(entry) !== key) continue;
    let value: number;
    if (typeof metric === "number") {
      const name = reference.channels[metric]?.name;
      const signal = entry.signals.find((s) => entry.channels[s.index].name === name);
      if (!signal) continue;
      value = percent(signal.flagged, entry.windows);
    } else if (metric === "rate") {
      if (entry.rateWindows === null) continue;
      value = percent(entry.rateWindows, entry.windows);
    } else value = percent(entry[metric], entry.events);
    points.push({ entry, value });
  }
  points.sort((a, b) => Date.parse(a.entry.createdAt) - Date.parse(b.entry.createdAt));
  const n = points.length;
  let mean = 0,
    squares = 0;
  for (const [i, p] of points.entries()) {
    const delta = p.value - mean;
    mean += delta / (i + 1);
    squares += delta * (p.value - mean);
  }
  const sd = n > 1 ? Math.sqrt(squares / (n - 1)) : null;
  return { points, mean: n ? mean : null, sd };
}

// One record per line. A separate set of columns per selected signal keeps
// counts numeric without repeating whole-sample totals for each detector.
export function qcHistoryCsv(rows: readonly QcEntry[], zh: boolean) {
  const l = (en: string, cn: string) => (zh ? cn : en);
  const headers = [
    l("Record ID", "记录 ID"),
    l("Recorded (UTC)", "记录时间 (UTC)"),
    l("Operator", "操作员"),
    l("Batch", "批次"),
    l("Notes", "备注"),
    l("Origin", "来源"),
    l("Sample ID", "样本 ID"),
    l("Sample", "样本"),
    l("Source name", "原始名称"),
    l("Method", "方法"),
    l("Events", "总事件数"),
    l("Good", "良好事件数"),
    l("Good (%)", "良好 (%)"),
    l("Flagged", "标记事件数"),
    l("Flagged (%)", "标记 (%)"),
    l("Nonfinite", "非有限值"),
    l("Detector limit", "检测器上限"),
    l("Signal instability", "信号不稳定"),
    l("Time or rate", "时间或速率异常"),
    l("Events per window", "每窗事件数"),
    l("Threshold", "阈值"),
    l("Windows", "窗口数"),
    l("Time parameter #", "时间参数序号"),
    l("Time channel", "时间通道"),
    l("Time label", "时间标签"),
    l("Time range", "时间量程"),
    l("Flagged rate windows", "速率异常窗口数"),
    l("Flagged rate windows (%)", "速率异常窗口 (%)"),
  ];
  const slots = rows.reduce((n, r) => Math.max(n, r.signals.length), 0);
  for (let i = 1; i <= slots; i++) {
    const prefix = l("Signal ", "信号 ") + i + " · ";
    headers.push(
      ...[
        l("Parameter #", "参数序号"),
        l("Channel", "通道"),
        l("Label", "标签"),
        l("Range", "量程"),
        l("Flagged windows", "标记窗口数"),
        l("Flagged windows (%)", "标记窗口 (%)"),
      ].map((v) => prefix + v),
    );
  }
  const csv = [delimited([headers], ",")];
  // The shared encoder protects formula-leading strings and doubles quotes.
  // Protect full-width formula characters even when a spreadsheet folds them.
  const safe = (v: Cell): Cell =>
    typeof v === "string" && /^\s*[=+@-]/.test(v.normalize("NFKC")) ? "'" + v : v;
  for (const r of rows) {
    const time = r.options.time === null ? undefined : r.channels[r.options.time];
    const line: Cell[] = [
      r.id,
      r.createdAt,
      r.operator,
      r.batch,
      r.note,
      r.imported ? l("Imported", "导入") : l("Project", "项目"),
      r.sampleId,
      r.sampleName,
      r.sourceName,
      r.method,
      r.events,
      r.good,
      percent(r.good, r.events),
      r.flagged,
      percent(r.flagged, r.events),
      r.reasons[0],
      r.reasons[1],
      r.reasons[2],
      time ? r.reasons[3] : null,
      r.options.window,
      r.options.threshold,
      r.windows,
      r.options.time === null ? null : r.options.time + 1,
      time?.name ?? "",
      time?.label ?? "",
      time?.range ?? null,
      r.rateWindows,
      r.rateWindows === null ? null : percent(r.rateWindows, r.windows),
    ];
    for (const s of r.signals)
      line.push(s.index + 1, ...tuple(r.channels[s.index]), s.flagged, percent(s.flagged, r.windows));
    while (line.length < headers.length) line.push(null);
    csv.push(delimited([line.map(safe)], ",").slice(1));
  }
  return csv.join("");
}
