import assert from "node:assert/strict";
import { test } from "node:test";
import { drawAxisFrame, updateTextStyle, defaultFormat, textStyle, serializeStyle, loadStyle } from "../src/plot-format.ts";
import { objectLeaves, toggleObject, objectRange, sameDefaults, preserveLinkedFormats, formatSelection, applyPlotFormat, formatOptions, namedFormats, formatTargets } from "../src/plot-format-targets.ts";
import type { Workspace } from "../src/types";
import { aliasIdentity } from "../src/channel-aliases.ts";

const plots = [
  { id: "p1", name: "One", kind: "scatter" },
  { id: "p2", name: "Two", kind: "histogram" },
  { id: "p3", name: "One", kind: "scatter" },
];
const workspace = {
  samples: [
    { id: "a", name: "Alpha", location: { plate: "96", well: "B4" },
      channels: [{ name: "X" }, { name: "Y", label: "CD4" }],
      plots: plots.slice(0, 2).map(p => ({ ...p, settings: { x: 0, y: 1 } })) },
    { id: "b", name: "Beta", channels: [], plots: [{ ...plots[2], settings: { x: 0, y: 1 } }] },
  ],
} as unknown as Workspace;
const options = formatOptions(plots, workspace);
const targets = new Set(["p2", "p3", "deleted"]);

test("spectrum format targets show the actual ordered detectors, not unrelated X/Y channels", () => {
  const spec = { id: "p4", name: "Spectrum", kind: "spectrum",
    spectrum: {detectors:["D2-H","D1-H"]}, settings: {x:0,y:1} };
  const sample = workspace.samples[0];
  const w = {samples:[{...sample,plots:[...sample.plots,spec]}]} as unknown as Workspace;
  const all = formatOptions([...plots,spec], w);
  assert.equal(all.at(-1)?.axes, "D2-H · D1-H");
  assert.equal(all.at(-1)?.channels, "D2-H D1-H");
  assert.deepEqual([...formatTargets(all,"p4","same",new Set())],["p4"]);
  assert.deepEqual([...formatTargets(all,"p4","sample",new Set())],["p1","p2","p4"]);
});

test("plot picker resolves owners, locations and axes and restricts IDs to the live workspace", () => {
  assert.equal(options[0].owner, "96 B4 · Alpha");
  assert.equal(options[0].axes, "X × CD4");
  assert.equal(options[1].axes, "X");
  assert.equal(options[2].owner, "Beta");
  assert.deepEqual([...formatTargets(options, "p1", "one", targets)], ["p1"]);
  assert.deepEqual([...formatTargets(options, "p1", "same", targets)], ["p1", "p3"]);
  assert.deepEqual([...formatTargets(options, "p1", "sample", targets)], ["p1", "p2"]);
  assert.deepEqual([...formatTargets(options, "p1", "all", targets)], ["p1", "p2", "p3"]);
  assert.deepEqual([...formatTargets(options, "p1", "selected", targets)], ["p2", "p3"]);
  assert.equal(formatTargets(options, "p1", "selected", new Set()).size, 0);
  assert.equal(formatTargets(options, "missing", "all", targets).size, 0);
});

test("transfer a branch without copying backgrounds, other text or unrelated weights", () => {
  const source = { ...defaultFormat, size: 11, grid: false, weight: 2,
    objects: { xLabel: { font: "Verdana", visible: false }, yTicks: { weight: 3 } } };
  const destination = { ...defaultFormat, grid: true, weight: 4, point: "#778899",
    objects: { gateLabel: { size: 12 }, yLabel: { bold: true }, xTicks: { weight: 1.5 } } };
  const next = applyPlotFormat(destination, { value: source, targets, object: "xAxis" });
  assert.equal(next.grid, true);
  assert.equal(next.weight, 4);
  assert.equal(next.point, "#778899");
  assert.deepEqual(next.objects?.gateLabel, { size: 12 });
  assert.deepEqual(next.objects?.yLabel, { bold: true });
  assert.equal(next.objects?.yTicks, undefined);
  assert.equal(next.objects?.xTicks?.weight, 2);
  assert.equal(next.objects?.xLabel?.font, "Verdana");
  assert.equal(next.objects?.xLabel?.visible, false);
  assert.equal(next.objects?.xLabel?.size, 11);
  assert.equal(destination.objects.xTicks.weight, 1.5);
  assert.deepEqual(loadStyle(serializeStyle(next)), next);
  assert.equal(applyPlotFormat(destination, { value: source, targets }), source);
});

test("copied automatic colors resolve on the destination and retain hidden manual swatches", () => {
  const value = { ...defaultFormat, text: "#556677", objects: {
    title: { autoColor: true as const, visible: true },
    gateLabel: { autoColor: true as const, text: "#112233" },
  } };
  const got = applyPlotFormat(defaultFormat, { value, targets, object: "all" });
  assert.equal(textStyle(got, "title", "#998877").text, "#998877");
  assert.equal(textStyle(got, "gateLabel", "#aabbcc").text, "#aabbcc");
  assert.equal(got.objects?.gateLabel?.text, "#112233");
  assert.equal(got.objects?.title?.text, "#556677");
  assert.equal(got.objects?.title?.visible, true);
  assert.deepEqual(loadStyle(serializeStyle(got)), got);
});

test("a valid imported plot size retains full precision when copied to a leaf", () => {
  const value = { ...defaultFormat, size: 8.249999999999998 };
  const got = applyPlotFormat(defaultFormat, { targets, value, object: "gateLabel" });
  assert.equal(loadStyle(serializeStyle(got)).objects?.gateLabel?.size, value.size);
  for (const size of [null, 0, 5.99999, 20.01, "8.25"]) {
    const invalid = JSON.parse(serializeStyle(got));
    invalid.format.objects.gateLabel.size = size;
    assert.throws(() => loadStyle(JSON.stringify(invalid)));
  }
});

test("picker captions use current aliases and keep original channel names searchable", () => {
  const s = workspace.samples[0];
  const aliases = new Map([[s.id, { identity: aliasIdentity(s), values: new Map([[1, "Lymphocytes"]]) }]]);
  const options = formatOptions(plots, workspace, aliases);
  assert.equal(options[0].axes, "X × Lymphocytes");
  assert.equal(options[0].channels, "X Y CD4");
});


test("All text reflects actual overrides and permits applying the base preset again", () => {
  const original = structuredClone(defaultFormat);
  let f = updateTextStyle(original, "xAxis", "size", 11);
  f = updateTextStyle(f, "xAxis", "font", "Georgia");
  f = updateTextStyle(f, "xAxis", "bold", true);
  f = updateTextStyle(f, "xAxis", "weight", 2.5);
  const { mixed } = formatSelection(f, "all");
  assert.ok(mixed("size") && mixed("weight") && mixed("font") && mixed("bold"));
  assert.equal(mixed("italic"), false);
  assert.equal(formatSelection(f, "xAxis").current.size, 11);
  assert.equal(formatSelection(f, "xAxis").mixed("weight"), false);
  const reset = updateTextStyle(f, "all", "size", 8);
  assert.equal(formatSelection(reset, "all").mixed("size"), false);
  assert.equal(formatSelection(reset, "xAxis").current.size, 8);
  assert.equal(formatSelection(reset, "all").mixed("font"), true);
  assert.deepEqual(original, defaultFormat);
});

test("Uniform leaf overrides are displayed precisely even if the global default differs", () => {
  let f = structuredClone(defaultFormat);
  for (const target of ["title", "gateLabel", "axes"] as const)
    f = updateTextStyle(f, target, "size", 8.1234567);
  const summary = formatSelection(f, "all");
  assert.equal(summary.current.size, 8.1234567);
  assert.equal(summary.mixed("size"), false);
  assert.equal(f.size, 8);
  assert.equal(loadStyle(serializeStyle(f)).objects?.yTicks?.size, 8.1234567);
});

test("Spectrum excludes unavailable leaves from mixed values and visibility", () => {
  let f = updateTextStyle(defaultFormat, "xLabel", "size", 13);
  f = updateTextStyle(f, "gateLabel", "size", 15);
  assert.equal(formatSelection(f, "all").mixed("size"), true);
  assert.equal(formatSelection(f, "all", true).mixed("size"), false);
  assert.equal(formatSelection(f, "labels", true).current.size, defaultFormat.size);
  assert.equal(formatSelection(f, "xAxis", true).ids.join(), "xTicks");
});

test("only axes sharing color and weight can use a joined frame", () => {
  const traces: unknown[] = [];
  const recorder = {
    strokeStyle: "", lineWidth: 1, path: [] as number[],
    beginPath() {this.path=[];},
    moveTo(x:number,y:number) {this.path.push(x,y);},
    lineTo(x:number,y:number) {this.path.push(x,y);},
    stroke() {traces.push([this.strokeStyle,this.lineWidth,this.path]);},
    strokeRect(...rect:number[]) {traces.push(rect);},
  };
  const ctx = recorder as unknown as CanvasRenderingContext2D;
  drawAxisFrame(ctx, defaultFormat, 4, 5, 48, 56);
  assert.deepEqual(traces, [[4,5,44,51]]);
  for (const frame of [true,false]) {
    traces.length=0;
    const objects = {xTicks:{text:"#110000",weight:2},yTicks:{text:"#000011",weight:2}};
    drawAxisFrame(ctx, {...defaultFormat,frame,objects}, 4, 5, 48, 56);
    assert.deepEqual(traces, [
      ["#110000",2,frame?[4,56,48,56,4,5,48,5]:[4,56,48,56]],
      ["#000011",2,frame?[4,5,4,56,48,5,48,56]:[4,5,4,56]],
    ]);
  }
});

test("object-only defaults combine the requested axis with existing preferences, not the source plot", () => {
  const preferences = { ...defaultFormat, point: "#11ee99", grid: true, weight: 4,
    objects: { yTicks: {size: 9, weight: 3}, gateLabel: {italic:true} } };
  const local = updateTextStyle({...defaultFormat, weight:2, title:true}, "xAxis", "size", 12);
  const before = structuredClone(preferences);
  const next = applyPlotFormat(preferences, {targets, value:local, object:"xAxis"});
  assert.deepEqual(preferences, before);
  assert.equal(next.point, preferences.point);
  assert.equal(next.grid, true);
  assert.equal(next.title, false);
  assert.equal(next.weight, 4);
  assert.deepEqual(next.objects?.gateLabel, preferences.objects.gateLabel);
  assert.deepEqual(next.objects?.yTicks, preferences.objects.yTicks);
  assert.equal(next.objects?.xTicks?.weight, 2);
  assert.equal(next.objects?.xTicks?.size, 12);
  assert.equal(next.objects?.xLabel?.size, 12);
  assert.deepEqual(loadStyle(serializeStyle(next)), next);
});

test("selected text only reports both axis widths without mixing in unrelated line widths", () => {
  const axes = updateTextStyle(defaultFormat, "axes", "weight", 3);
  const selected = formatSelection(axes, "all", false, true);
  assert.equal(selected.current.weight, 3);
  assert.equal(selected.mixed("weight"), false);
  assert.equal(formatSelection(axes, "all").mixed("weight"), true);
  const mixed = updateTextStyle(axes, "xTicks", "weight", 2);
  assert.equal(formatSelection(mixed, "all", false, true).mixed("weight"), true);
});

test("spectrum-only parent defaults preserve objects unavailable in that editor", () => {
  const preferences = { ...defaultFormat, objects: { xLabel: {size: 11}, gateLabel: {italic:true} } };
  const local = { ...defaultFormat, size: 18 };
  const next = applyPlotFormat(preferences, {targets, value:local, object:"all", spectrumOnly:true});
  assert.deepEqual(next.objects?.xLabel, preferences.objects.xLabel);
  assert.deepEqual(next.objects?.gateLabel, preferences.objects.gateLabel);
  assert.equal(next.objects?.xTicks?.size, 18);
  assert.equal(next.objects?.yLabel?.size, 18);
});

test("new-plot defaults treat reordered overrides as a no-op and keep inheritance changes", () => {
  const a = { ...defaultFormat, objects: { title: { size: 11, italic: true }, yTicks: { weight: 1 } } };
  const b = { ...defaultFormat, objects: { yTicks: { weight: 1 }, title: { italic: true, size: 11 } } };
  const old = new Map();
  assert.equal(sameDefaults(a, b), true);
  assert.equal(preserveLinkedFormats(old, plots, a, b), old);
  assert.equal(sameDefaults(a, { ...a, grid: !a.grid }), false);
  assert.equal(sameDefaults(a, { ...b, objects: { title: b.objects.title } }), false);
  assert.equal(sameDefaults(a, { ...a, objects: { ...a.objects, yTicks: { weight: 3 } } }), false);
});

test("format for future plots retains workspace titles, custom formats and remembered palettes", () => {
  const visible = { ...defaultFormat, title: true };
  const override = { format: { ...defaultFormat, gradient: "gray" as const }, previous: "viridis" as const };
  const styles = new Map([["p2", override]]);
  const pinned = preserveLinkedFormats(styles, plots, visible, { ...defaultFormat, size: 14 });
  assert.equal(styles.size, 1);
  assert.equal(pinned.get("p2"), override);
  assert.equal(pinned.get("p1")?.format, visible);
  assert.equal(pinned.get("p3")?.format.title, true);
  assert.equal(pinned.has("p4"), false);
  assert.equal(preserveLinkedFormats(pinned, plots, visible, defaultFormat), pinned);
});

test("named format targets use local identities even for identical captions and channels", () => {
  const catalog = [
    { ...options[0], name: "Twin", gate: "P1" },
    { ...options[0], id: "p:2", name: "Twin", gate: "P1" },
    { ...options[0], id: "p5", name: "Solo" },
    { ...options[2], name: "Twin" },
  ];
  const rows = namedFormats(catalog, "p1");
  assert.deepEqual(rows.map(r => r.label), ["#1 · Twin · X × CD4 · P1", "#2 · Twin · X × CD4 · P1", "Solo"]);
  assert.deepEqual(rows.map(r => r.value), ["one", "plot:p:2", "plot:p5"]);
  assert.equal(rows[1].hint, "96 B4 · Alpha · Twin · X × CD4 · P1");
  assert.deepEqual([...formatTargets(catalog, "p1", "plot:p:2", targets)], ["p:2"]);
  assert.deepEqual([...formatTargets(catalog, "p1", "selected", targets)], ["p3"]);
});

test("named target is unavailable for a different sample, missing plot or absent owner", () => {
  assert.equal(formatTargets(options, "p1", "plot:p3", targets).size, 0);
  assert.equal(formatTargets(options, "p1", "plot:unknown", targets).size, 0);
  assert.equal(formatTargets(options, "p3", "plot:p2", targets).size, 0);
  const noOwners = formatOptions(plots);
  assert.equal(namedFormats(noOwners, "p1").length, 0);
  assert.equal(formatTargets(noOwners, "p1", "plot:p2", targets).size, 0);
  assert.deepEqual([...formatTargets(noOwners, "p1", "one", targets)], ["p1"]);
});

test("disjoint object selections split partially covered parents without duplicate leaves", () => {
  assert.equal(toggleObject("all", "title"), "title");
  const combined = toggleObject("xAxis", "gateLabel");
  assert.deepEqual(combined, ["xAxis","gateLabel"]);
  const half = toggleObject(combined, "xLabel");
  assert.deepEqual(half, ["xTicks","gateLabel"]);
  assert.equal(toggleObject(half, "gateLabel"), "xTicks");
  assert.equal(toggleObject("gateLabel", "gateLabel"), "gateLabel");
  assert.deepEqual(toggleObject("xAxis", "labels"), ["xTicks","labels"]);
  assert.equal(toggleObject("xAxis", "xTicks", true), "xAxis");
  assert.deepEqual(objectLeaves(["gateLabel","xTicks","xAxis"]), ["gateLabel","xTicks","xLabel"]);
});

test("range selection respects collapsed and expanded parents, excluding rows outside the range", () => {
  const rows = ["all","title","axes","xAxis","xLabel","xTicks","yAxis","yLabel","yTicks","gateLabel"] as const;
  assert.deepEqual(objectRange(rows, "yLabel", "xLabel"), ["xLabel","xTicks","yLabel"]);
  assert.deepEqual(objectRange(rows, "xLabel", "yAxis"), ["xLabel","xTicks","yAxis"]);
  assert.equal(objectRange(rows, "axes", "yLabel"), "axes");
  assert.deepEqual(objectRange(["all","title","axes","gateLabel"], "title", "gateLabel"), ["title","axes","gateLabel"]);
  assert.equal(objectRange(["all","title","axes","gateLabel"], "yLabel", "title"), "title");
});

test("object-only inherit removes explicit properties, preserving unmatched objects and future inheritance", () => {
  const old = { ...defaultFormat, objects: {
    xLabel: { bold: true }, xTicks: { size: 12, weight: 3 }, gateLabel: { text: "#123456" }, title: { italic: true }
  } };
  const next = applyPlotFormat(old, { targets, value: defaultFormat, object: ["xAxis","gateLabel"] });
  assert.deepEqual(next.objects, { title: { italic: true } });
  assert.equal(textStyle({ ...next, size: 10 }, "xLabel").size, 10);
  assert.equal(old.objects.xTicks.weight, 3);
  const cleared = applyPlotFormat(next, {targets, value:defaultFormat, object:"title"});
  assert.deepEqual(cleared, defaultFormat);
  const explicit = updateTextStyle(defaultFormat, "xTicks", "size", defaultFormat.size);
  assert.deepEqual(applyPlotFormat(next, {targets, value:explicit, object:"all"}), explicit);
});

test("heterogeneous object branches retain only differing defaults, automatic ink and tick strokes", () => {
  const source = { ...defaultFormat, weight: 2, size: 8.25, title: true, text: "#132445", objects: {
    title: { autoColor: true as const }, yTicks: { weight: 2.5 }, xTicks: { italic: true }
  } };
  const destination = { ...defaultFormat, point: "#ddccbb", objects: { yLabel: { bold: true } } };
  const selection = ["title","xTicks","yTicks"] as const;
  const next = applyPlotFormat(destination, { targets, value: source, object: selection });
  assert.equal(textStyle(next,"title","#335588").text,"#335588");
  assert.deepEqual(next.objects?.title,{ autoColor: true, visible: true, text: "#132445", size: 8.25 });
  assert.deepEqual(next.objects?.xTicks,{ weight: 2, italic: true, text: "#132445", size: 8.25 });
  assert.equal(next.objects?.yTicks?.weight, 2.5);
  assert.equal(next.weight,1);
  assert.equal(next.point,destination.point);
  assert.deepEqual(next.objects?.yLabel,destination.objects.yLabel);
  const status = formatSelection(next,selection,false,true);
  assert.ok(status.mixed("weight") && status.mixed("italic") && !status.mixed("size"));
  assert.deepEqual(loadStyle(serializeStyle(next)),next);
});

test("mixed destinations only receive available spectrum objects", () => {
  const destination = { ...defaultFormat, objects: { xLabel: { size: 12 }, gateLabel: { text: "#aabbaa" } } };
  const plan = { targets, value: { ...defaultFormat, size: 14 },
    object:["xAxis","gateLabel"] as const, spectrumPlots: new Set(["s"]) };
  const normal = applyPlotFormat(destination,plan,"p");
  assert.equal(normal.objects?.xLabel?.size,14);
  const spectrum = applyPlotFormat(destination,plan,"s");
  assert.deepEqual(spectrum.objects?.xLabel,destination.objects.xLabel);
  assert.deepEqual(spectrum.objects?.gateLabel,destination.objects.gateLabel);
  assert.equal(spectrum.objects?.xTicks?.size,14);
  assert.equal(applyPlotFormat(destination,{...plan,object:["gateLabel","xLabel"]},"s"),destination);
});
