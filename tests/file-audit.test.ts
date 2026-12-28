import assert from "node:assert/strict";
import { test } from "node:test";
import {
  auditColumns, auditCsv, auditLabel, auditResults, defaultAuditColumns, parseAudit, readAuditColumns,
  type AuditRow,
} from "../src/file-audit.ts";

const source = "a".repeat(64), sha = "b".repeat(64);
const row: AuditRow = {
  trailId: "9223372036854775807", time: "2024-02-29 09:00:00", computer: "Test-PC", version: "1.2.3",
  user: "Alex", actionId: "10", action: "Edit plot", comments: 'Test "A",\nNotes', sampleIds: "0007,123",
};
const second: AuditRow = { ...row, user: "Chen", actionId: "2", action: "Save", sampleIds: "" };
const newer: AuditRow = { ...row, trailId: "9007199254740993", time: "2024-03-01 11:15:30", user: "" };
const parse = (rows: unknown) => parseAudit({ source, sha, rows }, source, sha);

test("NCF file audit preserves source time, 64-bit IDs, repeated actions and source order", () => {
  const input = [row, second, second, newer];
  const parsed = parse(input);
  assert.deepEqual(parsed, input);
  assert.notEqual(parsed, input);
  assert.equal(parsed[0].time, "2024-02-29 09:00:00");
  assert.equal(parsed[0].trailId, "9223372036854775807");
  assert.equal(parsed[0].sampleIds, "0007,123");
  assert.deepEqual(parse([]), []);
});

test("NCF audit rejects foreign revisions, unknown fields, incomplete and malformed rows", () => {
  const packet = { source, sha, rows: [row] };
  assert.throws(() => parseAudit(packet, sha, sha));
  assert.throws(() => parseAudit(packet, source, source));
  assert.throws(() => parseAudit({}, source, sha));
  assert.throws(() => parseAudit(null, source, sha));
  assert.throws(() => parse("[]"));
  assert.throws(() => parse([row, null]));
  assert.throws(() => parse([row, { ...row, category: "" }]));
  assert.throws(() => parse(Array(2)));
  for (const col of auditColumns) {
    const missing: Partial<AuditRow> = { ...row };
    delete missing[col];
    assert.throws(() => parse([row, missing]));
    assert.throws(() => parse([row, { ...row, [col]: 0 }]));
  }
  for (const invalid of [
    { trailId: "9223372036854775808" }, { actionId: "1.0" }, { actionId: "02" },
    { time: "2024-02-29 28:45:00" }, { time: "2024-02-29T09:00:00Z" }, { action: " " },
    { sampleIds: "7,,17" }, { sampleIds: "7, 8" }, { user: "x\0y" }, { comments: "x".repeat(4097) },
  ]) assert.throws(() => parse([row, { ...row, ...invalid }]));
});

test("NCF audit enforces row and Unicode field limits without cutting a record", () => {
  const astral = "🌿".repeat(256);
  assert.equal(parse([{ ...row, user: astral }])[0].user, astral);
  assert.throws(() => parse([{ ...row, user: astral + "x" }]));
  assert.equal(parse(Array(10_000).fill(row)).length, 10_000);
  assert.throws(() => parse(Array(10_001).fill(row)));
});

test("File audit column selections reject unknown, empty, duplicate and mixed lists", () => {
  for (const invalid of [null, {}, [], "time", ["time", "time"], ["user", "group"], ["time", false], ["toString"], Array(3)])
    assert.equal(readAuditColumns(invalid), undefined);
  assert.deepEqual(readAuditColumns(["sampleIds", "time"]), ["sampleIds", "time"]);
  assert.deepEqual(readAuditColumns(auditColumns), auditColumns);
  assert.deepEqual(readAuditColumns(defaultAuditColumns), defaultAuditColumns);
  assert.notEqual(readAuditColumns(defaultAuditColumns), defaultAuditColumns);
  for (const zh of [true, false]) assert.equal(new Set(auditColumns.map(col => auditLabel(col, zh))).size, 9);
});

test("File audit combines exact user and action filters with keyword search and stable sorting", () => {
  const data = [row, second, newer];
  const newest = { column: "time", descending: true } as const;
  assert.deepEqual(auditResults(data, { search: "" }, newest), [newer, row, second]);
  assert.deepEqual(auditResults(data, { search: "test-pC", user: "Alex", action: "Edit plot" }, newest), [row]);
  assert.deepEqual(auditResults(data, { search: "NOTES", user: "" }, newest), [newer]);
  assert.deepEqual(auditResults(data, { search: "  ", user: "Chen", action: "Edit plot" }, newest), []);
  assert.deepEqual(auditResults(data, { search: "" }, { column: "actionId", descending: false }), [second, row, newer]);
  assert.deepEqual(data, [row, second, newer]);
});

test("File audit CSV contains only matching rows and visible columns, preserving quotes and newlines", () => {
  const rows = auditResults([row, second], { search: "", user: "Alex" }, { column: "time", descending: true });
  assert.equal(auditCsv(rows, ["comments", "sampleIds"], false),
    '\uFEFF"Comments","Sample IDs"\r\n"Test ""A"",\nNotes","0007,123"\r\n');
  assert.equal(auditCsv(rows, ["time", "trailId"], true),
    '\uFEFF"时间","记录 ID"\r\n"2024-02-29 09:00:00","9223372036854775807"\r\n');
});

test("File audit CSV neutralizes formulas without changing source data", () => {
  for (const unsafe of ["=1+1", " -2", "+3", "@name", "\r\n\t=1", "\u200B@name", "＋1", "＝4"]) {
    const data = [{ ...row, comments: unsafe }];
    assert.equal(auditCsv(data, ["comments"], false), "\uFEFF\"Comments\"\r\n\"'" + unsafe + "\"\r\n");
    assert.equal(data[0].comments, unsafe);
  }
});
