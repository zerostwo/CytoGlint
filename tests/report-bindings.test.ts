import assert from "node:assert/strict";
import { test } from "node:test";
import { automaticLayout, parseReportTemplate, reportItem } from "../src/report-layout.ts";
import {
  bindReport,
  reportGateKey,
  reportEditTarget,
  sameReportPlot,
  scopeEditTarget,
  reportPlotKey,
  reportPlotLinks,
  pasteOffset,
} from "../src/report-bindings.ts";
import type { Sample, Workspace } from "../src/types";

function fixture(id = "s1") {
  return {
    id,
    channels: [
      { name: "FITC", label: "CD3" },
      { name: "BV", label: "CD8" },
    ],
    gates: [{ id: "g1", name: "Cells", parent_id: null }],
    plots: ["p1", "p2"].map((id, i) => ({
      id,
      name: "Plot " + (i + 1),
      settings: { x: 0, y: 1 },
      kind: "scatter",
      visible: true,
      population_gate_id: "g1",
    })),
  } as unknown as Sample;
}
const sheet = (sample: Sample) => {
  const keys = reportPlotLinks(sample).map((p) => p.key);
  return automaticLayout(keys, 1, 2, false, { plots: new Map(keys.map((key) => [key, 3])) });
};
test("live plot and statistics links follow only their own plot and sample, even after a rename, channel change and reorder", () => {
  const owner = fixture(),
    layout = sheet(owner);
  const plot = owner.plots[1];
  plot.name = "Edited";
  plot.settings.x = 1;
  owner.plots.reverse();
  owner.gates[0].name = "Changed";
  const a = reportPlotLinks(owner)[0],
    b = reportPlotLinks(fixture("s2"))[1];
  const linked = layout.pages.flat().filter((r) => r.text === a.key);
  assert.deepEqual(
    linked.map((r) => r.kind),
    ["plot", "plotStats"],
  );
  assert.notEqual(a.key, b.key);
  assert.ok(a.portable.includes("Edited") && a.portable.includes("Changed"));
  assert.equal(reportEditTarget(owner, plot, "s1", "s1"), "p2");
  assert.equal(reportEditTarget(owner, plot, "s1", "s2"), undefined);
  assert.equal(reportEditTarget(owner, plot, "s2", "s1"), undefined);
  assert.equal(reportEditTarget(owner, { ...plot, visible: false }, "s1", "s1"), undefined);
  assert.equal(reportEditTarget(owner, { ...plot, kind: "spectrum" }, "s1", "s1"), undefined);
});
test("scoped editing requires an explicit matching owner while a single report remains active-only", () => {
  const owner = fixture();
  const plot = owner.plots[1];
  assert.equal(reportEditTarget(owner, plot, "s1", "s2", "s1"), "p2");
  assert.equal(reportEditTarget(owner, plot, "s1", null, "s1"), "p2");
  assert.equal(reportEditTarget(owner, plot, "s1", "s1", "s2"), undefined);
  assert.equal(reportEditTarget(owner, plot, "s2", "s1", "s1"), undefined);
  assert.equal(reportEditTarget(owner, plot, "s1", "s2"), undefined);
});

test("A live plot can return to the source of its own placement only", () => {
  const item = reportItem("plot", {text: reportPlotKey("s2","p20"), ownerId: "s2"});
  const live = {itemId:item.id,sampleId:"s2",plotId:"p20"};
  assert.equal(sameReportPlot(item, live), true);
  assert.equal(sameReportPlot({...item,ownerId:undefined}, live), true);
  assert.equal(sameReportPlot({...item,x:400,y:500}, live), true);
  for (const replacement of [
    undefined, {...item,id:"another"}, {...item,kind:"plotStats" as const},
    {...item,ownerId:"s1"}, {...item,text:reportPlotKey("s2","p21")},
    {...item,ownerId:undefined,text:reportPlotKey("s1","p20")},
  ]) assert.equal(sameReportPlot(replacement,live),false);
});

test("activate only an unambiguous available source within the selected specimen or file", () => {
  const owner = fixture(), other = fixture("s2");
  other.plots = [];
  const w = {
    samples: [other, owner], active_id: "s2",
    plot_views: [{ id: "p2", sample_id: "s1", data: { sample_id: "s1", plot_id: "p2" } }],
  } as unknown as Workspace;
  const open = () => scopeEditTarget(w, new Set(["s1"]), "s1", "p2");
  assert.equal(open()?.plot, owner.plots[1]);
  assert.equal(scopeEditTarget(w, new Set(["s2"]), "s1", "p2"), undefined);
  assert.equal(scopeEditTarget(w, new Set(["s1", "s2"]), "s2", "p2"), undefined);
  other.plots.push({ ...owner.plots[1], visible: false });
  assert.equal(open(), undefined);
  other.plots = [];
  w.plot_views.push(w.plot_views[0]);
  assert.equal(open(), undefined);
  w.plot_views.pop();
  w.plot_views[0].data.sample_id = "s2";
  assert.equal(open(), undefined);
  w.plot_views[0].data.sample_id = "s1";
  w.plot_views[0].data.available = false;
  assert.equal(open(), undefined);
  w.plot_views[0].data.available = true;
  owner.gates[0].available = false;
  assert.equal(open(), undefined);
  owner.gates[0].available = true;
  owner.plots[1].visible = false;
  assert.equal(open(), undefined);
  owner.plots[1].visible = true;
  owner.plots[1].kind = "spectrum";
  assert.equal(open(), undefined);
  owner.plots.pop();
  assert.equal(open(), undefined);
});

test("template links bind to the chosen sample only, and exclude deleted or forged references", () => {
  const a = fixture(),
    b = fixture("s2"),
    layout = sheet(a);
  const portable = bindReport(layout, a, "export");
  assert.ok(!JSON.stringify(portable).includes("s1"));
  b.plots[0].id = "q1";
  const imported = bindReport(parseReportTemplate(JSON.stringify(portable)), b, "import");
  assert.equal(imported.pages[0][0].text, reportPlotKey("s2", "q1"));
  assert.equal(imported.pages[0][1].text, reportPlotKey("s2", "q1"));
  const liveKey = imported.pages[0][0].text;
  b.plots.shift();
  b.plots[0].name = "Plot 1";
  assert.notEqual(reportPlotLinks(b)[0].key, liveKey);
  assert.equal(bindReport(imported, b, "export").pages[0][0].text, "");
  portable.pages[0][0].text = reportPlotLinks(b)[0].key;
  assert.equal(bindReport(portable, b, "import").pages[0][0].text, "");
});
test("ambiguous plot names do not fall through to ordinal or visible neighbors", () => {
  const sample = fixture(),
    layout = sheet(sample),
    legacy = bindReport(layout, sample, "export");
  sample.plots[1].name = sample.plots[0].name;
  sample.plots[0].visible = false;
  assert.equal(bindReport(legacy, sample, "import").pages[0][0].text, "");
  const saved = bindReport(layout, sample, "export");
  sample.plots.reverse();
  const bound = bindReport(saved, sample, "import");
  assert.equal(bound.pages[0][0].text, reportPlotKey(sample.id, "p1"));
  assert.equal(bound.pages[0][2].text, reportPlotKey(sample.id, "p2"));
});
test("explicit gate filters survive a rename but cannot rebind across parents", () => {
  const owner = fixture(),
    layout = sheet(owner),
    gate = owner.gates[0];
  const item = layout.pages.flat().find((i) => i.kind === "gates")!;
  item.gateRows = [reportGateKey(owner.id, gate.id, null)];
  gate.name = "Renamed";
  const exported = bindReport(layout, owner, "export");
  const filters = exported.pages.flat().at(-1)?.gateRows!;
  assert.deepEqual(filters, [JSON.stringify(["g1", "Renamed", null])]);
  assert.deepEqual(bindReport(exported, owner, "import").pages.flat().at(-1)?.gateRows, item.gateRows);
  gate.parent_id = "different";
  assert.notDeepEqual(bindReport(exported, owner, "import").pages.flat().at(-1)?.gateRows, item.gateRows);
});
test("only the final automatic gate table follows added gates, including after template import", () => {
  const layout = automaticLayout([], 125, 2);
  const rows = parseReportTemplate(JSON.stringify(layout)).pages.flat();
  assert.equal(rows.filter((i) => i.followGates).length, 1);
  assert.equal(rows.at(-1)?.followGates, true);
  assert.throws(() =>
    parseReportTemplate(JSON.stringify({ ...layout, pages: [[reportItem("text", { followGates: true })]] })),
  );
});
test("paste uses the clicked location and keeps the selected group intact at page edges", () => {
  const rows = [
    reportItem("text", { x: 80, y: 64, w: 150, h: 54 }),
    reportItem("text", { x: 140, y: 110, w: 120, h: 70 }),
  ];
  const size = { w: 760, h: 1074 };
  assert.deepEqual(pasteOffset(rows, { x: 100, y: 200 }, size), { x: 20, y: 136 });
  assert.deepEqual(pasteOffset(rows, { x: 1000, y: 1200 }, size), { x: 488, y: 848 });
  assert.deepEqual(pasteOffset(rows, { x: 0, y: 0 }, size), { x: -68, y: -18 });
});
