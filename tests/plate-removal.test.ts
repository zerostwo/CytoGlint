import test from "node:test";
import assert from "node:assert/strict";
import { plateRemoval, type PlateRemovalRequest } from "../src/plate-removal.ts";
import type { BlankRow } from "../src/plate-plans.ts";
import type { Workspace } from "../src/types";

const rows: BlankRow[] = [
  { id: "p1", name: "P", location: { plate: "one", well: "A2" } },
  { id: "u1", name: "P", unplaced: true },
  { id: "p2", name: "P", location: { plate: "two", well: "A2" } },
  { id: "u2", name: "P", unplaced: true },
  { id: "p3", name: "P", location: { plate: "one", well: "A3" } },
];
const workspace = { samples: ["s1","s2","s3"].map((id,i)=>({
  id, events: i+1, name: "Shared", location: {plate:i===2?"two":"one",well:"A1"},
})) } as Workspace;
const cells = [{ well: "A3", planned: "p3" }, { well: "A1", sample: "s2" },
  { well: "A2", planned: "p1" }, {well:"A4"}];
const resolve = (selected: PlateRemovalRequest["cells"], list=rows, active=workspace) =>
  plateRemoval(active, list, {plate:"one", cells:selected},new Map(),false);

test("one tube per well and explicit reservations in plate order, preserving other plates and work list order",()=>{
  const copy = structuredClone([workspace,rows]);
  const next=resolve(cells);
  assert.equal(next.hidden,1);
  assert.equal(next.empty,1);
  assert.deepEqual(next.items.map(r=>r.id),["p3","s2","p1"]);
  assert.deepEqual(next.targets.map(r=>r.events),[2]);
  assert.deepEqual(next.remaining,[rows[1],rows[2],rows[3]]);
  assert.deepEqual([workspace,rows],copy);
});

test("missing, changed, ambiguous or hidden targets invalidate the entire preview",()=>{
  for(const bad of [
    { well:"A1" }, { well:"A1", sample:"s3" }, { well:"A2" }, { well:"A2",planned:"p2" },
    { well:"A4",planned:"u1" }, { well:"A4",sample:"s2" }, {well:"A03"}, {well:"Q1"},
  ]) assert.throws(()=>resolve([cells[0],bad]));
  assert.throws(()=>resolve([...cells,cells[0]]));
  assert.throws(()=>resolve(cells,[...rows,rows[0]]));
  assert.throws(()=>resolve(cells,[...rows,{...rows[0],id:"other"}]));
  assert.throws(()=>resolve(cells,[...rows,{id:"conflict",name:"",location:{plate:"one",well:"A1"}}]));
  assert.throws(()=>resolve(cells,rows,{...workspace,samples:[...workspace.samples,workspace.samples[1]]}));
});

test("read-only acquisitions and reserved controls cannot be removed with ordinary wells",()=>{
  assert.throws(()=>resolve(cells,rows,{...workspace,ncf_ordinary_restoration:{}} as Workspace));
  assert.throws(()=>resolve(cells,rows,{...workspace,ncf_spectral_restoration:{}} as Workspace));
  assert.throws(()=>plateRemoval(workspace,rows,{plate:"one",cells},new Map([["p1",[]]]),false),/controls/);
  assert.throws(()=>resolve([{well:"A4"}]));
  const plans=resolve([cells[0],cells[2],cells[3]]);
  assert.deepEqual(plans.targets,[]);
  assert.equal(plans.planned.length,2);
  assert.equal(plans.empty,1);
});
