import test from "node:test";
import assert from "node:assert/strict";
import { scopeSummary } from "../src/scope-summary.ts";
import type { Gate } from "../src/types";
const format = (n: number|null|undefined, ok: boolean|undefined, digits:number, suffix = "") =>
  ok === false ? "N/A" : n == null ? "—" : n.toFixed(digits) + suffix;
const root = {name:"Both", id:"logic", parent_id:null, count:70, percent_parent:70} as Gate;
const child = {name:"Child", id:"c", parent_id:"logic", count:42, percent_parent:60} as Gate;
const sample = {events:100,gates:[root,child]};
test("all events and root gate have no extra parent count",()=>{
  assert.deepEqual(scopeSummary(sample,undefined,false,format),{count:"All events 100",fraction:"",total:""});
  assert.deepEqual(scopeSummary(sample,root,true,format),{count:"Both · 70",fraction:"占全部 70.00%",total:"全部事件 100"});
});
test("nested percentage belongs to the actual named parent, total is separately labelled",()=>{
  assert.deepEqual(scopeSummary(sample,child,false,format),{count:"Child · 42",fraction:"60.00% of parent Both (70)",total:"All events 100"});
  assert.equal(scopeSummary(sample,child,true,format).fraction,"占父群 Both (70) 的 60.00%");
});
test("clearing a name does not drop its identity or substitute the total for an unnamed parent",()=>{
  const gates=sample.gates.map(g=>({...g,name:""}));
  assert.deepEqual(scopeSummary({...sample,gates},gates[1],false,format),
    {count:"c · 42",fraction:"60.00% of parent logic (70)",total:"All events 100"});
});
test("missing or unavailable parent never borrows the total, zero and unavailable are distinct",()=>{
  assert.equal(scopeSummary({...sample,gates:[]},child,false,format).fraction,"60.00% of parent Unknown (N/A)");
  assert.equal(scopeSummary({...sample,gates:[{...root,available:false}]},child,false,format).fraction,"60.00% of parent Both (N/A)");
  assert.equal(scopeSummary({...sample,gates:[{...root,count:0}]},{...child,percent_parent:null},false,format).fraction,"— of parent Both (0)");
});
