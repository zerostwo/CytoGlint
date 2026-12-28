import { traceFitPath } from "../src/fit-chart-output.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { fitAxisTitle, fitDescription, fitTitleLines } from "../src/fit-caption.ts";
import {
  applyMove,
  asHistogram,
  curves,
  cycleIssue,
  cycleModel,
  tailRegions,
  defaultDisplay,
  fitDisplays,
  fitFamily,
  fitDiagnostic,
  movePeak,
  peakTools,
  resetInput,
  reviewable,
  setConstraint,
  suggested,
} from "../src/fit-panel.ts";
import { readFitViews, type FitView } from "../src/fit-views.ts";
import { fitPopulation, movedInput, peakLocked, revisedFit } from "../src/fit-edits.ts";
import { sourceForFit } from "../src/fit-record.ts";
import type { Sample } from "../src/types";
import type { Workspace } from "../src/types";
import type { StoredFit } from "../src/fit-record";
import { fitClipboard, reportCells } from "../src/fit-report.ts";
import { fitAxis, fitHistogram, reportFitAppearance } from "../src/fit-appearance.ts";
import { defaultFormat, type PlotFormat } from "../src/plot-format.ts";
import { checkedFit, type FitInput, type FitResult } from "../src/fit-record.ts";

test("fit defaults follow the chosen family and an existing plot overrides only its own family", () => {
  assert.equal(fitFamily("watson"), fitFamily("djf"));
  assert.equal(fitFamily("proliferation"), "proliferation");
  const options = { fitLabels: true, proliferationFitLabels: false };
  const initial = fitDisplays("histogram", options);
  assert.equal(initial.histogram.stats, defaultDisplay.stats);
  assert.equal(initial.proliferation.stats, false);
  assert.equal(initial.cycle.stats, true);
  const saved = { ...defaultDisplay, stats: true, fill: false, colors: { observed: "#ca12ab" } };
  const reopened = fitDisplays("proliferation", options, saved);
  assert.deepEqual(reopened.proliferation, saved);
  assert.deepEqual(reopened.cycle, initial.cycle);
  const cycle = fitDisplays("watson", options, { ...saved, stats: false });
  assert.equal(cycle.cycle.stats, false);
  assert.deepEqual(cycle.proliferation, initial.proliferation);
  assert.deepEqual(fitDisplays("djf", options), initial);
});

const input: FitInput = {
  kind: "djf",
  channel: 0,
  sample_id: "s1",
  gate_id: "g2",
  bins: 128,
  s_shape: "trapezoid",
};
const values = Array.from({ length: 128 }, () => 3);
const result: FitResult = {
  kind: "djf",
  sample_id: "s1",
  gate_id: "g2",
  channel: 0,
  channel_name: "Signal",
  bins: 128,
  min: 0,
  max: 256,
  bin_width: 2,
  x: values.map((_, i) => 2 * i + 1),
  counts: values,
  included: 384,
  excluded: 2,
  selected_events: 386,
  coordinate_space: "raw_intensity",
  parameter_units: {},
  status: "ok",
  result: { converged: true, curves: { g1: values, s: values, g2: values, total: values } },
  initial: { g1_mean: 98, g2_mean: 196 },
  metrics: { g1_mean: 100, g2_mean: 200, g1_cv: 6, g2_cv: 4, freq_g1: 57, freq_s: 13, freq_g2: 30 },
};

test("switching channel or gate drops peak constraints and limits but retains the model and bin count", () => {
  const source = setConstraint({ ...input, min: 0, max: 250 }, "g1_mean", 97, true);
  const changed = resetInput(source, { channel: 2, gate_id: null });
  assert.deepEqual(changed, { ...input, channel: 2, gate_id: null });
  assert.equal(source.g1_mean, 97);
  assert.equal(source.min, 0);
  const model = resetInput(source, { kind: "proliferation" });
  assert.equal(model.model, "standard");
  assert.equal(model.s_shape, undefined);
});

test("histogram fallback retains population, coordinate system and limits without constraints", () => {
  const source: FitInput = {
    ...resetInput(input, { kind: "proliferation" }),
    min: 2,
    max: 5,
    parent_mean: 4,
    sigma: 0.06,
    fixed: ["sigma"],
  };
  assert.deepEqual(asHistogram(source), {
    sample_id: "s1",
    gate_id: "g2",
    kind: "histogram",
    channel: 0,
    bins: 128,
    min: 2,
    max: 5,
    log10: true,
  });
  assert.ok(!asHistogram(input).log10);
});
test("centre and edge drags change only their own constraints and use percent CV", () => {
  const peaks = peakTools(input, result),
    p = peaks[0];
  assert.equal(p.mean, 100);
  assert.equal(p.sd, 6);
  const shifted = movePeak(p, "mean", 5, peaks, result);
  const first = applyMove(input, shifted, "mean");
  assert.equal(first.g1_mean, 105);
  assert.deepEqual(first.fixed, ["g1_mean"]);
  assert.equal(first.g1_cv, undefined);
  const right = movePeak(p, "right", 2, peaks, result),
    left = movePeak(p, "left", -2, peaks, result);
  assert.deepEqual(right, left);
  const both = applyMove(first, left, "left");
  assert.equal(both.g1_cv, 8);
  assert.deepEqual(both.fixed, ["g1_mean", "g1_cv"]);
  assert.equal(setConstraint(both, "g1_cv", undefined).g1_cv, undefined);
  assert.deepEqual(setConstraint(both, "g1_cv", undefined).fixed, ["g1_mean"]);
  assert.ok(movePeak(p, "mean", 999, peaks, result).mean < peaks[1].mean);
  assert.equal(movePeak(p, "left", 50, peaks, result).sd, 0.5);
  assert.equal(movePeak(p, "right", 90, peaks, result).sd, 40);
  assert.equal(input.fixed, undefined);
});
test("parent peak width uses log10 SD and per-generation keys never become cycle percentages", () => {
  const request = resetInput(input, { kind: "proliferation" });
  const data: FitResult = {
    ...result,
    kind: "proliferation",
    min: 2,
    max: 5,
    metrics: { parent_mean: 4, sigma: 0.065, generations: 2, freq_g0: 50, freq_g1: 50, mean_g1: 5000 },
    result: { converged: true, components: [values, values], predicted_counts: values },
  };
  const peaks = peakTools(request, data);
  const shifted = movePeak(peaks[0], "left", -0.005, peaks, data);
  assert.equal(applyMove(request, shifted, "left").sigma, 0.07);
  assert.deepEqual(
    curves(data, defaultDisplay, true).map((c) => c.id),
    ["gen0", "gen1", "total"],
  );
  const cells = reportCells(data, false);
  assert.equal(cells.find((c) => c.key === "freq_g1")?.label, "Gen 1 %");
  assert.equal(
    cells.find((c) => c.key === "freq_g2"),
    undefined,
  );
  assert.equal(cells.find((c) => c.key === "mean_g0")?.value, "—");
});
test("invalid or nonconverging fits keep diagnostic curves but supply no reportable metrics", () => {
  for (const status of ["not_converged", "invalid_fit"] as const) {
    const data = { ...result, status };
    assert.equal(reviewable(data), false);
    assert.equal(suggested(data, "g1_mean"), 98);
    assert.equal(curves(data, defaultDisplay, false).length, 4);
    assert.deepEqual(reportCells(data, false), []);
  }
  assert.equal(reviewable({ ...result, result: { converged: false } }), false);
  assert.equal(reviewable({ ...result, kind: "histogram" }), false);
  assert.equal(fitDiagnostic("Specify a parent peak", true), "请指定亲代峰。");
  assert.equal(fitDiagnostic("Not translated yet", true), "Not translated yet");
});
test("mismatched sample, population, event count, channel and malformed histogram are rejected", () => {
  const source = { channel: "Signal", count: 386, population: "P2", sample: "S", signature: "", label: "" };
  assert.equal(checkedFit(input, result, source), result);
  for (const bad of [
    { sample_id: "s2" },
    { gate_id: null },
    { channel: 1 },
    { included: 383 },
    { x: [0, 1] },
    { counts: values.map(() => 0) },
  ])
    assert.throws(() => checkedFit(input, { ...result, ...bad }, source));
});

test("a single parent peak releases an inapplicable ratio constraint", () => {
  const division = resetInput(input, { kind: "proliferation" });
  const fixed = setConstraint(division, "ratio", 0.5, true);
  const single = setConstraint(fixed, "generations", 1);
  assert.equal(single.ratio, undefined);
  assert.equal(single.fixed, undefined);
  assert.equal(fixed.ratio, 0.5);
});

test("Cycle model changes retain limits and locks but never send DJF options to Watson", () => {
  const sync = setConstraint({ ...input, synchronous_s: true, tail_sd: 3, g1_min: 90, g2_max: 210 }, "g1_cv", 5, true);
  const watson = cycleModel(sync, "watson");
  assert.equal(watson.kind, "watson");
  assert.equal(watson.g1_min, 90);
  assert.equal(watson.g2_max, 210);
  assert.equal(watson.tail_sd, 3);
  assert.deepEqual(watson.fixed, ["g1_cv"]);
  assert.ok(!("s_shape" in watson || "synchronous_s" in watson));
  assert.equal(cycleModel(watson, "djf").s_shape, "rectangle");
  assert.equal(sync.synchronous_s, true);
  const next = resetInput(sync, { gate_id: "g5" });
  assert.deepEqual(next, { ...input, gate_id: "g5", synchronous_s: true, tail_sd: 3 });
  assert.deepEqual(resetInput(sync), { ...input, synchronous_s: true });
  for (const other of [asHistogram(sync), resetInput(sync, { kind: "proliferation" })]) {
    assert.ok(!("synchronous_s" in other || "tail_sd" in other || "g1_min" in other || "g2_max" in other));
  }
});

test("Cycle peak controls reject swapped, clipped and nonfinite bounds and constrain a manual drag", () => {
  const valid = { ...input, min: 0, max: 255, g1_min: 90, g1_max: 108, g2_min: 186, g2_max: 220 };
  for (const tail_sd of [1, 2.5, 6]) assert.equal(cycleIssue({ ...valid, tail_sd }, false), "");
  for (const bad of [
    { g1_min: NaN }, { g1_max: Infinity }, { g1_min: -1 }, { g2_max: 257 }, { g1_max: 90 },
    { g1_mean: 89 }, { g2_mean: 221 }, { tail_sd: 0.9 }, { tail_sd: 6.001 }, { tail_sd: NaN },
  ]) {
    assert.ok(cycleIssue({ ...valid, ...bad }, false));
    assert.match(cycleIssue({ ...valid, ...bad }, true), /[一-龥]/);
  }
  const peaks = peakTools(valid, result);
  assert.equal(movePeak(peaks[0], "mean", -60, peaks, result).mean, 90);
  assert.equal(movePeak(peaks[1], "mean", 100, peaks, result).mean, 220);
  assert.equal(movePeak(peaks[1], "mean", -100, peaks, result).mean, 186);
  assert.equal(movePeak(peaks[0], "mean", 100, peaks, result).mean, 108);
  const coupled = peakTools(setConstraint(valid, "g2_g1_ratio", 2, true), result);
  assert.equal(movePeak(coupled[0], "mean", -100, coupled, result).mean, 93);
  assert.equal(movePeak(coupled[1], "mean", 100, coupled, result).mean, 216);
});

test("Tail display preserves zero counts, omits clipped bounds and withholds failed-fit estimates", () => {
  const data = { ...result, metrics: {
    ...result.metrics, freq_sub_g1: 0, freq_super_g2: 3.125, sub_g1_limit: 88, super_g2_limit: 216
  }, result: { ...result.result, sub_g1_count: 0, super_g2_count: 12 } };
  assert.deepEqual(tailRegions(data).map(r => [r.id, r.start, r.end, r.edge, r.count]),
    [["sub_g1", 0, 88, 88, 0], ["super_g2", 216, 256, 216, 12]]);
  assert.deepEqual(tailRegions({ ...data, min: 88 }).map(r => r.id), ["super_g2"]);
  assert.deepEqual(tailRegions({ ...data, metrics: { ...data.metrics, freq_super_g2: null } }).map(r => r.id), ["sub_g1"]);
  assert.deepEqual(tailRegions({ ...data, status: "not_converged" }), []);
  assert.deepEqual(tailRegions(result), []);
});

test("Sync S is an overlay. It never modifies modeled S or the sum and its color can be restored", () => {
  const data = { ...result, result: { ...result.result, synchronous_s: true, sync_s_curve: values.map(() => 1) } };
  const display = { ...defaultDisplay, colors: { sync_s: "#bf63ba" } };
  const series = curves(data, display, false);
  assert.deepEqual(series.map(s => s.id), ["g1", "s", "g2", "sync_s", "total"]);
  assert.equal(series[3].color, "#bf63ba");
  assert.equal(series[1].values, values);
  assert.equal(series[4].values, values);
  assert.ok(!curves({ ...data, result: { ...data.result, sync_s_curve: [0] } }, display, true)
    .some(s => s.id === "sync_s"));
  const link = "f".repeat(32);
  const ws = { samples: [{ id: "s1", plots: [{ id: "plot1", kind: "histogram" }] }] } as Workspace;
  const fit = { input, linkId: link } as StoredFit;
  const read = (color: string) => readFitViews({ version: 1, rows: [
    { sample: "s1", plot: "plot1", link, display: { ...display, colors: { sync_s: color } } },
  ] }, ws, [fit]);
  assert.deepEqual(read("#bf63ba").rows[0].display, display);
  assert.equal(read("rgb(2,2,2)").skipped, 1);
});

function tileFixture() {
  const owner = {
    id: "s1", name: "Sample A", events: 772,
    channels: [{ name: "Signal", label: "DNA" }],
    gates: [
      { id: "g2", name: "Live", parent_id: null, count: 386 },
      { id: "g3", name: "Selected", parent_id: null, count: 386 },
      { id: "g4", name: "Blocked", parent_id: null, count: 386, available:false },
    ],
  } as unknown as Sample;
  const link = "a".repeat(32);
  const view: FitView = {
    sample: owner.id, plot: "p1", display:defaultDisplay, link,
    record: {
      id: "1", linkId: link, groupId: link, name: "Fit", source: sourceForFit(owner,input)!,
      input, result, sample: owner.name, population: "Live", channel: "Signal", status:"ok",
    },
  };
  return { owner, view };
}

test("fit clipboard pairs compact report values with a full precision table from the fitted population", () => {
  const { owner, view } = tileFixture();
  const plot = { id: view.plot, name: "=Unsafe\tPlot" };
  const channel = "Signal · DNA";
  const metrics = { ...result.metrics, freq_g1: 57.123456, freq_g2: 29.876544, g2_sd: 0 };
  view.record.result = { ...result, metrics };
  const copy = fitClipboard(view, owner, plot, channel, false)!;
  assert.deepEqual(copy.image.caption, ["Sample A", plot.name, "Live", channel, "DJF"]);
  assert.deepEqual(copy.image.table[0], ["Population events", "386", "In fit range", "384"]);
  assert.deepEqual(copy.image.table[1], ["G0/G1 %", "57.12", "S %", "13"]);
  assert.ok(copy.image.table.every(row => row.length === 4));
  const [header, ...rows] = copy.text(true).split("\r\n");
  assert.equal(header, "Sample\tPlot\tPopulation\tChannel\tModel\tMetric\tValue");
  assert.equal(copy.text(false), rows.join("\r\n"));
  assert.ok(rows.every(row => row.split("\t").length === 7));
  assert.equal(rows[2], "Sample A\t'=Unsafe Plot\tLive\tSignal · DNA\tDJF\tG0/G1 %\t57.123456");
  assert.ok(rows.some(row => row.endsWith("\tG2 SD\t0")));
  assert.ok(rows.some(row => row.endsWith("\tG1 SD\t")));
  assert.equal(view.record.result.metrics.freq_g1, 57.123456);
});

test("fit clipboard recognizes proliferation, all events and post gain without marking numeric TSV cells", () => {
  const { owner, view } = tileFixture();
  owner.events = 386;
  owner.post_gain = [1.5];
  const q: FitInput = { ...input, kind: "proliferation", gate_id: null, model: "floating" };
  view.record = {
    ...view.record, input: q, source: sourceForFit(owner, q)!,
    result: { ...result, kind: q.kind, gate_id: null,
      result: { converged: true, model: { type: q.model } },
      metrics: { generations: 2, freq_g0: 80, freq_g1: 20, mean_g1: 9.125 } },
  };
  const copy = fitClipboard(view, owner, { id: view.plot, name: "Plot 1" }, "Signal* · DNA", true)!;
  assert.deepEqual(copy.image.caption.slice(2), ["全部事件", "Signal* · DNA", "浮动"]);
  const cells = copy.image.table.flat();
  assert.equal(cells[cells.indexOf("第 1 代 %") + 1], "20*");
  assert.equal(cells.includes("第 2 代 %"), false);
  assert.match(copy.text(true), /^样本\t图\t群体\t通道\t模型\t指标\t值\r\n/);
  assert.ok(copy.text(false).endsWith("\t第 1 代 峰值\t9.125"));
});

test("fit copy rejects stale, cross-linked, nonconverging or equal-count mismatched results", () => {
  const { owner, view } = tileFixture();
  const copy = (v: FitView, s = owner) => fitClipboard(v, s, { id: view.plot, name: "Host" }, "Signal", false);
  assert.ok(copy(view));
  assert.equal(copy({ ...view, sample: "other" }), undefined);
  assert.equal(copy({ ...view, plot: "other" }), undefined);
  assert.equal(copy({ ...view, link: "other" }), undefined);
  assert.equal(copy(view, { ...owner, post_gain: [1.5] }), undefined);
  for (const patch of [
    { status: "stale" as const }, { result: undefined },
    { result: { ...result, gate_id: "g3" } },
    { result: { ...result, status: "not_converged" as const } },
  ]) assert.equal(copy({ ...view, record: { ...view.record, ...patch } }), undefined);
});

test("placed peak edits respect fixed ratios, blocked drags, stale fits and component units", () => {
  const { view } = tileFixture();
  const peaks = peakTools(input, result);
  const frozen = setConstraint(setConstraint(input,"g1_mean",100,true),"g2_g1_ratio",2,true);
  const locked = {...view, record: {...view.record, input:frozen}};
  assert.ok(peakLocked(frozen,peaks[1]));
  assert.equal(movedInput(locked,peaks,peaks[1],"mean",2),undefined);
  assert.equal(movedInput(locked,peaks,peaks[1],"left",-1)?.g2_cv,4.5);
  assert.equal(movedInput(view,peaks,peaks[0],"mean",0),undefined);
  assert.equal(movedInput(view,peaks,peaks[0],"left",NaN),undefined);
  assert.equal(movedInput(view,peaks,peaks[0],"mean",2)?.g1_mean,102);
  view.record.status = "stale";
  assert.equal(movedInput(view,peaks,peaks[0],"mean",2),undefined);
});

test("changing a placed fit's source starts fresh and keeps the old population and references", () => {
  const { owner, view } = tileFixture();
  view.record.input = setConstraint({...input,min:0,max:256},"g1_mean",100,true);
  for (const id of ["g2","g4","missing"]) assert.equal(fitPopulation(view,owner,id),undefined);
  assert.equal(fitPopulation(view,{...owner,id:"other"},"g3"),undefined);
  const next = fitPopulation(view,owner,"g3")!;
  assert.deepEqual(next,{...input,gate_id:"g3"});
  assert.equal(fitPopulation(view,owner,null)?.gate_id,null);
  const response = {...result, gate_id:"g3"};
  assert.throws(() => revisedFit(view,owner,next,response));
  const fork = { id: "2", link: "b".repeat(32) };
  const updated = revisedFit(view,owner,next,response,fork);
  assert.equal(updated.linkId,fork.link);
  assert.equal(updated.groupId,fork.link);
  assert.equal(updated.population,"Selected");
  assert.equal(view.record.input.gate_id,"g2");
  assert.notEqual(updated.source.signature,view.record.source.signature);
});

test("only a matching converged fit can update the active record, never an equal-count stale source", () => {
  const { view, owner } = tileFixture();
  assert.equal(revisedFit(view,owner,input,result).linkId,view.link);
  assert.throws(() => revisedFit(view,owner,input,{...result,status:"not_converged"}));
  assert.throws(() => revisedFit(view,owner,input,{...result,gate_id:"g3"}));
  assert.throws(() => revisedFit(view,{...owner,post_gain:[1.5]},input,result));
  assert.throws(() => revisedFit(view,owner,{...input,channel:2},result));
});

test("fit histogram uses the plot color and fill, without overwriting an observed-color override", () => {
  const format = { ...defaultFormat, histogram: "#991122" };
  assert.deepEqual(fitHistogram(format,defaultDisplay), { color:format.histogram, opacity:.38 });
  assert.equal(fitHistogram({...format,fill:"none"},defaultDisplay).opacity,0);
  assert.deepEqual(fitHistogram({...format,fill:"solid"}, {...defaultDisplay,colors:{observed:"#77aa11"}}),
    {color:"#77aa11",opacity:1});
});

test("fit ticks share a multiplier only with a visible linear title, and labels never move grid marks", () => {
  const format: PlotFormat = {...defaultFormat,objects:{xTicks:{weight:2},xLabel:{visible:false}}};
  const xAxis = (f: PlotFormat) => fitAxis(f,false,[0,1e5],[60,640],[46,641],false,(_,s)=>s.length*7);
  const original = xAxis(defaultFormat);
  assert.equal(original.caption,"(10⁵)");
  const axis = xAxis(format);
  assert.equal(axis.caption,"");
  assert.equal(axis.weight,2);
  assert.equal(axis.labels.at(-1)?.label,"10⁵");
  assert.ok(axis.labels.at(-1)!.pixel < axis.marks.at(-1)!.pixel);
  assert.deepEqual(axis.marks,original.marks);
  const hidden = xAxis({...format,numbers:false});
  assert.equal(hidden.labels.length,0);
  assert.deepEqual(hidden.marks,original.marks);
  const yAxis = fitAxis(format,true,[0,4000],[260,40],[36,264],true,(_,s)=>s.length*7);
  assert.ok(yAxis.labels.some(t=>t.pixel===260 && t.label==="0"));
  const log = fitAxis(format,false,[1,5],[60,640],[42,659],true,(_,s)=>s.length*7);
  assert.deepEqual(log.labels.map(t=>t.label),["10¹","10²","10³","10⁴","10⁵"]);
  assert.equal(log.caption,"");
});

test("a report fit reuses only a unique host with the same owner and fit link", () => {
  const {view} = tileFixture();
  const custom = {...defaultFormat,grid:true};
  const views = new Map([["one",view]]);
  const styles = { views, get:(id:string)=>id===view.plot ? custom : defaultFormat, base:defaultFormat };
  const style = reportFitAppearance(styles,view.record);
  assert.equal(style?.format,custom);
  assert.equal(style?.display,view.display);
  for (const record of [
    {...view.record,linkId:undefined}, {...view.record,id:"unrelated"},
    {...view.record,input:{...view.record.input,sample_id:"s2"}},
  ]) assert.equal(reportFitAppearance(styles,record)?.format,defaultFormat);
  views.set("two",{...view,plot:"other"});
  assert.equal(reportFitAppearance(styles,view.record)?.format,defaultFormat);
  views.delete("two");
  view.record.status = "stale";
  assert.equal(reportFitAppearance(styles,view.record)?.format,defaultFormat);
});

test("fit charts retain complete descriptions and distinguish log values from linear powers", () => {
  const width = (s: string) => Array.from(s).length;
  const channel = "DNA-A* · BV650 CD45 · " + "标记🧪".repeat(25);
  for (const zh of [true, false]) {
    const power = "(10⁵)";
    const scale = zh ? "线性" : "Linear";
    const x = fitAxisTitle(channel, false, zh, power, 37, width);
    assert.equal(x.full, channel + " · " + scale + " " + power);
    assert.equal(x.label, "DNA-A* · BV650 CD45… · " + scale + " " + power);
    const log = fitAxisTitle(channel, true, zh, "", 37, width);
    assert.equal(log.label, "DNA-A* · BV650 CD45… · Log₁₀");
    assert.equal(fitDescription(x.full, "Events"), "X " + x.full + " · Y Events");
    assert.equal(fitDescription("", "Events"), "Y Events");
    assert.equal(fitDescription("", ""), "");
    for (let n = 6; n <= 72; n++) {
      const text = fitAxisTitle(channel, false, zh, power, n, width).label;
      assert.ok(text.endsWith(power) && width(text) <= n, text);
      assert.doesNotMatch(text, /CD4…|[\ud800-\udfff]/u);
    }
  }
});

test("fit PNG titles wrap long runs and retain the final result status within a bounded height", () => {
  const width = (s: string) => Array.from(s).length;
  assert.deepEqual(fitTitleLines("Cell cycle · DNA", 20, width), ["Cell cycle · DNA"]);
  assert.deepEqual(fitTitleLines("Sample test 105,630", 12, width), ["Sample test","105,630"]);
  const raw = "合成样本 · " + "荧光🔬".repeat(8) + " · 已收敛";
  const lines = fitTitleLines(raw, 14, width);
  assert.equal(lines.join("").replaceAll(" ", ""), raw.replaceAll(" ", ""));
  assert.ok(lines.every(line => width(line) <= 14 && !/[\ud800-\udfff]/u.test(line)));
  const large = fitTitleLines("样本".repeat(800) + " · Converged", 21, width);
  assert.equal(large.length, 6);
  assert.ok(large.includes("…") && large.at(-1)?.endsWith("Converged"));
});

test("Fit output retains step bins, negative ticks and curve boundaries", () => {
  const points: unknown[] = [];
  const ctx = {
    moveTo: (x: number, y: number) => { points.push(["M", x, y]); },
    lineTo: (x: number, y: number) => { points.push(["L", x, y]); },
    closePath: () => { points.push(["Z"]); },
  };
  traceFitPath(ctx,"M10 3H12V1.5h0.25v-2L1e-6 2ZM2 5");
  assert.deepEqual(points, [["M",10,3],["L",12,3],["L",12,1.5],["L",12.25,1.5],["L",12.25,-.5],["L",1e-6,2],["Z"],["M",2,5]]);
  for (const d of ["M10 NaN", "M10 4Q1 2 3 4", "M0 1L1e900 2", "M1 2V"]) {
    assert.throws(() => traceFitPath(ctx, d));
  }
});
