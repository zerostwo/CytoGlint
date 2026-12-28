import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { drawingBlocks } from "../server/drawing-blocks.mjs";
import { decodeDrawings } from "../src/drawing-blocks.ts";

function frame(indices, id = "p", change = 0, shifted = false) {
  return {
    indices,
    plot_id: id,
    points: indices.map((i) => [
      i % 4 === 0 ? Math.log(i + 1) + (shifted ? 0.000000000002 : 0) : i / 4,
      i % 7 ? i % 8388608 : -i,
      (i + change) % 3 === 0,
    ]),
  };
}
const rows = Array.from({ length: 8000 }, (_, i) =>
  i === 7999 ? 0x7fffffff : i * 131,
);
const json = (obj) => JSON.stringify(obj).replace("[0,0,", "[-0,-0,");

test("v2 encodes sorted rows losslessly through subset, new rows, highlight, undo and changes of coordinates", () => {
  const encode = drawingBlocks("v2"),
    decode = decodeDrawings();
  const check = (obj) => {
    const s = json({
      plot_views: [{ data: obj }],
      statistics: [{ value: 1e-42 }, { value: 1.0000000000000002 }],
    });
    const wire = encode(s);
    const result = decode(JSON.parse(wire));
    assert.deepEqual(result, JSON.parse(s));
    return { wire, result };
  };
  const open = check(frame(rows));
  assert.match(open.wire, /flow_drawing_blocks_v2/);
  const pick = rows.filter((_, i) => i % 3 === 0);
  pick.splice(20, 0, pick[19] + 1, pick[19] + 10);
  const edit = check(frame(pick, "p", 1));
  assert.ok(
    gzipSync(edit.wire).length < gzipSync(json(frame(pick, "p", 1))).length / 5,
  );
  assert.throws(() => decodeDrawings()(JSON.parse(edit.wire)), /Missing/);
  // No mutable arrays should leak into the cache through the returned view.
  edit.result.plot_views[0].data.points[1][0] = 123;
  edit.result.plot_views[0].data.indices[1] = 456;
  assert.ok(check(frame(pick, "p", 1)).wire.length < 400);
  check(frame(pick, "p", 0, true));
  check(frame(pick, "p", 1, true));
  assert.ok(check(frame(rows)).wire.length < 400);
  const snapshot = JSON.parse(json({ plot_views: [{ data: frame(rows) }] }));
  assert.deepEqual(open.result.plot_views, snapshot.plot_views);
});

test("v2 reuses exact coordinates only, preserving signed zero and binary64 values", () => {
  const encode = drawingBlocks("v2"),
    decode = decodeDrawings();
  const subset = rows.slice(0, 311);
  for (const x of [-0, 0, 1, Number.MIN_VALUE, 1e306, 1 + Number.EPSILON]) {
    const item = frame(subset);
    item.points = subset.map((i) => [x, i % 2 ? -i : i, false]);
    const s = JSON.stringify(item)
      .replaceAll("[0,", Object.is(x, -0) ? "[-0," : "[0,")
      .replace('"indices":[-0,', '"indices":[0,');
    const wire = encode(s);
    assert.deepEqual(decode(JSON.parse(wire)), JSON.parse(s));
  }
});

test("v2 block eviction, mixed frames, non-plot JSON and legacy decoding", () => {
  const encode = drawingBlocks("v2"),
    decode = decodeDrawings();
  const series = Array.from({ length: 65 }, (_, i) =>
    frame(rows.slice(i, i + 317), "p" + i),
  );
  const other = {
    indices: rows.slice(0, 480),
    important: [1, 2],
    plot_id: "p",
    points: series[0].points,
  };
  for (const input of [
    [...series, series[0], series[2], series[0]],
    [
      series[0],
      series[1],
      series[0],
      { reuse_plot: true, membership: "010" },
      other,
    ],
    [
      other,
      frame([10, 5]),
      { nested: '"indices":[1],"plot_id":"g","points":[[0,0,true]]' },
    ],
    { indices: [1], points: [[1, 2]] },
    { workspace: { plot_views: series.slice(5, 10) } },
  ]) {
    const s = json(input);
    assert.deepEqual(decode(JSON.parse(encode(s))), JSON.parse(s));
  }
  const v1 = drawingBlocks("v1");
  const legacy = JSON.stringify([series[0], series[0]]);
  assert.deepEqual(decode(JSON.parse(v1(legacy))), JSON.parse(legacy));
});

test("v2 rejects missing or truncated blocks without poisoning subsequent responses", () => {
  const encode = drawingBlocks("v2"),
    decode = decodeDrawings();
  const a = JSON.stringify(frame(rows.slice(0, 301)));
  const wire = JSON.parse(encode(a));
  const tag = wire.flow_drawing_blocks_v2.indices.flow_rows_v2;
  const valid = structuredClone(wire);
  tag[5] = tag[5].slice(0, -4);
  assert.throws(() => decode(wire), /Invalid/);
  const hit = JSON.parse(encode(a));
  assert.throws(() => decode(hit), /Missing/);
  assert.deepEqual(decode(valid), JSON.parse(a));
  assert.deepEqual(decode(hit), JSON.parse(a));
});
