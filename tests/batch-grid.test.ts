import { fitPlotMime, markFitPlot } from "../src/batch-fit-plot-drag.ts";
import { rowScopes, liveRowFilters, gateRowGroups } from "../src/batch-row-scopes.ts";
import type { FitView } from "../src/fit-views";
import { batchEdge, batchPageSize, navigateBatch, type BatchCursor } from "../src/batch-navigation.ts";
import { tableFieldEdit } from "../src/batch-table-edit.ts";
import { tableDropItem, acceptsTableDrop } from "../src/batch-table-drop.ts";
import { startHeatGateDrag, endHeatGateDrag } from "../src/batch-heat.ts";
import { reference, type Formula } from "../src/batch-formula.ts";
import { cleanTableDefaults, commonColumns, tableDefaults } from "../src/table-defaults.ts";
import { localViews } from "../src/batch-views.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  columnPrefs,
  selectRange,
  moveGridColumns,
  gridColumnOrder,
  gridText,
  sourceItems,
  readDrop,
  matchingRows,
  includeNamedFits,
  nextField,
  fieldCombinations,
} from "../src/batch-grid.ts";
import { tableData, type BatchSource, type BatchSample } from "../src/batch-data.ts";
import { loadSettings, saveSettings, type TableSettings } from "../src/batch-settings.ts";
import { fieldId, fieldAdditionKey, type ChannelField } from "../src/batch-statistics.ts";
import { copyIncludesHeaders, isStatisticsCopy, statisticsCopyHint } from "../src/statistics-copy.ts";

const l = (s: string) => s;
const sample = (id: string): BatchSample => ({
  id,
  name: id === "s1" ? "=A1" : "Other",
  group: "Case",
  specimenId: "case",
  well: "",
  plate: "",
  time: "",
  events: 3,
  populations: [
    { id: "", name: "", parentId: null, reason: null, count: 3, measurements: [] },
    { id: "g" + id, name: "P1", parentId: null, reason: null, count: 1, measurements: [] },
  ],
});
const source: BatchSource = {
  id: "workspace",
  saved: false,
  samples: [sample("s1"), sample("s2"), sample("s3")],
};
const field: ChannelField = { gate: "P1", parameter: "", metric: "parent" };
const setting: TableSettings = {
  type: "table",
  mode: "samples",
  autoAdd: false,
  removed: ["s2"],
  metric: "count",
  shown: ["sample", "copy1", fieldId(field)],
  fields: [field],
  copies: [{ of: "events", id: "copy1" }],
  excluded: [],
  plate: "",
  query: "",
  gate: "",
  only: false,
};

test("Statistics copy follows the preference, supports one-off overrides and ignores unrelated keys", () => {
  const click = { ctrlKey: false, metaKey: false, shiftKey: false };
  const key = { ...click, key: "c", altKey: false };
  const shift = { ...key, shiftKey: true, key: "C" };
  assert.ok(isStatisticsCopy(shift));
  assert.equal(isStatisticsCopy(key), false);
  assert.equal(isStatisticsCopy({ ...shift, altKey: true }), false);
  assert.equal(isStatisticsCopy({ ...shift, key: "a" }), false);
  for (const headers of [true, false]) {
    assert.equal(copyIncludesHeaders(headers, click), headers);
    assert.equal(copyIncludesHeaders(headers, { ...click, shiftKey: true }), !headers);
    assert.equal(copyIncludesHeaders(headers, shift), !headers);
    for (const modifier of ["ctrlKey", "metaKey"]) {
      const primary = { ...key, [modifier]: true };
      assert.ok(isStatisticsCopy(primary));
      assert.equal(copyIncludesHeaders(headers, primary), headers);
      assert.equal(copyIncludesHeaders(headers, { ...shift, [modifier]: true }), true);
    }
    const hint = statisticsCopyHint(false, headers);
    assert.ok(hint.shortcut.endsWith(headers ? "With headers" : "Without headers"));
    assert.ok(hint.click.endsWith(headers ? "Without headers" : "With headers"));
    assert.ok(statisticsCopyHint(true, headers).title.endsWith(headers ? " · 不含表头" : " · 含表头"));
  }
});

test("Copy rectangular blocks, contiguous columns and Ctrl rows in current sort order", () => {
  const { rows, columns } = tableData({ source, l, fields: [field] }, "samples", "count");
  const ids = rows.map((r) => r.id),
    cols = columns.map((c) => c.id);
  const a = { kind: "cells" as const, row: 1, column: 1 },
    b = { ...a, row: 0, column: 0 };
  const block = selectRange(ids, cols, a, b);
  assert.equal(gridText(rows, columns, block, true), "Sample\tSample ID\r\n'=A1\ts1\r\nOther\ts2\r\n");
  const point = { ...b, kind: "rows" as const },
    other = { ...point, row: 2 };
  const selected = selectRange(ids, cols, point, point, selectRange(ids, cols, other, other));
  assert.deepEqual([...selected.rows], ["s3", "s1"]);
  assert.equal(gridText([...rows].reverse(), [columns[1]], selected, false), "s3\r\ns1\r\n");
  assert.deepEqual([...selectRange(ids, cols, point, point, selected).rows], ["s3"]);
  const c = { ...a, kind: "columns" as const, column: cols.length - 1 };
  assert.equal(
    gridText(rows, columns, selectRange(ids, cols, c, c), false),
    (String(100 / 3) + "\r\n").repeat(3),
  );
});
test("Selection CSV keeps grid order, numeric precision, empty cells and safe spreadsheet text", () => {
  const { rows, columns } = tableData({ source, l, fields: [field] }, "samples", "count");
  const first = { ...columns[0], name: 'Sample, "alias"' };
  const last = { ...columns.at(-1)!, name: "Parent %" };
  const selected = {
    kind: "cells" as const,
    rows: new Set([rows[0].id, rows[2].id]),
    columns: new Set([first.id, last.id]),
  };
  const ordered = [...rows].reverse();
  ordered[0].cells[last.id] = null;
  const shown = [last, columns[1], first];
  const csv = gridText(ordered, shown, selected, true, ",");
  assert.equal(csv,
    '\uFEFF"Parent %","Sample, ""alias"""\r\n,"Other"\r\n' + String(100 / 3) + ',"\'=A1"\r\n');
  assert.equal(gridText(ordered, shown, selected, false), "\tOther\r\n" + String(100 / 3) + "\t'=A1\r\n");
  assert.equal(gridText(ordered, [], selected, true, ","), undefined);
  assert.equal(gridText([], shown, selected, true, ","), undefined);
});

test("Groups resolve descendants, gates expand across matching samples, untrusted drops do not supply data", () => {
  const nodes = [
    {
      id: "group",
      kind: "group" as const,
      parent_id: null,
      name: "group",
      sample_ids: ["s1"],
      control: null,
    },
    {
      id: "case",
      kind: "specimen" as const,
      parent_id: "group",
      name: "case",
      sample_ids: ["s2"],
      control: null,
    },
  ];
  const items = sourceItems(source, nodes, "rows", l);
  const { rows } = tableData({ source, l }, "rows", "count");
  assert.equal(matchingRows(rows, items[0]).length, 4);
  const gate = readDrop((k) => (k.endsWith("-gate") ? "gs1" : ""), source, items);
  assert.ok(gate);
  assert.equal(matchingRows(rows, gate).length, 3);
  assert.equal(
    readDrop((k) => (k.endsWith("-samples") ? '["s1","missing"]' : ""), source, items),
    undefined,
  );
  assert.equal(
    readDrop((k) => (k.endsWith("-sample") ? "s1" : ""), { ...source, saved: true }, items),
    undefined,
  );
});
test("Layout auto-add accepts only appended live samples; row removal never changes source", () => {
  const current = { ...source, samples: [...source.samples, sample("s4")] };
  const load = (s: TableSettings, c = current) =>
    loadSettings(saveSettings(source, s), c, "table", l) as TableSettings;
  assert.deepEqual(load(setting).removed, ["s2", "s4"]);
  assert.deepEqual(load({ ...setting, autoAdd: true }).removed, ["s2"]);
  assert.throws(() => load({ ...setting, autoAdd: undefined }));
  assert.throws(() => load(setting, { ...current, samples: current.samples.slice().reverse() }));
  assert.throws(() => load({ ...setting, removed: ["bad"] }));
  assert.throws(() => load({ ...setting, copies: [{ id: "copy1", of: "copy1" }] }));
  assert.throws(() => load({ ...setting, fields: [{ ...field, copy: 999 }] }));
  assert.equal(source.samples.length, 3);
});
test("Independent copies, valid combinations, null for unavailable field", () => {
  const clone = nextField(field, new Set([fieldId(field)]));
  const fields = fieldCombinations(
    ["P1", ""],
    ["count", "mean"],
    ["A", "B"],
    (g) => (g ? ["B"] : []),
    false,
    64,
  );
  assert.equal(fields.length, 3);
  assert.equal(fields[1].parameter, "B");
  const columns = [field, clone, ...fields];
  const { rows } = tableData({ source, l, fields: columns, copies: setting.copies }, "samples", "count");
  assert.equal(rows[0].cells.copy1, 3);
  assert.equal(rows[0].cells[fieldId(field)], rows[0].cells[fieldId(clone)]);
  assert.equal(rows[0].cells[fieldId(fields[1])], null);
  assert.doesNotThrow(() =>
    loadSettings(saveSettings(source, { ...setting, fields: [field, clone] }), source, "table", l),
  );
});

test("Appended live views stay in one session and honor specimen auto-add", async () => {
  const session = {};
  const store = await localViews(source, "table", session, undefined, l);
  await store.commit([
    { name: "Pinned", settings: setting },
    { name: "Automatic", settings: { ...setting, autoAdd: true } },
  ]);
  const current = { ...source, samples: [...source.samples, sample("s4")] };
  const appended = await localViews(current, "table", session, undefined, l);
  assert.deepEqual((appended.views[0].settings as TableSettings).removed, ["s2", "s4"]);
  assert.deepEqual((appended.views[1].settings as TableSettings).removed, ["s2"]);
  assert.deepEqual((await localViews(current, "table", {}, undefined, l)).views, []);
  await appended.commit([]);
  assert.deepEqual((await localViews(current, "table", session, undefined, l)).views, []);
  const specimen: TableSettings = {
    ...setting,
    mode: "specimens",
    knownSpecimens: ["case"],
    shown: ["group"],
    fields: [],
    copies: [],
    removed: [],
  };
  const updated = {
    ...source,
    samples: source.samples.map((s) => (s.id === "s2" ? { ...s, specimenId: "new" } : s)),
  };
  const restored = loadSettings(saveSettings(source, specimen), updated, "table", l) as TableSettings;
  assert.deepEqual(restored.removed, [JSON.stringify(["specimen", "new"])]);
});

test("Only explicit fixed metadata names are browser preferences", () => {
  for (const raw of [
    undefined, null, [], { sample: "title" }, { sample: {visible: 1} },
    { id: {name:"ID"}, sample: {name:"id"} },
    { sample: {name:"gate"} }, {sample: {name:"样本 ID"}},
    { sample: {name:"=SUM(1)"} }, {id:{name:"A\nB"}}, {id:{name:"x".repeat(65)}},
    { "keyword:Lot": {name:"x"} }, { plate: {name:"p", value:"data"} },
  ]) assert.equal(cleanTableDefaults(raw), undefined);
  assert.deepEqual(cleanTableDefaults({sample: {name:"  Tube "}, gate:{name:""}, well:{visible:false}}),
    {sample:{name:"Tube"},well:{visible:false}});
});
test("New table defaults distinguish immutable NCF groups and SD from live specimen and sample IDs", () => {
  const config = cleanTableDefaults({
    id:{name:"Subject", visible:false}, sd:{name:"Acquisition"},
    group:{name:"NCF group"}, specimen:{name:"Tube set"}, time:{visible:true},
    gate:{visible:false}, well:{name:"Location"},
  });
  assert.ok(config);
  const columns = [
    {id:"group",name:"Specimen"}, {id:"id",name:"Sample ID"}, {id:"gate",name:"Gate"},
    {id:"time",name:"Run time",hidden:true}, {id:"well",name:"Well"},
    {id:"copy1",name:"Location"}, {id:"count",name:"Count"},
  ];
  const original = structuredClone(columns);
  assert.deepEqual(tableDefaults(columns,false), {aliases:[],visible:["group","id","gate","well","copy1","count"]});
  assert.deepEqual(tableDefaults(columns,false,config), {
    aliases:[{id:"group",name:"Tube set"},{id:"id",name:"Subject"}],
    visible:["group","time","well","copy1","count"],
  });
  assert.deepEqual(tableDefaults(columns,true,config), {
    aliases:[{id:"group",name:"NCF group"},{id:"id",name:"Acquisition"}],
    visible:["group","id","time","well","copy1","count"],
  });
  const preset = commonColumns(config);
  assert.equal(preset.id?.visible,false);
  assert.equal(preset.specimen?.visible,true);
  assert.equal(preset.specimen?.name,"Tube set");
  assert.equal(preset.gate?.visible,true);
  assert.deepEqual(columns,original);
});

test("Metadata defaults exclude formula/measurement names and other sessions", () => {
  const session = {};
  columnPrefs(session, source, "samples").save(
    [
      { id: "sample", name: "Code" },
      { id: "formula1", name: "Ratio" },
    ],
    ["sample", "events"],
  );
  assert.deepEqual(columnPrefs(session, source, "samples").value, {
    aliases: [{ id: "sample", name: "Code" }],
    visible: ["sample"],
  });
  assert.equal(columnPrefs({}, source, "samples").value, undefined);
  assert.equal(columnPrefs(session, source, "rows").value, undefined);
  columnPrefs(session, source, "samples").remove();
  assert.equal(columnPrefs(session, source, "samples").value, undefined);
});

test("Fit drops match analysis name within the table type without substituting valid values for stale fits", () => {
  const withFits: BatchSource = {
    ...source,
    samples: source.samples.map((s, i) => ({
      ...s,
      fits: [
        {
          id: "run" + i,
          name: i === 2 ? "Other" : "DNA",
          mode: "cycle",
          model: "watson",
          parameter: "A",
          gateId: null,
          path: [],
          status: i === 1 ? "stale" : "ok",
          series: "analysis",
          values: { included: i === 1 ? null : 3 },
        },
      ],
    })),
  };
  const items = sourceItems(withFits, [], "cycle", l);
  const item = items.find((i) => "fit" in i && i.fit === "DNA");
  assert.ok(item);
  const { rows } = tableData({ source: withFits, l }, "cycle", "count");
  assert.deepEqual(
    matchingRows(rows, item).map((r) => [r.sample.id, r.fitStatus, r.cells.included]),
    [
      ["s1", "ok", 3],
      ["s2", "stale", null],
    ],
  );
  assert(!sourceItems(withFits, [], "proliferation", l).some((i) => "fit" in i));
  const mime = "application/x-flow-fit";
  const read = (key: unknown) => tableDropItem(k => k === mime ? JSON.stringify(key) : "", withFits, items);
  assert.equal(acceptsTableDrop([mime], false, true), true);
  assert.equal(acceptsTableDrop([mime], true, true), false);
  assert.equal(acceptsTableDrop([mime], false, false), false);
  assert.equal(read(["s1", "run0", null]), item);
  for(const key of [["s2", "run0", null], ["s1", "run0", "old"], ["s1", "run0"], null, ["s1", "run0", null, 100]])
    assert.equal(read(key), undefined);
  const linked = withFits.samples[0].fits![0];
  linked.linkId = "current";
  assert.equal(read(["s1", "run0", null]), undefined);
  assert.equal(read(["s1", "run0", "current"]), item);
  linked.mode = "proliferation";
  assert.equal(read(["s1", "run0", "current"]), undefined);
});

test("Docked statistics table resolves tree branches, marked samples, and expiring gate tokens", () => {
  const nodes = [
    { id: "folder", kind: "group" as const, parent_id: null, name: "Group", sample_ids: [], control: null },
    { id: "tube", kind: "specimen" as const, parent_id: "folder", name: "Tube", sample_ids: ["s2", "s3"], control: null },
  ];
  const items = sourceItems(source, nodes, "rows", l);
  const saved = { ...source, saved: true };
  const branch = "application/x-flow-tree-order", single = "application/x-flow-sample";
  const multiple = "application/x-flow-samples";
  const data = new Map([[branch, "folder"]]);
  const get = (mime: string) => data.get(mime) ?? "";
  const read = (input = source) => tableDropItem(get, input, items);
  assert.equal(acceptsTableDrop([branch], true), false);
  assert.equal(acceptsTableDrop(["text/plain"], false), false);
  assert.equal(acceptsTableDrop([branch], false), true);
  assert.equal(read()?.id, "node:folder");
  assert.equal(read(saved), undefined);
  data.set(single, "s1");
  data.set(multiple, '["s1","s3"]');
  const item = read();
  assert.ok(item && "samples" in item);
  assert.deepEqual(item.samples, ["s1", "s3"]);
  data.set(multiple, '["s1","stale"]');
  assert.equal(read(), undefined);
  data.set(multiple, '["s2","s3"]');
  assert.equal(read(), undefined);
  data.clear();
  const gate = source.samples[0].populations[1];
  startHeatGateDrag({setData: (k, value) => data.set(k, value)}, "s1", gate);
  data.set("application/x-flow-gate", gate.id);
  assert.equal(read()?.id, "gate:P1");
  assert.equal(read(saved), undefined);
  endHeatGateDrag();
  assert.equal(read(), undefined);
});

test("Stain index expands once per shared channel, alongside per-gate percentiles", () => {
  const available = (gate: string) => gate === "P" ? ["A", "B", "C"] : ["A", "B"];
  const build = (gates: string[]) => fieldCombinations(gates, ["stainIndex"], ["A","C","B"], available, true, 64);
  for (const invalid of [["P"], ["P",""], ["P","P"], ["P","Q","R"]]) assert.deepEqual(build(invalid), []);
  assert.deepEqual(build(["P","Q"]), ["A","B"].map((parameter) => ({
    gate: "P", otherGate: "Q", parameter, sampleName: "", metric: "stainIndex",
  })));
  const mixed = fieldCombinations(["P","Q"], ["p10.5","stainIndex"], ["A","C"], available, false, 64);
  assert.deepEqual(mixed.map((f) => f.metric), ["p10.5", "p10.5", "stainIndex", "p10.5"]);
  assert.equal(mixed[2].parameter, "A");
});

test("Direct field edits rebind aliases and exact formula references atomically", () => {
  const first = { ...field, gate: "P[1]\\x" }, second = { ...field, gate: "P2" };
  const fields = [first, second];
  const ref = (f: ChannelField) => reference(fieldId(f));
  const formula: Formula = {
    id: "formula1", name: "Ratio", format: "number", grouping: false, decimals: 2,
    expression: ref(first) + "/" + ref(second) + "+" + ref(first),
  };
  const { columns } = tableData({source, fields, l}, "samples", "count", [formula]);
  const edit = (selected: ChannelField[], changes: ChannelField[], name?: string) =>
    tableFieldEdit(fields, selected, changes, columns, [{ id: fieldId(first), name: "Positive" }], [formula], false, l, name);
  const swap = edit(fields, [second,first]);
  assert.equal(swap.calculations[0].expression, ref(second) + "/" + ref(first) + "+" + ref(second));
  assert.equal(swap.names[0].id, fieldId(second));
  const renamed = edit([first], [second], "Renamed");
  assert.equal(renamed.updated[0].copy, 2);
  assert.equal(renamed.names[0].name, "Renamed");
  assert.equal(renamed.names[0].id, fieldId(renamed.updated[0]));
  assert.deepEqual(edit([first], [first], "").names, []);
  assert.throws(() => edit([first], [second], "Sample"));
  assert.throws(() => edit([first], [{ ...first, gate: "x".repeat(300) }]));
  assert.deepEqual(fields, [first,second]);
  assert.equal(formula.expression, ref(first) + "/" + ref(second) + "+" + ref(first));
});

test("Moving selected columns preserves table order, including noncontiguous selections", () => {
  const ids = ["sample","well","plate","events","count"];
  const selected = new Set(["events","well"]);
  const move = (from: number, to: number) => moveGridColumns(ids,selected,from,to);
  assert.deepEqual(move(1,4), ["sample","plate","count","well","events"]);
  assert.deepEqual(move(3,0), ["well","events","sample","plate","count"]);
  assert.deepEqual(move(2,4), ["sample","well","events","count","plate"]);
  assert.equal(move(1,3),ids);
  assert.equal(move(-1,2),ids);
  assert.equal(move(3,7),ids);
  assert.equal(move(1,NaN),ids);
  assert.deepEqual(ids, ["sample","well","plate","events","count"]);
});

test("Restoring hidden columns respects prior order, deleted fields and new fields", () => {
  const all=["sample","well","plate","events","count"];
  const first=gridColumnOrder(all,["well","sample","events","count"],[]);
  assert.deepEqual(first, ["well","sample","plate","events","count"]);
  const hidden=gridColumnOrder(all,["well","events"],first);
  assert.deepEqual(hidden,first);
  assert.deepEqual(gridColumnOrder([...all.slice(0,4),"new"],["events","well","new"],hidden),
    ["events","sample","plate","well","new"]);
});

test("A gate dropped into the gate-column table includes only samples with that gate", () => {
  const input = {...source,samples:[source.samples[0], {...source.samples[1], populations: []}]};
  const gate = sourceItems(input, [], "gates", l).find(i=>"gate" in i)!;
  const {rows} = tableData({source:input,l},"gates","count");
  assert.deepEqual(matchingRows(rows,gate,"gates").map(r=>r.sample.id),["s1"]);
  assert.deepEqual(matchingRows(rows,gate,"rows"),[]);
});


test("Batch navigation crosses a page without forgetting the accepted Shift anchor", () => {
  const first = batchPageSize - 2;
  const start = { row: first, column: 2, kind: "cells" as const };
  const p = { anchor: start, end: start };
  const move = (from: BatchCursor, page: number, key: string, ctrl = false) =>
    navigateBatch(from, page, 272, 12, key, ctrl, true, 12)!;
  const next = move(p, 0, "PageDown");
  assert.deepEqual(next.end, { ...start, row: first + 12 });
  assert.deepEqual(move(next, 1, "PageUp"), p);
  assert.deepEqual(move(p, 1, "ArrowDown").end, { ...start, row: batchPageSize + 1 });
  const last = move(next, 1, "End", true);
  assert.deepEqual(last, { anchor: start, end: { row: 271, column: 11, kind: "cells" } });
  const ids = Array.from({ length: 272 }, (_, i) => "r" + i);
  const cols = Array.from({ length: 12 }, (_, i) => "c" + i);
  const block = selectRange(ids, cols, last.anchor, last.end);
  assert.deepEqual([...block.rows], ids.slice(first));
  assert.deepEqual([...block.columns], cols.slice(2));
  assert.equal(block.kind, "cells");
  assert.equal(navigateBatch(p, 0, 0, 12, "End", true, true, 3), undefined);
});

test("Only explicit header shortcuts select removable rows or columns, including across pages", () => {
  const a = { row: 249, column: 3, kind: "cells" as const };
  const p = { anchor: a, end: a };
  const rows = navigateBatch(p, 0, 272, 12, " ", false, true, 10)!;
  assert.equal(rows.end.kind, "rows");
  const pair = navigateBatch(rows, 0, 272, 12, "ArrowDown", false, true, 10)!;
  assert.deepEqual([pair.anchor.row,pair.end.row,pair.end.kind],[249,250,"rows"]);
  assert.equal(navigateBatch(pair,1,272,12,"ArrowRight",false,false,10)?.end.kind,"cells");
  const cols = navigateBatch(p,0,272,12," ",true,false,10)!;
  assert.equal(cols.end.kind,"columns");
  assert.equal(navigateBatch(cols,0,272,12,"a",true,false,10)?.end.kind,"cells");
  assert.equal(navigateBatch(cols,0,272,12,"Delete",false,false,10),undefined);
});

test("Batch drag edges work in both directions and do not scroll a centered pointer", () => {
  assert.deepEqual([-10,10,22,44,78,90,100].map(x=>batchEdge(x,10,90)),[-1,-1,-0.4,0,0.4,1,1]);
  assert.equal(batchEdge(25,40,10),0);
});

test("Hidden column order survives local view storage and rejects invalid layouts without changing old files", async () => {
  const layout = { ...setting, columnOrder: ["sample", "events", "copy1", fieldId(field)] };
  const read = (s: TableSettings) => loadSettings(saveSettings(source, s), source, "table", l);
  assert.deepEqual(read(setting), setting);
  assert.deepEqual(read(layout), layout);
  const session = {};
  const model = await localViews(source, "table", session, undefined, l);
  await model.commit([{ name: "Ordered", settings: layout }]);
  const restored = await localViews(source, "table", session, undefined, l);
  assert.deepEqual(restored.validate(restored.views[0]), layout);
  for (const bad of [
    ["events", "events", ...setting.shown],
    ["unknown", ...setting.shown],
    [...setting.shown].reverse(),
    setting.shown.slice(1),
    [],
    "sample",
    null,
  ]) assert.throws(() => read({ ...setting, columnOrder: bad as string[] }));
});

test("Only the add-column check treats a stain pair as unordered", () => {
  const a: ChannelField = { metric: "stainIndex", gate: "B:a", otherGate: "A%b", parameter: "FL1" };
  const b = { ...a, gate: a.otherGate!, otherGate: a.gate };
  assert.equal(fieldAdditionKey(a), fieldAdditionKey(b));
  assert.notEqual(fieldId(a), fieldId(b));
  for (const change of [{ parameter: "FL2" }, { otherGate: "C" }, { copy: 2 }, { sampleName: "s1" }])
    assert.notEqual(fieldAdditionKey(a), fieldAdditionKey({ ...b, ...change }));
  assert.equal(fieldAdditionKey(field), fieldId(field));
});

test("fit drops preserve earlier rows and check states while widening to all same-name analyses", () => {
  const dataset: BatchSource = {
    ...source,
    samples: source.samples.map((s, i) => ({
      ...s,
      fits: (i ? ["Target", "Other"] : ["Prior", "Target", "Other"]).map((name) => ({
        name, id: s.id + name, mode: "cycle", model: "watson", parameter: "A", gateId: null,
        path: [], series: i + name, status: i === 2 ? "stale" : "ok", values: {},
      })),
    })),
  };
  const prior = tableData({ source: dataset, l, series: "0Prior" }, "cycle", "count").rows;
  const all = tableData({ source: dataset, l }, "cycle", "count").rows;
  const excluded = new Set([prior[0].id, prior[2].id]);
  const result = includeNamedFits(prior, all, "Target", new Set(), excluded);
  assert.ok(result);
  assert.deepEqual(result.matches.map((r) => r.fitStatus), ["ok", "ok", "stale"]);
  const shown = all.filter((r) => !result.hidden.has(r.id) || result.matches.includes(r));
  assert.deepEqual(shown.map((r) => r.cells.fitName), ["Prior", "Target", "Target", "Target"]);
  assert.deepEqual(shown.filter((r) => result.excluded.has(r.id)).map((r) => r.sample.id), ["s1", "s3"]);
  assert(!result.excluded.has(prior[2].id));
  assert.deepEqual(excluded, new Set([prior[0].id, prior[2].id]));
  assert(includeNamedFits(prior, all, "Target", new Set([prior[0].id]), excluded)?.hidden.has(prior[0].id));
  assert.equal(includeNamedFits(prior, all, "Prior", new Set(), excluded), undefined);
  assert.equal(includeNamedFits(prior, all, "Absent", new Set(), excluded), undefined);
});

test("Ctrl+Shift extends disjoint row ranges across pages without toggling the selected anchor", () => {
  const rows = Array.from({ length: 272 }, (_, i) => "row" + i);
  const cols = ["a", "b", "c"];
  const mark = (row: number) => ({ row, column: 1, kind: "rows" as const });
  const first = selectRange(rows, cols, mark(2), mark(2));
  const split = selectRange(rows, cols, mark(251), mark(251), first);
  const reverse = selectRange(rows, cols, mark(251), mark(249), split, true);
  assert.deepEqual(reverse.rows, new Set(["row2", "row249", "row250", "row251"]));
  assert.deepEqual(selectRange(rows, cols, mark(251), mark(252), reverse, true).rows,
    new Set([...reverse.rows, "row252"]));
  assert.deepEqual(split.rows, new Set(["row2", "row251"]));
  assert.deepEqual(selectRange(rows, cols, mark(251), mark(251), split).rows, first.rows);
});

test("Additive headers use display order, isolate row picks and preserve rectangular cell copying", () => {
  const rows = ["s1", "s2", "s3"];
  const cols = ["d", "c", "b", "a"];
  const mark = (column: number) => ({ row: 0, column, kind: "columns" as const });
  const first = selectRange(rows, cols, mark(3), mark(3));
  const combined = selectRange(rows, cols, mark(3), mark(1), first, true);
  assert.deepEqual(combined.columns, new Set(["c", "b", "a"]));
  assert.deepEqual(combined.rows, new Set(rows));
  const row = { row: 2, column: 1, kind: "rows" as const };
  assert.deepEqual(selectRange(rows, cols, row, row, combined, true).rows, new Set(["s3"]));
  const cell = { ...row, kind: "cells" as const };
  const box = selectRange(rows, cols, cell, { ...cell, row: 1, column: 2 }, combined, true);
  assert.deepEqual(box.columns, new Set(["c", "b"]));
  assert.deepEqual(box.rows, new Set(["s2", "s3"]));
});

test("Row filter cascades by experiment IDs, keeps same-name tubes distinct and unassigned tubes visible", () => {
  const nodes = [
    { id:"sub", name:"Group", parent_id:"root", kind:"group" as const, sample_ids:[], control:null },
    { id:"tube", name:"Case", parent_id:"sub", kind:"specimen" as const, sample_ids:["s1","s2"], control:null },
    { id:"root", name:"Group", parent_id:null, kind:"group" as const, sample_ids:[], control:null },
    { id:"empty", name:"Group", parent_id:null, kind:"group" as const, sample_ids:[], control:null },
  ];
  const rows = tableData({source,l}, "rows", "count").rows;
  const scopes = rowScopes(rows, nodes, false);
  assert.deepEqual(scopes.map(s => [s.id, s.depth, s.rows.size]), [
    ["node:root",0,4], ["node:sub",1,4], ["node:tube",2,4],
    ["sample:s1",3,2], ["sample:s2",3,2], ["sample:s3",0,2],
  ]);
  assert.deepEqual([...scopes[4].rows], rows.filter(r => r.sample.id === "s2").map(r => r.id));
  assert(!scopes[0].rows.has([...scopes[5].rows][0]));
});

test("A specimen table has no partial multi-tube scope", () => {
  const nodes = [
    { id:"root", name:"Group", parent_id:null, kind:"group" as const, sample_ids:[], control:null },
    { id:"case", name:"Case", parent_id:"root", kind:"specimen" as const, sample_ids:["s1","s2","s3"], control:null },
  ];
  const rows = tableData({source,l}, "specimens", "count").rows;
  assert.equal(rows.length,1);
  assert.deepEqual(rowScopes(rows,nodes,true).map(s => [s.id, ...s.rows]), [
    ["node:root", rows[0].id], ["node:case", rows[0].id],
  ]);
});

function fitPlotFixture() {
  const src: BatchSource = { ...source, samples:source.samples.map((s,i) => ({ ...s, fits:[{
    id:"run" + i, linkId:"link" + i, name:i === 1 ? "Other" : "DNA", mode:"cycle", model:"watson",
    parameter:"A", gateId:null, path:[], status:i === 1 ? "stale" : "ok", series:"series" + i,
    values:{ included:i === 1 ? null : 3 },
  }] })) };
  const hosts = {
    samples:src.samples.map((s,i) => ({ id:s.id, plots:[{ id:"host", name:i === 2 ? "Separate" : "Cycle" }] })),
    views:new Map(src.samples.map(s => {
      const fit = s.fits![0];
      return [s.id, { sample:s.id, plot:"host", link:fit.linkId,
        record:{ id:fit.id, linkId:fit.linkId, input:{sample_id:s.id} } } as FitView];
    })),
  };
  const data = new Map([["application/x-flow-fit", JSON.stringify(["s1","run0","link0"])]]);
  markFitPlot({setData:(k,v) => data.set(k,v)}, hosts.views.get("s1"));
  const read = (saved=false) => tableDropItem(k => data.get(k) ?? "", { ...src,saved },
    sourceItems(src, [], "cycle", l), hosts);
  return {src,hosts,data,read};
}

test("A bound plot matches current plot titles across series and never supplies missing values", () => {
  const {src,hosts,data,read} = fitPlotFixture();
  assert.equal(acceptsTableDrop([fitPlotMime], false, true), true);
  assert.equal(acceptsTableDrop([fitPlotMime], false), false);
  assert.equal(acceptsTableDrop([fitPlotMime], true, true), false);
  assert.equal(read(true), undefined);
  const all = tableData({source:src,l}, "cycle", "count").rows;
  const plot = read();
  assert(plot && "fit" in plot);
  const matches = matchingRows(all,plot);
  assert.deepEqual(matches.map(r => [r.sample.id,r.fitStatus,r.cells.included]), [["s1","ok",3],["s2","stale",null]]);
  const prior = tableData({source:src,l,series:"series0"}, "cycle", "count").rows;
  const expanded = includeNamedFits(prior,all,plot,new Set(),new Set([prior[1].id]));
  assert.deepEqual(expanded?.matches,matches);
  assert(expanded?.excluded.has(matches[1].id));
  hosts.samples[1].plots[0].name = "Separate";
  assert.deepEqual(matchingRows(all,read()!).map(r => r.sample.id),["s1"]);
  hosts.samples[1].plots[0].name = "Cycle";
  src.samples[1].fits![0].mode = "proliferation";
  assert.deepEqual(matchingRows(all,read()!).map(r => r.sample.id),["s1"]);
  data.delete(fitPlotMime);
  assert.deepEqual(matchingRows(all,read()!).map(r => r.sample.id),["s1","s3"]);
});

test("Malformed, relinked and ambiguous fit-plot drags cannot fall back to a fit-result name", () => {
  const {src,hosts,data,read} = fitPlotFixture();
  const token = data.get(fitPlotMime)!;
  for (const input of ["null", "{", "[]", '["s1","old","link0"]', '["s1","host","link1"]']) {
    data.set(fitPlotMime,input);
    assert.equal(read(),undefined);
  }
  data.set(fitPlotMime,token);
  src.samples[0].fits![0].linkId = "replaced";
  assert.equal(read(),undefined);
  src.samples[0].fits![0].linkId = "link0";
  hosts.samples[1].plots.push({ id:"host2",name:"Cycle" });
  src.samples[1].fits!.push({ ...src.samples[1].fits![0], id:"runX", linkId:"linkX" });
  hosts.views.set("extra", { sample:"s2", plot:"host2", link:"linkX",
    record:{ id:"runX", linkId:"linkX", input:{ sample_id:"s2" } } } as FitView);
  assert.equal(read(),undefined);
});

test("live sample checkboxes follow the owner ID, not the displayed name or number of gate rows", () => {
  const input = { ...source, samples:[...source.samples, sample("s4")] };
  const owners = new Set(source.samples.map(s => s.id));
  for (const mode of ["samples", "rows", "gates", "cycle"] as const) {
    const { rows } = tableData({ source: input, l }, mode, "count");
    const hidden = new Set([rows[0].id]), unchecked = new Set([rows[1].id]);
    const off = liveRowFilters(rows, owners, false, false, hidden, unchecked);
    const fresh = rows.filter(r => r.sample.id === "s4").map(r => r.id);
    assert.equal(fresh.length, mode === "rows" ? 2 : 1);
    assert.deepEqual(off.hidden, new Set([...hidden,...fresh]));
    assert.deepEqual(off.unchecked, unchecked);
    const on = liveRowFilters(rows, owners, false, true, hidden, unchecked);
    assert.deepEqual(on.hidden, hidden);
    assert.deepEqual(on.unchecked, unchecked);
    // A subsequent import must not hide a previously revealed tube again.
    assert.deepEqual(liveRowFilters(rows, new Set([...owners,"s4"]), false, false, hidden, unchecked), on);
  }
});

test("specimen checkboxes distinguish new owners, extra members and an emptied specimen", () => {
  const current = { ...source, samples: [sample("s1"), sample("s4"), { ...sample("s3"), specimenId:"new" }] };
  const { rows } = tableData({ source:current, l }, "specimens", "count");
  const owners = new Set(["case", "empty"]);
  const stale = JSON.stringify(["specimen","empty"]);
  const old = new Set([stale]), excluded = new Set([rows[0].id, stale]);
  const off = liveRowFilters(rows, owners, true, false, old, excluded);
  assert.equal(rows[0].cells.members, 2);
  assert.deepEqual([...off.hidden], [rows[1].id]);
  assert.deepEqual([...off.unchecked], [rows[0].id]);
  const on = liveRowFilters(rows, owners, true, true, old, excluded);
  assert.deepEqual([...on.hidden], []);
  assert.deepEqual([...on.unchecked], [rows[0].id]);
  assert.deepEqual([...old], [stale]);
});

test("filter by gate expands exact names within the active tree scope and search only", () => {
  const input = structuredClone(source);
  input.samples[1].populations.push({ ...input.samples[1].populations[1], id:"case", name:"p1" });
  input.samples[2].populations.push({ ...input.samples[2].populations[1], id:"literal", name:"All events" });
  const { rows } = tableData({ source:input, l }, "rows", "count");
  const visible = rows.filter(r => r.sample.id !== "s1");
  const groups = gateRowGroups(rows, visible);
  assert.deepEqual(groups.map(g => [g.id, g.members.length]),
    [["all",2], ["#P1",2], ["#p1",1], ["#All events",1]]);
  assert.deepEqual(groups[1].members.map(r => r.id),
    [JSON.stringify(["s2", "gs2"]), JSON.stringify(["s3", "gs3"])]);
  const local = gateRowGroups(rows, visible.filter(r => r.gate?.name === "p1"));
  assert.deepEqual(local, [groups[2]]);
  assert.deepEqual(gateRowGroups(rows, []), []);
});
