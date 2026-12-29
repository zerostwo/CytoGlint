// node --experimental-strip-types scripts/bench-plot-transfer.mjs [baseline-engine-dir] [trials] [events]
// Synthetic data only. This times dispatch, parsing, a structured clone with
// transfer and reconstruction, without React, network or browser scheduling.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ENGINE_VERSION } from "../src/engine-version.ts";
import { restorePlotTransfer } from "../src/plot-transfer.ts";
import { plotUpdates } from "../src/plot-updates.ts";

const trials=Number(process.argv[3] || 10), events=Number(process.argv[4] || 100000);
assert(Number.isInteger(trials) && trials>0 && Number.isInteger(events) && events>=2000);
async function load(dir) {
  const base=resolve(dir,"flow_core");
  const js=await import(pathToFileURL(base+".js").href);
  const bytes=readFileSync(base+"_bg.wasm");
  const id=createHash("sha256").update(bytes).digest("hex").slice(0,12);
  js.initSync({module:new WebAssembly.Module(bytes)});
  return {js,id};
}
const current=await load("public/wasm/"+ENGINE_VERSION);
assert.equal(current.id, ENGINE_VERSION);
const baseline=process.argv[2] ? await load(process.argv[2]) : current;
const methods=[{label:"json",...baseline},{label:"transfer",...current}];
const timings=new Map();
function run({label,js},measure,verify) {
  const engine=new js.Analyzer(), complete=plotUpdates(), hash=createHash("sha256");
  let blocks=0;
  function request(name,command,payload) {
    const input=JSON.stringify(payload);
    const t=performance.now();
    if(label==="transfer")engine.begin_plot_transfer();
    const text=engine.dispatch_delta(command,input);
    const plots=label==="transfer" ? engine.take_plot_transfer() : undefined;
    const parsed=JSON.parse(text);
    const response=structuredClone({result:parsed,plots},{transfer:plots?.length?[plots.buffer]:[]});
    const result=response.result;
    if(response.plots?.length){
      restorePlotTransfer(result,response.plots);
      blocks++;
    }
    if(result.plot_views)complete(result, command!=="preview_gate");
    const ms=performance.now()-t;
    if(measure){
      const key=label+"."+name;
      if(!timings.has(key))timings.set(key,[]);
      timings.get(key).push([ms,text.length,response.plots?.byteLength??0]);
    }
    // Include every coordinate, membership, row ID, statistic and edit state.
    if(verify)hash.update(JSON.stringify(result));
    return result;
  }
  try {
    let w=request("demo","demo",{events});
    for(let i=2;i<=5;i++)w=request("plot"+i,"create_plot",{
      kind:"scatter",settings:{...w.settings,x:2,y:3,x_transform:{type:"linear"},y_transform:{type:"linear"}},
      axis_initialization:"explicit",
    });
    const plot_id=w.active_plot_id;
    const shape={type:"rectangle",x_min:0,x_max:33500,y_min:0,y_max:32000};
    const gate=request("gate","add_gate",{name:"Gate",parent_id:null,plot_id,shape});
    request("gatePreview","preview_gate",{id:gate.gates[0].id,shape:{...shape,x_max:26754}});
    for(const percent of [10.4,25.6]){
      const input={source:2,target:3,percent,plot_id};
      request("resolve","resolve_quick_compensation",input);
      request("preview","preview_quick_workspace",input);
    }
    request("switchAfterCancel","activate_plot",{plot_id:w.plots[0].id});
    request("switchBack","activate_plot",{plot_id});
    request("apply","quick_compensate",{source:2,target:3,percent:25.6,plot_id});
    const restored=request("undo","undo_compensation",{});
    assert.equal(restored.gates[0].count,gate.gates[0].count);
    if(label==="transfer")assert.ok(blocks>0);
    return hash.digest("hex");
  } finally {engine.free()}
}
const digest=run(methods[0],false,true);
assert.equal(run(methods[1],false,true),digest);
for(let i=-1;i<trials;i++)
  for(const mode of i%2 ? methods.toReversed() : methods)run(mode,i>=0,false);
const metrics={};
for(const [key,rows] of timings){
  rows.sort((a,b)=>a[0]-b[0]);
  const q=p=>Number(rows[Math.ceil(rows.length*p)-1][0].toFixed(3));
  metrics[key]={n:rows.length,p50:q(.5),p95:q(.95),jsonChars:rows[0][1],bufferBytes:rows[0][2]};
}
console.log(JSON.stringify({baseline:baseline.id,current:current.id,events,trials,digest,metrics},null,2));
