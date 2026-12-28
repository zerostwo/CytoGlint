import assert from "node:assert/strict";
import test from "node:test";
import { currentPlotGates, resolvePlotSelection } from "../src/plot-selection.ts";
import type { Gate, GeometricGate, PlotState } from "../src/types";

const plot: PlotState = {
  id: "p1", name: "Scatter", kind: "scatter", population_gate_id: null,
  selected_gate_id: "g1", visible: true, order: 0,
  settings: { x: 0, y: 1, x_transform: { type: "linear" }, y_transform: { type: "linear" }, max_points: 10000 },
};
const gate: GeometricGate = {
  id: "g1", name: "G1", owner_plot_id: plot.id, parent_id: null,
  x: 0, y: 1, x_transform: { type: "linear" }, y_transform: { type: "linear" },
  shape: { type: "rectangle", x_min: 1, x_max: 4, y_min: 2, y_max: 3 },
  count: 7, percent_parent: 50, percent_total: 12,
};
const ncf: GeometricGate = {
  ...gate, id: "ncf-1-g7", name: "P7", polygon_rule: "ncf_grid_v1",
  shape: { type: "polygon", vertices: [[0, 1], [1, 1], [0, 2]] },
};
const other = { ...gate, id: "g2", owner_plot_id: "p2" };
const legacy = { ...gate, id: "g3", owner_plot_id: null };
const gates: Gate[] = [
  gate, ncf, other, legacy, { ...gate, id: "missing" }, { ...gate, id: "different", x: 2 },
  { ...gate, id: "frozen", x_transform: { type: "asinh", cofactor: 150 } },
  { id: "logical", name: "Union", count: 8, percent_parent: 50, percent_total: 10,
    parent_id: null, logic: { op: "or", left_id: "g1", right_id: "g2" } },
];
const sample = { id: "s1", gates };
const view = { sample_id: "s1", id: plot.id, gates: gates.filter(g => g.id !== "missing"), data: {} };

test("Select all includes rendered NCF and legacy gates, excludes off-plot gates, other axes and logical gates", () => {
  assert.deepEqual(currentPlotGates(sample, plot, view), [gate, ncf, legacy]);
  assert.deepEqual(currentPlotGates(sample, plot, { ...view, sample_id: "s2" }), []);
  assert.deepEqual(currentPlotGates(sample, plot, { ...view, id: "p2" }), []);
  assert.deepEqual(currentPlotGates(sample, plot, { ...view, data: { available: false } }), []);
  assert.deepEqual(currentPlotGates(sample, { ...plot, visible: false }, view), []);
  assert.deepEqual(currentPlotGates(sample, { ...plot, kind: "spectrum" }, view), []);
  assert.deepEqual(currentPlotGates(sample, plot), []);
});

test("Explicit manager selections replace the prior engine gate, preserving plot order", () => {
  const available = currentPlotGates(sample, plot, view);
  assert.deepEqual(resolvePlotSelection(available, "g1").ids, ["g1"]);
  const choice = resolvePlotSelection(available, "g1", ["g3", ncf.id]);
  assert.equal(choice.multi, true);
  assert.equal(choice.canRemove, true);
  assert.deepEqual(choice.ids, [ncf.id, "g3"]);
  assert.deepEqual(choice.gates, [ncf, legacy]);
  assert.deepEqual(choice.marked, choice.ids);
  assert.deepEqual(resolvePlotSelection(available, "g1", [ncf.id]).ids, [ncf.id]);
});

test("Home never deletes a partial, stale, ambiguous or empty cross-plot selection", () => {
  for (const ids of [[], ["g1", "g2"], ["g1", "gone"], ["g1", "g1"], ["logical"]]) {
    const state = resolvePlotSelection([gate], "g1", ids);
    assert.equal(state.canRemove, false);
    assert.deepEqual(state.ids, []);
    assert.deepEqual(state.gates, []);
  }
  assert.equal(resolvePlotSelection([gate], "g2").canRemove, false);
});

test("Protected single gates are disabled, protected groups go to the full dependency review intact", () => {
  const locked = { ...gate, can_delete: false };
  assert.equal(resolvePlotSelection([locked], "g1").canRemove, false);
  const group = resolvePlotSelection([locked, ncf], null, ["g1", ncf.id]);
  assert.equal(group.canRemove, true);
  assert.deepEqual(group.gates, [locked, ncf]);
});
