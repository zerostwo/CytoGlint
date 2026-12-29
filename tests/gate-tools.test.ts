import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { unzipSync, strFromU8 } from "fflate";
import { gateFiles, gateZip, nameGateFiles, gateFileName } from "../src/gate-archive.ts";
import { finishFreehand, rectangleGrips, resizeRectangleEdge, scaleGrips, scalePolygon } from "../src/gate-tools.ts";
import { gatingML } from "../src/gating-ml.ts";
import type { Sample } from "../src/types.ts";

const vertices: [number,number][] = [[2,3],[4,7],[6,3]];
test("rectangle edge grips change one bound even when the pointer drifts diagonally", () => {
  const rect = { type: "rectangle" as const, x_min: -2, x_max: 5, y_min: 3, y_max: 8 };
  assert.deepEqual(rectangleGrips([[10,70],[50,70],[50,10],[10,10]]),
    [[10,40],[50,40],[30,70],[30,10]]);
  assert.deepEqual(resizeRectangleEdge(rect, 0, [-3,9]), { ...rect, x_min: -5 });
  assert.deepEqual(resizeRectangleEdge(rect, 1, [3,9]), { ...rect, x_max: 8 });
  assert.deepEqual(resizeRectangleEdge(rect, 2, [9,-3]), { ...rect, y_min: 0 });
  assert.deepEqual(resizeRectangleEdge(rect, 3, [9,3]), { ...rect, y_max: 11 });
  assert.deepEqual(resizeRectangleEdge(rect, 1, [-10,5]), { ...rect, x_min: -5, x_max: -2 });
  assert.equal(resizeRectangleEdge(rect, 3, [9,-5]), rect);
  assert.equal(resizeRectangleEdge(rect, 0, [0,9]), rect);
  assert.equal(resizeRectangleEdge(rect, 1, [NaN,9]), rect);
  assert.equal(resizeRectangleEdge(rect, 4, [9,9]), rect);
});

test("tiny rectangle grips leave room for corner resizing and center movement", () => {
  const corners: [number,number][] = [[10,20],[20,20],[20,10],[10,10]];
  const grips = rectangleGrips(corners);
  assert.equal(grips.length, 4);
  for (const [x,y] of grips) {
    assert.ok(Math.hypot(x-15,y-15) > 8);
    assert.ok(corners.every(([a,b]) => Math.hypot(x-a,y-b) > 8));
  }
});

test("scale opposite to the selected corner, do not alter the original path", () => {
  const a = scalePolygon(vertices, 2, [4,4]);
  assert.deepEqual(a, [[2,3],[6,11],[10,3]]);
  assert.deepEqual(scalePolygon(vertices, 7, [-4,9]), [[-2,3],[2,7],[6,3]]);
  assert.deepEqual(scalePolygon(vertices, 5, [999,2]), [[2,5],[4,7],[6,5]]);
  assert.deepEqual(vertices, [[2,3],[4,7],[6,3]]);
  assert.equal(scalePolygon(vertices, 0, [5,3]), vertices);
  assert.equal(scalePolygon(vertices, 8, [2,3]), vertices);
  assert.equal(scalePolygon(vertices, 1, [2,NaN]), vertices);
  assert.equal(scalePolygon(vertices, 2, [2,Infinity]), vertices);
  assert.deepEqual(scaleGrips(vertices).filter((_,i) => i % 2 === 0),
    [[-9,-8],[17,-8],[17,18],[-9,18]]);
});

test("freehand closes once, with or without returning to the first point",()=>{
  const path: [number,number][] = [[0,0],[20,0],[20,20]];
  assert.deepEqual(finishFreehand(path),path);
  assert.deepEqual(finishFreehand([...path,[1,1]]),path);
  assert.equal(finishFreehand([]),null);
  assert.equal(finishFreehand(path.slice(1)),null);
  assert.equal(finishFreehand([[0,0],[1,1],[2,2]]),null);
});

const root = {id:"r",name:"P1",parent_id:null,x:0,y:1,x_transform:{type:"linear"},y_transform:{type:"linear"},shape:{type:"range",min:1,max:3}};
const base = {id:"a",name:"同名",channels:[{name:"FSC-A"},{name:"SSC-A"}],
  gates:[root, {...root,id:"x",parent_id:"r",name:"P2"}, {...root,id:"y",parent_id:"r",name:"P3"},
    {...root,id:"z",name:"Unused"}, {id:"logic",name:"Both",logic:{op:"and",left_id:"x",right_id:"y"}}]} as unknown as Sample;

test("Gating-ML union exports dependencies once and rejects empty, stale, or invalid selections",()=>{
  const xml = gatingML(base,["x","logic","x"]);
  assert(!xml.includes("Unused"));
  assert.equal(xml.match(/gating:id="P1"/g)?.length,1);
  assert.equal(xml.match(/gating:id="P2"/g)?.length,1);
  assert.equal(xml.match(/gating:id="P3"/g)?.length,1);
  assert.equal(xml.match(/gating:id="Both"/g)?.length,1);
  assert(xml.indexOf('gating:id="P1"')<xml.indexOf('gating:id="P2"'));
  assert.throws(()=>gatingML(base,[]));
  assert.throws(()=>gatingML(base,["x","missing"]));
  assert.throws(()=>gatingML(base,""));
});

test("Gating-ML ZIP deduplicates input IDs, rejects invalid samples, handles portable names",()=>{
  const names = ["同名","同名","./../../escape","CON","aa","AA","长".repeat(120)];
  const samples = names.map((name,i)=>({...base,name,id:String(i)}));
  const files = nameGateFiles(gateFiles([...samples,{...base,id:"bad",gates:[]}],undefined,
    [...samples.map(s=>s.id),"0","bad","missing"],false),false,false);
  assert.equal(files.length,names.length+2);
  assert.equal(files.at(-1)?.error,"Not loaded");
  assert.equal(files.at(-2)?.error,"No gates");
  assert.throws(()=>gateZip(files));
  assert.throws(()=>gateZip([]));
  const good = files.filter(f=>!!f.xml);
  const zip = unzipSync(gateZip(good));
  const keys = Object.keys(zip);
  assert.equal(keys.length,names.length);
  assert.equal(new Set(keys.map(x=>x.toLowerCase())).size,names.length);
  assert(keys.includes("_CON.gating.xml"));
  assert(keys.includes("同名_2.gating.xml"));
  assert(keys.every(name=>!name.includes("/") && !name.startsWith(".") && Buffer.byteLength(name)<256));
  assert.equal(strFromU8(zip[keys[0]]),gatingML(base));
});


import { compactGateLabel, hitsGateName, labelAt, labelBox, layoutLabels, draggedOffset, type LabelBox } from "../src/gate-labels.ts";

test("automatic captions yield to pinned captions and dragging starts at the actual box",()=>{
  const area = {left:20,top:10,width:210,height:90};
  const boxes = ["auto","pinned","child"].map(id => ({
    box: labelBox(id,[30,20],75,18,area), fixed:id==="pinned"
  }));
  const [a,b,c] = layoutLabels(boxes,area);
  assert.deepEqual(b,boxes[1].box);
  assert.equal(a.top,b.top+b.height+2);
  assert.equal(c.top,a.top+a.height+2);
  const dx = draggedOffset({box:a,start:[a.left,a.top],pointerId:1},[a.left+12,a.top],area);
  const moved = labelBox(a.id,a.anchor,75,18,area,dx);
  assert.equal(moved.top,a.top);
  assert.equal(moved.left,a.left+12);
  assert.equal(boxes[0].box.top,b.top);
});

test("the name hit area excludes caption padding and percentages even after label layout", () => {
  const area = { left: 0, top: 0, width: 260, height: 120 };
  const box = labelBox("gate", [20, 20], 90, 20, area);
  assert.equal(hitsGateName(box, box.left + 11), false);
  const [, placed] = layoutLabels([
    { box, fixed: true },
    { box: { ...box, id: "next", nameWidth: 16 }, fixed: false },
  ], area);
  assert.equal(hitsGateName(placed, placed.left + 2), false);
  assert.equal(hitsGateName(placed, placed.left + 10), true);
  assert.equal(hitsGateName(placed, placed.left + 45), false);
});

import { writeGatingFolder } from "../src/gate-file-output.ts";
test("batch Gating-ML preview and ZIP match single-sample naming while keeping optional qualifiers",()=>{
  const entries=gateFiles([base,{...base,id:"b"}],undefined,["a","b"],false)
    .map((file,i)=>({...file,specimen:"Source",well:"A"+(i+1)}));
  const preview=nameGateFiles(entries,false,false,".GatingML");
  const names=preview.map(file=>file.name);
  assert.deepEqual(names,[gateFileName(base.name,"","",".GatingML"),"同名_2.GatingML"]);
  assert.deepEqual(Object.keys(unzipSync(gateZip(preview))),names);
  assert.deepEqual(Object.keys(unzipSync(gateZip(preview.slice(1)))),[names[1]]);
  for (const [specimen,well] of [[true,false],[false,true],[true,true]]) {
    const [first]=nameGateFiles(entries,specimen,well,".gating.xml");
    assert.equal(first.name,gateFileName(base.name,specimen?"Source":"",well?"A1":"",".gating.xml"));
  }
  assert.equal(nameGateFiles(entries,false,false)[0].name,"同名.gating.xml");
});

test("portable Gating-ML name includes the chosen scope and never repeats a typed extension",()=>{
  assert.equal(gateFileName("A.fcs","","",".GatingML"),"A.fcs.GatingML");
  assert.equal(gateFileName("A.gating.xml","Main","A1",".GatingML"),"Main_A_A1.GatingML");
  assert.equal(gateFileName("A.GatingML","Main","",".gating.xml"),"Main_A.gating.xml");
  assert.equal(gateFileName("...","","",".GatingML"),"");
  assert.equal(gateFileName("CON","","",".GatingML"),"_CON.GatingML");
  const name=gateFileName("../long\u202e"+"宇".repeat(300),"控".repeat(100),"P24",".gating.xml");
  assert.doesNotMatch(name,/[\\/\u202e]/);
  assert.match(name,/_P24\.gating\.xml$/);
  assert(Buffer.byteLength(name)<256);
});
test("directory export skips occupied names, writes XML once and reports progress before a failure",async()=>{
  const registered=new Map([["Tube.GatingML","existing"],["Tube_2.GatingML","existing"]]);
  const output:string[]=[];
  const folder={async getFileHandle(name:string, options:{create?:boolean}={}){
    if(!registered.has(name)&&!options.create)throw new DOMException("missing","NotFoundError");
    if(name==="Stop.GatingML")throw new DOMException("denied","NotAllowedError");
    if(options.create)assert(!registered.has(name));
    return {name,getFile:async()=>({size:0}),createWritable:async()=>({
      write:async(data:string)=>registered.set(name,data),
      close:async()=>{},
      abort:async()=>{},
    })};
  }} as unknown as FileSystemDirectoryHandle;
  const files=nameGateFiles(gateFiles([{...base,name:"Tube"},{...base,id:"b",name:"Stop"}],undefined,
    ["a","b"],false),false,false,".GatingML");
  await assert.rejects(writeGatingFolder(folder,files,(_,name)=>output.push(name)),/denied/);
  assert.deepEqual(output,["Tube_3.GatingML"]);
  assert.equal(registered.get("Tube.GatingML"),"existing");
  assert.equal(registered.get("Tube_2.GatingML"),"existing");
  assert.equal(registered.get("Tube_3.GatingML"),gatingML(base));
  await assert.rejects(writeGatingFolder(folder,[{...files[0],name:"../foo"}],()=>{}));
});

import { pickGatingFolder, pickGatingFile, readGatingFile } from "../src/gate-file-output.ts";

test("Gating-ML folder reads only recorded files and serves a byte-checked snapshot",async()=>{
  const saved = {id:"g", name:"Tube_2.GatingML", xml:"<Gate>样本</Gate>"};
  let text = saved.xml, error = "";
  const reads: string[] = [];
  const directory = {
    async getFileHandle(name: string, options?: unknown) {
      reads.push(name);
      assert.equal(options, undefined);
      if (error) throw new DOMException("unavailable",error);
      return {getFile: async()=>new File([text], name, {lastModified: 12345})};
    },
  } as unknown as FileSystemDirectoryHandle;
  const first = await readGatingFile(directory, saved);
  assert.equal(first.status, "ok");
  assert.equal(first.size, Buffer.byteLength(saved.xml));
  assert.equal(first.modified,12345);
  text = "<Gate>另管</Gate>";
  assert.equal(Buffer.byteLength(text), Buffer.byteLength(saved.xml));
  assert.equal((await readGatingFile(directory, saved)).status, "changed");
  assert.equal(await first.blob.text(),saved.xml);
  text = "";
  assert.equal((await readGatingFile(directory, saved)).status, "changed");
  error = "NotFoundError";
  assert.equal((await readGatingFile(directory, saved)).status,"missing");
  error = "NotAllowedError";
  assert.equal((await readGatingFile(directory, saved)).status,"unavailable");
  assert.deepEqual(reads,Array(5).fill(saved.name));
});

test("a failed close aborts the pending write without recording success", async()=>{
  let aborted = false;
  const folder = {
    async getFileHandle(name:string, opts?: {create?:boolean}) {
      if (!opts?.create) throw new DOMException("missing","NotFoundError");
      return {
        name,
        getFile: async()=>new File([],name),
        createWritable: async()=>({
          write: async()=>{},
          close: async()=>{throw new DOMException("full","QuotaExceededError");},
          abort: async()=>{aborted=true;},
        }),
      };
    }
  } as unknown as FileSystemDirectoryHandle;
  const done:string[]=[];
  const files = [{id:"tube",name:"Sample.GatingML",xml:"<sample/>"}];
  await assert.rejects(writeGatingFolder(folder, files, (_,name)=>done.push(name)), /full/);
  assert.deepEqual(done, []);
  assert.ok(aborted);
});

test("Gating-ML directory and save pickers reuse the last explicitly selected folder after cancellation",async()=>{
  const starts: unknown[] = [];
  const folder = {name:"Practice"};
  const native = {
    async showDirectoryPicker(opts:{mode:string;startIn?:unknown}) {
      assert.equal(opts.mode,"readwrite");
      starts.push(opts.startIn);
      if(starts.length===2)throw new DOMException("cancel","AbortError");
      return folder;
    },
    async showSaveFilePicker(opts:{startIn?:unknown}) {
      starts.push(opts.startIn);
      throw new DOMException("cancel","AbortError");
    },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis,"window");
  Object.defineProperty(globalThis,"window",{configurable:true, value:native});
  try {
    assert.equal(await pickGatingFolder(),folder);
    await assert.rejects(pickGatingFolder(),/cancel/);
    await assert.rejects(pickGatingFile("Sample.GatingML","<sample/>"),/cancel/);
    assert.equal(await pickGatingFolder(),folder);
    assert.deepEqual(starts,[undefined,folder,folder,folder]);
  } finally {
    if(previous)Object.defineProperty(globalThis,"window",previous);
    else Reflect.deleteProperty(globalThis,"window");
  }
});

test("dense labels share rows without losing their original order, anchors or hit areas", () => {
  const area = {left: 70, top: 44, width: 168, height: 168};
  const entries = Array.from({length: 16}, (_, i) => ({
    box: {...labelBox(String(i), [88 + i * 3, 103], i < 2 ? 84 : 55, 18, area), nameWidth: 20},
    fixed: false,
  }));
  const snapshot = structuredClone(entries);
  const placed = layoutLabels(entries, area, [[86, 109], [150, 109]]);
  assert.deepEqual(entries, snapshot);
  assert.deepEqual(placed, layoutLabels(entries, area, [[86,109], [150,109]]));
  placed.forEach((a, i) => {
    assert.equal(a.id, String(i));
    assert.deepEqual(a.anchor, entries[i].box.anchor);
    assert.ok(hitsGateName(a, a.left + 10));
    assert.ok(a.left >= 70 && a.top >= 44 && a.left + a.width <= 238 && a.top + a.height <= 212);
    for (const b of placed.slice(0, i)) {
      assert.ok(a.left+a.width <= b.left || b.left+b.width <= a.left ||
        a.top+a.height <= b.top || b.top+b.height <= a.top);
    }
  });
});

test("avoid a visible grip and leave manual and unaffected positions unchanged", () => {
  const area = {left:0, top:0, width:250, height:250};
  const entries = [[0,0],[0,50],[0,110]].map(([x,y],i) => ({
    box: labelBox(String(i),[x,y],40,18,area), fixed:i===1,
  }));
  const [a,b,c] = layoutLabels(entries, area, [[20,12],[20,60]]);
  assert.ok(a.top >= 16 || a.left >= 24);
  assert.equal(b,entries[1].box);
  assert.equal(c,entries[2].box);
});

test("unavoidable collisions retain every caption, including coincident pinned labels", () => {
  const area = {left:3, top:4, width:20, height:16};
  const entries = Array.from({length: 70}, (_,i) => ({
    box: labelBox(String(i),[4,5],55,18,area), fixed:i<2,
  }));
  assert.deepEqual(layoutLabels(entries, area), entries.map(e=>e.box));
});

import { fitGateLabel } from "../src/gate-labels.ts";
test("gate captions keep the percentage intact, including when the name contains separators", () => {
  const measure = (s: string) => Array.from(s).length;
  const name = "CD45+ · Primary region 07", value = "48.3%";
  assert.deepEqual(fitGateLabel(name,value,48,measure), { text: name+" · "+value, name });
  for (let width = 0; width <= 40; width++) {
    const { text, name: short, full } = fitGateLabel(name,value,width,measure);
    assert.ok(measure(text) <= width);
    if (width >= value.length) assert.ok(text.endsWith(value));
    if (width >= 15) assert.ok(short.startsWith("CD45+") && short.endsWith("7"));
    if (text !== name+" · "+value) assert.equal(full,name+" · "+value);
  }
  assert.equal(fitGateLabel("Subset CD45+ CD3− CD16+",value,22,measure).text,"Subset…CD16+ · 48.3%");
  assert.equal(fitGateLabel("",value,2,measure).text,"…");
  assert.equal(fitGateLabel("",value,5,measure).name,"");
  assert.equal(fitGateLabel(name,"",8,measure).text,"CD45+…07");
});

test("a cleared gate keeps the parent percentage as an editable label without changing its ID", () => {
  const label = fitGateLabel("", "75.25%", 50, s => s.length);
  assert.deepEqual(label, { text: "75.25%", name: "" });
  const box = labelBox("gate-3", [1,2], label.text.length, 12, {left:0,top:0,width:50,height:50});
  assert.equal(labelAt([box], [box.left + 6, box.top + 4])?.id, "gate-3");
  assert.equal(hitsGateName(box, box.left + 6, true), true);
  assert.equal(hitsGateName(box, box.left + 6, false), false);
  assert.equal(hitsGateName(box, box.left + 3, true), false);
});

test("gate captions keep grapheme clusters and use the displayed name for hit tests", () => {
  const fit = fitGateLabel("ÁBCDEFGH🔬","50%",10,s => Array.from(s).length);
  assert.equal(fit.text,"Á…🔬 · 50%");
  const box = labelBox("g", [2,2], 10, 12, {left:0,top:0,width:50,height:50});
  box.nameWidth = Array.from(fit.name).length;
  assert.ok(hitsGateName(box, box.left + 8));
  assert.ok(!hitsGateName(box, box.left + 9));
});

test("short gate labels never split CD markers or their signs", () => {
  const measure = (s: string) => Array.from(s).length;
  const source = "激活细胞群 CD45+ CD3− CD19− 对照组第七个重复 · CD16+";
  for (let width = 1; width < 48; width++) {
    const { text } = fitGateLabel(source, "48.3%", width, measure);
    assert.ok(measure(text) <= width);
    if (width >= 15) assert.ok(text.endsWith("CD16+ · 48.3%"), text);
    assert.doesNotMatch(text, /…·|·…|…D16|…16\+|CD\d*…/);
  }
});

test("a lone automatic gate label on a small panel clears resize handles", () => {
  const area = {left: 0, top: 0, width: 98, height: 98};
  const box = labelBox("gate", [26, 20], 60, 18, area);
  const grips = [[26, 20], [62, 20], [62, 37], [26, 37]] as const;
  const [placed] = layoutLabels([{box, fixed:false}], area, grips);
  assert.notDeepEqual(placed,box);
  assert.ok(grips.every(([x,y])=>x+3<placed.left || x-3>placed.left+placed.width ||
    y+3<placed.top || y-3>placed.top+placed.height));
  assert.equal(layoutLabels([{box, fixed:true}], area, grips)[0], box);
});

describe("crowded worksheet gate labels", () => {
  const measure = (s: string) => Array.from(s).length * 5;
  const value = "48.3%";
  const name = (i: number) => String.fromCharCode(65 + i) + " population example " + (i + 1);

  function crowded(width: number, count: number) {
    const area = { left: 66, top: 10, width, height: width };
    const entries = Array.from({length: count}, (_,i) => ({
      box: { ...labelBox(String(i), [76, 29], width - 12, 18, area), nameWidth: width - 52 },
      fixed: false,
    }));
    const fit = (i: number, limit: number) => compactGateLabel(entries[i].box, name(i), value, limit, measure);
    return { entries, area, fit };
  }

  function checkPlacement(boxes: LabelBox[], area: ReturnType<typeof crowded>["area"]) {
    boxes.forEach((box, i) => {
      assert.equal(box.id, String(i));
      assert.ok(box.left >= area.left && box.top >= area.top);
      assert.ok(box.left + box.width <= area.left + area.width && box.top + box.height <= area.top + area.height);
      assert.equal(labelAt(boxes,[box.left + 7,box.top + box.height/2]), box);
      for (const other of boxes.slice(0,i)) {
        assert.ok(other.left + other.width <= box.left || box.left + box.width <= other.left ||
          other.top + other.height <= box.top || box.top + box.height <= other.top, box.id + " overlaps " + other.id);
      }
    });
  }

  test("a small screen can fit seven labels by reducing padding without shortening their text", () => {
    const { entries, area } = crowded(98,7);
    const boxes = layoutLabels(entries, area, [], undefined, () => assert.fail("unnecessary abbreviation"));
    checkPlacement(boxes,area);
    assert.ok(boxes.every(b => !b.compactLabel && b.height >= 13));
    assert.ok(entries.every(e => e.box.height === 18));
  });

  test("dense columns keep names, percentages, order, hover, rename hits and drag anchors", () => {
    const { entries, area, fit } = crowded(166,14);
    const before = structuredClone(entries);
    const boxes = layoutLabels(entries, area, [], undefined, fit);
    checkPlacement(boxes,area);
    assert.deepEqual(entries,before);
    assert.deepEqual(layoutLabels(entries,area,[],undefined,fit),boxes);
    boxes.forEach((b,i) => {
      assert.equal(b.fullLabel, name(i) + " · " + value);
      assert.ok(b.compactLabel?.endsWith(" · " + value));
      assert.equal(measure(b.compactLabel!) + 10, b.width);
      assert.ok(hitsGateName(b,b.left+7));
      assert.ok(!hitsGateName(b,b.left+b.width-10));
      assert.deepEqual(b.anchor,entries[i].box.anchor);
      const shift = b.left < area.left+20 ? 7 : -7;
      const offset = draggedOffset({box:b,start:[b.left,b.top],pointerId:1}, [b.left+shift,b.top], area);
      const moved = labelBox(b.id,b.anchor,b.width-10,b.height,area,offset);
      assert.ok(Math.abs(moved.left - b.left - shift) < 1e-6);
      assert.ok(Math.abs(moved.top - b.top) < 1e-6);
    });
  });

  test("manual labels and a reserved legend remain fixed while other captions pack around them", () => {
    const { entries, area, fit } = crowded(166,14);
    entries[0].fixed = true;
    entries[0].box.top = area.top;
    const legend = {left:area.left,top:area.top+146,width:area.width,height:20};
    const placed = layoutLabels(entries,area,[],legend,fit);
    assert.equal(placed[0],entries[0].box);
    checkPlacement(placed,area);
    assert.ok(placed.every(b=>b.top+b.height<=legend.top));
  });

  test("unavailable space never removes the name, precision, or the only marker identity", () => {
    const { entries, area, fit } = crowded(40,8);
    const box = entries[0].box;
    assert.equal(compactGateLabel(box,"CD16+","100.0000%",34,measure),undefined);
    assert.equal(compactGateLabel(box,"CD16+","",20,measure),undefined);
    assert.deepEqual(layoutLabels(entries,area,[],undefined,fit),layoutLabels(entries,area));
  });

  test("roomy plots and print layouts use the original full-width placements", () => {
    const { entries, area } = crowded(320,7);
    const normal = layoutLabels(entries,area);
    assert.deepEqual(layoutLabels(entries,area,[],undefined,() => assert.fail("unnecessary abbreviation")),normal);
    const small = crowded(166,14);
    assert.ok(layoutLabels(small.entries,small.area).every(b=>!b.compactLabel));
  });
});

import { showsEventColor, styleWithColor } from "../src/gate-appearance.ts";
test("outline editing preserves each gate's effective event coloring and the original style",()=>{
  const legacy = {color:"#0987ba",name:false};
  assert.equal(showsEventColor({colorEvents:false},legacy),true);
  for (const colorEvents of [true,false]) {
    const format={colorEvents};
    for(const [style, expected] of [
      [undefined,colorEvents], [{blackOnCreate:true},colorEvents], [legacy,true],
      [{colorMembers:false},false], [{colorMembers:true},true], [{...legacy,colorMembers:false},false]
    ] as const){
      const saved=styleWithColor(format,style,"#cc381e");
      assert.deepEqual(saved,{...style,color:"#cc381e",colorMembers:expected});
      assert.equal(showsEventColor(format,saved),expected);
    }
  }
  assert.deepEqual(legacy,{color:"#0987ba",name:false});
});
