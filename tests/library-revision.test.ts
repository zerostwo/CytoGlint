import assert from "node:assert/strict";
import { test } from "node:test";
import { libraryFrame, revisionParts } from "../src/library-revision.ts";

test("Library frames preserve nonfinite words and UTF-8 metadata through gzip", async () => {
  const text = JSON.stringify({ name: "G1 · 分析 🧪", version: 1 });
  const events = new Uint8Array(new Uint32Array([0x80000000, 0x7fa01234, 0xff800000]).buffer);
  const frame = libraryFrame(text, events);
  const bytes = new Uint8Array(await frame.arrayBuffer());
  assert.equal(new TextDecoder().decode(bytes.slice(-8)), "FFREV001");
  assert.equal(
    new DataView(bytes.buffer).getUint32(bytes.length - 12, true),
    new Blob([text]).size,
  );
  const stream = frame.stream().pipeThrough(new CompressionStream("gzip"));
  const blob = await new Response(stream.pipeThrough(new DecompressionStream("gzip"))).blob();
  const parts = await revisionParts(blob);
  assert.equal(await parts.meta.text(), text);
  assert.deepEqual(new Uint8Array(await parts.events!.arrayBuffer()), events);
});

test("Legacy JSON versions are not mistaken for events and malformed lengths fail", async () => {
  const json = new Blob(['{"note":"FFREV001"}']);
  assert.deepEqual(await revisionParts(json), { meta: json });
  for (const size of [0, 1, 5]) assert.throws(() => libraryFrame("{}", new Uint8Array(size)));
  for (const length of [0, 1, 6, 0xffffffff]) {
    const view = new DataView(new ArrayBuffer(4));
    view.setUint32(0, length, true);
    await assert.rejects(revisionParts(new Blob([new Uint8Array(4), "{}", view, "FFREV001"])));
  }
});
