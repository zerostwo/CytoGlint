import test from "node:test";
import assert from "node:assert/strict";
import { reportItem, reportFormat, type ReportLayout } from "../src/report-layout.ts";
import {
  alignObjects,
  moveObjects,
  pictureFrame,
  editObjects,
  orderObjects,
  pasteObjects,
  pastePreview,
  nextPastePoint,
  pickedObjects,
  reportMenuAnchor,
  resizeObject,
  reportSnapOffset,
  resizeObjects,
  selectObjects,
} from "../src/report-objects.ts";

function example() {
  const a = reportItem("plot", { ownerId: "tube1", text: '["tube1","p2"]', x: 55, y: 78, w: 100, h: 90 });
  const b = reportItem("plot", {
    ownerId: "tube2",
    text: '["tube2","p7"]',
    x: 130,
    y: 230,
    w: 220,
    h: 171,
  });
  const t = reportItem("table", { ownerId: "tube1", columns: ["count"], gateRows: ["g7"] });
  const f = reportItem("text", { ownerId: "tube2", text: "{sample}" });
  const layout: ReportLayout = {
    format: reportFormat,
    landscape: false,
    header: "H",
    footer: "F",
    pages: [[a, t], [], [f, b]],
  };
  return { layout, a, b, t, f, selection: [b.id, a.id] };
}

test("select all and similar retain the initial reference across pages, regardless of z order", () => {
  const { layout, a, b, t, f, selection } = example();
  assert.deepEqual(selectObjects(layout), [a.id, t.id, f.id, b.id]);
  assert.deepEqual(selectObjects(layout, b), [b.id, a.id, t.id, f.id]);
  assert.deepEqual(selectObjects(layout, b, true), selection);
  const sized = alignObjects(layout, selection, "size");
  assert.equal(sized.pages[0][0].w, b.w);
  assert.equal(sized.pages[0][0].h, b.h);
  assert.equal(sized.pages[2][1], b);
  const left = alignObjects(layout, selection, "left");
  assert.equal(left.pages[0][0].x, b.x);
  assert.equal(left.pages[2][1], b);
  assert.deepEqual(orderObjects(layout, selection, "front").pages, [[t, a], [], [f, b]]);
  assert.deepEqual(orderObjects(layout, selection, "back").pages, [[a, t], [], [b, f]]);
  assert.deepEqual(editObjects(layout, selection, () => null).pages, [[t], [], [f]]);
  assert.deepEqual(layout.pages, [[a, t], [], [f, b]]);
});

test("the keyboard menu anchors to the earliest selection on the visible page, even after reordering", () => {
  const { layout, a, b, t } = example();
  const ids = [b.id, t.id, a.id];
  assert.equal(reportMenuAnchor(layout.pages[0], ids), t);
  assert.equal(reportMenuAnchor(layout.pages[1], ids), undefined);
  assert.equal(reportMenuAnchor(layout.pages[2], ids), b);
  assert.equal(reportMenuAnchor(layout.pages[0], [b.id]), undefined);
  assert.equal(reportMenuAnchor(layout.pages[0], []), undefined);
  const reordered = orderObjects(layout, [a.id], "forward");
  assert.equal(reportMenuAnchor(reordered.pages[0], ids), t);
  assert.equal(pickedObjects(reordered, ids).first, b.id);
  assert.equal(alignObjects(reordered, ids, "size").pages[0][0].w, b.w);
  assert.deepEqual(ids, [b.id, t.id, a.id]);
});

test("one-step ordering moves each selected block within its own sheet and preserves empty sheets", () => {
  const { layout, a, b, t, f, selection } = example();
  const forward = orderObjects(layout, selection, "forward");
  assert.deepEqual(forward.pages, [[t, a], [], [f, b]]);
  const backward = orderObjects(layout, selection, "backward");
  assert.deepEqual(backward.pages, [[a, t], [], [b, f]]);
  assert.deepEqual(layout.pages, [[a, t], [], [f, b]]);
  assert.equal(pickedObjects(backward, selection).first, b.id);
});

test("cross-sheet paste preserves page gaps, first selection, order and exact tube bindings", () => {
  const { layout, a, b, t } = example();
  const before = structuredClone(layout);
  const clip = pickedObjects(layout, [b.id, t.id, a.id]);
  const result = pasteObjects(layout, clip, 2, { x: 110, y: 190 })!;
  assert.equal(result.layout.pages.length, 5);
  const [clone, table] = result.layout.pages[2].slice(-2);
  const last = result.layout.pages[4][0];
  assert.equal(result.selected[0], last.id);
  assert.deepEqual(result.layout.pages[3], []);
  for (const [old, row] of [
    [a, clone],
    [b, last],
    [t, table],
  ]) {
    assert.notEqual(old.id, row.id);
    assert.deepEqual({ ...row, id: old.id, x: old.x, y: old.y }, old);
    assert.equal(row.x - old.x, 110 - 26);
    assert.equal(row.y - old.y, 190 - 60);
  }
  assert.deepEqual(layout, before);
  assert.equal(new Set(result.layout.pages.flat().map((r) => r.id)).size, 7);
});

test("the paste outline matches the destination including constraints from hidden pages", () => {
  const { layout, selection } = example();
  const from = pickedObjects(layout, selection);
  const before = structuredClone(from);
  for (const landscape of [false, true]) {
    for (const at of [{ x: 212, y: 180 }, { x: 3, y: 12 }, { x: 1010, y: 1000 }]) {
      const ghosts = pastePreview(from, at, landscape);
      const pasted = pasteObjects({ ...layout, landscape }, from, 1, at)!;
      assert.equal(ghosts.length, 1);
      const result = pasted.layout.pages[1][0];
      assert.notEqual(result.id, ghosts[0].id);
      assert.deepEqual({ ...result, id: ghosts[0].id }, ghosts[0]);
      assert.equal(result.x - from.rows[0][0].x, pasted.layout.pages[3][0].x - from.rows[2][0].x);
    }
  }
  assert.deepEqual(from, before);
});

test("consecutive pastes continue from the previous group with preserved page gaps", () => {
  const { layout, selection } = example();
  const from = pickedObjects(layout, selection);
  const first = pasteObjects(layout, from, 1, { x: 221, y: 165 })!;
  const next = nextPastePoint(first.layout, first.selected);
  assert.deepEqual(next, { x: 233, y: 177 });
  const second = pasteObjects(first.layout, from, 1, next)!;
  assert.deepEqual(second.layout.pages[1].map(({ x, y }) => [x, y]), [[221, 165], [233, 177]]);
  assert.deepEqual(second.layout.pages[3].map(({ x, y }) => [x, y]), [[296, 317], [308, 329]]);
  const corner = pasteObjects(layout, from, 1, { x: 760, y: 1074 })!;
  assert.deepEqual(nextPastePoint(corner.layout, corner.selected), { x: 12, y: 46 });
  assert.equal(nextPastePoint(layout, []), undefined);
});

test("reject the entire paste when any page overflows and never truncate a later page", () => {
  const { layout, selection } = example();
  const clip = pickedObjects(layout, selection);
  layout.pages[2] = Array.from({ length: 120 }, () => reportItem("text"));
  const before = structuredClone(layout);
  assert.equal(pasteObjects(layout, clip, 0), undefined);
  assert.equal(pasteObjects(layout, clip, 198), undefined);
  assert.equal(pasteObjects(layout, clip, 197)!.layout.pages.length, 200);
  assert.deepEqual(layout, before);
});

test("keyboard and drag preserve a group across pages, including at the page edges", () => {
  const { layout, selection, a, b, t } = example();
  for (const landscape of [false, true]) {
    const source = { ...layout, landscape };
    const left = moveObjects(source, selection, -900, -900);
    const right = moveObjects(source, selection, 1300, 1300);
    for (const moved of [left, right]) {
      const [one, two] = [moved.pages[0][0], moved.pages[2][1]];
      assert.equal(one.w, a.w);
      assert.equal(two.h, b.h);
      assert.equal(two.x - one.x, b.x - a.x);
      assert.equal(two.y - one.y, b.y - a.y);
      assert.equal(moved.pages[0][1], t);
      assert.equal(moved.pages[1], source.pages[1]);
    }
    assert.equal(left.pages[0][0].x, 12);
    assert.equal(left.pages[0][0].y, 46);
    assert.equal(moveObjects(left, selection, -1, -10), left);
    assert.equal(moveObjects(right, selection, 4, 7), right);
    assert.equal(moveObjects(source, selection, 0.05, 0.4), source);
    assert.equal(moveObjects(source, [b.id, "missing"], 10, 10), source);
    assert.equal(moveObjects(left, selection, -1, 5).pages[0][0].y, 51);
  }
});

test("fit pictures by their natural dimensions without expanding icons", () => {
  assert.deepEqual(pictureFrame(640, 160), { w: 280, h: 70 });
  assert.deepEqual(pictureFrame(160, 640), { w: 73, h: 290 });
  assert.deepEqual(pictureFrame(128, 44), { w: 128, h: 44 });
  assert.deepEqual(pictureFrame(1, 900), { w: 16, h: 290 });
});

test("resize keeps opposite edges fixed and clamps at margins and minimum dimensions", () => {
  const { a } = example(),
    size = { w: 760, h: 1074 };
  for (const edge of ["nw", "n", "ne", "w", "e", "sw", "s", "se"])
    for (const delta of [-2000, 2000]) {
      const r = resizeObject(a, edge, delta, delta, size);
      assert.ok(r.x >= 12 && r.y >= 46 && r.w >= 16 && r.h >= 16 && r.x + r.w <= 748 && r.y + r.h <= 1028);
      assert.ok(edge.includes("n") ? r.y + r.h === a.y + a.h : r.y === a.y);
      assert.ok(edge.includes("w") ? r.x + r.w === a.x + a.w : r.x === a.x);
    }
});

test("seven report actions use the first selection across sheets and skip unchanged edits", () => {
  const { layout, a, b, t, selection } = example();
  const changes = {
    left: { x: b.x },
    right: { x: b.x + b.w - a.w },
    top: { y: b.y },
    bottom: { y: b.y + b.h - a.h },
    size: { w: b.w, h: b.h },
    width: { w: b.w },
    height: { h: b.h },
  };
  for (const how of Object.keys(changes) as (keyof typeof changes)[]) {
    const changed = alignObjects(layout, selection, how);
    assert.deepEqual(changed.pages[0][0], { ...a, ...changes[how] });
    assert.equal(changed.pages[0][1], t);
    assert.equal(changed.pages[1], layout.pages[1]);
    assert.equal(changed.pages[2], layout.pages[2]);
    assert.equal(alignObjects(changed, selection, how), changed);
    assert.equal(alignObjects(layout, [a.id], how), layout);
    assert.equal(alignObjects(layout, [a.id, "missing"], how), layout);
    assert.equal(alignObjects(layout, ["missing", a.id], how), layout);
    const sameSheet = { ...layout, pages: [[a, t, b]] };
    const aligned = alignObjects(sameSheet, selection, how);
    assert.deepEqual(aligned.pages, [[{ ...a, ...changes[how] }, t, b]]);
    assert.equal(alignObjects(aligned, selection, how), aligned);
  }
});

test("clamped alignment keeps a pinned object inside the margin without undo noise", () => {
  const { layout, a, b, selection } = example();
  const pinned = { ...a, x: 12, w: 300 };
  const reference = { ...b, x: 60, w: 110 };
  const original = { ...layout, pages: [[pinned, reference]] };
  assert.equal(alignObjects(original, selection, "right"), original);
  const moved = alignObjects(original, selection, "left");
  assert.equal(moved.pages[0][0].x, 60);
  assert.equal(moved.pages[0][1], reference);
});

test("grip drags against a minimum or paper edge do not create undo steps", () => {
  const { layout, a, b, selection } = example();
  const thin = { ...a, h: 16, x: 12 };
  const pages = [[thin], [], [b]];
  const original = { ...layout, pages };
  assert.equal(resizeObjects(original, [a.id], "s", 0, -30), original);
  assert.equal(resizeObjects(original, [a.id], "w", -100, 0), original);
  assert.equal(resizeObjects(original, selection, "se", 0.1, -0.1), original);
  const result = resizeObjects(original, selection, "s", 0, -20);
  assert.equal(result.pages[0], pages[0]);
  assert.deepEqual(result.pages[2], [{ ...b, h: b.h - 20 }]);
  assert.equal(result.pages[1], pages[1]);
});

test("guide snapping reaches exact document coordinates at low zoom without drifting on an idle axis", () => {
  const a = reportItem("text", { x: 173, y: 96, w: 132, h: 56 });
  const b = reportItem("text", { x: 62, y: 280, w: 118, h: 56 });
  const offset = (x: number, y: number, scale = .4) =>
    reportSnapOffset([a, b], [b.id], undefined, x, y, scale);
  assert.deepEqual(offset(110, 0), { dx: 111, dy: 0 });
  assert.deepEqual(offset(112.5, 0), { dx: 111, dy: 0 });
  assert.deepEqual(offset(110, -182.5), { dx: 111, dy: -184 });
  assert.deepEqual(offset(107, -182, 1), { dx: 107, dy: -184 });
  assert.deepEqual(offset(107, -182, 2), { dx: 107, dy: -182 });
  assert.deepEqual(offset(0, 0), { dx: 0, dy: 0 });
  assert.deepEqual([a.x, a.y, b.x, b.y], [173, 96, 62, 280]);
});

test("only unselected objects on this sheet attract a group and it stays together at the paper edge", () => {
  const { layout, a, b, selection } = example();
  const local = { ...a, id: "reference", x: 289, y: 476 };
  const x = 160;
  assert.equal(reportSnapOffset([a, b], selection, undefined, x, 0, 1).dx, x);
  const delta = reportSnapOffset([local, b], selection, undefined, x, 0, 1);
  assert.equal(delta.dx, 159);
  const next = moveObjects(layout, selection, delta.dx, delta.dy);
  assert.equal(next.pages[0][0].x - a.x, 159);
  assert.equal(next.pages[2][1].x, local.x);
  const boundary = { ...layout, pages: [[{ ...a, x: 645 }], [], [b]] };
  const limited = moveObjects(boundary, selection, delta.dx, delta.dy);
  assert.equal(limited.pages[0][0].x, 648);
  assert.equal(limited.pages[2][0].x, b.x + 3);
});

test("guides use both centres, skip impossible half-unit moves and preserve resize anchors", () => {
  const a = reportItem("box", { x: 100, y: 92, w: 113, h: 102 });
  const b = reportItem("box", { x: 170, y: 360, w: 41, h: 67 });
  const snap = (edge?: string, width = 41) =>
    reportSnapOffset([a, { ...b, w: width }], [b.id], edge, -33, 0, 1);
  assert.equal(snap().dx, -34);
  assert.equal(snap(undefined, 42).dx, -33);
  assert.equal(snap("e").dx, -33);
  assert.equal(snap("w").dx, -33);
  const east = reportSnapOffset([a, b], [b.id], "e", 4, 0, 1);
  assert.deepEqual(east, { dx: 2, dy: 0 });
  const west = reportSnapOffset([a, b], [b.id], "nw", -69, -267, 1);
  assert.deepEqual(west, { dx: -70, dy: -268 });
  const resized = resizeObject(b, "nw", west.dx, west.dy, { w: 760, h: 1074 });
  assert.equal(resized.x + resized.w, b.x + b.w);
  assert.equal(resized.y + resized.h, b.y + b.h);
});

test("guides avoid accidental reversals for tiny intended moves", () => {
  const a = reportItem("box", { x: 99, y: 101, w: 30, h: 30 });
  const b = reportItem("box", { x: 100, y: 100, w: 90, h: 90 });
  assert.deepEqual(reportSnapOffset([a, b], [b.id], undefined, 1, -1, 1), { dx: 1, dy: -1 });
});
