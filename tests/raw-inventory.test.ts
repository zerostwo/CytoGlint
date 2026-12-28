import test from "node:test";
import assert from "node:assert/strict";
import type {Entry} from "../src/library";
import {rawInventory,adjacentRecord,recordName,remainingRecords} from "../src/raw-inventory.ts";

const file={id:"file",digest:"rev",path:"folder/test.ncf",samples:[
  {id:"3",name:"T",events:10},{id:"5",name:"T",events:10,error:"missing"},{id:"7",name:"T",events:20}
]} as Entry;
const loaded=new Map([["file/7","A"],["file/3","B"]]);
const sources=["3","7"].map(sample=>({id:file.id,sample,sha:file.digest}));
const w={samples:[{id:"A"},{id:"B"}],active_id:"A"};

test("raw inventory keeps source order and traverses unopened records, skipping errors",()=>{
  const list=rawInventory(file,loaded,sources,{...w,samples:[w.samples[0]]});
  assert.deepEqual(list.rows.map(r=>r.tube.id),["3","5","7"]);
  assert.equal(list.loaded,1);
  assert.equal(list.active?.tube.id,"7");
  assert.equal(adjacentRecord(list,-1)?.id,"3");
  assert.equal(adjacentRecord(list,1),undefined);
  const first=rawInventory(file,loaded,sources,{...w,active_id:"B"});
  assert.equal(adjacentRecord(first,1)?.id,"7");
  assert.equal(adjacentRecord(first,-1),undefined);
});

test("raw inventory cannot relink deleted, ambiguous, or stale SDs",()=>{
  const stale=rawInventory({...file,digest:"updated"},loaded,sources,w);
  assert.equal(stale.active,undefined);
  assert.equal(stale.loaded,0);
  assert.equal(adjacentRecord(stale,1),undefined);
  const conflict=rawInventory({...file,samples:[...file.samples,file.samples[2]]},loaded,sources,w);
  assert.equal(conflict.active,undefined);
  assert.equal(conflict.loaded,1);
  assert.equal(conflict.rows[2].unavailable,true);
});

test("display omits the generated file suffix and keeps manual edits",()=>{
  assert.equal(recordName(file,file.samples[0],"T · SD 3 · test.ncf"),"T");
  assert.equal(recordName(file,file.samples[0],"edited · SD 7 · test.ncf"),"edited · SD 7 · test.ncf");
});

test("load all skips opened and unavailable records and supports resuming",()=>{
  const list=rawInventory(file,loaded,sources,{...w,samples:[w.samples[0]]});
  assert.deepEqual(remainingRecords(list).map(t=>t.id),["3"]);
  assert.deepEqual(remainingRecords(rawInventory(file,loaded,sources,w)),[]);
});
