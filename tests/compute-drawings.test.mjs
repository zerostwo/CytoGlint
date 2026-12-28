import test from "node:test";
import assert from "node:assert/strict";
import { drawingBlocks } from "../server/drawing-blocks.mjs";
import { decodeDrawings } from "../src/drawing-blocks.ts";

test("exact point reuse preserves precision, membership and per-well history", () => {
  const pack = drawingBlocks(),
    unpack = decodeDrawings();
  const frame = (member, dy) =>
    JSON.stringify({
      plot_views: [
        {
          id: "p",
          data: {
            indices: Array.from({ length: 5000 }, (_, i) => i),
            points: Array.from({ length: 5000 }, (_, i) => [
              i / 3,
              Math.sin(i) + dy,
              i % 2 ? member : false,
            ]),
            bounds: [-1e8, 1e20],
          },
        },
      ],
      plot: { reuse_plot: true },
      note: 'untrusted text ,"points":[1,2] and 复核',
      samples: [1],
      statistics: [{ p95: 2341066.75, mean: 1.2e-28 }],
    }).replace("[0,0,false]", "[-0,0,false]");
  const first = frame(true, 0);
  const decode = (text) =>
    assert.deepEqual(unpack(JSON.parse(pack(text))), JSON.parse(text));
  decode(first);
  const hit = pack(first);
  assert(hit.length < 500);
  assert.throws(() => decodeDrawings()(JSON.parse(hit)), /Missing/);
  assert.deepEqual(unpack(JSON.parse(hit)), JSON.parse(first));
  decode(frame(false, 0));
  decode(
    JSON.stringify({
      plot_views: [{ data: { reuse_plot: true, membership: "01" } }],
    }),
  );
  decode(first);
  for (let i = 0; i < 60; i++) decode(frame(true, 1 + i));
  decode(first);
});

test("unrecognized plot blocks cannot return a partial view", () => {
  for (const part of [-2, 49, true, 1.1, [0, null]]) {
    assert.throws(
      () => decodeDrawings()({ flow_drawing_blocks_v1: [part] }),
      /Invalid/,
    );
  }
});
