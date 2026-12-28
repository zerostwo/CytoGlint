import { test } from "node:test";
import assert from "node:assert/strict";
import { gateLabelView, resetPlotDisplay, parseOptions, factoryOptions, fitPlotTitle, caption, warningPatch, validWarningLimit } from "../src/analysis-options.ts";
import { scaleAlert, scaleCounts, scaleExclusions, type ScaleData } from "../src/scale-warning.ts";
import { defaultFormat, allowsGateLabel, type PlotFormat } from "../src/plot-format.ts";
import { preserveLinkedFormats } from "../src/plot-format-targets.ts";
import type { Sample, PlotState, Workspace } from "../src/types";

test("Analysis defaults stay bounded, preserve false and recover independently", () => {
  assert.deepEqual(
    parseOptions({ unit: "µl", contour: 4, decimals: 7, dilution: -1, normalize: 42, threshold: Infinity }),
    factoryOptions,
  );
  assert.equal(parseOptions({ warning: "count", threshold: 2000 }).threshold, 2000);
  assert.equal(parseOptions({ warning: "percent", threshold: 2000 }).threshold, 5);
  assert.equal(parseOptions({ warning: "count", threshold: 1.5 }).threshold, 5);
  assert.equal(parseOptions({ legend: false }).legend, false);
  assert.equal(parseOptions({ decimals: 0 }).decimals, 0);
});
test("independent fit label preferences preserve legacy cycle settings and default proliferation on", () => {
  const legacy = parseOptions({ fitLabels: false });
  assert.equal(legacy.fitLabels, false);
  assert.equal(legacy.proliferationFitLabels, true);
  for (const fitLabels of [true, false])
    for (const proliferationFitLabels of [true, false]) {
      const next = parseOptions(JSON.parse(JSON.stringify({ fitLabels, proliferationFitLabels })));
      assert.equal(next.fitLabels, fitLabels);
      assert.equal(next.proliferationFitLabels, proliferationFitLabels);
    }
  assert.deepEqual(parseOptions({ fitLabels: false, proliferationFitLabels: "off" }), legacy);
});
test("Plot title includes available sample, specimen and finite ancestry only", () => {
  const p = { name: "Plot 3", population_gate_id: "b" } as PlotState;
  const s = {
    name: "Sample",
    id: "s",
    gates: [
      { id: "a", name: "A" },
      { id: "b", name: "B", parent_id: "a" },
    ],
  } as Sample;
  const w = {
    experiment_hierarchy: { nodes: [{ kind: "specimen", sample_ids: ["s"], name: "Specimen" }] },
  } as Workspace;
  const o = { ...factoryOptions, titleSample: true, titleSpecimen: true, titlePath: true };
  assert.equal(caption(p, s, w, factoryOptions, false), "Plot 3");
  assert.equal(caption(p, s, w, o, false), "Plot 3 · Specimen · Sample · All events › A › B");
  s.gates[0].parent_id = "b";
  assert.equal(caption(p, s, null, o, false), "Plot 3 · Sample · All events › A › B");
});
const data: ScaleData = {
  points: [
    [0, 0, true],
    [1, 2, true],
    [1, 0, false],
  ],
  bounds: [0, 1, 0, 1],
  shown: 3,
  total: 100,
  sampled: 4,
  population_total: 10,
  display_excluded: 1,
};
test("Range warning counts clipped and untransformable data once and marks sampled scope", () => {
  assert.deepEqual(scaleCounts(data), { total: 4, outside: 2, preview: true });
  assert.equal(scaleAlert(data, { ...factoryOptions, threshold: 51 }), undefined);
  assert.equal(scaleAlert(data, { ...factoryOptions, threshold: 50 })?.percent, 50);
  assert.equal(scaleAlert(data, { ...factoryOptions, warning: "count", threshold: 2 })?.percent, 50);
  assert.equal(scaleAlert(data, { ...factoryOptions, warning: "none" }), undefined);
  assert.equal(scaleCounts({ ...data, sampled: 6 }), undefined);
  assert.deepEqual(scaleCounts({ ...data, histogram: { bins: [], included: 6, excluded: 4 } }), {
    total: 10,
    outside: 4,
    preview: false,
  });
  assert.deepEqual(
    scaleCounts({
      ...data,
      contour: {
        included: 7,
        excluded: 1,
        transform_excluded: 2,
        levels: [],
        lines: [],
        outliers: [],
        grid_size: 3,
      },
    }),
    { total: 10, outside: 3, preview: false },
  );
  assert.equal(scaleCounts({ ...data, full_population_total: 120, population_total: 4 })?.preview, true);
});

test("Full-population axis warnings use event counts even when all preview points are inside", () => {
  const exact={...data,points:[[0,0,true]] as ScaleData["points"],shown:1,sampled:1,display_excluded:0,
    population_total:90,scale_counts:{total:90,outside:18}};
  assert.deepEqual(scaleCounts(exact),{outside:18,total:90,preview:false});
  assert.equal(scaleAlert(exact,{...factoryOptions,threshold:20})?.percent,20);
  assert.equal(scaleAlert(exact,{...factoryOptions,warning:"count",threshold:19}),undefined);
  assert.deepEqual(scaleCounts({...exact,full_population_total:100}),{outside:18,total:90,preview:false});
  for(const scale_counts of [{total:90,outside:91},{total:90,outside:1.1},{total:89,outside:2},{total:91,outside:1}]){
    assert.equal(scaleCounts({...exact,scale_counts}),undefined);
  }
});

test("Off-scale settings migrate and preserve both units while disabled", () => {
  const old = parseOptions({ warning: "percent", threshold: 0.075 });
  assert.deepEqual(old.warningLimits, { percent: 0.075, count: 100 });
  const count = parseOptions({ ...old, ...warningPatch("count", old.warningLimits), threshold: 27 });
  const off = parseOptions({ ...count, ...warningPatch("none", count.warningLimits) });
  const saved = parseOptions(JSON.parse(JSON.stringify(off)));
  assert.deepEqual(saved.warningLimits, { percent: 0.075, count: 27 });
  assert.equal(warningPatch("percent", saved.warningLimits).threshold, 0.075);
  assert.equal(warningPatch("count", saved.warningLimits).threshold, 27);
  assert.equal(scaleAlert(data, off), undefined);
  assert.equal(validWarningLimit("count", 1.25), false);
  assert.equal(validWarningLimit("percent", 1.25), true);
  for (const bad of [0, -1, NaN, Infinity, "125", null, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(validWarningLimit("count", bad), false);
    assert.equal(validWarningLimit("percent", bad), false);
    assert.deepEqual(parseOptions({ warningLimits: { percent: bad, count: bad } }), factoryOptions);
  }
});

test("Contour exclusions cover the entire recent window and count failed transforms once", () => {
  const contour = { included: 3, excluded: 2, transform_excluded: 1, population_total: 6,
    levels: [], lines: [], outliers: [], grid_size: 256 };
  const recent = { ...data, contour, population_total: 6, full_population_total: 10 };
  assert.deepEqual(scaleCounts(recent), { total: 6, outside: 3, preview: false });
  assert.deepEqual(scaleExclusions(recent), { range: 2, transform: 1 });
  assert.equal(scaleCounts({ ...recent, full_population_total: 5 }), undefined);
  assert.equal(scaleCounts({ ...recent, contour: { ...contour, population_total: 7 } }), undefined);
  assert.equal(scaleCounts({ ...recent, contour: { ...contour, excluded: -1 } }), undefined);
  assert.equal(scaleCounts({ ...recent, contour: { ...contour, transform_excluded: Infinity } }), undefined);
});

test("Scale warning only separates range and transform exclusions with reconciled evidence", () => {
  const histogram = { bins: [], included: 5, excluded: 5, range_excluded: 3, transform_excluded: 2 };
  assert.deepEqual(scaleExclusions({ ...data, histogram }), { range: 3, transform: 2 });
  for (const range_excluded of [4, undefined, NaN, -1]) {
    const unknown = { ...data, histogram: { ...histogram, range_excluded } };
    assert.equal(scaleExclusions(unknown), undefined);
    assert.equal(scaleCounts(unknown)?.outside, 5);
  }
  assert.equal(scaleExclusions({ ...data, scale_counts: { total: 10, outside: 4 } }), undefined);
  assert.equal(scaleExclusions(data), undefined);
});

test("An exact 29 percent cut is inclusive regardless of the preview budget", () => {
  const exact = { ...data, population_total: 100, scale_counts: { total: 100, outside: 29 } };
  assert.equal(scaleAlert(exact, { ...factoryOptions, threshold: 29 })?.percent, 29);
  assert.equal(scaleAlert(exact, { ...factoryOptions, threshold: 29.001 }), undefined);
  assert.equal(scaleAlert(exact, { ...factoryOptions, warning: "count", threshold: 29 })?.percent, 29);
});

test("plot captions fit without squeezing or losing the leaf when both ends fit", () => {
  const measure = (s: string) => Array.from(s).length;
  for (const text of ["Overview · Sample 5 · All events › P1", "Overview · 样本 🔬 · 全部事件 › P1"]) {
    assert.equal(fitPlotTitle(text, 50, measure), text);
    assert.equal(fitPlotTitle(text, 13, measure), "Overview … P1");
    for (let width = 0; width < measure(text); ++width) {
      const label = fitPlotTitle(text, width, measure);
      assert.ok(measure(label) <= width);
      assert.doesNotMatch(label, /[\ud800-\udfff]/u);
    }
  }
  assert.equal(fitPlotTitle("🔬sample-02", 5, measure), "🔬s…02");
});


test("analysis display restrictions are opt-out, independent and backwards compatible", () => {
  for (const [showGateNames,showGatePercent] of [[false,true],[true,false],[false,false],[true,true]]) {
    const options = parseOptions(JSON.parse(JSON.stringify({showGateNames,showGatePercent})));
    assert.equal(options.showGateNames,showGateNames);
    assert.equal(options.showGatePercent,showGatePercent);
    assert.deepEqual(gateLabelView(showGateNames,showGatePercent)(defaultFormat),
      {...defaultFormat,gateName:showGateNames,percent:showGatePercent});
  }
  assert.deepEqual(parseOptions({showGatePercent:0, showGateNames:"false"}),factoryOptions);
});

test("global labels do not override local restrictions or alter the serialized plot", () => {
  const format: PlotFormat = {...defaultFormat, objects:{gateLabel:{size:12,text:"#123456"}}};
  const original = JSON.stringify(format);
  const hide = gateLabelView(false,true);
  const visible = gateLabelView(true,true);
  const effective = hide(format);
  assert.equal(hide(format),effective);
  assert.equal(visible(format),format);
  assert.equal(allowsGateLabel(effective,"name"),false);
  assert.equal(allowsGateLabel(effective,"percent"),true);
  assert.equal(allowsGateLabel(visible({...format,gateName:false}),"name"),false);
  const manual = hide({...format, objects:{gateLabel:{visible:false}}});
  assert.equal(allowsGateLabel(manual,"percent"),false);
  assert.equal(effective.objects,format.objects);
  assert.equal(JSON.stringify(format),original);
});

test("only a known color scale is remembered when switching out of grayscale", () => {
  for (const previousPalette of ["viridis","custom","inferno","spectral"])
    assert.equal(parseOptions({previousPalette}).previousPalette,previousPalette);
  for (const previousPalette of ["gray","unknown","__proto__","constructor",false,{},null])
    assert.equal(parseOptions({previousPalette}).previousPalette,"spectral");
});

test("analysis reset preserves fonts, colors, custom styles and the current histogram", () => {
  const previous: PlotFormat = {...defaultFormat,fill:"solid",smoothHistogram:true,smoothDensity:true,
    gradient:"gray",point:"#335555",grid:true,objects:{xTicks:{size:7.5}}};
  const next=resetPlotDisplay(previous);
  assert.deepEqual(next,{...defaultFormat,point:"#335555",grid:true,objects:{xTicks:{size:7.5}}});
  const custom = new Map([["B",{format:{...previous,font:"Verdana"},previous:"viridis" as const}]]);
  const saved = preserveLinkedFormats(custom,["A","B"].map(id=>({id,name:id,kind:"histogram"})),previous,next);
  assert.equal(saved.get("A")?.format,previous);
  assert.equal(saved.get("B"),custom.get("B"));
  assert.equal(custom.size,1);
  assert.equal(saved.has("new"),false);
});
