import {spaceKey} from "./space-context.ts";
import type {LibraryEntry} from './spectral-library-types';
import type {NativeLibraryRecord} from './native-library-types';
import {nativeArchiveJson} from './native-archive-json';
export interface UserLibrary {format:'flowforge-user-library';version:1|2|3|4;generation:number;entries:LibraryEntry[];native_entries?:NativeLibraryRecord[]}
export const emptyUserLibrary=():UserLibrary=>({format:'flowforge-user-library',version:1,generation:0,entries:[]});
export const USER_LIBRARY_DB='flowforge-user-reference-library';
const open=():Promise<IDBDatabase>=>new Promise((resolve,reject)=>{
 const request=indexedDB.open(spaceKey(USER_LIBRARY_DB),1);let rejected=false;
 request.onupgradeneeded=()=>{request.result.createObjectStore('catalog');};
 request.onerror=()=>reject(request.error??Error('User library storage unavailable'));
 request.onblocked=()=>{rejected=true;reject(Error('User library storage is blocked by another window'));};
 request.onsuccess=()=>{if(rejected){request.result.close();return;}request.result.onversionchange=()=>request.result.close();resolve(request.result);};
});
export async function readBrowserUserLibrary():Promise<UserLibrary>{
 const db=await open();return new Promise((resolve,reject)=>{let tx:IDBTransaction;try{tx=db.transaction('catalog','readonly');}catch(e){db.close();reject(e);return;}const get=tx.objectStore('catalog').get('current');let value:UserLibrary;get.onsuccess=()=>{value=get.result===undefined?emptyUserLibrary():get.result;};tx.oncomplete=()=>{db.close();resolve(value);};tx.onabort=tx.onerror=()=>{db.close();reject(tx.error??Error('User library read failed'));};});
}
/** Caller supplies Rust-validated entries. Read/compare/write is ONE IndexedDB transaction. */
export async function commitBrowserUserLibrary(expected:number,entries:LibraryEntry[]):Promise<UserLibrary>{
 return commitBrowserCollection(expected,'entries',entries);
}
export async function commitBrowserNativeUserLibrary(expected:number,entries:NativeLibraryRecord[]):Promise<UserLibrary>{
 return commitBrowserCollection(expected,'native_entries',entries);
}
async function commitBrowserCollection(expected:number,collection:'entries'|'native_entries',entries:LibraryEntry[]|NativeLibraryRecord[]):Promise<UserLibrary>{
 const db=await open();return new Promise((resolve,reject)=>{
  let tx:IDBTransaction;try{tx=db.transaction('catalog','readwrite',{durability:'strict'});}catch(e){db.close();reject(e);return;}
  let next:UserLibrary,problem:Error|undefined;const store=tx.objectStore('catalog'),get=store.get('current');
  get.onsuccess=()=>{try{const old:UserLibrary=get.result===undefined?emptyUserLibrary():get.result;
   if(!old||old.format!=='flowforge-user-library'||![1,2,3,4].includes(old.version)||!Number.isSafeInteger(old.generation)||old.generation<0||old.generation>9007199254740990||!Array.isArray(old.entries)||(old.native_entries!==undefined&&!Array.isArray(old.native_entries))||(old.version===1&&!!old.native_entries?.length)||(old.version<3&&old.native_entries?.some(entry=>entry.origin?.specimen!=null))||(old.version<4&&old.native_entries?.some(entry=>entry.catalog!=null))){problem=Error('Unsupported user library format or generation');tx.abort();return;}
   if(old.generation!==expected){problem=Error('User library changed in another window; reload before applying');tx.abort();return;}
   const serialize=collection==='native_entries'?nativeArchiveJson:JSON.stringify;
   if(serialize(old[collection]??[])===serialize(entries)){next=old;return;}
   if(expected>=9007199254740990){problem=Error('Unsupported user library format or generation');tx.abort();return;}
   const minimum=collection==='native_entries'?((entries as NativeLibraryRecord[]).some(entry=>entry.catalog!=null)?4:(entries as NativeLibraryRecord[]).some(entry=>entry.origin.specimen!=null)?3:2):1;
   next={...old,version:Math.max(old.version,minimum) as UserLibrary['version'],generation:expected+1,[collection]:entries};store.put(next,'current');
  }catch(e){problem=e instanceof Error?e:Error(String(e));tx.abort();}};
  tx.oncomplete=()=>{db.close();resolve(next);};tx.onabort=tx.onerror=()=>{db.close();reject(problem??tx.error??Error('User library save failed; draft retained'));};
 });
}
