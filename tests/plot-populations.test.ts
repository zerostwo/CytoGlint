import { test } from "node:test";
import assert from "node:assert/strict";
import { populationChoices } from "../src/plot-populations.ts";
const gates = [
  { id: "a", name: "Control", parent_id: null, count: 15 },
  { id: "b", name: "Child", parent_id: "a", count: 12 },
  { id: "c", name: "Child", parent_id: "a", count: 0 },
  { id: "d", name: "Child", parent_id: null, available: false, count: 0 },
];
const options = (query: string) => populationChoices(gates, new Set(["c"]), 32, "All events", "Ungated", query);
test("plot populations preserve gate identities, counts and dependency status through filtering", () => {
  const rows = options("CHild  contr");
  assert.deepEqual(rows.map(r => r.id), ["b","c"]);
  assert.equal(rows[0].detail, "Control › Child · b");
  assert.equal(rows[1].count, 0);
  assert.equal(rows[1].reason, "cycle");
  assert.equal(options("Child")[2].reason, "unavailable");
  assert.deepEqual(options("Ungated").map(r=>[r.id,r.count]), [[null,32]]);
  assert.equal(options("Absent").length,0);
});
test("a damaged ancestry cannot cause an infinite loop or identify the wrong gate", () => {
  const loop = gates.map(g => g.id === "a" ? {...g, parent_id:"b"} : g);
  assert.equal(populationChoices(loop, new Set(), 42, "All events", "Ungated","Control")[0].detail,"Child › Control");
});

test("unnamed gates and their ancestors stay identifiable in the population picker", () => {
  const rows = populationChoices(gates.map(g => ({...g, name:""})), new Set(), 32, "All events", "Ungated", "");
  assert.equal(rows[0].label, "All events");
  assert.equal(rows[1].label, "a");
  assert.equal(rows[2].detail, "a › b");
  assert.equal(rows[2].id, "b");
});

test("numbers in hidden gate IDs do not match a different region name", () => {
  const rows = populationChoices([
    {id: "g26", name: "Region 10", parent_id: null, count: 1},
    {id: "g42", name: "Region 26", parent_id: null, count: 2},
  ], new Set(), 3, "All events", "Ungated", "Region 26");
  assert.deepEqual(rows.map(r=>r.id), ["g42"]);
});
