import assert from "node:assert/strict";
import { test } from "node:test";
import type { Workspace } from "../src/types";
import { leafKey, leafKind, resolveLeaves, type LeafSelection } from "../src/tree-leaves.ts";

function fixture() {
  return {samples:["a:1","b"].map(id=>({id,plots:[{id:"p",name:"Overview"}],
    gates:[{id:"g",shape:{}},{id:"logic",logic:{}},{id:"qc",quality:{}}]}))} as unknown as Workspace;
}

test("plot identities include the sample and never use the title",()=>{
  const w=fixture(), [a,b]=w.samples;
  const keys=w.samples.map(sample=>leafKey({sample,plot:sample.plots[0]}));
  const selection:LeafSelection={kind:"plot",keys,anchor:keys[0]};
  assert.equal(resolveLeaves(w,selection).size,2);
  assert.equal(resolveLeaves(w,selection).get(keys[1])?.sample,b);
  a.plots=[];
  assert.equal(resolveLeaves(w,selection).size,0);
});

test("gate selection never mixes regular, logical and QC items, or survives a session replacement",()=>{
  const w=fixture(), session={};
  const keys=w.samples.map(sample=>leafKey({sample,gate:sample.gates[0]}));
  const chosen:LeafSelection={kind:"gate",keys,anchor:keys[0],session};
  assert.equal(resolveLeaves(w,chosen,session).size,2);
  assert.equal(resolveLeaves(w,chosen,{}).size,0);
  assert.equal(resolveLeaves(w,{...chosen,keys:[keys[0],keys[0]]},session).size,0);
  const sample=w.samples[0];
  assert.deepEqual(sample.gates.map(gate=>leafKind({gate})),["gate","logical","quality"]);
  for(const gate of sample.gates.slice(1)){
    const mixed={...chosen,keys:[keys[0],leafKey({sample,gate})]};
    assert.equal(resolveLeaves(w,mixed,session).size,0);
  }
});
