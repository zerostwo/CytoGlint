import { plateTargets, verifiedWellEntry } from "../src/ncf-qc.ts";
import type { Snapshot } from "../src/ncf-data";
import { batchQcCsv, qcBatchRow } from "../src/qc-batch.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Sample, Workspace } from "../src/types";
import type { QcOptions } from "../src/smart-preview";
import type { SmartReport } from "../src/SmartAnalysis";
import {
  boundPresentation,
  embedPresentation,
  presentationFor,
  splitPresentation,
} from "../src/project-presentation.ts";
import {
  QC_MAX_ROWS,
  QC_NOTE_LIMIT,
  QC_TEXT_LIMIT,
  filterQcHistory,
  importQcHistory,
  makeQcEntry,
  qcHistoryCsv,
  qcMatches,
  qcTrend,
  restoreQcHistory,
  saveQcHistory,
  type QcEntry,
} from "../src/qc-history.ts";

function fixture(time = true) {
  const channels = ["FL1-A", "SSC-A", "Time"].map((name, i) => ({
    name,
    label: i ? "" : "CD3",
    range: 65536,
  }));
  const sample = {
    id: "s1",
    sourceName: "original.fcs",
    name: "Tube A",
    events: 425,
    source_original_channels: channels,
    original_channels: channels.map((c) => ({ ...c, name: "Restored " + c.name })),
    channels: channels.map((c) => ({ ...c, label: "working" })),
  } as Sample;
  const meta = {
    id: "record-1",
    createdAt: "2026-05-01T12:00:00.000Z",
    operator: "Tester",
    batch: "M1",
    note: "",
  };
  const options: QcOptions = { channels: [0, 1], time: time ? 2 : null, window: 50, threshold: 6 };
  const report: SmartReport & { input: QcOptions; basis: string } = {
    method: "smartqc-window-v1",
    basis: "original",
    input: structuredClone(options),
    sample_id: sample.id,
    preview_token: "secret",
    warnings: ["not part of the snapshot"],
    events: 425,
    flagged: 126,
    good: 299,
    reason_counts: [1, 1, 125, time ? 75 : 0],
    reason_ranges: [
      [0, 1, 5],
      [1, 50, 4],
      [106, 107, 2],
      [350, 425, time ? 12 : 4],
    ],
    windows: Array.from({ length: 8 }, (_, i) => ({
      start: 50 * i,
      end: i === 7 ? 425 : 50 * (i + 1),
      channels: [
        { channel: 0, flagged: i === 0 || i === 7 },
        { channel: 1, flagged: i === 7 },
      ],
      rate: time && i !== 7 ? 100 : null,
      rate_flag: time && i === 7,
    })),
  };
  const make = () => makeQcEntry(sample, report, options, meta);
  return { sample, meta, options, report, make };
}
test("snapshot is bound to source channels and event count, with overlapping reasons and a longer last window", () => {
  const { make, sample, report, options } = fixture();
  const r = make();
  assert.equal(r.events, 425);
  assert.equal(r.windows, 8);
  assert.equal(r.rateWindows, 1);
  assert.deepEqual(r.reasons, [1, 1, 125, 75]);
  assert.equal(r.flagged, 126);
  assert.deepEqual(r.signals, [
    { index: 0, flagged: 2 },
    { index: 1, flagged: 1 },
  ]);
  assert.equal(r.channels[0].name, "FL1-A");
  sample.name = "Renamed";
  sample.channels.reverse();
  sample.original_channels.reverse();
  options.channels.reverse();
  report.windows![0].channels[0].flagged = false;
  assert.equal(qcMatches(r, sample), true);
  assert.deepEqual(r.options.channels, [0, 1]);
  assert.equal(r.signals[0].flagged, 2);
  for (const different of [{ id: "s2" }, { sourceName: "s2" }, { events: 424 }])
    assert.equal(qcMatches(r, { ...sample, ...different }), false);
  sample.source_original_channels![0].label = "different";
  assert.equal(qcMatches(r, sample), false);
  assert.equal(r.channels[0].label, "CD3");
  const plain = fixture(false);
  plain.sample.original_channels = plain.sample.source_original_channels!;
  delete plain.sample.source_original_channels;
  const noTime = plain.make();
  assert.equal(noTime.rateWindows, null);
  assert.equal(qcMatches(noTime, plain.sample), true);
  assert.deepEqual(qcTrend([noTime], noTime, "rate"), { points: [], mean: null, sd: null });
});

test("reject stale options, mismatched sources, impossible window masks, totals and malformed ranges", () => {
  const changes: ((f: ReturnType<typeof fixture>) => unknown)[] = [
    (f) => (f.report.method = "smartcomp"),
    (f) => (f.report.basis = "other"),
    (f) => (f.report.sample_id = "other"),
    (f) => (f.report.events = 421),
    (f) => (f.options.threshold = 5),
    (f) => f.report.input.channels.reverse(),
    (f) => (f.report.input.time = 0),
    (f) => (f.options.window = 20),
    (f) => (f.options.threshold = NaN),
    (f) => f.report.reason_ranges!.push([421, 425, 1]),
    (f) => (f.report.reason_ranges![0][2] = 17),
    (f) => (f.report.reason_ranges![1][0] = 0),
    (f) => f.report.reason_ranges![1][1]--,
    (f) => (f.report.reason_ranges![0][2] = 1),
    (f) => f.report.reason_ranges!.pop(),
    (f) => (f.report.reason_counts![3] = 0),
    (f) => (f.report.flagged = 127),
    (f) => (f.report.good = 300),
    (f) => f.report.windows!.pop(),
    (f) => f.report.windows![0].channels.reverse(),
    (f) => (f.report.windows![0].rate = null),
    (f) => f.report.windows![1].start--,
    (f) => (f.report.windows![7].end = 400),
    (f) => (f.report.windows![7].rate_flag = false),
    (f) => (f.report.windows![2].rate = Infinity),
  ];
  for (const change of changes) {
    const f = fixture();
    change(f);
    assert.throws(f.make, String(change));
  }
});

test("history is compact, independent of transient previews, and round-trips with unchanged project data", () => {
  const { sample, make } = fixture();
  const a = make(),
    b = { ...a, id: "record-2", operator: "另一个人" };
  const archive = saveQcHistory([a, b])!;
  assert.equal(archive.panels.length, 1);
  assert.deepEqual(archive.rows[0].signals, [2, 1]);
  assert.doesNotMatch(
    JSON.stringify(archive),
    /preview_token|secret|reason_ranges|rate_flag|warnings|columns|start/,
  );
  assert.deepEqual(restoreQcHistory(undefined), []);
  assert.equal(saveQcHistory([]), undefined);
  const w = { samples: [sample] } as Workspace;
  const text = '{"values":[2,2.0,1234567890123456789]}';
  const { text: body, presentation } = splitPresentation(
    embedPresentation(text, presentationFor(w, { qcHistory: archive })!),
  );
  assert.equal(body, text);
  assert.deepEqual(restoreQcHistory(boundPresentation(w, presentation)?.qcHistory), [a, b]);
  a.options.channels.reverse();
  assert.deepEqual(archive.rows[0].options.channels, [0, 1]);
});

test("portable imports are detached, idempotent and reject conflicting IDs atomically", () => {
  const { sample, make } = fixture();
  const local = make(),
    incoming = { ...local, id: "new" };
  const raw = saveQcHistory([local, incoming]);
  const entries = importQcHistory(raw, [local]);
  assert.equal(entries.length, 2);
  assert.equal(qcMatches(entries[0], sample), true);
  assert.equal(qcMatches(entries[1], sample), false);
  assert.deepEqual(importQcHistory(raw, entries), entries);
  assert.equal(restoreQcHistory(saveQcHistory(entries))[1].imported, true);
  assert.throws(() => importQcHistory(saveQcHistory([{ ...local, note: "edited" }]), entries));
  assert.equal(entries[0].note, "");
  assert.throws(() => importQcHistory(undefined));
});

test("strict history schema, canonical timestamps, field limits and metric consistency on load and save", () => {
  const entry = fixture().make();
  const a = saveQcHistory([entry])!;
  const row = a.rows[0];
  const bad = [
    null,
    {},
    [],
    { ...a, version: 2 },
    { ...a, format: "other" },
    { ...a, rows: [] },
    { ...a, rows: [row, row] },
    { ...a, extra: "x" },
    { ...a, panels: [[], ...a.panels] },
    { ...a, panels: [[["", "", 65536]]] },
    ...[
      { note: "\0" },
      { note: "X".repeat(QC_NOTE_LIMIT + 1) },
      { operator: "a\rb" },
      { operator: 4 },
      { batch: "B".repeat(QC_TEXT_LIMIT + 1) },
      { batch: "\u202e" },
      { id: "  " },
      { createdAt: "2026-02-30T12:00:00.000Z" },
      { createdAt: "2025-05-06" },
      { sourceName: "" },
      { method: "other" },
      { preview_token: "extra" },
      { channels: 1 },
      { events: 199 },
      { events: Infinity },
      { reasons: [2, 3, 77, 50] },
      { reasons: [0, 0, 125, 75] },
      { reasons: [1, 1, 125, 100] },
      { rateWindows: null },
      { signals: [1] },
      { signals: [0, 0] },
      { signals: [3, 1] },
      { windows: 9 },
      { imported: 0 },
      { flagged: 300 },
      { options: { ...row.options, channels: [0, 0] } },
      { options: { ...row.options, time: 0 } },
      { options: { ...row.options, threshold: Infinity } },
      { options: { ...row.options, noise: true } },
    ].map((patch) => ({ ...a, rows: [{ ...row, ...patch }] })),
  ];
  for (const [i, data] of bad.entries()) assert.throws(() => restoreQcHistory(data), "case " + i);
  assert.throws(() => saveQcHistory([{ ...entry, operator: "\0" }]));
  assert.throws(() => saveQcHistory(Array(QC_MAX_ROWS + 1).fill(entry)));
  assert.throws(
    () =>
      saveQcHistory(
        Array.from({ length: 600 }, (_, i) => ({
          ...entry,
          id: String(i),
          note: "x".repeat(QC_NOTE_LIMIT),
        })),
      ),
    /1 MiB/,
  );
});

test("date filters include the complete local date on both ends, with exact batches and newest first", () => {
  const base = fixture().make();
  const make = (id: string, h: number, batch = "A") => ({
    ...base,
    id,
    createdAt: new Date(2026, 4, 4, h, 0, 0).toISOString(),
    batch,
  });
  const rows = [make("a", 0), make("b", -1), make("c", 23), make("d", 24), make("e", 2, "AA")];
  const hits = filterQcHistory(rows, { from: "2026-05-04", to: "2026-05-04", batch: "A" });
  assert.deepEqual(
    hits.map((e) => e.id),
    ["c", "a"],
  );
  assert.deepEqual(
    filterQcHistory(rows).map((e) => e.id),
    ["d", "c", "e", "a", "b"],
  );
  assert.deepEqual(
    rows.map((e) => e.id),
    ["a", "b", "c", "d", "e"],
  );
  assert.deepEqual(filterQcHistory(rows, { from: "2026-05-05", to: "2026-05-01" }), []);
});

test("trends use unweighted percentages, chronological order and sample SD only for comparable records", () => {
  const a = fixture().make();
  const other = fixture();
  other.sample.id = other.report.sample_id = "s2";
  other.meta.createdAt = "2026-05-02T12:00:00.000Z";
  other.meta.id = "other";
  const r = other.report;
  r.reason_ranges = [[350, 425, 12]];
  r.reason_counts = [0, 0, 75, 75];
  r.windows![0].channels[0].flagged = false;
  r.flagged = 75;
  r.good = 350;
  const b = other.make();
  b.imported = true;
  // Mirror a different detector ordering in the imported acquisition.
  b.channels.reverse();
  b.options.time = 0;
  b.options.channels = [1, 2];
  b.signals = [
    { index: 1, flagged: 1 },
    { index: 2, flagged: 1 },
  ];
  const change = (fn: (entry: QcEntry) => void) => {
    const e = structuredClone(b);
    fn(e);
    return e;
  };
  const rows = [
    b,
    change((e) => (e.batch = "M2")),
    change((e) => e.options.threshold++),
    change((e) => e.options.window++),
    change((e) => (e.channels[1].label = "other")),
    change((e) => e.channels[2].range++),
    change((e) => (e.channels[0].name = "Clock")),
    change((e) => e.options.channels.pop()),
    a,
    fixture(false).make(),
  ];
  const { points, mean, sd } = qcTrend(rows, a, 0);
  assert.deepEqual(
    points.map(({ entry, value }) => [entry.id, value]),
    [
      [a.id, 25],
      [b.id, 12.5],
    ],
  );
  assert.equal(mean, 18.75);
  assert.equal(sd, Math.sqrt(2 * 6.25 ** 2));
  assert.deepEqual(
    qcTrend(rows, a, "flagged").points.map((p) => p.value),
    [12600 / 425, 7500 / 425],
  );
  assert.equal(qcTrend(rows, a, "good").points[0].value, 29900 / 425);
  assert.equal(qcTrend(rows, a, "rate").sd, 0);
  assert.equal(qcTrend([a], a).sd, null);
  assert.deepEqual(qcTrend([], a), { points: [], mean: null, sd: null });
  assert.deepEqual(qcTrend([a], a, 2).points, []);
  const ambiguous = change((e) => (e.channels[2].name = e.channels[1].name));
  assert.deepEqual(qcTrend([ambiguous], ambiguous).points, []);
});

test("CSV protects cells from formulas in both languages and distinguishes absent rates from zero", () => {
  const a = fixture().make();
  a.sampleName = "=SUM(B3)";
  a.operator = " @command";
  a.batch = "＋1";
  a.note = '\t-42,"remark"\nLine 2';
  a.channels[0].name = "+FL";
  const b = fixture(false).make();
  for (const zh of [true, false]) {
    const csv = qcHistoryCsv([a, b], zh);
    assert.ok(csv.startsWith("\uFEFF"));
    assert.ok(csv.includes(zh ? "速率异常窗口" : "Flagged rate windows"));
    for (const text of ["=SUM(B3)", " @command", "＋1", "+FL"]) assert.ok(csv.includes("\"'" + text + '"'));
    assert.ok(csv.includes('"\'\t-42,""remark""\nLine 2"'));
    assert.ok(csv.includes("126," + 12600 / 425));
    assert.ok(csv.includes(',125,,50,6,8,,"","",,,,1,"FL1-A"'));
    assert.equal(csv.split("\uFEFF").length, 2);
  }
});

test("batch QC reads each original acquisition, rejects a mismatched sample and skips short tubes",async()=>{
  const { sample, options, report } = fixture();
  let calls = 0;
  const result=await qcBatchRow(sample,async(id,input)=>{
    calls++;
    assert.equal(id,sample.id);
    assert.deepEqual(input,options);
    return report;
  });
  assert.ok(result.entry);
  assert.equal(result.entry.flagged,126);
  const short={...sample,id:"s2",name:"=2+2",events:399};
  const skipped=await qcBatchRow(short,async()=>{calls++;return report});
  assert.equal(skipped.error,"smart.smallSample");
  assert.equal(calls,1);
  assert.equal((await qcBatchRow(sample,async()=>({...report,sample_id:"s2"}))).error,"smart.diagnostic16");
  const csv=batchQcCsv([sample, short, sample],[result, skipped],false,e=>e);
  assert.match(csv,/"s1".*,425,299,126,/);
  assert.match(csv,/"s2","'=2\+2".*"smart.smallSample",399,,/);
  assert.match(csv,/"Pending",425,,/);
  assert.equal(csv.includes(report.preview_token),false);
});

test("NCF QC binds summary to source, SD, original channel order and defaults, portable records cannot navigate to an active well", () => {
  const raw=fixture().make();
  const { method,events,good,flagged,reasons,windows,rateWindows,options,channels,signals }=raw;
  const summary={ method,events,good,flagged,reasons,windows,rateWindows,options,channels,signals };
  const key="a".repeat(64),sha="1".repeat(64),sd="17";
  const plate={library:{key,sd,compute:true,revision:"d".repeat(32)},sha,samples:[{
    id:sd,events,name:"sample",well:"B2",sc:"44",spec:{plate:"5"},group:"Plate group",channels:channels.map(c=>c.name)
  }]} as Snapshot;
  const [target]=plateTargets(plate);
  assert.deepEqual(target.wellSource,{key,sha,sd});
  const source={id:key,sha,sample:sd};
  const row=verifiedWellEntry(target,{source,summary});
  assert.equal(row.sampleId,"ncf:"+sha+":sd:17");
  assert.equal(row.imported,true);
  const csv=batchQcCsv([target],[{entry:row}],false,e=>e);
  assert.ok(csv.includes('"sample","5","B2","Preview"'));
  assert.ok(csv.includes('"Plate group","17","44","sample"'));
  assert.ok(row.sampleName.includes("B2")&&row.sourceName.includes("SD 17"));
  assert.deepEqual(restoreQcHistory(saveQcHistory([row])),[row]);
  for(const patch of [{id:"other"},{sha:"other"},{sample:"2"}]){
    assert.throws(()=>verifiedWellEntry(target,{source:{...source,...patch},summary}));
  }
  for(const patch of [{events:426},{flagged:0},{windows:1},{signals:[]},
      {options:{...options,threshold:3}},{channels:[...channels].reverse()},
      {channels:channels.map(c=>({...c,range:-1}))},{reason_ranges:[[0,50,1]]}]){
    assert.throws(()=>verifiedWellEntry(target,{source,summary:{...summary,...patch}}));
  }
  assert.deepEqual(plateTargets({...plate,samples:[...plate.samples,...plate.samples]}),[]);
  assert.deepEqual(plateTargets({...plate,library:undefined}),[]);
});
