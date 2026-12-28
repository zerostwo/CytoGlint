import assert from "node:assert/strict";
import { test } from "node:test";
import { VectorEMF, units, type Pen } from "../src/vector-emf.ts";

const stroke: Pen = {
  width: 1.25,
  cap: "butt",
  join: "miter",
  color: 0x996633,
  dash: [4, 2],
};

async function records(file: Blob) {
  assert.equal(file.type, "image/emf");
  const bytes = Buffer.from(await file.arrayBuffer());
  const result: { kind: number; data: Buffer }[] = [];
  for (let i = 0; i < bytes.length;) {
    const kind = bytes.readUInt32LE(i),
      size = bytes.readUInt32LE(i + 4);
    assert(size >= 8 && !(size % 4) && size + i <= bytes.length);
    result.push({ kind, data: bytes.subarray(i, i + size) });
    i += size;
  }
  assert.equal(result[0].kind, 1);
  assert.equal(bytes.readUInt32LE(40), 0x464d4520);
  assert.equal(bytes.readUInt32LE(48), file.size);
  assert.equal(bytes.readUInt32LE(52), result.length);
  assert.equal(result.at(-1)?.kind, 14);
  return result;
}

test("vector EMF preserves physical size, clip stack, pen, shape types and rotated UTF-16 labels", async () => {
  const w = new VectorEMF(384, 192);
  w.clip([1, 2, 96, 100]);
  w.path([0, 20, 31, 28], stroke, false);
  w.path([0, 4, 8, 9, 2, 1], 0xff0000, true);
  w.box([5, 20, 7, 22], 0xff, true);
  w.unclip();
  const label = "周期 · 10⁶";
  w.text(11, 44, label, {
    face: "Arial",
    height: 8,
    angle: 900,
    color: 0x10203,
    weight: 700,
    italic: true,
    advances: Array(label.length).fill(5.125),
  });
  const rows = await records(w.finish());
  const by = (kind: number) => rows.find((r) => r.kind === kind)!.data;
  assert.deepEqual(
    rows.filter((r) => [30, 33, 34].includes(r.kind)).map((r) => r.kind),
    [33, 30, 34],
  );
  assert.deepEqual(
    rows.filter((r) => [3, 4, 42].includes(r.kind)).map((r) => r.kind),
    [4, 3, 42],
  );
  assert(!rows.some((r) => r.kind >= 76 && r.kind <= 81));
  assert.equal(by(1).readUInt32LE(32), 10160);
  assert.equal(by(1).readUInt32LE(36), 5080);
  assert.equal(by(30).readInt32LE(16), 96 * units);
  assert.equal(by(95).readInt32LE(32), 1.25 * units);
  assert.equal(by(95).readInt32LE(52), 4 * units);
  const font = by(82),
    text = by(84);
  assert.equal(font.length, 332);
  assert.equal(font.readInt32LE(12), -8 * units);
  assert.equal(font.readInt32LE(20), 900);
  assert.equal(font.readInt32LE(24), 900);
  assert.equal(font.toString("utf16le", 40, 50), "Arial");
  const off = text.readUInt32LE(48),
    count = text.readUInt32LE(44),
    dx = text.readUInt32LE(72);
  assert.equal(text.toString("utf16le", off, off + count * 2), label);
  assert.equal(dx + count * 4, text.length);
  assert.equal(text.readUInt32LE(dx), 5.125 * units);
});

test("many event marks retain only the necessary handles across multiple storage blocks", async () => {
  const w = new VectorEMF(600, 600);
  for (let i = 0; i < 20000; i++) {
    const x = i % 500,
      y = i % 330;
    w.box([x, y, x + 1, y + 1], i % 2);
  }
  const file = w.finish();
  const rows = await records(file);
  assert.equal(rows.filter((r) => r.kind === 39).length, 2);
  assert.equal(rows.filter((r) => r.kind === 43).length, 20000);
  assert.equal(rows[0].data.readUInt16LE(56), 3);
  assert(file.size < 750000);
});

test("invalid coordinates and unbalanced clips fail before a file is returned", () => {
  assert.throws(() => new VectorEMF(0, 30));
  const w = new VectorEMF(280, 280);
  assert.throws(() => w.path([1, 2, 3, Infinity], stroke, false));
  assert.throws(() => w.unclip());
  w.clip([0, 0, 12, 13]);
  assert.throws(() => w.finish());
});

test("heat map round rectangles store scaled bounds and corner diameters as vector records", async () => {
  const out = new VectorEMF(200, 140);
  out.roundedBox([10, 20, 85, 62], 0x123456, 2);
  const rows = await records(out.finish());
  const box = rows.find(r => r.kind === 44)!.data;
  assert.equal(box.length, 32);
  assert.deepEqual([8,12,16,20,24,28].map(i => box.readInt32LE(i)), [10,20,85,62,4,4].map(v => v*units));
  assert.equal(rows.find(r => r.kind === 39)!.data.readUInt32LE(16), 0x123456);
  assert.ok(!rows.some(r => r.kind >= 76 && r.kind <= 81));
});
