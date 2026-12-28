import assert from "node:assert/strict";
import test from "node:test";
import { gainProfile } from "../src/gain-drag.ts";

test("gain preview hits use the plotted steps, including narrow vertical edges", () => {
  const p = gainProfile([0, 4, 10, 0], 10, 10, 90, 10, 110);
  assert.equal(p.path, "M10 110V110H30V70H50V10H70V110H90V110");
  assert.ok(p.hit(40, 70));
  assert.ok(p.hit(40, 99));
  assert.ok(p.hit(60, 10));
  assert.ok(p.hit(71, 18));
  assert.equal(p.hit(40, 52), false);
  assert.equal(p.hit(75, 18), false);
  assert.equal(p.hit(82, 109), false);
  assert.equal(p.hit(5, 80), false);
  assert.equal(p.hit(60, 111), false);
});

test("only the adjusted trace owns a drag, even with an occupied reference or empty range", () => {
  const preview = (counts: number[]) => gainProfile(counts, 40, 50, 350, 12, 170);
  const reference = preview([0, 40, 0, 0, 0]);
  const adjusted = preview([0, 0, 0, 25, 0]);
  const outside = preview([0, 0, 0, 0, 0]);
  assert.ok(reference.hit(140, 80));
  assert.equal(adjusted.hit(140, 80), false);
  assert.ok(adjusted.hit(260, 80));
  assert.equal(outside.hit(260, 80), false);
  assert.equal(outside.hit(260, 170), false);
  assert.equal(outside.hit(50, 170), false);
});

test("a subpixel bin still has a usable stroke on a narrow screen", () => {
  const counts = Array.from({length:192}, (_, i) => i === 42 ? 100 : 0);
  const preview = gainProfile(counts, 100, 50, 146, 10, 150);
  assert.ok(preview.hit(72.25, 70));
  assert.equal(preview.hit(75, 70), false);
});
