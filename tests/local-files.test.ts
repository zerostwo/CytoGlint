import assert from "node:assert/strict";
import {test} from "node:test";
import {
  changeLocal, listLocal, listTrash, localError, localFilesSupported, localPath,
  pickLocalFolder, readLocal, trashName, type LocalFile
} from "../src/local-files.ts";

const fail=(name:string):never=>{throw new DOMException("",name);};
type Faults={
  create?:(node:MemoryFile)=>void;
  open?:(node:MemoryFile)=>void;
  write?:(node:MemoryFile,blob:Blob)=>void;
  close?:(node:MemoryFile)=>void;
  remove?:(name:string)=>void;
};
let stamp=100;
class MemoryFile {
  readonly kind="file";
  data:File;
  aborted=false;
  faults:Faults;
  name:string;
  constructor(name:string, bytes:BlobPart[], faults:Faults) {
    this.name=name;
    this.data=new File(bytes,name,{lastModified:stamp++});
    this.faults=faults;
  }
  update(...parts:BlobPart[]) {
    this.data=new File(parts,this.name,{lastModified:stamp++});
  }
  async getFile() {return this.data;}
  async isSameEntry(other:unknown) {return this===other;}
  async createWritable() {
    const pending:Blob[]=[];
    this.faults.open?.(this);
    return {
      write:async(blob:Blob)=>{
        this.faults.write?.(this,blob);
        pending.push(blob);
      },
      abort:async()=>{this.aborted=true;},
      close:async()=>{
        this.update(...pending);
        this.faults.close?.(this);
      },
    };
  }
}

class MemoryFolder {
  readonly kind="directory";
  readonly items=new Map<string,MemoryFile|MemoryFolder>();
  faults:Faults;
  name:string;
  constructor(name="Lab",faults:Faults={}) {
    this.name=name;
    this.faults=faults;
  }
  handle() {return this as unknown as FileSystemDirectoryHandle;}
  async *values() {yield* this.items.values();}
  mkdir(name:string) {
    const dir=new MemoryFolder(name,this.faults);
    this.items.set(name,dir);
    return dir;
  }
  put(name:string,...parts:BlobPart[]) {
    const f=new MemoryFile(name,parts,this.faults);
    this.items.set(name,f);
    return f;
  }
  async getDirectoryHandle(name:string,{create=false}={}) {
    const existing=this.items.get(name);
    if (existing?.kind==="directory") return existing;
    if (existing) return fail("TypeMismatchError");
    return create ? this.mkdir(name) : fail("NotFoundError");
  }
  async getFileHandle(name:string,{create=false}={}) {
    const existing=this.items.get(name);
    if (existing?.kind==="file") return existing;
    if (existing) return fail("TypeMismatchError");
    if (!create) return fail("NotFoundError");
    const fresh=this.put(name);
    this.faults.create?.(fresh);
    return fresh;
  }
  async removeEntry(name:string) {
    this.faults.remove?.(name);
    if (!this.items.delete(name)) fail("NotFoundError");
  }
}
const first=async(root:MemoryFolder,parts:string[]=[]) => (await listLocal(root.handle(),parts)).files[0];
const rename=(root:MemoryFolder,file:LocalFile,name:string,progress?:(n:number,total:number)=>void,signal?:AbortSignal)=>
  changeLocal(root.handle(),file,{kind:"rename",name},progress,signal);
const code=(value:string)=>(e:unknown)=>{
  assert.ok(e instanceof Error);
  assert.equal(e.message,value);
  assert.notEqual(localError(e,true),localError(e,false));
  return true;
};

test("Local folder picker is optional and initially read-only",async()=>{
  assert.equal(localFilesSupported(),false);
  await assert.rejects(pickLocalFolder(),code("unsupported"));
  const root=new MemoryFolder();
  Object.defineProperty(globalThis,"window",{configurable:true,value:{
    showDirectoryPicker(options:unknown) {
      assert.deepEqual(options,{id:"flowforge-local",mode:"read"});
      return root;
    }
  }});
  try {
    assert.equal(localFilesSupported(),true);
    assert.equal(await pickLocalFolder(),root.handle());
  } finally {
    Reflect.deleteProperty(globalThis,"window");
  }
});

test("Local folders list cases and supported formats, reserve trash and never create it for browsing",async()=>{
  const dir=new MemoryFolder();
  const root=dir.handle();
  assert.deepEqual(await listTrash(root),[]);
  assert.equal(dir.items.size,0);
  for (const name of ["10.json","2.FCS","3.nCf","4.ncet","5.nct","6.nst","bad.csv","thing.ncf.exe",".fcs"]) dir.put(name,"sample");
  for (const name of ["run 10","run 2",trashName]) dir.mkdir(name);
  const {files,folders}=await listLocal(root,[]);
  assert.deepEqual(files.map(f=>f.name),["2.FCS","3.nCf","4.ncet","5.nct","6.nst","10.json"]);
  assert.deepEqual(folders,["run 2","run 10"]);
  assert.equal(files[1].size,6);
  assert.equal((await readLocal(root,files[1])).lastModified,files[1].modified);
  for (const part of ["", ".", "..","folder/leaf","A\\..","flowforge trash","C:",".. "])
    await assert.rejects(listLocal(root,[part]),code("invalid"));
});

test("Local rename, move down, move up and failed moves preserve bytes and bind results to the new path",async()=>{
  const dir=new MemoryFolder();
  const root=dir.handle();
  dir.mkdir("A").mkdir("B");
  dir.put("Specimen.NCF",new Uint8Array([0,100,0,255]));
  const before=await first(dir);
  const renamed=await rename(dir,before,"样本 1.ncf");
  assert.equal(localPath(renamed),"样本 1.ncf");
  assert.ok(!dir.items.has(before.name));
  const into=["A","B"];
  const start=changeLocal(root,renamed,{kind:"move",folder:into});
  into.length=0;
  const nested=await start;
  assert.equal(localPath(nested),"A/B/样本 1.ncf");
  await assert.rejects(changeLocal(root,nested,{kind:"move",folder:["A","B"]}),code("collision"));
  await assert.rejects(changeLocal(root,nested,{kind:"move",folder:["absent"]}),{name:"NotFoundError"});
  assert.ok(!dir.items.has("absent"));
  const up=await changeLocal(root,nested,{kind:"move",folder:[]});
  const content=await readLocal(root,up);
  assert.deepEqual(new Uint8Array(await content.arrayBuffer()),new Uint8Array([0,100,0,255]));
  assert.deepEqual((await listLocal(root,["A","B"])).files,[]);
});

test("Local trash preserves duplicate names, original locations and bytes after a fresh listing",async()=>{
  const dir=new MemoryFolder();
  const root=dir.handle();
  const source=dir.mkdir("Group").mkdir("Panel 1");
  for (const text of ["original","changed"]) {
    source.put("Analysis.nst",text);
    const item=await first(dir,["Group","Panel 1"]);
    const removed=await changeLocal(root,item,{kind:"trash"});
    assert.equal(source.items.size,0);
    assert.ok(localPath(removed).startsWith(trashName+"/ff-"));
    assert.equal(await (await readLocal(root,removed)).text(),text);
    await assert.rejects(changeLocal(root,removed,{kind:"trash"}),code("invalid"));
  }
  const items=await listTrash(root);
  assert.equal(items.length,2);
  assert.notEqual(items[0].trashId,items[1].trashId);
  assert.deepEqual(items[0].folder,["Group","Panel 1"]);
  const restored=await changeLocal(root,items.find(f=>f.size===8)!,{kind:"restore"});
  assert.equal(localPath(restored),"Group/Panel 1/Analysis.nst");
  assert.equal(await (await readLocal(root,restored)).text(),"original");
  await assert.rejects(changeLocal(root,restored,{kind:"restore"}),code("invalid"));
  const [other]=await listTrash(root);
  await assert.rejects(changeLocal(root,other,{kind:"restore"}),code("collision"));
  assert.equal(await (await readLocal(root,other)).text(),"changed");
  assert.equal((await listTrash(root)).length,1);
  dir.items.delete("Group");
  await assert.rejects(changeLocal(root,other,{kind:"restore"}),{name:"NotFoundError"});
  assert.ok(!dir.items.has("Group"));
  assert.ok((await listTrash(root)).length);
});

test("Local actions never accept forged copies, cross-root references or altered files",async()=>{
  const dir=new MemoryFolder();
  const n=dir.put("original.nct","one");
  const f=await first(dir);
  const other=new MemoryFolder();
  other.put(n.name,"one");
  await assert.rejects(rename(other,f,"other.nct"),code("stale"));
  await assert.rejects(rename(dir,{...f},"new.nct"),code("stale"));
  n.update("two");
  await assert.rejects(readLocal(dir.handle(),f),code("stale"));
  await assert.rejects(rename(dir,f,"new.nct"),code("stale"));
  const later=await first(dir);
  const replacement=dir.put(n.name,"one");
  replacement.data=n.data;
  await assert.rejects(rename(dir,later,"new.nct"),code("stale"));
  assert.deepEqual([...dir.items.keys()],[n.name]);
});

test("Local writes refuse traversal, changed extensions, reserved names and normalized collisions",async()=>{
  const dir=new MemoryFolder();
  dir.put("A.fcs","one");
  const f=await first(dir);
  const occupied=dir.put("é.FCS","existing");
  dir.put("B.fcs");
  dir.mkdir("C.fcs");
  for (const target of ["../1.fcs","b/2.fcs", "z\\w.fcs", "LPT1.fcs","1.ncf","1","1.fcs.exe","A\u202e.fcs","1\u0000.fcs",".fcs","a".repeat(252)+".fcs"])
    await assert.rejects(rename(dir,f,target),code("invalid"));
  for (const target of ["A.fcs","a.fcs","B.FCS","b.fcs","C.fcs","e\u0301.fcs"])
    await assert.rejects(rename(dir,f,target),code("collision"));
  for (const parts of [[".."],[""],["folder","."],[trashName],["a/b"],["flowforge TRASH","A"]])
    await assert.rejects(changeLocal(dir.handle(),f,{kind:"move",folder:parts}),code("invalid"));
  assert.equal(await occupied.data.text(),"existing");
  assert.equal(dir.items.size,4);
});

test("Local operations skip live acquisition databases including sidecars appearing during a write",async()=>{
  const dir=new MemoryFolder();
  dir.put("source.ncf","origin");
  const f=await first(dir);
  for (const side of ["source.ncf-wal","source.ncf.lock","new.ncf-journal","new.ncf-shm"]) {
    dir.put(side);
    await assert.rejects(rename(dir,f,"new.ncf"),code("active"));
    dir.items.delete(side);
  }
  dir.faults.write=()=>dir.put("source.ncf-wal");
  await assert.rejects(rename(dir,f,"new.ncf"),code("active"));
  assert.ok(dir.items.has("source.ncf")&&!dir.items.has("new.ncf"));
});

test("Local copy uses bounded chunks and readback including a partial final chunk",async()=>{
  const dir=new MemoryFolder();
  const data=new Uint8Array(2*4*1024*1024+31).fill(10);
  data[data.length-1]=200;
  dir.put("large.fcs",data);
  const writes:number[]=[], progress:number[]=[];
  dir.faults.write=(_,blob)=>writes.push(blob.size);
  const moved=await rename(dir,await first(dir),"moved.fcs",(n,total)=>{
    assert.equal(total,data.length*2);
    progress.push(n);
  });
  assert.deepEqual(writes,[4194304,4194304,31]);
  assert.deepEqual(progress,[4194304,8388608,data.length,data.length+4194304,data.length+8388608,2*data.length]);
  const bytes=await (await readLocal(dir.handle(),moved)).arrayBuffer();
  assert.deepEqual(new Uint8Array(bytes),data);
});

test("Local source survives concurrent edits before and after readback",async()=>{
  for (const stage of ["write","verify"]) {
    const dir=new MemoryFolder();
    const source=dir.put("start.ncet","v1");
    const f=await first(dir);
    await assert.rejects(rename(dir,f,"end.ncet",(n,total)=>{
      if (stage==="write"? n<total : n===total) source.update("v2");
    }),code(stage==="write"?"stale":"remaining"));
    assert.equal(await source.data.text(),"v2");
    assert.equal(dir.items.get(source.name),source);
    assert.equal(dir.items.has("end.ncet"),stage==="verify");
  }
});

test("Local competing targets at creation, stream open or during write are never overwritten or removed",async()=>{
  for (const stage of ["create","open","write"] as const) {
    const dir=new MemoryFolder();
    const source=dir.put("start.json","original");
    dir.faults[stage]=(node:MemoryFile)=>node.update("competitor");
    await assert.rejects(rename(dir,await first(dir),"end.json"),code(stage==="create"?"collision":"remaining"));
    const other=dir.items.get("end.json") as MemoryFile;
    assert.equal(await other.data.text(),"competitor");
    assert.equal(dir.items.get(source.name),source);
  }
});

test("Local file permissions, no space and failed stream close keep source and clean reservations",async()=>{
  for (const stage of ["open","write","close"] as const) {
    const dir=new MemoryFolder();
    const source=dir.put("start.json","original");
    const problem=stage==="open"?"NotAllowedError":stage==="write"?"QuotaExceededError":"UnknownError";
    dir.faults[stage]=()=>fail(problem);
    await assert.rejects(rename(dir,await first(dir),"end.json"),stage==="close"?code("remaining"):{name:problem});
    assert.equal(dir.items.get(source.name),source);
    assert.equal(dir.items.has("end.json"),stage==="close");
  }
  assert.match(localError(new DOMException("","NotAllowedError"),true),/读写/);
  assert.match(localError(new DOMException("","QuotaExceededError"),false),/space/);
});

test("Local writes reject corruption, keep both files if original removal fails and support cancellation",async()=>{
  const dir=new MemoryFolder();
  const source=dir.put("start.nct","original");
  const f=await first(dir);
  dir.faults.close=(node)=>node.update("corrupt!");
  await assert.rejects(rename(dir,f,"corrupt.nct"),code("remaining"));
  delete dir.faults.close;
  dir.faults.remove=()=>fail("NotAllowedError");
  await assert.rejects(rename(dir,f,"verified.nct"),code("duplicate"));
  assert.equal(await (dir.items.get("verified.nct") as MemoryFile).data.text(),"original");
  delete dir.faults.remove;
  for (const stage of ["before","copy","verified"]) {
    const stop=new AbortController();
    if (stage==="before") stop.abort();
    const name="cancel-"+stage+".nct";
    await assert.rejects(rename(dir,f,name,(n,total)=>{
      if (stage==="copy" || n===total) stop.abort();
    },stop.signal),stage==="verified"?code("remaining"):{name:"AbortError"});
    assert.equal(dir.items.has(name),stage==="verified");
    assert.equal(dir.items.get(source.name),source);
  }
});

test("Local concurrent moves are serialized and a failed request releases the lock",async()=>{
  const dir=new MemoryFolder();
  dir.put("start.json","original");
  const f=await first(dir);
  const a=rename(dir,f,"start.json");
  await assert.rejects(rename(dir,f,"other.json"),code("busy"));
  await assert.rejects(a,code("collision"));
  await rename(dir,f,"other.json");
  assert.deepEqual([...dir.items.keys()],["other.json"]);
});

test("Local trash handles nested dot folders and ignores truncated, foreign or ambiguous records",async()=>{
  const dir=new MemoryFolder();
  const root=dir.handle();
  const hidden=dir.mkdir(".project");
  hidden.put(".one.ncf","one");
  const marked=await changeLocal(root,await first(dir,[".project"]),{kind:"trash"});
  const bin=await dir.getDirectoryHandle(trashName);
  bin.put("manual.json","other");
  bin.mkdir("legacy").put("external.nct","wrong");
  const item=await bin.getDirectoryHandle(marked.trashId!);
  item.put(".DS_Store");
  assert.deepEqual(await listTrash(root),[marked]);
  item.put("extra.fcs","extra");
  assert.deepEqual(await listTrash(root),[]);
  item.items.delete("extra.fcs");
  const nested=await item.getDirectoryHandle(".project");
  (await nested.getFileHandle(".one.ncf")).update("x");
  assert.deepEqual(await listTrash(root),[]);
  await assert.rejects(changeLocal(root,marked,{kind:"restore"}),code("stale"));
  assert.equal(hidden.items.size,0);
});

test("Local destination handle replacement and post-copy edits preserve the source",async()=>{
  const dir=new MemoryFolder();
  const source=dir.put("source.ncf","start");
  const f=await first(dir);
  dir.faults.write=(pending)=>{
    const other=dir.put(pending.name);
    other.data=pending.data;
  };
  await assert.rejects(rename(dir,f,"replaced.ncf"),code("remaining"));
  assert.equal((await dir.getFileHandle("replaced.ncf")).data.size,0);
  delete dir.faults.write;
  await assert.rejects(rename(dir,f,"copy.ncf",(n,total)=>{
    if (n===total) (dir.items.get("copy.ncf") as MemoryFile).update("other");
  }),code("remaining"));
  assert.equal(await (await dir.getFileHandle("copy.ncf")).data.text(),"other");
  assert.equal(dir.items.get(source.name),source);
  assert.equal(await (await readLocal(dir.handle(),f)).text(),"start");
  dir.put("source.ncf-shm");
  await assert.rejects(readLocal(dir.handle(),f),code("active"));
});

test("Local file lists more than one batch and moves empty files without clobbering empty targets",async()=>{
  const dir=new MemoryFolder();
  for (let i=1;i<=35;i++) dir.put(i+".json");
  const {files}=await listLocal(dir.handle(),[]);
  assert.equal(files.length,35);
  assert.equal(files.at(-1)?.name,"35.json");
  await assert.rejects(rename(dir,files[0],"25.json"),code("collision"));
  const result=await rename(dir,files[0],"36.json");
  assert.equal(result.size,0);
  assert.equal(dir.items.size,35);
  assert.equal((await readLocal(dir.handle(),result)).size,0);
});
