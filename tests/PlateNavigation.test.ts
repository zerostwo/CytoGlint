import assert from "node:assert/strict";
import { test } from "node:test";
import { plateHeaderWells, plateStep, stepTube } from "../src/PlateNavigation.ts";
import { dimensions, plateTypes, wellNames } from "../src/plate-view.ts";

test("physical keyboard movement excludes placeholder wells on every plate and rack", () => {
  for (const type of plateTypes) {
    const [rows, cols] = dimensions(type);
    const wells = wellNames(type);
    const last = wells.at(-1)!;
    assert.equal(plateStep(type, "all", "End", true, false), last);
    assert.equal(plateStep(type, last, "Home", true, true), "A1");
    assert.equal(plateStep(type, last, "ArrowRight", false, false), last);
    assert.equal(plateStep(type, last, "ArrowDown", false, false), last);
    const valid = new Set(wells);
    for (const w of wells) {
      for (const k of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"])
        assert.ok(valid.has(plateStep(type, w, k, false, true)!));
    }
    assert.equal(plateStep(type, last, "Home", false, false), String.fromCharCode(rows + 64) + "1");
    assert.equal(plateStep(type, "A1", "End", false, false), "A" + cols);
  }
});

test("headers and corner can be reached without extending a selection into them", () => {
  const move = (from: string, key: string) => plateStep(384, from, key, false, false);
  assert.equal(move("A1", "ArrowUp"), "1");
  assert.equal(move("1", "ArrowLeft"), "all");
  assert.equal(move("all", "ArrowDown"), "A");
  assert.equal(move("A", "ArrowRight"), "A1");
  assert.equal(move("24", "ArrowDown"), "A24");
  assert.equal(move("P", "ArrowRight"), "P1");
  assert.equal(move("A1", "Enter"), undefined);
  assert.equal(move("A1", "F10"), undefined);
  assert.equal(move("A1", "Tab"), undefined);
});

test("Header menus select only physical wells, in the current plate direction", () => {
  for (const type of plateTypes) {
    const [height, width] = dimensions(type);
    for (const direction of ["horizontal", "vertical"] as const) {
      const valid = wellNames(type, direction);
      assert.deepEqual(plateHeaderWells(valid, "all"), valid);
      assert.deepEqual(plateHeaderWells(valid, "A"), Array.from({ length: width }, (_, i) => "A" + (i + 1)));
      assert.deepEqual(plateHeaderWells(valid, "1"), Array.from({ length: height }, (_, i) => String.fromCharCode(65 + i) + 1));
      assert.deepEqual(plateHeaderWells(valid, String(width + 1)), []);
      assert.deepEqual(plateHeaderWells(valid, "A1"), []);
      assert.deepEqual(plateHeaderWells(valid, ""), []);
    }
  }
});

test("Tube paging uses in-well identity, wraps in both directions and ignores stale choices", () => {
  const tubes = [{ id: "a", name: "Twins" }, { id: "b", name: "Twins" }, { id: "c", name: "Twins" }];
  assert.equal(stepTube(tubes, tubes[0], "PageDown"), tubes[1]);
  assert.equal(stepTube(tubes, tubes[0], "PageUp"), tubes[2]);
  assert.equal(stepTube(tubes, tubes[2], "PageDown"), tubes[0]);
  assert.equal(stepTube(tubes, { ...tubes[0] }, "PageDown"), undefined);
  assert.equal(stepTube(tubes, tubes[1], "Enter"), undefined);
  assert.equal(stepTube([tubes[0]], tubes[0], "PageDown"), undefined);
  assert.equal(stepTube([], tubes[0], "PageUp"), undefined);
  assert.deepEqual(tubes.map(t => t.id), ["a", "b", "c"]);
});
