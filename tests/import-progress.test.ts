import { test } from "node:test";
import assert from "node:assert/strict";
import { importStatus } from "../src/import-progress.ts";

test("only the copy stage uses the byte counter, including zero and copy completion",()=>{
  for(const zh of [true,false]){
    for(const [offset,pct] of [[0,0],[1,0],[290,29],[351,35],[999,99],[1000,100]]){
      const state=importStatus(zh,"copying",offset,1000);
      assert.equal(state.percent,pct);
      assert.equal(state.bytes,offset.toLocaleString()+" B / "+(1000).toLocaleString()+" B");
    }
  }
});
test("missing, invalid or contradictory copy counts never imply a fraction",()=>{
  for(const [received,total] of [[13,0],[12,10],[undefined,7],[0,undefined],[-2,5],[1,NaN],[1,Infinity],[1,1.5],[2,"3"]]){
    const state=importStatus(true,"copying",received,total);
    assert.equal(state.percent,undefined);
    assert(!state.bytes?.includes("/"));
  }
  assert.equal(importStatus(false,"copying",42).bytes,"42 B copied");
});
test("a completed byte counter does not measure indexing, verification, saving or refresh",()=>{
  for(const zh of [true,false]){
    for(const stage of ["connecting","checking","indexing","verifying","saving","listing","done","other",null]){
      const state=importStatus(zh,stage,100,100);
      assert.equal(state.percent,undefined);
      assert.equal(state.bytes,undefined);
      assert(!state.label.includes("%")&&!state.detail.includes("%"));
    }
    assert.match(importStatus(zh,"indexing").detail,zh?/无法取消/:/cannot be cancelled/);
    assert.match(importStatus(zh,"verifying").detail,zh?/校验值/:/checksum/);
    assert.equal(importStatus(zh,"done").stage,"waiting");
  }
});
