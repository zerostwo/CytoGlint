import test from "node:test";
import assert from "node:assert/strict";
import { managerShortcut, managerTransfer } from "../src/gate-manager-transfer.ts";
import { copiedGateInput } from "../src/gate-transfer.ts";
import { gateCount } from "../src/home-clipboard.ts";
import type { Gate, GeometricGate, PlotState, Sample } from "../src/types.ts";

function fixture() {
  const x = { type: "linear" as const };
  const axes = { x: 1, y: 0, x_transform:x, y_transform:x };
  const plot: PlotState = {
    id: "owner", name: "Parent plot", kind: "scatter", order: 0, visible: true,
    population_gate_id: "parent", selected_gate_id: "other",
    settings: { ...axes, max_points: 1000 },
  };
  const gate: GeometricGate = {
    id: "owned", owner_plot_id: plot.id, parent_id: "parent", name: "Gate", dynamic_axes: true,
    ...axes, shape: { type: "rectangle", x_min: 1.3333333, x_max: 22.5555, y_min: 0, y_max: 500 },
    count: 55, percent_parent: 4.2, percent_total: 2.1,
  };
  const other = {...gate, id: "other"};
  const parent = {...gate, owner_plot_id: "active", parent_id: null, id: "parent"};
  const sample = {
    id: "s", channels: [{name:"A"}, {name:"B"}], gates: [parent,gate,other],
    plots: [{...plot, id: "active", population_gate_id: null, selected_gate_id: "parent"}, plot],
  } as Sample;
  return {sample, gate, other, parent, plot};
}

test("a manager selection uses the addressed owner and the source geometry, never an active fallback", () => {
  const {sample, gate, plot} = fixture();
  const before = structuredClone(sample);
  const value = managerTransfer(sample,[gate])!;
  assert.equal(value.owner, plot);
  assert.equal(value.copy?.gate, gate);
  assert.deepEqual(copiedGateInput(value.owner, value.duplicate!), {
    plot_id: plot.id, parent_id: "parent", name: "Gate (copy)", shape: gate.shape,
  });
  assert.deepEqual(sample, before);
  plot.population_gate_id = null;
  assert.equal(managerTransfer(sample, [gate])?.duplicate, undefined);
});

test("mixed owners, stale references, unavailable and logical rows cannot become a fallback duplicate", () => {
  const {sample, gate, other, parent} = fixture();
  const logical: Gate = {id: "L", name:"A or B", parent_id:null, logic:{op:"or",left_id:gate.id,right_id:other.id},
    count:1,percent_parent:null,percent_total:null};
  sample.gates.push(logical);
  for (const selection of [[], [{...gate}], [gate,parent], [gate,gate], [logical], [gate,logical]])
    assert.equal(managerTransfer(sample, selection), undefined);
  assert.equal(gateCount(managerTransfer(sample,[gate,other])!.duplicate!), 2);
  other.available = false;
  assert.equal(managerTransfer(sample, [other]), undefined);
  assert.equal(managerTransfer(sample, [gate,other]), undefined);
});

test("linked siblings duplicate the full set once, with its exact split", () => {
  const {sample,gate,plot} = fixture();
  plot.kind = "histogram";
  const left = {...gate, id:"g54_M1", shape:{type:"range" as const, min:-Number.MAX_VALUE, max:1 - Number.EPSILON/2}};
  const right = {...gate, id:"g54_M2", shape:{type:"range" as const, min:1, max:Number.MAX_VALUE}};
  sample.gates.push(left,right);
  const one = managerTransfer(sample,[right]);
  const both = managerTransfer(sample,[left,right]);
  assert.equal(one?.duplicate?.partition?.kind,"bi-range");
  assert.equal(one?.duplicate?.partition?.point[0],1);
  assert.equal(gateCount(both!.duplicate!),2);
  sample.gates.pop();
  assert.equal(managerTransfer(sample,[left]),undefined);
});

test("gate name shortcuts leave modifier and statistics variants to their existing handlers", () => {
  for (const ctrlKey of [true,false]) {
    const key = {key:"C", ctrlKey, metaKey:!ctrlKey, shiftKey:false, altKey:false};
    assert.equal(managerShortcut(key,true),"copy");
    assert.equal(managerShortcut(key,false),undefined);
    assert.equal(managerShortcut({...key,key:"d"},true),"duplicate");
    assert.equal(managerShortcut({...key,shiftKey:true},true),undefined);
    assert.equal(managerShortcut({...key,key:"d",altKey:true},true),undefined);
    assert.equal(managerShortcut({...key,key:"v"},true),undefined);
    assert.equal(managerShortcut({...key,ctrlKey:false,metaKey:false},true),undefined);
  }
});
