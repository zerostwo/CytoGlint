import test from "node:test";
import assert from "node:assert/strict";
import { matchesPlotPreview, plotProblem } from "../src/plot-template.ts";

const view = (id: string, name = "Scatter") => ({
  id, plots: [{ id: "p" + id, name, kind: "scatter" }],
  gates: [{ name: "P1", owner_plot_id: "p" + id }],
});
const source = view("1");
const target = view("2");
target.plots.push({ id: "p4", name: "Child", kind: "density" });
target.gates.push({ name: "Old", owner_plot_id: "p2" }, { name: "P1", owner_plot_id: "p4" });
const views = [source, target, view("3","Other")];
const plan = { mode: "plot" as const, source_id: "1", plot_id: "p1", targets: ["2","3"] };
const row = {
  sample_id: "2", plots_before: 2, gates_before: 3, plots_after: 2, gates_after: 2, label_mismatches: [],
  plot_change: { plot: "Scatter", target: "p2", updated: ["P1"], removed: ["Old"], downstream: ["Child"] },
};
const add = {
  sample_id: "3", plots_before: 1, gates_before: 1, plots_after: 2, gates_after: 2, label_mismatches: [],
  plot_change: { plot: "Scatter", target: null, updated: [], removed: [], downstream: [] },
};
const review = { mode: "plot" as const, targets: [row, add], plot_count: 1, gate_count: 1 };

test("copied plot matches only the gates belonging to the named destination", () => {
  assert(matchesPlotPreview(plan, review, views));
  assert(!matchesPlotPreview(plan, review, [source, target, view("3")]));
  assert(!matchesPlotPreview(plan, review, [source, {...target, plots: target.plots.map(p => ({ ...p, name:"Scatter" }))}, views[2]]));
});

test("reject missing preview, other targets, reordered approvals and old engine modes", () => {
  for (const targets of [[row], [add,row], [row,row], [{...row,plot_change:undefined},add]])
    assert(!matchesPlotPreview(plan, {...review,targets}, views));
  assert(!matchesPlotPreview(plan, {...review,mode:"append"}, views));
  assert(!matchesPlotPreview({...plan,plot_id:"unknown"}, review, views));
  assert(!matchesPlotPreview({...plan,targets:["1","2"]}, review, views));
});

test("reject unexpected removals, old IDs, unrelated children and sample-wide changes", () => {
  for (const changed of [{ target:"p4" },{ plot:"Old" },{ removed:[] },{ updated:["Old"] },{ downstream:["Wrong"] }])
    assert(!matchesPlotPreview(plan,{...review,targets:[{...row,plot_change:{...row.plot_change,...changed}},add]},views));
  for (const change of [{ gates_before:2 },{ plots_after:3 },{ gates_after:1 },{ gain_changes:[{channel:"X",before:1,after:3}] }])
    assert(!matchesPlotPreview(plan,{...review,targets:[{...row,...change},add]},views));
});

test("localized blocking errors identify the affected sample and dependent", () => {
  assert.match(plotProblem("s2: Plot Other still needs a gate that would be removed",true)!, /s2.*Other/);
  assert.match(plotProblem("s2: Ambiguous target name A",true)!, /s2.*重名.*A/);
  assert.match(plotProblem("unknown variant 'plot'",false)!, /unchanged/);
});
