import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { subsetEvents } from "../src/event-subset.ts";
import { checkMergeTimeline, mergeSourceId, mergeSources, mergeHistoryError, mergeFcs, planMerge, readMergeInfo, readMergeHistory } from "../src/fcs-merge.ts";
import { ENGINE_VERSION as hash } from "../src/engine-version.ts";
const core = await import("../public/wasm/" + hash + "/flow_core.js");
await core.default({
  module_or_path: readFileSync(new URL("../public/wasm/" + hash + "/flow_core_bg.wasm", import.meta.url)),
});
function fixture(index = 1, options = {}, times = [5, 6, 10], events = times.length) {
  const tags = {
    $MODE: "L",
    PrivateCaseSensitive: "preserved",
    $NEXTDATA: "0",
    $CYT: "Synthetic instrument",
    $CYTSN: "X789",
    OPTICAL_CONFIGURATION: "Laser A, B; detector configuration v1",
    ABSOLUTE_COUNT_MODE: "off",
    $PAR: "2",
    $DATATYPE: "F",
    $BYTEORD: "1,2,3,4",
    $TOT: String(events),
    $DATE: "08-DEC-2026",
    $BTIM: "10:0" + index + ":00",
    $TIMESTEP: "0.01",
    $FIL: "original-" + index + ".fcs",
    $SRC: "Specimen " + index,
    $P1N: "FSC-A",
    $P1B: "32",
    $P1E: "0,0",
    $P1V: "100",
    $P1R: "65536",
    $P2N: "Time",
    $P2B: "32",
    $P2E: "0,0",
    $P2R: "65536",
    ...options,
  };
  const text = Buffer.from(
    "|" +
      Object.entries(tags)
        .filter(([k, v]) => v !== undefined)
        .flat()
        .join("|") +
      "|",
  );
  const begin = text.length + 58,
    end = begin + events * 8 - 1;
  const header = Buffer.from(
    "FCS3.1    " + [58, begin - 1, begin, end, 0, 0].map((n) => String(n).padStart(8)).join(""),
  );
  const data = Buffer.alloc(times.length * 8);
  for (let i = 0; i < times.length; i++) {
    const write = tags.$DATATYPE === "I" ? "writeUInt32" : "writeFloat";
    const order = tags.$BYTEORD === "1,2,3,4" ? "LE" : "BE";
    data[write + order](index * 100 + i, 8 * i);
    data[write + order](times[i], 8 * i + 4);
  }
  const file = new File([header, text, data], index + ".fcs");
  if (events !== times.length)
    return { name: file.name, size: end + 1, slice: (a, b) => file.slice(a, b) };
  return file;
}
const one = fixture(1),
  two = fixture(2, {}, [40, 41, 44]);
function read(file) {
  return file.arrayBuffer().then((v) => new Uint8Array(v));
}
test("Strict chronological merge, 30 seconds, byte preservation, WASM atomic append, provenance", async () => {
  const before = await read(two);
  const p = await planMerge([two, one]);
  assert.equal(p.parts[0].file, one);
  assert.equal(p.events, 6);
  const merged = await mergeFcs(p, "Combined.fcs");
  const info = await readMergeInfo(merged.file);
  assert.deepEqual(
    info.inputs.map((v) => [v.file, v.start, v.end]),
    [
      ["1.fcs", 1, 3],
      ["2.fcs", 4, 6],
    ],
  );
  const engine = new core.Analyzer();
  engine.stage_fcs("original.fcs", await read(one));
  engine.finish_fcs();
  const backup = JSON.parse(engine.export_project()).session.samples[0];
  engine.stage_fcs("Combined.fcs", await read(merged.file));
  const view = JSON.parse(engine.finish_fcs());
  assert.equal(view.samples.length, 2);
  assert.equal(view.samples[1].events, 6);
  assert.equal(view.samples[1].name, "Combined.fcs");
  const samples = JSON.parse(engine.export_project()).session.samples;
  assert.deepEqual(samples[0], backup);
  const { column_bits, metadata } = samples[1].original;
  const floats = column_bits.map((c) => Array.from(new Float32Array(Uint32Array.from(c).buffer)));
  assert.deepEqual(floats[0], [100, 101, 102, 200, 201, 202]);
  assert.deepEqual(floats[1], [5, 6, 10, 3010, 3011, 3014]);
  assert.equal((floats[1][3] - floats[1][2]) * Number(metadata.$TIMESTEP), 30);
  assert.equal(metadata.PrivateCaseSensitive, "preserved");
  assert.equal(metadata.$SRC, undefined);
  assert.equal(metadata.$BTIM, undefined);
  assert.equal(metadata.$FIL, "Combined.fcs");
  assert.deepEqual(JSON.parse(metadata.FLOWFORGE_MERGE_INFO), info);
  assert.deepEqual(await read(two), before);
  await assert.rejects(() => planMerge([one, merged.file]), /previously merged/);
  engine.free();
});
test("Strict optical, serial, mode, temporal, type and channel checks", async () => {
  for (const [field, v] of [
    ["$CYT", "Different"],
    ["$CYTSN", "X787"],
    ["$CYTSN", "Unknown"],
    ["$CYTSN", undefined],
    ["OPTICAL_CONFIGURATION", "different optics"],
    ["OPTICAL_CONFIGURATION", undefined],
    ["ABSOLUTE_COUNT_MODE", undefined],
    ["ABSOLUTE_COUNT_MODE", "unknown"],
    ["ABSOLUTE_COUNT_MODE", "on"],
    ["$TIMESTEP", "0.5"],
    ["$P1V", "50"],
    ["$P1B", "16"],
    ["$P1N", "FSC-H"],
    ["$P1R", "998"],
    ["$P2N", "SSC-H"],
    ["$P2E", "3,1"],
    ["$BTIM", "10:01:00"],
    ["$BTIM", "25:00:00"],
    ["$DATE", "31-FEB-2026"],
    ["$DATE", undefined],
    ["$MODE", "C"],
    ["$NEXTDATA", "9"],
  ]) {
    await assert.rejects(() => planMerge([one, fixture(2, { [field]: v })]), Error, field);
  }
  const detectorOnly = { OPTICAL_CONFIGURATION: undefined, "#NCFLConfig": "BL1\nFITC\nAH" };
  await assert.rejects(
    () => planMerge([fixture(1, detectorOnly), fixture(2, detectorOnly)]),
    /OPTICAL_CONFIGURATION/,
  );
  await assert.rejects(() => planMerge([one]), /two/);
  await assert.rejects(
    () => planMerge([fixture(1, {}, [], 5000000), fixture(2, {}, [], 5000000)]),
    /10 million/,
  );
});
test("Reject decreasing and nonfinite Time and unrepresentable tick spacing", async () => {
  for (const times of [
    [2, 0],
    [1, Infinity],
    [NaN, 3],
  ]) {
    const p = await planMerge([one, fixture(2, {}, times)]);
    await assert.rejects(() => mergeFcs(p, "bad.fcs"), /Time/);
  }
  const large = { $DATATYPE: "I", $P2R: "4294967296" };
  const rounded = await planMerge([fixture(1, large, [16777216, 16777217]), fixture(2, large)]);
  await assert.rejects(() => mergeFcs(rounded, "float32-conflict.fcs"), /Time/);
  const opts = { $DATATYPE: "I", $TIMESTEP: "0.07" };
  const p = await planMerge([fixture(1, opts), fixture(2, opts)]);
  await assert.rejects(() => mergeFcs(p, "bad.fcs"), /Time/);
});
test("Absolute-count mode requires volume, sums volumes, and supports big-endian integer DATA", async () => {
  const opts = { $DATATYPE: "I", $BYTEORD: "4,3,2,1", ABSOLUTE_COUNT_MODE: "on", $VOL: "900" };
  const plan = await planMerge([fixture(1, opts), fixture(2, { ...opts, $VOL: "1500" })]);
  const out = await mergeFcs(plan, "abs.fcs");
  assert.deepEqual(await readMergeInfo(out.file), JSON.parse(JSON.stringify(out.info)));
  const engine = new core.Analyzer();
  const view = JSON.parse(engine.import_fcs(out.file.name, await read(out.file)));
  assert.equal(view.samples[0].events, 6);
  const original = JSON.parse(engine.export_project()).session.samples[0].original;
  assert.equal(original.metadata.$VOL, "2400");
  assert.deepEqual(
    [...new Float32Array(Uint32Array.from(original.column_bits[1]).buffer)],
    [5, 6, 10, 3010, 3011, 3015],
  );
  engine.free();
});

test("identical placeholder acquisition identifiers do not demonstrate compatibility", async () => {
  for (const [key, value] of [
    ["$CYTSN", "Unavailable"],
    ["$CYT", "000000000000"],
    ["OPTICAL_CONFIGURATION", "Not recorded"],
  ]) {
    await assert.rejects(
      () => planMerge([fixture(1, { [key]: value }), fixture(2, { [key]: value })]),
      /unsupported field/,
    );
  }
});
test("standalone downloads remain possible when a project could not retain the full source history", async () => {
  const source = fixture(1);
  const tagged = new File([source], "[run-01]day1.fcs");
  const merged = await mergeFcs(await planMerge([tagged, fixture(2)]), "merged.fcs");
  assert.equal((await readMergeInfo(merged.file)).inputs[0].file, tagged.name);
  assert.match(mergeHistoryError(merged.info), /Download only/);
  const info = (await mergeFcs(await planMerge([source, fixture(2)]), "merged.fcs")).info;
  assert.equal(mergeHistoryError(info), "");
  assert.ok(mergeHistoryError({ ...info, inputs: Array(4097).fill(info.inputs[0]) }));
  assert.ok(
    mergeHistoryError({
      ...info,
      inputs: Array(3400).fill({ ...info.inputs[0], sample: "文".repeat(135) }),
    }),
  );
});

test("source preview and standalone history agree on sorted inputs and the 30 second transition", async () => {
  const plan = await planMerge([two, one]);
  const preview = mergeSources(plan);
  const { file, info } = await mergeFcs(plan, "Merged.fcs");
  assert.deepEqual(preview, info.inputs.map(({ offsetTicks, ...part }) => part));
  assert.deepEqual(await readMergeInfo(new File([file], "Renamed.fcs")), JSON.parse(JSON.stringify(info)));
  const bytes = Buffer.from(await file.arrayBuffer());
  const invalid = (b) => assert.rejects(() => readMergeInfo(new File([b], "Merged.fcs")));
  for (const [from, to] of [
    ['"serial":"X789"', '"serial":"Z789"'],
    ['"instrument":"Synthetic', '"instrument":"Different'],
    ['"step":0.01', '"step":0.02'],
    ['"time":"10:01:00"', '"time":"10:03:00"'],
    ['"time":"10:01:00"', '"time":"10:02:00"'],
    ['"time":"10:01:00"', '"time":"25:01:00"'],
    ['"start":4', '"start":3'],
    ["ABSOLUTE_COUNT_MODE|off", "ABSOLUTE_COUNT_MODE|1  "],
  ]) {
    const b = Buffer.from(bytes);
    const pos = b.indexOf(from);
    assert.ok(pos > 0, from);
    assert.equal(from.length, to.length);
    b.write(to, pos);
    await invalid(b);
  }
  await invalid(bytes.subarray(0, -1));
  const badTime = Buffer.from(bytes);
  badTime.writeFloatLE(3009, badTime.length - 20);
  await invalid(badTime);
  assert.deepEqual(await readMergeInfo(file), JSON.parse(JSON.stringify(info)));
});

test("CytoGlint alias and subset exports retain source records without certifying missing boundaries", async () => {
  const sources = [1, 2, 3].map((n) => fixture(n, { $P2S: "Elapsed" }, [0, 1, 2]));
  const { file } = await mergeFcs(await planMerge(sources), "Combined.fcs");
  const engine = new core.Analyzer();
  try {
    const sample_id = JSON.parse(engine.import_fcs(file.name, await read(file))).samples[0].id;
    const initial = JSON.parse(engine.export_project());
    const exported = (expected_count, aliases = false, format = "fcs31") =>
      new File([engine.export_event_selection(JSON.stringify({
        sample_id, gate_id: null, expected_count, raw: true, format, range: "default", aliases,
      }))], "re-export.fcs");
    for (const format of ["fcs30", "fcs31"]) {
      for (const aliases of [true, false]) {
        const out = exported(9, aliases, format);
        const record = await readMergeHistory(out);
        assert.equal(record.gapVerified, true);
        assert.equal(record.info.inputs.length, 3);
        await assert.rejects(() => planMerge([out, one]), /previously merged/);
      }
    }
    for (const [x_min, x_max, retained, inputs, verified] of [
      [101.5, 102.5, 8, 3, false], // missing boundary event
      [99.5, 102.5, 6, 2, false], // missing first acquisition
      [100.5, 101.5, 8, 3, true], // both observed gaps still intact
    ]) {
      const doc = structuredClone(initial);
      const sample = doc.session.samples[0];
      sample.gates = [{
        id: "g", name: "G", parent_id: null, owner_plot_id: sample.plots[0].id, dynamic_axes: false,
        x: 0, y: 1, x_transform: { type: "linear" }, y_transform: { type: "linear" },
        shape: { type: "rectangle", x_min, x_max, y_min: -1, y_max: 10000 },
      }];
      const count = JSON.parse(engine.import_project(JSON.stringify(doc))).samples[0].gates[0].count;
      const draft = JSON.parse(engine.export_project());
      subsetEvents(engine, draft, {sample_id, gate_id:"g", mode:"inside", count, events:9});
      engine.import_project(JSON.stringify(draft));
      const rows = JSON.parse(engine.dispatch("sample_details", JSON.stringify({sample_ids:[sample_id]})))[0].merge_sources;
      const record = await readMergeHistory(exported(retained, true));
      assert.equal(record.gapVerified, verified);
      assert.equal(record.info.inputs.length, inputs);
      assert.deepEqual(record.info.inputs.map(r => [r.file, r.start, r.end]), rows.map(r => [r.file, r.start, r.end]));
    }
  } finally {
    engine.free();
  }
});
test("Time labels are not accepted as a substitute for Time when selecting sources to merge", async () => {
  const options = { $P2N: "Elapsed", $P2S: "Time" };
  await assert.rejects(() => planMerge([fixture(1, options), fixture(2, options)]), /Time/);
});

test("preview checks every event, permits ties, applies the verified tick duration and supports cancellation", async () => {
  const source = fixture(2, { $TIMESTEP: "0.25" }, [40, 40, 42]);
  const before = await read(source);
  const a = fixture(1, { $TIMESTEP: "0.25" });
  const plan = await planMerge([source, a]);
  const preview = await checkMergeTimeline(plan);
  assert.deepEqual(preview.timeline, [
    { firstTick: 5, lastTick: 10, originalFirst: 5, originalLast: 10, offsetTicks: 0 },
    { firstTick: 130, lastTick: 132, originalFirst: 40, originalLast: 42, offsetTicks: 90 },
  ]);
  const { file } = await mergeFcs(preview, "preview.fcs");
  const data = await read(file);
  const view = new DataView(data.buffer);
  assert.deepEqual(Array.from({ length: 6 }, (_, i) => view.getFloat32(data.length - 44 + 8 * i, true)), [5, 6, 10, 130, 130, 132]);
  assert.deepEqual(await read(source), before);
  await assert.rejects(checkMergeTimeline(plan, undefined, AbortSignal.abort()), { name: "AbortError" });
  const invalid = await planMerge([one, fixture(2, {}, [1, 5, 2, 8])]);
  await assert.rejects(checkMergeTimeline(invalid), /2.fcs · Event 3 .*Time decreased/);
  await assert.rejects(mergeFcs(invalid, "invalid.fcs"), /2.fcs · Event 3 .*Time decreased/);
});

test("historical source IDs are optional, constrained to generated workspace identifiers and retained in v1", async () => {
  const plan = await planMerge([one, two]);
  for (const v of ["s01", "s0", undefined, {}, 1, "s12345678901234567", "s1/name"])
    assert.equal(mergeSourceId(v), undefined);
  assert.equal(mergeSourceId("s1234567890123456"), "s1234567890123456");
  assert.deepEqual((await readMergeInfo((await mergeFcs(plan,"legacy.fcs")).file)).inputs.map(i=>i.sourceIdAtMerge), [undefined, undefined]);
  plan.parts[0].sampleId = "s11";
  plan.parts[1].sampleId = "s3";
  const merged = await mergeFcs(plan, "new.fcs");
  assert.deepEqual((await readMergeInfo(merged.file)).inputs.map(i=>i.sourceIdAtMerge), ["s11", "s3"]);
});

test("the first event in the next 4 MiB slice is compared with the last one in the previous slice", async () => {
  const times = new Array((4 * 1024 * 1024) / 8).fill(5);
  times.push(4, 6);
  const plan = await planMerge([fixture(1, {}, times), two]);
  await assert.rejects(checkMergeTimeline(plan), /1.fcs · Event 524289 .*Time decreased/);
});
