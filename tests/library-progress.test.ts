import { test } from "node:test";
import assert from "node:assert/strict";
import type { Entry, Progress } from "../src/library";
import { progressListing } from "../src/library-progress.ts";

const one = {id:"source-one", path:"same.ncf", digest:"a".repeat(64)} as Entry;
const two = {id:"source-two", path:"same.ncf", digest:"b".repeat(64)} as Entry;
const draft = (stamp:number, files:Entry[]) => ({
  stamp, sources:files.map(f=>({id:f.id,sha:f.digest,sample:"1"})),
}) as Progress;

test("file rows show the latest matching autosave and preserve the first source on resume", () => {
  const old = draft(1,[one]), newer = draft(2,[one,two,one]), latest = draft(3,[two]);
  const items = [old, latest, newer];
  const listing = progressListing({files:[one,two],progress:items});
  assert.deepEqual(items,[old,latest,newer]);
  assert.deepEqual(listing.all,[latest,newer,old]);
  assert.equal(listing.byFile.get(one),newer);
  assert.equal(listing.byFile.get(two),latest);
  assert.equal(listing.first(newer),one);
});

test("missing, changed, unverified and local drafts stay accessible independently of the file rows", () => {
  const local = {...draft(1,[]),local:true};
  const changed = draft(2,[{...one,digest:two.digest},two]);
  const unknown = draft(3,[{...one,digest:""}]);
  const missing = draft(4,[{...one,id:"missing"}]);
  const listing = progressListing({files:[one,two],progress:[local,changed,unknown,missing]});
  assert.equal(listing.all.length,4);
  assert.equal(listing.byFile.has(one),false);
  assert.equal(listing.byFile.get(two),changed);
  for(const item of listing.all) assert.equal(listing.first(item),undefined);
  assert.equal(progressListing({files:[one]}).all.length,0);
});
