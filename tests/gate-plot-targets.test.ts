import assert from "node:assert/strict";
import test from "node:test";
import { gateBatchTargets, gatePlotTargets } from "../src/gate-plot-targets.ts";
import type { Gate, Sample, PlotState } from "../src/types";

const plot = (id: string, order: number, kind: PlotState["kind"] = "scatter") => ({
  id, order, kind, name: "Review", settings: {x: 0, y: 1}, population_gate_id: null,
}) as PlotState;
const owner = plot("o", 5);
const gate = { id: "g", name: "Region A", owner_plot_id: owner.id, dynamic_axes: true } as Gate;
const sample = {
  channels: [{ name: "FL1-A" }, { name: "FL2-A" }],
  gates: [gate],
  plots: [
    { ...plot("h", 12, "histogram"), visible: false },
    plot("s", 1, "spectrum"),
    { ...plot("a", 11), population_gate_id: gate.id },
    owner, plot("b", 2), plot("c", 9),
  ],
} as Sample;

test("named gate targets keep worksheet positions including disabled and minimized rows", () => {
  const before = structuredClone(sample);
  const rows = gatePlotTargets(sample, gate, sample.channels, false, key => key);
  assert.deepEqual(rows.map(r => r.plot.id), ["b", "o", "c", "a", "h"]);
  assert.deepEqual(rows.map(r => r.label), [1, 2, 3, 4, 5].map(i => "#" + i + " · Review"));
  assert.deepEqual(rows.map(r => r.blocked), [undefined, "cycle", undefined, "already", undefined]);
  assert.deepEqual(rows.filter(r => r.following && !r.blocked).map(r => r.plot.id), ["c", "h"]);
  assert.equal(rows[3].population, "Region A");
  assert.match(rows[3].title, /Already applied/);
  assert.match(rows[4].title, /Minimized/);
  assert.equal(rows[4].axes, "FL1-A");
  assert.equal(rows[0].axes, "FL1-A × FL2-A");
  assert.deepEqual(sample, before);
});

test("axis aliases and translated status leave identifiers and blocked states intact", () => {
  const aliases = sample.channels.map(c => ({...c, label: "CD3"}));
  const rows = gatePlotTargets(sample, gate, aliases, true, () => "全部事件");
  assert.match(rows[0].detail, /全部事件.*CD3.*FL1-A.*CD3.*FL2-A/);
  assert.equal(rows[1].note, "门依赖此图");
  assert.equal(rows[3].note, "已应用");
  assert.equal(rows[4].note, "已最小化");
  const unavailable = gatePlotTargets(sample, {...gate, available: false}, aliases, true, key => key);
  assert(unavailable.every(r => r.blocked === "unavailable"));
});

test("following and arbitrary batch use the same exclusions without changing single plot choices", () => {
  const ordinary = {...sample, plots:sample.plots.filter(plot => plot.kind !== "spectrum")};
  const plan = gateBatchTargets(ordinary, gate, () => false, () => false, false);
  assert.deepEqual(plan.following, ["c", "h"]);
  assert.equal(plan.exclusions.size, 0);
  const restricted = gateBatchTargets(ordinary, gate, id => id === "h", plot => plot.id === "c", true);
  assert.deepEqual(restricted.following, []);
  assert.deepEqual([...restricted.exclusions.entries()], [["c","叠加图"], ["h","拟合图"]]);
  assert.equal(gatePlotTargets(ordinary, gate, sample.channels, false, key => key).filter(row=>!row.blocked).length, 3);
  for (const control of [sample, {...ordinary, compensation_control: true} as unknown as Sample]) {
    const blocked = gateBatchTargets(control, gate, () => false, () => false, false);
    assert.deepEqual(blocked.following, []);
    assert.equal(blocked.exclusions.get("b"), "Batch unavailable");
  }
});
