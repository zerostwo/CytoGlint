import { gainFrames, gainTrial } from "../src/gain-drag.ts";
import type { GainPreview, GainRequest } from "../src/post-gain.ts";

import test from "node:test";
import assert from "node:assert/strict";
import { gainAxis, peakAt, peakPath } from "../src/peak-gain.ts";
import { logicleScale } from "../src/axis-preview.ts";
import { axisGainRows, gainControl } from "../src/gain-indicator.ts";
import type { Sample, PlotState, Transform } from "../src/types";

const bi = { type: "logicle", t: 262144, w: .5, m: 4.5, a: 0 } as const;
const cases: [Transform, number, number, (x: number) => number][] = [
  [{ type: "linear" }, -500, 500, x => x],
  [{ type: "log10" }, 0, 5, Math.log10],
  [{ type: "asinh", cofactor: 150 }, -4, 4, x => Math.asinh(x / 150)],
  [bi, -.3, 1, logicleScale(bi).forward],
];
for (const [scale, lo, hi, forward] of cases) {
  test("Dragging a " + scale.type + " peak multiplies raw values, preserves prior gain", () => {
    const axis = gainAxis(scale, lo, hi, 400);
    const pixel = (raw: number) => (forward(raw) - lo) * 400 / (hi - lo);
    for (const raw of scale.type === "log10" ? [15, 150] : [-100, 150]) {
      const a = pixel(raw), b = pixel(raw * 1.5);
      assert.ok(Math.abs(axis.factor(2, a, b)! - 3) < 1e-9);
      assert.ok(Math.abs(axis.project(a, 1.5) - b) < 1e-9);
    }
    if (scale.type !== "log10") {
      assert.equal(axis.factor(1, pixel(-80), pixel(100)), undefined);
      assert.equal(axis.factor(1, pixel(0) + .25, pixel(100)), undefined);
      assert.equal(axis.factor(1, pixel(80), pixel(0)), undefined);
    }
  });
}

test("Underflow and overflow in raw float32 cannot become gain", () => {
  const axis = gainAxis({type: "log10"}, -50, 50, 500);
  assert.equal(axis.factor(1, 250, 499), undefined);
  assert.equal(axis.factor(1, 250, 1), undefined);
  assert.equal(axis.factor(1, Number.NaN, 250), undefined);
});

const h = {bins: [{x0: 0, x1: 50, count: 0}, {x0: 50, x1: 60, count: 500},
  {x0: 60, x1: 99, count: 0}], included: 500, excluded: 0};
const row = (target: string, top: number, peak = 90) => ({
  target, top, ...peakPath(h, [0, peak, 0], false, x => x, v => top + 100 - v),
});
test("Offset rows hit the correct sample even if selected in reverse order", () => {
  const a = row("sample A / 0", 100), b = row("sample B / 1", 0);
  for (const rows of [[a, b], [b, a]]) {
    assert.equal(peakAt(rows, 55, 50), b);
    assert.equal(peakAt(rows, 55, 110), a);
    assert.equal(peakAt(rows, 55, 190), a);
    assert.equal(peakAt(rows, 20, 99), undefined);
    assert.equal(peakAt(rows, 55, 3), undefined);
  }
});
test("The normalized apex remains draggable on the neighboring baseline", () => {
  const top = row("top", 0, 100), bottom = row("bottom", 100, 100);
  for (const rows of [[top, bottom], [bottom, top]]) {
    assert.equal(peakAt(rows, 55, 99.3), bottom);
    assert.equal(peakAt(rows, 55, 100), bottom);
    assert.equal(peakAt(rows, 55, 96), top);
    assert.equal(peakAt(rows, 55, 104), bottom);
    assert.equal(peakAt(rows, 20, 99.3), undefined);
  }
});
test("A narrow smoothed apex is still identified slightly off its center", () => {
  const top = row("top", 0, 100);
  const narrow = {target:"below",top:100,...peakPath(h, [0,100,0], true, x => 55+(x-55)*.06, y => 200-y)};
  assert.equal(peakAt([top, narrow], 55.7, 99.5), narrow);
  assert.equal(peakAt([top, narrow], 55.7, 96), top);
  assert.equal(peakAt([top, narrow, {...narrow,target:"third"}], 55.7, 99.5), "ambiguous");
});
test("Coincident samples require disambiguation, shared layers of the same sample do not", () => {
  const a = row("A", 0), b = row("B", 0), small = row("C", 0, 40);
  assert.equal(peakAt([a,b], 55, 10), "ambiguous");
  assert.equal(peakAt([a,small], 55, 70), "ambiguous");
  assert.equal(peakAt([a,small], 55, 58), small);
  assert.equal(peakAt([a,a], 55, 60), a);
});
test("Smoothed single histogram follows the centers of the rendered bins", () => {
  const smooth = {target:"s1",top:0,...peakPath(h, [25,50,25], true, x=>x, y=>100-y)};
  assert.deepEqual(smooth.points, [[0,100],[25,75],[55,50],[79.5,75],[99,100]]);
  assert.equal(peakAt([smooth], 55, 52), smooth);
  assert.equal(peakAt([smooth], 25, 56), undefined);
});

test("Narrow peaks can be grabbed on their vertical stroke, never on a remote blank bin", () => {
  const a = row("sample A", 0);
  assert.equal(peakAt([a], 48.5, 50), a);
  assert.equal(peakAt([a], 46, 50), undefined);
  assert.equal(peakAt([a,row("sample B", 0)], 48.5, 50), "ambiguous");
});

const requested: GainRequest = { sample_id: "only", gate_id: "selected", gains: [1.25, 3], channel: 1 };
const source = { domain: [-20, 65], channel: 1, gain: 3 } as GainPreview;
test("trial keeps gate, other gains and source extent, leaving inputs untouched", () => {
  const trial = gainTrial(requested, source, 1.6);
  assert.deepEqual(trial, { ...requested, domain: [-20, 65], gains: [1.25, 1.6] });
  assert.deepEqual(requested.gains, [1.25, 3]);
  assert.equal(requested.domain, undefined);
});
test("slow gain reads coalesce, discard cancelled work and recover from errors", async () => {
  const reads: number[] = [], shown: (number | undefined)[] = [];
  const jobs: {resolve:(r:GainPreview)=>void;reject:(e:Error)=>void}[] = [];
  const queue = gainFrames(input => {
    reads.push(input.gains[1]);
    return new Promise<GainPreview>((resolve,reject)=>jobs.push({resolve,reject}));
  });
  const move = (n: number) => queue.move(gainTrial(requested, source, n), r => shown.push(r?.gain));
  move(1); move(2); move(3);
  assert.deepEqual(reads, [1]);
  jobs[0].resolve({...source,gain:1});
  await Promise.resolve();
  assert.deepEqual(reads,[1,3]);
  move(4); queue.cancel(); move(5);
  jobs[1].resolve(source);
  await Promise.resolve();
  assert.deepEqual(reads,[1,3,5]);
  assert.deepEqual(shown,[1]);
  jobs[2].reject(new Error("read failed"));
  await Promise.resolve();
  move(6);
  jobs[3].resolve({...source,gain:6,domain:[0,100]});
  await Promise.resolve();
  move(7);
  jobs[4].resolve({...source,gain:7});
  await Promise.resolve();
  assert.deepEqual(shown,[1,undefined,undefined,7]);
});


const gainSample = (id: string, post_gain?: number[]) => ({
  id, name: "Replicate", post_gain, channels: [{name:"A"},{name:"B"}],
}) as Sample;
const gainPlot = (x: number, y: number) => ({kind:"histogram", settings:{x,y}} as PlotState);
test("A shifted overlay exposes one clear action per source detector, including reordered channels",()=>{
  const owner = gainSample("host");
  const peer = gainSample("peer", [1, 1.75]);
  const other = gainSample("other", [.7,1]);
  const a = {source:{sample:peer,plot:gainPlot(1,0)},color:"red"};
  const b = {source:{sample:other,plot:gainPlot(0,1)},color:"green"};
  const rows = axisGainRows(owner,gainPlot(0,1),"x",[a,b,a]);
  assert.deepEqual(rows.map(r=>[r.sample.id,r.index,r.value,r.color]),[["peer",1,1.75,"red"],["other",0,.7,"green"]]);
  assert.match(rows[0].label,/peer/);
  assert.match(rows[1].label,/other/);
  assert.deepEqual(axisGainRows(owner,gainPlot(0,1),"y",[a,b]),[]);
  assert.deepEqual(axisGainRows(owner,gainPlot(0,1),"x"),[]);
});
test("Host gain survives a hidden overlay, ordinary Y markers are independent of X",()=>{
  const host = gainSample("host",[1,1.02]);
  const plot = {...gainPlot(0,1),kind:"scatter" as const};
  assert.equal(axisGainRows(host,plot,"y",[])[0].index,1);
  assert.equal(axisGainRows(host,plot,"x").length,0);
});
test("Compensation control families cannot offer editable gain",()=>{
  const plain=gainSample("h",[1.12,1]);
  assert(!gainControl(plain));
  assert(!gainControl({...plain,control_gate_groups:[]}));
  for(const state of [{compensation_control:true},{ordinary_control:{}},{spectral_control:{}},{control_gate_groups:[{}]}]){
    const s={...plain,...state} as Sample;
    assert(gainControl(s));
    assert.deepEqual(axisGainRows(s,gainPlot(0,1),"x"),[]);
  }
});
