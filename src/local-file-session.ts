import {spaceKey} from "./space-context.ts";
import {sha256} from "@noble/hashes/sha2";
import type {Library} from "./library";
import type {LocalAction} from "./local-files";

export type OpenMode = "open" | "template" | "copy";
export type OpenLocal = (file:File, mode:OpenMode)=>void;
export const fileTicket = (hash:string) => /^#open-local=([a-f0-9-]{36})$/.exec(hash)?.[1];

// A selected File is cloned once, between these two same-origin windows only.
// No path or event payload is sent through the URL or the hosted library.
export function sendLocal(file:Promise<File>,signal:AbortSignal) {
  const ticket=crypto.randomUUID();
  const tab=window.open(location.pathname+"#open-local="+ticket,"_blank");
  const origin=location.origin;
  return new Promise<void>((resolve,reject)=>{
    if(!tab){void file.catch(()=>{}); reject(Error("popup"));return;}
    let sent=false;
    const done=(error?:string)=>{
      clearInterval(tick);clearTimeout(deadline);
      signal.removeEventListener("abort",stop);
      window.removeEventListener("message",onMessage);
      if(error)reject(Error(error));else resolve();
    };
    const stop=()=>done("transfer");
    async function onMessage(e:MessageEvent) {
      if(e.source!==tab||e.origin!==origin||e.data?.local!==ticket)return;
      if(e.data.stage==="ready"&&!sent) {
        sent=true;
        try {
          const content=await file;
          if(!signal.aborted)tab?.postMessage({local:ticket,stage:"file",content},origin);
        } catch { stop(); }
      } else if(sent&&e.data.stage==="received")done();
      else if(e.data.stage==="error")stop();
    }
    const tick=setInterval(()=>{if(tab.closed)stop()},700);
    const deadline=setTimeout(stop,90000);
    window.addEventListener("message",onMessage);
    signal.addEventListener("abort",stop,{once:true});
    void file.catch(stop);
  });
}
export function receiveLocal(ticket:string,zh:boolean) {
  const sender:Window|null=window.opener,origin=location.origin;
  history.replaceState(null,"",location.pathname);
  return new Promise<File>((resolve,reject)=>{
    const fail=()=>reject(Error(zh?"传送过期，请重新打开文件。":"Transfer expired. Reopen the file."));
    if(!sender||sender.closed)return fail();
    const reply=(stage:string)=>sender.postMessage({local:ticket,stage},origin);
    const cleanup=()=>{
      clearTimeout(timeout);window.removeEventListener("message",receive);window.opener=null;
    };
    function receive(e:MessageEvent) {
      if(e.source!==sender||e.origin!==origin||e.data?.local!==ticket||e.data.stage!=="file")return;
      cleanup();
      const f=e.data.content;
      if(!(f instanceof File)||!/[.](fcs|json|ffpack)$/i.test(f.name)){reply("error");fail();return;}
      reply("received");resolve(f);
    }
    const timeout=setTimeout(()=>{cleanup();fail()},90000);
    window.addEventListener("message",receive);
    reply("ready");
  });
}

// A colocated copy may have a different name. Only offer an indexed acquisition
// after the complete local file matches an authorized version in the library.
export async function localMatches(file:File,lib:Library,signal:AbortSignal,progress:(n:number,total:number)=>void) {
  const possible=lib.files.filter(f=>/\.ncf$/i.test(f.path)&&file.size>0&&file.size===f.size&&
    /^[0-9a-f]{64}$/.test(f.digest)&&/^[0-9a-f]{64}$/.test(f.id)&&f.cached);
  if(!possible.length)return [];
  const hash=sha256.create();
  try {
    const step=4*1024*1024;
    for(let i=0;i<file.size;i+=step){
      signal.throwIfAborted();
      const length=Math.min(step,file.size-i);
      const part=await file.slice(i,i+length).arrayBuffer();
      signal.throwIfAborted();
      if(part.byteLength!==length)throw Error("short");
      hash.update(new Uint8Array(part));progress(i+length,file.size);
    }
    signal.throwIfAborted();
    const sum=Array.from(hash.digest(),v=>v.toString(16).padStart(2,"0")).join("");
    return possible.filter(f=>f.digest===sum);
  } finally {hash.destroy()}
}

export type LocalRecord={
  id:string;at:number;action:LocalAction["kind"];from:string;to:string;
  status:"pending"|"done"|"failed"|"cancelled";
};
type Stored = LocalRecord & {root:FileSystemDirectoryHandle;owner:string};
const dbName="flowforge.local-history.v1";
function database():Promise<IDBDatabase> {
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(spaceKey(dbName),1);
    req.onupgradeneeded=()=>req.result.createObjectStore("changes",{keyPath:"id"});
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>resolve(req.result);
  });
}
// This browser's activity history is separate from a validated instrument audit.
// Do not use persisted handles to reopen directories. A fresh picker grant and
// isSameEntry identity are both required to see the corresponding history.
export async function localRecord(root:FileSystemDirectoryHandle,owner:string,row:LocalRecord) {
  if(!owner)throw Error("owner");
  const db=await database();
  try{
    await new Promise<void>((resolve,reject)=>{
      const t=db.transaction("changes","readwrite");
      t.onabort=()=>reject(t.error);
      t.oncomplete=()=>resolve();
      t.objectStore("changes").put({...row,root,owner});
    });
  } finally {db.close()}
}
export async function localHistory(root:FileSystemDirectoryHandle,owner:string) {
  if(!owner)throw Error("owner");
  const db=await database();
  try{
    const all=await new Promise<Stored[]>((resolve,reject)=>{
      const request=db.transaction("changes").objectStore("changes").getAll();
      request.onerror=()=>reject(request.error);
      request.onsuccess=()=>resolve(request.result);
    });
    const rows:LocalRecord[]=[];
    for(const {root:other,owner:user,...row} of all) {
      if(owner===user && await root.isSameEntry(other).catch(()=>false))rows.push(row);
    }
    return rows.sort((a,b)=>b.at-a.at);
  }finally{db.close()}
}
