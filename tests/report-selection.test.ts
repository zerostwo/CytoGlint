import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseReportSelection,
  reportNamePreview,
  reportPlotBranches,
  plotColumnNames,
  reportGatePaths,
  selectedAutomaticLayout,
  selectedGates,
  type ReportSelection,
} from "../src/report-selection.ts";
import { defaultReportPlotOptions } from "../src/report-plot-options.ts";
import { autoRules, readRules, scopeLayout } from "../src/scope-layout.ts";
import { reportPlotKey, reportGateKey } from "../src/report-bindings.ts";
import { automaticLayout, parseReportTemplate, sheetSize, type ReportLayout } from "../src/report-layout.ts";
import type { Sample, Workspace } from "../src/types";

function fixture() {
  const samples = ["a", "b"].map((id) => ({
    id,
    name: "Tube " + id,
    events: 44,
    channels: [{ name: "FL1" }, { name: "FL2" }],
    plots: [
      {
        id: id + "1",
        name: "Detail",
        kind: "scatter",
        visible: true,
        settings: { x: 0, y: 1 },
        population_gate_id: null,
      },
      {
        id: id + "2",
        name: "Detail",
        kind: "histogram",
        visible: true,
        settings: { x: 1, y: 0 },
        population_gate_id: null,
      },
      {
        id: id + "3",
        name: "Detail",
        kind: "scatter",
        visible: false,
        settings: { x: 0, y: 1 },
        population_gate_id: null,
      },
    ],
    gates: [
      { id: id + "A", name: "Root", parent_id: null },
      { id: id + "B", name: "Other", parent_id: null },
      { id: id + "C", name: "A / B", parent_id: id + "A" },
      { id: id + "D", name: "A / B", parent_id: id + "B" },
    ],
  }));
  samples[1].gates.reverse();
  samples[1].plots.reverse();
  return {
    samples,
    plot_views: samples.flatMap((s) =>
      s.plots.map((p) => ({ id: p.id, sample_id: s.id, data: { available: true }, gates: [] })),
    ),
  } as unknown as Workspace;
}
const path = (...names: string[]) => JSON.stringify(names);
const refs = (s: Sample) => s.plots.filter((p) => p.visible).map((p) => reportPlotKey(s.id, p.id));
const comparable = (layout: ReportLayout) => layout.pages.map((p) => p.map(({ id: _, ...r }) => r));
const allColumns = [...plotColumnNames.keys(), "unit"];
test("Read old auto rules unchanged, preserve empty lists and reject unknown or incoherent filters", () => {
  assert.deepEqual(readRules({ ...autoRules }), autoRules);
  const selection = {
    plots: [],
    gatePaths: [path("Root", "A / B")],
    plotColumns: allColumns,
    gateColumns: [],
  };
  const rules = { ...autoRules, selection, appearance: defaultReportPlotOptions };
  assert.deepEqual(readRules(JSON.parse(JSON.stringify(rules))), rules);
  assert.equal(readRules({ ...rules, appearance: { gateName: true } }), undefined);
  for (const bad of [
    null,
    [],
    {},
    true,
    { plots: [], plotNames: [] },
    { plots: ["a"] },
    { plots: [path("a", "b", "c")] },
    { plotNames: [""] },
    { plotNames: ["A", "A"] },
    { plotNames: Array(2) },
    { plotColumns: ["unit"] },
    { plotColumns: ["absolute"] },
    { plotColumns: ["y.p99"] },
    { gateColumns: ["constructor"] },
    { gatePaths: ["[]"] },
    { gatePaths: ['[ "x" ]'] },
    { gatePaths: [path("A", "")] },
    { bad: [] },
  ]) {
    assert.equal(parseReportSelection(bad), undefined);
    assert.equal(readRules({ ...autoRules, selection: bad }), undefined);
  }
});

test("Explicit IDs stay local across renaming. Exact names include all matching visible views, not near matches", () => {
  const w = fixture(),
    s = w.samples[0],
    key = refs(s)[0];
  const plots = (selection: ReportSelection) =>
    scopeLayout(w, w.samples, true, { ...autoRules, selection })
      .doc.pages.flat()
      .filter((r) => r.kind === "plot")
      .map((r) => r.text);
  assert.deepEqual(plots({ plotNames: ["Detail"] }), w.samples.flatMap(refs));
  assert.deepEqual(plots({ plotNames: ["detail"] }), []);
  assert.deepEqual(plots({ plots: [] }), []);
  assert.deepEqual(plots({ plots: [key] }), [key]);
  s.plots[0].name = "Renamed";
  assert.deepEqual(plots({ plots: [key] }), [key]);
  assert.deepEqual(plots({ plotNames: ["Detail"] }), w.samples.flatMap(refs).slice(1));
  w.plot_views[0].data.available = false;
  assert.deepEqual(plots({ plots: [key] }), []);
  s.plots.push(s.plots[1]);
  assert.deepEqual(plots({ plots: [refs(s)[1]] }), []);
});

test("Match full ancestral names with different IDs and gate order; duplicate, cyclic and missing ancestors never borrow a row", () => {
  const w = fixture();
  const selection = { gatePaths: [path("Root", "A / B")], gateColumns: ["gate", "count"] };
  const gates = scopeLayout(w, w.samples, false, { ...autoRules, selection })
    .doc.pages.flat()
    .filter((x) => x.kind === "gates");
  assert.equal(gates.length, 2);
  for (const [i, s] of w.samples.entries()) {
    assert.deepEqual(gates[i].gateRows, [reportGateKey(s.id, s.id + "C", s.id + "A")]);
    assert.deepEqual(gates[i].columns, ["gate", "count"]);
  }
  const s = w.samples[0];
  for (const parent of ["missing", "aC", "aA"]) {
    s.gates[0].parent_id = parent;
    assert.equal(reportGatePaths(s)[2], undefined);
    assert.equal(selectedGates(s, selection).length, 0);
  }
  s.gates[0].parent_id = null;
  s.gates[1].name = "Root";
  assert.ok(reportGatePaths(s).every((p) => p === undefined));
  s.gates[1].name = "Other";
  s.gates.push({ ...s.gates[2], id: "dup" });
  assert.equal(selectedGates(s, selection).length, 0);
});

test("Single sample follows original defaults exactly, omits histogram Y only, preserves fit references and clear-all", () => {
  const s = fixture().samples[0],
    plots = refs(s),
    stats = { plots: new Map(plots.map((k) => [k, 2])), fits: ["test-fit"] };
  const make = (q?: ReportSelection) => selectedAutomaticLayout(s, q, plots, s.gates.length, 2, false, stats);
  assert.deepEqual(comparable(make()), comparable(automaticLayout(plots, s.gates.length, 2, false, stats)));
  const hidden = make({ plots: [], gateColumns: [] }).pages.flat();
  assert.deepEqual(
    hidden.map((i) => [i.kind, i.text]),
    [["fit", "test-fit"]],
  );
  const items = make({ plotColumns: ["y.median"], gatePaths: [] }).pages.flat();
  assert.equal(items.filter((r) => r.kind === "gates").length, 0);
  assert.deepEqual(
    items.filter((r) => r.kind === "plotStats").map((r) => [r.text, r.columns]),
    [[plots[0], ["y.median"]]],
  );
  assert.equal(items.filter((r) => r.kind === "plot").length, 2);
  assert.equal(
    make({ plotColumns: [] })
      .pages.flat()
      .filter((r) => r.kind === "plotStats").length,
    0,
  );
  assert.equal(selectedAutomaticLayout(s, { gatePaths: [path("Root")] }, [], 0, 1).pages.flat().length, 0);
});
function bounds(layout: ReportLayout, scope: boolean) {
  const size = sheetSize(layout.landscape);
  parseReportTemplate(JSON.stringify(layout), scope ? "scope" : "sample");
  for (const page of layout.pages) {
    assert.ok(page.length > 0);
    for (const [i, r] of page.entries()) {
      assert.ok(r.x >= 12 && r.y >= 46 && r.x + r.w <= size.w - 12 && r.y + r.h <= size.h - 46);
      for (const q of page.slice(i + 1))
        assert.ok(q.x >= r.x + r.w || r.x >= q.x + q.w || q.y >= r.y + r.h || r.y >= q.y + q.h, "overlap");
    }
  }
}
test("Very wide selections and tall tables paginate by actual available space and keep all selected rows exactly once", () => {
  const w = fixture(),
    s = w.samples[0];
  s.gates = Array.from({ length: 120 }, (_, i) => ({ ...s.gates[0], id: "g" + i, name: "Gate " + i }));
  const keys = refs(s);
  const desired = s.gates.filter((_, i) => i % 3 !== 1);
  const selection = { gatePaths: desired.map((g) => path(g.name)), plotColumns: allColumns };
  for (const landscape of [false, true])
    for (const perRow of [1, 2, 3, 4]) {
      const sample = selectedAutomaticLayout(s, selection, keys, 120, perRow, landscape, {
        plots: new Map(keys.map((k) => [k, 24])),
      });
      const scope = scopeLayout(w, [s], false, {
        ...autoRules,
        landscape,
        perRow,
        selection,
        acquisition: true,
      }).doc;
      for (const layout of [sample, scope]) {
        bounds(layout, layout === scope);
        const items = layout.pages.flat();
        assert.deepEqual(
          items.filter((i) => i.kind === "gates").flatMap((i) => i.gateRows),
          desired.map((g) => reportGateKey(s.id, g.id, null)),
        );
        for (const item of items.filter((i) => i.kind === "plotStats")) {
          assert.equal(item.columns?.includes("absolute"), item.columns?.includes("unit"));
          assert.ok(item.columns?.includes("gate"));
          if (item.text === keys[1]) assert.ok(item.columns?.every((c) => !c.startsWith("y.")));
        }
      }
      for (const key of keys) {
        const stats = sample.pages.flat().filter((i) => i.kind === "plotStats" && i.text === key);
        for (const col of allColumns.filter(
          (col) => col !== "gate" && (key !== keys[1] || !col.startsWith("y.")),
        )) {
          const parts = stats.filter((p) => p.columns?.includes(col));
          assert.deepEqual(
            parts.map((p) => [p.start, p.limit]),
            [
              [0, 10],
              [10, 10],
              [20, 4],
            ],
          );
        }
      }
    }
});

test("review by name keeps all exact duplicates across samples without mutating scoped choices", () => {
  const rows = ["One", "one", "One ", "One", "One", "Two"].map((name, i) => ({
    key: reportPlotKey("s" + Math.floor(i/2), "p" + i), name,
  }));
  const selection = { plots: [rows[0].key, rows[4].key], gateColumns: ["count"], plotColumns: ["gate"] };
  const before = structuredClone(selection);
  const preview = reportNamePreview(rows, selection)!;
  assert.deepEqual(preview.next, { gateColumns: ["count"], plotColumns: ["gate"], plotNames: ["One"] });
  assert.deepEqual(preview.matches.map(row => row.key), [rows[0].key,rows[3].key,rows[4].key]);
  assert.deepEqual([...preview.selected], selection.plots);
  assert.deepEqual(selection,before);
  assert.deepEqual(parseReportSelection(preview.next),preview.next);
});

test("review never silently drops an unavailable, ambiguous or unnamed plot", () => {
  const key = reportPlotKey("x","1");
  const row = { key, name: "A" };
  assert.equal(reportNamePreview([row], { plots: [key,"missing"] }), undefined);
  assert.equal(reportNamePreview([row,row], { plots: [key] }), undefined);
  assert.equal(reportNamePreview([row], { plots: [key,key] }), undefined);
  for (const name of ["  ", "", undefined, "x".repeat(1025)])
    assert.equal(reportNamePreview([{key,name}], { plots:[key] }), undefined);
  assert.equal(reportNamePreview([row], { plots: [] }), undefined);
  assert.equal(reportNamePreview([row], { plots: [key], plotNames: ["A"] }), undefined);
});

test("grouping uses owners not duplicate captions and never claims an ambiguous or filtered-out tube", () => {
  const rows = ["s1","s1","s2","s3","s4"].map((sampleId,i)=>({sampleId,key:"p"+i}));
  const nodes = [
    {kind:"group",id:"Z",name:"Twin",sample_ids:["s1"]},
    {kind:"specimen",id:"A",name:"Twin",sample_ids:["s1","s3"]},
    {kind:"specimen",id:"B",name:"Twin",sample_ids:["s2","s3"]},
  ];
  const [a,b,rest] = reportPlotBranches(rows, nodes);
  assert.equal(a.specimen?.id,"A");
  assert.deepEqual(a.tubes.get("s1"),rows.slice(0,2));
  assert.equal(b.specimen?.id,"B");
  assert.deepEqual(b.rows,[rows[2]]);
  assert.equal(rest.specimen,undefined);
  assert.deepEqual([...rest.tubes.keys()],["s3","s4"]);
  const filtered = reportPlotBranches(rows.slice(1,2),nodes);
  assert.equal(filtered.length,1);
  assert.deepEqual(filtered[0].rows,[rows[1]]);
});
