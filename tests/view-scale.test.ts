import { test } from "node:test";
import assert from "node:assert/strict";
import { initialTile, defaultTile, compactTile, plotScale, maximumTile, minimumTile, stepZoom, zoomChoices, zoomPercent, zoomPixels } from "../src/view-scale.ts";

test("View and the pixel slider agree at all manual zoom steps", () => {
  assert.equal(minimumTile, 185);
  assert.equal(zoomPixels(32), minimumTile);
  assert.equal(zoomPixels(50), 280);
  assert.equal(maximumTile, 840);
  assert.deepEqual(zoomChoices(0).slice(0,5), [33,35,40,45,50]);
  assert.equal(zoomPixels(100), 560);
  assert.equal(zoomPercent(340), 61);
  for (let percent=33; percent<=150; percent++) {
    const size=zoomPixels(percent);
    assert.equal(zoomPercent(size), percent);
    assert.deepEqual(zoomChoices(percent).filter(n=>n===percent), [percent]);
    for (const d of [-1,1] as const) assert.equal(stepZoom(size,d), zoomPixels(percent+d));
  }
});
test("auto-fit and out-of-range tiles never step backwards", () => {
  for (const value of [0, -2, Number.NaN]) {
    assert.equal(zoomPixels(value),0);
    assert.equal(zoomPercent(value),0);
  }
  assert.equal(stepZoom(0,1),zoomPixels(101));
  assert.equal(stepZoom(180,-1),0);
  assert.equal(stepZoom(180,1),minimumTile);
  assert.equal(stepZoom(999,1),0);
  assert.equal(stepZoom(999,-1),maximumTile);
  assert.equal(stepZoom(186,-1),minimumTile);
  assert.equal(stepZoom(839,1),maximumTile);
  assert.ok(!zoomChoices(0).includes(0));
});

test("the slider and View buttons share the active automatic tile, even beyond manual limits", () => {
  assert.deepEqual(plotScale(0, 262.25), {
    manual: false, pixels: 262, percent: 47, thumb: 262, smaller: 258, larger: 269,
  });
  assert.equal(plotScale(0, 523.5).larger, 526);
  assert.equal(plotScale(0, 950).larger, undefined);
  assert.equal(plotScale(0, 950).smaller, 840);
  assert.equal(plotScale(0, NaN).thumb, 560);
  assert.equal(plotScale(560, 262.25).larger, 566);
  assert.equal(plotScale(560, 262.25).smaller, 554);
});

test("manual zoom keeps exact pixel values and steps monotonically across boundary pixels", () => {
  for (let w = minimumTile; w <= maximumTile; w++) {
    const state = plotScale(w, 333);
    assert.equal(state.thumb, w);
    assert.equal(state.percent, zoomPercent(w));
    assert.equal(state.larger === undefined, w === maximumTile);
    assert.equal(state.smaller === undefined, w === minimumTile);
    assert.ok(!state.smaller || state.smaller < w);
    assert.ok(!state.larger || state.larger > w);
    assert.deepEqual(plotScale(0, w), { ...state, manual: false });
  }
});

test("one-click reduction uses the current panel, respecting both manual limits", () => {
  assert.equal(compactTile(326),217);
  assert.equal(compactTile(280),187);
  assert.equal(compactTile(560),373);
  assert.equal(compactTile(10000),840);
  assert.equal(compactTile(190),minimumTile);
  for (const width of [0, NaN, 150, minimumTile]) assert.equal(compactTile(width),undefined);
});

test("new views start at 45%, while saved Auto and exact widths survive", () => {
  assert.equal(defaultTile, 252);
  for (const value of [null, "", "NaN", "-1", "16", "900", "350.5"]) {
    assert.equal(plotScale(initialTile(value), 740).percent, 45);
  }
  assert.equal(initialTile("0"), 0);
  for (const size of [minimumTile, 337, zoomPixels(75), maximumTile]) {
    assert.equal(initialTile(String(size)), size);
  }
});
