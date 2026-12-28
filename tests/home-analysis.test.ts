import assert from "node:assert/strict";
import test from "node:test";
import { hasMappedWells, newAnalysisView } from "../src/home-analysis.ts";

test("Home and tree create unnamed views with the matching source, without a saved view identity", () => {
  for (const type of ["heat", "table"] as const) {
    assert.deepEqual(newAnalysisView(type), { type, saved: false });
    assert.deepEqual(newAnalysisView(type, null), { type, saved: false });
    assert.deepEqual(newAnalysisView(type, { samples: [] }), { type, saved: true });
  }
});

const live = (well: string, plate = "Training") => ({ location: { plate, well } });
const saved = (well: string, plate = "NCF") => ({ samples: [{ spec: { plate, gates: [] }, well }] });

test("Heat maps require a mapped well on the actual initial source, including the last 384-well slot", () => {
  assert.equal(hasMappedWells([{}, { location: null }, live("A1", ""), live("P25")]), false);
  assert.equal(hasMappedWells([{}, live("P24")]), true);
  assert.equal(hasMappedWells([live("A1")], saved("", "Training")), false);
  assert.equal(hasMappedWells([live("A1")], saved("A1", " ")), false);
  assert.equal(hasMappedWells([], saved("P24")), true);
  assert.equal(hasMappedWells([], saved("Q1")), false);
});
