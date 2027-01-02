import test from "node:test";
import assert from "node:assert/strict";
import { acquisitionList, emptyChoice } from "../src/acquisition-selection.ts";
import type { Entry, Edit, Tube } from "../src/library.ts";

const bad: Tube = { id: "0", name: "Rejected", events: 0, error: "Unavailable" };
const a: Tube = { id: "2", name: "Control", channels: ["BL1"], labels: ["FITC"], events: 18 };
const b: Tube = { id: "6", name: "Sample", channels: ["RL1"], labels: [null], events: 36 };
const file: Entry = {
  id: "first", path: "Panel.ncf", digest: "synthetic", folder: "", version: "1",
  samples: [bad, a, b], size: 8, online: 1, cached: true, modified: "",
};
const edit = (sample: string, data: Record<string, string>, displayName?: string): Edit =>
  ({ id: file.id, sample, data, displayName, stamp: 1, owner: "", rev: 1 });
const lib = { edits: [edit("file", {group:"Default"}), edit("6", { group:"Test", notes:"Late" }, "Donor"),
  {...edit("2", {}, "Other"), id:"unrelated"}] };
const search = (needle: string, selected = "6") => acquisitionList(file, lib, {needle, selected});

test("never opens a hidden or invalid acquisition, even if selected before filtering", () => {
  assert.equal(acquisitionList(file, lib, emptyChoice).start, a);
  assert.equal(search("  cOntRol  ").start, a);
  assert.equal(search("Rejected").start, undefined);
  assert.equal(search("missing").start, undefined);
  assert.equal(search("   ").start, b);
  assert.equal(search("", bad.id).start, a);
});

test("matches sample, SD, display label, group, channel and edited metadata within the source", () => {
  for (const term of ["donor", "SD 6", "rl1", "test", "Late"]) assert.deepEqual(search(term).tubes,[b]);
  for (const term of ["Control", "FITC", "BL1"]) assert.deepEqual(search(term).tubes,[a]);
  assert.deepEqual(search("default").tubes,[bad,a]);
  assert.deepEqual(search("other").tubes,[]);
});

test("an inventory refresh rechecks the current sample without mutating the source", () => {
  const choice = Object.freeze({selected: b.id, needle: ""});
  const refreshed = { ...file, samples: [{...b, error: "gone"}, a] };
  assert.equal(acquisitionList(refreshed, lib, choice).start, a);
  assert.equal(acquisitionList(file, lib, choice).start, b);
  assert.equal(acquisitionList({...file,samples:[]}, lib, choice).start, undefined);
});

test("large inventories render one page while searching all records and never open a hidden page",()=>{
  const samples=Array.from({length:10000},(_,i)=>({...a,id:String(i+1),name:"Well "+(i+1)}));
  const many={...file,samples};
  const start=acquisitionList(many,lib,emptyChoice);
  assert.equal(start.tubes.length,10000);
  assert.equal(start.visible.length,128);
  assert.equal(start.pages,79);
  const choice={needle:"",selected:"9999"};
  assert.equal(acquisitionList(many,lib,choice).start?.id,"9999");
  const page=acquisitionList(many,lib,{...choice,page:1});
  assert.equal(page.start?.id,"129");
  assert.equal(page.visible.length,128);
  const last=acquisitionList(many,lib,{...choice,page:99});
  assert.equal(last.visible.length,16);
  assert.equal(last.start?.id,"9999");
  assert.equal(acquisitionList(many,lib,{...choice,needle:"Well 10000"}).start?.id,"10000");
});
