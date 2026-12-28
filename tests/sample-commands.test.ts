import test from "node:test";
import assert from "node:assert/strict";
import { sampleCommands, filterSamples, blankChoices, sampleNavigationLabels } from "../src/sample-commands.ts";
import { rawInventory, adjacentRecord } from "../src/raw-inventory.ts";
import type { Entry } from "../src/library.ts";
import type { Workspace } from "../src/types.ts";
import type { Acquisition } from "../src/ncf-data.ts";

const fixture = {
  samples: [
    {id:"s1", name:"Control", sourceName:"Original_1", events:425, location:{plate:"Plate 2",well:"A1"}},
    {id:"s2", name:"Control", events:575, location:{plate:"Plate 1",well:"A1"}},
    {id:"s3", name:"Control", events:0}
  ],
  active_id:"s1",
  experiment_hierarchy:{nodes:[
    {kind:"group", name:"Batch A", parent_id:null, id:"g", sample_ids:[]},
    {kind:"specimen", name:"Controls", parent_id:"g", id:"a", sample_ids:["s2"], control:{}},
    {kind:"specimen", name:"Case", parent_id:"g", id:"b", sample_ids:["s1"]},
  ]},
} as unknown as Workspace;
test("raw NCF navigation identifies source arrows and a separate loaded-sample count",()=>{
  for (const zh of [true,false]) {
    const raw=sampleNavigationLabels(zh,false,true);
    assert.equal(raw.previous,zh ? "上一条原始记录" : "Previous raw record");
    assert.equal(raw.next,zh ? "下一条原始记录" : "Next raw record");
    assert.equal(raw.picker,zh ? "切换已载入样本" : "Switch loaded sample");
    assert.equal(raw.countPrefix+"1/2",zh ? "已载入 1/2" : "Loaded 1/2");
    const plate=sampleNavigationLabels(zh,true);
    assert.equal(plate.picker,zh ? "切换采集记录" : "Switch acquisition");
    assert.equal(plate.countPrefix+"1/4","NCF 1/4");
    assert.deepEqual(sampleNavigationLabels(zh,true,true),plate);
    const regular=sampleNavigationLabels(zh,false);
    assert.equal(regular.countPrefix,"");
    assert.equal(regular.picker,zh ? "切换当前样本" : "Switch active sample");
  }
});
test("raw NCF arrows follow the next readable SD while the picker keeps loaded IDs and names",()=>{
  const file={id:"file",digest:"rev",path:"Folder/Test.ncf",samples:[{id:"1"},{id:"2"},{id:"3",error:"unreadable"},{id:"4"}]} as unknown as Entry;
  const w={active_id:"s1",samples:[
    {id:"s4",name:"Shared",sourceName:"Tube · SD 4 · Test.ncf",events:30},
    {id:"s1",name:"Shared",sourceName:"Tube · SD 1 · Test.ncf",events:20},
  ]} as unknown as Workspace;
  const origins=["1","4"].map(sample=>({id:file.id,sha:file.digest,sample}));
  const inventory=rawInventory(file,new Map([["file/1","s1"],["file/4","s4"]]),origins,w);
  const {rows,index}=sampleCommands(w,undefined,undefined,inventory);
  assert.equal(rows[index].id,"s1");
  assert.deepEqual(rows.map(row=>row.label),["SD 4 · Shared","SD 1 · Shared"]);
  assert.deepEqual(filterSamples(rows,"Tube Test.ncf"),rows);
  assert.deepEqual(rows.map(row=>row.id),["s4","s1"]);
  assert.deepEqual(filterSamples(rows,"SD 2"),[]);
  assert.deepEqual(filterSamples(rows,"Shared SD 4"),[rows[0]]);
  assert.equal(adjacentRecord(inventory,-1),undefined);
  assert.equal(adjacentRecord(inventory,1)?.id,"2");
});
test("source identifiers stay visible after a rename and are never inferred from a matching sample name",()=>{
  const w=structuredClone(fixture);
  const file={id:"raw",digest:"rev",path:"Group/Source.ncf",samples:[
    {id:"42",events:425,name:"Control"},{id:"8",events:575,name:"Control"},
  ]} as Entry;
  w.samples[0].name="Control · SD 42 · Source.ncf";
  w.samples[0].sourceName=undefined;
  const loaded=new Map([["raw/42","s1"],["raw/8","s2"]]);
  const origins=[{id:"raw",sample:"42",sha:"rev"},{id:"raw",sample:"8",sha:"older"}];
  const inventory=rawInventory(file,loaded,origins,w);
  const mapped=()=>sampleCommands(w,undefined,undefined,inventory).rows;
  const rows=mapped();
  assert.equal(rows[1].label,"SD 42 · Control · A1");
  assert.deepEqual(filterSamples(rows,"Source.ncf SD42"),[rows[1]]);
  assert.deepEqual(filterSamples(rows,"SD 8"),[]);
  assert.equal(rows[0].label,"A1 · Control"); // stale revision
  assert.equal(rows[2].label,"3 · Control"); // unrelated sample
  w.samples[0].name="Edited";
  assert.equal(mapped()[1].label,"SD 42 · Edited · A1");
  inventory.rows[1].sampleId="s1";
  assert.equal(mapped()[1].label,"A1 · Edited"); // ambiguous link
});
test("ribbon follows tree order and searches duplicate names, original names, plate, well and path",()=>{
  const c=sampleCommands(fixture);
  assert.equal(c.index,1);
  assert.equal(c.specimen,"b");
  assert.deepEqual(c.rows.map(r=>r.id),["s2","s1","s3"]);
  assert.deepEqual(filterSamples(c.rows," A1   batch case CONTROL "),[c.rows[1]]);
  assert.deepEqual(filterSamples(c.rows,"original_1"),[c.rows[1]]);
  assert.deepEqual(filterSamples(c.rows,"Plate 2"),[c.rows[1]]);
  assert.equal(filterSamples(c.rows,"Control").length,3);
  assert.equal(filterSamples(c.rows,"No match").length,0);
  assert.equal(filterSamples(c.rows,"    "),c.rows);
  assert.equal(sampleCommands({...fixture,active_id:"s2"}).specimen,undefined);
  assert.equal(sampleCommands({...fixture,active_id:"s3"}).specimen,undefined);
});
test("NCF picker selects by acquisition ID, never by sample ID, plate order or name",()=>{
  const acquisitions = [
    {id:"61", well:"C2",group:"First",name:"Ctrl",events:756,channels:["FL2"],labels:["CD45"]},
    {id:"1",well:"B2",group:"Second",name:"Ctrl",events:876,channels:["FL1"],labels:[null]},
  ] as Acquisition[];
  const {rows,index,specimen}=sampleCommands(fixture,{acquisitions,activeId:"1",label:t=>t.name+" renamed"});
  assert.deepEqual(rows.map(r=>r.id),["61","1"]);
  assert.equal(index,1);assert.equal(specimen,undefined);
  assert.deepEqual(filterSamples(rows,"ctrl renamed sd 61"),[rows[0]]);
  assert.deepEqual(filterSamples(rows,"second b2"),[rows[1]]);
  assert.deepEqual(filterSamples(rows,"ctrl"),rows);
  assert.equal(rows[index].count,876);
  assert.deepEqual(filterSamples(rows,"CD45 FL2"),[rows[0]]);
});
test("numeric queries distinguish SD 1 from SD 10 and B2 from B20",()=>{
  const a={id:"1",label:"B2 · Ctrl_1",group:"Visit · SD 1",original:"Ctrl_1",count:22};
  const b={...a,id:"10",label:"B20 · Ctrl_1",group:"Visit · SD 10"};
  assert.deepEqual(filterSamples([a,b],"SD  1"),[a]);
  assert.deepEqual(filterSamples([a,b],"sd1"),[a]);
  assert.deepEqual(filterSamples([a,b],"b2"),[a]);
  assert.deepEqual(filterSamples([a,b],"SD 10"),[b]);
});

test("project plate captions keep the physical key, row identity and tree order intact",()=>{
  const before=structuredClone(fixture);
  const plates=new Map([
    ["Plate 2",{plate:"Plate 2",id:20,name:"同名"}],
    ["Plate 1",{plate:"Plate 1",id:2,name:"同名"}],
  ]);
  const {rows,index}=sampleCommands(fixture,undefined,plates);
  assert.equal(index,1);
  assert.deepEqual(rows.map(row=>row.id),["s2","s1","s3"]);
  assert.equal(rows[0].label,"2 · A1 · Control");
  assert.equal(rows[0].position?.full,"2 · 同名 · A1");
  assert.ok(rows[0].title?.startsWith("2 · 同名 · A1 · Control"));
  assert.equal(rows[1].position?.short,"20 · A1");
  assert.equal(rows[2].position,undefined);
  assert.deepEqual(filterSamples(rows,"同名"),rows.slice(0,2));
  for(const text of ["Plate 2","PLATE   2","plate2","板号 2","孔板2","板2 A1","2 同名"])
    assert.deepEqual(filterSamples(rows,text),[rows[0]],text);
  assert.deepEqual(filterSamples(rows,"Plate 20 A1"),[rows[1]]);
  assert.deepEqual(filterSamples(rows,"Plate 1"),[rows[0]]);
  assert.deepEqual(fixture,before);
});

test("raw mapping keys, display names and specimen numbers remain searchable without leaking other fields",()=>{
  const w=structuredClone(fixture);
  w.samples[0].location={plate:"raw-key",well:"B2"};
  w.samples[1].location={plate:"raw-key-20",well:"B20"};
  const plates=new Map([
    ["raw-key",{plate:"raw-key",id:4,name:""}],
    ["raw-key-20",{plate:"raw-key-20",id:40,name:"Bright run"}],
  ]);
  const {rows}=sampleCommands(w,undefined,plates);
  assert.equal(rows[1].position?.full,"4 · B2");
  assert.doesNotMatch(rows[0].title!,/raw-key/);
  assert.deepEqual(filterSamples(rows,"raw-key-20"),[rows[0]]);
  assert.deepEqual(filterSamples(rows,"Plate 4 B2 original_1"),[rows[1]]);
  assert.deepEqual(filterSamples(rows,"bright run b20"),[rows[0]]);
  assert.deepEqual(filterSamples(rows,"Plate 2"),[]);
  const extra=rows.map((r,i)=>({...r,specimenNumber:"V"+i}));
  assert.deepEqual(filterSamples(extra,"V1 板号4"),[extra[1]]);
  const source={acquisitions:[{id:"61",well:"B2",group:"raw-key",name:"Tube",events:8,channels:["FL2"],labels:["CD45"]}] as Acquisition[],
    activeId:"61",label:(t:Acquisition)=>t.name};
  assert.deepEqual(sampleCommands(w,source,plates),sampleCommands(w,source));
});

test("both sample selectors can search a projected number and detector label",()=>{
  const w=structuredClone(fixture);
  Object.assign(w.samples[0],{channels:[{name:"VL5-A",label:"Test label"}],projectSpecimenNo:"X12"});
  Object.assign(w.samples[1],{projectSpecimenNo:"X123"});
  const before=structuredClone(w);
  const {rows}=sampleCommands(w);
  assert.deepEqual(filterSamples(rows,"x12"),[rows[1]]);
  assert.deepEqual(filterSamples(rows,"test VL5-a plate 2"),[rows[1]]);
  assert.deepEqual(w,before);
});

test("fill targets retain work list order, ID and plate, never inferred by display name",()=>{
  const w=structuredClone(fixture);
  const plates=new Map([["k",{plate:"k",id:2,name:"Project"}]]);
  const rows=blankChoices(w,[
    {id:"reserve1",name:"Shared",specimen_id:"b",location:{plate:"k",well:"A1"}},
    {id:"reserve2",name:"Shared",specimen_name:"Reserve A",parent_id:"g",unplaced:true},
    {id:"reserve3",name:"Shared",specimen_id:"missing",specimen_name:"Case",location:{plate:"k",well:"A10"}}
  ],plates);
  assert.deepEqual(rows.map(r=>r.id),["reserve1","reserve2","reserve3"]);
  assert.deepEqual(filterSamples(rows,"reserve a"),[rows[1]]);
  assert.deepEqual(filterSamples(rows,"Plate 2 A1"),[rows[0]]);
  assert.deepEqual(filterSamples(rows,"batch case"),[rows[0]]);
  assert.deepEqual(filterSamples(rows,"Case"),[rows[0]]);
  assert.deepEqual(filterSamples(rows,"batch"),rows.slice(0,2));
  w.experiment_hierarchy!.nodes[0].parent_id="g";
  const cycle=blankChoices(w,[{id:"b1",name:"A",specimen_id:"b",unplaced:true}]);
  assert.equal(cycle[0].group,"Batch A / Case");
});
