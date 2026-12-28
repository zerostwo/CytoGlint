import { test } from "node:test";
import assert from "node:assert/strict";
import {
  indexRows,
  rowColors,
  validateMasks,
  fetchMasks,
} from "../src/event-colors.ts";

test("the same event in different axis pairs and parents keeps its highest-priority ink", () => {
  const { indices, lookup } = indexRows([
    { id: "CD3", indices: [9, 3, 7, 2, 13], count: 5 },
    { id: "time", indices: [13, 3, 9], count: 3 },
  ]);
  assert.deepEqual(indices, [9, 3, 7, 2, 13]);
  const masks = validateMasks(
    { sample_id: "well", indices_count: 5, masks: { red: "31", blue: "a0" } },
    "well",
    ["blue", "red"],
    5,
  );
  const priority = [
    { id: "blue", color: "#123456" },
    { id: "red", color: "#aabbcc" },
  ];
  const colors = rowColors(masks, priority, indices.length);
  assert.deepEqual(colors, [
    "#aabbcc",
    "#123456",
    undefined,
    "#123456",
    "#aabbcc",
  ]);
  assert.deepEqual(
    Array.from(lookup.get("time")!, (i) => colors[i]),
    ["#aabbcc", "#123456", "#aabbcc"],
  );
  assert.equal(
    rowColors(masks, [...priority].reverse(), indices.length)[1],
    "#aabbcc",
  );
  assert.equal(masks.red, "31");
});
test("a different well, bad nibble, unknown gate or mismatched rows cannot be painted", () => {
  const value = { sample_id: "s", indices_count: 1, masks: { g: "1" } };
  for (const m of ["0x1", "1a", "", "2", "x"])
    assert.throws(() =>
      validateMasks({ ...value, masks: { g: m } }, "s", ["g"], 1),
    );
  assert.throws(() => validateMasks(value, "next", ["g"], 1));
  assert.throws(() => validateMasks(value, "s", ["foo"], 1));
  assert.throws(() => indexRows([{ id: "bad", indices: [42], count: 2 }]));
  assert.throws(() => indexRows([{ id: "bad", indices: [-3], count: 1 }]));
});
test("large drawings are batched on aligned boundaries and cancelled requests discard results", async () => {
  const requests: number[][] = [];
  const data = Array.from({ length: 80001 }, (_, i) => i);
  const ids = Array.from({ length: 257 }, (_, i) => "gate" + i);
  const read = async (sample: string, ids: string[], indices: number[]) => {
    requests.push([indices.length, ids.length]);
    return {
      sample_id: sample,
      indices_count: indices.length,
      masks: Object.fromEntries(
        ids.map((k) => [
          k,
          "0".repeat(Math.ceil(indices.length / 4) - 1) + "1",
        ]),
      ),
    };
  };
  const result = await fetchMasks("s", ids, data, read, () => false);
  assert.deepEqual(requests, [
    [80000, 256],
    [1, 256],
    [80000, 1],
    [1, 1],
  ]);
  assert.equal(result?.gate256.length, 20001);
  assert.equal(result?.gate256.slice(-2), "11");
  requests.length = 0;
  assert.equal(
    await fetchMasks("s", ids, data, read, () => requests.length > 0),
    undefined,
  );
  assert.equal(requests.length, 1);
});
