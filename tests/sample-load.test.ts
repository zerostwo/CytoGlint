import assert from "node:assert/strict";
import test from "node:test";
import { sampleLoad } from "../src/sample-load.ts";

test("single sample progress counts reconstructed bytes only, before stream validation", () => {
  const waiting = { received: 0, size: 0 };
  assert.equal(sampleLoad(waiting).value, undefined);
  assert.equal(sampleLoad(waiting, undefined, true).stage, "computing");
  const partial = sampleLoad({ received: 1, size: 3 });
  assert.deepEqual([partial.value, partial.max, partial.percent], [1, 3, 33]);
  const end = { received: 3, size: 3 };
  assert.equal(sampleLoad(end).stage, "awaiting-end");
  assert.equal(sampleLoad(end).value, undefined);
  assert.equal(sampleLoad({ ...end, parsing: true }).canCancel, false);
  assert.equal(sampleLoad(end, undefined, false, true).stage, "cancelling");
});

test("a staged experiment counts completed samples and stays cancellable through final validation", () => {
  const batch = { prepared: 1, total: 3, staged: true };
  const parsing = { received: 100, size: 100, parsing: true };
  for (const state of [{ received: 0, size: 0 }, { received: 7, size: 9 }, parsing]) {
    const meter = sampleLoad(state, batch);
    assert.deepEqual([meter.value, meter.max, meter.percent, meter.canCancel], [1, 3, undefined, true]);
  }
  assert.equal(sampleLoad(parsing, { ...batch, staged: false }).canCancel, false);
  const final = { ...batch, prepared: 3 };
  assert.equal(sampleLoad(parsing, final).stage, "finishing");
  assert.equal(sampleLoad(parsing, final, false, true).stage, "cancelling");
});
