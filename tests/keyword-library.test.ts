import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addKeywords,
  decodeLibrary,
  defaultAlias,
  define,
  encodeLibrary,
  readAliases,
  sourceFields,
} from "../src/keyword-library.ts";
import { maxKeys, maxValue } from "../src/sample-annotations.ts";
import type { LocalNotes, Subject } from "../src/sample-details";

function sample(id: string, keywords: Record<string, string>): Subject {
  return { sample: { id, name: "Same label" } as Subject["sample"], record: { sample_id: id, keywords } };
}
const subjects = [sample("a", { $OP: "First", Device: "0" }), sample("b", { $op: "Second" })];
const draft = new Map<string, LocalNotes>([
  ["a", { note: "keep", keywords: { Note: "a" } }],
  [
    "b",
    { note: "", keywords: { Stage: "b" }, statistics: { Linked: { uid: "id", column: "col", table: "t" } } },
  ],
  ["c", { note: "untouched", keywords: {} }],
]);

test("library serializes explicit names and descriptions only", () => {
  const item = { ...define(" Batch ", " Study ", "@"), sample: "private", value: "private", extra: draft };
  const raw = encodeLibrary([item, define("批次", "", "#"), define("Day", "")]);
  assert.deepEqual(decodeLibrary(raw), [
    { name: "@Batch", description: "Study" },
    { name: "#批次", description: "" },
    { name: "Day", description: "" },
  ]);
  assert.doesNotMatch(raw, /private|sample|value|extra/);
  assert.deepEqual(decodeLibrary(null), []);
  assert.throws(() => encodeLibrary([item, define("@batch", "")]), /duplicate/);
});
test("invalid definitions and malformed libraries are rejected without falling back to an empty list", () => {
  for (const name of [
    "",
    "  ",
    "$CYT",
    "@",
    "#",
    "##test",
    "@@test",
    "#@test",
    "FLOWFORGE_STATE",
    "__proto__",
    "constructor",
    "a\0b",
    "A".repeat(81),
  ])
    assert.throws(() => define(name, ""), /name/);
  for (const prefix of ["#", "@", "$"]) assert.throws(() => define("@test", "", prefix), /name/);
  assert.throws(() => define("name", "x".repeat(maxValue + 1)), /value/);
  for (const raw of ["null", "{}", "[", "[null]", '[{"name":"n","description":0}]'])
    assert.throws(() => decodeLibrary(raw), /storage/);
});
test("reading uses case-insensitive source names and sample IDs, preserves notes, and leaves missing values blank", () => {
  const fields = sourceFields(subjects);
  assert.equal(fields.length, 2);
  const op = fields.find((f) => f.name === "$OP")!,
    device = fields.find((f) => f.name === "Device")!;
  assert.equal(defaultAlias(op.name), "FCS_OP");
  assert.equal(defaultAlias(device.name), "Device");
  const before = structuredClone(draft);
  const after = addKeywords(draft, subjects, [
    { name: "Operator", source: op },
    { name: "Device", source: device },
    { name: "Empty" },
  ]);
  assert.deepEqual(after.get("a"), {
    note: "keep",
    keywords: { Note: "a", Operator: "First", Device: "0", Empty: "" },
  });
  assert.deepEqual(after.get("b"), {
    ...draft.get("b"),
    keywords: { Stage: "b", Operator: "Second", Device: "", Empty: "" },
  });
  assert.equal(after.get("c"), draft.get("c"));
  assert.deepEqual(draft, before);
});
test("duplicate names across checked samples, aliases and linked fields abort the entire batch", () => {
  const before = structuredClone(draft);
  for (const name of ["stage", "linked", "DAY"]) {
    assert.throws(() => addKeywords(draft, subjects, [{ name: "Day" }, { name }]), /duplicate/);
  }
  assert.throws(() => addKeywords(draft, subjects, [{ name: "$OP" }]), /name/);
  assert.deepEqual(draft, before);
});
test("ambiguous and oversized source values, stale and empty selections are never applied", () => {
  const check = (s: Subject) => addKeywords(draft, [s], [{ name: "Field", source: sourceFields([s])[0] }]);
  assert.throws(() => check(sample("a", { Site: "X", SITE: "Y" })), /ambiguous/);
  assert.throws(() => check(sample("b", { Site: "\0" })), /value/);
  assert.throws(() => check(sample("b", { Site: "a".repeat(maxValue + 1) })), /value/);
  assert.throws(() => check({ ...subjects[0], record: subjects[1].record }), /scope/);
  assert.throws(() => check(sample("deleted", {})), /scope/);
  for (const rows of [[], [subjects[0], subjects[0]]])
    assert.throws(() => addKeywords(draft, rows, [{ name: "Field" }]), /scope/);
});
test("the per-sample limit includes linked statistics", () => {
  const fields = Array.from({ length: maxKeys - 2 }, (_, i) => ({ name: "Tag" + i }));
  const full = addKeywords(draft, subjects, fields);
  assert.throws(() => addKeywords(full, subjects, [{ name: "Another" }]), /full/);
  assert.equal(Object.hasOwn(full.get("a")!.keywords, "Another"), false);
});

test("successive library and direct additions stay in one draft and leave unselected rows alone", () => {
  const original = structuredClone(draft);
  const first = addKeywords(draft, subjects, [define("Day", "", "#")]);
  const next = addKeywords(first, subjects, [define("Batch", "Study", "@"), define("Run", "")]);
  for (const id of ["a", "b"])
    assert.deepEqual(next.get(id), {
      ...draft.get(id),
      keywords: { ...draft.get(id)!.keywords, "#Day": "", "@Batch": "", Run: "" },
    });
  assert.equal(next.get("c"), draft.get("c"));
  assert.throws(() => addKeywords(next, subjects, [{ name: "Extra" }, { name: "#day" }]), /duplicate/);
  assert.equal(Object.hasOwn(next.get("a")!.keywords, "Extra"), false);
  assert.deepEqual(draft, original);
});

test("read suggestions preserve existing working and linked fields, case, source suffixes and selected scope", () => {
  const sources = [sample("a", { Site: "A", "Site(1)": "B", $OP: "C", FCS_OP: "D", Linked: "E" }),
    sample("b", { SITE: "F" })];
  const local = structuredClone(draft);
  local.get("a")!.keywords = { sItE: "keep" };
  local.get("c")!.keywords = { "Site(2)": "outside" };
  const fields = sourceFields(sources);
  const aliases = readAliases(fields, local, sources);
  assert.equal(aliases.get("Site"), "Site(2)");
  assert.equal(aliases.get("Site(1)"), "Site(1)");
  assert.equal(aliases.get("$OP"), "FCS_OP(1)");
  assert.equal(aliases.get("FCS_OP"), "FCS_OP");
  assert.equal(aliases.get("Linked"), "Linked(1)");
  const additions = fields.map(source => ({ name: aliases.get(source.name)!, source }));
  const next = addKeywords(local, sources, additions);
  assert.equal(next.get("a")!.keywords.sItE, "keep");
  assert.equal(next.get("b")!.keywords["Site(2)"], "F");
  assert.equal(next.get("a")!.keywords["FCS_OP(1)"], "C");
  assert.deepEqual(next.get("b")!.statistics, local.get("b")!.statistics);
  assert.equal(next.get("c"), local.get("c"));
  assert.equal(readAliases(fields, next, sources).get("Site"), "Site(3)");
  assert.throws(() => addKeywords(local, sources, [...additions, {name:"site"}]), /duplicate/);
});
test("read suggestions keep an overlong collision visible for manual editing", () => {
  const name = "X".repeat(80);
  const local = new Map([["a", { note: "", keywords: { [name]: "keep" } }]]);
  const scope = [sample("a", { [name]: "source" })];
  const fields = sourceFields(scope);
  const alias = readAliases(fields, local, scope).get(name)!;
  assert.equal(alias, name);
  assert.throws(() => addKeywords(local, scope, [{ name: alias, source: fields[0] }]), /duplicate/);
});
