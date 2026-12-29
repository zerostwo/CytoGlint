import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { receiveSample, restoreBlock } from "../src/sample-stream.ts";
import { canDigestFcs, fcsSha256 } from "../src/fcs-fingerprint.ts";

test("complete and ragged plane blocks agree with a bytewise decoder on every stride", () => {
  for (let stride = 8; stride <= 512; stride += 4) {
    for (const size of [stride - 1, stride * 127, stride * 128, stride * 129, stride * 129 + 5]) {
      const planes = new Uint8Array(size + 1).subarray(1);
      const bytes = new Uint8Array(size + 2);
      const expected = new Uint8Array(size);
      let index = 0;
      for (let plane = 0; plane < stride; plane++)
        for (let i = plane; i < size; i += stride)
          expected[i] = planes[index++] = (plane * 7 + i * 41) & 255;
      restoreBlock(planes, stride, bytes.subarray(1, -1));
      assert.deepEqual(bytes.subarray(1, -1), expected);
      assert.equal(bytes[0], 0);
      assert.equal(bytes.at(-1), 0);
    }
  }
  const block = new Uint8Array(1024);
  for (const stride of [0, 4, 9, 516, NaN])
    assert.throws(() => restoreBlock(block, stride, block.slice()), /Invalid/);
  assert.throws(() => restoreBlock(block, 8, block.slice(1)), /Invalid/);
});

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

test("FCS receipts hash the exact byte range, including when Web Crypto rejects a digest", async t => {
  const bytes = new Uint8Array([4, 0, 255, 7, 2]).subarray(1, -1);
  const expected = createHash("sha256").update(bytes).digest("hex");
  assert.equal(await fcsSha256(bytes), expected);
  assert.ok(canDigestFcs(64 * 1024 * 1024));
  assert.ok(!canDigestFcs(64 * 1024 * 1024 + 1));
  t.mock.method(crypto.subtle, "digest", async () => { throw Error("Unavailable"); });
  assert.equal(await fcsSha256(bytes), expected);
  await assert.rejects(receiveSample(new Response(bytes), 3, 0, () => {}, "0".repeat(64)), /checksum/);
});

test("without Web Crypto, FCS checks still reject changed bytes before parsing", async t => {
  const bytes = new Uint8Array([8, 0, 2, 7]);
  const expected = createHash("sha256").update(bytes).digest("hex");
  t.mock.getter(globalThis, "crypto", () => undefined);
  assert.equal(canDigestFcs(bytes.length), false);
  assert.equal(await fcsSha256(bytes), expected);
  let parsed = 0;
  const read = () => receiveSample(new Response(bytes), bytes.length, 0,
    p => { if (p.parsing) parsed++; }, expected);
  assert.deepEqual(new Uint8Array(await read()), bytes);
  bytes[0]++;
  await assert.rejects(read(), /checksum/);
  assert.equal(parsed, 1);
});

test("cancellation during an asynchronous FCS digest does not publish a parsing state", async t => {
  const bytes = new Uint8Array([17, 21, 22]);
  const expected = createHash("sha256").update(bytes).digest("hex");
  const cancel = new AbortController();
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  t.mock.method(crypto.subtle, "digest", async () => {
    cancel.abort();
    return digest("SHA-256", bytes);
  });
  let progress = 0;
  const read = () => receiveSample(new Response(bytes), bytes.length, 0, p => {
    assert.equal(p.parsing, undefined);
    progress++;
  }, expected, cancel.signal);
  await assert.rejects(read(), { name: "AbortError" });
  const before = progress;
  await assert.rejects(read(), { name: "AbortError" });
  assert.equal(progress, before);
});
