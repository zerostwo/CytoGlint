import assert from "node:assert/strict";
import test from "node:test";
import { duplicatePlannedSamples, importOwner, nameColumnPaste } from "../src/work-list.ts";

test("sample names follow the selected visible order including gaps and non-ASCII IDs", () => {
  assert.deepEqual([...nameColumnPaste(["s11","未排孔", "s2"],"  A  \r\n第二组\r\nB\r\n")!],
    [["s11","A"],["未排孔","第二组"],["s2","B"]]);
  assert.equal(nameColumnPaste(["a"],"😺".repeat(120))?.get("a"),"😺".repeat(120));
});

test("name paste is all or nothing, with no hidden-range expansion or extra columns", () => {
  for (const text of ["", "A", "A\nB\nC", "\tA\nB", "A\n B\tC", "A\n\n", "A\n\u0000B",
                      "A\nB\n\n", "A\n"+"😺".repeat(121), "A\n"+"x".repeat(1_000_000)])
    assert.equal(nameColumnPaste(["s1","s2"],text), undefined);
  assert.equal(nameColumnPaste(["s1","s1"],"a\nb"), undefined);
  assert.equal(nameColumnPaste([],""), undefined);
});

import type { Workspace } from "../src/types";
import type { BlankRow } from "../src/plate-plans.ts";
import type { AnalysisTemplate } from "../src/template-file.ts";

const workspace = {
  samples: [{id:"a",name:"Alpha 1"}],
  experiment_hierarchy:{nodes:[{id:"last",kind:"specimen",sample_ids:["a"]}]},
} as Workspace;
const template = { plots: [], gates: [] } as unknown as AnalysisTemplate;
const pending: BlankRow[] = [
  {id:"p", name:"Alpha", specimen_name:"First", location:{plate:"P",well:"A2"}, note:"Local",
    keywords:{Batch:"12",PLATE_BARCODE:"private"}, template},
  {id:"q", name:"Beta", specimen_name:"First", unplaced:true,
    follow:{source:"a",matrix:true,report:true,skipGroup:false}},
  {id:"r", name:"ALPHA 2", specimen_id:"last", unplaced:true},
];

test("planned copies append to the last owner in list order and use independent editable keywords", () => {
  const before = structuredClone(pending);
  const copies = duplicatePlannedSamples(workspace, pending, ["q","p"], "new", en=>en);
  assert.deepEqual(copies,[
    {id:"new-0",name:"Alpha 3",specimen_id:"last",unplaced:true,keywords:{Batch:"12"},template},
    {id:"new-1",name:"Beta 1",specimen_id:"last",unplaced:true},
  ]);
  assert.equal(copies[0].template,template);
  copies[0].keywords!.Batch="Edited";
  assert.deepEqual(pending,before);
});

test("a virtual final specimen keeps its parent, even if hidden by the selection filter", () => {
  const rows: BlankRow[] = [...pending,{id:"s",name:"Alpha 1",specimen_name:"New",parent_id:"G",unplaced:true}];
  const copies = duplicatePlannedSamples(workspace, rows, ["p"], "batch", en=>en);
  assert.deepEqual(copies,[{id:"batch-0",name:"Alpha 2",specimen_name:"New",parent_id:"G",
    unplaced:true,keywords:{Batch:"12"},template}]);
});

test("an empty, stale, repeated or over-capacity selection creates no partial planned copies", () => {
  for (const ids of [[],["gone"],["p","gone"],["q","q"]])
    assert.throws(()=>duplicatePlannedSamples(workspace,pending,ids,"batch",en=>en), /Check the selected/);
  const full = Array.from({length:4096},(_,i)=>({...pending[0],id:String(i)}));
  assert.throws(()=>duplicatePlannedSamples(workspace,full,["0"],"batch",(_,zh)=>zh),/4,096 个孔/);
});

test("work-list template target follows selected rows and never carries over a well or linked settings", () => {
  const row = (id: string) => pending.find(r => r.id === id);
  assert.deepEqual(importOwner(["p", "q"], row), {specimen_name:"First"});
  assert.deepEqual(importOwner(["r"], row), {specimen_id:"last"});
  assert.equal(importOwner(["p", "r"], row), null);
  assert.equal(importOwner(["p", "missing"], row), null);
  assert.equal(importOwner([], row), undefined);
});

test("identically named pending specimens under different groups require a destination", () => {
  const row = (id: string) => ({specimen_name:"Same", parent_id:id});
  assert.equal(importOwner(["g1","g2"], row), null);
  assert.deepEqual(importOwner(["g2"], row), {specimen_name:"Same", parent_id:"g2"});
});
