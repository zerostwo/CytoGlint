import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { receiveSample } from "../src/sample-stream.ts";

function fixture(length: number, stride: number) {
  const bytes = Uint8Array.from(
    { length },
    (_, i) => (i * 781 + Math.floor(i / 19)) & 255,
  );
  const body = Buffer.alloc(length + 16384);
  body.writeFloatLE(72.75);
  let pos = 16384;
  for (let start = 0; start < length; start += stride * 16384)
    for (let col = 0; col < stride; col++)
      for (
        let i = start + col;
        i < Math.min(start + stride * 16384, length);
        i += stride
      )
        body[pos++] = bytes[i];
  return { bytes, gzip: gzipSync(body) };
}
function response(gzip: Buffer, stride = 72) {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (let i = 0; i < gzip.length; i += 397)
          controller.enqueue(gzip.subarray(i, i + 397));
        controller.close();
      },
    }),
    { headers: { "X-Flow-Wire": "planes1", "X-Flow-Stride": String(stride) } },
  );
}
test("fragmented planes preserve the full file including a short final record", async () => {
  for (const stride of [8, 72, 512]) {
    const { bytes, gzip } = fixture(16385 * stride + 67, stride);
    let first = -1,
      parsed = false;
    const result = await receiveSample(
      response(gzip, stride),
      bytes.length,
      stride,
      (p) => {
        if (p.preview) first = p.preview[0];
        if (p.parsing) parsed = true;
      },
    );
    assert.equal(first, 72.75);
    assert(parsed);
    assert.deepEqual(new Uint8Array(result), bytes);
  }
});
test("truncated, oversized, corrupted and unknown wire types never enter analysis", async () => {
  const { gzip } = fixture(1025, 72);
  const reject = () => assert.fail("unexpected parse");
  await assert.rejects(receiveSample(response(gzip, 8), 1025, 72, () => {}));
  for (const size of [1024, 1026, 0, 524288001]) {
    await assert.rejects(
      receiveSample(response(gzip), size, 72, (p) => {
        if (p.parsing) reject();
      }),
    );
  }
  await assert.rejects(
    receiveSample(response(gzip.subarray(0, -4)), 1025, 72, () => {}),
  );
  gzip[gzip.length - 6] ^= 1;
  await assert.rejects(receiveSample(response(gzip), 1025, 72, () => {}));
  await assert.rejects(
    receiveSample(
      new Response("x", { headers: { "X-Flow-Wire": "future" } }),
      1,
      72,
      () => {},
    ),
  );
});
test("unpacked FCS responses stay byte-identical and enforce the declared size", async () => {
  const { bytes } = fixture(4567, 8);
  const output = await receiveSample(
    new Response(bytes),
    bytes.length,
    0,
    () => {},
  );
  assert.deepEqual(new Uint8Array(output), bytes);
  await assert.rejects(
    receiveSample(new Response(bytes), bytes.length + 1, 0, () => {}),
  );
});

test("standalone FCS checks the original bytes before any parse or workspace update", async () => {
  const { bytes, gzip } = fixture(4567, 8);
  const expected = createHash("sha256").update(bytes).digest("hex");
  const fragmented = () => new Response(new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 397)
        controller.enqueue(bytes.subarray(i, i + 397));
      controller.close();
    },
  }));
  let parsed = 0;
  const read = (res: Response, digest = expected) =>
    receiveSample(res, bytes.length, 0, state => { if (state.parsing) parsed++; }, digest);
  const changed = bytes.slice();
  changed[27] ^= 1;
  await assert.rejects(read(new Response(changed)), /checksum/);
  await assert.rejects(read(new Response(bytes.slice(1))), /Incomplete/);
  await assert.rejects(read(new Response(new Uint8Array(bytes.length + 1))), /extra/);
  await assert.rejects(read(fragmented(), ""), /header/);
  await assert.rejects(read(response(gzip, 8)), /header/);
  assert.equal(parsed, 0);
  assert.deepEqual(new Uint8Array(await read(fragmented())), bytes);
  assert.equal(parsed, 1);
});
