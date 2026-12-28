import { test } from "node:test";
import assert from "node:assert/strict";
import { autoRules } from "../src/scope-layout.ts";
import { reportFormat, reportItem, type ReportLayout } from "../src/report-layout.ts";
import { reportPlotKey } from "../src/report-bindings.ts";
import { copyScopeReport, fileScopeReport, previewScopeReport } from "../src/scope-transfer.ts";
import { archiveBook, matchTubes, planScopes, readBook, scopeHistory, travelScopes } from "../src/scope-book.ts";
import type { Workspace } from "../src/types";

function setup() {
  const samples = ["A", "B", "B", "A", "B", "B"].map((name, i) => ({
    id: String(i), name, channels: [{ name: "X" }, { name: "Y" }], gates: [],
    plots: [{ id: "plot" + i, name: "Scatter", kind: "scatter", visible: true,
      population_gate_id: null, settings: { x: 0, y: 1 } }],
  }));
  const w = {
    samples,
    experiment_hierarchy: { name: "Synthetic", nodes: [
      { id: "from", name: "Template", kind: "specimen", sample_ids: ["0", "1"] },
      { id: "to", name: "Result", kind: "specimen", sample_ids: ["2", "3"] },
      { id: "repeat", name: "Result", kind: "specimen", sample_ids: ["4", "5"] },
      { id: "empty", name: "Empty", kind: "specimen", sample_ids: [] },
    ] },
  } as unknown as Workspace;
  const layout: ReportLayout = {format: reportFormat, header: "", footer: "", landscape: false,
    pages: [["0", "1"].map(id => reportItem("plot", {ownerId: id, text: reportPlotKey(id,"plot"+id)}))]};
  const clip = copyScopeReport(layout, w, "from", false);
  return {w, layout, clip};
}

test("Manual report suggests unique names, keeps exact case and original source positions", () => {
  const { w, clip, layout } = setup();
  const state = scopeHistory();
  const { next, rows } = planScopes(w, state, ["to"], clip, false);
  assert.deepEqual([...rows[0].choices!], [["0","3"],["1","2"]]);
  assert.deepEqual(next!.docs.get("to")!.manual!.pages[0].map(item=>item.text),
    [reportPlotKey("3","plot3"), reportPlotKey("2","plot2")]);
  assert.deepEqual([...matchTubes(clip.tubes,rows[0].targets!,"order")],[["0","2"],["1","3"]]);
  const partial = copyScopeReport({...layout,pages:[[layout.pages[0][1]]]},w,"from",false);
  assert.deepEqual([...matchTubes(partial.tubes,rows[0].targets!,"order")],[["1","3"]]);
  w.samples[3].display_name = "a";
  assert.equal(planScopes(w, state, ["to"], clip, true).next,undefined);
  w.samples[0].display_name = "B";
  const duplicate = copyScopeReport(layout,w,"from",false);
  assert.deepEqual([...matchTubes(duplicate.tubes,rows[0].targets!,"name")],[["0",""],["1",""]]);
});

test("One bad destination blocks all reports, and independent corrections share one undo step", () => {
  const { w, clip } = setup();
  const state = scopeHistory();
  const keys = ["from","to","repeat"];
  const blocked = planScopes(w, state, keys, clip, true);
  assert.equal(blocked.next, undefined);
  assert.deepEqual(blocked.rows.map(r=>r.key),["to","repeat"]);
  assert.deepEqual([...blocked.rows[1].choices!],[["0",""],["1",""]]);
  const choices = new Map([["repeat", new Map([["0","5"],["1","4"]])]]);
  const changed = planScopes(w, state, keys, clip, true, choices).next!;
  assert.equal(changed.docs.size,2);
  assert.equal(state.docs.size,0);
  const reopened = readBook(w,JSON.parse(JSON.stringify(archiveBook(w,changed.docs))));
  assert.equal(reopened.skipped,0);
  assert.deepEqual(reopened.docs.get("repeat")!.manual!.pages[0].map(i=>i.ownerId), ["5","4"]);
  assert.deepEqual(reopened.docs.get("to")!.manual!.pages[0].map(i=>i.ownerId), ["3","2"]);
  const past = travelScopes(changed,false)!;
  assert.equal(past.docs.size,0);
  assert.equal(travelScopes(past,true)!.docs,changed.docs);
  assert.equal(planScopes(w, state, ["to","empty"], clip, true, choices).next,undefined);
});

test("Explicit and imported manual assignments reject duplicate, out-of-scope and missing targets", () => {
  const { w, clip } = setup();
  const imported = fileScopeReport(clip.raw, true);
  const choices = new Map([["0","2"],["1","2"]]);
  assert.throws(()=>previewScopeReport(imported,w,"to",false,choices),/used twice/);
  choices.set("1","4");
  assert.throws(()=>previewScopeReport(imported,w,"to",true,choices),/缺少对应样本/);
  choices.delete("1");
  assert.throws(()=>previewScopeReport(clip,w,"to",true,choices),/缺少对应样本/);
  choices.set("1","3");
  assert.equal(previewScopeReport(clip,w,"to",true,choices).rows.length,2);
  w.samples[3].channels[0].name="Incompatible";
  assert.throws(()=>previewScopeReport(imported,w,"to",false,choices),/channels/);
});

test("File template remaps a reused ID by name but still checks channels, and auto mode has no tube selectors", () => {
  const { w, layout } = setup();
  const clip = fileScopeReport(copyScopeReport(layout,w,"@file",false).raw,false);
  const state = scopeHistory();
  w.samples = w.samples.slice(0,2).reverse();
  const applied=planScopes(w,state,["@file"],clip,false);
  assert.deepEqual(applied.next!.docs.get("@file")!.manual!.pages[0].map(i=>i.ownerId),["0","1"]);
  w.samples[0].channels[1].name="Changed";
  assert.equal(planScopes(w,state,["@file"],clip,false).next,undefined);
  const automatic=planScopes(w,state,["@file"],{
    name:"Automatic",kind:"file",raw:"",staticContent:false,options:{...autoRules,landscape:true},
  },false);
  assert.equal(automatic.rows[0].choices,undefined);
  assert.equal(automatic.next!.docs.get("@file")!.options.landscape,true);
});
