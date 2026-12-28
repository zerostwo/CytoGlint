import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sample } from "../src/types";
import { analysisSignature } from "../src/plot-tree-clipboard.ts";

const fixture = () => ({
  id: "s1", name: "Synthetic", events: 12, channels: ["X", "Y"], post_gain: [1, 2],
  active_plot_id: "p1", plots: ["p1", "p2"].map((id, order) => ({
    id, name: "Scatter", order, visible: true, settings: { x: 0, y: 1 },
  })),
  gates: [{ id: "g1", name: "Q1", owner_plot_id: "p1" }],
}) as unknown as Sample;

test("single plot identity survives browsing, minimizing and reopening without mutating the source", () => {
  const s = fixture(), original = structuredClone(s);
  const signature = analysisSignature(s, "p1");
  assert.deepEqual(s, original);
  assert.notEqual(signature, analysisSignature(s, "p2"));
  for (const active of ["p2", "p1"]) {
    s.active_plot_id = active;
    for (const plot of s.plots) {
      plot.visible = !plot.visible;
      assert.equal(signature, analysisSignature(s, "p1"));
    }
  }
});

test("analysis and bundle identity retains the current plot and minimized windows", () => {
  const s = fixture(), signature = analysisSignature(s);
  s.active_plot_id = "p2";
  assert.notEqual(signature, analysisSignature(s));
  s.active_plot_id = "p1";
  s.plots[1].visible = false;
  assert.notEqual(signature, analysisSignature(s));
});

test("single plot still invalidates when a source plot, gate, gain, identity or channels change", () => {
  const signature = analysisSignature(fixture(), "p1");
  const edits: Array<(s: Sample) => void> = [
    s => { s.id = "s2" }, s => { s.plots[0].name = "Changed" },
    s => { s.plots[0].population_gate_id = "g1" }, s => { s.plots[0].selected_gate_id = "g1" },
    s => { s.plots[0].settings.x = 1 }, s => { s.gates[0].name = "New gate" },
    s => { s.post_gain = [3, 4] }, s => { s.channels.reverse() },
    s => { s.plots.shift() }, s => { s.plots.reverse() },
  ];
  for (const edit of edits) {
    const source = fixture();
    edit(source);
    assert.notEqual(analysisSignature(source, "p1"), signature);
  }
});
