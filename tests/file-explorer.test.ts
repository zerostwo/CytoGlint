import test from "node:test";
import assert from "node:assert/strict";
import type {Entry,Library,Revision} from "../src/library";
import {preparationError,preparationStatus} from "../src/library-preparation.ts";
import {directory,FilePreparations,resolveLaunch,rowsFor,targetFor,targetUrl,usable} from "../src/file-explorer-model.ts";

const sha = "c".repeat(64), id = "a".repeat(64);
const ncf: Entry = {id,path:"Lab/A/Panel 2.NCF",folder:"a".repeat(20),online:1,cached:true,
  digest:sha,size:123,modified:"",version:"1",samples:[
    {id:"1",events:0,error:"bad"},{id:"2",name:"Sample",events:100},{id:"6",name:"Other",events:42}
  ]};
const fcs: Entry = {...ncf,id:"f".repeat(64),path:"Lab/A/Panel 10.fcs",samples:[{id:"fcs",events:5}]};
const source = {id,sha,sample:"6",server_well:true};
const version: Revision = {id:"b".repeat(32),name:"Revision",stamp:123,sha,size:456,sources:[source]};
const lib: Library = {files:[ncf,fcs,{...ncf,id:"d".repeat(64),online:0}],
  saved:[version],server_compute:true,edits:[{id,sample:"2",displayName:"Alias",data:{tags:"Review"},
    rev:2,owner:"",stamp:42}],owner:"",mode:"local",connected:true,connecting:false,scan:{running:false,message:"",time:0}};

test("Home, nested directories, archived versions and highlighted files use distinct stable identities",()=>{
  const {root,folders,visible} = directory(lib,[source],undefined,false);
  const child = folders.get("/Lab/A")!;
  assert.equal(child.parent?.path,"Lab");
  assert.equal(child.parent?.parent,root);
  assert.equal(child.path,"Lab / A");
  assert.deepEqual(child.items.map(n=>n.label),["Panel 2.NCF","Panel 10.fcs"]);
  assert.deepEqual(child.items.map(n=>n.current),[true,false]);
  assert.equal(folders.get("archive/Lab/A")?.items[0].current,false);
  assert.equal(folders.get("saved")?.items[0].current,false);
  assert.deepEqual(rowsFor(root,visible,"").filter(row=>row.depth===2).map(row=>row.label),child.items.map(n=>n.label));
  const after = directory(lib,[{...source,sha:"e".repeat(64)}],version.id,true);
  assert.equal(after.folders.get("/Lab/A")?.items[0].current,false);
  assert.equal(after.folders.get("saved")?.items[0].current,true);
});
test("Filtered results preserve folder state, acquisition aliases and numeric order",()=>{
  const {root,folders} = directory(lib,[],undefined,false);
  const open = new Set<string>();
  assert.deepEqual(rowsFor(root,open,"aLiAS").map(r=>r.label),["Lab","A","Panel 2.NCF"]);
  assert.deepEqual(rowsFor(folders.get("/Lab")!,open,"review").map(r=>r.label),["A","Panel 2.NCF"]);
  assert.equal(open.size,0);
  assert.deepEqual(rowsFor(root,open,"missing"),[]);
  const item = rowsFor(root,open,"Alias").at(-1)!;
  open.add(item.key);
  const rows = rowsFor(root,open,"alias");
  assert.equal(rows.at(-2)?.label,"SD 2 · Alias");
  assert.equal(targetFor(rows.at(-3)!,[]),undefined);
  assert.deepEqual(targetFor(item,[]),{file:ncf,tube:ncf.samples[1]});
  assert.deepEqual(targetFor(item,[source]),{file:ncf,tube:ncf.samples[2]});
  assert.deepEqual(targetFor(rows.at(-2)!,[source]),{file:ncf,tube:ncf.samples[1]});
});
test("Searching a large NCF narrows the file action as well as its children",()=>{
  const samples=Array.from({length:10000},(_,i)=>({id:String(i+1),name:"Record "+(i+1),events:64}));
  const file={...ncf,path:"Many.ncf",samples};
  const {root}=directory({...lib,files:[file],saved:[]},[source],undefined,false);
  const open=new Set(["f:"+id]);
  const rows=rowsFor(root,open,"SD 9999");
  assert.deepEqual(rows.map(row=>row.label),["Many.ncf","SD 9999 · Record 9999"]);
  for(const row of rows) assert.deepEqual(targetFor(row,[source]),{file,tube:samples[9998]});
  assert.equal(rowsFor(root,open,"alias")[1].tube,samples[1]);
  assert.equal(rowsFor(root,open,"many.ncf").length,10001);
  assert.equal(rowsFor(root,new Set(),"record 9999").length,1);
  assert.equal(rowsFor(root,open,"SD 10001").length,0);
});
test("Only a verified saved NCF well routes to the computation entry",()=>{
  const url = (l: Library) => targetUrl({revision:version},l);
  assert.equal(url(lib),"/?ncf="+id+"&sd=6&sha="+sha+"&revision="+version.id);
  assert.equal(targetUrl({file:ncf,tube:ncf.samples[1]},lib),"/?ncf="+id+"&sd=2&sha="+sha);
  for(const change of [{server_compute:false},{files:[{...ncf,cached:false}]},{files:[{...ncf,digest:"e".repeat(64)}]},
    {files:[{...ncf,samples:ncf.samples.slice(0,2)}]}])
    assert.equal(url({...lib,...change}),"/?explorer=revision&id="+version.id+"&sha="+sha);
});
test("Isolated opens recheck authorization, digest, type, error and cache status",()=>{
  const params = (url:string) => new URL(url,"https://example.invalid/").searchParams;
  const f = {file:fcs,tube:fcs.samples[0]};
  const query = params(targetUrl(f,lib));
  assert.deepEqual(resolveLaunch(query,lib),f);
  assert.deepEqual(resolveLaunch(params(targetUrl({revision:version},{...lib,server_compute:false})),lib),{revision:version});
  for(const files of [[],[{...fcs,digest:"d".repeat(64)}],[{...fcs,cached:false}],[{...fcs,path:"wrong.ncf"}],
    [{...fcs,samples:[{...f.tube,error:"bad"}]}]]) assert.equal(resolveLaunch(query,{...lib,files}),undefined);
  assert.equal(usable(ncf,{...ncf.samples[1],id:"../"}),false);
  query.append("id",fcs.id);
  assert.equal(resolveLaunch(query,lib),undefined);
});

const unprepared: Entry = {...fcs,cached:false,digest:"",samples:[]};
const loading: Entry = {...unprepared,job:{state:"loading",bytes:0}};
const failed: Entry = {...unprepared,cached:true,job:{
  state:"error",code:"fcs_text",message:"/private/sample.fcs?auth=secret",bytes:123,
}};

test("pending opens use request order, coalesce repeats, and never follow another tab's preparation",()=>{
  const jobs = new FilePreparations();
  const other = {...fcs,id:"b".repeat(64),digest:"e".repeat(64),path:"Lab/A/Other.FCS"};
  assert.equal(jobs.take([fcs,other]),undefined);
  const first = jobs.start(unprepared)!;
  assert.equal(jobs.start(unprepared),undefined);
  jobs.start({...unprepared,id:other.id,path:other.path})!.posted = true;
  assert.equal(jobs.take([other,fcs]),undefined); // Listing predates the first POST.
  first.posted = true;
  assert.equal(jobs.take([other,loading]),undefined);
  assert.deepEqual(jobs.take([other,fcs]),{file:fcs,tube:fcs.samples[0]});
  assert.equal(jobs.count,1);
  assert.deepEqual(jobs.take([other,fcs]),{file:other,tube:other.samples[0]});
  assert.equal(jobs.take([other,fcs]),undefined);
  jobs.start({...ncf,samples:[],cached:false})!.posted=true;
  assert.equal(jobs.take([ncf]),undefined);
  assert.equal(jobs.count,0);
});

test("failed preparation, cancellation and unmount drop pending opens even if a late result succeeds",()=>{
  const jobs = new FilePreparations();
  jobs.start(unprepared)!.posted=true;
  assert.equal(usable({...fcs,job:failed.job},fcs.samples[0]),false);
  assert.equal(usable({...fcs,job:loading.job},fcs.samples[0]),false);
  assert.equal(jobs.take([failed]),undefined);
  assert.equal(jobs.take([fcs]),undefined);
  const stale = jobs.start(failed)!;
  jobs.cancel(failed.id);
  assert.ok(stale.controller.signal.aborted && jobs.stopped.has(failed.id));
  const retry = jobs.start(failed)!;
  assert.ok(!jobs.stopped.has(failed.id));
  stale.posted = true;
  assert.equal(jobs.take([fcs]),undefined);
  retry.posted = true;
  assert.deepEqual(jobs.take([fcs]),{file:fcs,tube:fcs.samples[0]});
  const pending = jobs.start(unprepared)!;
  jobs.clear();
  assert.ok(pending.controller.signal.aborted);
  assert.equal(jobs.take([fcs]),undefined);
});

test("opening after preparation rejects replaced, unverified, mismatched or ambiguous files",()=>{
  for (const files of [[], ...[
    {id:"e".repeat(64)}, {version:"2"}, {size:124}, {online:0}, {cached:false}, {digest:""},
    {digest:"b".repeat(64)}, {path:"wrong.ncf"}, {samples:[]}, {samples:[...fcs.samples,...fcs.samples]},
    {samples:[{...fcs.samples[0],error:"bad"}]}, {samples:[{id:"2",events:123}]},
  ].map(change=>[{...fcs,...change}])]) {
    const jobs = new FilePreparations();
    jobs.start({...unprepared,digest:sha})!.posted = true;
    assert.equal(jobs.take(files),"changed");
    assert.equal(jobs.take([fcs]),undefined);
  }
});

test("preparation progress and recovery hints are local, actionable, and never echo server data",()=>{
  assert.match(preparationStatus(loading,false),/Preparing/);
  assert.equal(preparationStatus({...loading,job:{state:"loading",bytes:123}},false),"Reading sample list…");
  assert.match(preparationStatus(failed,false),/UTF-8/);
  assert.match(preparationStatus(failed,true),/关键字/);
  for (const zh of [true,false]) {
    const generic=preparationError(undefined,zh);
    for (const code of ["__proto__","toString",failed.job!.message,null,undefined]) {
      const job = {...failed.job!,code:code ?? undefined};
      assert.equal(preparationStatus({...failed,job},zh),generic);
    }
    for(const code of ["auth_expired","source_changed","download_failed","low_space","invalid_size",
      "integrity_failed","storage_failed","inventory_failed","inventory_unavailable","inventory_timeout",
      "fcs_text","fcs_data","fcs_unsupported","fcs_too_large","fcs_invalid"]) {
      const text=preparationStatus({...failed,job:{...failed.job!,code}},zh);
      assert.notEqual(text,generic);
      assert.doesNotMatch(text,/private|sample\.fcs|auth=secret/);
    }
  }
});
