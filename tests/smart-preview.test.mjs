import assert from "node:assert/strict";
import test from "node:test";
import { compDefaults, compIssue, matrixIssue, qcDefaults, qcIssue } from "../src/smart-preview.ts";
const sample = {
  events: 400,
  original_channels: [{ name: "A" }, { name: "B" }, { name: "C" }, { name: " tIme " }],
  active_plot_id: "p1",
  plots: [
    { id: "p1", settings: { x: 2, y: 0 }, selected_gate_id: "g2", population_gate_id: "g1", kind: "scatter" },
  ],
  gates: [
    { id: "g1", count: 300 },
    { id: "g2", count: 200 },
  ],
  compensation_state: {
    method: "compensation",
    channels: [0, 2],
    matrix: [
      [1, 0.19],
      [0.03, 1],
    ],
  },
};
test("QC indexes the acquisition even after restoring an FCS basis", () => {
  const acquired = { ...sample, source_original_channels: [{name:"Time"},{name:"Original-V1"},{name:"Original-V2"}] };
  assert.deepEqual(qcDefaults(acquired),{time:0,channels:[1,2],window:50,threshold:6});
  assert.deepEqual(qcDefaults({...acquired,source_original_channels:[{name:"FL1"}]}).channels,[0]);
  assert.equal(qcDefaults({...acquired,source_original_channels:[{name:"FL1"}]}).time,null);
});
test("QC uses the time channel separately and honors eight complete windows", () => {
  const opts = qcDefaults(sample);
  assert.deepEqual(opts, { channels: [0, 1, 2], time: 3, window: 50, threshold: 6 });
  assert.equal(qcIssue(sample, opts), null);
  assert.equal(qcIssue({ ...sample, events: 399 }, opts), "smart.smallSample");
  assert.equal(qcIssue(sample, { ...opts, window: 51 }), "smart.diagnostic3");
  assert.equal(qcIssue(sample, { ...opts, channels: [3] }), "smart.pickChannels");
  assert.equal(qcIssue(sample, { ...opts, threshold: NaN }), "smart.threshold");
  assert.equal(qcIssue(sample, { ...opts, window: 49 }), "smart.windowSize");
  assert.equal(qcDefaults({ ...sample, original_channels: [{ name: "A" }] }).time, null);
  assert.equal(qcDefaults({ ...sample, events: 1e7 }).window, 500);
});
test("SmartComp preselects the plotted pair without assuming negativity", () => {
  const opts = compDefaults(sample);
  assert.deepEqual(opts, {
    source: 2,
    target: 0,
    anchor_gate_id: "g2",
    confirmed_negative: false,
    max_change: 0.05,
    ridge: 0.02,
  });
  assert.equal(compIssue(sample, opts), "smart.confirmNegative");
  const ok = { ...opts, confirmed_negative: true };
  assert.equal(compIssue(sample, ok), null);
  assert.equal(compIssue(sample, { ...ok, target: 2 }), "smart.needPair");
  assert.equal(compIssue(sample, { ...ok, source: 1 }), "smart.diagnostic8");
  assert.equal(compIssue(sample, { ...ok, max_change: 0.00001 }), "smart.maxChange");
  assert.equal(compIssue(sample, { ...ok, ridge: NaN }), "smart.ridge");
  assert.equal(compIssue({ ...sample, gates: [{ id: "g2", count: 199 }] }, ok), "smart.diagnostic13");
  assert.equal(
    compIssue({ ...sample, gates: [{ id: "g2", count: 215, available: false }] }, ok),
    "smart.diagnostic11",
  );
  assert.equal(compIssue({ ...sample, gates: [] }, ok), "smart.createGate");
});
test("Missing, copied, spectral, and invalid matrices block estimates", () => {
  assert.equal(matrixIssue({ ...sample, compensation_state: null }), "smart.diagnostic6");
  assert.equal(matrixIssue({ ...sample, compensation_source_id: "s1" }), "smart.diagnostic5");
  assert.equal(matrixIssue({ ...sample, spectral_control: {} }), "smart.diagnostic5");
  assert.equal(matrixIssue({ ...sample, fcs_only_unmixed: true }), "smart.diagnostic7");
  assert.equal(
    matrixIssue({
      ...sample,
      compensation_state: {
        ...sample.compensation_state,
        matrix: [
          [1, -0.2],
          [0.04, 1],
        ],
      },
    }),
    "smart.diagnostic10",
  );
});
test("A two-gate review uses the chosen target direction and requires independent confirmation",()=>{
  const current = {...sample,id:"s"};
  const picked = {sampleId:"s",plotId:"p1",source:0,target:2,gateId:"g1"};
  const draft = compDefaults(current,picked);
  assert.deepEqual(draft, {...compDefaults(current),source:0,target:2,anchor_gate_id:"g1"});
  assert.equal(draft.confirmed_negative,false);
  assert.equal(compIssue(current,draft),"smart.confirmNegative");
  for (const stale of [{sampleId:"other"},{plotId:"p2"},{gateId:"deleted"},{source:2},{target:1}]) {
    assert.deepEqual(compDefaults(current,{...picked,...stale}),compDefaults(current));
  }
  const blocked={...current,gates:current.gates.map(g=>({...g,available:g.id!=="g1"}))};
  assert.deepEqual(compDefaults(blocked,picked),compDefaults(blocked));
});
