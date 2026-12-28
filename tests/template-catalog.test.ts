import {test} from "node:test";
import assert from "node:assert/strict";
import {changeCatalog, type Catalog, type Change} from "../src/template-catalog.ts";

const empty: Catalog = {revision:0,folders:[],items:[]};
const save = (id:string,name:string,folder=""):Change => ({
  op:"save",item:{id,name,folder,kind:"table",bytes:2,created:3},text:"{}"
});
const base=changeCatalog(changeCatalog(empty,{op:"createFolder",name:"Panel",folder:""}),save("id","Example"));

test("a template can be moved or renamed without mutating the previous catalog or retaining contents",()=>{
  const moved=changeCatalog(base,{op:"move",id:"id",name:"Panel"});
  const renamed=changeCatalog(moved,{op:"renameFolder",folder:"Panel",name:"New"});
  const final=changeCatalog(renamed,{op:"rename",id:"id",name:"New table"});
  assert.deepEqual(final.items,[{id:"id",name:"New table",kind:"table",folder:"New",bytes:2,created:3}]);
  assert.equal(final.revision,5);
  assert.equal(moved.items[0].folder,"Panel");
  assert.equal(base.items[0].folder,"");
  assert.deepEqual(Object.keys(base.items[0]).sort(),["bytes","created","folder","id","kind","name"]);
});
test("nonempty folders, stale items and invalid names are protected",()=>{
  const both=changeCatalog(base,save("copy","Example","Panel"));
  assert.throws(()=>changeCatalog(both,{op:"deleteFolder",folder:"Panel",name:""}),/occupied/);
  assert.throws(()=>changeCatalog(both,{op:"move",id:"copy",name:""}),/duplicate/);
  assert.throws(()=>changeCatalog(both,{op:"rename",id:"absent",name:"Example"}),/stale/);
  assert.throws(()=>changeCatalog(both,save("extra","EXAMPLE")),/duplicate/);
  for(const name of ["..","../file"," dir","b:a","\0","", "a".repeat(97)])
    assert.throws(()=>changeCatalog(base,save("other",name)),/invalid/);
  const removed=changeCatalog(both,{op:"remove",id:"copy",name:""});
  assert.deepEqual(changeCatalog(removed,{op:"deleteFolder",folder:"Panel",name:""}).folders,[]);
  assert.equal(removed.items.length,1);
});
test("payload size mismatch, bad folder and collisions never replace existing entries",()=>{
  assert.throws(()=>changeCatalog(base,{...save("a","a"),text:"éé"} as Change),/invalid/);
  assert.throws(()=>changeCatalog(base,save("b","file","absent")),/invalid/);
  assert.throws(()=>changeCatalog(base,save("id","another")),/duplicate/);
  assert.equal(base.items[0].name,"Example");
});
