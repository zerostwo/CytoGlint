import { test } from "node:test";
import assert from "node:assert/strict";
import { reportFormat, reportItem, parseReportTemplate, type ReportLayout } from "../src/report-layout.ts";
import { reportPlotKey, reportGateKey } from "../src/report-bindings.ts";
import { fileReport } from "../src/report-transfer.ts";
import {
  scopeMembers,
  unavailableScopeItems,
  hasReportScope,
  copyScopeReport,
  applyScopeReport,
  previewScopeReport,
  fileScopeReport,
  exportScopeReport,
  archiveScopeReports,
  readScopeReports,
} from "../src/scope-transfer.ts";
import type { Sample, Workspace } from "../src/types";

function sample(id: string): Sample {
  return {
    id,
    name: "file " + id,
    display_name: "tube " + id,
    events: 125873,
    channels: [
      { name: "FSC-A", label: "Size" },
      { name: "SSC-A", label: null },
    ],
    gates: [
      { id: "g" + id, name: "Parent", parent_id: null },
      { id: "p" + id, name: "Population", parent_id: "g" + id },
    ],
    plots: [
      {
        id: "plot" + id,
        name: "Scatter " + id,
        kind: "scatter",
        visible: true,
        settings: { x: 0, y: 1 },
        population_gate_id: "p" + id,
      },
    ],
    compensation_state: {
      method: "compensation",
      channels: [0, 1],
      matrix: [
        [1, 0.27354],
        [0, 1],
      ],
    },
    native_acquisition: { channel_gains: { status: "decoded", value: { "FSC-A": 181782 } } },
  } as unknown as Sample;
}
function workspace(): Workspace {
  return {
    samples: ["a", "b", "c", "d", "e", "f"].map(sample),
    experiment_hierarchy: {
      name: "Project A",
      nodes: [
        { id: "A", kind: "specimen", name: "Alpha", sample_ids: ["b", "a"] },
        { id: "B", kind: "specimen", name: "Beta", sample_ids: ["d", "c", "e"] },
        { id: "C", kind: "specimen", name: "Gamma", sample_ids: ["f"] },
        { id: "G", kind: "group", name: "Group", sample_ids: [] },
      ],
    },
  } as Workspace;
}
const plot = (id: string) => reportPlotKey(id, "plot" + id);
const gate = (id: string) => reportGateKey(id, "p" + id, "g" + id);
function doc(): ReportLayout {
  return {
    format: reportFormat,
    landscape: false,
    header: "{reportTitle} · {experiment} · {sampleCount}",
    footer: "FlowForge   ·   {page} / {pages}",
    pages: [
      [
        reportItem("plot", { ownerId: "a", text: plot("a") }),
        reportItem("box"),
        reportItem("text", { ownerId: "b", text: "{specimen} · {sample} · {file}" }),
      ],
      [
        reportItem("gates", { ownerId: "b", gateRows: [gate("b")] }),
        reportItem("plotStats", { ownerId: "a", text: plot("a") }),
        reportItem("matrix", { ownerId: "b" }),
        reportItem("gains", { ownerId: "a" }),
      ],
    ],
  };
}
const picture = () => reportItem("picture", { text: "data:image/png;base64,AA==" });
const imported = (w: Workspace) => fileScopeReport(exportScopeReport(doc(), w, "A", false), false);

test("resolve scopes in exact tree and file order, never shift through a missing or ambiguous member", () => {
  const w = workspace();
  assert.deepEqual(
    scopeMembers(w, "A").map((s) => s.id),
    ["b", "a"],
  );
  assert.deepEqual(scopeMembers(w, "@file"), w.samples);
  assert.deepEqual(scopeMembers(w, "G"), []);
  assert.deepEqual(scopeMembers(w, "invalid"), []);
  const n = w.experiment_hierarchy!.nodes;
  n[0].sample_ids[0] = "?";
  assert.deepEqual(scopeMembers(w, "A"), []);
  n[0].sample_ids = ["a", "a"];
  assert.deepEqual(scopeMembers(w, "A"), []);
  n[0].sample_ids = ["a", "c"];
  assert.deepEqual(scopeMembers(w, "A"), []);
  n[0].sample_ids = ["a"];
  n.push(n[0]);
  assert.deepEqual(scopeMembers(w, "A"), []);
  w.samples.push(w.samples[0]);
  assert.deepEqual(scopeMembers(w, "@file"), []);
});

test("scope parser rejects unowned text/data, owner-bound decoration and single-sample imports", () => {
  const d = doc(),
    raw = JSON.stringify(d);
  assert.throws(() => parseReportTemplate(raw));
  assert.throws(() => fileReport(raw, false));
  assert.equal(parseReportTemplate(raw, "scope").pages[0][2].ownerId, "b");
  for (const item of d.pages.flat()) {
    const old = item.ownerId;
    item.ownerId = old ? undefined : "b";
    assert.throws(() => parseReportTemplate(JSON.stringify(d), "scope"));
    item.ownerId = old;
  }
  d.pages[0][2].ownerId = "d";
  assert.throws(() => copyScopeReport(d, workspace(), "A", true), /范围外/);
});

test("detached clipboard maps mixed pages by specimen order, whole gate paths and plots, preserving styles", () => {
  const w = workspace(),
    d = doc();
  const clip = copyScopeReport(d, w, "A", false);
  assert.deepEqual(
    [clip.kind, clip.name, clip.pages, clip.staticContent, clip.sourceId],
    ["specimen", "Alpha", 2, false, "A"],
  );
  assert.doesNotMatch(clip.raw, /125873|0\.27354|181782/);
  w.samples[0].gates[0].name = "changed";
  d.pages[0][0].text = "changed";
  const { layout, rows, extra } = previewScopeReport(clip, w, "B", false);
  assert.deepEqual(
    rows.map((r) => [r.sourceId, r.targetId, r.index]),
    [
      ["b", "d", 0],
      ["a", "c", 1],
    ],
  );
  assert.equal(extra, 1);
  assert.equal(layout.header, d.header);
  assert.deepEqual(
    layout.pages.map((p) => p.map((i) => i.ownerId)),
    [
      ["c", undefined, "d"],
      ["d", "c", "d", "c"],
    ],
  );
  assert.equal(layout.pages[0][0].text, plot("c"));
  assert.equal(layout.pages[1][1].text, plot("c"));
  assert.deepEqual(layout.pages[1][0].gateRows, [gate("d")]);
  const again = applyScopeReport(clip, w, "B", false);
  assert.notEqual(layout.pages[0][1].id, again.pages[0][1].id);
  assert.throws(() => previewScopeReport(clip, w, "C", true), /#2.*缺少对应样本/);
  const onlyFirst = doc();
  onlyFirst.pages = onlyFirst.pages.map((p) => p.filter((i) => i.ownerId !== "a"));
  onlyFirst.pages[0].push(picture());
  const short = copyScopeReport(onlyFirst, w, "A", true);
  assert.equal(short.staticContent, true);
  assert.equal(previewScopeReport(short, w, "C", false).extra, 0);
});

test("file and specimen templates are separate and cannot import as sample reports", () => {
  const w = workspace(),
    d = doc();
  d.pages[0][2].text = "Fixed text";
  const clip = fileScopeReport(exportScopeReport(d, w, "@file", true), false);
  assert.equal(clip.staticContent, true);
  assert.equal(clip.sourceId, undefined);
  assert.equal(clip.kind, "file");
  assert.throws(() => fileReport(clip.raw, false));
  assert.throws(() => fileScopeReport(JSON.stringify(d), true), /模板/);
  assert.throws(() => applyScopeReport(clip, w, "A", false), /interchanged/);
  assert.throws(() => applyScopeReport(imported(w), w, "@file", true), /不能互换/);
  w.samples.reverse();
  const result = previewScopeReport(clip, w, "@file", false);
  assert.deepEqual(
    result.rows.map((r) => r.targetId),
    ["f", "e"],
  );
  assert.equal(result.layout.pages[0][0].text, plot("f"));
});

test("identical local IDs in another project never bypass gate, channel and availability checks", () => {
  const w = workspace(),
    clip = imported(w);
  const same = applyScopeReport(clip, w, "A", false);
  assert.equal(same.pages[0][0].text, plot("a"));
  assert.deepEqual(same.pages[1][0].gateRows, [gate("b")]);
  const a = w.samples[0];
  a.channels[0].label = "Different";
  assert.throws(() => applyScopeReport(clip, w, "A", false), /channels/);
  a.channels[0].label = "Size";
  a.gates[0].name = "Other parent";
  assert.throws(() => applyScopeReport(clip, w, "A", true), /父级/);
  a.gates[0].name = "Parent";
  a.plots[0].visible = false;
  assert.throws(() => applyScopeReport(clip, w, "A", false), /visibility/);
  a.plots[0].visible = true;
  a.plots.push({ ...a.plots[0], id: "duplicate" });
  assert.throws(() => applyScopeReport(clip, w, "A", false), /Several plots/);
  a.plots.pop();
  Reflect.deleteProperty(a, "native_acquisition");
  assert.throws(() => applyScopeReport(clip, w, "A", true), /增益/);
  const b = w.samples[1];
  Reflect.deleteProperty(b, "compensation_state");
  assert.throws(() => applyScopeReport(clip, w, "A", false), /matrix/);
});

test("JSON rejects duplicate index or owner and foreign references before changing any target", () => {
  const w = workspace(),
    clip = imported(w);
  for (const change of [
    (t: any) => (t.owners[1].index = 0),
    (t: any) => (t.owners[1].id = "b"),
    (t: any) => (t.owners[1].links.plots[0].key = plot("b")),
    (t: any) => (t.layout.pages[0][0].text = plot("b")),
    (t: any) => (t.layout.pages[1][0].gateRows = [gate("a")]),
    (t: any) => (t.layout.pages[0][0].ownerId = "foreign"),
    (t: any) => (t.kind = "sample"),
  ]) {
    const source = JSON.parse(clip.raw);
    change(source);
    const raw = JSON.stringify(source);
    assert.throws(() => fileScopeReport(raw, true), /模板/);
    assert.throws(() => applyScopeReport({ ...clip, raw }, w, "B", false), /template/);
  }
});

test("project archives deduplicate images, keep original object links and isolate damaged entries", () => {
  const w = workspace(),
    d = doc();
  d.pages[0].push(picture(), picture());
  const raw = archiveScopeReports(
    w,
    new Map([
      ["A", d],
      ["@file", d],
    ]),
  )!;
  assert.deepEqual(raw.pictures, [picture().text]);
  assert.equal(raw.items[0].layout.pages[0][3].text, "@0");
  assert.equal(d.pages[0][3].text, picture().text);
  w.samples[0].plots[0].visible = false;
  w.experiment_hierarchy!.nodes[0].sample_ids.reverse();
  const opened = readScopeReports(w, JSON.parse(JSON.stringify(raw)));
  assert.equal(opened.skipped, 0);
  assert.equal(opened.docs.get("A")!.pages[0][0].text, plot("a"));
  assert.equal(opened.docs.get("@file")!.pages[0][4].text, picture().text);
  assert.equal(readScopeReports(w, undefined).skipped, 0);
  assert.equal(readScopeReports(w, {}).skipped, 1);
  for (const change of [
    (t: typeof raw) => (t.items[0].layout.pages[0][0].text = plot("b")),
    (t: typeof raw) => (t.items[0].layout.pages[0][3].text = "@01"),
    (t: typeof raw) => (t.items[0].layout.pages[0][2].ownerId = "d"),
    (t: typeof raw) => (t.items[0].layout.pages[1][0].gateRows = [gate("a")]),
    (t: typeof raw) => (t.items[0].kind = "file"),
    (t: typeof raw) => (t.items[0].id = "G"),
  ]) {
    const edited = structuredClone(raw);
    change(edited);
    const read = readScopeReports(w, edited);
    assert.equal(read.skipped, 1);
    assert.deepEqual([...read.docs.keys()], ["@file"]);
  }
  raw.items.push(raw.items[0]);
  assert.equal(readScopeReports(w, raw).skipped, 2);
});

test("fit and table bindings stay project-local and refuse export or foreign fit ownership", () => {
  const w = workspace(),
    d = doc();
  const fit = reportItem("fit", {
    ownerId: "a",
    text: JSON.stringify(["session", "a", "fit", "pa", 0, "watson"]),
  });
  d.pages[0].push(fit);
  assert.throws(() => copyScopeReport(d, w, "A", true), /拟合/);
  const table = reportItem("table", {
    ownerId: "a",
    table: { scope: "a".repeat(64), saved: true, uid: "11111111-1111-1111-1111-111111111111" },
  });
  d.pages[0].push(table);
  const raw = archiveScopeReports(w, new Map([["A", d]]))!;
  const opened = readScopeReports(w, raw).docs.get("A")!;
  assert.equal(opened.pages[0][3].text, fit.text);
  assert.deepEqual(opened.pages[0][4].table, table.table);
  raw.items[0].layout.pages[0][3].ownerId = "b";
  assert.equal(readScopeReports(w, raw).skipped, 1);
  d.pages[0].splice(3, 1);
  assert.throws(() => exportScopeReport(d, w, "A", false), /tables/);
});

test("deleting graphs or moving samples preserves editable placeholders without rebinding later", () => {
  const w = workspace(),
    d = doc();
  const save = () => archiveScopeReports(w, new Map([["A", d]]))!;
  const before = save();
  assert.equal(unavailableScopeItems(w, "A", d), 0);
  w.samples[0].plots = [];
  assert.equal(unavailableScopeItems(w, "A", d), 2);
  const old = readScopeReports(w, before).docs.get("A")!;
  assert.equal(old.pages[0][0].ownerId, "@unavailable:a");
  assert.equal(old.pages[1][1].ownerId, "@unavailable:a");
  assert.equal(old.pages[1][3].ownerId, "a");
  w.experiment_hierarchy!.nodes[0].sample_ids = ["a"];
  w.experiment_hierarchy!.nodes[1].sample_ids.push("b");
  assert.equal(unavailableScopeItems(w, "A", d), 5);
  const archived = save();
  assert.equal(archived.items[0].layout.pages[0][2].ownerId, "@unavailable:b");
  assert.equal(d.pages[0][2].ownerId, "b");
  const restored = readScopeReports(workspace(), archived).docs.get("A")!;
  assert.equal(unavailableScopeItems(workspace(), "A", restored), 5);
  assert.equal(restored.pages[0][0].text, plot("a"));
  assert.equal(restored.pages[0][2].text, d.pages[0][2].text);
  assert.throws(() => copyScopeReport(restored, workspace(), "A", false), /outside/);
  assert.deepEqual(
    readScopeReports(workspace(), archiveScopeReports(workspace(), new Map([["A", restored]]))).docs.get("A")!
      .pages[1][0].gateRows,
    [gate("b")],
  );
  w.experiment_hierarchy!.nodes[0].sample_ids = [];
  assert.equal(hasReportScope(w, "A"), true);
  assert.equal(hasReportScope(w, "G"), false);
  const emptied = readScopeReports(w, save());
  assert.equal(emptied.skipped, 0);
  assert.equal(unavailableScopeItems(w, "A", emptied.docs.get("A")!), 6);
});

test("a repeated logo is validated and archived once even on many pages", () => {
  const w = workspace(),
    d = doc();
  const img = "data:image/png;base64," + "AQ==".slice(0, 2).repeat(200000);
  d.pages = Array.from({ length: 50 }, () => [reportItem("picture", { text: img })]);
  const clean = doc();
  const raw = archiveScopeReports(
    w,
    new Map([
      ["A", d],
      ["@file", clean],
    ]),
  )!;
  assert.ok(JSON.stringify(raw).length < 450000);
  const restored = readScopeReports(w, raw);
  assert.equal(restored.docs.get("A")!.pages[49][0].text, img);
  assert.deepEqual(archiveScopeReports(w, restored.docs), raw);
  raw.pictures = ["https://example.invalid"];
  assert.deepEqual([...readScopeReports(w, raw).docs.keys()], ["@file"]);
});
