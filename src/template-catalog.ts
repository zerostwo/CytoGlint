import {spaceKey} from "./space-context.ts";
export type TemplateKind = "experiment" | "analysis" | "table" | "heat" | "compensation";
export type LocalTemplate = {
  id: string; name: string; kind: TemplateKind; folder: string; bytes: number; created: number;
};
export type Catalog = {revision: number; folders: string[]; items: LocalTemplate[]};
export type Change =
  | {op: "save"; item: LocalTemplate; text: string}
  | {op: "rename" | "move" | "remove"; id: string; name: string}
  | {op: "createFolder" | "renameFolder" | "deleteFolder"; folder: string; name: string};

const key = (s: string) => s.normalize("NFC").toLowerCase();
function validName(name: string) {
  return typeof name === "string" && name.length <= 96 && name === name.trim() &&
    !!name && !/^(\.|\.\.)$|[\x00-\x1f\x7f\\/:*?"<>|]/.test(name);
}
const unique = (names: string[]) => new Set(names.map(key)).size === names.length;
function validate(c: Catalog) {
  if (!Number.isSafeInteger(c.revision) || c.revision < 0 || !Array.isArray(c.folders) ||
      !Array.isArray(c.items) || !c.folders.every(validName) ||
      !c.items.every(i => validName(i.name) && validName(i.id) &&
        ["analysis","table","heat","experiment","compensation"].includes(i.kind) &&
        (i.folder === "" || c.folders.includes(i.folder)) &&
        Number.isSafeInteger(i.bytes) && i.bytes > 0 && i.bytes <= 16 * 1024 * 1024 &&
        Number.isSafeInteger(i.created) && Number.isFinite(new Date(i.created).getTime())))
    throw Error("invalid");
  if (!unique(c.folders) || !unique(c.items.map(i => i.id)) ||
      !unique(c.items.map(i => i.folder + "/" + i.name))) throw Error("duplicate");
  return c;
}

export function changeCatalog(before: Catalog, change: Change): Catalog {
  const next = {...before, revision: before.revision+1};
  if (change.op === "save") {
    if (new TextEncoder().encode(change.text).length !== change.item.bytes) throw Error("invalid");
    next.items = [change.item,...before.items];
  } else if ("id" in change) {
    if (!before.items.some(i=>i.id===change.id)) throw Error("stale");
    next.items = change.op === "remove" ? before.items.filter(i=>i.id!==change.id) :
      before.items.map(i=>i.id!==change.id ? i : change.op==="move" ?
        {...i,folder:change.name} : {...i,name:change.name});
  } else if (change.op === "createFolder") {
    next.folders = [...before.folders,change.name];
  } else {
    if (!before.folders.includes(change.folder)) throw Error("stale");
    if (change.op === "deleteFolder") {
      if (before.items.some(i=>i.folder===change.folder)) throw Error("occupied");
      next.folders = before.folders.filter(f=>f!==change.folder);
    } else {
      next.folders = before.folders.map(f=>f===change.folder ? change.name : f);
      next.items = before.items.map(i=>i.folder===change.folder ? {...i,folder:change.name} : i);
    }
  }
  return validate(next);
}

// Keep payloads separate so that browsing folders never loads a template.
// Compare the revision and commit the index and its payload in one transaction.
export async function shelf(owner: string, request?: {revision:number; change:Change} | {revision:number; read:string}) {
  if (!owner.trim()) throw Error("owner");
  const db = await new Promise<IDBDatabase>((resolve,reject)=>{
    const open = indexedDB.open(spaceKey("flowforge-local-templates"),1);
    let blocked = false;
    open.onupgradeneeded = ()=>{
      open.result.createObjectStore("catalog");
      open.result.createObjectStore("files");
    };
    open.onerror = ()=>reject(open.error);
    open.onblocked = ()=>{ blocked=true; reject(Error("blocked")); };
    open.onsuccess = ()=>blocked ? open.result.close() : resolve(open.result);
  });
  try {
    return await new Promise<{catalog:Catalog; text?:string}>((resolve,reject)=>{
      const change = request && "change" in request ? request.change : undefined;
      const tx = db.transaction(["catalog","files"],change?"readwrite":"readonly");
      const index = tx.objectStore("catalog"), files = tx.objectStore("files");
      let catalog: Catalog, text: string | undefined, problem: unknown;
      tx.oncomplete = ()=>resolve({catalog,text});
      tx.onabort = ()=>reject(problem ?? tx.error);
      const get = index.get(owner);
      get.onsuccess = ()=>{
        try {
          catalog = validate(get.result===undefined ? {revision:0,folders:[],items:[]} : get.result);
          if (!request) return;
          if (catalog.revision!==request.revision) throw Error("stale");
          if ("read" in request) {
            const item = catalog.items.find(i=>i.id===request.read);
            if (!item) throw Error("stale");
            const read = files.get([owner,item.id]);
            read.onsuccess = ()=>{
              if (typeof read.result!=="string" || new TextEncoder().encode(read.result).length!==item.bytes) {
                problem=Error("invalid"); tx.abort();
              } else text=read.result;
            };
          } else {
            const change = request.change;
            catalog = changeCatalog(catalog,change);
            if (change.op==="save") files.add(change.text,[owner,change.item.id]);
            if (change.op==="remove") files.delete([owner,change.id]);
            index.put(catalog,owner);
          }
        } catch(error) { problem=error; tx.abort(); }
      };
    });
  } finally { db.close(); }
}
