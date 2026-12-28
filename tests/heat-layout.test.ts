import assert from "node:assert/strict";
import test from "node:test";
import { heatMatrix, heatRows, heatCountChange } from "../src/batch-heat.ts";
import type { BatchSource } from "../src/batch-data";
import { loadSettings, saveSettings, type HeatSettings } from "../src/batch-settings.ts";
import { saveBatchTemplate, readBatchTemplate, applyBatchTemplate } from "../src/batch-template.ts";
import { defaults, heatModeChange, heatSeries, heatSwatch, mapPlate } from "../src/heat-map.ts";

import { heatDisplayDigits, heatLimitPrecision, heatThresholdPrecision, heatTicks, heatValue } from "../src/heat-plate.ts";
import { delimited } from "../src/batch-data.ts";
import { heatStatisticsText, heatStep } from "../src/heat-interaction.ts";

const l = (s: string) => s;
const source: BatchSource = {
  id: "workspace",
  saved: false,
  samples: [
    {
      id: "one",
      name: "Alpha",
      events: 571,
      well: "A1",
      plate: "Test",
      group: "",
      time: "",
      populations: [],
    },
  ],
};
const cfg: HeatSettings = {
  type: "heat",
  plate: "Test",
  layout: 96,
  index: 1,
  labels: false,
  values: true,
  actual: false,
  splitWells: true,
  stats: [
    { ...defaults, hidden: true },
    { ...defaults, palette: "blue" },
  ],
};
const read = (s: HeatSettings) => loadSettings(saveSettings(source, s), source, "heat", l);
test("Hidden and zero heat metrics survive saving without becoming extra event counts", () => {
  for (const value of [cfg, { ...cfg, index: 0, stats: [] }]) {
    assert.deepEqual(read(value), value);
    const tpl = readBatchTemplate(saveBatchTemplate(source, value, l), "heat", l);
    assert.ok(tpl);
    assert.deepEqual(applyBatchTemplate(source, tpl, "Test", l).settings, value);
  }
});
test("Reject corrupted visibility, ordinal and layout choices", () => {
  for (const wrong of [
    { index: 1, stats: [] },
    { index: 0, stats: [{ ...defaults, hidden: 1 }] },
    { splitWells: "false" },
  ])
    assert.throws(() => read({ ...cfg, ...wrong } as unknown as HeatSettings));
});
test("Displayed ordinal for a single surviving metric is preserved on CSV and drop", () => {
  const grid = mapPlate(source.samples, "Test", 96);
  const stat = cfg.stats[1];
  const rows = heatRows(source, "Test", 96, grid, [stat], [heatSeries(grid, stat)], () => "Events", [1]);
  assert.equal(rows[0][6], "2 · Events");
  assert.equal(rows[1][6], 571);
  assert.equal(rows[1][rows[0].indexOf("2 · palette")], "blue");
  const changed = heatCountChange(cfg.stats, 1, "G", false)!;
  assert.equal(changed.stats[1].gate, "G");
  assert.deepEqual(changed.stats[0], cfg.stats[0]);
  assert.equal(heatCountChange([], 0, "G", false)!.stats.length, 1);
});

test("Plate copy keeps exact values, blank wells and tube choice in row-major order", () => {
  const sample = source.samples[0];
  const grid = mapPlate(
    [sample, { ...sample, id: "two", events: 142 }, { ...sample, well: "B2", id: "three", events: 0 }],
    "Test",
    6,
    [["A1", 2]],
  );
  const series = heatSeries(grid, defaults);
  assert.deepEqual(heatMatrix(grid, series, "Events"), [
    ["Events", 1, 2, 3],
    ["A", 142, null, null],
    ["B", null, 0, null],
  ]);
  const formula = heatSeries(grid, {
    ...defaults,
    formula: {
      id: "formula1",
      name: "Divide",
      expression: "[value]/3",
      decimals: 2,
      format: "number",
      grouping: false,
    },
  });
  const text = delimited(heatMatrix(grid, formula, "=plate"), "\t");
  assert.ok(text.startsWith("'=plate\t1\t2\t3\r\n"));
  assert.ok(text.includes("A\t" + String(142 / 3) + "\t\t\r\n"));
});

test("Dense and sparse legends distinguish close endpoints without rounding extracted data", () => {
  const fmt = (n: number) => n.toFixed(2);
  for (const mode of ["auto", "manual"] as const) {
    const near = { low: 1.23456101, high: 1.23456102, threshold: 1e-8 };
    const marks = heatTicks(near, { ...defaults, mode }, fmt, 250);
    assert.equal(marks.length, 2);
    assert.notEqual(marks[0].text, marks[1].text);
    assert.deepEqual(
      marks.map((t) => t.value),
      [near.low, near.high],
    );
  }
  const five = heatTicks({ low: 100, high: 600, threshold: 0 }, defaults, String, 600);
  assert.deepEqual(
    five.map((t) => t.text),
    ["100", "200", "300", "400", "500", "600"],
  );
  assert.equal(heatTicks({ low: 5, high: 5, threshold: 0 }, defaults, String, 600).length, 1);
  const tiny = heatTicks({ low: 0, high: 10, threshold: 1e-8 }, { ...defaults, mode: "threshold" }, fmt, 250);
  assert.deepEqual(
    tiny.map((t) => t.text),
    ["< 10⁻⁸", "≥ 10⁻⁸"],
  );
});

test("Guide palettes persist, render the same threshold stops and survive extreme manual limits", () => {
  const grid = mapPlate(source.samples, "Test", 6);
  for (const palette of ["blueYellow", "redBlue"] as const) {
    const manual = { ...defaults, palette, mode: "manual" as const, low: "-1e308", high: "1e308" };
    const series = heatSeries(grid, manual);
    assert.deepEqual(series.paint(0), series.shade(0.5));
    const threshold = { ...manual, mode: "threshold" as const, threshold: "571" };
    const binary = heatSeries(grid, threshold);
    assert.deepEqual(binary.paint(571), series.shade(1));
    assert.deepEqual(binary.paint(570), series.shade(0));
    assert.equal(heatSwatch(palette, "threshold").match(/50%/g)?.length, 2);
    const settings = { ...cfg, stats: [manual, threshold] };
    assert.deepEqual(read(settings), settings);
  }
});

test("Manual limits are seeded once and survive independent modes, saved settings and exact defaults", () => {
  const first = { low: 24, high: 90 };
  const manual = { ...defaults, ...heatModeChange(defaults, "manual", first) };
  assert.equal(manual.low, "24");
  assert.equal(manual.high, "90");
  assert.deepEqual(heatModeChange(defaults, "manual", { low: 3, high: 3 }), {
    mode: "manual", low: "0", high: "100",
  });
  for (const mode of ["auto", "threshold"] as const) {
    const changed = [
      { ...manual, low: "20", high: "85", mode },
      { ...manual, low: "0", high: "100", mode },
    ];
    const saved = read({ ...cfg, stats: changed }) as HeatSettings;
    for (const c of saved.stats)
      assert.deepEqual(heatModeChange(c, "manual", { low: 40, high: 50 }), { mode: "manual" });
  }
});

test("Heat wells and legend disambiguate both sides of a threshold without altering raw values", () => {
  const c = { ...defaults, mode: "threshold" as const, threshold: "50.001" };
  assert.equal(heatThresholdPrecision("50.00100"), 3);
  assert.equal(heatThresholdPrecision("1e-8"), 2);
  assert.deepEqual(
    heatTicks({ low: 0, high: 100, threshold: 50.001 }, c, String, 250).map(t => t.text),
    ["< 50.001", "≥ 50.001"],
  );
  for (const metric of ["parent", "grandparent", "total"] as const) {
    const share = { ...c, metric };
    assert.deepEqual(
      [49.9975, 50, 50.001, 50.002, 99.999, 100, null].map(n => heatValue(n, share, 2)),
      ["49.998", "50", "50.001", "50.002", ">99.99", "100", "—"],
    );
    assert.equal(heatValue(99.999, { ...share, mode: "auto" }, 2), ">99.99");
    assert.equal(heatValue(99.999, { ...share, threshold: "100" }, 2), "99.999");
  }
  assert.equal(heatValue(99.999, { ...c, metric: "mean" }, 2), "100");
  assert.equal(heatValue(12345678, { ...c, threshold: "12345678" }, 0), "12,345,678");
});

test("A percent formula compares the already scaled value to the displayed threshold", () => {
  const grid = mapPlate(source.samples, "Test", 6);
  const formula = {
    id: "formula1", name: "Fraction", expression: "[events] / 1142",
    format: "percent" as const, decimals: 3, grouping: false,
  };
  for (const threshold of ["0.5", "50", "50.001"]) {
    const c = { ...defaults, mode: "threshold" as const, threshold, formula };
    const series = heatSeries(grid, c);
    assert.equal(series.values[0], 50);
    assert.deepEqual(series.paint(50), series.shade(threshold === "50.001" ? 0 : 1));
    assert.deepEqual(heatTicks(series, c, String, 250).map(t => t.text),
      ["< " + threshold + "%", "≥ " + threshold + "%"]);
  }
});

test("statistics clipboard keeps unrounded values, empty wells, zero, headings and sparse panel numbers", () => {
  const grid = mapPlate(source.samples, "Test", 6);
  const series = heatSeries(grid, defaults);
  const high = { ...series, values: [0, null, 1 / 3, -12.9, null, 8] };
  const blocks = [
    { series, heading: "=test · 1 · Count" },
    { series: high, heading: "Test · 4 · A\tB\nC" },
  ];
  const single = heatStatisticsText(grid, blocks.slice(0, 1));
  assert.equal(single, delimited(heatMatrix(grid, series, blocks[0].heading), "\t"));
  assert.equal(heatStatisticsText(grid, blocks), [
    "'=test · 1 · Count\t1\t2\t3",
    "A\t571\t\t",
    "B\t\t\t",
    "",
    "Test · 4 · A B C\t1\t2\t3",
    "A\t0\t\t0.3333333333333333",
    "B\t-12.9\t\t8",
    "",
  ].join("\r\n"));
  assert.equal(heatStatisticsText(grid, []), "");
});

test("well navigation respects row edges, changing layout and hidden statistic indices", () => {
  const step = (key: string, panel = 2, well = 4) => heatStep(key, 2, 3, [0, 2, 3], panel, well);
  assert.deepEqual(heatStep("ArrowRight", 2, 3, [1, 3], undefined, -1), { panel: 1, well: 0 });
  assert.deepEqual(step("ArrowUp"), { panel: 2, well: 1 });
  assert.deepEqual(step("ArrowDown"), { panel: 2, well: 4 });
  assert.deepEqual(step("Home"), { panel: 2, well: 3 });
  assert.deepEqual(step("End"), { panel: 2, well: 5 });
  assert.deepEqual(step("ArrowRight", 0, 2), { panel: 0, well: 2 });
  assert.deepEqual(step("ArrowLeft", 2, 3), { panel: 2, well: 3 });
  assert.deepEqual(step("PageUp"), { panel: 0, well: 4 });
  assert.deepEqual(step("PageDown", 0), { panel: 2, well: 4 });
  assert.deepEqual(step("PageDown", 3), { panel: 3, well: 4 });
  assert.deepEqual(step("ArrowRight", 1), { panel: 0, well: 0 });
  assert.deepEqual(step("ArrowRight", 3, 383), { panel: 3, well: 0 });
  assert.equal(step("Enter"), undefined);
  assert.equal(heatStep("ArrowRight", 2, 3, [], 0, 0), undefined);
});

test("formula colors on opposite sides of a threshold cannot share a rounded well label", () => {
  const formula = {
    id: "formula1", name: "Rate", expression: "0.5 + [value] / 1000000",
    format: "percent" as const, decimals: 0, grouping: false,
  };
  const c = { ...defaults, mode: "threshold" as const, threshold: "50.09", formula };
  assert.deepEqual([50.125, 50.0811, 50.0977, 50.09, 29.1, null].map(n => heatValue(n, c, 0)),
    ["50.13%", "50.08%", "50.10%", "50.09%", "29%", "—"]);
  const fine = { ...c, threshold: "50.00009" };
  assert.equal(heatValue(50.000091, fine, 0), "50.000091%");
  assert.equal(heatValue(50.000089, fine, 0), "50.000089%");
  const plain = { ...c, threshold: "1200.4", formula: { ...formula, format: "number" as const } };
  assert.equal(heatValue(1200.38, plain, 0), "1200.38");
  assert.equal(heatValue(1200.409, plain, 0), "1200.41");
  assert.equal(heatValue(1201.09, plain, 0), "1201");
  assert.equal(formula.decimals, 0);
});

test("manual and collapsed automatic gradients retain the percent unit without rescaling raw values", () => {
  const formula = {
    id: "formula1", name: "Rate", expression: "0.5 + [value] / 1000000",
    format: "percent" as const, decimals: 0, grouping: false,
  };
  const grid = mapPlate(source.samples, "Test", 6);
  for (const mode of ["manual", "auto"] as const) {
    const c = { ...defaults, mode, low: "49.95", high: "50.25", formula };
    const s = heatSeries(grid, c);
    const narrow = { low: 50.0811, high: 50.125, threshold: 0 };
    const marks = heatTicks(narrow, c, n => heatValue(n, c, 0), 500);
    assert.ok(marks.every(t => t.text.endsWith("%")));
    assert.notEqual(marks[0].text, marks.at(-1)!.text);
    assert.equal(heatValue(narrow.low, c, 0, narrow), "50.08%");
    assert.equal(heatValue(narrow.high, c, 0, narrow), "50.13%");
    assert.equal(heatValue(narrow.high, c, 0, { low: 0, high: 100 }), "50%");
    assert.equal(s.values[0], (0.5 + 571 / 1000000) * 100);
    assert.equal(heatRows(source, "Test", 6, grid, [c], [s], () => "Rate")[1][6], s.values[0]);
  }
});

test("Distinct gradient fills keep compact but unambiguous labels in wells, legends and copied images", () => {
  const values = [10.001, 10.002, 10.003].map(Math.fround);
  const samples = values.map((mean, i) => ({
    ...source.samples[0],
    id: String(i),
    well: "A" + (i + 1),
    populations: [{
      id: "", name: "", count: 571, parentId: null, reason: null,
      measurements: [{ parameter: "FL1-A", plot: "", axis: "", mean }],
    }],
  }));
  const grid = mapPlate(samples, "Test", 6);
  for (const mode of ["auto", "manual"] as const) {
    const c = { ...defaults, metric: "mean" as const, parameter: "FL1-A", mode, low: "10", high: "10.01" };
    const s = heatSeries(grid, c);
    const digits = heatDisplayDigits(c, 2, s);
    assert.equal(digits, 3);
    const fmt = (n: number) => heatValue(n, c, digits, s);
    assert.deepEqual(values.map(fmt), ["10.001", "10.002", "10.003"]);
    const ticks = heatTicks(s, c, fmt, 320);
    assert.equal(ticks[0].text, mode === "manual" ? "10" : "10.001");
    assert.equal(ticks.at(-1)?.text, mode === "manual" ? "10.01" : "10.003");
    assert.deepEqual(s.values.slice(0, 3), values);
    assert.equal(heatDisplayDigits({ ...c, mode: "threshold" }, 2, s), 2);
    assert.equal(heatDisplayDigits({ ...c, formula: {
      id: "r", name: "Rate", expression: "[value]", format: "number", decimals: 1, grouping: false,
    } }, 2, s), 2);
  }
});

test("Clipped values sharing one color and duplicate wells keep normal precision", () => {
  const c = { ...defaults, mode: "manual" as const, metric: "mean" as const, low: "20", high: "30" };
  const s = heatSeries(mapPlate(source.samples, "Test", 6), c);
  assert.equal(heatDisplayDigits(c, 2, { ...s, values: [10.001, 10.002, 10.002, null] }), 2);
  assert.equal(heatDisplayDigits(c, 2, { ...s, values: [null, 10.001] }), 2);
  assert.equal(heatDisplayDigits(c, 2, { ...s, values: [20, 25, 30] }), 2);
  assert.equal(heatDisplayDigits({ ...c, metric: "count" }, 0, { ...s, values: [20, 30] }), 0);
  const narrow = heatSeries(mapPlate(source.samples, "Test", 6), { ...c, low: "10.001", high: "10.003" });
  assert.equal(heatDisplayDigits(c, 2, { ...narrow, values: [10.002] }), 3);
});

test("Manual gradient bounds in the editor and legend retain meaningful fractional digits", () => {
  assert.equal(heatLimitPrecision("10.005"), 3);
  assert.equal(heatLimitPrecision("10.00100040435791"), 8);
  const c = { ...defaults, mode: "manual" as const };
  const ticks = heatTicks({ low: 10, high: 10.005, threshold: 0 }, c, String, 250);
  assert.equal(ticks[0].text, "10");
  assert.equal(ticks.at(-1)?.text, "10.005");
  const near = heatTicks({ low: 2.000000001, high: 2.000000002, threshold: 0 }, c, String, 250);
  assert.notEqual(near[0].text, near.at(-1)?.text);
});
