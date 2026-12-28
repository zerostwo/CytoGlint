import test from "node:test";
import assert from "node:assert/strict";
import { aggregateGrid, aggregateSelection, aggregateSliderEnabled } from "../src/ordinary-aggregate-cell.ts";
import type { OrdinaryAggregateOpening } from "../src/ordinary-aggregate-draft";

function fixture(): OrdinaryAggregateOpening {
  const parameters = ["A-H", "B-H", "A-A", "B-A", "C-H"];
  const matrix = parameters.map((_, r) => parameters.map((_, c): number => Number(r === c)));
  matrix[3][2] = .23456789123;
  matrix[0][1] = .34;
  return {
    model: {parameters, matrix}, specimen_id: "A", base: "draft", automatic_model: null, auto_calculate: false,
    link: true, can_enable: true, editable_parameters: ["A-A", "B-H"],
    detector_layout: {third_party: true, detectors: [
      {id: "A", name: "FL", parameters: [0,2,null]},
      {id: "B", name: "FL", parameters: [1,3,null]},
      {id: "C", name: "C", parameters: [4,null,null]},
    ]},
  };
}

test("Aggregate detector slider uses exact fallback for display and first writable H pair for replay", () => {
  const o = fixture();
  const {rows} = aggregateGrid(o, o.model, true);
  const cell = aggregateSelection(rows, null)!;
  assert.equal(cell.label, "FL (A) → FL (B)");
  assert.deepEqual([cell.scope,cell.source,cell.target,cell.ratio], ["detector",0,1,.23456789123]);
  assert.equal(rows[1][0].ratio, .34);
  assert.equal(aggregateSelection(rows, rows[1][0].key), rows[1][0]);
  for (const blocked of [rows[0][0], rows[1][1], rows[2][0], rows[0][2]]) {
    assert.equal(aggregateSelection(rows, blocked.key), undefined);
    assert.equal(aggregateSliderEnabled(blocked), false);
  }
});

test("Aggregate parameter mode uses source rows, requires both assignments and drops detector selections", () => {
  const o = fixture();
  const detector = aggregateSelection(aggregateGrid(o, o.model, true).rows, null)!;
  const {rows} = aggregateGrid(o, o.model, false);
  assert.equal(aggregateSelection(rows, detector.key), undefined);
  assert.deepEqual(rows.flat().filter(c => c.editable).map(c=>[c.label,c.scope,c.source,c.target]),
    [["B-H → A-A","parameter",1,2],["A-A → B-H","parameter",2,1]]);
  assert.equal(rows[2][3].ratio, .23456789123);
  assert.equal(rows[3][2].ratio, 0);
  assert.equal(rows[1][0].ratio,.34);
  assert.equal(rows[0][1].ratio,0);
});

test("Aggregate slider does not implicitly clamp invalid coefficients or invent absent pairs", () => {
  const o = fixture();
  const cell = aggregateSelection(aggregateGrid(o, o.model, true).rows, null)!;
  for (const ratio of [0, .00001, 8]) assert.ok(aggregateSliderEnabled({...cell,ratio}));
  for (const ratio of [NaN, Infinity, -.001, 8.001]) assert.ok(!aggregateSliderEnabled({...cell,ratio}));
  o.detector_layout!.detectors[1].parameters = [null,null,null];
  assert.equal(aggregateSelection(aggregateGrid(o, o.model, true).rows,null), undefined);
});
