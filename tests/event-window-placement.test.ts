import test from "node:test";
import assert from "node:assert/strict";
import { constrain, placeWindow } from "../src/event-window-placement.ts";

const panel = { width: 300, height: 210 },
  screen = { width: 1024, height: 768 };
test("avoid active top right plot, then avoid the left neighbor", () => {
  const right = { x: 610, y: 0, width: 400, height: 360 };
  const left = { ...right, x: 0 };
  const point = placeWindow(panel, screen, [right], [left]);
  assert.ok(point.y >= 360);
});
test("prefer selected panel when others occupy the remaining space", () => {
  const active = { x: 500, y: 0, width: 524, height: 768 };
  const other = { ...active, x: 0, width: 500 };
  assert.equal(placeWindow(panel, screen, [active], [other]).x, 8);
});
test("small viewport fits above plot", () => {
  const rect = { x: 13, y: 232, width: 364, height: 348 };
  assert.deepEqual(placeWindow(panel, { width: 390, height: 804 }, [rect], []), { x: 82, y: 8 });
});
test("choose the least obstruction in a short viewport", () => {
  const rect = { x: 0, y: 160, width: 320, height: 340 };
  assert.equal(placeWindow(panel, { width: 320, height: 568 }, [rect], []).y, 8);
});
test("clamp the whole panel while moving or resizing", () => {
  assert.deepEqual(constrain({ x: 900, y: -10 }, panel, screen), { x: 716, y: 8 });
  assert.deepEqual(constrain({ x: -10, y: 800 }, panel, screen), { x: 8, y: 550 });
  assert.deepEqual(constrain({ x: 500, y: 100 }, panel, panel), { x: 0, y: 0 });
});

test("DOMRect-style dimensions inherited from the prototype protect the rightmost plot", () => {
  const panelRect = Object.create({ width: 300, height: 219, x: 1204, y: 8 });
  const plot = { x: 957, y: 167, width: 295, height: 279 };
  const position = placeWindow(panelRect, { width: 1512, height: 804 }, [plot], []);
  assert.ok(position.x + panelRect.width <= plot.x || position.y >= plot.y + plot.height);
});
