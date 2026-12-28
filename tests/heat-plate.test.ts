import assert from "node:assert/strict";
import test from "node:test";
import { heatCaptionLines, heatSampleLabels, heatSection, heatPlateSize } from "../src/heat-plate.ts";
import { mapPlate } from "../src/heat-map.ts";
import { dimensions, plateTypes } from "../src/plate-view.ts";

test("Two values divide a well diagonally from lower left to upper right", () => {
  assert.equal(heatSection(1, 0, 10), "0,0 10,0 10,10 0,10");
  assert.equal(heatSection(2, 0, 10), "0,0 10,0 0,10");
  assert.equal(heatSection(2, 1, 10), "10,0 10,10 0,10");
});

test("The third section is right and the fourth bottom, in both a well and its legend", () => {
  for (const size of [17, 42, 66]) {
    const sections = Array.from({ length: 4 }, (_, i) => heatSection(4, i, size));
    assert.deepEqual(
      sections.slice(0, 3),
      Array.from({ length: 3 }, (_, i) => heatSection(3, i, size)),
    );
    // Centroids have to lie inside each assigned section, in legend order.
    assert.deepEqual(
      sections.map((section) => {
        const vertices = section.split(" ").map((v) => v.split(",").map(Number));
        return [0, 1].map((axis) => (vertices.reduce((sum, v) => sum + v[axis], 0) * 2) / size);
      }),
      [
        [1, 3],
        [3, 1],
        [5, 3],
        [3, 5],
      ],
    );
  }
});

test("Every plate and rack reserves room for all visible labels, tube choices, legends and source", () => {
  const sample = {
    id: "S1",
    name: "Sample",
    plate: "P",
    group: "",
    well: "A1",
    events: 1,
    time: "",
    populations: [],
  };
  for (const layout of plateTypes) {
    for (const shared of [false, true]) {
      const grid = mapPlate(shared ? [sample, { ...sample, id: "S2" }] : [sample], "P", dimensions(layout));
      for (const labels of [false, true]) {
        for (const values of [false, true]) {
          for (let count = 0; count <= 4; count++) {
            const s = heatPlateSize(grid, count, labels, values);
            assert.equal(s.shared, shared);
            assert(s.left >= 22 && s.left + grid.columns * s.pitch <= s.width);
            const captions = Number(labels) + Number(shared) + (values ? count : 0);
            assert(s.extent + s.line * captions < s.step);
            assert(s.top + grid.rows * s.step < s.legend);
            assert(s.legend + s.keyHeight * count + 18 <= s.height);
          }
        }
      }
    }
  }
});

test("heat map sample captions retain distinguishing suffixes and well IDs", () => {
  const names = ["Ctrl_1", "Synthetic Islands.fcs", "Synthetic Orbit.fcs",
    "实验采集样本处理组一.fcs", "实验采集样本处理组二.fcs", "ABC_20261219.fcs", "XYZ_20261219.fcs"];
  const wells = names.map((name, i) => ({ id: "A" + (i+1), selected: { name } }));
  const labels = heatSampleLabels([...wells, {id: "A8"}]);
  assert.equal(labels[0], "Ctrl_1");
  assert.match(labels[1], /Islands$/);
  assert.equal(labels[2], "…Orbit");
  assert.match(labels[3], /组一$/);
  assert.match(labels[4], /组二$/);
  assert.match(labels[5], /^A6 /);
  assert.match(labels[6], /^A7 /);
  assert.equal(labels[7], "");
  assert.equal(new Set(labels).size, labels.length);
  assert.deepEqual(wells.map(w => w.selected.name), names);
});

test("Heat legends keep the complete detector, gain suffix and item number in the 6-well view", () => {
  for (const stem of ["1 · Mean · All events · ", "4 · 均值 · 阳性细胞群 · "]) {
    for (const channel of ["FL1-A", "RL1-A", "BV421-A*"]) {
      const lines = heatCaptionLines(stem + channel, 197);
      assert.ok(lines.length <= 2);
      assert.equal(lines.join(" "), stem + channel);
      assert.ok(lines.at(-1)!.endsWith(channel));
    }
  }
  assert.deepEqual(heatCaptionLines("2 · Gate count · P1", 197), ["2 · Gate count · P1"]);
  const long = heatCaptionLines("1 · Mean · " + "X".repeat(500) + " · FL1-A*", 197);
  assert.equal(long.length, 2);
  assert.ok(long.every(x => x.length < 30));
  assert.ok(long[0].startsWith("1 · Mean") && long[1].endsWith("FL1-A*"));
});
