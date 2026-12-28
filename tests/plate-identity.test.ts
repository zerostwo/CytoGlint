import assert from "node:assert/strict";
import test from "node:test";
import { editPlateInfo, plateInfos, readPlateInfos, type PlateInfo } from "../src/plate-identity.ts";
import { plateTypes, wellNames } from "../src/plate-view.ts";

const info = (plate: string, id: number, name = ""): PlateInfo => ({plate, id, name});
const rejects = (fn: () => unknown, code: string) => assert.throws(fn, {message: code});

test("old projects preserve exact keys, prefer numeric IDs and do not repeat them as names", () => {
  assert.deepEqual(readPlateInfos(undefined), []);
  assert.deepEqual(plateInfos([], []), []);
  assert.deepEqual(plateInfos(["Control", "2", "01", "1", "处理组", "Control", "008"], []), [
    info("Control", 3, "Control"), info("2", 2), info("01", 4, "01"),
    info("1", 1), info("处理组", 5, "处理组"), info("008", 8, "008"),
  ]);
  assert.deepEqual(plateInfos(["007", "7", "Run"], [info("7", 23, "Second")]), [
    info("007", 7, "007"), info("7", 23, "Second"), info("Run", 1, "Run"),
  ]);
});

test("non-positive, exponent, overlarge and special object keys remain plain text", () => {
  const keys = ["0", "-3", "4.5", "1e5", "+12", "9007199254740993", "__proto__", "constructor", "A / B"];
  const active = plateInfos(keys, []);
  assert.deepEqual(active, keys.map((k,i) => info(k, i+1, k)));
  assert.deepEqual(plateInfos(["9007199254740991"], []), [info("9007199254740991", Number.MAX_SAFE_INTEGER)]);
  assert.deepEqual(readPlateInfos(JSON.parse(JSON.stringify(active))), active);
});

test("the first edit freezes all displayed IDs and permits duplicate or blank labels", () => {
  const keys = ["A", "B", "3"];
  rejects(() => editPlateInfo(keys, [], info("B",1,"A"), []), "duplicate");
  rejects(() => editPlateInfo(keys, [], info("A",3), []), "duplicate");
  const saved = editPlateInfo(keys, [], info("B", 7, "A"), ["A1"]);
  assert.deepEqual(saved, [info("A",1,"A"), info("B",7,"A"), info("3",3)]);
  const reordered = plateInfos(["7","B","A","3"], saved);
  assert.deepEqual(reordered, [info("7",2,"7"),saved[1],saved[0],saved[2]]);
  assert.deepEqual(editPlateInfo(keys, saved, info("A",1), [])[0], info("A",1));
});

test("inactive plate metadata survives removal, project round trip and undo, without releasing its ID", () => {
  const history = [{...info("old", 1, "保留"), type:"rack24v" as const}];
  assert.deepEqual(plateInfos(["new"], history), [info("new",2,"new")]);
  rejects(()=>editPlateInfo(["new"], history, info("new",1), []), "duplicate");
  rejects(()=>editPlateInfo(["new"], history, info("old",8), []), "plate");
  const saved=editPlateInfo(["new"], history, info("new",6,"保留"), []);
  const restored=readPlateInfos(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(plateInfos(["old","new"], restored), [history[0],info("new",6,"保留")]);
  assert.deepEqual(plateInfos([], restored), []);
});

test("every supported layout persists and must contain all acquired or planned wells", () => {
  for (const type of plateTypes) {
    const item={...info("Planned",7),type};
    const occupied=wellNames(type);
    const saved=editPlateInfo(["Planned"], [], item, [...occupied, "A1"]);
    assert.deepEqual(readPlateInfos(JSON.parse(JSON.stringify(saved))), [item]);
    assert.deepEqual(editPlateInfo(["Planned"],saved,info("Planned",8,"test"),occupied),[
      {...item,id:8,name:"test"},
    ]);
    const outside=wellNames(384).find(well=>!occupied.includes(well)) ?? "Q1";
    rejects(()=>editPlateInfo(["Planned"],[],item,["A1",outside]),"wells");
  }
  const rack={...info("Rack",3),type:"rack24v" as const};
  rejects(()=>editPlateInfo(["Rack"],[],rack,["D6"]), "wells");
  assert.deepEqual(editPlateInfo(["Rack"],[],rack,["F4"]), [rack]);
  rejects(()=>editPlateInfo(["Rack"],[rack],info("Rack",4,"test"),["D6"]), "wells");
  assert.deepEqual(editPlateInfo(["Rack"],[],info("Rack",4),["P24"]), [info("Rack",4)]);
});

test("reject structurally damaged archives and values that would silently collide or coerce", () => {
  const valid=info("Run",3);
  for(const raw of [null,{},true,"[]",[null],[[]],[{...valid, extra:1}], [valid,info("Run",4)], Array(1)])
    rejects(()=>readPlateInfos(raw), "data");
  rejects(()=>readPlateInfos([valid,info("Other",3)]), "duplicate");
  for(const id of [0,-1,1.5,Number.MAX_SAFE_INTEGER+1,Infinity,NaN,"5",true,null,undefined])
    rejects(()=>readPlateInfos([{...valid,id}]), "id");
  for(const type of [5,100,"24","bad","rack40V",0,null])
    rejects(()=>readPlateInfos([{...valid,type}]),"type");
  for(const value of ["  ","edge ","\u0000","a\nb","孔".repeat(54),null,0,undefined]) {
    rejects(()=>readPlateInfos([{...valid,plate:value}]), "plate");
    rejects(()=>readPlateInfos([{...valid,name:value}]), "name");
  }
  rejects(()=>plateInfos([""],[]),"plate");
  assert.deepEqual(readPlateInfos([info("x",1,"孔".repeat(53))]), [info("x",1,"孔".repeat(53))]);
});

test("reads, successful edits and rejected edits do not mutate callers or expose writable references", () => {
  const saved=[{...info("1",1,"Name"),type:96 as const},info("B",2)];
  const before=structuredClone(saved);
  const next=info("1",4,"Name");
  const active=plateInfos(["1","B"],saved);
  active[0].name="modified";
  const read=readPlateInfos(saved);
  read[1].id=7;
  const updated=editPlateInfo(["1","B"],saved,next,["A1"]);
  updated[0].name="updated";
  updated[1].name="other";
  rejects(()=>editPlateInfo(["1","B"],saved,{...next,type:6},["H12"]), "wells");
  assert.deepEqual(next,info("1",4,"Name"));
  assert.deepEqual(saved,before);
});
