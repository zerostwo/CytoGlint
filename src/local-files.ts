type Directory = FileSystemDirectoryHandle;
type Handle = FileSystemFileHandle;
type Observer = (done: number, total: number) => void;
export type LocalFile = {
  name: string;
  folder: string[];
  size: number;
  modified: number;
  trashId?: string;
};
export type LocalAction =
  | {kind: "rename"; name: string}
  | {kind: "move"; folder: string[]}
  | {kind: "trash"}
  | {kind: "restore"};

export const trashName = "FlowForge Trash";
const extension = /\.(?:ncf|ncet|nct|nst|fcs|json|ffpack)$/i;
const itemId = /^ff-\d+-(\d+)-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const chunk = 4 * 1024 * 1024;
const sort = new Intl.Collator(undefined,{numeric:true});
const key = (s:string) => s.normalize("NFKC").toUpperCase();
const labels = {
  unsupported: ["Use a browser that supports local folder access.", "请使用支持本地文件夹访问的浏览器。"],
  permission: ["Allow read and write access to this folder.", "请允许读写此文件夹。"],
  invalid: ["Use a valid name and keep the file extension.", "请使用有效的名称并保留原扩展名。"],
  stale: ["File or folder changed. Refresh and select again.", "文件或目录已变化，请刷新后重新选择。"],
  collision: ["That name is already in use. Choose another name or folder.", "名称已被占用，请更换名称或文件夹。"],
  active: ["Close the experiment in the other application first.", "请先在其他软件中关闭该实验。"],
  busy: ["Another file operation is in progress.", "正在处理其他文件操作。"],
  cancelled: ["Cancelled.", "已取消。"],
  space: ["Not enough space for a second copy.", "空间不足，操作需要一份副本的空间。"],
  failed: ["Could not access the file. Check the folder and permissions.", "无法访问文件，请检查目录和权限。"],
  remaining: ["The source was not removed. Check the destination before retrying.", "未移除源文件，请在重试前检查目标文件。"],
  duplicate: ["Copy verified. Check both locations before retrying.", "副本已核对。重试前请检查源路径和目标路径。"],
};

class LocalProblem extends Error {
  code: keyof typeof labels;
  constructor(code: keyof typeof labels, cause?: unknown) {
    super(code, {cause});
    this.code=code;
  }
}
const named = (error:unknown, name:string) => error instanceof Error && error.name===name;
export function localError(error:unknown, zh:boolean) {
  const code = error instanceof LocalProblem ? error.code :
    named(error,"NotFoundError") || named(error,"NotReadableError") ? "stale" :
    named(error,"NotAllowedError") || named(error,"SecurityError") ? "permission" :
    named(error,"TypeMismatchError") ? "collision" :
    named(error,"NoModificationAllowedError") ? "busy" :
    named(error,"QuotaExceededError") ? "space" :
    named(error,"AbortError") ? "cancelled" : "failed";
  return labels[code][zh?1:0];
}

type Picker = Window & {
  showDirectoryPicker?: (options:{mode:"read"; id:string}) => Promise<Directory>;
};

export function localFilesSupported() {
  return typeof window!=="undefined" && typeof (window as Picker).showDirectoryPicker==="function";
}

export async function pickLocalFolder(): Promise<Directory> {
  if (!localFilesSupported()) throw new LocalProblem("unsupported");
  return (window as Picker).showDirectoryPicker!({mode:"read", id:"flowforge-local"});
}

function valid(name:string) {
  if (!name || name!==name.trim() || name.endsWith(".") ||
      new TextEncoder().encode(name).length>255) return false;
  const normalized=key(name);
  return !/[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(normalized)
    && !/^(?:AUX|CON|PRN|NUL|COM\d|LPT\d|CONIN\$|CONOUT\$|CLOCK\$) *(?:\.|$)/.test(normalized)
    && !normalized.endsWith(".");
}

function supported(name:string) {
  return valid(name) && extension.test(name) && name.lastIndexOf(".")>0;
}

function checkedFolder(folder:string[]) {
  if (!folder.every(valid) || (folder.length && key(folder[0])===key(trashName)))
    throw new LocalProblem("invalid");
  return [...folder];
}

function location(file:LocalFile) {
  return file.trashId ? [trashName,file.trashId,...file.folder] : file.folder;
}

export function localPath(file:LocalFile) {
  return [...location(file),file.name].join("/");
}

// Only folder handles from the selected tree are used, never an absolute path.
async function descend(root:Directory, parts:string[], create=false) {
  let dir=root;
  for (const name of parts) dir=await dir.getDirectoryHandle(name,{create});
  return dir;
}

function children(dir:Directory) {
  // This project targets DOM.Iterable without DOM.AsyncIterable.
  return (dir as Directory & {values():AsyncIterable<FileSystemHandle>}).values();
}

// Rows are immutable capabilities tied to the root in which they were listed.
// A cloned row, including one from history, cannot authorize a file operation.
const originals = new WeakMap<LocalFile, {root:Directory; handle:Handle; snapshot:File}>();

async function describe(root:Directory, folder:string[], handle:Handle, trashId?:string) {
  const snapshot=await handle.getFile();
  const file:LocalFile = {
    folder:[...folder], name:handle.name, size:snapshot.size, modified:snapshot.lastModified,
    ...(trashId?{trashId}:{})
  };
  Object.freeze(file.folder);
  originals.set(file,{root,handle,snapshot});
  return Object.freeze(file);
}

export async function listLocal(root:Directory, folder:string[]) {
  const parts=checkedFolder(folder);
  const dir=await descend(root,parts);
  const folders:string[]=[], files:LocalFile[]=[];
  const batch:Handle[]=[];
  const readBatch=async()=>{
    files.push(...await Promise.all(batch.map(handle=>describe(root,parts,handle))));
    batch.length=0;
  };
  for await (const child of children(dir)) {
    if (child.kind==="directory") {
      if (valid(child.name) && (parts.length || key(child.name)!==key(trashName))) folders.push(child.name);
    } else if (supported(child.name)) {
      batch.push(child as Handle);
      if (batch.length===16) await readBatch();
    }
  }
  if (batch.length) await readBatch();
  return {folders:folders.sort(sort.compare),files:files.sort((a,b)=>sort.compare(a.name,b.name))};
}

// Each trash operation gets its own directory. Keep the original relative
// path inside it so restore works after a reload, with no database dependency.
// A directory left empty by an interrupted write or restore is not an item.
export async function listTrash(root:Directory) {
  const files:LocalFile[]=[];
  let bin:Directory;
  try { bin=await root.getDirectoryHandle(trashName); }
  catch (e) { if (named(e,"NotFoundError")) return files; throw e; }
  for await (const item of children(bin)) {
    const match=itemId.exec(item.name);
    if (item.kind!=="directory" || !match) continue;
    let cursor=item;
    const parts:string[]=[];
    while (cursor.kind==="directory") {
      let next:FileSystemHandle | undefined;
      for await (const child of children(cursor as Directory)) {
        if (child.kind==="file" && !supported(child.name)) continue;
        if (next) {next=undefined; break;}
        next=child;
      }
      if (!next || !valid(next.name)) break;
      if (next.kind==="directory") {
        if (!parts.length && key(next.name)===key(trashName)) break;
        parts.push(next.name);
      }
      cursor=next;
    }
    if (cursor.kind!=="file" || !supported(cursor.name)) continue;
    const file=await describe(root,parts,cursor as Handle,item.name);
    if (file.size===Number(match[1])) files.push(file);
  }
  return files.sort((a,b)=>b.trashId!.localeCompare(a.trashId!));
}

function sameVersion(a:File,b:File) {
  return a.name===b.name && a.size===b.size && a.lastModified===b.lastModified;
}

async function current(root:Directory, file:LocalFile) {
  const original=originals.get(file);
  if (!original || root!==original.root) throw new LocalProblem("stale");
  const dir=await descend(root,location(file));
  const handle=await dir.getFileHandle(file.name);
  if (!await original.handle.isSameEntry(handle)) throw new LocalProblem("stale");
  const data=await handle.getFile();
  if (!sameVersion(original.snapshot,data)) throw new LocalProblem("stale");
  return {dir,data,snapshot:original.snapshot};
}

export async function readLocal(root:Directory, file:LocalFile):Promise<File> {
  const {dir,data}=await current(root,file);
  await checkSidecars(dir,file.name);
  return data;
}

async function absent(dir:Directory,name:string,code:"active"|"collision") {
  try { await dir.getFileHandle(name); }
  catch (e) {
    if (named(e,"NotFoundError")) return;
    if (!named(e,"TypeMismatchError")) throw e;
  }
  throw new LocalProblem(code);
}

async function checkSidecars(dir:Directory, name:string) {
  if (!/\.(ncf|ncet|nct|nst)$/i.test(name)) return;
  for (const postfix of ["-wal","-shm","-journal",".lock"])
    await absent(dir,name+postfix,"active");
}

async function checkReservation(dir:Directory,name:string,dest:Handle,empty:File) {
  const pending=await dir.getFileHandle(name);
  if (!await dest.isSameEntry(pending) || !sameVersion(empty,await pending.getFile()))
    throw new LocalProblem("collision");
}

function checkAbort(signal?:AbortSignal) {
  if (signal?.aborted) throw new DOMException("Cancelled","AbortError");
}

async function verify(a:File,b:File,progress?:Observer,signal?:AbortSignal) {
  if (a.size!==b.size) throw new LocalProblem("remaining");
  for (let offset=0;offset<a.size;offset+=chunk) {
    checkAbort(signal);
    const end=Math.min(offset+chunk,a.size);
    const [left,right]=await Promise.all([a,b].map(async f=>
      new Uint8Array(await f.slice(offset,end).arrayBuffer())));
    if (left.length!==end-offset || left.length!==right.length) throw new LocalProblem("remaining");
    for (let i=0;i<left.length;i++) if (left[i]!==right[i]) throw new LocalProblem("remaining");
    progress?.(a.size+end,a.size*2);
  }
}

// FileSystemFileHandle.move is not portable outside OPFS, and implementations
// can silently replace a target. Reserve a new name, stream a snapshot and
// compare the committed bytes before even requesting a source removal.
async function transfer(root:Directory, file:LocalFile, action:LocalAction, progress?:Observer, signal?:AbortSignal) {
  checkAbort(signal);
  if (Boolean(file.trashId) !== (action.kind==="restore")) throw new LocalProblem("invalid");
  const source=await current(root,file);
  const name=action.kind==="rename" ? action.name : file.name;
  const folder=action.kind==="move" ? action.folder : file.folder;
  if (!supported(name) || key(extension.exec(name)![0])!==key(extension.exec(file.name)![0]))
    throw new LocalProblem("invalid");
  await checkSidecars(source.dir,file.name);
  checkAbort(signal);
  const trashId=action.kind==="trash" ? "ff-"+Date.now()+"-"+file.size+"-"+crypto.randomUUID() : undefined;
  const parts=trashId ? [trashName,trashId,...folder] : folder;
  const target=await descend(root,parts,!!trashId);
  for await (const existing of children(target))
    if (key(existing.name)===key(name)) throw new LocalProblem("collision");
  await checkSidecars(target,name);
  await absent(target,name,"collision");
  checkAbort(signal);
  const dest=await target.getFileHandle(name,{create:true});
  const empty=await dest.getFile();
  if (empty.size!==0 || key(dest.name)!==key(name)) throw new LocalProblem("collision");

  let sink:FileSystemWritableFileStream|undefined;
  let committed=false, verified=false;
  try {
    const options={keepExistingData:false,mode:"exclusive"};
    sink=await dest.createWritable(options);
    await checkReservation(target,name,dest,empty);
    const {snapshot}=source;
    for (let offset=0;offset<snapshot.size;offset+=chunk) {
      checkAbort(signal);
      const end=Math.min(offset+chunk,snapshot.size);
      await sink.write(snapshot.slice(offset,end));
      progress?.(end,snapshot.size*2);
    }
    checkAbort(signal);
    await checkSidecars(source.dir,file.name);
    await checkSidecars(target,name);
    await current(root,file);
    await checkReservation(target,name,dest,empty);
    checkAbort(signal);
    await sink.close();
    committed=true;
    const moved=await describe(root,folder,dest,trashId);
    await verify((await current(root,file)).data, await readLocal(root,moved),progress,signal);
    await checkSidecars(source.dir,file.name);
    await checkSidecars(target,name);
    await current(root,moved);
    const last=await current(root,file);
    checkAbort(signal);
    verified=true;
    await last.dir.removeEntry(file.name);
    return moved;
  } catch (error) {
    if (committed) throw new LocalProblem(verified ? "duplicate":"remaining",error);
    await sink?.abort().catch(()=>{});
    // Only remove our own uncommitted, unchanged zero-byte reservation.
    try {
      await checkReservation(target,name,dest,empty);
      await target.removeEntry(name);
    } catch (e) {
      if (!named(e,"NotFoundError")) throw new LocalProblem("remaining",error);
    }
    throw error;
  }
}

// Serialize this origin's tabs. The File System Access API does not provide an
// atomic rename-if-absent or lock against edits in another desktop application.
let busy=false;
export async function changeLocal(
  root:Directory, file:LocalFile, action:LocalAction, progress?:Observer, signal?:AbortSignal
):Promise<LocalFile> {
  if (busy) throw new LocalProblem("busy");
  const request=action.kind==="move" ? {...action,folder:checkedFolder(action.folder)} : {...action};
  const run=()=>transfer(root,file,request,progress,signal);
  busy=true;
  try {
    if (!globalThis.navigator?.locks) return await run();
    return await navigator.locks.request("flowforge-local-files",{ifAvailable:true},lock=>{
      if (!lock) throw new LocalProblem("busy");
      return run();
    });
  } finally {
    busy=false;
  }
}
