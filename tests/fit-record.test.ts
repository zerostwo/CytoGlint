import { acceptedFit, fitKey } from "../src/fit-save.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mapFit,
  sourceForFit,
  checkedFit,
  reviewFit,
  type FitResult,
  type FitInput,
  type StoredFit,
} from "../src/fit-record.ts";
import type { Sample } from "../src/types";

const input: FitInput = {
  kind: "watson",
  sample_id: "s1",
  gate_id: "g2",
  channel: 1,
  bins: 2,
  g1_cv: 4,
  fixed: ["g1_cv"],
};
function make(id = "s1") {
  const channels = [
    { name: "FSC", label: "", range: 1024 },
    { name: "FL1", label: "A", range: 1024 },
  ];
  return {
    id,
    name: "sample",
    events: 12,
    channels,
    original_channels: structuredClone(channels),
    compensated: false,
    compensation_state: null,
    gates: [
      { id: "g1", parent_id: null, name: "Cells", count: 7, shape: { type: "range", min: 1, max: 9 }, x: 0 },
      { id: "g2", parent_id: "g1", name: "Keep", count: 5, shape: { type: "range", min: 2, max: 9 }, x: 1 },
      { id: "g3", parent_id: null, name: "Other", count: 5, shape: { type: "range", min: 2, max: 9 }, x: 1 },
    ],
  } as unknown as Sample;
}
const source = sourceForFit(make(), input)!;
const result = {
  ...input,
  channel_name: "FL1",
  min: 1,
  max: 9,
  selected_events: 5,
  counts: [2, 2],
  x: [3, 7],
  included: 4,
  excluded: 1,
  result: { converged: true },
  status: "ok",
} as unknown as FitResult;
const row: StoredFit = {
  id: "1",
  groupId: "1",
  name: "Peak",
  input,
  result,
  status: "ok",
  source,
  channel: "FL1",
  population: "Keep",
  sample: "sample",
};
test("Only current results survive population changes, even when counts are unchanged", () => {
  const s = make();
  s.gates[2].count = 3;
  s.gates[1].name = "Renamed";
  s.name = "Test";
  assert.equal(reviewFit(row, s).population, "Renamed");
  assert.equal(reviewFit(row, s).status, "ok");
  Object.assign(s.gates[0], { shape: { type: "range", min: 2, max: 9 } });
  assert.equal(reviewFit(row, s).status, "stale");
  assert.equal(reviewFit(row, s).result, undefined);
  s.gates.shift();
  assert.equal(sourceForFit(s, input), undefined);
  assert.equal(reviewFit(row, make()).result, result);
});
test("Logical gates depend on their operands and compensation", () => {
  const s = make();
  s.gates[1] = {
    id: "g2",
    name: "Keep",
    parent_id: "g1",
    count: 5,
    percent_parent: null,
    percent_total: null,
    logic: { op: "not", left_id: null, right_id: "g3" },
  };
  const initial = sourceForFit(s, input)!;
  assert.ok(initial);
  Object.assign(s.gates[2], { shape: { type: "range", min: 3, max: 9 } });
  assert.notEqual(sourceForFit(s, input)?.signature, initial.signature);
  s.gates[2].parent_id = "g2";
  assert.equal(sourceForFit(s, input), undefined);
  const t = make();
  t.compensated = true;
  t.compensation_state = {
    channels: [0, 1],
    method: "compensation",
    matrix: [
      [1, 0],
      [0, 1],
    ],
    weights: null,
  };
  const a = sourceForFit(t, input)!;
  t.compensation_state.matrix[0][1] = 0.02;
  assert.notEqual(sourceForFit(t, input)?.signature, a.signature);
  t.unavailable_channels = { 1: "Missing" };
  assert.equal(sourceForFit(t, input), undefined);
});
test("Target fit settings use an exact marker and a unique gate path, never a gate ID or index", () => {
  const s = make(),
    t = make("s2");
  t.channels.reverse();
  t.gates[0].id = "root";
  t.gates[1].parent_id = "root";
  t.gates[1].id = "match";
  t.gates[2].name = "Keep";
  assert.deepEqual(mapFit(input, s, t), {
    input: { ...input, sample_id: "s2", gate_id: "match", channel: 0 },
  });
  t.gates[2].parent_id = "root";
  assert.deepEqual(mapFit(input, s, t), { reason: "population" });
  t.channels[0].label = "B";
  assert.deepEqual(mapFit(input, s, t), { reason: "channel" });
  t.channels[0].label = "A";
  t.channels.push(t.channels[0]);
  assert.deepEqual(mapFit(input, s, t), { reason: "channel" });
});
test("Reject stale and inconsistent replies before adding any metrics", () => {
  assert.equal(checkedFit(input, result, source), result);
  for (const patch of [
    { sample_id: "s2" },
    { gate_id: null },
    { included: 3 },
    { selected_events: 4 },
    { bins: 3 },
    { counts: [3, 2] },
    { x: [1, NaN] },
    { channel: 0 },
    { kind: "djf" },
    { result: null },
  ]) {
    assert.throws(() => checkedFit(input, { ...result, ...patch } as FitResult, source));
  }
});

test("Reject stale synchronous S components, inconsistent observed tails and out-of-bounds peaks", () => {
  const q: FitInput = {
    ...input, kind: "djf", s_shape: "polynomial", synchronous_s: true,
    tail_sd: 2, g1_min: 2.5, g2_max: 7.5,
  };
  const reply: FitResult = {
    ...result, kind: "djf",
    result: { converged: true, s_shape: "polynomial", synchronous_s: true, tail_sd: 2,
      sync_s_curve: [0.2, 0.1], sub_g1_count: 1, super_g2_count: 0 },
    metrics: { freq_s: 25, freq_sync_s: 7.5, sync_s_mean: 5, sync_s_sd: 0.3,
      g1_mean: 3, g2_mean: 7, g1_sd: 0.5, g2_sd: 0.5, sub_g1_limit: 2, super_g2_limit: 8,
      freq_sub_g1: 25, freq_super_g2: 0 },
  };
  assert.equal(checkedFit(q, reply, source), reply);
  for (const patch of [
    { synchronous_s: false }, { tail_sd: 2.5 }, { s_shape: "rectangle" }, { sub_g1_count: 2 },
    { sync_s_curve: [0] }, { sync_s_curve: [0.1, NaN] }, { super_g2_count: null },
  ]) {
    assert.throws(() => checkedFit(q, { ...reply, result: { ...reply.result, ...patch } }, source));
  }
  for (const [key, n] of Object.entries({
    g1_mean: 2.25, g2_mean: 8, freq_sub_g1: 20, freq_super_g2: null,
    freq_sync_s: 28, freq_s: NaN, sync_s_sd: -1, super_g2_limit: 9,
  })) assert.throws(() => checkedFit(q, { ...reply, metrics: { ...reply.metrics, [key]: n } }, source));
});


test("Only an accepted result consumes an id and reapplying keeps the edited record's links", () => {
  let serial = 0;
  const next = () => String(++serial);
  const first = acceptedFit(make(), input, result, undefined, next);
  assert.ok(first.linkId);
  const custom = { ...first, name: "Test alias", groupId: "linked-group" };
  const nextInput = { ...input, g1_cv: 5 };
  const second = acceptedFit(make(), nextInput, result, custom, next);
  assert.equal(second.id, first.id);
  assert.equal(second.linkId, first.linkId);
  assert.equal(second.groupId, "linked-group");
  assert.equal(second.name, custom.name);
  assert.equal(second.input.g1_cv, 5);
  assert.equal(first.input.g1_cv, 4);
  assert.equal(serial, 1);
});

test("Population, model, sample and channel changes cannot overwrite the previous accepted fit", () => {
  const fail = () => assert.fail("unexpected id");
  for (const change of [{ sample_id: "s2" }, { gate_id: "g3" }, { kind: "djf" as const }, { channel: 0 }]) {
    const next = { ...input, ...change };
    assert.notEqual(fitKey(input), fitKey(next));
    assert.throws(() => acceptedFit(make(next.sample_id), next, result, row, fail), /Invalid analysis/);
  }
  const division: FitInput = { ...input, kind: "proliferation" };
  assert.equal(fitKey(division), fitKey({ ...division, model: "standard" }));
  assert.notEqual(fitKey(division), fitKey({ ...division, model: "floating" }));
});

test("Rejected previews and mismatched source data cannot replace or allocate records", () => {
  let serial = 0;
  const next = () => String(++serial);
  for (const status of ["invalid_fit", "not_converged"] as const) {
    assert.throws(() => acceptedFit(make(), input, { ...result, status }, row, next), /did not converge/);
    assert.throws(() => acceptedFit(make(), input, { ...result, status }, undefined, next), /did not converge/);
  }
  const different = make();
  different.gates[1].count = 3;
  assert.throws(() => acceptedFit(different, input, result, undefined, next), /does not match/);
  assert.throws(() => acceptedFit(undefined, input, result, undefined, next), /Invalid analysis/);
  assert.equal(serial, 0);
});
