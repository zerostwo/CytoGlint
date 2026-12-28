import test from "node:test";
import assert from "node:assert/strict";
import {
  bounds,
  contains,
  workingColumns,
  statisticColumns,
  statisticValue,
  copyCells,
  pasteCells,
  readCells,
  type Grid,
} from "../src/keyword-grid.ts";
import { maxKeys } from "../src/sample-annotations.ts";

const range = (row: number, col: number, row2 = row, col2 = col) =>
  bounds({ row, col }, { row: row2, col: col2 });
const binding = { uid: "plot", column: "median", table: "table" };
function fixture(): Grid {
  return {
    ids: ["s1", "s2", "s3"],
    columns: ["Group", "Lot", "Tag"],
    draft: new Map([
      ["s1", { note: "one", keywords: { Group: "=1+1", Lot: "A\tB", Tag: "1" } }],
      ["s2", { note: "two", keywords: { Group: "N", Lot: "B", Tag: "2" }, statistics: { Median: binding } }],
      ["s3", { note: "three", keywords: { Group: "K", Lot: "C", Tag: "3" } }],
    ]),
  };
}
test("reverse drag, spreadsheet-safe copy, exact same-column repeat with notes and statistics intact", () => {
  const grid = fixture();
  assert.deepEqual(workingColumns(grid.ids, grid.draft), grid.columns);
  const selection = range(0, 1, 0, 0);
  assert(contains(selection, { row: 0, col: 0 }));
  assert(!contains(selection, { row: 1, col: 0 }));
  const copy = copyCells(grid, selection);
  assert.equal(copy.text, "'=1+1\tA B");
  const { next } = pasteCells(grid, range(2, 1, 1, 0), readCells(copy.text, copy));
  assert.equal(next.get("s2")?.note, "two");
  assert.deepEqual(next.get("s2")?.statistics, { Median: binding });
  assert.deepEqual(next.get("s2")?.keywords, { Group: "=1+1", Lot: "A\tB", Tag: "2" });
  assert.equal(next.get("s3")?.keywords.Tag, "3");
  assert.equal(grid.draft.get("s2")?.keywords.Group, "N");
});
test("external TSV fills from one anchor, accepts blanks and keeps the sample order explicit", () => {
  const grid = fixture();
  grid.ids.reverse();
  const { next, box } = pasteCells(grid, range(0, 1), readCells("A\t1\r\nB\t\r\n"));
  assert.deepEqual(box, range(0, 1, 1, 2));
  assert.deepEqual(next.get("s3")?.keywords, { Group: "K", Lot: "A", Tag: "1" });
  assert.equal(next.get("s2")?.keywords.Tag, "");
});
test("reject wrong columns, inconsistent dimensions, invalid text, missing samples, and overflow atomically", () => {
  const grid = fixture(),
    before = structuredClone(grid);
  assert.throws(() => pasteCells(grid, range(1, 1), copyCells(grid, range(0, 0))), /columns/);
  for (const bad of ["A\tB\nX", "A\tB\tC\tD", "x\nx\nx\nx", "A\n" + "B".repeat(1025), "A\nx\0"])
    assert.throws(() => pasteCells(grid, range(0, 0), readCells(bad)));
  assert.throws(() => pasteCells(grid, range(1, 1, 1, 2), readCells("x")), /size/);
  assert.throws(
    () => pasteCells({ ...grid, ids: ["s1", "missing"] }, range(0, 1), readCells("x\ny")),
    /scope/,
  );
  assert.deepEqual(grid, before);
});
test("never replace same-name statistics, shadow differently cased keywords or exceed the joint limit", () => {
  const grid = fixture();
  grid.columns = ["Median"];
  assert.throws(() => pasteCells(grid, range(0, 0, 2, 0), readCells("x")), /conflict/);
  grid.columns = ["MEDIAN"];
  assert.throws(() => pasteCells(grid, range(1, 0), readCells("x")), /conflict/);
  grid.columns = ["tAg"];
  assert.throws(() => pasteCells(grid, range(1, 0), readCells("x")), /conflict/);
  grid.columns = ["New"];
  const notes = grid.draft.get("s2")!;
  notes.keywords = Object.fromEntries(Array.from({ length: maxKeys - 1 }, (_, i) => ["k" + i, ""]));
  assert.throws(() => pasteCells(grid, range(1, 0), readCells("x")), /limit/);
  assert.deepEqual(notes.statistics, { Median: binding });
  assert.equal(notes.keywords.New, undefined);
});

test("statistical columns keep numbers precise and unavailable values blank when copied", () => {
  const grid = fixture();
  grid.draft.get("s1")!.statistics = { Median: binding };
  const values = new Map([
    ["s1", { Median: "0" }],
    ["s2", { Median: "-0.012345678901234" }],
    ["s3", { Median: "97" }], // no binding on this row
  ]);
  const stats = { start: grid.columns.length, values, pending: false };
  grid.statistics = stats;
  const linked = statisticColumns(grid.ids, grid.draft);
  assert.deepEqual(linked, ["Median"]);
  grid.columns.push(...linked);
  const copy = copyCells(grid, range(2, 3, 0, 2));
  assert.equal(copy.text, "1\t0\r\n2\t-0.012345678901234\r\n3\t");
  assert.equal(statisticValue(grid.draft, stats, "s3", "Median"), null);
  stats.pending = true;
  assert.equal(statisticValue(grid.draft, stats, "s2", "Median"), null);
  stats.pending = false;
  values.delete("s2");
  assert.equal(statisticValue(grid.draft, stats, "s2", "Median"), null);
});

test("same-name keywords in different samples never merge working and statistical columns", () => {
  const grid = fixture();
  grid.draft.get("s1")!.keywords.Median = "local";
  const values = new Map([["s2", { Median: "99" }]]);
  grid.columns = ["Median", "Median"];
  grid.statistics = { start: 1, values, pending: false };
  const original = structuredClone(grid.draft);
  assert.equal(copyCells(grid, range(0, 0, 1, 1)).text, "local\t\r\n\t99");
  const copy = copyCells(grid, range(1, 1));
  assert.throws(() => pasteCells(grid, range(0, 0), readCells("99", copy)), /statistic/);
  assert.throws(() => pasteCells(grid, range(0, 0), readCells("new\t99")), /statistic/);
  assert.throws(() => pasteCells(grid, range(0, 1), readCells("77")), /statistic/);
  assert.deepEqual(grid.draft, original);
  assert.equal(pasteCells(grid, range(0, 0), readCells("ok")).next.get("s1")!.keywords.Median, "ok");
});
