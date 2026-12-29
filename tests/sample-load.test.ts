import assert from "node:assert/strict";
import test from "node:test";
import { openingLayout, sampleLoad } from "../src/sample-load.ts";

function record(id:string, well:string, plate="1", saved=well) {
  const row = { id, name:"A1", events:30 };
  return { row, analysis:{ well, spec:{plate, well:saved} } };
}

test("map verified wells to actual import order, even for sparse plates and duplicate sample names", () => {
  const layout = openingLayout([record("9","H12"), record("14","A1"), record("2","F8")]);
  assert.deepEqual([...layout.wells!], [["H12",0],["A1",1],["F8",2]]);
  assert.equal(layout.wells!.has("A2"), false);
});

test("use the queue for missing, conflicting or ambiguous plate positions", () => {
  const first = record("5","A1");
  for (const other of [
    { row:record("4","C1").row }, record("4","A1"), record("4","A13"),
    record("4","B2","2"), record("4","B2","1","B3"), record("4","",""),
  ]) {
    const layout = openingLayout([first,other]);
    assert.equal(layout.wells,undefined);
    assert.deepEqual(layout.rows,[first.row,other.row]);
  }
});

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
