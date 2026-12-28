import test from "node:test";
import assert from "node:assert/strict";
import { auditColumns, defaultAuditColumns, type AuditRow } from "../src/file-audit.ts";
import { auditPages, auditSlice, auditWidths, editAuditPages } from "../src/audit-table.ts";
import { automaticLayout, parseReportTemplate, reportItem, sheetSize } from "../src/report-layout.ts";

function records(n: number): AuditRow[] {
  return Array.from({ length: n }, (_, i) => ({
    trailId: String(i + 1), time: "2026-12-01 10:20:11", user: "special-user",
    action: "example-action", comments: "机密备注\t".repeat(i % 5) + "\nprivate-comment",
    sampleIds: "123,456", computer: "private-host", version: "source-version", actionId: "87654",
  }));
}

test("audit pages preserve every row and selected field, in order, on both sheet sizes", () => {
  const rows = records(155);
  for (const landscape of [false, true]) {
    const pages = auditPages(rows, auditColumns, landscape);
    const sheet = sheetSize(landscape);
    assert.ok(pages.length > 2);
    assert.equal(new Set(pages.map(([r]) => r.id)).size, pages.length);
    let start = 0;
    for (const items of pages) {
      assert.equal(items.length, 1);
      const [item] = items;
      assert.equal(item.kind, "audit");
      assert.equal(item.start, start);
      assert.equal(item.ownerId, undefined);
      assert.deepEqual(item.columns, auditColumns);
      assert.ok(item.w + item.x <= sheet.w && item.h + item.y <= sheet.h);
      assert.ok(item.limit > 0);
      start += item.limit;
    }
    assert.equal(start, rows.length);
    assert.deepEqual(pages.flatMap(([item]) => auditSlice(item, rows)?.values ?? []), rows);
    assert.ok(auditPages(rows, ["trailId"], landscape).length < pages.length);
  }
  assert.ok(Math.abs(auditWidths(auditColumns).reduce((a, b) => a + b, 0) - 1) < 1e-10);
});

test("audit templates store only bindings and geometry, and reject sample, band or injected records", () => {
  const rows = records(2);
  const layout = automaticLayout([], 0, 1);
  layout.pages = auditPages(rows, defaultAuditColumns, false);
  const item = layout.pages[0][0];
  const raw = JSON.stringify(layout);
  assert.doesNotMatch(raw, /private-|机密|special-user|example-action|123,456|2026-12|source-version|87654/);
  assert.throws(() => parseReportTemplate(raw));
  const restored = parseReportTemplate(raw, "scope").pages[0][0];
  assert.notEqual(restored.id, item.id);
  assert.deepEqual({ ...restored, id: item.id }, item);
  for (const bad of [
    { ownerId: "sample" }, { text: "sign" }, { rows }, { comments: "injected" },
    { columns: [] }, { columns: ["signature"] }, { columns: ["time", "time"] },
    { columns: undefined }, { start: 9999 }, { limit: 0 },
  ]) {
    const doc = { ...layout, pages: [[{ ...item, ...bad }]] };
    assert.throws(() => parseReportTemplate(JSON.stringify(doc), "scope"));
  }
  const band = { ...layout, bands: { header: [item] } };
  assert.throws(() => parseReportTemplate(JSON.stringify(band), "scope"));
  const fresh = rows.map(row => ({ ...row, user: "new-user" }));
  assert.deepEqual(auditSlice(restored, fresh)?.values, fresh);
  assert.equal(auditSlice(item, rows.slice(0, 1)), undefined);
  assert.equal(auditSlice(item, undefined), undefined);
  assert.equal(auditSlice({ ...item, ownerId: "sample" }, rows), undefined);
});

test("a single edit inserts all pages and filtering a middle page reflows a continuous series", () => {
  const rows = records(130);
  const layout = automaticLayout([], 0, 1);
  const before = [reportItem("box")], after = [reportItem("line")];
  layout.pages = [before, after];
  const inserted = editAuditPages(layout, 0, rows, auditColumns);
  assert.ok(typeof inserted !== "string");
  assert.deepEqual(layout.pages, [before, after]);
  assert.equal(inserted.page, 1);
  assert.equal(inserted.doc.pages[1][0].id, inserted.id);
  const target = inserted.doc.pages[2][0];
  const edit = editAuditPages(inserted.doc, 2, rows, ["time"], target.id);
  assert.ok(typeof edit !== "string");
  const pages = edit.doc.pages;
  assert.ok(pages.length < inserted.doc.pages.length);
  assert.equal(pages[0], before);
  assert.equal(pages.at(-1), after);
  assert.deepEqual(pages.slice(1, -1).flatMap(([r]) => auditSlice(r, rows)?.values ?? []), rows);
  for (const [r] of pages.slice(1, -1)) assert.deepEqual(r.columns, ["time"]);
  const selected = pages[edit.page][0];
  assert.equal(selected.id, edit.id);
  assert.ok(selected.start <= target.start && selected.start + selected.limit > target.start);
  assert.deepEqual(target.columns, auditColumns);
});

test("filtering a customized audit page preserves other objects and geometry", () => {
  const rows = records(115);
  const layout = automaticLayout([], 0, 1);
  layout.pages = auditPages(rows, defaultAuditColumns, false);
  const frame = layout.pages[1][0], neighbor = reportItem("box");
  frame.x++;
  layout.pages[1].push(neighbor);
  const edit = editAuditPages(layout, 1, rows, ["user"], frame.id);
  assert.ok(typeof edit !== "string");
  assert.equal(edit.doc.pages.length, layout.pages.length);
  assert.equal(edit.doc.pages[0], layout.pages[0]);
  assert.deepEqual(edit.doc.pages[1], [{ ...frame, columns: ["user"] }, neighbor]);
});

test("empty data, missing selections and page limits fail without partial edits or empty extra pages", () => {
  const rows = records(1);
  const layout = { ...automaticLayout([], 0, 1), pages: [[]] };
  const one = editAuditPages(layout, 0, rows, defaultAuditColumns);
  assert.ok(typeof one !== "string");
  assert.equal(one.doc.pages.length, 1);
  assert.equal(one.page, 0);
  assert.equal(editAuditPages(layout, 0, [], defaultAuditColumns), "missing");
  assert.equal(editAuditPages(layout, 0, rows, []), "missing");
  assert.equal(editAuditPages(layout, 0, rows, defaultAuditColumns, "missing"), "missing");
  const huge = records(201).map(row => ({ ...row, comments: "x\n".repeat(110) }));
  assert.equal(editAuditPages(layout, 0, huge, defaultAuditColumns), "pages");
  assert.deepEqual(layout.pages, [[]]);
});
