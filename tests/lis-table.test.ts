import test from "node:test";
import assert from "node:assert/strict";
import { lisDefaults, lisTable, lisTemplate } from "../src/lis-table.ts";
import { savedSource, type BatchSource } from "../src/batch-data.ts";
import { columnPrefs } from "../src/batch-grid.ts";
import { saveBatchTemplate } from "../src/batch-template.ts";
import { saveSettings, type TableSettings } from "../src/batch-settings.ts";
import { fieldId } from "../src/batch-statistics.ts";
import type { Snapshot } from "../src/ncf-data";

const en = (s: string) => s;
const zh = (_: string, s: string) => s;
const make = (n = 3): BatchSource => ({
  id: "workspace",
  saved: false,
  samples: Array.from({ length: n }, (_, i) => ({
    id: "s" + i,
    name: "Test " + i,
    well: "B" + (i + 1),
    events: 100 + i,
    group: "Test",
    specimenId: "A",
    plate: "Plate A",
    time: "",
    channelLabels: new Map([["FL1", "Marker"]]),
    populations: ["", "Gate"].map((name, j) => ({
      id: j ? "g" : "",
      name,
      parentId: null,
      reason: null,
      count: j ? 10 + i : 100 + i,
      measurements: [{ parameter: "FL1", plot: "", axis: "", mean: i === 0 ? -0.12345678901234 : i === 1 ? null : 0 }],
    })),
  })),
});
const base: TableSettings = {
  type: "table", mode: "rows", metric: "count", only: false, excluded: [],
  shown: ["sample", "count", "percentParent"], gate: "#Gate", query: "", plate: "",
};

test("LIS keeps every selected row across pages with source, aliases, order and full precision", () => {
  const source = make(325);
  const s: TableSettings = {
    ...base, query: "test", plate: "Plate A",
    shown: ["count", "sample", "percentParent"],
    aliases: [{ id: "count", name: "N" }],
    removed: [JSON.stringify(["s0","g"])], excluded: [JSON.stringify(["s3","g"])],
    sort: { id: "count", dir: -1 },
  };
  const { result, preview } = lisTable(source, s, "My view", en, 2);
  assert.equal(result.rows, 323);
  assert.equal(result.columns, 4);
  assert.equal(result.name, "My view");
  assert.equal(result.sampleIds.length, 323);
  assert.ok(result.sampleIds.every((id) => id !== "s0" && id !== "s3"));
  assert.equal(preview.length, 3);
  const lines = result.csv.trimEnd().split("\r\n");
  assert.equal(lines.length, 324);
  assert.equal(lines[0], '"Source","N","Sample","Parent %"');
  assert.equal(lines[1], '"workspace",334,"Test 324",' + (33400 / 424));
  assert.equal(lines.at(-1), '"workspace",11,"Test 1",' + (1100 / 101));
  assert.ok(!lines[1].endsWith(preview[0][3]));
});

test("LIS protects headers and names against spreadsheet formulas and keeps quoted UTF-8 cells intact", () => {
  const source = make();
  source.samples[0].name = ' \u200b＋SUM(1,2)';
  source.samples[1].name = '\t@danger';
  source.samples[2].name = '管"A",\n中文';
  const { result } = lisTable(source, {
    ...base, aliases: [{ id: "count", name: "=标题" }], shown: ["sample","count"],
  }, "中文", zh, 2);
  assert.equal(result.csv,
    '"数据来源","样本","\'=标题"\r\n' +
    '"workspace","\' \u200b＋SUM(1,2)",10\r\n' +
    '"workspace","\'\t@danger",11\r\n' +
    '"workspace","管""A"",\n中文",12\r\n');
});

test("LIS distinguishes negative measurements, empty cells and zeros, with formula and summary rows", () => {
  const source = make();
  const { result } = lisTable(source, {
    ...base, mode: "channels", shown: ["sample", "mean", "formula1"], summary: true,
    formulas: [{ id: "formula1", name: "Double", expression: "[mean]*2", decimals: 1, grouping: false, format: "number" }],
  }, "Channels", en, 1);
  const lines = result.csv.split("\r\n");
  assert.equal(lines[1], '"workspace","Test 0",-0.12345678901234,-0.24691357802468');
  assert.equal(lines[2], '"workspace","Test 1",,');
  assert.equal(lines[3], '"workspace","Test 2",0,0');
  assert.equal(lines[4], '"Selected rows · Valid N",,2,2');
  assert.equal(result.rows, 9);
  assert.equal(result.columns, 4);
});

test("LIS specimen and repeated population rows use all selected owners exactly once", () => {
  const source = make();
  source.samples[2].specimenId = "B";
  const specimen: TableSettings = {
    ...base, mode: "specimens", shown: ["group", "members", "events"], gate: "",
    excluded: [JSON.stringify(["specimen", "B"])],
  };
  const { result } = lisTable(source, specimen, "", en, 2);
  assert.deepEqual(result.sampleIds, ["s0", "s1"]);
  assert.equal(result.rows, 1);
  assert.ok(result.csv.includes('"workspace","Test",2,100.5'));
  const all = lisTable(source, { ...base, gate: "" }, "", en, 2).result;
  assert.equal(all.rows, 6);
  assert.deepEqual(all.sampleIds, ["s0", "s1", "s2"]);
});

test("LIS NCF saved fields keep their original source and cannot select live report plots", () => {
  const source = savedSource({
    sha: "a".repeat(64), name: "Example.ncf",
    samples: [{
      id: "s0", name: "Saved", events: 1000, group: "group", well: "B2", time: "", spec: { plate: "A" },
      plots: [], gates: [{ id: 4, name: "Gate", parentId: null, stat: { total: 1000, inGate: 700, expired: true } }],
    }],
  } as unknown as Snapshot);
  const { result } = lisTable(source, { ...base, shown: ["sample", "count", "reason"] }, "Saved", en, 2);
  assert.deepEqual(result.sampleIds, []);
  assert.equal(result.saved, true);
  assert.ok(result.csv.endsWith('"' + source.id + '","Saved",,"Stale result"\r\n'));
  assert.throws(() => lisTemplate(saveSettings(make(), base), source, en));
  assert.throws(() => lisTemplate(saveBatchTemplate(make(), base, en), source, en));
});

test("LIS default tables prefer the open experiment's column names and visibility", () => {
  const source = make(), session = {};
  const configured = { sample: { name: "Configured" }, id: { visible: false } };
  const defaults = lisDefaults(source, "samples", session, configured, en);
  assert.deepEqual(defaults.aliases, [{ id: "sample", name: "Configured" }]);
  assert.ok(!defaults.shown.includes("id"));
  columnPrefs(session, source, "samples").save([{ id: "id", name: "My ID" }], ["id"]);
  const next = lisDefaults(source, "samples", session, configured, en);
  assert.deepEqual(next.shown, ["id", "events"]);
  assert.deepEqual(next.aliases, [{ id: "id", name: "My ID" }]);
  assert.deepEqual(lisDefaults(source, "samples", {}, configured, en), defaults);
});

test("project numbering never shifts default LIS columns and explicit layouts can include both numbers", () => {
  const source = make();
  for (const l of [en, zh]) {
    const reference = make();
    source.samples.forEach((s,i) => {
      s.projectSpecimenNo = "007-B";
      s.metadata = {specimenNo: "raw-" + i};
      reference.samples[i].metadata = s.metadata;
    });
    for (const mode of ["samples","rows","gates"] as const) {
      const defaults = lisDefaults(source,mode,{},undefined,l);
      const before = lisDefaults(reference,mode,{},undefined,l);
      assert.deepEqual(defaults, before);
      assert.ok(!defaults.shown.includes("projectSpecimenNo"));
      if (mode === "samples") assert.equal(defaults.shown[4],"events");
      assert.equal(lisTable(source,defaults,"Built-in",l,2).result.csv,
                   lisTable(reference,before,"Built-in",l,2).result.csv);
    }
    const prefs = {projectSpecimenNo:{visible:true}};
    const chosen = lisDefaults(source,"samples",{},prefs,l);
    const csv = lisTable(source,chosen,"Configured",l,2).result.csv;
    assert.ok(chosen.shown.includes("projectSpecimenNo") && chosen.shown.includes("specimenNo"));
    assert.ok(csv.includes("007-B") && csv.includes("raw-0"));
    const session = {};
    columnPrefs(session, source, "samples").save([],["sample","projectSpecimenNo"]);
    assert.deepEqual(lisDefaults(source,"samples",session,undefined,l).shown,["sample","projectSpecimenNo","events"]);
    columnPrefs(session, source, "samples").save([],["sample"]);
    assert.deepEqual(lisDefaults(source,"samples",session,prefs,l).shown,["sample","events"]);
  }
});

test("LIS portable bindings require the target plate, channel and gate identities", () => {
  const field = { metric: "mean" as const, parameter: "FL1", gate: "Gate" };
  const settings = { ...base, mode: "samples" as const, gate: "", fields: [field], plate: "Plate A", shown: ["sample", fieldId(field)] };
  const template = saveBatchTemplate(make(), settings, en);
  const target = make();
  assert.equal(lisTemplate(template, target, en).settings?.plate, "Plate A");
  target.samples[0].plate = "Plate B";
  assert.equal(lisTemplate(template, target, en).settings, undefined);
  const s = lisTemplate(template, target, en, undefined, "Plate B").settings!;
  assert.deepEqual(lisTable(target, s, "portable", en, 2).result.sampleIds, ["s0"]);
  target.samples[0].channelLabels!.set("FL1", "Changed");
  assert.throws(() => lisTemplate(template, target, en, undefined, "Plate B"), /channel or marker/);
  assert.throws(() => lisTemplate(saveSettings(make(), settings), target, en));
});

test("LIS cannot silently replace absent rows, duplicate IDs or unbound fields", () => {
  const source = make();
  assert.throws(() => lisTable(source, { ...base, shown: ["bad"] }, "", en, 2));
  assert.throws(() => lisTable(source, { ...base, query: "missing" }, "", en, 2));
  assert.throws(() => lisTable(source, { ...base, aliases: [{ id: "sample", name: "Source" }] }, "", en, 2));
  assert.throws(() => lisTemplate("{}", source, en));
  source.samples[1].id = source.samples[0].id;
  assert.throws(() => lisTable(source, base, "", en, 2));
});
