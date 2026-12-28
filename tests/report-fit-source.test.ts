import { test } from "node:test";
import assert from "node:assert/strict";
import type { Workspace } from "../src/types";
import type { StoredFit } from "../src/fit-record";
import type { FitView } from "../src/fit-views";
import { reportPlotKey } from "../src/report-bindings.ts";
import { reportFitSource } from "../src/report-fit-source.ts";

function data() {
  const samples = ["a","b"].map(id => ({
    id, name: "Twin", gates: [],
    plots: [1, 2].map(n => ({ id: id+n, visible: true, name: "Shared", kind: "histogram" })),
  }));
  const w = { active_id: "a", samples, plot_views: samples.flatMap(s => s.plots.map(p => ({
    id: p.id, sample_id: s.id, data: { available: true, sample_id: s.id, plot_id: p.id },
  }))) } as unknown as Workspace;
  const make = (id: string, plot: string) => {
    const record = { id, name: "Shared", status: "ok", linkId: id.repeat(32),
      input: { sample_id: id, gate_id: null, channel: 1, kind: "djf" },
      source: { signature: id } } as StoredFit;
    return { sample: id, plot, link: record.linkId, record } as FitView;
  };
  const a = make("a", "a1"), b = make("b", "b2");
  const views = new Map([a,b].map(v => [reportPlotKey(v.sample, v.plot),v]));
  const check = (record = b.record) => reportFitSource(views, record, w, "b");
  return {w,views,a,b,check};
}

test("a report result locates the reviewed owner's exact tile, independent of names and active sample",()=>{
  const {check,a,b,w,views} = data();
  assert.deepEqual(check(), {reason:"ready",sampleId:"b",plotId:"b2"});
  assert.equal(check(a.record).reason,"missing");
  assert.equal(reportFitSource(views,b.record,w,undefined).reason,"missing");
  assert.equal(reportFitSource(undefined,b.record,w,"b").reason,"missing");
  assert.equal(reportFitSource(views,undefined,w,"b").reason,"missing");
  assert.equal(check({...b.record,linkId:undefined}).reason,"missing");
});
test("no result tile or multiple linked tiles must never fall back to another plot",()=>{
  const {views,b,check,w} = data();
  views.set(reportPlotKey("b","b1"),{...b,plot:"b1"});
  assert.equal(check().reason,"ambiguous");
  w.samples[1].plots[0].visible=false;
  assert.equal(check().reason,"ambiguous");
  views.clear();
  assert.equal(check().reason,"missing");
});
test("changed fit, stale data, wrong source and inconsistent keys are ineligible",()=>{
  const {views,b,check} = data();
  assert.equal(check({...b.record,id:"replaced"}).reason,"missing");
  assert.equal(check({...b.record,status:"stale"}).reason,"missing");
  assert.equal(check({...b.record,input:{...b.record.input,channel:2}}).reason,"missing");
  assert.equal(check({...b.record,source:{...b.record.source,signature:"other"}}).reason,"missing");
  views.delete(reportPlotKey("b","b2"));
  views.set(reportPlotKey("b","b1"),b);
  assert.equal(check().reason,"missing");
});
test("do not open hidden, unavailable or globally ambiguous plot IDs",()=>{
  const {w,check} = data();
  const plot=w.samples[1].plots[1];
  plot.visible=false;
  assert.equal(check().reason,"missing");
  plot.visible=true;
  w.plot_views[3].data.available=false;
  assert.equal(check().reason,"missing");
  w.plot_views[3].data.available=true;
  w.samples[0].plots[0].id=plot.id;
  assert.equal(check().reason,"missing");
});
