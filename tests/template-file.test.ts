import assert from "node:assert/strict";
import test from "node:test";
import {
  parseTemplate,
  selectedTemplate,
  maxTemplateBytes,
  parseTemplateFile,
  exportTemplateSet,
} from "../src/template-file.ts";
const valid = {
  format: "flowforge-analysis-template",
  version: 1,
  channels: ["A"],
  labels: ["FITC"],
  active_plot_id: "x",
  plots: [{ id: "x", name: "Plot 1" }],
  gates: [],
};
test("Template files are bounded, versioned and distinct from raw sessions", () => {
  assert.deepEqual(parseTemplate("\uFEFF" + JSON.stringify(valid)), valid);
  for (const patch of [
    { format: "project" },
    { version: 3 },
    { events: [1] },
    { session: {} },
    { channels: [] },
    { labels: ["B", "C"] },
    { plots: [] },
    { plots: [...valid.plots, ...valid.plots] },
    { active_plot_id: "z" },
    { gates: [null] },
  ])
    assert.throws(() => parseTemplate(JSON.stringify({ ...valid, ...patch })));
  assert.throws(() => parseTemplate("图".repeat(Math.ceil(maxTemplateBytes / 3))), /1.9 MB/);
});

test("Gains are positive per-channel factors in v2 only", () => {
  const v2 = { ...valid, version: 2, post_gain: [1.375] };
  assert.deepEqual(parseTemplate(JSON.stringify(v2)), v2);
  assert.throws(() => parseTemplate(JSON.stringify({ ...valid, version: 2 })));
  assert.throws(() => parseTemplate(JSON.stringify({ ...valid, post_gain: [1.375] })));
  for (const post_gain of [null, 2, [], [0], [-1], [1], ["1.5"], [2, 1]]) {
    assert.throws(() => parseTemplate(JSON.stringify({ ...v2, post_gain })));
  }
  assert.throws(() =>
    parseTemplate(
      JSON.stringify({
        ...v2,
        labels: ["a", "b"],
        channels: ["FL", "FL"],
        post_gain: [1, 2],
      }),
    ),
  );
});

test("Multi-sample analysis templates default to their first sample, never merge their gains", async () => {
  const a = parseTemplate(JSON.stringify({ ...valid, version: 2, post_gain: [1.25] }));
  const b = parseTemplate(JSON.stringify(valid));
  const raw = await exportTemplateSet(["private-A", "private-B"], async (id) => (id === "private-A" ? a : b));
  assert.doesNotMatch(raw, /private-/);
  assert.deepEqual(parseTemplate(raw), a);
  assert.deepEqual(parseTemplateFile(raw), [a, b]);
  for (const patch of [
    { version: 2 },
    { events: [] },
    { samples: [] },
    { samples: [a, { ...b, post_gain: [2] }] },
  ]) {
    assert.throws(() => parseTemplateFile(JSON.stringify({ ...JSON.parse(raw), ...patch })));
  }
  await assert.rejects(() => exportTemplateSet(["a", "a"], async () => b));
  await assert.rejects(
    () =>
      exportTemplateSet(["a", "b"], async () => ({
        ...b,
        labels: ["数据".repeat(180_000)],
      })),
    /1.9 MB/,
  );
});

test("Version 3 sends just the selected working keywords and preserves v1 or v2 when none are selected", async () => {
  const fields = { Lot: "A", Batch: "研究", Private: "secret" };
  for (const base of [valid, { ...valid, version: 2, post_gain: [1.25] }]) {
    const entry = { ...base, version: 3, keywords: fields };
    const decoded = parseTemplate(JSON.stringify(entry));
    assert.deepEqual(decoded, entry);
    assert.deepEqual(selectedTemplate(decoded, []), base);
    assert.deepEqual(selectedTemplate(decoded, ["Batch"]), { ...entry, keywords: { Batch: "研究" } });
    assert.throws(() => selectedTemplate(decoded, ["absent"]));
    assert.throws(() => selectedTemplate(decoded, ["Lot", "Lot"]));
    assert.deepEqual(decoded, entry);
  }
  const from = parseTemplate(JSON.stringify({ ...valid, version: 3, keywords: fields }));
  const set = await exportTemplateSet(["p", "q"], async (id) =>
    selectedTemplate(from, id === "p" ? ["Batch"] : []),
  );
  assert.doesNotMatch(set, /Private|secret/);
  assert.deepEqual(parseTemplateFile(set), [selectedTemplate(from, ["Batch"]), valid]);
});

test("Reject private notes, old-version keywords, invalid fields and corrupt gains in keyword templates", () => {
  const good = { ...valid, version: 3, keywords: { a: "" } };
  for (const patch of [
    { version: 2, post_gain: [1.5] },
    { version: 1 },
    { note: "PRIVATE" },
    { post_gain: [0] },
    { post_gain: [1] },
    { post_gain: null },
    ...[
      null,
      {},
      [],
      { a: 123 },
      { a: "", A: "" },
      { $PAR: "A" },
      { "#NC": "C" },
      { "#$PAR": "C" },
      { constructor: "x" },
      { FlowForgeName: "a" },
      { "a ": "x" },
      { a: "x\0y" },
      { a: "x".repeat(1025) },
      { ["🧪".repeat(41)]: "1" },
      Object.fromEntries(Array.from({ length: 129 }, (_, i) => ["k" + i, ""])),
    ].map((keywords) => ({ keywords })),
  ])
    assert.throws(() => parseTemplate(JSON.stringify({ ...good, ...patch })));
  assert.throws(() => selectedTemplate(parseTemplate(JSON.stringify(valid)), ["Private"]));
});


test("Round-trip non-reserved @ and # fields in keyword templates", () => {
  const value = { ...valid, version: 3, keywords: { "#Key": "C", "@Group": "X" } };
  assert.deepEqual(parseTemplate(JSON.stringify(value)), value);
});
