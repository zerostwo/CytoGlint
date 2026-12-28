import {test} from "node:test";
import assert from "node:assert/strict";
import {copyVector} from "../src/vector-clipboard.ts";

test("only a current format rejection retries without the optional EMF", async () => {
  const properties = ["navigator", "ClipboardItem"].map(k => [k, Object.getOwnPropertyDescriptor(globalThis,k)] as const);
  const png = Promise.resolve(new Blob(["pixels"], {type:"image/png"}));
  const svg = new Blob(["drawing"], {type:"image/svg+xml"});
  const emf = () => new Blob(["vector"], {type:"image/emf"});
  const writes: string[][] = [];
  let reason = "DataError";
  let fresh = true;
  const write = async ([item]: ClipboardItem[]) => {
    writes.push([...item.types]);
    if (item.types.includes("web image/emf")) {
      await Promise.resolve();
      throw new DOMException("Synthetic clipboard", reason);
    }
  };
  try {
    Object.defineProperty(globalThis,"navigator",{configurable:true,value:{clipboard:{write}}});
    Object.defineProperty(globalThis,"ClipboardItem",{configurable:true,value:class {
      types: string[];
      constructor(data: Record<string,unknown>) { this.types = Object.keys(data); }
      static supports(type: string) { return type !== "image/emf"; }
    }});
    const copy = () => copyVector(svg,png,false,emf,() => fresh);
    const pending = copy();
    fresh = false;
    await assert.rejects(pending, {name:"DataError"});
    assert.equal(writes.length,1);
    fresh = true;
    reason = "NotAllowedError";
    await assert.rejects(copy(), {name:"NotAllowedError"});
    assert.equal(writes.length,2);
    reason = "DataError";
    assert.ok(await copy());
    assert.equal(writes.length,4);
    assert.deepEqual(writes[2],["image/svg+xml","image/png","web image/emf"]);
    assert.deepEqual(writes[3],["image/svg+xml","image/png"]);
  } finally {
    for (const [k,descriptor] of properties) {
      if (descriptor) Object.defineProperty(globalThis,k,descriptor);
      else Reflect.deleteProperty(globalThis,k);
    }
  }
});
