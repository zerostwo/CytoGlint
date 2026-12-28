import { test } from "node:test";
import assert from "node:assert/strict";
import { importReceipt, linkedTo, publishedGroups, reasonLabel } from "../src/compensation-inheritance.ts";
import type { Workspace, ExperimentNode } from "../src/types";

function experiment() {
  return {
    explicit_experiment_hierarchy: true,
    experiment_hierarchy: {
      name:"Experiment",
      nodes:[
        {id:"root",kind:"specimen",name:"Top",sample_ids:[],parent_id:null,control:null},
        {id:"g",kind:"group",name:"Series",sample_ids:[],parent_id:null,control:null},
        {id:"h",kind:"group",name:"Nested",sample_ids:[],parent_id:"g",control:null},
        {id:"p",kind:"specimen",name:"Pair",sample_ids:["s2"],parent_id:"h",control:null},
        {id:"a",kind:"specimen",name:"Control",sample_ids:["s1"],parent_id:"g",
          scope_enabled:true,control:{kind:"ordinary",source_id:"s1"}},
      ] as ExperimentNode[]
    },
    samples:[{id:"s1",name:"Control.fcs"},{id:"s2",name:"New.fcs",compensation_source_id:"s1"}],
  } as unknown as Workspace;
}

test("preview resolves the published group at the final specimen and ignores control specimens", () => {
  const w = experiment();
  const p = publishedGroups(w);
  assert.equal(p.forSample("s2")?.id,"s1");
  assert.equal(p.forSample("s1"),undefined);
  assert.equal(p.forPlacement({specimen_id:"p",parent_id:null})?.name,"Control.fcs");
  assert.equal(p.forPlacement({parent_id:"h"})?.id,"s1");
  assert.equal(p.forPlacement({specimen_id:"root"}),undefined);
  assert.equal(p.forPlacement({specimen_id:"missing"}),undefined);
  assert.equal(p.forPlacement({parent_id:"p"}),undefined);
});

test("implicit, disabled, overlapping and cyclic scopes never announce inheritance", () => {
  const w = experiment();
  assert.equal(publishedGroups({...w,explicit_experiment_hierarchy:false}).forSample("s2"),undefined);
  const nodes=w.experiment_hierarchy!.nodes;
  nodes[4].scope_enabled=false;
  assert.equal(publishedGroups(w).forSample("s2"),undefined);
  nodes[4].scope_enabled=true;
  nodes.push({...nodes[4], id:"other", parent_id:null});
  assert.equal(publishedGroups(w).forSample("s2"),undefined);
  nodes.pop();
  nodes[1].parent_id="h";
  assert.equal(publishedGroups(w).forSample("s2"),undefined);
});

test("an aggregate reports its own name and link id, never an arbitrary donor", () => {
  const w=experiment();
  const source=w.experiment_hierarchy!.nodes[4];
  source.control={kind:"ordinary_specimen",specimen_id:"panel"};
  source.name="Panel";
  w.samples[1].compensation_source_id=null;
  w.samples[1].ordinary_source={specimen_id:"panel"};
  const group=publishedGroups(w).forSample("s2");
  assert.equal(group?.name,"Panel");
  assert.equal(group?.id,"specimen:panel");
  assert.equal(linkedTo(w.samples[1]),group?.id);
});

test("undo is limited to the exact response and matching link targets", () => {
  const w=experiment();
  w.compensation_inheritance=[{sample_id:"s2", source_id:"s1",status:"linked",unknown:true}];
  w.can_undo_inheritance=true;
  const receipt=importReceipt(w);
  assert.equal(receipt?.initial?.deref(),w);
  const next={...w,compensation_inheritance:undefined};
  assert.equal(importReceipt(next,receipt),receipt);
  assert.notEqual(receipt?.initial?.deref(),next);
  assert.equal(importReceipt({...next,samples:[]},receipt),undefined);
  w.samples[1].compensation_source_id=null;
  assert.equal(importReceipt(w)?.initial,undefined);
  w.compensation_inheritance.push({...w.compensation_inheritance[0]});
  assert.equal(importReceipt(w),undefined);
});

test("unverified gains and rejected links have distinct reasons in both languages", () => {
  const row = {sample_id:"s2", source_id:"s1",status:"linked" as const,unknown:true};
  assert.match(reasonLabel(row,true),/未核实/);
  assert.match(reasonLabel(row,false),/unverified/);
  for(const zh of [false,true]){
    const labels = new Set((["gain","channel","matrix","source","mixed","apply","unsupported"] as const).map(reason=>
      reasonLabel({...row,status:"review",reason},zh)));
    assert.equal(labels.size,7);
  }
});
