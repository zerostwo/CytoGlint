import { test } from "node:test";
import assert from "node:assert/strict";
import { bmp24, encodeImage, imageExtension, imageFormats, printTiffScale, printTiffSize } from "../src/image-formats.ts";

function canvas(width: number, height: number, pixels: Uint8ClampedArray) {
  return {
    width,
    height,
    getContext: () => ({ getImageData: () => ({ data: pixels.slice() }) }),
  } as unknown as HTMLCanvasElement;
}
const fixture = canvas(1, 2, new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 255]));
test("extensions, MIME types and invalid input", async () => {
  assert.deepEqual(imageFormats.map(imageExtension), ["png", "jpg", "bmp", "gif", "tif", "emf"]);
  for (const format of ["bmp", "gif", "tiff", "emf"] as const) {
    const blob = await encodeImage(fixture, format);
    assert.equal(blob.type, "image/" + format);
    await assert.rejects(encodeImage(canvas(1, 2, new Uint8ClampedArray()), format));
  }
  assert.throws(() => bmp24(1, 1, new Uint8ClampedArray(3)));
  await assert.rejects(encodeImage(canvas(0, 1, new Uint8ClampedArray(0)), "png"));
  await assert.rejects(encodeImage(canvas(65536, 1, new Uint8ClampedArray(0)), "gif"), /65535/);
  await assert.rejects(encodeImage(fixture, "jpg" as never), /Unsupported/);
  const invalid = {
    width: 1,
    height: 1,
    toBlob: (done: BlobCallback) => done(new Blob([], { type: "image/jpeg" })),
  };
  await assert.rejects(encodeImage(invalid as HTMLCanvasElement, "png"), /encoding/);
  const empty = {
    width: 2,
    height: 2,
    toBlob: (done: BlobCallback) => done(new Blob([], { type: "image/png" })),
  };
  await assert.rejects(encodeImage(empty as HTMLCanvasElement, "png"), /encoding/);
});
test("BMP scanline padding and standards-based DIB offsets inside EMF", async () => {
  const bmp = new Uint8Array(await (await encodeImage(fixture, "bmp")).arrayBuffer());
  assert.deepEqual([...bmp.slice(54)], [255, 0, 0, 0, 0, 0, 255, 0]);
  const emf = new Uint8Array(await (await encodeImage(fixture, "emf")).arrayBuffer());
  const u32 = (offset: number) => new DataView(emf.buffer).getUint32(offset, true);
  assert.equal(u32(40), 0x464d4520);
  assert.equal(u32(48), emf.length);
  assert.equal(u32(52), 3);
  const stretch = u32(4),
    end = stretch + u32(stretch + 4);
  assert.equal(u32(stretch), 81);
  assert.equal(u32(stretch + 68), 0xcc0020);
  assert.equal(u32(stretch + 56), u32(stretch + 48) + 40);
  assert.equal(stretch + u32(stretch + 56) + u32(stretch + 60), end);
  assert.deepEqual(emf.slice(stretch + u32(stretch + 48), end), bmp.slice(14));
  assert.equal(u32(end), 14);
  assert.equal(u32(end + 16), emf.length - end);
});
test("uncompressed TIFF tags locate top-down RGB data and composite alpha on white", async () => {
  const sample = canvas(1, 2, new Uint8ClampedArray([0, 0, 0, 0, 255, 0, 0, 128]));
  const bytes = new Uint8Array(await (await encodeImage(sample, "tiff")).arrayBuffer());
  const v = new DataView(bytes.buffer);
  assert.deepEqual([...bytes.slice(0, 4)], [73, 73, 42, 0]);
  const start = v.getUint32(4, true),
    tags = new Map<number, number>();
  for (let i = 0; i < v.getUint16(start, true); i++) {
    const j = start + 2 + 12 * i;
    tags.set(v.getUint16(j, true), v.getUint32(j + 8, true));
  }
  assert.equal(tags.get(259), 1);
  assert.equal(tags.get(262), 2);
  assert.equal(tags.get(279), 6);
  assert.deepEqual([...bytes.slice(tags.get(273))], [255, 255, 255, 255, 127, 127]);
  const bmp = new Uint8Array(await (await encodeImage(sample, "bmp")).arrayBuffer());
  assert.deepEqual([...bmp.slice(54)], [127, 127, 255, 0, 255, 255, 255, 0]);
});

test("print TIFF preserves each frame’s aspect ratio and rejects the render cap", () => {
  assert.equal(printTiffScale, 6.25);
  assert.deepEqual(printTiffSize({ width: 420, height: 387 }), { width: 2625, height: 2419 });
  assert.deepEqual(printTiffSize({ width: 320, height: 287 }), { width: 2000, height: 1794 });
  assert.deepEqual(printTiffSize({ width: 960, height: 960 }), { width: 6000, height: 6000 });
  for (const bad of [961, 960.01, 0, -1, Infinity, NaN]) {
    assert.equal(printTiffSize({ width: bad, height: 387 }), undefined);
    assert.equal(printTiffSize({ width: 420, height: bad }), undefined);
  }
});

test("TIFF inches have matching X/Y resolutions and reject cropped or mis-labeled frames", async () => {
  const target = printTiffSize({ width: 8, height: 4 })!;
  const sample = canvas(50, 25, new Uint8ClampedArray(50 * 25 * 4));
  for (const dpi of [96, 600]) {
    const blob = await encodeImage(sample, "tiff", dpi === 600 ? target : undefined);
    const bytes = new DataView(await blob.arrayBuffer());
    const start = bytes.getUint32(4, true), tags = new Map<number, number>();
    for (let i = 0; i < bytes.getUint16(start, true); i++) {
      const offset = start + 2 + 12 * i;
      const key = bytes.getUint16(offset, true);
      if (key === 282 || key === 283) assert.equal(bytes.getUint16(offset + 2, true), 5);
      tags.set(key, bytes.getUint32(offset + 8, true));
    }
    assert.equal(tags.get(256), target.width);
    assert.equal(tags.get(257), target.height);
    assert.equal(tags.get(296), 2);
    for (const tag of [282, 283]) {
      const offset = tags.get(tag)!;
      assert.equal(bytes.getUint32(offset, true), dpi);
      assert.equal(bytes.getUint32(offset + 4, true), 1);
    }
  }
  await assert.rejects(encodeImage(sample, "tiff", { ...target, width: 51 }), /600 dpi/);
  await assert.rejects(encodeImage(sample, "tiff", { ...target, height: 26 }), /600 dpi/);
  await assert.rejects(encodeImage(sample, "bmp", target), /600 dpi/);
});

// Read a single GIF frame using a phrase decoder independent of the encoder's
// prefix lookup table. Includes width transitions and dictionary resets.
function decodeGif(data: Uint8Array) {
  assert.equal(new TextDecoder().decode(data.slice(0, 6)), "GIF89a");
  const levels = 2 << (data[10] & 7),
    desc = 13 + levels * 3;
  assert.equal(data[desc], 0x2c);
  const packed: number[] = [];
  let pos = desc + 11;
  while (data[pos]) {
    const count = data[pos++];
    packed.push(...data.subarray(pos, pos + count));
    pos += count;
  }
  assert.deepEqual([...data.slice(pos)], [0, 0x3b]);
  const minimum = data[desc + 10],
    clear = 1 << minimum;
  let bits = minimum + 1,
    bit = 0,
    resets = 0;
  let dictionary: number[][] = [],
    previous: number[] | undefined;
  const rgb: number[] = [];
  for (;;) {
    assert.ok(bit + bits <= packed.length * 8);
    let code = 0;
    for (let k = 0; k < bits; k++, bit++) code |= ((packed[bit >> 3] >> (bit & 7)) & 1) << k;
    if (code === clear) {
      resets++;
      dictionary = Array.from({ length: clear + 2 }, (_, i) => [i]);
      bits = minimum + 1;
      previous = undefined;
      continue;
    }
    if (code === clear + 1) break;
    assert.ok(code <= dictionary.length);
    const current: number[] = dictionary[code] ?? [...previous!, previous![0]];
    for (const color of current) {
      const n = 13 + 3 * color;
      rgb.push(data[n], data[n + 1], data[n + 2]);
    }
    if (previous && dictionary.length < 4096) dictionary.push([...previous, current[0]]);
    if (dictionary.length === 1 << bits && bits < 12) bits++;
    previous = current;
  }
  return { rgb, resets };
}

test("GIF LZW round-trips exact colors, final-code boundaries and dictionary resets", async () => {
  for (const [w, h, count] of [
    [1, 1, 1],
    [3, 1, 2],
    [17, 9, 4],
    [63, 57, 7],
    [799, 381, 256],
  ]) {
    const values = new Uint8ClampedArray(w * h * 4),
      expected: number[] = [];
    let state = 1234;
    for (let i = 0; i < w * h; i++) {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      const v = (state >>> 16) % count;
      values.set([v, 255 - v, v >> 1, 255], i * 4);
      expected.push(v, 255 - v, v >> 1);
    }
    const result = decodeGif(
      new Uint8Array(await (await encodeImage(canvas(w, h, values), "gif")).arrayBuffer()),
    );
    assert.equal(result.rgb.length, expected.length);
    assert.equal(
      result.rgb.findIndex((v, i) => v !== expected[i]),
      -1,
    );
    if (count === 256) assert.ok(result.resets > 20);
  }
});
test("adaptive GIF retains dark axes, a single-pixel line and a smooth gradient", async () => {
  const w = 256,
    h = 100,
    data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      data.set(
        y === 0 ? [0, 0, 0, 255] : x === 80 ? [220, 5, 20, 255] : [x, Math.floor(y / 10) * 8, 255 - x, 255],
        (y * w + x) * 4,
      );
  const { rgb } = decodeGif(
    new Uint8Array(await (await encodeImage(canvas(w, h, data), "gif")).arrayBuffer()),
  );
  assert.equal(rgb.length, w * h * 3);
  assert.ok(Math.max(...rgb.slice(0, w * 3)) < 8);
  assert.ok(rgb[(5 * w + 80) * 3] > 200 && rgb[(5 * w + 80) * 3 + 2] < 30);
  const error = rgb.reduce((n, v, i) => n + Math.abs(v - data[Math.floor(i / 3) * 4 + (i % 3)]), 0);
  assert.ok(error / rgb.length < 5);
});
