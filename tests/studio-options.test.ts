import { test } from "node:test";
import assert from "node:assert/strict";
import type { Gate, Sample } from "../src/types.ts";
import {
  menuGates,
  menuPopulationChoices,
  sizeChoices,
} from "../src/studio-options.ts";
import { plotScale, zoomPixels } from "../src/view-scale.ts";
const data = {
  plots: [{ id: "p1", name: "Parent" }],
  gates: [
    { id: "a", name: "A", owner_plot_id: "p1", count: 0 },
    { id: "b", name: "A", owner_plot_id: "p1", count: 27 },
    { id: "c", name: "C", count: null },
    { id: "d", name: "D", count: 1, available: false },
  ],
} as unknown as Sample;
const [a, b] = data.gates;
test("Gate commands act only on the explicitly selected rows, in sample order", () => {
  assert.deepEqual(menuGates(data, undefined), {
    single: undefined,
    selection: [],
    unresolved: false,
  });
  assert.equal(menuGates(data, b).single, b);
  assert.equal(menuGates(data, b, ["a"]).single, a);
  assert.deepEqual(menuGates(data, b, []).selection, []);
  assert.deepEqual(menuGates(data, b, ["b", "a"]), {
    single: undefined,
    selection: [a, b],
    unresolved: false,
  });
});
test("Never expand a stale or ambiguous selection to every gate", () => {
  for (const picked of [["b", "a", "none"], ["b", "b"], ["none"]]) {
    assert.deepEqual(menuGates(data, a, picked), {
      single: undefined,
      selection: [],
      unresolved: true,
    });
  }
  assert.equal(menuGates(undefined, b).unresolved, true);
});
test("Label duplicates without renaming gates and distinguish empty, unavailable and cyclic populations", () => {
  const blocked = new Set(["a"]);
  const before = structuredClone(data);
  const current = menuPopulationChoices(data, blocked, false, false);
  assert.deepEqual(
    current.map((v) => v.title),
    ["A · #1", "A · #2", "C", "D"],
  );
  assert.equal(current[0].owner, "Parent");
  assert.deepEqual(
    current.map((v) => v.reason),
    ["Depends on this plot", undefined, undefined, "Unavailable"],
  );
  assert.deepEqual(
    menuPopulationChoices(data, blocked, true, true).map((v) => v.reason),
    [undefined, undefined, "不可用", "不可用"],
  );
  assert.deepEqual(data, before);
});
test("Auto, checked presets and one-percent adjustments respect bounds at every zoom step", () => {
  for (let n = 33; n <= 150; n++) {
    const writes: number[] = [];
    const choices = sizeChoices(plotScale(zoomPixels(n), 0), false, (v) =>
      writes.push(v),
    );
    const checked = choices.filter((i) => i && "checked" in i && i.checked);
    assert.equal(checked.length, 1);
    assert.equal(checked[0]?.title, n === 100 ? "Actual size (100%)" : n + "%");
    checked[0]?.run();
    choices[0]?.run();
    choices[1]?.run();
    choices[3]?.run();
    assert.deepEqual(writes, [
      zoomPixels(n),
      ...(n === 150 ? [] : [zoomPixels(n + 1)]),
      ...(n === 33 ? [] : [zoomPixels(n - 1)]),
      0,
    ]);
  }
  assert.equal(
    sizeChoices(plotScale(0, 349), true, () => {}).find(
      (i) => i && "checked" in i && i.checked,
    )?.title,
    "自动",
  );
});
