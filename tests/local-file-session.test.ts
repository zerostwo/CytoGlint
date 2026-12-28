import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {test} from "node:test";
import {localMatches,fileTicket} from "../src/local-file-session.ts";
import type {Entry,Library} from "../src/library";
const raw=new Uint8Array(4*1024**2+3).fill(76);
const file=new File([raw],"Local.NCF");
const digest=createHash("sha256").update(raw).digest("hex");
const source:Entry={path:"Original.ncf",id:"f".repeat(64),size:raw.length,cached:true,
  digest,folder:"",version:"1",modified:"",online:1,samples:[]};
const lib=(...files:Entry[])=>({files,saved:[],edits:[],owner:"test",mode:"",connected:true,
 connecting:false,scan:{time:0,message:"",running:false}} satisfies Library);
test("Local NCF uses all bytes and retains distinct indexed copies",async()=>{
  const again={...source,id:"1".repeat(64)};
  const seen:number[]=[];
  assert.deepEqual(await localMatches(file,lib(source,again,{...source,cached:false},{...source,id:"wrong"},
    {...source,path:"Copy.fcs"},{...source,size:1}),new AbortController().signal,n=>seen.push(n)),[source,again]);
  assert.deepEqual(seen,[4*1024**2,raw.length]);
  const different=raw.slice();
  different[different.length-1]=0;
  assert.deepEqual(await localMatches(new File([different],source.path),lib(source),new AbortController().signal,()=>{}),[]);
});
test("NCF matching cancels at the final block before choosing any well",async()=>{
 const stop=new AbortController();
 await assert.rejects(localMatches(file,lib(source),stop.signal,(n,t)=>{if(n===t)stop.abort()}),{name:"AbortError"});
});
test("Local file tickets and empty experiment tickets cannot be interchanged",()=>{
 const id=crypto.randomUUID();
 assert.equal(fileTicket("#open-local="+id),id);
 for(const value of ["#new-experiment="+id,"#open-local="+id+"?file=other","#open-local=one"])
  assert.equal(fileTicket(value),undefined);
});
