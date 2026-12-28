import { test } from "node:test";
import assert from "node:assert/strict";
import type { Sample } from "../src/types.ts";
import { polygonBoundary } from "../src/gating-polygon.ts";
import { criticalSlices } from "../src/gating-slices.ts";
import { gatingDocument } from "../src/gating-ml.ts";
import { gateFiles } from "../src/gate-archive.ts";

type Point = [number, number];
type Box = [number, number, number, number];
const lin = { type: "linear" };
const gate = {
  name: "Child",
  id: "g",
  x: 0,
  y: 1,
  parent_id: null,
  x_transform: lin,
  y_transform: lin,
};
const polygon = (vertices: Point[]) => ({
  ...gate,
  shape: { type: "polygon", vertices },
});
const sample = (...gates: unknown[]) =>
  ({
    id: "s",
    name: "Fixture",
    channels: [{ name: "A" }, { name: "B" }],
    gates,
  }) as Sample;
const bow: Point[] = [
  [-5, -5],
  [5, 5],
  [-5, 5],
  [5, -5],
];
const triangle: Point[] = [
  [-5, 0],
  [0, -5],
  [5, 0],
];
function onSlice(boxes: Box[], x: number, y: number) {
  return boxes.some(([a, b, c, d]) => a <= x && x <= b && c <= y && y <= d);
}
test("crossing and turn corrections are bounded closed intervals on float32 signals", () => {
  const tiny = 2 ** -149;
  const { include, exclude, limited } = criticalSlices(bow);
  assert.equal(limited, false);
  for (const v of [-5, -1, -tiny, 0, tiny, 1, 5]) {
    assert(onSlice(exclude, 0, v) && onSlice(exclude, v, 0));
    assert(onSlice(include, 0, v));
    assert.equal(onSlice(include, v, 0), Math.abs(v) <= tiny);
  }
  const t = criticalSlices(triangle);
  for (const [x, y] of [
    [0, -5],
    [-5, 0],
    [5, 0],
  ])
    assert(onSlice(t.include, x, y));
  // The horizontal segment at y=0 already has a dedicated edge gate.
  assert(!onSlice(t.exclude, 0, 0));
  const linear = { type: "linear" } as const;
  assert.deepEqual(
    polygonBoundary(triangle, linear, linear, () => true).runs.filter(
      ([a, b]) => a < b,
    ),
    [[-5, 5, 0]],
  );
  assert(!onSlice(t.include, 0, 1));
  assert(!onSlice(t.include, 5, -1));
  assert(!onSlice(t.include, -6, 0));
});
test("outline export preserves primitives and closed export reserves helper IDs and parent scopes", () => {
  const s = sample(
    { ...polygon(triangle), parent_id: "p" },
    {
      ...gate,
      id: "p",
      name: "Parent",
      shape: { type: "range", min: -9, max: 8 },
    },
    {
      ...gate,
      id: "h",
      name: "FF_Contour_1",
      shape: { type: "range", min: 2, max: 8 },
    },
  );
  const snapshot = JSON.stringify(s);
  const doc = gatingDocument(s, ["g"]);
  assert.deepEqual(
    doc.rows.map((r) => [r.id, r.dependency]),
    [
      ["p", true],
      ["g", false],
    ],
  );
  assert(doc.helpers.length >= 3);
  assert(!doc.helpers.includes("FF_Contour_1"));
  for (const id of doc.helpers)
    assert(
      doc.xml.includes('gating:id="' + id + '" gating:parent_id="Parent"'),
    );
  assert(doc.xml.includes('<gating:BooleanGate gating:id="Child"'));
  const raw = gatingDocument(s, ["g"], false, false);
  assert.equal(raw.helpers.length, 0);
  assert(raw.xml.includes('<gating:PolygonGate gating:id="Child"'));
  assert.deepEqual(doc.rows, raw.rows);
  assert.equal(JSON.stringify(s), snapshot);
});
test("same-channel shapes retain both dimensions and transformed ranges emit adjacent signal bounds", () => {
  const shape = { type: "ellipse", cx: 1, cy: 1, rx: 4, ry: 4, angle: 0 };
  const e = gatingDocument(sample({ ...gate, y: 0, shape })).xml;
  assert.match(e, /data-type:new-dimension/);
  assert.match(e, /transforms:fratio/);
  const range = (x_transform: object, min: number, max: number) =>
    gatingDocument(
      sample({ ...gate, x_transform, shape: { type: "range", min, max } }),
    ).xml;
  const log = range({ type: "log10" }, -Number.MAX_VALUE, 1);
  assert.equal(Number(log.match(/gating:min="([^"]+)"/)?.[1]), 2 ** -149);
  assert.equal(Number(log.match(/gating:max="([^"]+)"/)?.[1]), 10 + 2 ** -20);
  const val = Math.asinh(-1);
  const a = range({ type: "asinh", cofactor: 5 }, val, val);
  assert.equal(Number(a.match(/gating:min="([^"]+)"/)?.[1]), -5);
  assert.equal(Number(a.match(/gating:max="([^"]+)"/)?.[1]), -5 + 2 ** -21);
});
test("densely sampled freehand contours warn in both exports and keep original vertices", () => {
  const points = Array.from({ length: 513 }, (_, i): Point => [
    Math.sin(i / 82),
    Math.cos(i / 82),
  ]);
  const s = sample(polygon(points));
  const doc = gatingDocument(s);
  assert(doc.limited);
  assert.match(doc.xml, /Complex polygon/);
  assert.equal((doc.xml.match(/<gating:vertex>/g) || []).length, 1026);
  const [file] = gateFiles([s], undefined, ["s"], false);
  assert(file.limited);
  const raw = gateFiles([s], undefined, ["s"], false, false)[0];
  assert(!raw.limited);
  assert.equal((raw.xml?.match(/<gating:vertex>/g) || []).length, 513);
});
