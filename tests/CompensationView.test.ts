import assert from "node:assert/strict";
import { test } from "node:test";
import { comparisonDigits, previewAtStart, matrixPresence, openingInverse, spilloverComparison, spilloverCsv } from "../src/CompensationView.ts";
import type { Sample } from "../src/types";

const identity = [
  [1, 0],
  [0, 1],
];
const measured = [
  [1, 0.1],
  [0.2, 1],
];
const model = { method: "compensation" as const, channels: [0, 1], matrix: measured, weights: null };
function sample(patch: Partial<Sample> = {}): Sample {
  return { id: "s", compensated: false, compensation_state: null, ...patch } as Sample;
}

test("empty and applied identity matrices remain distinct, and the default view is editable", () => {
  const empty = sample();
  const filled = sample({ compensation_state: { ...model, matrix: identity } });
  assert.equal(matrixPresence(empty), "empty");
  assert.equal(matrixPresence(filled), "filled");
  assert.equal(openingInverse(empty, "spillover", identity), null);
  assert.equal(openingInverse(filled, "spillover", identity), null);
  assert.deepEqual(openingInverse(empty, "inverse", identity), { ok: true, rows: identity, condition: 1 });
  assert.equal(empty.compensation_state, null);
  assert.deepEqual(openingInverse(empty, "inverse", []), { ok: false, reason: "invalid" });
});

test("inverse uses the full accepted operator regardless of selected detector, linkage or ownership", () => {
  for (const patch of [{}, { compensation_source_id: "donor" }, { compensation_control: true }]) {
    const tube = sample({ compensation_state: model, ...patch });
    const before = structuredClone(tube);
    const inverse = openingInverse(tube, "inverse", identity);
    assert.ok(inverse?.ok);
    assert.ok(Math.abs(inverse.rows[0][1] + 0.2 / 0.98) < 1e-12);
    assert.ok(Math.abs(inverse.rows[1][0] + 0.1 / 0.98) < 1e-12);
    assert.deepEqual(tube, before);
  }
});

test("spectral samples stay in their own editor even without a matrix", () => {
  for (const tube of [
    sample({ compensation_state: { ...model, method: "ls" } }),
    sample({ compensation_state: { ...model, method: "wls_event" } }),
    sample({ fcs_detector_spectral: true }),
    sample({ fcs_only_unmixed: true }),
  ]) {
    assert.equal(matrixPresence(tube), undefined);
    assert.equal(openingInverse(tube, "inverse", identity), null);
  }
});

test("legacy compensated samples and unstable matrices cannot silently use the default identity", () => {
  const original = sample({ compensated: true });
  assert.equal(matrixPresence(original), "legacy");
  assert.deepEqual(openingInverse(original, "inverse", identity), { ok: false, reason: "invalid" });
  const singular = sample({
    compensation_state: {
      ...model,
      matrix: [
        [1, 1],
        [1, 1],
      ],
    },
  });
  assert.deepEqual(openingInverse(singular, "inverse", identity), { ok: false, reason: "unstable" });
});

test("spillover comparison reorders both axes by parameter name and preserves subtle changes", () => {
  const reference = { labels: ["B", "A"], matrix: [[1, 0.2], [0.1, 1]] };
  const draft = { labels: ["A", "B"], matrix: structuredClone(measured) };
  const snapshot = structuredClone(reference);
  assert.equal(spilloverComparison(draft, reference)?.changed, 0);
  draft.matrix[1][0] += 1e-12;
  const result = spilloverComparison(draft, reference);
  assert.ok(result);
  assert.equal(result.changed, 1);
  assert.equal(result.rows[0][1].before, 20);
  assert.ok(result.rows[0][1].difference > 0);
  assert.deepEqual(result.rows[1][0], { before: 10, difference: 0 });
  assert.deepEqual(reference, snapshot);
});

test("comparison rejects ambiguous labels, partial matches, invalid shapes and non-finite coefficients", () => {
  const source = { labels: ["A", "B"], matrix: measured };
  for (const invalid of [
    { labels: ["A", "b"], matrix: measured },
    { labels: ["A", "A"], matrix: measured },
    { labels: ["A", ""], matrix: measured },
    { labels: ["A"], matrix: [[1]] },
    { labels: ["A", "B"], matrix: [[1, 0.2], [0.1]] },
    { labels: ["A", "B"], matrix: [[1, Infinity], [0.1, 1]] },
  ]) {
    assert.equal(spilloverComparison(source, invalid), null);
    assert.equal(spilloverComparison(invalid, source), null);
  }
  assert.equal(spilloverCsv({ labels: [], matrix: [] }), null);
  assert.equal(spilloverCsv({ labels: ["A", "A"], matrix: measured }), null);
});

test("spillover export uses source rows, unrounded percentages and spreadsheet-safe labels", () => {
  const ratio = 0.0731234567890123;
  const table = spilloverCsv({ labels: ["A,1", "=2+3"], matrix: [[1, 0.1], [ratio, 1]] });
  assert.equal(table, `Source -> Receiver (%),"A,1",'=2+3\r\n"A,1",100,${ratio * 100}\r\n'=2+3,10,100`);
});

test("float opposite the active plot without rewriting plot columns", () => {
  const plot = {left: 819, right: 1250, top: 80, bottom: 360};
  assert.equal(previewAtStart(plot, 1440, 780), true);
  assert.equal(previewAtStart({...plot, left: 210, right: 612}, 1440, 780), false);
  assert.equal(previewAtStart(plot, 320, 640), false);
  assert.equal(previewAtStart({...plot, top: 350, bottom: 600}, 320, 640), true);
  assert.equal(previewAtStart(undefined, 320, 640), false);
});

test("show extra decimals only for close spillover comparisons", () => {
  assert.equal(comparisonDigits(), 2);
  assert.equal(comparisonDigits({before: 17.8510235, difference: 0}), 2);
  assert.equal(comparisonDigits({before: 17.8510235, difference: .02}), 2);
  assert.equal(comparisonDigits({before: 17.8510235, difference: -.001}), 3);
  assert.equal(comparisonDigits({before: 17.8510235, difference: .0002}), 4);
  assert.equal(comparisonDigits({before: 17.8510235, difference: 1e-11}), 4);
});
