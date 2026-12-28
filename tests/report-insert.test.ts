import { test } from "node:test";
import assert from "node:assert/strict";
import { reportGateKey, reportPlotKey } from "../src/report-bindings.ts";
import { reportFormat, sheetSize, reportItem, parseReportTemplate, type ReportLayout } from "../src/report-layout.ts";
import { insertBinding, insertKey, insertReportField, placePlotPair, placeSampleTable, reportInsertSources, sampleTableSources, type ReportInsert } from "../src/report-insert.ts";
import type { ReportSource } from "../src/report-assets";
import type { Workspace } from "../src/types";

function fixture() {
  const samples = ["a", "b"].map((id) => ({
    id,
    name: "Same sample name",
    plots: ["1", "2"].map((n) => ({
      id: n,
      name: "Plot",
      visible: true,
      kind: "scatter",
      population_gate_id: null,
    })),
    gates: [
      { id: "parent", name: "Region", parent_id: null },
      { id: "g", name: "Inside", parent_id: "parent" },
    ],
  }));
  const w = {
    samples,
    plot_views: samples.flatMap((s) =>
      s.plots.map((p) => ({
        id: p.id,
        sample_id: s.id,
        data: { available: true, plot_id: p.id, sample_id: s.id },
      })),
    ),
  } as unknown as Workspace;
  const byId = new Map<string, ReportSource | undefined>();
  for (const sample of w.samples)
    byId.set(sample.id, {
      sample,
      plots: sample.plots.map((plot) => ({
        label: plot.name,
        url: "synthetic",
        key: reportPlotKey(sample.id, plot.id),
        source: {
          plot,
          sample,
          view: w.plot_views.find((v) => v.id === plot.id && v.sample_id === sample.id),
        },
      })),
    });
  return { w, byId };
}
const request: ReportInsert = { kind: "plot", sampleId: "b", plotId: "2" };
test("Exact capture, owner and key are required even for identical titles or IDs on different samples", () => {
  const { w, byId } = fixture();
  const all = reportInsertSources(w, byId);
  const found = insertBinding(all, request, true);
  assert.equal(found?.source, byId.get("b"));
  assert.equal(found?.text, reportPlotKey("b", "2"));
  assert.equal(insertBinding(reportInsertSources(w, byId, "a"), request, true), undefined);
  assert.equal(
    insertBinding(reportInsertSources({ ...w, samples: w.samples.slice(0, 1) }, byId), request, true),
    undefined,
  );
  assert.equal(insertBinding(all, { ...request, kind: "plotStats" }, false), undefined);
  assert.equal(insertBinding(all, { ...request, kind: "plotStats" }, true)?.text, found?.text);
  assert.notEqual(insertKey(request), insertKey({ ...request, kind: "plotStats" }));
  assert.notEqual(insertKey(request), insertKey({ ...request, sampleId: "a" }));
});

test("Reject stale, hidden, ambiguous or detached plot data and orphaned gates", () => {
  for (const change of [
    ({ w }: ReturnType<typeof fixture>) => w.samples.push(w.samples[1]),
    ({ w }: ReturnType<typeof fixture>) => w.samples[1].plots.push(w.samples[1].plots[1]),
    ({ w }: ReturnType<typeof fixture>) => w.plot_views.push(w.plot_views[3]),
    ({ w }: ReturnType<typeof fixture>) => (w.plot_views[3].data.sample_id = "a"),
    ({ w }: ReturnType<typeof fixture>) => (w.plot_views[3].data.plot_id = "1"),
    ({ w }: ReturnType<typeof fixture>) => (w.plot_views[3].data.available = false),
    ({ w }: ReturnType<typeof fixture>) => (w.samples[1].plots[1].visible = false),
    ({ w }: ReturnType<typeof fixture>) => (w.samples[1].plots[1].kind = "spectrum"),
    ({ w }: ReturnType<typeof fixture>) => (w.samples[1].plots[1].population_gate_id = "missing"),
    ({ w }: ReturnType<typeof fixture>) => (w.samples[1] = { ...w.samples[1] }),
    ({ byId }: ReturnType<typeof fixture>) => byId.set("b", byId.get("a")),
    ({ byId }: ReturnType<typeof fixture>) => (byId.get("b")!.plots[1].url = ""),
    ({ byId }: ReturnType<typeof fixture>) =>
      (byId.get("b")!.plots[1].source.view = byId.get("a")!.plots[1].source.view),
    ({ byId }: ReturnType<typeof fixture>) => byId.get("b")!.plots.push(byId.get("b")!.plots[1]),
  ]) {
    const data = fixture();
    change(data);
    assert.equal(
      insertBinding(reportInsertSources(data.w, data.byId), request, true),
      undefined,
      String(change),
    );
  }
});
test("One gate includes the checked ancestors, without borrowing a matching gate from the other tube", () => {
  const { w, byId } = fixture();
  const scope = () => reportInsertSources(w, byId);
  const req: ReportInsert = { kind: "gates", sampleId: "b", gateId: "g" };
  assert.deepEqual(insertBinding(scope(), req, false)?.gateRows, [
    reportGateKey("b", "parent", null),
    reportGateKey("b", "g", "parent"),
  ]);
  assert.deepEqual(insertBinding(scope(), { kind: "gates", sampleId: "b" }, false)?.source, byId.get("b"));
  const parent = w.samples[1].gates[0];
  parent.available = false;
  assert.equal(insertBinding(scope(), req, true), undefined);
  parent.available = true;
  parent.parent_id = "g";
  assert.equal(insertBinding(scope(), req, true), undefined);
  parent.parent_id = null;
  w.samples[1].gates.push(parent);
  assert.equal(insertBinding(scope(), req, true), undefined);
  assert.equal(insertBinding(scope(), { kind: "gates", sampleId: "b" }, true), undefined);
});

function manual(landscape = false): ReportLayout {
  return { format:reportFormat, landscape, pages:[[]], header:"", footer:"" };
}

test("Insert Plot with statistics binds two independent frames to the exact captured source", () => {
  const { w,byId } = fixture();
  const sources = reportInsertSources(w, byId);
  const pair: ReportInsert = { kind:"plotWithStats", sampleId:"b", plotId:"2" };
  assert.notEqual(insertKey(pair),insertKey(request));
  assert.equal(insertBinding(sources,pair,false),undefined);
  assert.equal(insertBinding(reportInsertSources(w,byId,"a"),pair,true),undefined);
  const bound = insertBinding(sources,pair,true)!;
  assert.equal(bound.source,byId.get("b"));
  assert.equal(bound.text,reportPlotKey("b","2"));
  for (const landscape of [true,false]) {
    const initial = manual(landscape);
    const first = placePlotPair(initial,0,bound.text,"b",3,4)!;
    assert.deepEqual(initial.pages,[[]]);
    const result = parseReportTemplate(JSON.stringify(first.layout),"scope");
    const [plot, stats] = result.pages[0];
    assert.notEqual(plot.id,stats.id);
    assert.deepEqual([plot.kind,stats.kind],["plot","plotStats"]);
    for (const item of [plot,stats]) {
      assert.equal(item.ownerId,"b");
      assert.equal(item.text,bound.text);
    }
    assert.equal(stats.x,plot.x);
    assert.equal(stats.w,plot.w);
    assert.equal(stats.y,plot.y+plot.h);
    const next = placePlotPair(result,0,bound.text,"b",3,4)!;
    assert.equal(next.page,0);
    const second = next.layout.pages[0][2];
    assert.ok(second.x>=plot.x+plot.w || second.y>=stats.y+stats.h);
  }
});

test("Plot and statistics placement keeps sheets intact and paginates large tables without truncation", () => {
  for (const landscape of [true,false]) {
    const sheet = sheetSize(landscape);
    const initial = manual(landscape);
    initial.pages[0].push(reportItem("box",{w:sheet.w-24,h:sheet.h-92,x:12,y:46}));
    initial.pages.push([reportItem("text",{text:"last"})]);
    const key = reportPlotKey("a","1");
    const {layout,page} = placePlotPair(initial,0,key,undefined,128,5)!;
    assert.equal(page,1);
    assert.equal(layout.pages[0],initial.pages[0]);
    assert.equal(layout.pages.at(-1),initial.pages[1]);
    const items = parseReportTemplate(JSON.stringify(layout)).pages.slice(1,-1).flat();
    assert.equal(items[0].kind,"plot");
    assert.ok(items.every(item => item.ownerId === undefined && item.text===key));
    let count = 0;
    for (const row of items.slice(1)) {
      assert.equal(row.kind,"plotStats");
      assert.equal(row.start,count);
      const n = Math.min(row.limit,128-count);
      assert.ok(row.h >= 46+18*n);
      assert.ok(row.y+row.h<=sheet.h-46);
      count+=n;
    }
    assert.equal(count,128);
    const corner=placePlotPair(manual(landscape),0,key,undefined,3,8,{x:sheet.w,y:sheet.h})!.layout.pages[0];
    assert.equal(corner[0].x,corner[1].x);
    assert.ok(corner[0].x+corner[0].w<=sheet.w-12);
    assert.equal(corner[1].y+corner[1].h,sheet.h-46);
    const full = { ...initial,pages:Array.from({length:200},()=>initial.pages[0]) };
    assert.equal(placePlotPair(full,0,key,undefined,1,3),undefined);
    assert.equal(placePlotPair(initial,0,key,undefined,100000,3),undefined);
    assert.equal(placePlotPair(initial,0,key,undefined,0,3),undefined);
    assert.equal(placePlotPair(initial,0,key,undefined,1,0),undefined);
  }
});

test("Dynamic text replaces only the selected range and respects the report text boundary", () => {
  assert.deepEqual(insertReportField("A: sample · tail","operator",3,9),{value:"A: {operator} · tail",position:13});
  assert.deepEqual(insertReportField("孔 ","well",2,2),{value:"孔 {well}",position:8});
  assert.equal(insertReportField("a".repeat(4995),"sample",0,0),undefined);
  assert.equal(insertReportField("a".repeat(4995),"sample",0,3)?.value.length,5000);
});

test("Sample-table choices use captured owners, validated matrices and decoded gain maps", () => {
  const { w, byId } = fixture();
  const [a, b] = w.samples;
  Object.assign(a, {
    original_channels: [{ name: "A" }, { name: "B" }],
    compensation_state: { method: "compensation", channels: [0, 1], matrix: [[1, 0.11], [0.12, 1]] },
    native_acquisition: { channel_gains: { status: "decoded", value: {} } },
  });
  Object.assign(b, {
    native_acquisition: { channel_gains: { status: "decoded", value: { A: 180 } } },
  });
  byId.set("wrong-key", byId.get("a"));
  byId.set("missing", undefined);
  const choices = sampleTableSources(byId);
  assert.deepEqual(choices.gates, [byId.get("a"), byId.get("b")]);
  assert.deepEqual(choices.matrix, [byId.get("a")]);
  assert.deepEqual(choices.gains, [byId.get("b")]);
  assert.deepEqual(sampleTableSources(byId, "b").matrix, []);
  assert.deepEqual(sampleTableSources(byId, "a").gains, []);
  assert.deepEqual(sampleTableSources(byId, "unknown"), {gates: [], matrix: [], gains: []});
  a.gates.push(a.gates[0]);
  a.compensation_state!.matrix[0][1] = NaN;
  Object.assign(b, {native_acquisition: {channel_gains: {status: "invalid"}}});
  assert.deepEqual(sampleTableSources(byId), {gates: [byId.get("b")], matrix: [], gains: []});
});

test("Report tables never cover earlier objects or lose rows on portrait or landscape paper", () => {
  for (const landscape of [true, false]) {
    for (const kind of ["gates", "matrix", "gains"] as const) {
      const doc = manual(landscape);
      const sheet = sheetSize(landscape);
      const full = reportItem("box", {x:12, y:46, w:sheet.w-24, h:sheet.h-92});
      doc.pages[0].push(full);
      doc.pages.push([reportItem("line")]);
      const result = placeSampleTable(doc, 0, kind, "source", 117)!;
      assert.equal(result.page, 1);
      assert.equal(result.layout.pages[0], doc.pages[0]);
      assert.equal(result.layout.pages.at(-1), doc.pages[1]);
      const checked = parseReportTemplate(JSON.stringify(result.layout), "scope");
      const rows = checked.pages.slice(1, -1).flat();
      let total = 0;
      for (const row of rows) {
        assert.ok(row.y + row.h <= sheet.h - 46);
        assert.equal(row.start, total);
        assert.equal(row.kind, kind);
        assert.equal(row.ownerId, "source");
        total += row.limit;
        assert.equal(!!row.followGates, kind === "gates" && total === 117);
      }
      assert.equal(total, 117);
      assert.equal(doc.pages.length, 2);
      assert.equal(placeSampleTable(doc, 0, kind, "source", 0), undefined);
      const limit = { ...doc, pages: Array.from({ length: 200 }, () => [full]) };
      assert.equal(placeSampleTable(limit, 0, kind, "source", 1), undefined);
      const small = manual(landscape);
      small.pages[0].push(reportItem("text", {y: 60, h: 70}));
      const first = placeSampleTable(small, 0, kind, undefined, 1)!;
      assert.equal(first.page, 0);
      const item = parseReportTemplate(JSON.stringify(first.layout)).pages[0][1];
      assert.ok(item.y >= 134);
      assert.equal(item.ownerId, undefined);
    }
  }
});

test("source drawer binds table-only owners by ID and refuses stale or cross-tube data", () => {
  const { w, byId } = fixture();
  const [a,b] = w.samples;
  Object.assign(a, {
    plots: [], gates: [],
    original_channels: [{name: "FL1"}, {name: "FL2"}],
    compensation_state: {method: "compensation", channels: [0,1], matrix: [[1, 0.03], [0.17, 1]]},
    native_acquisition: {channel_gains: {status: "decoded", value: {FL1: 301}}},
  });
  byId.get(a.id)!.plots = [];
  const owners = reportInsertSources(w, byId);
  const matrix = { kind: "matrix" as const, sampleId: a.id };
  const gains = { kind: "gains" as const, sampleId: a.id };
  assert.deepEqual(owners.get(a.id)?.tables, ["matrix", "gains"]);
  assert.equal(insertBinding(owners, matrix, false)?.source.sample, a);
  assert.equal(insertBinding(owners, gains, false)?.source.sample, a);
  assert.notEqual(insertKey(matrix), insertKey(gains));
  assert.equal(insertBinding(reportInsertSources(w, byId, b.id), matrix, true), undefined);
  assert.equal(insertBinding(owners, {...matrix, sampleId: b.id}, true), undefined);
  Object.assign(a, {compensation_state: null, native_acquisition: {channel_gains: {status: "decoded", value: {}}}});
  assert.equal(insertBinding(owners, matrix, true), undefined);
  assert.equal(insertBinding(owners, gains, true), undefined);
  assert.equal(reportInsertSources(w, byId).has(a.id), false);
});

test("explicit table placement follows the pointer, paginates atomically and never replaces a later page", () => {
  for (const landscape of [false, true]) {
    const doc = manual(landscape), sheet = sheetSize(landscape);
    doc.pages.push([reportItem("text", {text: "keep", ownerId:"s1"})]);
    for (const kind of ["matrix", "gains", "gates"] as const) {
      const at = placeSampleTable(doc, 0, kind, "s3", 2, {x: 29.2, y: 215.5})!;
      const item = at.layout.pages[0][0];
      assert.deepEqual([item.x, item.y, item.ownerId, item.kind], [29, 216, "s3", kind]);
      const large = placeSampleTable(doc, 0, kind, "s3", 117, {x: 4000, y: 4000})!;
      assert.equal(large.layout.pages.at(-1), doc.pages[1]);
      const pages = parseReportTemplate(JSON.stringify(large.layout), "scope").pages.slice(0,-1);
      let total = 0;
      for (const [index, rows] of pages.entries()) {
        const row = rows[0];
        assert.equal(row.kind, kind);
        assert.equal(row.start, total);
        assert.ok(row.x + row.w <= sheet.w-12 && row.y + row.h <= sheet.h-46);
        if (index) assert.deepEqual([row.x, row.y], [24, 54]);
        total += row.limit;
      }
      assert.equal(total, 117);
      assert.equal(placeSampleTable(doc, 0, kind, "s3", 1, {x: NaN, y: 25}), undefined);
      const full = {...doc, pages: Array.from({length:200}, () => [])};
      assert.equal(placeSampleTable(full, 0, kind, "s3", 117, {x: 28, y: 55}), undefined);
      const crowded = {...doc, pages: [Array.from({length:120}, () => reportItem("text"))]};
      assert.equal(placeSampleTable(crowded, 0, kind, "s3", 2, {x: 28, y: 55}), undefined);
      assert.equal(doc.pages.length, 2);
      assert.equal(doc.pages[0].length, 0);
    }
  }
});
