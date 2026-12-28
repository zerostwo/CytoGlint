import test from "node:test";
import assert from "node:assert/strict";
import type { Workspace } from "../src/types";
import type { BlankRow } from "../src/plate-plans.ts";
import { plateTypes, wellNames } from "../src/plate-view.ts";
import { assignPlannedWells, type Assignment } from "../src/work-plan-assignment.ts";

const workspace = {
  samples: [
    { id: "s1", location: { plate: "P", well: "A1" } },
    { id: "s2", location: { plate: "Q", well: "A2" } },
  ],
} as Workspace;
const rows: BlankRow[] = [
  { id: "b", name: "First", specimen_name: "Panel", unplaced: true, keywords: { Donor: "X" } },
  { id: "c", name: "Middle", specimen_name: "Panel", location: { plate: "P", well: "A3" } },
  { id: "d", name: "Last", specimen_name: "Panel", location: { plate: "P", well: "A2" } },
];
const options: Assignment = {
  plate: "P", type: 96, first: "A1", direction: "horizontal", tail: false, unassign: false,
};
const plan = (ids: string[], changes: Partial<Assignment> = {}, list = rows) =>
  assignPlannedWells(workspace, list, ids, { ...options, ...changes }, en => en);

test("disjoint selection uses list order, releases moved slots, skips acquired and reserved wells", () => {
  const original = structuredClone({ rows, workspace });
  const result = plan(["d", "b"]);
  assert.equal(result.issue, "");
  assert.equal(result.changed, 2);
  assert.equal(result.skipped, 2);
  assert.deepEqual(result.preview.map(x => x.after.location?.well), ["A2", "A4"]);
  assert.equal(result.next[1], rows[1]);
  assert.deepEqual(result.next[0].keywords, { Donor: "X" });
  assert.equal("unplaced" in result.next[0], false);
  assert.deepEqual({ rows, workspace }, original);
});

test("tail starts at first checked row and can switch plate, start and direction", () => {
  const result = plan(["c"], { tail: true, direction: "vertical", plate: " Q ", first: "a02" });
  assert.equal(result.issue, "");
  assert.equal(result.next[0], rows[0]);
  assert.deepEqual(result.preview.map(x => x.after.location), [{ plate: "Q", well: "B2" }, { plate: "Q", well: "C2" }]);
});

test("unassign only checked rows, preserving metadata and no-op rows", () => {
  const result = plan(["b", "c"], { tail: true, unassign: true, plate: "" });
  assert.equal(result.issue, "");
  assert.equal(result.changed, 1);
  assert.equal(result.next[0], rows[0]);
  assert.deepEqual(result.next[1], { id: "c", name: "Middle", specimen_name: "Panel", unplaced: true });
  assert.equal(result.next[2], rows[2]);
  assert.equal(plan(["b"], { unassign: true }).changed, 0);
  assert.equal(plan(["c"], { first: "A3" }).changed, 0);
});

test("all layouts support both sequences without wrapping or partial reassignment", () => {
  for (const type of plateTypes) for (const direction of ["horizontal", "vertical"] as const) {
    const layout = wellNames(type, direction);
    const result = plan(["b", "c"], { type, direction, plate: "New" });
    assert.deepEqual(result.preview.map(x => x.after.location?.well), layout.slice(0, 2));
    const overflow = plan(["b", "c"], { type, direction, first: layout.at(-1)!, plate: "New" });
    assert.match(overflow.issue, /Not enough/);
    assert.equal(overflow.next, rows);
  }
});

test("invalid selections, plate names, starts or incompatible records cannot be committed", () => {
  for (const result of [plan([]), plan(["missing"]), plan(["b", "b"]), plan(["b"], { plate: " " }),
    plan(["c"], { first: "B13" }), plan(["b"], {}, [rows[0], { ...rows[1], name: "FIRST" }])]) {
    assert.ok(result.issue);
    assert.equal(result.changed, 0);
  }
  const linked = { ...rows[0], follow: { source: "s1", matrix: true, report: false, skipGroup: false } };
  const blocked = plan(["b"], {}, [linked]);
  assert.match(blocked.issue, /Linked settings/);
  assert.equal(blocked.next[0], linked);
});
