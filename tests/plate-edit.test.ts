import assert from "node:assert/strict";
import test from "node:test";
import { checkSampleLocation, platePosition, type RenameLayout } from "../src/plate-edit.ts";
import type { Sample, Workspace } from "../src/types";

const labels = new Map([["01", "9 · Repeat"], ["1", "1 · Repeat"]]);
const source = { id: "s1", location: { plate: "01", well: "A1" } } as Sample;

test("readable locations distinguish equal plate names while preserving unmapped and source values", () => {
  assert.equal(platePosition(source.location, labels), "9 · Repeat · A1");
  assert.equal(platePosition({ plate: "1", well: "A1" }, labels), "1 · Repeat · A1");
  assert.equal(platePosition(source.location), "01 · A1");
  assert.equal(platePosition({ plate: "New", well: "B2" }, labels), "New · B2");
  assert.equal(platePosition(null, labels), "");
  assert.equal(platePosition(undefined), "");
});

test("renaming or moving uses original plate keys for layout, occupancy, reservations and writes", () => {
  const layout: RenameLayout = {
    labels,
    workspace: { samples: [source, { id: "s2", location: { plate: "1", well: "A1" } }] } as Workspace,
    reservations: [{ id: "p", name: "Pending", specimen_id: "X", location: { plate: "1", well: "B2" } }],
    layouts: new Map([["01", 6], ["1", 96]]),
  };
  const check = (key: string, well: string) => checkSampleLocation(layout, source, key, well);
  assert.deepEqual(check("01", "A1"), {});
  assert.equal(check("01", "C1").issue, "well");
  assert.deepEqual(check("1", "C1"), { location: { plate: "1", well: "C1" }, shared: 0 });
  assert.equal(check("1", "A1").shared, 1);
  assert.equal(check("1", "B2").issue, "reserved");
  assert.equal(check("01", "B2").shared, 0);
  assert.deepEqual(source.location, { plate: "01", well: "A1" });
});
