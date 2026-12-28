import test from "node:test";
import assert from "node:assert/strict";
import { gateTargets } from "../src/gate-targets.ts";
import type { Gate } from "../src/types";

const gates = ["A","B","C","D"].map((id,i) => ({id,owner_plot_id:i<3?"p1":"p2"} as Gate));
test("retain all members on a member hit or a blank area, independent of the old primary", () => {
  for (const hit of ["C","B",undefined]) {
    assert.deepEqual(gateTargets(gates,"A",["C","B"],hit), gates.slice(1,3));
  }
  assert.deepEqual(gateTargets(gates,"A",["C","B"],"A"), [gates[0]]);
  assert.deepEqual(gateTargets(gates,"A",["C"]), [gates[2]]);
});
test("explicitly empty or stale selections never fall back to the primary or export a subset", () => {
  for (const ids of [[],["B","B"],["C","missing"]]) {
    assert.deepEqual(gateTargets(gates,"A",ids), []);
  }
  assert.deepEqual(gateTargets([...gates,gates[1]],"A",["B","D"]), []);
  assert.deepEqual(gateTargets([gates[0],gates[0]],"A",["A","C"]), []);
  assert.deepEqual(gateTargets(gates,"A",[], "B"), [gates[1]]);
  assert.deepEqual(gateTargets(gates,"A",undefined,"missing"), []);
});
test("a cross-plot export includes all rows in sample order", () => {
  assert.deepEqual(gateTargets(gates,"A",["D","B"]), [gates[1],gates[3]]);
  assert.deepEqual(gateTargets(gates,"A"), [gates[0]]);
  assert.deepEqual(gateTargets(gates,null), []);
});
