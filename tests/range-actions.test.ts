import test from "node:test";
import assert from "node:assert/strict";
import { plotViewTool, pointerZoom, preserveCountRange, rangeShortcut, type ZoomPoint } from "../src/range-actions.ts";
import type { PlotData } from "../src/types";

const data: Pick<PlotData, "bounds" | "histogram"> = { bounds: [-40, 160, 2, 6] };
test("the view tool works on all available ordinary plots of the current sample only", () => {
  for (const mode of ["in","out","pan"] as const) {
    for (const kind of ["scatter","density","histogram","contour"] as const) {
      const plot = { kind, visible: true };
      assert.equal(plotViewTool(mode, "s", "s", plot, true, false),mode);
      assert.equal(plotViewTool(mode, "s", "s", plot, undefined, false),mode);
      assert.equal(plotViewTool(mode, "x", "s", plot, true, false),undefined);
      assert.equal(plotViewTool(mode, "s", "s", plot, false, false),undefined);
      assert.equal(plotViewTool(mode, "s", "s", plot, true, true),undefined);
      assert.equal(plotViewTool(mode, "s", "s", { ...plot, visible:false }, true, false),undefined);
      assert.equal(plotViewTool(mode, "s", "s", { ...plot, kind:"spectrum" }, true, false),undefined);
      assert.equal(plotViewTool(undefined, "s", "s", plot, true, false),undefined);
    }
  }
});

const point = { x: 50, y: 25 };
const opposite = { x: 150, y: 75 };

test("clicks keep the displayed point under the cursor and widen by 20% for zoom out", () => {
  const zoom = (tool: "in" | "out") => pointerZoom(data, tool, "both", point, point, 200, 100);
  assert.deepEqual(zoom("in")?.ranges, { x: [-15, 85], y: [3.5, 5.5] });
  const out = zoom("out")?.ranges;
  assert.deepEqual(out?.x, [-50, 190]);
  assert.ok(out?.y && Math.abs(out.y[0] - 1.4) < 1e-10 && Math.abs(out.y[1] - 6.2) < 1e-10);
  assert.equal(zoom("in")?.box, undefined);
  assert.deepEqual(data.bounds, [-40, 160, 2, 6]);
});

test("drag both directions maps the clipped rectangle to existing transformed coordinates", () => {
  const zoom = (from: ZoomPoint, to: ZoomPoint) => pointerZoom(data, "in", "both", from, to, 200, 100);
  const expected = {
    box: { left: 50, top: 25, width: 100, height: 50 },
    ranges: { x: [10, 110], y: [3, 5] },
  };
  assert.deepEqual(zoom(point, opposite), expected);
  assert.deepEqual(zoom(opposite, point), expected);
  assert.deepEqual(zoom(point, { x: 900, y: -100 }), {
    box: { left: 50, top: 0, width: 150, height: 25 },
    ranges: { x: [10, 160], y: [5, 6] },
  });
});

test("axis-only clicks and bands never set the opposite range", () => {
  assert.deepEqual(pointerZoom(data, "in", "x", opposite, point, 200, 100), {
    box: { left: 50, top: 0, width: 100, height: 100 },
    ranges: { x: [10, 110] },
  });
  assert.deepEqual(pointerZoom(data, "in", "y", point, opposite, 200, 100), {
    box: { left: 0, top: 25, width: 200, height: 50 },
    ranges: { y: [3, 5] },
  });
  assert.deepEqual(pointerZoom(data, "out", "x", point, point, 200, 100)?.ranges, { x: [-50, 190] });
  assert.deepEqual(pointerZoom(data, "in", "y", point, point, 200, 100)?.ranges, { y: [3.5, 5.5] });
});

test("histogram zoom out clamps the count axis at zero without shortening it", () => {
  const hist: typeof data = { histogram: { bins: [], included: 0, excluded: 0 }, bounds: [0, 40, 0, 100] };
  assert.deepEqual(pointerZoom(hist, "out", "y", point, point, 200, 100)?.ranges, { y: [0, 120] });
  assert.deepEqual(preserveCountRange(hist, { x: [2, 25] }), { x: [2, 25], y: [0, 100] });
  assert.deepEqual(preserveCountRange(hist, { x: [2, 25], y: null }), { x: [2, 25], y: null });
  assert.deepEqual(preserveCountRange(data, { x: [2, 25] }), { x: [2, 25] });
});

test("ignore degenerate, abandoned, out-of-bounds or precision-exhausted gestures", () => {
  const zoom = (to: ZoomPoint, drag = false) => pointerZoom(data, "in", "both", point, to, 200, 100, drag);
  assert.equal(zoom(point, true), undefined);
  assert.equal(zoom({ ...point, y: 50 }), undefined);
  assert.equal(zoom({ ...point, x: 120 }), undefined);
  assert.equal(zoom({ ...point, x: Number.NaN }), undefined);
  assert.equal(pointerZoom(data, "out", "both", point, opposite, 200, 100), undefined);
  assert.equal(pointerZoom(data, "in", "both", point, opposite, 200, 0), undefined);
  assert.equal(pointerZoom(data, "in", "both", { x: 0, y: 0 }, { x: 240, y: 150 }, 200, 100), undefined);
  assert.equal(
    pointerZoom({ bounds: [1, 1 + Number.EPSILON, 0, 10] }, "in", "x", point, point, 200, 100),
    undefined,
  );
});

test("view shortcuts include shifted plus and both keypads, without claiming unrelated chords", () => {
  const key = { ctrlKey: true, altKey: false, metaKey: false, isComposing: false, shiftKey: false,
    code: "Equal", key: "=" };
  assert.equal(rangeShortcut(key), "in");
  assert.equal(rangeShortcut({ ...key, shiftKey: true, key: "+" }), "in");
  assert.equal(rangeShortcut({ ...key, code: "NumpadAdd", key: "+" }), "in");
  assert.equal(rangeShortcut({ ...key, code: "NumpadSubtract", key: "-" }), "out");
  assert.equal(rangeShortcut({ ...key, code: "Minus", key: "-", ctrlKey: false, metaKey: true }), "out");
  assert.equal(rangeShortcut({ ...key, code: "KeyM", key: "m" }), "pan");
  assert.equal(rangeShortcut({ ...key, code: "KeyF", key: "f" }), "full");
  assert.equal(rangeShortcut({ ...key, code: "KeyA", key: "a" }), "auto");
  for (const overrides of [
    { ctrlKey: false }, { altKey: true }, { isComposing: true }, { metaKey: true },
    { code: "Minus", key: "_", shiftKey: true }, { code: "KeyZ", key: "Z", shiftKey: true },
  ]) assert.equal(rangeShortcut({ ...key, ...overrides }), undefined);
});

test("peak-scaled overlays accept a horizontal band and never select the hidden count axis", () => {
  const hist = { histogram: { bins: [], included: 0, excluded: 0 }, bounds: [0, 40, 12, 145] } as Pick<PlotData, "bounds" | "histogram">;
  const zoom = (end: ZoomPoint, dir: "x" | "y" | "both" = "both") =>
    pointerZoom(hist, "in", dir, point, end, 200, 100, true, true);
  const expected = {
    box: { left: 50, top: 0, width: 100, height: 100 },
    ranges: { x: [10, 30] },
  };
  assert.deepEqual(zoom({ x: 150, y: point.y }), expected);
  assert.deepEqual(zoom(opposite), expected);
  assert.deepEqual(zoom(opposite, "x"), expected);
  assert.equal(zoom(opposite, "y"), undefined);
  assert.equal(zoom({ x: point.x, y: 25 }), undefined);
  assert.equal(zoom({ x: point.x + 2, y: 25 }), undefined);
  assert.equal(pointerZoom(hist, "in", "both", {x: 0, y: 0}, {x: 200, y: 70}, 200, 100, true, true), undefined);
  const out = pointerZoom(hist, "out", "both", point, point, 200, 100, false, true);
  assert.ok(out?.ranges.x);
  assert.equal(out.ranges.x[1] - out.ranges.x[0], 48);
  assert.equal(out.ranges.y, undefined);
  assert.deepEqual(preserveCountRange(hist, { x: [10, 30], y: [10, 20] }, true), { x: [10, 30] });
  assert.deepEqual(preserveCountRange(hist, { x: [10, 30] }), { x: [10, 30], y: [12, 145] });
  // The count axis of a plain histogram is editable and still needs a rectangle.
  assert.equal(pointerZoom(hist, "in", "both", point, { x: 150, y: point.y }, 200, 100), undefined);
  assert.deepEqual(pointerZoom(hist, "in", "both", point, opposite, 200, 100)?.ranges.y, [45.25,111.75]);
});
