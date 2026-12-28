import { test } from "node:test";
import assert from "node:assert/strict";
import { gateArchiveScope } from "../src/gate-archive-scope.ts";
import { gateFiles, nameGateFiles, type GateFile } from "../src/gate-archive.ts";
import { writeGatingFolder } from "../src/gate-file-output.ts";
import type { BlankRow } from "../src/plate-plans.ts";
import type { Workspace, ExperimentHierarchy } from "../src/types.ts";

const hierarchy: ExperimentHierarchy = { name: "SYNTHETIC", nodes: [
  {id:"g",name:"A",parent_id:null,kind:"group",sample_ids:[],control:null},
  {id:"n",name:"B",parent_id:"g",kind:"group",sample_ids:[],control:null},
  {id:"x",name:"Twin",parent_id:"n",kind:"specimen",sample_ids:["real","missing"],control:null},
  {id:"y",name:"Twin",parent_id:null,kind:"specimen",sample_ids:["outside"],control:null},
  {id:"z",name:"Empty",parent_id:"g",kind:"specimen",sample_ids:[],control:null},
]};
const workspace = {
  samples: [{id:"real"},{id:"outside"},{id:"loose"}], experiment_hierarchy: hierarchy,
} as Workspace;
const plans: BlankRow[] = [
  {id:"real",name:"still pending",specimen_id:"x",unplaced:true},
  {id:"orphan",name:"orphan",specimen_id:"deleted",unplaced:true},
  {id:"v",name:"virtual",specimen_name:"Virtual",parent_id:"n",location:{plate:"Plate",well:"D4"}},
  {id:"y",name:"sibling",specimen_id:"y",unplaced:true},
];
test("Gating-ML root keeps unassigned, unloaded and planned IDs separate", () => {
  const scope = gateArchiveScope(workspace, {kind:"root"}, plans);
  assert.deepEqual(scope.ids, ["real","outside","loose","missing"]);
  assert.equal(scope.planned.length,4);
  assert.equal(scope.planned.find(s=>s.id==="orphan")?.path,"");
  assert.equal(scope.title,"SYNTHETIC");
  const [absent]=gateFiles([],hierarchy,["missing"],true);
  assert.equal(absent.error,"未载入");
  assert.equal(absent.unloaded,true);
  assert(!absent.xml);
});
test("Gating-ML marks overlapping branches once, keeps virtual children, excludes namesakes", () => {
  const scope=gateArchiveScope(workspace,{kind:"node",ids:["n","g"]},plans);
  assert.deepEqual(scope.ids,["real","missing"]);
  assert.equal(scope.paths.get("missing"),"A / B / Twin");
  assert.deepEqual(scope.planned.map(s=>[s.id,s.path,s.well]),[
    ["real","A / B / Twin",""], ["v","A / B / Virtual","D4"],
  ]);
  const empty=gateArchiveScope(workspace,{kind:"node",ids:["z"]},plans);
  assert.deepEqual([empty.ids,empty.planned],[[],[]]);
  const direct=gateArchiveScope(workspace,{kind:"sample",ids:["outside","real","outside"]},plans);
  assert.deepEqual(direct.ids,["outside","real"]);
  assert.deepEqual(direct.planned,[]);
});
test("Only valid Gating-ML documents reserve stems, including literal numbered names", () => {
  const rows:GateFile[]=["Tube","Tube","tube","TUBE_2","Tube"].map((sample,i)=>({
    id:String(i),sample,name:"",well:"",specimen:"",count:i?1:0,
    xml:i?"<SYNTHETIC/>":undefined,error:i?undefined:"No gates",
  }));
  const names=nameGateFiles(rows,false,false,".GatingML");
  assert.deepEqual(names.map(f=>f.name),["","Tube.GatingML","tube_3.GatingML","TUBE_2.GatingML","Tube_4.GatingML"]);
  assert.deepEqual(names.map(f=>f.numbered),[false,false,true,false,true]);
});
test("Folder conflict cannot steal the next selected sample's name", async () => {
  const writes:string[]=[];
  const folder={async getFileHandle(name:string,options?:{create:boolean}){
    if(name!=="Tube.GatingML"&&!options?.create)throw new DOMException("missing","NotFoundError");
    return {name,async getFile(){return {size:0}},async createWritable(){
      assert(options?.create);
      return {write(){writes.push(name)},close(){}};
    }};
  }} as unknown as FileSystemDirectoryHandle;
  const recorded:string[]=[];
  await writeGatingFolder(folder,["Tube.GatingML","Tube_2.GatingML"].map(name=>({id:name,name,xml:"<SYNTHETIC/>"})),
    (_,name)=>recorded.push(name));
  assert.deepEqual(recorded,["Tube_3.GatingML","Tube_2.GatingML"]);
  assert.deepEqual(writes,recorded);
});
