import { histogramFills, initialHistogramFormat } from "../src/histogram-format.ts";
import { test } from "node:test";
import { addLayers } from "../src/overlay-data.ts";
import assert from "node:assert/strict";
import { configuration, overlayChoices, projectionKey, choiceId, sampleMatches, matchedPopulation } from "../src/overlay-query.ts";
import { legendLabels, placeLegend, legendLabel, appendSamples, overlayDropHint, editorConfig, plainOverlay, switchOverlayLayer } from "../src/overlay-workspace.ts";
import type { Sample, PlotState } from "../src/types";
function fixture() {
  const plot: PlotState = {
    id: "p",
    visible: true,
    order: 0,
    kind: "scatter",
    name: "P",
    selected_gate_id: null,
    population_gate_id: null,
    settings: {
      x: 0,
      y: 1,
      max_points: 100,
      x_transform: { type: "linear" },
      y_transform: { type: "linear" },
    },
  };
  const base = {
    id: "base",
    name: "B",
    events: 150,
    channels: ["CD", "D"].map((name) => ({ name, label: "M", range: 1 })),
    plots: [plot],
    gates: [{ id: "a", name: "Keep", count: 10, parent_id: null }],
  } as Sample;
  const other = structuredClone(base);
  other.id = "second";
  other.name = "S";
  other.plots = [];
  other.channels.reverse();
  other.gates[0].id = "b";
  other.gates[0].count = 50;
  const w = { samples: [base, other], plot_views: [] };
  return { base, plot, other, w };
}

const defaults = { normalize: true, legend: false };
const overlayDropText = (...args: Parameters<typeof overlayDropHint>) => overlayDropHint(...args).label;
test("An applied overlay binds parent and axis identity, edits keep their order and never leak computed data", () => {
  const { base, other, plot, w } = fixture();
  plot.population_gate_id = "a";
  const key = projectionKey(base, plot),
    choices = overlayChoices(w, base, plot);
  const result = appendSamples(key, choices, [other.id, base.id, other.id], defaults);
  assert.ok(typeof result !== "string");
  assert.deepEqual(
    result.layers.map((l) => l.id),
    [choiceId(base.id, "a"), choiceId(other.id, "b")],
  );
  result.layers[1].visible = false;
  const next = appendSamples(key, choices, [other.id], defaults, result);
  assert.ok(typeof next !== "string");
  assert.ok(next.layers[1].visible && !result.layers[1].visible);
  assert.equal(appendSamples(key + "x", choices, [other.id], defaults, result), "incompatible");
  assert.equal(editorConfig(plot.id, next).layers.get(key), next.layers);
  assert.ok(!JSON.stringify(result).includes("events"));
});
test("Group drag is atomic on ambiguous, missing, unavailable and over-capacity sources", () => {
  const { base, plot, other, w } = fixture();
  plot.population_gate_id = "a";
  const key = projectionKey(base, plot);
  const drag = (ids: string[]) => appendSamples(key, overlayChoices(w, base, plot), ids, defaults);
  assert.equal(drag([other.id, "no-such-sample"]), "incompatible");
  other.gates.push({ ...other.gates[0], id: "duplicate" });
  assert.equal(drag([other.id]), "incompatible");
  other.gates.pop();
  other.gates[0].available = false;
  assert.equal(drag([other.id]), "incompatible");
  other.gates = [];
  const result = drag([other.id]);
  assert.ok(typeof result !== "string");
  assert.equal(result.layers[1].id, choiceId(other.id, null));
  for (let i = 0; i < 7; i++) w.samples.push({ ...other, id: "sample-" + i });
  assert.equal(drag(w.samples.map((s) => s.id)), "limit");
});

test("compact legends keep the well, replicate, population and gain mark before the extension", () => {
  const rows = ["A","B"].map((v,i) => ({title: "A"+(i+1)+" · Panel  "+v+(i ? ".NCF" : ".fcs")+" · G.fcs",star:"*"}));
  const expected = ["A1 · Panel  A · G.fcs*", "A2 · Panel  B · G.fcs*"];
  assert.deepEqual(legendLabels(rows,s=>s.length<=expected[0].length),expected);
  assert.deepEqual(legendLabels(rows,()=>true),rows.map(row=>row.title+"*"));
});

test("A narrow legend keeps the parent of long well names", () => {
  const prefix = "B2 · Ctrl_1 · B2 · SD 1 · ";
  assert.equal(
    legendLabel(prefix + "P1", "P1", (s) => s.length <= 40),
    "B2 · Ctrl_1 · SD 1 · P1",
  );
  assert.match(
    legendLabel(prefix + "全部", undefined, (s) => s.length <= 14),
    /全部$/,
  );
  assert.match(
    legendLabel(prefix + "P1", "P1", (s) => s.length <= 14),
    /P1$/,
  );
});

test("Sample picker and sample replacement resolve one explicit parent, independent of drawing variants", () => {
  const { base, plot, other, w } = fixture();
  plot.population_gate_id = "a";
  const fallback = { ...other, id: "fallback", gates: [] };
  const ambiguous = { ...other, id: "duplicate", gates: [...other.gates, { ...other.gates[0], id: "dup" }] };
  const unavailable = { ...other, id: "unavailable", gates: [{ ...other.gates[0], available: false }] };
  w.samples.push(fallback, ambiguous, unavailable);
  const options = overlayChoices(w, base, plot);
  const correct = options.find(c => c.id === choiceId(other.id, "b"))!;
  const variant = { ...correct, id: "extra", variant: "Second drawing" };
  options.splice(1, 0, variant);
  assert.deepEqual([...sampleMatches(options).values()].map(c => c.id), [
    choiceId(other.id, "b"), choiceId(fallback.id, null),
  ]);
  const target = options.filter(c => c.sample.id === other.id);
  assert.equal(matchedPopulation(target, "Keep"), correct);
  assert.equal(matchedPopulation(target.filter(c => c !== correct), "Keep"), undefined);
  assert.equal(matchedPopulation(target, "Absent")?.gateId, null);
  assert.equal(matchedPopulation(target, null)?.gateId, null);
  assert.equal(matchedPopulation([], "Keep"), undefined);
});

test("Legend toggles preserve layer identity, style and order and cannot hide the last layer", () => {
  const layers = [
    { id: "A", visible: true, color: "#123456", opacity: 75, weight: 4 },
    { id: "B", visible: true, color: "#0000aa", opacity: 10, marker: "cross" as const },
  ];
  const one = switchOverlayLayer(layers, "A");
  assert.deepEqual(one, [{ ...layers[0], visible: false }, layers[1]]);
  assert.equal(layers[0].visible, true);
  assert.equal(switchOverlayLayer(one, "B"), one);
  assert.equal(switchOverlayLayer(one, "unknown"), one);
  assert.deepEqual(switchOverlayLayer(one, "A"), layers);
});

test("New and saved histogram overlays keep the correct source of fill and smoothing", () => {
  assert.deepEqual(histogramFills.map(c => [c.plot, c.overlay]), [
    ["none", "none"], ["tint", "tinted"], ["solid", "filled"],
  ]);
  const { base, other, plot, w } = fixture();
  plot.kind = "histogram";
  const key = projectionKey(base, plot);
  const choices = overlayChoices(w, base, plot);
  for (const { plot: fill, overlay } of histogramFills) {
    for (const smoothHistogram of [true, false]) {
      const style = { fill, smoothHistogram };
      const expected = { normalize: true, style: "overlaid", fill: overlay, smooth: smoothHistogram };
      assert.deepEqual(initialHistogramFormat(true, style), expected);
      const first = appendSamples(key, choices, [other.id], defaults, undefined, style);
      assert.ok(typeof first !== "string");
      assert.deepEqual(first, { ...first, ...expected, legend: false });
      const saved = { ...first, normalize: false, smooth: false, fill: "none" as const, style: "half" as const };
      const next = appendSamples(key, choices, [other.id], defaults, saved, style);
      assert.deepEqual(next, saved);
      assert.deepEqual(initialHistogramFormat(true, style, editorConfig(plot.id, saved)), {
        normalize: false, smooth: false, fill: "none", style: "half",
      });
    }
  }
});

test("legends keep the identifying digits, populations and gain marks in the available space", () => {
  const rows = ["01","02","03"].map(id => ({
    title: "Study_replication_series_" + id + ".fcs · P1", gate:"P1", star:"*",
  }));
  const labels = legendLabels(rows, s => s.length <= 16);
  assert.equal(new Set(labels).size,3);
  labels.forEach((s,i) => {
    assert.ok(s.length <= 16);
    assert.ok(s.endsWith("0"+(i+1)+" · P1*"));
  });
  const middle = legendLabels(["乙","丙"].map(id => ({title:"合成样本批次和来源"+id+"同一检测日期 · 全部"})), s => s.length <= 11);
  assert.ok(middle[0].includes("乙") && middle[1].includes("丙"));
  assert.deepEqual(legendLabels([{title:"A1 · P1"},{title:"B1 · P1"}],()=>true),["A1 · P1","B1 · P1"]);
});

test("unresolved legend names use unique visible row numbers without splitting surrogate pairs", () => {
  const rows = Array.from({length:8},()=>({title:"实验🧪同名 · 门一",star:"*"}));
  const small = legendLabels(rows,s=>s.length<=4);
  assert.deepEqual(small,rows.map((_,i)=>"#"+(i+1)+"*"));
  for (let n=5;n<20;n++) {
    const lines = legendLabels(rows,s=>s.length<=n);
    assert.equal(new Set(lines).size,8);
    assert.ok(lines.every(s=>!/[\ud800-\udfff]/u.test(s)&&s.length<=n));
  }
});

test("legend placement retains default until obstructed, then keeps the frame and avoids control points", () => {
  const area={left:70,top:20,width:280,height:225};
  const preferred={left:185,top:24,width:161,height:49,step:15};
  assert.equal(placeLegend(area,preferred,[[102,52]]),preferred);
  assert.deepEqual(placeLegend(area,preferred,[[290,45]]),{...preferred,left:74});
  assert.deepEqual(placeLegend(area,preferred,[[290,45],[116,46]]),{...preferred,top:192});
  assert.equal(placeLegend(area,preferred,[[290,45],[100,45],[290,205],[100,205]]),preferred);
});

import {labelBox,layoutLabels} from "../src/gate-labels.ts";
test("one automatic caption yields to a legend, while a user position remains fixed", () => {
  const area={left:0,top:0,width:280,height:225};
  const box=labelBox("P1",[150,28],50,18,area);
  const legend={left:130,top:4,width:146,height:44};
  const [result]=layoutLabels([{box,fixed:false}],area,[],legend);
  assert.equal(result.top,50);
  assert.equal(result.left,box.left);
  assert.equal(layoutLabels([{box,fixed:true}],area,[],legend)[0],box);
  assert.equal(layoutLabels([{box,fixed:false}],area)[0],box);
});


test("Overlay drop hint separates named and fallback gates and counts each incoming tube once", () => {
  const { base, plot, other, w } = fixture();
  plot.population_gate_id = "a";
  w.samples.push({ ...other, id: "extra", gates: [] });
  const choices = overlayChoices(w, base, plot);
  const ids = [base.id, other.id, other.id, "extra"];
  const result = appendSamples(projectionKey(base,plot), choices, ids, defaults);
  assert.equal(overlayDropText(result, choices, ids, true, true), "叠加 · Keep × 1 · 全部事件 × 1");
  assert.equal(overlayDropText(result, choices, ids, false, false), "Preview overlay · Keep × 1 · All events × 1");
  assert.equal(overlayDropText("limit", choices, ids, true, false), "Up to 8 layers");
  assert.equal(overlayDropText("incompatible", choices, ids, false, true), "请检查样本、通道和同名门");
});

test("A removed overlay clears the selected plot only, even with identical names", () => {
  const { base, plot, other, w } = fixture();
  const twin = { ...plot, id: "p2" };
  const key = projectionKey(base, plot);
  const config = appendSamples(key, overlayChoices(w, base, plot), [other.id], defaults);
  assert.ok(typeof config !== "string");
  const a = configuration(w, undefined, base, plot);
  const b = configuration(w, undefined, base, twin);
  a.save(editorConfig(plot.id, config));
  b.save(editorConfig(twin.id, { ...config, key: projectionKey(base, twin) }));
  a.clear();
  assert.equal(configuration(w, undefined, base, plot).read(), undefined);
  assert.deepEqual(b.read()?.layers.get(projectionKey(base, twin)), config.layers);
});

test("Channel switches retain independent overlay styles and legend positions without exposing other drafts", () => {
  const { base, other, plot, w } = fixture();
  const key = projectionKey(base, plot);
  const a = appendSamples(key, overlayChoices(w, base, plot), [other.id], defaults);
  assert.ok(typeof a !== "string");
  const alternate = { ...plot, id: "b", settings: { ...plot.settings, x: 1, y: 0 } };
  const otherKey = projectionKey(base, alternate);
  const b = { ...a, key: otherKey, legend: false, normalize: false, style: "offset" as const, fill: "none" as const };
  const first = editorConfig(plot.id, { ...a, legend: true, smooth: true, position: { x: 38, y: 60 } });
  const second = editorConfig(alternate.id, b, first);
  assert.equal(first.presentations?.size, 1);
  assert.equal(second.presentations?.size, 2);
  assert.deepEqual(second.presentations?.get(key), {
    normalize: true, smooth: true, fill: "tinted", style: "overlaid", legend: true, position: { x: 38, y: 60 },
  });
  assert.deepEqual(second.presentations?.get(otherKey), {
    normalize: false, smooth: false, fill: "none", style: "offset", legend: false, position: undefined,
  });
  const revised = editorConfig(plot.id, { ...a, legend: false }, second);
  assert.equal(revised.presentations?.get(key)?.position, undefined);
  assert.deepEqual(revised.presentations?.get(otherKey), second.presentations?.get(otherKey));
  assert.equal(second.presentations?.get(key)?.legend, true);
  assert.equal(revised.layers.get(otherKey), b.layers);
  assert.equal("presentations" in b, false);
});
test("OK removes only an unmodified sole base layer and keeps explicit styles", () => {
  const layers = addLayers([], ["host"]);
  const standard = layers[0];
  assert.equal(plainOverlay(layers, "host", false), true);
  assert.equal(plainOverlay([{...standard, marker:"square", weight:1.7}], "host", false), true);
  assert.equal(plainOverlay([{...standard, weight:1.45}], "host", true), true);
  assert.equal(plainOverlay([{...standard, weight:1.45}], "host", false), false);
  assert.equal(plainOverlay([{...standard, marker:"cross"}], "host", false), false);
  for (const histogram of [true, false]) {
    assert.equal(plainOverlay([], "host", histogram), false);
    assert.equal(plainOverlay(layers, "other", histogram), false);
    assert.equal(plainOverlay(addLayers(layers, ["other"]), "host", histogram), false);
    assert.equal(plainOverlay([{...standard, color:"#24fbaa"}], "host", histogram), false);
    assert.equal(plainOverlay([{...standard, opacity:65}], "host", histogram), false);
    assert.equal(plainOverlay([{...standard, weight:4}], "host", histogram), false);
  }
});

test("Multi-tube drops identify the exact fallback tube or block all incoming layers", () => {
  const {base, plot, other, w} = fixture();
  plot.population_gate_id="a";
  const third={...structuredClone(other), id:"three", name:"Third"};
  third.gates=[];
  w.samples.push(third);
  const ids=[base.id,other.id,third.id,third.id];
  const evaluate=()=>{
    const choices=overlayChoices(w,base,plot);
    const result=appendSamples(projectionKey(base,plot),choices,ids,defaults);
    return {result,...overlayDropHint(result,choices,ids,true,false,{owner:base,plot,samples:w.samples})};
  };
  const match=evaluate();
  assert.equal(typeof match.result,"object");
  assert.equal(match.fallback,true);
  assert.equal(match.label,"Overlay · No matching gate → All events × 1 · Third · Keep × 1");
  third.gates=[{...other.gates[0],available:false}];
  assert.deepEqual(evaluate(),{result:"incompatible",fallback:false,label:"Gate unavailable · Keep · Third"});
  third.gates.push({...other.gates[0],id:"two"});
  assert.deepEqual(evaluate(),{result:"incompatible",fallback:false,label:"Duplicate gate · Keep · Third"});
  other.channels[0].name="Another";
  assert.deepEqual(evaluate(),{result:"incompatible",fallback:false,label:"Y · D · missing channel · S (+1)"});
});
