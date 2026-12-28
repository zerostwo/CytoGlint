import test from "node:test";
import assert from "node:assert/strict";
import { experimentOverview, sourceOverview, overviewPage } from "../src/plate-overview.ts";
import type { Workspace } from "../src/types";
import type { Snapshot } from "../src/ncf-data";
import type { BlankRow } from "../src/plate-plans";

const loc = (well:string, plate="A") => ({plate,well});
const w = {
  active_id:"b",
  samples:[
    {id:"a", name:"Same", events:0, location:loc("a01")},
    {id:"b", name:"Same", events:223, location:loc("A1")},
    {id:"c", name:"Unplaced", events:520},
    {id:"d", name:"Original", events:125, location:loc("C3","D")},
  ],
  experiment_hierarchy:{nodes:[{id:"main",parent_id:null,kind:"specimen",name:"Control",sample_ids:["a","b"]}]},
} as unknown as Workspace;
const plans:BlankRow[]=[
  {id:"1",name:"Reserved",location:loc("H12"),specimen_id:"main"},
  {id:"2",name:"Another",location:loc("P24","B"),specimen_name:"Target"},
  {id:"3",name:"Not placed",unplaced:true,specimen_name:"Target"},
];
test("Plate view retains every shared-well tube, planned specimen and sample with zero events",()=>{
  const view=experimentOverview(w,plans);
  const page=overviewPage(view,undefined,undefined,true);
  assert.equal(view.unmapped,2);
  assert.equal(page.plate,"A");
  assert.deepEqual(page.visible.get("A1")!.map(e=>[e.events,e.specimen,e.active]),[[0,"Control",false],[223,"Control",true]]);
  assert.equal(page.visible.get("H12")![0].specimen,"Control");
  const limited=overviewPage(view,"A",undefined,false);
  assert.equal(limited.total,3);
  assert.equal(limited.count,2);
  assert.equal(limited.visible.get("A1")![0].events,0);
  assert.equal(limited.visible.get("H12")![0].events,null);
  assert.equal(page.visible.get("A1")!.length,2);
});
test("Plate view expands to fit every position before filtering and respects valid custom racks",()=>{
  const data=experimentOverview(w,plans);
  const setup=new Map<string,6|"rack24v">([["B",6],["D","rack24v"]]);
  assert.equal(overviewPage(data,"B",setup,false).type,384);
  assert.equal(overviewPage(data,"D",setup,true).type,"rack24v");
  assert.equal(overviewPage(data,"D",setup,false).count,0);
  assert.equal(overviewPage(data,"Missing",setup,true).plate,"A");
});
test("Plate view previews the work list by stable ID, leaving all original owners and locations untouched",()=>{
  const before=structuredClone(w);
  const data=experimentOverview(w,plans,[{sample_id:"b",name:"Renamed",new_specimen:"Changed",location:loc("P24","B")}]);
  assert.equal(data.selected,"B");
  assert.deepEqual(data.plates.get("B")!.get("P24")!.map(e=>[e.name,e.specimen]),[["Renamed","Changed"],["Another","Target"]]);
  assert.equal(data.plates.get("A")!.get("A1")!.length,1);
  assert.deepEqual(w,before);
});
test("Plate view never combines NCF source plates or assigns an invalid acquisition",()=>{
  const data=sourceOverview({samples:[
    {name:"one",well:"B02",id:"1",events:122,group:"G",spec:{plate:"named"}},
    {name:"two",well:"B2",id:"2",events:122,group:"G",spec:{}},
    {name:"bad",well:"Q1",id:"3",events:875,group:"G",spec:{}},
    {name:"third",well:"B2",id:"4",events:90,group:"H",spec:{}},
  ]} as unknown as Snapshot,"2",s=>s.name+" displayed");
  assert.equal(data.unmapped,1);
  assert.equal(data.selected,"");
  assert.equal(data.plates.size,2);
  const page=overviewPage(data,undefined,undefined,true);
  assert.deepEqual(page.visible.get("B2")!.map(e=>[e.acquisition,e.name,e.specimen]),[["2","two displayed","G"],["4","third displayed","H"]]);
  assert.equal(overviewPage(data,"named",undefined,true).total,1);
});
