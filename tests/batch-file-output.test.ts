import test from "node:test";
import assert from "node:assert/strict";
import { saveBatchFile } from "../src/batch-file-output.ts";

// These handles have no backing file. A mistaken download would also fail in Node.
async function withPicker(showSaveFilePicker: Function, check: () => Promise<void>) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { showSaveFilePicker } });
  try {
    await check();
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
}

test("batch picker opens during the click, before encoding and writing the chosen file", async () => {
  const steps: string[] = [];
  const data = new Blob(["A,B\r\n1,2"], { type: "text/csv;charset=utf-8" });
  await withPicker(async (options: { suggestedName: string; types: { accept: unknown }[] }) => {
    steps.push("pick");
    assert.equal(options.suggestedName, "table.csv");
    assert.deepEqual(options.types[0].accept, { "text/csv": [".csv"] });
    return {
      name: "新表.csv",
      async createWritable() {
        steps.push("open");
        return {
          async write(blob: Blob) { steps.push("write"); assert.equal(blob, data); },
          async close() { steps.push("close"); },
        };
      },
    };
  }, async () => {
    const saving = saveBatchFile("table.csv", () => { steps.push("encode"); return data; });
    assert.deepEqual(steps, ["pick"]);
    assert.equal(await saving, "saved");
    assert.deepEqual(steps, ["pick", "encode", "open", "write", "close"]);
  });
});

test("cancellation leaves no output and releases the shared table and heat map guard", async () => {
  let cancel!: (err: DOMException) => void;
  let calls = 0;
  await withPicker(() => new Promise((_, reject) => { calls++; cancel = reject; }), async () => {
    const unexpected = () => assert.fail("cancelled or overlapping export rendered content");
    const first = saveBatchFile("table.csv", unexpected);
    assert.equal(await saveBatchFile("map.png", unexpected), "busy");
    assert.equal(calls, 1);
    cancel(new DOMException("cancel", "AbortError"));
    assert.equal(await first, "cancelled");
    const next = saveBatchFile("map.png", unexpected);
    assert.equal(calls, 2);
    cancel(new DOMException("cancel", "AbortError"));
    assert.equal(await next, "cancelled");
  });
});

test("render errors never open a writable file", async () => {
  let created = false;
  await withPicker(async () => ({ createWritable() { created = true; } }), async () => {
    await assert.rejects(saveBatchFile("map.png", async () => { throw Error("encode failed"); }), /encode failed/);
    assert.equal(created, false);
  });
});

for (const failure of ["create", "write", "close"]) {
  test("batch " + failure + " failure is reported without a second download", async () => {
    const err = new DOMException("offline", failure === "create" ? "SecurityError" : "AbortError");
    const calls: string[] = [];
    await withPicker(async () => ({
      async createWritable() {
        calls.push("create");
        if (failure === "create") throw err;
        return {
          async write() { calls.push("write"); if (failure === "write") throw err; },
          async close() { calls.push("close"); throw err; },
          async abort() { calls.push("abort"); throw Error("stream already failed"); },
        };
      },
    }), async () => {
      await assert.rejects(saveBatchFile("map.png", () => new Blob(["mock"])), error => error === err);
      assert.deepEqual(calls, failure === "create" ? ["create"] :
        failure === "write" ? ["create", "write", "abort"] : ["create", "write", "close", "abort"]);
    });
  });
}

test("template picker preserves JSON and shares the table export guard", async () => {
  await withPicker(async (options: { suggestedName: string; types: { accept: unknown }[] }) => {
    assert.equal(options.suggestedName, "Template.template.json");
    assert.deepEqual(options.types[0].accept, { "application/json": [".json"] });
    assert.equal(await saveBatchFile("other.csv", () => assert.fail("busy")), "busy");
    throw new DOMException("cancel", "AbortError");
  }, async () => {
    assert.equal(await saveBatchFile("Template.template.json", () => assert.fail("cancelled")), "cancelled");
  });
});
