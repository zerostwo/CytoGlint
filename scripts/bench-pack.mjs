// No HTTP or disk data. One child process per format, size and repeat so
// resourceUsage().maxRSS includes the whole workload but no earlier run.
import { ENGINE_VERSION as pin } from "../src/engine-version.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { buildPack, inspectPack, restorePack, readWords } from "../src/project-pack.ts";
const now = () => performance.now();
const round = n => Math.round(n*10)/10;
const sha = input => createHash("sha256").update(input).digest("hex");
const options = ["JSON","gzip","ffpack"];
const sizes = [[50000,1],[250000,2],[1000000,1]];
if (process.argv[2] !== "one") {
  for (const [n,copies] of sizes) for(let trial=1;trial<=3;trial++) for(const mode of options){
    const child=spawnSync(process.execPath,[fileURLToPath(import.meta.url),"one",n,copies,mode,trial],{encoding:"utf8"});
    if(child.status!==0)throw Error(child.stderr||String(child.signal));
    process.stdout.write(child.stdout);
  }
} else {
  const n=+process.argv[3], copies=+process.argv[4], mode=process.argv[5], trial=+process.argv[6];
  const base=new URL("../public/wasm/"+pin+"/",import.meta.url);
  const {default:init,Analyzer}=await import(new URL("flow_core.js",base));
  await init({module_or_path:readFileSync(new URL("flow_core_bg.wasm",base))});
  const a=new Analyzer(), b=new Analyzer();
  const call=(engine,cmd,input)=>JSON.parse(engine.dispatch(cmd,JSON.stringify(input)));
  let view;
  for(let k=0;k<copies;k++){
    view=call(a,"demo",{events:n});
    if(copies>1)view=call(a,"compensate",{method:"compensation",channels:[2,3],matrix:[[1,.15],[.02,1]]});
  }
  const channels=view.samples[0].channels.length;
  async function save(engine,parent){
    const text=engine.export_project();
    if(mode==="JSON")return {file:new Blob([text])};
    if(mode==="ffpack")return buildPack(text,[],parent);
    const file=await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).blob();
    return {file,checksum:sha(new Uint8Array(await file.arrayBuffer()))};
  }
  async function read({file,checksum}){
    if(mode==="JSON")return file.text();
    if(mode==="ffpack")return restorePack(file,await inspectPack(file));
    assert.equal(sha(new Uint8Array(await file.arrayBuffer())),checksum);
    return new Response(file.stream().pipeThrough(new DecompressionStream("gzip"))).text();
  }
  let t=now();
  const saved=await save(a);
  const saveMs=round(now()-t), bytes=saved.file.size;
  t=now();
  let text=await read(saved);
  const opened=JSON.parse(b.import_project(text));
  const openMs=round(now()-t);
  const original=sha(text);
  text=null;
  assert.equal(opened.samples.length,copies);
  t=now();
  const gate=call(b,"add_gate",{name:"Synthetic",plot_id:opened.active_plot_id,
    shape:{type:"rectangle",x_min:3,x_max:6,y_min:2,y_max:7}});
  const gateMs=round(now()-t),members=gate.gates[0].count;
  t=now();
  const updated=await save(b,saved.file);
  const updateMs=round(now()-t);
  let probe;
  if(mode==="ffpack"){
    t=now();
    const index=await inspectPack(saved.file);
    const indexMs=round(now()-t);
    t=now();
    const slice=await readWords(saved.file,index,0,0,n-100,100);
    assert.equal(slice.length,100);
    probe={indexMs,rangeMs:round(now()-t),blocks:index.index.blocks.length};
  }
  const peakMiB=round(process.resourceUsage().maxRSS/1024);
  assert.equal(sha(a.export_project()),original);
  assert.equal(sha(await read(updated)),sha(b.export_project()));
  console.log(JSON.stringify({n,copies,channels,trial,mode,bytes,saveMs,openMs,gateMs,members,
    updateMs,additional:updated.added??updated.file.size,download:updated.file.size,peakMiB,...probe,original}));
  a.free();b.free();
}
