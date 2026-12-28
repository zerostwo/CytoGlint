import { test } from "node:test";
import assert from "node:assert/strict";
import { styleNumberOptions } from "../src/display-number.ts";
import { paintLayer, renderPlot } from "../src/plot-paint.ts";
import { plotSVG } from "../src/plot-svg.ts";
import {
  updateTextStyle as editBranch,
  textChildren,
  setAutomaticColor,
  allowsGateLabel,
  inheritTextStyle,
  textStyle as childStyle,
  loadStyle,
  serializeStyle,
  defaultFormat,
  parseFormat,
  plotFont,
  smoothBins,
  densityRamp,
  drawHistogram,
  drawCopyBorder,
  copyBorderPadding,
} from "../src/plot-format.ts";

test("plot defaults and validation are independent of scientific data", () => {
  assert.equal(defaultFormat.text, "#000000");
  assert.equal(defaultFormat.grid, false);
  assert.equal(plotFont(defaultFormat), '8pt "Arial", sans-serif');
  assert.deepEqual(
    parseFormat({
      grid: "true",
      digits: 2.7,
      gateWidth: 0,
      point: "red",
      font: "sans-serif",
      size: Infinity,
      gradient: "unknown",
    }),
    defaultFormat,
  );
  const restored = {
    ...defaultFormat,
    gradient: "custom",
    hot: "#aabbcc",
    cold: "#010203",
    font: "Times New Roman",
    grid: true,
    size: 9,
  };
  const parsed = parseFormat(restored);
  assert.deepEqual(parsed, restored);
  const ramp = densityRamp(parsed);
  assert.equal(ramp[0], "rgb(1,2,3)");
  assert.equal(ramp.at(-1), "rgb(170,187,204)");
});
test("histogram smoothing preserves totals and does not edit bins", () => {
  const bins = Object.freeze([0, 0, 4, 0, 0]);
  assert.deepEqual([...smoothBins(bins, 5)], [0, 1, 2, 1, 0]);
  assert.deepEqual(
    [...smoothBins([2, 0, 0, 2], 2, 2)],
    [1.25, 0.75, 0.75, 1.25],
  );
  const data = bins.map((count, i) =>
    Object.freeze({ count, x0: i, x1: i + 1 }),
  );
  const calls: string[] = [];
  const ctx = new Proxy({} as CanvasRenderingContext2D, {
    get: (_, key) => () => {
      calls.push(String(key));
    },
  });
  drawHistogram(ctx, data, (p) => p, {
    ...defaultFormat,
    smoothHistogram: true,
    fill: "none",
  });
  assert(!calls.includes("fill"));
  assert(calls.includes("stroke"));
  assert.deepEqual(
    data.map((x) => x.count),
    bins,
  );
});

import { partitionLabel } from "../src/partition-gates.ts";
test("style presets contain appearance only and reject unknown formats and invalid colors", () => {
  const chosen = {
    ...defaultFormat,
    font: "Georgia",
    opacity: 90,
    point: "#aa001b",
    grid: true,
  };
  assert.deepEqual(
    loadStyle(serializeStyle({ ...chosen, ...{ name: "secret" } })),
    chosen,
  );
  assert.throws(() => loadStyle('{"format":{}}'));
  assert.throws(() =>
    loadStyle(serializeStyle(chosen).replace("#aa001b", "red")),
  );
  assert.throws(() =>
    loadStyle(serializeStyle(chosen).replace("Georgia", "Unknown")),
  );
});
test("CD label suggestions apply only to unbounded partition sides with matching channel aliases", () => {
  const m = Number.MAX_VALUE;
  assert.equal(
    partitionLabel({ type: "range", min: -m, max: 3 }, "FITC CD3"),
    "CD3−",
  );
  assert.equal(
    partitionLabel({ type: "range", min: -m, max: 3 }, "FITC"),
    undefined,
  );
  assert.equal(
    partitionLabel({ type: "range", min: 0, max: 3 }, "FITC CD3"),
    undefined,
  );
  assert.equal(
    partitionLabel(
      { type: "rectangle", x_min: -m, x_max: 12, y_min: 1, y_max: m },
      "CD3",
      "PE CD8a",
    ),
    "CD3− CD8a+",
  );
});

import { textStyle, updateTextStyle, setGroupVisibility } from "../src/plot-format.ts";
test("parts inherit changed properties independently, round-trip safely and read old presets", () => {
  const old = JSON.parse(serializeStyle(defaultFormat));
  delete old.format.colorEvents;
  assert.deepEqual(loadStyle(JSON.stringify(old)), defaultFormat);
  let f = updateTextStyle(defaultFormat, "yLabel", "font", "Georgia");
  f = updateTextStyle(f, "yLabel", "text", "#ee0077");
  f = updateTextStyle(f, "xTicks", "visible", false);
  assert.equal(textStyle(f, "yLabel").font, "Georgia");
  assert.equal(textStyle(f, "xLabel").text, "#000000");
  assert.equal(textStyle(f, "xTicks").visible, false);
  assert.equal(textStyle(f, "yTicks").visible, true);
  const file = serializeStyle(f);
  assert.deepEqual(loadStyle(file), f);
  assert.throws(() => loadStyle(file.replace("#ee0077", "bogus")));
  assert.equal(
    parseFormat({
      objects: { xLabel: { size: 2000 }, title: { font: "bogus", size: 14 } },
    }).objects?.title?.size,
    14,
  );
  f = updateTextStyle(f, "all", "font", "Verdana");
  assert.equal(textStyle(f, "yLabel").font, "Verdana");
  assert.equal(textStyle(f, "yLabel").text, "#ee0077");
  assert.equal(textStyle(defaultFormat, "yLabel").font, "Arial");
});

test("a group visibility change resets only matching visibility overrides", () => {
  let f = updateTextStyle(defaultFormat, "xLabel", "visible", true);
  f = updateTextStyle(f, "xLabel", "text", "#aabe44");
  f = updateTextStyle(f, "yTicks", "visible", false);
  f = setGroupVisibility(f, "labels", false);
  assert.equal(textStyle(f, "xLabel").visible, false);
  assert.equal(textStyle(f, "xLabel").text, "#aabe44");
  assert.equal(textStyle(f, "yTicks").visible, false);
  f = setGroupVisibility(f, "numbers", true);
  assert.equal(textStyle(f, "yTicks").visible, true);
  assert.deepEqual(loadStyle(serializeStyle(f)), f);
});

test("format parents change only the edited property and retain the independent leaves", () => {
  const x = editBranch(defaultFormat, "xLabel", "text", "#abcdef");
  const both = editBranch(x, "axes", "size", 12);
  const y = editBranch(both, "yAxis", "visible", false);
  const ticks = editBranch(y, "ticks", "font", "Georgia");
  const labels = editBranch(ticks, "labels", "bold", true);
  const back = loadStyle(serializeStyle(labels));
  assert.deepEqual(back, labels);
  for (const id of textChildren("all")) {
    const style = childStyle(back, id);
    assert.equal(style.size, textChildren("axes").includes(id) ? 12 : 8);
    assert.equal(style.text, id === "xLabel" ? "#abcdef" : "#000000");
    assert.equal(style.font, id.endsWith("Ticks") ? "Georgia" : "Arial");
    assert.equal(style.bold, id === "xLabel" || id === "yLabel");
    assert.equal(style.visible, !id.startsWith("y") && id !== "title");
  }
  const restored = inheritTextStyle(back, "xAxis");
  assert.equal(childStyle(restored, "xTicks").size, 8);
  assert.equal(childStyle(restored, "yTicks").size, 12);
  assert.deepEqual(inheritTextStyle(restored, "axes"), defaultFormat);
  assert.equal(childStyle(back, "xTicks").size, 12);
});

test("hidden gate text cannot be made visible by individual name or percent overrides", () => {
  const hidden = editBranch(defaultFormat, "gateLabel", "visible", false);
  for (const key of ["name", "percent"] as const) {
    assert.equal(allowsGateLabel(hidden, key), false);
    assert.equal(allowsGateLabel(defaultFormat, key), true);
    assert.equal(allowsGateLabel({ ...defaultFormat, gateName: false }, key), key === "percent");
    assert.equal(allowsGateLabel({ ...defaultFormat, percent: false }, key), key === "name");
  }
});

test("the clipboard frame is dotted, outside the content and independent of the plot frame", () => {
  const calls: unknown[] = [];
  const ctx = {
    save() { calls.push("save"); },
    restore() { calls.push("restore"); },
    fillRect(...r: number[]) { calls.push(r); },
    setLineDash(pattern: number[]) { calls.push(pattern); },
    strokeRect(...r: number[]) { calls.push(r); },
  } as CanvasRenderingContext2D;
  drawCopyBorder(ctx, 208, 158, { text: "#223344", background: "#fffedd" });
  assert.equal(copyBorderPadding, 4);
  assert.deepEqual(calls, ["save", [0, 0, 208, 158], [0, 3], [2, 2, 204, 154], "restore"]);
  assert.equal(ctx.strokeStyle, "#223344");
  assert.equal(ctx.fillStyle, "#fffedd");
  assert.equal(ctx.lineCap, "round");
  assert.equal(ctx.lineWidth, 1);
  assert.equal(serializeStyle(defaultFormat).includes("copyBorder"), false);
});

test("vector copy frames both clipboard formats and translates clipped layers together", async (t) => {
  function canvas() {
    const stack: object[] = [];
    const ctx = {
      globalAlpha: 1, lineCap: "butt", dash: [] as number[], lineWidth: 1,
      fillStyle: "#000000", strokeStyle: "#000000",
      setLineDash(value: number[]) { this.dash = value; },
      getLineDash() { return this.dash; },
      textBaseline: "alphabetic", font: "10px Arial",
      measureText() {
        return { alphabeticBaseline: this.textBaseline === "top" ? -8 : this.textBaseline === "bottom" ? 2 : 0 };
      },
      save() { stack.push({ ...this }); },
      restore() { Object.assign(this, stack.pop()); },
      x: 0, y: 0,
      getTransform() {
        return {isIdentity: !this.x && !this.y, a:1, b:0, c:0, d:1, e:this.x, f:this.y};
      },
      setTransform() {}, clearRect() {}, fillRect() {}, strokeRect() {},
      scale() {}, translate(x: number, y: number) { this.x += x; this.y += y; }, beginPath() {}, rect() {}, clip() {},
    };
    return { getContext: () => ctx } as unknown as HTMLCanvasElement;
  }
  for (const [key, value] of Object.entries({
    window: { devicePixelRatio: 1 }, document: { createElement: canvas },
  })) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => {
      if (prior) Object.defineProperty(globalThis, key, prior);
      else Reflect.deleteProperty(globalThis, key);
    });
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const layers = [canvas(), canvas()];
  const tile = { matches: () => false, querySelectorAll: () => layers } as unknown as Element;
  const size = { width: 200, height: 150 };
  paintLayer(layers[0], size, (ctx) => {
    ctx.beginPath();
    ctx.rect(2, 3, 50, 60);
    ctx.clip();
    ctx.fillRect(0, 0, 200, 150);
  });
  paintLayer(layers[1], size, (ctx) => ctx.strokeRect(5, 6, 30, 20));
  const border = { text: "#223344", background: "#fffedd" };
  const raw = await plotSVG(tile).text();
  const framed = await plotSVG(tile, border).text();
  const png = renderPlot(tile, 3, border)!;
  assert.deepEqual([png.width, png.height], [624, 474]);
  assert.match(framed, /width="208" height="158" viewBox="0 0 208 158"/);
  assert.match(framed, /fill="#fffedd"/);
  assert.match(framed, /d="M2 2h204v154h-204Z"[^>]*stroke="#223344"/);
  assert.equal(framed.match(/stroke-linecap="round" stroke-dasharray="0 3"/g)?.length, 1);
  assert.match(raw, /viewBox="0 0 200 150"/);
  assert.match(raw, /clip-path="url\(#clip1\)"/);
  assert.doesNotMatch(raw, /stroke-dasharray|translate/);
  const layersOnly = raw.slice(raw.indexOf(">") + 1, -"</svg>".length);
  assert.ok(framed.endsWith('<g transform="translate(4 4)">' + layersOnly + "</g></svg>"));
  assert.equal(await plotSVG(tile).text(), raw);

  // A reference interval is dashed and its name starts inside the top clip.
  // Count labels must stay bottom aligned and sample names retain spacing.
  const layer = await plotSVG({
    ...size, list: [{paint(ctx) {
      ctx.save();
      ctx.setLineDash([4, 2]);
      ctx.strokeRect(8, 24, 40, 75);
      ctx.textBaseline = "top";
      ctx.fillText("M1", 11, 27);
      ctx.restore();
      ctx.strokeRect(25, 44, 40, 50);
      ctx.textBaseline = "bottom";
      ctx.fillText("Panel  A", 64, 99);
    }}],
  }).text();
  assert.equal(layer.match(/stroke-dasharray="4 2"/g)?.length, 1);
  assert.doesNotMatch(layer, /stroke-linecap=/);
  assert.match(layer, /<text x="11" y="35"[^>]*>M1<\/text>/);
  assert.match(layer, /<text x="64" y="97"[^>]*xml:space="preserve"[^>]*>Panel  A<\/text>/);

  // Statistics may be wider than a narrow chart or taller than a matrix panel.
  const combined = await plotSVG({
    width: 300, height: 200, list: [{paint(ctx) {
      ctx.translate(37, 12.5);
      ctx.save();
      ctx.beginPath();
      ctx.rect(2, 3, 50, 60);
      ctx.clip();
      ctx.fillRect(48, 58, 2, 2);
      ctx.restore();
    }}],
  }, border).text();
  assert.ok(combined.includes('<clipPath id="clip1"><path d="M2 3h50v60h-50Z" transform="matrix(1 0 0 1 37 12.5)"/>'));
  assert.ok(combined.includes('<path d="M48 58h2v2h-2Z" transform="matrix(1 0 0 1 37 12.5)"'));
  assert.equal(combined.split('translate(4 4)').length, 2);
});

test("automatic text ink follows only the owning gate and keeps the manual color", () => {
  const manual = editBranch({ ...defaultFormat, text: "#751a26" }, "title", "text", "#541733");
  const auto = setAutomaticColor(manual, "all", true);
  for (const id of textChildren("all")) {
    assert.equal(childStyle(auto, id).text, "#000000");
    assert.equal(childStyle(auto, id, "#f05111").text,
      id === "title" || id === "gateLabel" ? "#f05111" : "#000000");
  }
  assert.equal(childStyle(auto, "title", "#178254").text, "#178254");
  assert.deepEqual(setAutomaticColor(auto, "all", false), manual);
  assert.deepEqual(loadStyle(serializeStyle(auto)), auto);
  assert.deepEqual(parseFormat(auto), auto);
  assert.equal(childStyle(manual, "title", "#178254").text, "#541733");
});

test("text swatches unset automatic mode on the selected branch only", () => {
  const auto = setAutomaticColor(defaultFormat, "all", true);
  const bold = editBranch(auto, "gateLabel", "bold", true);
  const mixed = editBranch(bold, "xAxis", "text", "#234567");
  assert.equal(childStyle(mixed, "gateLabel").autoColor, true);
  assert.equal(childStyle(mixed, "yTicks").autoColor, true);
  assert.equal(childStyle(mixed, "xTicks").autoColor, undefined);
  assert.equal(childStyle(mixed, "xLabel").text, "#234567");
  assert.equal(childStyle(inheritTextStyle(mixed, "gateLabel"), "gateLabel").autoColor, undefined);
  const manual = editBranch(mixed, "all", "text", "#113377");
  for (const id of textChildren("all"))
    assert.equal(childStyle(manual, id, "#7788ff").text, "#113377");
  const legacy = serializeStyle(defaultFormat);
  assert.ok(!legacy.includes("autoColor"));
  for (const invalid of [false, 0, "true", null]) {
    const raw = JSON.parse(serializeStyle(auto));
    raw.format.objects.title.autoColor = invalid;
    assert.throws(() => loadStyle(JSON.stringify(raw)));
  }
});

test("axis line widths and quarter-point fonts remain independent on round trip", () => {
  const x = editBranch(defaultFormat, "xAxis", "weight", 2.5);
  const y = editBranch(x, "yTicks", "weight", 3);
  const both = editBranch(y, "axes", "size", 8.25);
  assert.deepEqual(loadStyle(serializeStyle(both)), both);
  assert.equal(childStyle(both, "xTicks").weight, 2.5);
  assert.equal(childStyle(both, "yTicks").weight, 3);
  assert.equal(childStyle(both, "xLabel").weight, undefined);
  assert.equal(childStyle(both, "xLabel").size, 8.25);
  assert.equal(editBranch(both, "all", "weight", 1).objects?.yTicks?.weight, undefined);
  assert.equal(inheritTextStyle(both, "yAxis").objects?.xTicks?.weight, 2.5);
  for (const [id, weight] of [["xLabel",1],["gateLabel",1],["xTicks",0],["yTicks",4.1]]) {
    const raw = JSON.parse(serializeStyle(both));
    raw.format.objects[id] = { weight };
    assert.throws(() => loadStyle(JSON.stringify(raw)));
  }
});
test("all text visibility includes both axes, title and gate captions and preserves each font", () => {
  const f = editBranch(defaultFormat, "yAxis", "bold", true);
  const hidden = editBranch(f,"all","visible",false);
  const shown = editBranch(hidden,"all","visible",true);
  for (const id of textChildren("all")) {
    assert.equal(childStyle(hidden,id).visible,false);
    assert.equal(childStyle(shown,id).visible,true);
    assert.equal(childStyle(shown,id).bold,childStyle(f,id).bold);
  }
});


test("custom style values keep full precision while their labels stay compact and distinct", () => {
  const source = {
    ...defaultFormat, size: 8.249999999999998, weight: 1.234567890123,
    opacity: 55.00000000000001, dotSize: 0.5000000000000001, gateWidth: 1.456789, binSize: 7,
  };
  const restored = loadStyle(serializeStyle(source));
  assert.deepEqual(restored, source);
  for (const [key, presets, unit, label] of [
    ["size", [6, 8, 8.25, 9], " pt", "≈8.25 pt"],
    ["weight", [1, 1.5, 2], "", "≈1.23"],
    ["opacity", [50, 55, 60], "%", "≈55%"],
    ["dotSize", [0.5, 1], "", "≈0.5"],
    ["gateWidth", [1, 1.5, 2], "", "≈1.46"],
    ["binSize", [6, 8, 10], "", "7"],
  ] as const) {
    const choices = styleNumberOptions(presets, restored[key], unit);
    assert.deepEqual(choices.map(choice => choice.value), [...presets, source[key]].sort((a, b) => a - b));
    assert.equal(new Set(choices.map(choice => choice.label)).size, choices.length);
    const selected = choices.find(choice => choice.value === source[key])!;
    assert.equal(selected.label, label);
    assert.equal(selected.title, label.startsWith("≈") ? String(source[key]) + unit : undefined);
  }
  assert.deepEqual(styleNumberOptions([8, 8.25], 8.25, " pt").map(choice => choice.label), ["8 pt", "8.25 pt"]);
  assert.equal(styleNumberOptions([0, 1], 0)[0].label, "0");
  assert.deepEqual(loadStyle(serializeStyle({ ...restored, grid: true })), { ...source, grid: true });
});

test("reports replay both registered paper layers without resizing the screen or clipboard", async (t) => {
  const { renderReportPlot } = await import("../src/plot-paint.ts");
  const canvas = () => ({
    getContext: () => ({ save() {}, restore() {}, scale() {}, setTransform() {}, clearRect() {} }),
  }) as unknown as HTMLCanvasElement;
  for (const [key, value] of Object.entries({
    window: { devicePixelRatio: 1 }, document: { createElement: canvas },
  })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => {
      if (before) Object.defineProperty(globalThis, key, before);
      else Reflect.deleteProperty(globalThis, key);
    });
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const layers = [canvas(), canvas()];
  const tile = { matches: () => false, querySelectorAll: () => layers } as unknown as Element;
  const log: string[] = [];
  const size = { width: 255, height: 239 };
  const page = { width: 351, height: 335 };
  const register = (i: number, paper?: typeof page) =>
    paintLayer(layers[i], size, (_ctx, printing, _options, fixed) => {
      if (printing) log.push(i + (fixed ? ":paper" : ":screen"));
    }, undefined, paper);
  register(0); register(1);
  assert.equal(renderReportPlot(tile)?.width, 510);
  register(1, page);
  assert.equal(renderReportPlot(tile), undefined);
  register(1);
  register(0, page);
  assert.equal(renderReportPlot(tile), undefined);
  register(1, {...page, height: 334});
  assert.equal(renderReportPlot(tile), undefined);
  register(1, page);
  const report = renderReportPlot(tile)!;
  assert.deepEqual([report.width, report.height], [702,670]);
  const clip = renderPlot(tile, 2)!;
  assert.deepEqual([clip.width, clip.height], [510,478]);
  assert.deepEqual(log, ["0:screen","1:screen","0:paper","1:paper","0:screen","1:screen"]);
  assert.ok(layers.every(layer => layer.width === 255 && layer.height === 239));
});
