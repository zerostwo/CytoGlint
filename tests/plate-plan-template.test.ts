import test from "node:test";
import assert from "node:assert/strict";
import { orderedPlanWells, planNames } from "../src/plate-plan-template.ts";
import { pastedNames } from "../src/plate-view-work.ts";
import { plateTemplateOwner } from "../src/plate-template-owner.ts";
import { ownerKey } from "../src/work-list.ts";

const wells = ["C1", "C2", "D1", "D2"];
const vertical = orderedPlanWells(wells, "vertical");
const slots = vertical.map(well => ({ plate: "Synthetic", well }));
const template = ["Alpha", "Beta", "Alpha", "Beta"];

test("Only explicit new-well names stay with their wells when templates rotate", () => {
  const manual = new Map([["C2", "Edit"], ["D2", ""]]);
  assert.deepEqual(planNames(wells, template, manual), ["Alpha", "Edit", "Alpha", ""]);
  assert.deepEqual(planNames(vertical, template, manual), ["Alpha", "Beta", "Edit", ""]);
  assert.deepEqual(planNames(vertical, template, new Map()), template);
  assert.deepEqual(template, ["Alpha", "Beta", "Alpha", "Beta"]);
});

test("Spreadsheet addresses and rectangles survive changes in specimen order", () => {
  for (const sheet of ["A\tB\r\nC\tD\r\n", "\t2\t1\nD\tD\tC\nC\tB\tA", "A\nC\nB\nD"]) {
    const names = pastedNames(sheet, slots)!;
    assert.deepEqual(names, ["A", "C", "B", "D"]);
    const edits = new Map(vertical.map((well, i) => [well, names[i]]));
    assert.deepEqual(planNames(wells, template, edits), ["A", "B", "C", "D"]);
  }
});

test("Names in a sheet cannot substitute unselected or repeated coordinates", () => {
  for (const sheet of ["A\tB\nC", "A\t\nC\tD", "\t1\t1\nC\tA\tB\nD\tC\tD", "\t1\t3\nC\tA\tB\nD\tC\tD"])
    assert.equal(pastedNames(sheet, slots), undefined);
});

test("Template previews distinguish loaded and planned specimens with the same name", () => {
  const future = { parent_id: "g2", specimen_name: "Tubes", id: "u1", name: "Next", location: slots[0] };
  const label = plateTemplateOwner({
    groups: [{ node: { kind: "group", name: "South", control: null, parent_id: null, id: "g2", sample_ids: [] },
      path: "South", depth: 1 }],
    specimens: [{ node: { kind: "specimen", name: "Tubes", control: null, parent_id: "g1", id: "sp1", sample_ids: ["s1"] },
      path: "North / Tubes", depth: 2 }],
  }, new Map([["node:sp1", "8"], [ownerKey(future), "9"]]));
  assert.equal(label("s1"), "#8 · North / Tubes");
  assert.equal(label(future.id, future), "#9 · South / Tubes");
  assert.equal(label("unknown"), "");
});
