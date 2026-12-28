import test from "node:test";
import assert from "node:assert/strict";
import { outputPosition } from "../src/plot-output-position.ts";

test("open below the trigger, aligned to the appropriate end of each split button", () => {
  const anchor = { top: 40, bottom: 64, left: 140, right: 272 };
  assert.equal(outputPosition(anchor, 180, 140, 640, 400, false).left, 140);
  assert.deepEqual(outputPosition(anchor, 180, 140, 640, 400, true), {left: 92, top: 64, maxHeight: 332});
});

test("a bottom-edge menu opens above the trigger and never overflows horizontally", () => {
  const anchor = { top: 580, bottom: 604, left: 242, right: 372 };
  assert.deepEqual(outputPosition(anchor, 180, 140, 390, 640, false), {left: 206, top: 440, maxHeight: 576});
  assert.equal(outputPosition({...anchor, right: 132}, 180, 140, 390, 640, true).left, 4);
});

test("short viewports keep the anchor accessible and let long lists scroll on the larger side", () => {
  const anchor = { top: 96, bottom: 120, left: 16, right: 148 };
  assert.deepEqual(outputPosition(anchor, 180, 180, 320, 200, false), {left: 16, top: 4, maxHeight: 92});
  assert.deepEqual(outputPosition(anchor, 180, 180, 320, 240, false), {left: 16, top: 120, maxHeight: 116});
});

test("plot menu opens beside the active row and uses the free side near the edge", () => {
  const row = { top: 230, bottom: 254, left: 280, right: 490 };
  assert.deepEqual(outputPosition(row,205,200,900,420,false,true), {left:490,top:216,maxHeight:412});
  assert.deepEqual(outputPosition(row,205,200,600,420,false,true), {left:75,top:216,maxHeight:412});
});

test("the plot menu keeps its trigger reachable on narrow or short screens", () => {
  const row = { top: 130, bottom: 154, left: 44, right: 266 };
  assert.deepEqual(outputPosition(row,208,168,320,210,true,true), {left:58,top:4,maxHeight:126});
  assert.deepEqual(outputPosition(row,208,360,1024,210,true,true), {left:266,top:4,maxHeight:202});
});

test("Plot submenu touches its parent, flips left or fits below on constrained screens", () => {
  const a = { top: 260, bottom: 285, left: 300, right: 520 };
  assert.deepEqual(outputPosition(a, 196, 195, 900, 400, false, true), { left: 520, top: 201, maxHeight: 392 });
  assert.deepEqual(outputPosition(a, 196, 521, 620, 400, true, true), { left: 104, top: 4, maxHeight: 392 });
  const small = { top: 115, bottom: 140, left: 14, right: 249 };
  assert.deepEqual(outputPosition(small, 202, 195, 320, 400, true, true), { left: 47, top: 140, maxHeight: 256 });
});
