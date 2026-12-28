import assert from "node:assert/strict";
import test from "node:test";
import {
  defaultReportPlotOptions as defaults,
  parseReportPlotOptions,
  reportPlotCaption,
  type ReportPlotOptions,
} from "../src/report-plot-options.ts";
import type { Sample, Workspace } from "../src/types";

const fixture = () => {
  const sample = {
    id: "s", name: "raw.fcs", display_name: "Tube",
    plots: [
      { id: "root", population_gate_id: null },
      { id: "p", population_gate_id: "b", selected_gate_id: "a" },
    ],
    gates: [
      { id: "a", name: "A", parent_id: null },
      { id: "b", name: "B", parent_id: "a" },
    ],
  } as unknown as Sample;
  const workspace = {
    samples: [sample],
    experiment_hierarchy: { nodes: [
      { kind: "group", name: "Group", sample_ids: ["s"] },
      { kind: "specimen", name: "Other", sample_ids: ["s2"] },
      { kind: "specimen", name: "Specimen", sample_ids: ["s"] },
    ] },
  } as unknown as Workspace;
  const caption = (opts: Partial<ReportPlotOptions>, plot = "p") =>
    reportPlotCaption(workspace, sample, plot, "Plot", "全部", { ...defaults, ...opts });
  return { sample, workspace, caption };
};

test("report plot options accept every boolean combination and detach input", () => {
  const keys = Object.keys(defaults);
  assert.equal(keys.length, 7);
  for (let mask = 0; mask < 128; mask++) {
    const input = Object.fromEntries(keys.map((key, i) => [key, !!(mask & (1 << i))]));
    const parsed = parseReportPlotOptions(input);
    assert.deepEqual(parsed, input);
    assert.notEqual(parsed, input);
  }
});

test("report plot options reject partial or malformed template settings", () => {
  const { title, ...partial } = defaults;
  const inherited = Object.assign(Object.create({ title }), partial, { extra: true });
  for (const input of [
    null, true, [], {}, undefined, partial, inherited, Object.values(defaults),
    { ...defaults, extra: false }, { ...defaults, specimen: 0 }, { ...defaults, title: "false" },
  ]) assert.equal(parseReportPlotOptions(input), undefined);
});

test("report captions preserve the plot name and follow only the displayed population", () => {
  const { caption, sample } = fixture();
  assert.equal(caption({}), "Plot · B");
  assert.equal(caption({ gating: false }), "Plot");
  assert.equal(caption({ gateName: false, gatePercent: false }), "Plot · B");
  assert.equal(caption({ sample: true, specimen: true, hierarchy: true }), "Plot · Specimen · Tube · 全部 › A › B");
  assert.equal(caption({ gating: false, hierarchy: true }), "Plot · 全部 › A › B");
  assert.equal(caption({ title: false, sample: true, specimen: true, hierarchy: true }), "");
  assert.equal(caption({ hierarchy: true }, "root"), "Plot · 全部");
  assert.equal(caption({}, "root"), "Plot · 全部");
  sample.display_name = "";
  assert.equal(caption({ sample: true }), "Plot · raw.fcs · B");
});

test("unknown owners or incomplete ancestry do not create fictitious labels", () => {
  const { caption, sample, workspace } = fixture();
  const nodes = workspace.experiment_hierarchy!.nodes;
  nodes[1].sample_ids.push("s");
  assert.equal(caption({ specimen: true }), "Plot · B");
  nodes.length = 0;
  assert.equal(caption({ specimen: true }), "Plot · B");
  sample.gates[0].parent_id = "b";
  assert.equal(caption({ hierarchy: true }), "Plot · A › B");
  sample.gates[1].parent_id = "missing";
  assert.equal(caption({ hierarchy: true }), "Plot · B");
  assert.equal(caption({ hierarchy: true }, "unavailable"), "Plot");
});
