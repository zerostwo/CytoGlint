import { test } from "node:test";
import assert from "node:assert/strict";
import { reportCell, writeOffice } from "../src/report-office.ts";

test("visible table cells stay rectangular and inert, without losing numeric signs", () => {
  assert.equal(reportCell("\t门 A\nA\r\nB"), " 门 A A B");
  for (const cell of ["=1+1", " +cmd", "-1+2", " @名称", "＝A1", "＋SUM()", "－危险", "＠中文"]) {
    assert.equal(reportCell(cell), "'" + cell);
  }
  for (const cell of ["", "门 A & B", "1.2%", "-0.6%", "-1,234.5", "-.12", "+2.0e-4", "0", "−32"]) {
    assert.equal(reportCell(cell), cell);
  }
});

test("retry only unsupported formats, retaining plots as images and table rows as text", async () => {
  const restore = ["navigator", "ClipboardItem"].map(k => [k,Object.getOwnPropertyDescriptor(globalThis,k)] as const);
  const image = Promise.resolve(new Blob(["PNG"], {type: "image/png"}));
  const table = { text: "项目\t计数\r\n门\t4", html: "<table></table>", graphic: false };
  const mixed = { ...table, graphic: true };
  const calls: string[][] = [];
  const text: string[] = [];
  let reason = "";
  const clipboard = {
    writeText: async (value: string) => { text.push(value); },
    write: async ([item]: ClipboardItem[]) => {
      calls.push([...item.types]);
      if (reason && item.types.length > 1) throw new DOMException("Synthetic format", reason);
    },
  };
  const current = () => true;
  try {
    Object.defineProperty(globalThis,"navigator",{configurable:true,value:{clipboard}});
    Object.defineProperty(globalThis,"ClipboardItem",{configurable:true,value:class {
      types: string[];
      constructor(data: Record<string,unknown>) { this.types = Object.keys(data); }
    }});
    assert.equal(await writeOffice(mixed, image, current), "full");
    assert.deepEqual(calls, [["image/png", "text/plain", "text/html"]]);
    for (reason of ["NotAllowedError", "AbortError", "SecurityError"]) {
      await assert.rejects(writeOffice(table, image, current), {name: reason});
    }
    reason = "DataError";
    await assert.rejects(writeOffice(table, image, () => false), {name: reason});
    await assert.rejects(writeOffice(mixed, image, () => false), {name: reason});
    assert.equal(calls.length, 6);
    assert.deepEqual(text, []);
    assert.equal(await writeOffice(mixed, image, current), "image");
    assert.equal(calls.length, 8);
    assert.deepEqual(calls.at(-1), ["image/png"]);
    assert.equal(await writeOffice(table, image, current), "text");
    assert.deepEqual(text, [table.text]);
    reason = "NotSupportedError";
    assert.equal(await writeOffice(mixed, image, current), "image");
    assert.equal(await writeOffice(table, undefined, current), "text");
    await assert.rejects(writeOffice(mixed, undefined, current));
    assert.deepEqual(text, [table.text,table.text]);
  } finally {
    for (const [key,descriptor] of restore) {
      if (descriptor) Object.defineProperty(globalThis,key,descriptor);
      else Reflect.deleteProperty(globalThis,key);
    }
  }
});
