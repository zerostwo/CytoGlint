import { test } from "node:test";
import assert from "node:assert/strict";
import { sourceForFit, type FitResult, type FitInput, type StoredFit } from "../src/fit-record.ts";
import type { Sample } from "../src/types";

const input: FitInput = {
  kind: "watson",
  sample_id: "s1",
  gate_id: "g2",
  channel: 1,
  bins: 2,
  g1_cv: 4,
  fixed: ["g1_cv"],
};
function make(id = "s1") {
  const channels = [
    { name: "FSC", label: "", range: 1024 },
    { name: "FL1", label: "A", range: 1024 },
  ];
  return {
    id,
    name: "sample",
    events: 12,
    channels,
    original_channels: structuredClone(channels),
    compensated: false,
    compensation_state: null,
    gates: [
      { id: "g1", parent_id: null, name: "Cells", count: 7, shape: { type: "range", min: 1, max: 9 }, x: 0 },
      { id: "g2", parent_id: "g1", name: "Keep", count: 5, shape: { type: "range", min: 2, max: 9 }, x: 1 },
      { id: "g3", parent_id: null, name: "Other", count: 5, shape: { type: "range", min: 2, max: 9 }, x: 1 },
    ],
  } as unknown as Sample;
}
const source = sourceForFit(make(), input)!;
const result = {
  ...input,
  channel_name: "FL1",
  min: 1,
  max: 9,
  selected_events: 5,
  counts: [2, 2],
  x: [3, 7],
  included: 4,
  excluded: 1,
  metrics: { freq_g1: 48.23 },
  result: { converged: true },
  status: "ok",
} as unknown as FitResult;
const row: StoredFit = {
  id: "1",
  groupId: "1",
  name: "Peak",
  input,
  result,
  status: "ok",
  source,
  channel: "FL1",
  population: "Keep",
  sample: "sample",
};

import { automaticLayout, parseReportTemplate, reportItem } from "../src/report-layout.ts";
import {
  alignmentGuides,
  enclosed,
  filterGateRows,
  reportColumnChoices,
  reportAxisChoices,
  toggleReportHierarchy,
  reportPlotColumnsFor,
  gateRowOrder,
  searchGateRows,
  withGateParents,
  gateKeys,
  reorderItems,
  reportFits,
} from "../src/report-analysis.ts";

test("Report bindings require the same live population, channel and converged model", () => {
  const s = make();
  const matches = reportFits(s, [
    row,
    { ...row, status: "stale" },
    { ...row, status: "invalid_fit" },
    { ...row, status: "not_converged" },
  ]);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].result.metrics.freq_g1, 48.23);
  assert.equal(reportFits(make("other"), [row]).length, 0);
  assert.equal(reportFits(s, [{ ...row, result: { ...result, selected_events: 2 } }]).length, 0);
  assert.equal(reportFits(s, [{ ...row, result: { ...result, channel: 0 } }]).length, 0);
  assert.equal(
    reportFits(s, [{ ...row, result: { ...result, result: { ...result.result!, converged: false } } }])
      .length,
    0,
  );
  const prolif = {
    ...row,
    input: { ...input, kind: "proliferation", model: "floating" },
    result: { ...result, kind: "proliferation", result: { converged: true, model: { type: "standard" } } },
  } as StoredFit;
  assert.equal(reportFits(s, [prolif]).length, 0);
  Object.assign(s.gates[0], { shape: { type: "range", min: 2, max: 9 } });
  assert.equal(reportFits(s, [row]).length, 0);
});
test("Template references include the sample and model but no metric arrays, and rebind to current counts", () => {
  const s = make();
  const [fit] = reportFits(s, [row]);
  const layout = automaticLayout(["p1"], 3, 2, false, { plots: new Map([["p1", 3]]), fits: [fit.key] });
  const raw = JSON.stringify(layout);
  assert.doesNotMatch(raw, /48\.23|metrics|counts|signature/);
  const parsed = parseReportTemplate(raw);
  assert.deepEqual(
    parsed.pages.flat().map((i) => i.kind),
    ["plot", "plotStats", "fit", "gates"],
  );
  const [changed] = reportFits(s, [{ ...row, result: { ...result, metrics: { freq_g1: 89 } } }]);
  assert.equal(changed.key, parsed.pages.flat()[2].text);
  assert.equal(changed.result.metrics.freq_g1, 89);
  assert.notEqual(reportFits(s, [{ ...row, id: "2" }])[0].key, fit.key);
  assert.ok(!raw.includes(s.name + '\\"'));
});
test("Pick gate rows by hierarchy and reject duplicate/invalid fields or malformed shape styles", () => {
  const s = make(),
    keys = gateKeys(s);
  assert.deepEqual(filterGateRows(s, undefined, 0, false), [keys[2]]);
  assert.deepEqual(filterGateRows(s, [keys[2]], 1, true), keys);
  const doc = automaticLayout([], 3, 2);
  const item = doc.pages[0][0];
  item.gateRows = keys;
  item.columns = ["gate", "count"];
  doc.pages[0].push(reportItem("box", { stroke: 4, lineStyle: "dotted" }));
  const loaded = parseReportTemplate(JSON.stringify(doc));
  assert.deepEqual(loaded.pages[0][0].gateRows, keys);
  assert.equal(loaded.pages[0][1].lineStyle, "dotted");
  for (const bad of [
    { columns: [] },
    { columns: ["count", "count"] },
    { gateRows: [2] },
    { lineStyle: "double" },
    { stroke: 0 },
    { stroke: 1.5 },
  ]) {
    assert.throws(() => parseReportTemplate(JSON.stringify({ ...doc, pages: [[{ ...item, ...bad }]] })));
  }
});
test("Reverse marquee contains only whole objects. Layer steps preserve relative order", () => {
  const items = [0, 1, 2, 3, 4].map((i) =>
    reportItem("box", { id: String(i), x: 20 * i, y: 50, w: 18, h: 18 }),
  );
  const selected = enclosed(items, { x: 78, y: 70, w: -62, h: -20 });
  assert.deepEqual(selected, ["1", "2", "3"]);
  for (const [move, order] of [
    ["forward", "04123"],
    ["backward", "12304"],
    ["front", "04123"],
    ["back", "12304"],
  ] as const)
    assert.equal(
      reorderItems(items, selected, move)
        .map((r) => r.id)
        .join(""),
      order,
    );
  assert.equal(
    reorderItems(items, ["1", "2"], "forward")
      .map((r) => r.id)
      .join(""),
    "03124",
  );
  assert.equal(items.map((r) => r.id).join(""), "01234");
});
test("Report pagination keeps stats with plots, landscape and portrait", () => {
  for (const horizontal of [true, false]) {
    const plots = Array.from({ length: 10 }, (_, i) => String(i));
    const doc = automaticLayout(plots, 89, 1, horizontal, {
      plots: new Map(plots.map((k) => [k, 100])),
      fits: ["a", "b", "c"],
    });
    assert.ok(doc.pages.every((p) => p.length > 0));
    for (const p of doc.pages)
      for (const item of p.filter((i) => i.kind === "plot"))
        assert.ok(p.find((i) => i.kind === "plotStats" && i.text === item.text && i.y === item.y + item.h));
    parseReportTemplate(JSON.stringify(doc));
  }
});

test("Smart guides use exact edges or centers of unselected objects only", () => {
  const left = reportItem("box", { x: 20, y: 50, w: 110, h: 40 });
  const right = reportItem("box", { x: 130, y: 60, w: 100, h: 20 });
  const guides = alignmentGuides([left, right], [left.id]);
  assert.deepEqual(guides, { x: [130], y: [70] });
  assert.deepEqual(alignmentGuides([left, right], [left.id, right.id]), { x: [], y: [] });
});

test("Flat gate lists keep a child without checking its parent and restore all ancestors on demand", () => {
  const sample = make();
  const [a,b,c] = sample.gates;
  sample.gates = [a,c,b];
  const [parent, other, child] = gateKeys(sample);
  assert.deepEqual(gateRowOrder(sample).map(r => [r.index,r.depth]), [[0,0],[2,1],[1,0]]);
  assert.deepEqual(gateRowOrder(sample,true).map(r => r.index), [0,1,2]);
  assert.deepEqual(filterGateRows(sample,undefined,0,false,true),[other,child]);
  assert.deepEqual(filterGateRows(sample,[],2,true,true),[child]);
  assert.deepEqual(withGateParents(sample,[child]),[parent,child]);
  a.parent_id=b.id;
  assert.deepEqual(withGateParents(sample,[parent]),[]); // The old key referenced a different parent.
  const [cycle] = gateKeys(sample);
  assert.deepEqual(withGateParents(sample,[cycle]),[cycle,child]);
  assert.deepEqual(gateRowOrder(sample).map(row=>row.index).sort(),[0,1,2]);
});
test("Flat gate mode round-trips only on a gate statistics item", () => {
  const doc=automaticLayout([],3,2);
  const row=doc.pages[0][0];
  row.flatGates=true;
  assert.equal(parseReportTemplate(JSON.stringify(doc)).pages[0][0].flatGates,true);
  for (const invalid of [{...row,flatGates:1},reportItem("text",{flatGates:true})])
    assert.throws(()=>parseReportTemplate(JSON.stringify({...doc,pages:[[invalid]]})));
});

test("Report column menus keep units with absolute counts, preserve custom columns and protect the final field", () => {
  const fields = ["gate", "count", "absolute", "unit", "x.p31", "y.sd"].map(id => ({ id, title: id }));
  const current = ["count", "x.p31", "y.sd"];
  const choice = (id: string, selected = current) =>
    reportColumnChoices(fields, selected).find(c => c.id === id);
  assert.equal(choice("unit"), undefined);
  const withAbsolute = choice("absolute")!.next;
  assert.deepEqual(withAbsolute, ["count", "absolute", "unit", "x.p31", "y.sd"]);
  assert.deepEqual(choice("absolute", withAbsolute)!.next, current);
  assert.deepEqual(choice("absolute", ["absolute", "unit"])!.next, []);
  assert.deepEqual(choice("gate", ["gate"])!.next, []);
  assert.deepEqual(reportPlotColumnsFor(withAbsolute, true), ["count", "absolute", "unit", "x.p31"]);
  assert.deepEqual(reportPlotColumnsFor(withAbsolute, false), withAbsolute);
  assert.equal(reportPlotColumnsFor(["y.sd"], true), undefined);
  assert.equal(reportPlotColumnsFor(["absolute"], false), undefined);
  assert.equal(reportPlotColumnsFor(["unit"], false), undefined);
});

test("Report axes restore asymmetric percentiles and retain gate, count and unit independently", () => {
  const original = ["gate", "absolute", "unit", "x.median", "x.p37.5", "y.mean", "y.sd"];
  const [x, y] = reportAxisChoices(original, {}, false);
  assert.equal(x.checked, true);
  assert.equal(y.checked, true);
  assert.deepEqual(x.next, ["gate", "absolute", "unit", "y.mean", "y.sd"]);
  assert.deepEqual(x.hidden, {x: ["x.median", "x.p37.5"]});
  const both = reportAxisChoices(x.next!, x.hidden, false)[1];
  assert.deepEqual(both.next, ["gate", "absolute", "unit"]);
  const again = reportAxisChoices(both.next!, both.hidden, false)[0];
  assert.deepEqual(again.next, original.slice(0, 5));
  const last = reportAxisChoices(again.next!, again.hidden, false)[1];
  assert.deepEqual(last.next, original);
  assert.deepEqual(last.hidden, {});
  assert.deepEqual(x.hidden, {x: ["x.median", "x.p37.5"]});
  assert.deepEqual(reportAxisChoices(y.next!, {}, false)[1].next?.slice(-2), ["y.median", "y.p37.5"]);
  assert.deepEqual(reportAxisChoices(["count"], {}, true)[0].next, ["count", "x.mean"]);
});

test("Report axes cannot expose histogram Y, hide the last column, split units or exceed the rank budget", () => {
  for (const [fields, histogram, axis] of [
    [["x.mean"], true, 0],
    [["y.sd"], false, 1],
    [["x.mean", "count"], true, 1],
    [["absolute", "x.mean"], false, 0],
    [["unit", "count"], true, 0],
  ] as const) assert.equal(reportAxisChoices([...fields], {}, histogram)[axis].next, undefined);
  const hidden = {y: ["y.p47"]};
  const current = Array.from({length: 16}, (_, i) => "x.p" + (30 + i));
  assert.equal(reportAxisChoices(current, hidden, false)[1].next, undefined);
  assert.deepEqual(reportAxisChoices(current.slice(1), hidden, false)[1].next, [...current.slice(1), "y.p47"]);
});

test("Hierarchy context switch expands only missing ancestors and leaves already valid page slices alone", () => {
  const sample = make();
  const [a,b,c] = gateKeys(sample);
  const row = reportItem("gates", { start: 3, limit: 5, columns: ["count"], gateRows: [b], flatGates: true });
  assert.deepEqual(toggleReportHierarchy(sample, row),
    { flatGates: undefined, start: 0, followGates: true, gateRows: [a,b] });
  assert.deepEqual(toggleReportHierarchy(sample, { ...row, gateRows:[a,b] }), { flatGates:undefined });
  assert.deepEqual(toggleReportHierarchy(sample, { ...row, gateRows:[b,c] }),
    { flatGates:undefined, start:0, followGates:true, gateRows:undefined });
  assert.deepEqual(toggleReportHierarchy(sample, { ...row, flatGates:undefined }), {flatGates:true});
  assert.equal(toggleReportHierarchy(sample, { ...row, gateRows:["unknown"] }),undefined);
  assert.deepEqual([row.start, row.limit, row.columns, row.gateRows],[3,5,["count"],[b]]);
});

test("Searching a report hierarchy keeps only matches and their ancestors, regardless of creation order", () => {
  const sample = make();
  const [root, middle, other] = sample.gates;
  const leaf = { ...middle, id: "g4", name: "Leaf A", parent_id: middle.id };
  const sibling = { ...leaf, id: "g5", name: "Leaf B" };
  sample.gates = [leaf, root, other, middle, sibling];
  const search = (query: string, flat = false) =>
    searchGateRows(sample, flat, query).map(({index, depth}) => [sample.gates[index].name, depth]);
  assert.deepEqual(search("  LEAF a "), [["Cells", 0], ["Keep", 1], ["Leaf A", 2]]);
  assert.deepEqual(search("Leaf"), [["Cells", 0], ["Keep", 1], ["Leaf A", 2], ["Leaf B", 2]]);
  assert.deepEqual(search("Leaf", true), [["Leaf A", 0], ["Leaf B", 0]]);
  assert.deepEqual(search("Keep"), [["Cells", 0], ["Keep", 1]]);
  assert.deepEqual(search("unmatched"), []);
  assert.deepEqual(searchGateRows(sample, false, " "), gateRowOrder(sample));
  const [a, r, o, m] = gateKeys(sample);
  assert.deepEqual(filterGateRows(sample, [o], 0, true), [a, r, o, m]);
  assert.deepEqual(filterGateRows(sample, [a, r, o, m], 3, false), [r, o]);
  assert.deepEqual(filterGateRows(sample, [o], 0, true, true), [a, o]);
});
