import type {Progress} from "./library";
import {spaceId} from "./space-context.ts";

// Keep device-only acquisitions on this device. Separate small listing records
// from binary objects so opening Files never reads all of the event arrays.
export type DraftFiles = {head:Blob; data?:Blob};
type Stores = {list:IDBObjectStore; files:IDBObjectStore};
async function transact<T>(mode:IDBTransactionMode, start:(stores:Stores,done:(value:T)=>void,fail:(error:Error)=>void)=>void) {
  const db=await new Promise<IDBDatabase>((resolve,reject)=>{
    const open=indexedDB.open("cytoglint-progress-"+spaceId,1);
    open.onupgradeneeded=()=>{open.result.createObjectStore("list");open.result.createObjectStore("files");};
    open.onsuccess=()=>resolve(open.result);
    open.onerror=()=>reject(open.error);
  });
  try {
    return await new Promise<T>((resolve,reject)=>{
      const tx=db.transaction(["list","files"],mode);
      let result:T;
      tx.oncomplete=()=>resolve(result);
      tx.onabort=()=>reject(tx.error || Error("Local storage unavailable"));
      start({list:tx.objectStore("list"),files:tx.objectStore("files")},value=>{result=value;},error=>{reject(error);tx.abort();});
    });
  } finally {db.close();}
}
export function localListing(){
  return transact<Progress[]>("readonly",({list},done)=>{
    const req=list.getAll();
    req.onsuccess=()=>done(req.result);
  });
}
export function readLocal(item:Progress){
  return transact<DraftFiles>("readonly",({files},done,fail)=>{
    const head=files.get(item.id), data=item.data && files.get(item.data.id);
    (data??head).onsuccess=()=>{
      if(!head.result || (data&&!data.result))return fail(Error("Missing autosave"));
      done({head:head.result,data:data?.result});
    };
  });
}
export function updateLocal(item:Progress, previous:string|undefined, blobs?:DraftFiles){
  return transact<void>("readwrite",({list,files},done,fail)=>{
    const req=list.get(item.key);
    req.onsuccess=()=>{
      const old:Progress|undefined=req.result;
      if(old?.id!==previous)return fail(Error("Autosave changed in another tab"));
      if(old)files.delete(old.id);
      if(old?.data && (!blobs || old.data.id!==item.data?.id))files.delete(old.data.id);
      if(blobs){
        list.put(item,item.key);
        files.put(blobs.head,item.id);
        if(blobs.data && item.data)files.put(blobs.data,item.data.id);
      }else list.delete(item.key);
      done();
    };
  });
}
