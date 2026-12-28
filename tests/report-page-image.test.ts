import assert from "node:assert/strict";
import test from "node:test";
import { encodeReportPage } from "../src/report-page-image.ts";

const jpeg = new Blob(["encoded"], { type: "image/jpeg" });
const png = new Blob(["unexpected"], { type: "image/png" });

async function scenario(mode: string) {
  const original = new Map<string, PropertyDescriptor | undefined>();
  function install(key: string, value: unknown) {
    original.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true });
  }
  const job = new AbortController();
  const calls: string[] = [];
  const image = { close() { calls.push("close"); } };
  const canvas = {
    toBlob(done: BlobCallback, type: string, quality: number) {
      calls.push("fallback");
      assert.equal(type, "image/jpeg");
      assert.equal(quality, 0.96);
      if (mode === "abort-main") job.abort();
      if (mode === "throw-main") throw Error("Canvas blocked");
      done(mode === "null" ? null : mode === "png" ? png : jpeg);
    },
  } as HTMLCanvasElement;
  class Encoder {
    onmessage!: (event: {data: unknown}) => void;
    onerror!: (event: {preventDefault():void}) => void;
    onmessageerror!: () => void;
    constructor() {
      calls.push("create");
      if (mode === "blocked") throw Error("Unavailable");
    }
    postMessage(data: unknown, transfer: unknown[]) {
      calls.push("send");
      if (data !== image || transfer.length !== 1 || transfer[0] !== image) calls.push("bad-transfer");
      if (mode === "abort") job.abort();
      else if (mode === "error") this.onerror({ preventDefault() {} });
      else if (mode === "deserialize") this.onmessageerror();
      else if (mode === "throw") throw Error("Cannot transfer");
      else this.onmessage({data: mode === "ok" ? jpeg : mode === "empty" ? new Blob([], {type:"image/jpeg"}) : png});
    }
    terminate() { calls.push("terminate"); }
  }
  try {
    install("Worker", mode === "unsupported" ? undefined : Encoder);
    install("OffscreenCanvas", class { convertToBlob() {} });
    install("createImageBitmap", async () => {
      calls.push("snapshot");
      if (mode === "snapshot") throw Error("Snapshot unavailable");
      if (mode === "abort-snapshot") job.abort();
      return image;
    });
    if (mode === "pre") job.abort();
    const result = encodeReportPage(canvas, job.signal);
    if (mode.startsWith("abort") || mode === "pre") await assert.rejects(result, {name:"AbortError"});
    else if (mode === "null" || mode === "png") await assert.rejects(result, /JPEG encoding failed/);
    else if (mode === "throw-main") await assert.rejects(result, /Canvas blocked/);
    else assert.equal(await result, jpeg);
    return calls;
  } finally {
    for (const [key, value] of original) {
      if (value) Object.defineProperty(globalThis, key, value);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}
const sent = ["snapshot","create","send","terminate","close"];
test("A transferred snapshot returns its JPEG once and releases both resources", async () => {
  assert.deepEqual(await scenario("ok"), sent);
});
test("Workers can be unsupported or blocked before transfer", async () => {
  assert.deepEqual(await scenario("unsupported"), ["fallback"]);
  assert.deepEqual(await scenario("blocked"), ["snapshot","create","close","fallback"]);
  assert.deepEqual(await scenario("snapshot"), ["snapshot","fallback"]);
});
test("An empty or non-JPEG response, crash or transfer failure uses the original canvas once", async () => {
  for (const mode of ["empty","invalid","error","deserialize","throw"])
    assert.deepEqual(await scenario(mode), [...sent, "fallback"]);
});
test("Cancelled work cannot restart as a fallback or return a late page", async () => {
  assert.deepEqual(await scenario("pre"), []);
  assert.deepEqual(await scenario("abort-snapshot"), ["snapshot","close"]);
  assert.deepEqual(await scenario("abort"), sent);
  assert.deepEqual(await scenario("abort-main"), [...sent,"fallback"]);
});
test("A missing or invalid JPEG from the compatibility path fails explicitly", async () => {
  for (const mode of ["png","null","throw-main"])
    assert.deepEqual(await scenario(mode), [...sent, "fallback"]);
});
