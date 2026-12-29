// Run after build:engines with Node 24 and Playwright Chromium installed.
// PLAYWRIGHT_MODULE may be an absolute path to playwright/index.mjs.
// node scripts/bench-sample-import.mjs [measured runs] [channels] [baseline checkout]
// By default both checkouts must use the same engine. Pass --compare-engines
// after the checkout to measure a paired engine and worker change.
// Timings are for the browser bridge
// and worker. They exclude network, synthetic input creation and React paint.
import { createServer } from "vite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const trials = Number(process.argv[2] ?? 5), channels = Number(process.argv[3] ?? 18);
if (!Number.isInteger(trials) || trials < 1 || !Number.isInteger(channels) || channels < 2 || channels > 128)
  throw Error("Expected a positive trial count and 2–128 channels.");
const cacheDir = await mkdtemp(join(tmpdir(), "sample-import-"));
const servers = new Map();
let browser;
try {
  const roots = [["current",process.cwd()]];
  if (process.argv[4]) roots.unshift(["baseline",process.argv[4]]);
  for (const [name,root] of roots) {
    const server = await createServer({root,configFile:false, cacheDir:join(cacheDir,name), appType:"custom", envFile:false, logLevel:"error",
      server:{host:"127.0.0.1", port:0, hmr:false}, optimizeDeps:{entries:["src/bridge.ts","src/sample-stream.ts"]}});
    servers.set(name,server);
    server.middlewares.use((req,res)=>{res.setHeader("Content-Type","text/html");res.end("<!doctype html>");});
    await server.listen();
  }
  browser = await chromium.launch();
  const page = await browser.newPage();
  const events = Math.min(100000, Math.floor(16*1024**2/(4*channels)));
  console.log(JSON.stringify({chromium:browser.version(),trials,channels,events,tubes:6}));
  const rows = [];
  let engine;
  for (let trial=0;trial<=trials;trial++) {
    for (const [name,server] of trial % 2 ? [...servers] : [...servers].reverse()) {
      await page.goto(server.resolvedUrls.local[0]);
      const version=await page.evaluate(async()=> (await import("/src/engine-version.ts")).ENGINE_VERSION);
      if (engine && version!==engine && !process.argv.includes("--compare-engines")) throw Error("Mismatched engine");
      engine=version;
      const stats = await page.evaluate(measure, {channels,events,checkFailures:!trial});
      console.log(JSON.stringify({name,trial,engine,...stats}));
      if (trial) rows.push({name,stats});
    }
  }
  for(const name of servers.keys()){
    const values = rows.filter(row=>row.name===name).map(row=>row.stats);
    console.log(JSON.stringify({name,medianMs:Object.fromEntries(Object.keys(values[0]).map(key=>{
      const sample=values.map(v=>v[key]).sort((a,b)=>a-b);
      return [key,(sample[Math.floor(sample.length/2)]+sample[Math.floor((sample.length-1)/2)])/2];
    }))}));
  }
} finally {
  await browser?.close();
  for (const server of servers.values()) await server.close();
  await rm(cacheDir,{recursive:true,force:true});
}

async function measure({channels,events,checkFailures}) {
  const bridge = await import("/src/bridge.ts");
  const {receiveSample} = await import("/src/sample-stream.ts");
  const {experimentPlan} = await import("/src/ncf-experiment.ts");
  const stride = channels*4;
  const names = Array.from({length:channels},(_,i)=>["FSC-A","SSC-A"][i]??"FL"+i+"-A");
  const tubes = Array.from({length:6},(_,i)=>({id:String(i+1),sc:String(11+i),events,name:"Tube"+i}));
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const now = () => performance.now();
  const sha = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),
    b=>b.toString(16).padStart(2,"0")).join("");
  function source(tube) {
    const start = 16384, end=start+events*stride-1;
    const param = names.map((name,i)=>{
      const p="$P"+(i+1);
      return p+"N|"+name+"|"+p+"B|32|"+p+"R|262144|"+p+"E|0,0|";
    }).join("");
    const text="|$BEGINANALYSIS|0|$ENDANALYSIS|0|$BEGINSTEXT|0|$ENDSTEXT|0|$NEXTDATA|0|"+
      "$MODE|L|$BYTEORD|1,2,3,4|$DATATYPE|F|$TOT|"+events+"|$PAR|"+channels+"|"+
      "$BEGINDATA|"+start+"|$ENDDATA|"+end+"|FLOWFORGE_NCF_SD|"+tube.id+"|FLOWFORGE_NCF_SC|"+tube.sc+"|"+param;
    const header="FCS3.1    "+[58,57+text.length,start,end,0,0].map(v=>String(v).padStart(8)).join("");
    const bytes=new Uint8Array(end+1);
    bytes.set(new TextEncoder().encode(header+text));
    const values=new Float32Array(bytes.buffer,start);
    for(let i=0;i<values.length;i++) values[i]=(i*12347+Number(tube.id))%262144;
    return bytes;
  }
  // Model sample_wire.py. The 2048 preview pairs precede complete FCS byte planes.
  async function packed(bytes) {
    const wire=new Uint8Array(bytes.length+16384);
    for(let i=0;i<2048;i++){
      const at=16384+Math.floor(i*events/2048)*stride;
      wire.set(bytes.subarray(at,at+8),i*8);
    }
    let at=16384;
    for(let off=0;off<bytes.length;off+=stride*16384){
      const end=Math.min(bytes.length,off+stride*16384);
      for(let p=0;p<stride;p++)for(let i=off+p;i<end;i+=stride) wire[at++]=bytes[i];
    }
    return new Response(new Blob([wire]).stream().pipeThrough(new CompressionStream("gzip"))).blob();
  }
  const files=[], digests=[], bodies=[];
  for (const tube of tubes) {
    const bytes=source(tube);
    files.push(new File([bytes],tube.name+".fcs"));
    digests.push(await sha(bytes));
    bodies.push(await packed(bytes));
  }
  async function verifyEvents(view) {
    for (const [i,sample] of view.samples.entries()) {
      const exported=await bridge.exportEventSelection({sample_id:sample.id,gate_id:null,expected_count:events,
        format:"fcs31",range:"default",aliases:false,raw:true});
      const first=Number(new TextDecoder().decode(exported.subarray(26,34)));
      check(await sha(exported.subarray(first))===await sha(await files[i].slice(16384).arrayBuffer()),
        "exported event words or order changed");
    }
  }
  await bridge.initialize();
  let start=now();
  const view=await bridge.importSelectedFiles(files);
  const fcsBatch=now()-start;
  const receipts=bridge.acquisitionReceipts(view);
  check(receipts.length===tubes.length && receipts.every((r,i)=>r.sha256===digests[i] &&
    r.bytes===files[i].size && view.samples[i].id===r.sample && view.samples[i].events===events),"FCS order or digest");
  async function select(view) {
    const start=now();
    for(const {id} of view.samples.toReversed()) check((await bridge.selectSample(id)).active_id===id,"switch");
    return (now()-start)/view.samples.length;
  }
  const fcsSwitch=await select(view);
  start=now();
  for(const [i,file] of files.entries()) await receiveSample(new Response(file),file.size,0,()=>{},digests[i]);
  const fcsReceive=now()-start;
  const plan=experimentPlan({file:{id:"ncf",samples:tubes},tube:tubes[2],edits:[]},false);
  if (checkFailures) {
    await verifyEvents(view);
    // A failed batch and a cancelled staged NCF must both leave the live
    // workspace, its active sample and its receipts unchanged.
    const before = await bridge.initialize();
    const failed = bridge.importSelectedFiles([files[1],new File(["bad"],"bad.fcs")]);
    const queued = bridge.initialize();
    check(await failed.then(()=>false,e=>e.message.includes("bad.fcs")),"expected staging failure");
    check((await queued).samples.length===before.samples.length,"partial batch published");
    const cancel=new AbortController();
    const cancelled=bridge.importNcfExperiment(plan,async (_,i)=>{
      if(i===1) cancel.abort();
      return files[i].arrayBuffer();
    },cancel.signal);
    check(await cancelled.then(()=>false,e=>e.name==="AbortError"),"expected cancellation");
    const after=await bridge.initialize();
    check(after.active_id===before.active_id && after.samples.length===before.samples.length &&
      JSON.stringify(bridge.acquisitionReceipts(after))===JSON.stringify(receipts),"workspace changed");
  }
  let ncfReceive=0;
  start=now();
  const ncf=await bridge.importNcfExperiment(plan,async ({row},i)=>{
    check(row===tubes[i],"NCF order");
    const res=new Response(bodies[i],{headers:{"X-Flow-Wire":"planes1","X-Flow-Stride":String(stride)}});
    const at=now();
    const data=await receiveSample(res,files[i].size,stride,()=>{});
    ncfReceive+=now()-at;
    if (checkFailures) check(await sha(data)===digests[i],"NCF transport bytes changed");
    return data;
  },new AbortController().signal);
  const ncfBatch=now()-start;
  check(ncf.samples.length===tubes.length && ncf.samples[2].id===ncf.active_id,"NCF selection");
  const ncfSwitch=await select(ncf);
  if (checkFailures) await verifyEvents(ncf);
  return {fcsBatch,fcsReceive,fcsSwitch,ncfBatch,ncfReceive,ncfSwitch};
}
