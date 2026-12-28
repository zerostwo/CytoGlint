import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { buildPack, inspectPack, previousRevision, restorePack, recoverIndex, readWords, fileDigest, originalReferences, sourceSlices, verifyOriginal } from "../src/project-pack.ts";
import { boundPresentation, embedPresentation, encodeWebProject, presentationFor, splitPresentation } from "../src/project-presentation.ts";
import { syntheticFcs, precisionFcs } from "../scripts/synthetic-exchange.mjs";

import { ENGINE_VERSION as pin } from "../src/engine-version.ts";
const base = new URL("../public/wasm/"+pin+"/", import.meta.url);
const {default:init,Analyzer}=await import(new URL("flow_core.js",base));
await init({module_or_path:readFileSync(new URL("flow_core_bg.wasm",base))});
const sha = input => createHash("sha256").update(input).digest("hex");
const demo = JSON.stringify({column_bits:[[0,1,2147483648,2139095040,4286578688,2143289345,4294967295],[]],label:"Δ细胞"});
const samples = [0,1,2,3];

test("WASM project restores metadata, compensation, transforms, hierarchy, exact memberships and views",async t=>{
  const a=new Analyzer(), b=new Analyzer();
  t.after(()=>{a.free();b.free()});
  const call=(e,cmd,payload)=>JSON.parse(e.dispatch(cmd,JSON.stringify(payload)));
  const {bytes}=syntheticFcs({$P3G:2.25,$P4V:120});
  const original=await fileDigest(new Blob([bytes]));
  assert.equal(original,sha(bytes));
  const {active_id:sample_id,active_plot_id:plot_id}=JSON.parse(a.import_fcs("A.fcs",bytes));
  call(a,"compensate",{method:"compensation",channels:[2,3],matrix:[[1,.25],[0,1]]});
  const settings={x:2,y:3,x_transform:{type:"asinh",cofactor:2},y_transform:{type:"linear"},max_points:100};
  call(a,"set_plot",{plot_id,settings});
  const parent=call(a,"add_gate",{plot_id,name:"Parent",shape:{type:"range",min:0,max:4}}).gates[0];
  const childPlot=call(a,"create_plot",{kind:"scatter",name:"Child plot",population_gate_id:parent.id,settings});
  const view=call(a,"add_gate",{plot_id:childPlot.active_plot_id,name:"Child",
    shape:{type:"rectangle",x_min:0,x_max:4,y_min:2,y_max:12}});
  const gates=view.samples[0].gates;
  assert.equal(gates[1].parent_id,parent.id);
  const query={sample_id,gate_ids:gates.map(g=>g.id),indices:samples};
  const members=call(a,"gate_display_masks",query);
  assert.deepEqual(Object.values(members.masks),["7","5"]);
  const presentation=presentationFor(view,{workspaceTitle:true,labels:[{sample:sample_id,label:"α"}]});
  const source=encodeWebProject(a.export_project(),presentation);
  assert.equal(JSON.parse(source).format,"flowforge-web-002");
  // A reader without the new envelope decoder cannot accept this version.
  assert.throws(()=>b.import_project(source),/不支持的项目版本/);
  const refs=[{kind:"FCS",sample:sample_id,bytes:bytes.length,sha256:original}];
  const {file}=await buildPack(source,refs);
  const rev=await inspectPack(file);
  assert.equal(rev.index.version,2);
  assert.equal(rev.index.sha256,sha(source));
  assert.deepEqual(rev.index.originals,refs);
  const restored=await restorePack(file,rev);
  assert.equal(restored,source);
  const split=splitPresentation(restored),after=JSON.parse(b.import_project(split.text));
  assert.deepEqual(boundPresentation(after,split.presentation),presentation);
  assert.deepEqual(call(b,"gate_display_masks",query),members);
  // This is an engine project, not the in-memory undo stack.
  assert.equal(view.samples[0].can_undo_compensation,true);
  assert.deepEqual(after.samples,[{...view.samples[0],can_undo_compensation:false}]);
  assert.equal(b.export_project(),a.export_project());
});

test("u32 words, empty channels, signed zero, Unicode boundaries, literals and headers survive byte for byte",async()=>{
  const doc='{"unknown_extension":{"opaque":"abc"},"value":-0.0,"key":"'+
    "ab".repeat(32755)+"😀".repeat(20000)+'","note":"\\"column_bits\\":[[","data":'+demo+'}';
  const {file}=await buildPack(doc),index=await inspectPack(file);
  assert.equal(await restorePack(file,index),doc);
  assert.deepEqual([...await readWords(file,index,0,0,0,7)],JSON.parse(demo).column_bits[0]);
  assert.deepEqual([...await readWords(file,index,0,1,0,0)],[]);
  await assert.rejects(readWords(file,index,0,1,0,1));
  await assert.rejects(buildPack('{"column_bits":[[4294967296]]}'));
  await assert.rejects(buildPack(demo,[{kind:"FCS",sha256:sha("x"),path:"/outside"}]));
});

test("deduplication, cross-block and last-block ranges, incremental prefix, explicit recovery",async()=>{
  const column=Array.from({length:135000},(_,i)=>i^127);
  const text=JSON.stringify({raw:{column_bits:[column,column]},gate:1});
  const {file}=await buildPack(text),v1=await inspectPack(file);
  const [one,two]=v1.index.pieces.filter(p=>"chunks" in p);
  assert.deepEqual(one.chunks,two.chunks);
  const calls=[];
  const probe={slice(start,end){calls.push([start,end]);return file.slice(start,end)}};
  assert.deepEqual([...await readWords(probe,v1,0,1,65535,3)],column.slice(65535,65538));
  assert.equal(calls.length,2);
  calls.length=0;
  assert.deepEqual([...await readWords(probe,v1,0,0,134999,1)],column.slice(-1));
  assert.equal(calls.length,1);
  const changed=text.replace('"gate":1','"gate":2');
  const v2=await buildPack(changed,[],file),latest=await inspectPack(v2.file);
  assert.ok(v2.added<file.size/10);
  assert.equal(await fileDigest(v2.file.slice(0,file.size)),await fileDigest(file));
  assert.equal(await restorePack(v2.file,latest),changed);
  assert.equal(await restorePack(v2.file,await previousRevision(v2.file,latest)),text);
  const interrupted=v2.file.slice(0,-9);
  await assert.rejects(inspectPack(interrupted));
  assert.equal(await restorePack(interrupted,await recoverIndex(interrupted)),text);
  await assert.rejects(recoverIndex(file.slice(0,-2)));
});

test("a corrupt payload, index, unknown version or malformed length cannot replace a revision",async()=>{
  const {file}=await buildPack(demo);
  const rev=await inspectPack(file), bytes=new Uint8Array(await file.arrayBuffer());
  const corrupt=i=>{const b=bytes.slice();b[i]^=4;return new Blob([b])};
  await assert.rejects(inspectPack(corrupt(7)));
  await assert.rejects(inspectPack(corrupt(file.size-45)));
  await assert.rejects(inspectPack(corrupt(file.size-44)));
  const bad=corrupt(rev.index.blocks[0].offset);
  await assert.rejects(restorePack(bad,await inspectPack(bad)),/checksum/);
  await assert.rejects(buildPack(demo,[],bad),/checksum/);
  const footer=bytes.length-44, start=footer-Buffer.from(bytes).readUInt32LE(footer);
  const forged=mutate=>{
    const m=structuredClone(rev.index);mutate(m);
    const manifest=Buffer.from(JSON.stringify(m)),len=Buffer.alloc(4);
    len.writeUInt32LE(manifest.length);
    return new Blob([bytes.slice(0,start),manifest,len,Buffer.from(sha(manifest),"hex"),"FFEND001"]);
  };
  await assert.rejects(inspectPack(forged(m=>m.version++)),/Unsupported/);
  const legacy=forged(m=>m.version=1);
  assert.equal(await restorePack(legacy,await inspectPack(legacy)),demo);
  const next=(await buildPack(demo,[],legacy)).file;
  const latest=await inspectPack(next), previous=await previousRevision(next,latest);
  assert.equal(latest.index.version,2);
  assert.equal(previous.index.version,1);
  assert.equal(await fileDigest(next.slice(0,legacy.size)),await fileDigest(legacy));
  assert.equal(await restorePack(next,previous),demo);
  assert.equal((await recoverIndex(next.slice(0,-1))).hash,previous.hash);
  await assert.rejects(inspectPack(forged(m=>m.blocks[0].raw=2**31)));
  await assert.rejects(inspectPack(forged(m=>m.blocks[0].offset=0)));
  await assert.rejects(inspectPack(forged(m=>m.pieces[1].count++)));
  const wrong=forged(m=>m.sha256=sha("different"));
  await assert.rejects(restorePack(wrong,await inspectPack(wrong)),/document checksum/);
});

test("history-free source list excludes removed samples and avoids path or name matching",()=>{
  const a={kind:"FCS",sample:"s1",sha256:sha("one")};
  const b={kind:"library",owner:"s2",sample:"2",sha256:sha("two")};
  assert.deepEqual(originalReferences(new Set(["s1"]),[a,b,{...a},{...a,path:"untrusted"}]),[a]);
  assert.deepEqual(originalReferences(new Set(["s2"]),[a,b]),[b]);
  assert.deepEqual(originalReferences(new Set(["s1","s2"]),[a,b]),[a,b]);
});

test("byte preservation is distinct from engine precision for D64, U32 and F32 (FCS 3.0/3.1)",async()=>{
  for (const version of ["FCS3.0","FCS3.1"]) for (const type of ["D","I","F"]) {
    const a=new Analyzer(), b=new Analyzer();
    try {
      const {bytes,events}=precisionFcs(type,version);
      const view=JSON.parse(a.import_fcs("synthetic.fcs",bytes));
      const text=a.export_project(), doc=JSON.parse(text);
      const raw=doc.session.samples[0].original;
      assert.equal(raw.metadata.$DATATYPE,type);
      assert.equal(raw.metadata.$P3G,"2.25");
      assert.equal(raw.metadata.$P3V,"321");
      const data=[...new Float32Array(Uint32Array.from(raw.column_bits[2]).buffer)];
      assert.deepEqual(data,events.map(row=>Math.fround(row[2])));
      const changed=data.filter((value,i)=>!Object.is(value,events[i][2])).length;
      assert.equal(changed,{D:12,I:4,F:0}[type]);
      const id=sha(bytes), original={kind:"FCS",sha256:id,bytes:bytes.length,sample:view.active_id};
      const map=new Map([[id,new Blob([bytes])]]);
      const plain=await buildPack(text,[original]), full=await buildPack(text,[original],undefined,map);
      const index=await inspectPack(full.file);
      const source=sourceSlices(full.file,index).get(id);
      assert.deepEqual(Buffer.from(await (await verifyOriginal(source,id)).arrayBuffer()),bytes);
      const restored=await restorePack(full.file,index);
      assert.equal(restored,text);
      b.import_project(restored);
      assert.deepEqual(JSON.parse(b.export_project()).session.samples[0].original,raw);
      const v2=await buildPack(restored,[original],full.file,map);
      assert.deepEqual((await inspectPack(v2.file)).index.attachments,index.index.attachments);
      const bad=new Uint8Array(await full.file.arrayBuffer());
      bad[index.index.attachments[0].offset+64]^=1;
      const corrupt=new Blob([bad]), damaged=await inspectPack(corrupt);
      await assert.rejects(restorePack(corrupt,damaged),/Original FCS checksum/);
      await assert.rejects(verifyOriginal(sourceSlices(corrupt,damaged).get(id),id),/Original FCS checksum/);
      console.log(version,type,{changed,bytes:bytes.length,added:full.file.size-plain.file.size});
    } finally { a.free();b.free(); }
  }
});

test("synthetic well review preserves carrier and settings, with separately verifiable library identity",async()=>{
  const a=new Analyzer(), b=new Analyzer();
  try {
    // No vendor container is parsed or fabricated. The existing review API
    // accepts an FCS carrier and a structured well description.
    const src=syntheticFcs({FLOWFORGE_NCF_SD:"1",FLOWFORGE_NCF_SC:"8"});
    const spec={sd:"1",sc:"8",plate:"Test",well:"A1",events:4,channels:src.names,
      compensation:{method:"compensation",channels:[2,3],matrix:[[1,.05],[0,1]]},
      plots:[{id:"ncf-1-p1",kind:"scatter",name:"Synthetic plot",ranges:{},
        settings:{x:0,y:1,x_transform:{type:"linear"},y_transform:{type:"linear"},max_points:100}}],gates:[]};
    const view=JSON.parse(a.import_ncf_review("synthetic",src.bytes,JSON.stringify(spec)));
    const text=a.export_project(), opaque=new Blob(["opaque synthetic source identity".repeat(4)]);
    const digest=await fileDigest(opaque);
    assert.notEqual(digest,sha(src.bytes));
    assert.notEqual(digest,await fileDigest(new Blob([opaque,"changed"])));
    const refs=[{kind:"library",sha256:digest,owner:view.active_id,sample:"1"}];
    await assert.rejects(buildPack(text,refs,undefined,new Map([[digest,opaque]])),/Unbound FCS/);
    const {file}=await buildPack(text,refs);
    const rev=await inspectPack(file);
    assert.deepEqual(rev.index.originals,refs);
    assert.equal(sourceSlices(file,rev).size,0);
    b.import_project(await restorePack(file,rev));
    assert.equal(b.export_project(),text);
  } finally {a.free();b.free()}
});

test("conflicting project and index fingerprints fail on both save and load",async()=>{
  const ref={kind:"FCS",sample:"s1",bytes:80,sha256:sha("one")}, other={...ref,sha256:sha("two")};
  const text=embedPresentation(demo,{version:1,samples:[],sourceFiles:[ref]});
  await assert.rejects(buildPack(text,[other]),/references disagree/);
  await assert.rejects(buildPack(text,[ref,other]),/Ambiguous/);
  const {file}=await buildPack(text,[ref]);
  const bytes=Buffer.from(await file.arrayBuffer()), tail=bytes.length-44;
  const offset=tail-bytes.readUInt32LE(tail);
  const index=JSON.parse(bytes.subarray(offset,tail));
  index.originals=[other];
  const raw=Buffer.from(JSON.stringify(index));
  raw.copy(bytes,offset);
  Buffer.from(sha(raw),"hex").copy(bytes,tail+4);
  const tampered=new Blob([bytes]);
  await assert.rejects(restorePack(tampered,await inspectPack(tampered)),/references disagree/);
});
