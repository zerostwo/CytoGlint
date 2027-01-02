// One bounded pool per analysis process. A worker receives only the selected
// f32 values for one channel. An incomplete batch falls back to the serial
// Wasm path. Session updates and plot state always stay on the main thread.
import { Worker, isMainThread, workerData, parentPort } from "node:worker_threads";
import { pathToFileURL } from "node:url";

const SLOT = 2048;
if (!isMainThread) {
  const core = await import(pathToFileURL(workerData.stem + ".js").href);
  core.initSync({ module: workerData.module });
  const encoder = new TextEncoder();
  parentPort.on("message", ({ buffer, index, count, values, ncf }) => {
    const result = new Int32Array(buffer, 0, count);
    try {
      const bytes = encoder.encode(core.summarize_channel(values, ncf));
      if (!bytes.length || bytes.length > SLOT) throw Error("Statistics size");
      new Uint8Array(buffer, count*4 + index*SLOT, SLOT).set(bytes);
      Atomics.store(result, index, bytes.length);
    } catch {
      Atomics.store(result, index, -1);
    }
    Atomics.notify(result,index);
  });
}

export function installChannels(stem, module, size = 5) {
  const workers = [];
  let batch, healthy = true;
  const disable = () => {
    healthy=false;
    for (const worker of workers.splice(0)) void worker.terminate();
  };
  try {
    for(let i=0;i<size;i++){
      const worker=new Worker(new URL(import.meta.url), {
        workerData:{stem,module},
        resourceLimits:{maxOldGenerationSizeMb:32, maxYoungGenerationSizeMb:8},
      });
      worker.on("error",disable);
      worker.on("exit",disable);
      worker.unref();
      workers.push(worker);
    }
  } catch {
    disable();
  }
  globalThis.flowStart = (count,ncf)=>{
    // A wide panel may end with fewer columns than the worker count.
    if(!healthy || !workers.length || count<1 || count>64)return false;
    const buffer=new SharedArrayBuffer((SLOT+4)*count);
    batch={buffer, count, ncf};
    return true;
  };
  globalThis.flowColumn = (index,slice)=>{
    // Copy out of the analyzer's live Wasm heap before transferring ownership.
    const values=slice.slice();
    workers[index%workers.length].postMessage({...batch,index,values},[values.buffer]);
  };
  const decoder=new TextDecoder("utf-8",{fatal:true});
  globalThis.flowFinish = ()=>{
    const {buffer,count}=batch;
    batch=undefined;
    const status=new Int32Array(buffer,0,count);
    const result=[];
    const deadline=performance.now()+500;
    for(let i=0;i<count;i++){
      if (!Atomics.load(status,i)) Atomics.wait(status,i,0,Math.max(0,deadline-performance.now()));
      const length=Atomics.load(status,i);
      if(length<=0||length>SLOT) {
        disable();
        throw Error("Channel pool unavailable");
      }
      result.push(decoder.decode(new Uint8Array(buffer,count*4+i*SLOT,length)));
    }
    return "["+result.join(",")+"]";
  };
}
