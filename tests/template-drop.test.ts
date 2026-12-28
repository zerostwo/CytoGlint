import assert from "node:assert/strict";
import test from "node:test";
import { applyAndSelect, matchesSwitchPreview, sampleDrop } from "../src/template-drop.ts";

const workspace = { active_id: "s1", samples: ["s1", "s2", "s3"].map((id) => ({ id })) };
const plain = { ctrlKey: false, metaKey: false, altKey: false };
test("plain drop requires the same local tree sample, an active source and a different loaded target", () => {
  assert.deepEqual(sampleDrop(workspace, "s2", undefined, plain, "s2"), { kind: "switch", id: "s2" });
  for (const [id, local] of [
    ["s1", "s1"],
    ["s2", undefined],
    ["s2", "s3"],
    ["foreign", "foreign"],
    ["", ""],
  ]) {
    assert.equal(sampleDrop(workspace, id!, undefined, plain, local), undefined);
  }
  assert.equal(sampleDrop({ ...workspace, active_id: null }, "s2", undefined, plain, "s2"), undefined);
});
test("Ctrl and Cmd add layers, Alt and unmodified multi-selection open the overlay editor", () => {
  const marked = JSON.stringify(["s3", "s2"]);
  for (const keys of [
    { ...plain, ctrlKey: true },
    { ...plain, metaKey: true },
    { ...plain, ctrlKey: true, altKey: true },
  ]) {
    assert.deepEqual(sampleDrop(workspace, "s2", undefined, keys, "s2"), { kind: "quick", ids: ["s2"] });
    assert.deepEqual(sampleDrop(workspace, "s2", marked, keys, "s2"), { kind: "quick", ids: ["s2", "s3"] });
  }
  assert.deepEqual(sampleDrop(workspace, "s2", undefined, { ...plain, altKey: true }, "s2"), {
    kind: "editor",
    ids: ["s2"],
  });
  assert.deepEqual(sampleDrop(workspace, "s2", marked, plain, "s2"), { kind: "editor", ids: ["s2", "s3"] });
});
test("unknown, partial, duplicate and malformed selections cannot fall back to an analysis replacement", () => {
  for (const payload of [
    "",
    "{",
    "null",
    "42",
    "[]",
    '["s2"]',
    '["s1","s3"]',
    '["s2","s2"]',
    '["s2","s9"]',
    '["s2",2]',
  ]) {
    assert.equal(sampleDrop(workspace, "s2", payload, plain, "s2"), undefined);
    assert.equal(sampleDrop(workspace, "s2", payload, { ...plain, ctrlKey: true }, "s2"), undefined);
  }
});
test("a replace preview must address exactly the dragged ID", () => {
  const plan = { source_id: "s1", mode: "replace" as const, targets: ["s2"] };
  const row = {
    sample_id: "s2",
    plots_before: 1,
    gates_before: 0,
    plots_after: 2,
    gates_after: 1,
    label_mismatches: [],
  };
  const preview = { mode: "replace" as const, targets: [row], plot_count: 2, gate_count: 1 };
  const source = { id: "s1", plots: [1, 2], gates: [1] };
  const target = { id: "s2", plots: [1], gates: [] };
  assert(matchesSwitchPreview(plan, preview, source, target));
  assert(!matchesSwitchPreview(plan, preview, source));
  assert(!matchesSwitchPreview(plan, preview, source, { ...target, plots: [] }));
  assert(!matchesSwitchPreview(plan, preview, source, { ...target, gates: [1] }));
  assert(!matchesSwitchPreview(plan, preview, { ...source, id: "s3" }, target));
  assert(!matchesSwitchPreview(plan, preview, { ...source, plots: [1] }, target));
  assert(!matchesSwitchPreview(plan, { ...preview, mode: "append" }, source, target));
  assert(!matchesSwitchPreview({ ...plan, targets: ["s2", "s3"] }, preview, source, target));
  for (const targets of [[], [row, row], [{ ...row, sample_id: "s3" }]])
    assert(!matchesSwitchPreview(plan, { ...preview, targets }, source, target));
});
test("select follows a successful apply and does not run if apply fails", async () => {
  const order: string[] = [];
  const select = async (id: string) => {
    order.push(id);
    return { active_id: id };
  };
  await assert.rejects(
    applyAndSelect(
      "s2",
      async () => {
        throw Error("incompatible");
      },
      select,
    ),
    /incompatible/,
  );
  assert.equal(order.length, 0);
  const next = await applyAndSelect(
    "s2",
    async () => {
      order.push("commit");
      return { active_id: "s1" };
    },
    select,
  );
  assert.deepEqual(order, ["commit", "s2"]);
  assert.deepEqual(next, { selected: true, view: { active_id: "s2" } });
});
test("select failure retains the committed template without replay or silent success", async () => {
  const updated = { active_id: "s1", revision: 2 };
  const failure = Error("Could not switch");
  const result = await applyAndSelect(
    "s2",
    async () => updated,
    async () => {
      throw failure;
    },
  );
  assert.deepEqual(result, { view: updated, selected: false, failure });
  assert.equal(
    (
      await applyAndSelect(
        "s2",
        async () => updated,
        async () => updated,
      )
    ).selected,
    false,
  );
});
