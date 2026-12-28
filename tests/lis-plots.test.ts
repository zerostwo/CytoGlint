import assert from "node:assert/strict";
import test from "node:test";
import { lisImageFiles, lisPlotPlan, type LisImageFormat } from "../src/lis-plots.ts";
import { LisSaveError } from "../src/lis-save.ts";
import { reportPlotKey } from "../src/report-bindings.ts";
import { reportFormat, reportItem, type ReportLayout } from "../src/report-layout.ts";
import { archiveReports } from "../src/report-library.ts";
import { rememberReportPlots } from "../src/report-plot-list.ts";
import { sampleOptionKey } from "../src/report-preferences.ts";
import { archiveBook } from "../src/scope-book.ts";
import { autoRules } from "../src/scope-layout.ts";
import type { Workspace } from "../src/types";

function workspace(): Workspace {
  const samples = ["s1", "s2", "s3"].map(id => ({
    id, name: "Repeated", events: 12, gates: [{ id: "gate", available: true }],
    original_channels: [{ name: "A", range: 100 }],
    plots: ["x", "y"].map((plot, order) => ({
      id: plot, order, name: order ? "Detail" : "Overview",
      visible: true, kind: "scatter", population_gate_id: "gate",
    })),
  }));
  return {
    samples,
    active_id: "s3",
    experiment_hierarchy: { nodes: [
      { kind: "specimen", id: "spec", name: "../Well", sample_ids: ["s1", "s2"] },
      { kind: "specimen", id: "other", name: "Other", sample_ids: ["s3"] },
    ] },
    plot_views: samples.flatMap(s => s.plots.map(p => ({
      sample_id: s.id, id: p.id, gates: [],
      data: { available: true, bounds: [0, 1, 0, 1], sample_id: s.id, plot_id: p.id },
    }))),
  } as unknown as Workspace;
}
const doc = (...pages: ReportLayout["pages"]): ReportLayout =>
  ({ format: reportFormat, header: "", footer: "", landscape: false, pages });
const plot = (id: string, key: string, scoped = false) =>
  reportItem("plot", { text: reportPlotKey(id, key), ...(scoped ? { ownerId: id } : {}) });
const manual = (w: Workspace, layout = doc([plot("s1", "x")])) => archiveReports(w, new Map([["s1", layout]]));
const auto = (w: Workspace) => archiveBook(w, new Map([["spec", {
  options: { ...autoRules, selection: { plotNames: ["Detail"] } },
}]]));
const entries = () => {
  const w = workspace();
  return lisPlotPlan(w, {}, ["s1", "s2"], undefined, auto(w)).rows.map(r => r.entry);
};

test("LIS report plots bind reopened sample and specimen layouts by owner, respect table order and deduplicate references", () => {
  const w = workspace();
  const sample = manual(w, doc([plot("s1", "x"), reportItem("plotStats", { text: reportPlotKey("s1", "y") })]));
  const specimen = archiveBook(w, new Map([
    ["spec", {
      options: autoRules,
      manual: doc([plot("s1", "x", true), plot("s2", "y", true)], [plot("s2", "y", true)]),
    }],
    ["@file", { options: autoRules, manual: doc([plot("s3", "x", true)]) }],
  ]));
  const { rows, status } = lisPlotPlan(w, {}, ["s2", "s3", "s1"], sample, specimen);
  assert.deepEqual(rows.map(r => r.entry.key), [reportPlotKey("s2", "y"), reportPlotKey("s1", "x")]);
  assert.deepEqual(status, { count: 2, samples: 2, sources: 2, previews: 0 });
  assert.equal(w.active_id, "s3");
  assert.deepEqual(lisPlotPlan(w, {}, ["s2"], sample, specimen).rows.map(r => r.view.sample_id), ["s2"]);
  assert.equal(lisPlotPlan(w, {}, ["s3"], sample, specimen).rows.length, 0);
});

test("LIS automatic reports use saved sample keys and specimen name filters without adding other worksheet plots", () => {
  const w = workspace(), options = auto(w)!;
  options.rules!.push({
    key: sampleOptionKey("s1"), options: { ...autoRules, selection: { plots: [reportPlotKey("s1", "x")] } },
  });
  options.rules!.push({ key: "@file", options: autoRules });
  const selection = lisPlotPlan(w, {}, ["s1", "s2", "s3"], undefined, options);
  assert.deepEqual(selection.rows.map(r => r.entry.key), [
    reportPlotKey("s1", "x"), reportPlotKey("s1", "y"), reportPlotKey("s2", "y"),
  ]);
  assert.equal(lisPlotPlan(w, {}, ["s1", "s2", "s3"]).status.count, 0);
  options.rules![1].options.selection!.plots = [reportPlotKey("s2", "x")];
  assert.throws(() => lisPlotPlan(w, {}, ["s1", "s2"], undefined, options));
});

test("LIS completed previews are session-specific and cannot override an empty layout or disabled automatic plots", () => {
  const w = workspace(), session = {};
  rememberReportPlots(session, w, "quick", ["s1"], [{ sampleId: "s1", plotId: "x" }]);
  const current = () => lisPlotPlan(w, session, ["s1"]).status;
  assert.deepEqual(current(), { count: 1, samples: 1, sources: 1, previews: 1 });
  assert.equal(lisPlotPlan(w, {}, ["s1"]).status.count, 0);
  assert.equal(lisPlotPlan(w, session, ["s1"], manual(w, doc([]))).status.count, 0);
  const hidden = archiveBook(w, new Map([["spec", { options: { ...autoRules, plots: false } }]]));
  assert.equal(lisPlotPlan(w, session, ["s1"], undefined, hidden).status.count, 0);
  w.samples[0].events++;
  assert.equal(current().count, 0);
});

test("LIS missing, stale, hidden or mismatched bindings stop the image batch without a fallback", () => {
  const w = workspace(), session = {};
  rememberReportPlots(session, w, "quick", ["s1"], [{ sampleId: "s1", plotId: "y" }]);
  const book = manual(w);
  const check = (owner: Workspace) => lisPlotPlan(owner, session, ["s1"], book);
  for (const change of [
    (x: Workspace) => { x.samples[0].plots.shift(); },
    (x: Workspace) => { x.samples[0].plots[0].visible = false; },
    (x: Workspace) => { x.samples[0].gates[0].available = false; },
    (x: Workspace) => { x.samples[0].plots.push(x.samples[0].plots[0]); },
    (x: Workspace) => { x.plot_views[0].data.sample_id = "s2"; },
    (x: Workspace) => { x.plot_views[0].data.available = false; },
    (x: Workspace) => { x.plot_views.push(x.plot_views[0]); },
  ]) {
    const changed = structuredClone(w);
    change(changed);
    assert.throws(() => check(changed));
  }
  assert.throws(() => lisPlotPlan(w, session, ["s1"], manual(w, doc([plot("s2", "x")]))));
  assert.throws(() => lisPlotPlan(w, session, ["s1", "s1"], book));
  assert.throws(() => lisPlotPlan(w, session, ["old"], book));
  const spec = archiveBook(w, new Map([["spec", {
    options: autoRules, manual: doc([{ ...plot("s1", "x", true), ownerId: "s2" }]),
  }]]));
  assert.throws(() => lisPlotPlan(w, session, ["s1", "s2"], book, spec));
});

test("LIS exports all five raster formats under distinct sample paths, reporting only completed images", async () => {
  const formats: [LisImageFormat, string][] = [
    ["png", "png"], ["jpeg", "jpg"], ["bmp", "bmp"], ["gif", "gif"], ["tiff", "tif"],
  ];
  for (const [format, extension] of formats) {
    const done: number[] = [];
    const files = await lisImageFiles(entries(), format, new AbortController().signal, n => done.push(n),
      async i => new Blob([String(i)], { type: "image/" + format }));
    assert.deepEqual(done, [0, 1, 2]);
    assert.equal(new Set(files.map(f => f.name)).size, 2);
    assert.ok(files.every(f => f.name.endsWith("." + extension) && !f.name.includes("..") && !f.name.startsWith("/")));
    assert.deepEqual(await Promise.all(files.map(f => f.blob.text())), ["0", "1"]);
  }
});

test("LIS cancels an image batch in flight and rejects mislabeled, empty and oversized captures", async () => {
  const controller = new AbortController(), rows = entries();
  const noop = () => {};
  let calls = 0;
  await assert.rejects(lisImageFiles(rows, "png", controller.signal, noop, async () => {
    calls++;
    controller.abort();
    return new Blob(["unused"], { type: "image/png" });
  }), { name: "AbortError" });
  assert.equal(calls, 1);
  const signal = new AbortController().signal;
  for (const fake of [new Blob(["wrong"], { type: "image/jpeg" }), new Blob([], { type: "image/png" })])
    await assert.rejects(lisImageFiles(rows, "png", signal, noop, async () => fake));
  const oversized = { size: 0xffffffff, type: "image/png" } as Blob;
  await assert.rejects(lisImageFiles(rows, "png", signal, noop, async () => oversized), LisSaveError);
});
