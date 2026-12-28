import assert from "node:assert/strict";
import test from "node:test";
import {
  instrumentCsv,
  instrumentCsvName,
  matchesDataName,
  instrumentHeader,
  instrumentQuery,
  instrumentSeries,
  instrumentStats,
  trendPrecision,
  trendEndpoints,
  mergeInstrumentRuns,
  readInstrumentCsv,
  type InstrumentReport,
} from "../src/instrument-qc.ts";

const structured = [
  "QC Test Report",
  "Testing Date:,3/12/2025 1:02:03 PM,Operator:,Sender",
  "Product Model:,Demo,Optical Configuration:,Red",
  "Instrument Serial Number: F1,QC Particles Lot ID:,L-01",
  "Laser,Parameter,Gain,CV,Linearity,MFI,Result",
  '488nm,FSC-H,-,2.3456%,N/A,"111,222",Pass',
  "488nm,B530-H,630,1.21%,0.9984,1.410042e6,Failed",
  "QC Particles Count:,10000",
  "Result: Failed",
  'QC Notes:,"line 1, ""reviewed""\nline 2"',
].join("\r\n");
const flat = [
  "Instrument Serial Number,Testing Date,QC Particles Lot ID,Laser,Parameter,Gain,CV (%),Linearity,MFI,Result,Operator,Overall Result",
  'F1,2025-03-11 07:54:21,L-01,488nm,FSC-H,,1.045,0.99997,222210,Pass,"A,B",Pass',
  "F2,2025-03-12,L-02,488nm,FSC-H,,2.73,0.9222,216330,Pass,A,",
  'F1,2025-03-11 07:54:21,L-01,405nm,FSC-H,,1.013,1,199118,Pass,"A,B",Pass',
].join("\n");
const parse = (s: string) => readInstrumentCsv(s, "input.csv");
const filter = { from: "", to: "", lot: "", serial: "", query: "" };

test("Instrument QC separates empty files, blank templates and malformed CSV", () => {
  for (const input of ["", "\uFEFF", " \r\n \t", '\uFEFF"", ,\r\n,,\r\n'])
    assert.throws(() => parse(input), { message: "empty" });
  for (const input of [
    instrumentHeader(),
    instrumentHeader().trim() + "\n,,,\n",
    instrumentCsv([]),
    "仪器序列号\t测试日期\t批号\t参数\tCV\tMFI\r\n",
    "Testing Date:,2025-03-12\nInstrument SN:,X\nLot ID:,L\nParameter,CV,MFI\nQC Notes:,test",
  ])
    assert.throws(() => parse(input), { message: "no-data" });
  assert.throws(() => parse(instrumentHeader() + '"unterminated'), { message: "invalid" });
  assert.throws(() => parse(instrumentHeader().replace('"MFI"', '"CV"')), { message: "columns" });
  assert.throws(() => parse(instrumentHeader().replace('"Gain"', '"CV"')), { message: "header" });
});

test("Instrument QC reports missing columns before suggesting data entry", () => {
  const labels = ["Testing Date", "Instrument SN", "Lot ID", "Parameter", "CV", "MFI"];
  const values = ["2025-03-12", "SYNTHETIC", "L", "X-A", "0", "0"];
  for (const i of labels.keys()) {
    const header = labels.filter((_, j) => i !== j).join(",");
    const row = values.filter((_, j) => i !== j).join(",");
    assert.throws(() => parse(header), { message: "columns" });
    assert.throws(() => parse(header + "\n" + row), { message: "columns" });
  }
  assert.throws(() => parse(structured.replace("Instrument Serial Number: F1,", "")), { message: "columns" });
  assert.throws(() => parse(labels.join(",") + "\n2025-03-12,SYNTHETIC,L"), { message: "header" });
});

test("Instrument QC accepts its filled template without inventing a gain or a verdict", () => {
  const header = instrumentHeader();
  const values: Record<string,string> = {
    "Testing Date":"2025-03-12", "Instrument Serial Number":"SYNTHETIC",
    "QC Particles Lot ID":"L", Parameter:"X-A", "CV (%)":"0", MFI:"42",
  };
  const row = header.trim().split(",").map(label => values[JSON.parse(label)] ?? "").join(",");
  const runs = parse(header + row + "\r\n");
  assert.equal(runs.length, 1);
  assert.equal(runs[0].result, "");
  assert.equal(runs[0].readings.length, 1);
  assert.equal(runs[0].readings[0].gain, null);
  assert.equal(runs[0].readings[0].cv, 0);
  assert.equal(runs[0].readings[0].mfi, 42);
  assert.deepEqual(parse(instrumentCsv(runs)), runs);
});

test("Instrument QC accepts metadata blocks and channel rows without synthesizing source results", () => {
  const [a] = parse("\uFEFF" + structured);
  assert.equal(a.serial, "F1");
  assert.equal(a.lot, "L-01");
  assert.equal(a.tested, "2025-03-12 13:02:03");
  assert.equal(a.particles, 10000);
  assert.equal(a.result, "Failed");
  assert.equal(a.readings[0].gain, null);
  assert.equal(a.readings[0].linearity, null);
  assert.equal(a.readings[0].cv, 2.3456);
  assert.equal(a.readings[0].mfi, 111222);
  assert.equal(a.readings[1].mfi, 1410042);
  assert.equal(a.notes, 'line 1, "reviewed"\nline 2');
  const [b, c] = parse(flat);
  assert.equal(b.readings.length, 2);
  assert.equal(b.operator, "A,B");
  assert.equal(c.readings[0].status, "Pass");
  assert.equal(c.result, "");
  assert.equal(c.review, "");
  assert.equal(c.particles, null);
});

test("Instrument QC reads Chinese TSV, extended metrics, unavailable fields and real zeros", () => {
  const [a] = parse(
    "仪器序列号\t测试日期\t质控微球批号\t参数\tCV\tMFI\tMFI 目标值\t目标差异\t电子噪声\t光学噪声\t结果\n" +
      "示例一\t2024-02-29 00:00\t批号一\tRed\t0％\t0\t45000\t-2.4%\t0.02\t0.031\t未知",
  );
  assert.equal(a.tested, "2024-02-29 00:00:00");
  assert.deepEqual(a.readings[0], {
    laser: "",
    channel: "Red",
    gain: null,
    cv: 0,
    mfi: 0,
    status: "未知",
    linearity: null,
    target: "45000",
    difference: "-2.4%",
    electronic: "0.02",
    optical: "0.031",
  });
  assert.deepEqual(parse(instrumentCsv([a])), [a]);
  const [b] = parse(structured.replace("2.3456%", "N/A").replace('"111,222"', ""));
  assert.equal(b.readings[0].cv, null);
  assert.equal(b.readings[0].mfi, null);
});

test("Instrument QC keeps data filename hints separate from report sources, including on re-import", () => {
  const [base] = parse(structured);
  assert.equal(base.dataFile, "");
  assert.equal(base.source, "input.csv");
  assert.ok(instrumentHeader().includes('"Data File"'));
  const withData = (name: string) => parse(structured.replace("QC Test Report", "QC Test Report\nQC Data File: " + name));
  const [row] = withData("C:\\test\\archive\\Run5.ncf");
  assert.equal(row.dataFile, "Run5.ncf");
  assert.equal(row.source, "input.csv");
  assert.deepEqual(instrumentQuery([row], { ...filter, query: "run5" }), [row]);
  assert.deepEqual(parse(instrumentCsv([row])), [row]);
  assert.ok(!instrumentCsv([row]).includes("archive"));
  assert.throws(() => mergeInstrumentRuns([row], withData("Run6.ncf")), /conflict/);
  assert.throws(() => withData("invalid/"), /header/);
  assert.throws(() => withData("hidden\u202e.fcs"));
  const [tsv] = parse(
    "仪器序列号\t测试日期\t质控微球批号\t参数\tCV\tMFI\t数据文件\t源文件\n" +
      "示例\t2024-02-29\t批号一\tRed\t0\t0\t/tmp/=red.fcs\treport.tsv",
  );
  assert.equal(tsv.source, "report.tsv");
  assert.equal(tsv.dataFile, "=red.fcs");
  assert.ok(instrumentCsv([tsv]).includes('"\u0027=red.fcs"'));
  assert.deepEqual(parse(instrumentCsv([tsv])), [tsv]);
  assert.equal(instrumentCsvName(row.tested), "250312_130203");
  assert.equal(instrumentCsvName(tsv.tested), "240229");
});

test("Instrument QC requires the declared filename and an explicit FCS or NCF selection", () => {
  assert.ok(matchesDataName("Run5.ncf", "run5.NCF"));
  assert.ok(matchesDataName("café.FCS", "cafe\u0301.fcs"));
  assert.ok(matchesDataName("", "local.fcs"));
  assert.ok(matchesDataName("", "local.ncf"));
  assert.ok(!matchesDataName("run5.ncf", "run5.fcs"));
  assert.ok(!matchesDataName("first.fcs", "second.fcs"));
  for (const name of ["", "input.csv", "run.fcs.exe", "data", "/tmp/data.fcs", "folder\\test.ncf", "\u202ehidden.fcs"])
    assert.ok(!matchesDataName("", name));
});

test("Instrument QC report identity protects duplicates, notes and differing measurements", () => {
  const saved = parse(structured);
  const renamed = readInstrumentCsv(structured, "other.csv");
  assert.deepEqual(mergeInstrumentRuns(saved, renamed), saved);
  for (const changed of [
    structured.replace("111,222", "111,333"),
    structured.replace("L-01", "OTHER"),
    structured.replace("Sender", "Another"),
    structured.replace("reviewed", "unchanged"),
  ])
    assert.throws(() => mergeInstrumentRuns(saved, [...parse(flat), ...parse(changed)]), /conflict/);
  assert.equal(saved.length, 1);
  assert.throws(() => parse(flat.replace("405nm", "488nm")), /conflict/);
  assert.throws(
    () => parse(flat.replace("405nm", "510nm").replace('199118,Pass,"A,B",', '199118,Pass,"C,D",')),
    /conflict/,
  );
});

test("Instrument QC rejects ambiguous, malformed and unrelated inputs", () => {
  for (const body of [
    "Sample,SmartQC,Percentage\nA,450,4",
    "QC Test Report",
    structured.replace("L-01", ""),
    structured.replace("F1", ""),
    structured.replace("MFI", "MFI,MFI"),
    structured.replace("111,222", "11,22"),
    structured.replace("2.3456%", "1.2.3%"),
    structured.replace("2.3456%", "-2%"),
    structured.replace("2.3456%", "1e-999"),
    structured.replace("2.3456%", "NaN"),
    structured.replace("1.410042e6", "1e777"),
    structured.replace("Sender", "A\u202e"),
    structured.replace("10000", "10000.2"),
    structured.replace("0.9984", "0.9984,5"),
    structured.replace("B530-H", 'B530-"H'),
    structured.replace("B530-H", ""),
    structured.replace("10000", "1.5"),
    structured.slice(0, -1),
    structured.replace("3/12/2025", "2/29/2025"),
    structured.replace("1:02:03 PM", "22:10 AM"),
    structured.replace("1:02:03 PM", "13:60:00"),
    structured.replace("1:02:03 PM", "25:00"),
    structured.replace("1:02:03 PM", "10:15:63"),
    structured.replace("1:02:03 PM", "10:15 UTC"),
    instrumentHeader(),
  ])
    assert.throws(() => parse(body));
});

test("Instrument QC export is formula safe and round trips unrounded readings and notes", () => {
  const rows = parse(structured);
  rows[0].operator = "=malicious";
  rows[0].source = "'=file";
  rows[0].notes = "+test";
  rows[0].review = "@review\nline 2";
  rows[0].readings[0].difference = "-16.47%";
  const data = instrumentCsv(rows);
  for (const cell of ["'=malicious", "''=file", "'+test", "'@review", "'-16.47%"])
    assert.ok(data.includes('"' + cell));
  assert.ok(data.includes("2.3456"));
  assert.deepEqual(parse(data), rows);
  assert.deepEqual(parse(instrumentCsv(parse(data))), rows);
  const expanded = { ...rows[0], notes: "中".repeat(2048), readings: Array(220).fill(rows[0].readings[0]) };
  assert.throws(() => instrumentCsv([expanded, expanded, expanded, expanded]), /size/);
});

test("Instrument QC local calendar filters include both endpoints and order latest first", () => {
  const [a, b, c] = mergeInstrumentRuns(parse(structured), parse(flat));
  assert.equal(a.tested, "2025-03-12 13:02:03");
  assert.equal(c.tested, "2025-03-11 07:54:21");
  const range = { ...filter, from: "2025-03-12", to: "2025-03-12" };
  assert.deepEqual(instrumentQuery([a, b, c], range), [a, b]);
  assert.deepEqual(instrumentQuery([a, b, c], { ...range, lot: "L-01", serial: "F1" }), [a]);
  assert.deepEqual(instrumentQuery([a, b, c], { ...filter, query: "a,b" }), [c]);
  assert.deepEqual(instrumentQuery([a, b, c], { ...range, from: "2025-03-14" }), []);
});

test("Instrument QC trends never mix serial, lot, model or configuration and mark channel and gain gaps", () => {
  const [a] = parse(structured);
  const report = (i: number, other: Partial<InstrumentReport>) => ({
    ...a,
    tested: "2025-03-1" + i,
    ...other,
  });
  const filtered = [
    a,
    report(1, { lot: "L-99" }),
    report(2, { serial: "F2" }),
    report(3, { model: "A" }),
    report(4, { optics: "B" }),
    report(5, { readings: a.readings.slice(1) }),
    report(6, { readings: [{ ...a.readings[0], laser: "red" }] }),
    report(7, { readings: [{ ...a.readings[0], gain: 650 }] }),
    report(8, { readings: [{ ...a.readings[0], cv: 2.1 }] }),
  ];
  const series = instrumentSeries(filtered, a, a.readings[0]);
  assert.equal(series.length, 5);
  assert.deepEqual(
    series.map((p) => p.item?.cv),
    [2.3456, undefined, undefined, undefined, 2.1],
  );
  assert.deepEqual(instrumentStats([undefined, null]), { n: 0, mean: null, sd: null });
  assert.deepEqual(instrumentStats([3]), { n: 1, mean: 3, sd: null });
  assert.deepEqual(instrumentStats([0, 1, undefined, null, 2]), { n: 3, mean: 1, sd: 1 });
  assert.deepEqual(instrumentStats([3, 3, 3]), { n: 3, mean: 3, sd: 0 });
  assert.deepEqual(instrumentStats([0.1, 0.1, 0.1]), { n: 3, mean: 0.1, sd: 0 });
});

test("Completed instrument messages stay separate from results, original and review notes", () => {
  const [a] = parse(structured + '\nMessage:,"+imported, detail\nsecond line"');
  assert.equal(a.message, "+imported, detail\nsecond line");
  assert.equal(a.result, "Failed");
  assert.equal(a.review, "");
  assert.equal(a.notes, 'line 1, "reviewed"\nline 2');
  const other = parse(flat);
  assert.equal(other[0].message, undefined);
  assert.ok(!instrumentCsv(other).includes('"Message"'));
  const mixed = [a, ...other];
  assert.ok(instrumentCsv(mixed).includes(`"'+imported, detail`));
  assert.deepEqual(parse(instrumentCsv(mixed)), mixed);
  assert.deepEqual(instrumentQuery(mixed, { ...filter, query: "SECOND LINE" }), [a]);
  assert.throws(() => mergeInstrumentRuns([a], [{ ...a, message: "Different" }]), /conflict/);
  const tsv = "仪器序列号\t测试日期\t批号\t参数\tCV\tMFI\t消息\n示例\t2024-02-29\t批号一\tRed\t0\t0\t";
  const [b] = parse(tsv + "原始消息");
  assert.equal(b.message, "原始消息");
  assert.equal(b.result, "");
  assert.equal(b.notes, "");
  assert.deepEqual(parse(instrumentCsv([b])), [b]);
  for (const body of [
    tsv + "长".repeat(2049), tsv + "A\u202e", tsv.replace("消息", "其他") + "x",
    tsv.replace("批号\t", "消息\t") + "x", tsv.replace("批号一", "") + "x",
    structured + "\nMessage:,one\nMessage:,two",
  ]) assert.throws(() => parse(body));
});

test("Trend labels distinguish nearby values and preserve reported calendar precision", () => {
  assert.equal(trendPrecision([1.020011, 1.020012, 1.020013, 1.020012, undefined, null]), 6);
  assert.equal(trendPrecision([200.252841, 200.252842, 200.252843]), 6);
  assert.equal(trendPrecision([1, null, 1, 1]), 2);
  assert.equal(trendPrecision([1, 2, 3], 3), 3);
  assert.deepEqual(trendEndpoints("2025-01-01 08:51:02", "2025-01-01 14:43:58"), ["08:51:02", "14:43:58"]);
  assert.deepEqual(trendEndpoints("2025-01-01", "2025-01-01 14:43:58"), ["2025-01-01", "14:43:58"]);
  assert.deepEqual(trendEndpoints("2025-01-01", "2025-01-02 08:00:01"), ["2025-01-01", "2025-01-02"]);
});
