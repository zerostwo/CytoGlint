import assert from "node:assert/strict";
import test from "node:test";
import type { GeometricGate, PlotState, Sample, Shape } from "../src/types.ts";
import { dataToPixel, translateShape, resizeGate } from "../src/plot-math.ts";
import { gateForCopy, gateDrop } from "../src/gate-transfer.ts";
import { gatingML } from "../src/gating-ml.ts";
import { partitionLabel } from "../src/partition-gates.ts";
import {
  resetQuadrant,
  moveQuadrant,
  quadrant,
  quadrantGroup,
  tiltArm,
  quadrantPart,
  armSegment,
  sectorVertices,
  sectorAnchor,
  quadrantHandles,
  slideDivider,
  dividerAt,
  type Quadrant,
} from "../src/quadrant-gates.ts";

const base = resetQuadrant({ center: [0, 0], part: 0 });
const tilted: Quadrant = {
  ...base,
  rays: [
    [5, 2],
    [1, 4],
    [-4, 0.5],
    [0.2, -4],
  ],
};
const edge = Number.MAX_VALUE;
const bounds = [-10, 10, -10, 10];
const area = { left: 50, top: 20, width: 400, height: 200 };
const pixel = (p: [number, number]) => dataToPixel(p, bounds, area);
const close = (a: number, b: number) =>
  assert.ok(Math.abs(a - b) < 1e-8, a + " ≠ " + b);

test("open rectangles recover the exact common center and persistent member index", () => {
  for (let i = 0; i < 4; i++) {
    const r: Shape = {
      type: "rectangle",
      x_min: i % 2 ? 0 : -edge,
      x_max: i % 2 ? edge : -Number.MIN_VALUE,
      y_min: i < 2 ? 0 : -edge,
      y_max: i < 2 ? edge : -Number.MIN_VALUE,
    };
    const q = quadrant(r)!;
    assert.equal(q.part, i);
    assert.ok(q.center.every((n) => n === 0));
    assert.equal(quadrantGroup("g52_Q" + (i + 1), q), "g52");
    assert.equal(quadrantGroup("g52_Q" + (((i + 1) % 4) + 1), q), undefined);
    for (const n of [-123.5, -0.25, 0.25, 13600000]) {
      const moved = translateShape(r, n, -n);
      assert.equal(moved.type, "rectangle");
      assert.deepEqual(quadrant(moved)?.center, [n, -n]);
      assert.equal(quadrant(moved)?.part, i);
    }
  }
  assert.equal(
    quadrant({ type: "rectangle", x_min: 0, x_max: 1, y_min: 0, y_max: 1 }),
    undefined,
  );
});
test("center and each exact dividing ray belong to one upper/right sector", () => {
  for (const q of [base, tilted]) {
    assert.equal(quadrantPart(q, q.center), 1);
    assert.deepEqual(
      q.rays.map((ray) => quadrantPart(q, ray)),
      [1, 1, 0, 3],
    );
    assert.deepEqual(
      q.rays.map(([x, y], i) => {
        const next = q.rays[(i + 1) % 4];
        return quadrantPart(q, [x + next[0], y + next[1]]);
      }),
      [1, 0, 2, 3],
    );
  }
  assert.equal(quadrantPart(tilted, [5, 1.99]), 3);
  assert.equal(quadrantPart(tilted, [5, 2.01]), 1);
  assert.equal(quadrantPart(tilted, [2, -500000]), 2);
});
test("a single endpoint tilts independently and cannot cross or coincide with neighbors", () => {
  for (let i = 0; i < 4; i++) {
    const moved = tiltArm(base, i, tilted.rays[i]) as Quadrant;
    assert.equal(moved.part, 0);
    assert.strictEqual(moved.center, base.center);
    for (let j = 0; j < 4; j++)
      assert.deepEqual(moved.rays[j], j === i ? tilted.rays[i] : base.rays[j]);
    for (const p of [...base.rays, base.center])
      assert.strictEqual(tiltArm(base, i, p), base);
    assert.deepEqual(resizeGate(base, i + 1, tilted.rays[i]), moved);
    assert.deepEqual(resetQuadrant(moved), base);
  }
  const open: Shape = {
    type: "rectangle",
    x_min: -edge,
    x_max: -Number.MIN_VALUE,
    y_min: 0,
    y_max: edge,
  };
  assert.equal(tiltArm(open, 0, [2, 1]).type, "quadrant");
  assert.strictEqual(tiltArm(open, 0, [-1, 0]), open);
});
test("center and divider movements preserve tilt with unequal axis scales", () => {
  const moved = moveQuadrant(tilted, 3, -6) as Quadrant;
  assert.deepEqual(moved.center, [3, -6]);
  assert.strictEqual(moved.rays, tilted.rays);
  assert.deepEqual(
    quadrant(slideDivider(base, 1, [3, -6], 20, 10))?.center,
    [3, 0],
  );
  assert.deepEqual(
    quadrant(slideDivider(base, 0, [3, -6], 20, 10))?.center,
    [0, -6],
  );
  const tiltedSlide = slideDivider(tilted, 0, [3, -6], 20, 10) as Quadrant;
  const [dx, dy] = tiltedSlide.center;
  close((3 - dx) * 2, (-6 - dy) * 5);
  close(dx * 20 * (5 * 20) + dy * 10 * (2 * 10), 0);
  assert.equal(dividerAt(tilted, bounds, pixel, pixel([5, 2])), 0);
  assert.equal(dividerAt(tilted, bounds, pixel, pixel([5, 0])), -1);
});
test("sector fills exactly partition the viewport and only real rays are stroked", () => {
  for (const center of [
    [0, 0],
    [5, 7],
    [100, -200],
    [-12, 3],
  ] as [number, number][]) {
    let area = 0;
    for (let part = 0; part < 4; part++) {
      const q = { ...tilted, center, part };
      const vertices = sectorVertices(q, bounds),
        anchor = sectorAnchor(q, bounds);
      for (let i = 0; i < vertices.length; i++) {
        const [x, y] = vertices[i],
          next = vertices[(i + 1) % vertices.length];
        assert.ok(Math.abs(x) <= 10 + 1e-8 && Math.abs(y) <= 10 + 1e-8);
        area += (x * next[1] - y * next[0]) / 2;
      }
      if (anchor) assert.equal(quadrantPart(q, anchor), part);
    }
    close(area, 400);
  }
  const clipped: Quadrant = { ...base, center: [-20, 2] };
  assert.deepEqual(armSegment(clipped, 0, bounds), [
    [-10, 2],
    [10, 2],
  ]);
  assert.equal(armSegment(clipped, 2, bounds), undefined);
  assert.deepEqual(quadrantHandles(base, bounds, pixel), [
    [250, 120],
    [445, 120],
    [250, 25],
    [55, 120],
    [250, 215],
  ]);
});
test("CD labels preserve member identity and infinite quadrants cannot become standalone polygons", () => {
  assert.deepEqual(
    [0, 1, 2, 3].map((part) =>
      partitionLabel({ ...tilted, part }, "APC CD3", "CD8a"),
    ),
    ["CD3− CD8a+", "CD3+ CD8a+", "CD3− CD8a−", "CD3+ CD8a−"],
  );
  const linear = { type: "linear" as const };
  const axes = { x: 0, y: 1, x_transform: linear, y_transform: linear };
  const gate: GeometricGate = {
    ...axes,
    id: "g1_Q1",
    name: "Sector",
    shape: tilted,
    parent_id: null,
    count: 2,
    percent_parent: 50,
    percent_total: 50,
    dynamic_axes: true,
    owner_plot_id: "p1",
  };
  const p: PlotState = {
    settings: { ...axes, max_points: 100 },
    id: "p1",
    order: 0,
    name: "P1",
    kind: "scatter",
    visible: true,
    population_gate_id: null,
    selected_gate_id: gate.id,
  };
  const other = { ...p, id: "p2", selected_gate_id: null };
  const sample = {
    id: "s",
    gates: [
      gate,
      {
        ...gate,
        id: "child",
        parent_id: gate.id,
        shape: { type: "range", min: 0, max: 1 },
      },
    ],
    plots: [p, other],
    channels: [{ name: "A" }, { name: "B" }],
  } as Sample;
  assert.equal(gateForCopy(p, sample), undefined);
  assert.equal(gateDrop(sample, p, gate.id, "s", "p2", false), "shape");
  assert.equal(gateDrop(sample, p, gate.id, "s", "p2", true), "apply");
  assert.match(gatingML(sample, gate.id), /BooleanGate gating:id="Sector"/);
  assert.match(gatingML(sample, "child", true), /gating:parent_id="Sector"/);
  assert.equal(gatingML(sample), gatingML(sample, "child"));
});
