import test from "node:test";
import assert from "node:assert/strict";
import { alignBand, dragBand, orderBand, removeBandObjects } from "../src/report-band-objects.ts";
import {
  automaticLayout, bandRows, constrainBand, parseReportTemplate, reportItem, rotateLayout,
  setBandRows, sheetSize, type ReportItem,
} from "../src/report-layout.ts";

const rect = ({ x, y, w, h }: ReportItem) => [x, y, w, h];
const doc = automaticLayout([], 0, 1);
const [base] = bandRows(doc, "footer");
const a = reportItem("text", { text: "{sample}", x: 22, y: 7, w: 150, h: 16, italic: true });
const b = reportItem("box", { x: 260, y: 3, w: 200, h: 22, lineStyle: "dotted" });
const c = reportItem("line", { x: 565, y: 9, w: 140, h: 10, stroke: 2 });
const rows = [base, a, b, c];
const pair = [b.id, a.id];

test("band alignment keeps the first selection, live fields and other rows untouched", () => {
  const expected = {
    top: [22, 3, 150, 16], left: [260, 7, 150, 16],
    bottom: [22, 9, 150, 16], right: [310, 7, 150, 16],
    size: [22, 6, 200, 22], width: [22, 7, 200, 16], height: [22, 6, 150, 22],
  };
  for (const op of Object.keys(expected) as (keyof typeof expected)[]) {
    const next = alignBand(rows, pair, false, op);
    assert.deepEqual(rect(next[1]), expected[op]);
    assert.equal(next[1].text, "{sample}");
    assert.equal(next[1].italic, true);
    assert.equal(next[0], base);
    assert.equal(next[2], b);
    assert.equal(next[3], c);
    assert.equal(alignBand(next, pair, false, op), next);
  }
  assert.equal(alignBand(rows, [a.id], false, "size"), rows);
  assert.equal(alignBand(rows, ["missing", a.id], false, "size"), rows);
  assert.deepEqual(rect(a), [22, 7, 150, 16]);
});

test("group moves use one offset in either orientation and skip clamped history steps", () => {
  for (const landscape of [false, true]) {
    const width = sheetSize(landscape).w - 48;
    const moved = dragBand(rows, pair, landscape, 2000, 99);
    assert.deepEqual(rect(moved[2]), [width - 200, 6, 200, 22]);
    assert.equal(moved[1].x - moved[2].x, a.x - b.x);
    assert.equal(moved[1].y - moved[2].y, a.y - b.y);
    assert.equal(moved[0], base);
    assert.equal(moved[3], c);
    assert.equal(dragBand(moved, pair, landscape, 1, 1), moved);
    const origin = dragBand(moved, pair, landscape, -2000, -99);
    assert.deepEqual(rect(origin[1]), [0, 4, 150, 16]);
    assert.deepEqual(rect(origin[2]), [238, 0, 200, 22]);
    assert.equal(dragBand(rows, [a.id, "missing"], landscape, 1, 1), rows);
    assert.equal(dragBand(rows, pair, landscape, 0.2, -0.2), rows);
  }
});

test("all eight band handles preserve opposing edges and stay inside the band", () => {
  for (const edge of ["nw", "n", "ne", "w", "e", "sw", "s", "se"]) {
    for (const landscape of [false, true]) {
      for (const step of [-4000, -5.5, 3.3, 4000]) {
        const next = dragBand(rows, pair, landscape, step, step, edge);
        for (const i of [1, 2]) {
          const item = next[i], original = rows[i];
          assert.deepEqual(constrainBand(item, landscape), item);
          if (!edge.includes("w")) assert.equal(item.x, original.x);
          if (!edge.includes("e")) assert.equal(item.x + item.w, original.x + original.w);
          if (!edge.includes("n")) assert.equal(item.y, original.y);
          if (!edge.includes("s")) assert.equal(item.y + item.h, original.y + original.h);
        }
        assert.equal(next[0], base);
        assert.equal(next[3], c);
      }
    }
  }
  const smallest = dragBand(rows, [a.id], false, 4000, 4000, "nw");
  assert.deepEqual(rect(smallest[1]), [164, 15, 8, 8]);
  assert.equal(dragBand(smallest, [a.id], false, 1, 1, "nw"), smallest);
});

test("ordering never detaches the bound title and preserves intra-group order", () => {
  const ids = [c.id, a.id];
  const front = orderBand(rows, ids, "front");
  const back = orderBand(rows, ids, "back");
  assert.deepEqual(front, [base, b, a, c]);
  assert.deepEqual(back, [base, a, c, b]);
  assert.deepEqual(orderBand(rows, ids, "forward"), front);
  assert.deepEqual(orderBand(rows, ids, "backward"), back);
  assert.equal(orderBand(front, ids, "forward"), front);
  assert.equal(orderBand(back, ids, "backward"), back);
  assert.equal(orderBand(rows, [base.id, a.id], "front"), rows);
  assert.deepEqual(rows, [base, a, b, c]);
});

test("sample and scope readers round-trip edited bands with live page and sample fields", () => {
  const first = setBandRows(doc, "footer", rows);
  const edited = orderBand(alignBand(rows, pair, false, "top"), pair, "front");
  const next = setBandRows(first, "footer", edited);
  assert.equal(first.header, next.header);
  assert.equal(first.pages, next.pages);
  assert.equal(next.footer, base.text);
  assert.equal(next.bands!.footer![0].text, "");
  for (const layout of [next, rotateLayout(next)]) {
    for (const mode of ["sample", "scope"] as const) {
      const reloaded = parseReportTemplate(JSON.stringify(layout), mode);
      const result = bandRows(reloaded, "footer");
      assert.deepEqual(result.map(row => row.kind), ["text", "line", "text", "box"]);
      assert.deepEqual(result.map(row => row.text), [base.text, "", "{sample}", ""]);
      assert.deepEqual(result.map(rect), bandRows(layout, "footer").map(rect));
      assert.equal(result[2].italic, true);
      assert.equal(result[3].lineStyle, "dotted");
    }
  }
  const cleared = removeBandObjects(edited, [base.id, a.id, c.id]);
  assert.deepEqual(cleared, [{ ...base, text: "" }, b]);
  assert.equal(removeBandObjects(cleared, [base.id]), cleared);
  const reloaded = parseReportTemplate(JSON.stringify(setBandRows(next, "footer", cleared)));
  assert.equal(reloaded.footer, "");
  assert.equal(reloaded.bands!.footer![1].kind, "box");
  assert.equal(bandRows(first, "footer")[1].text, "{sample}");
});
