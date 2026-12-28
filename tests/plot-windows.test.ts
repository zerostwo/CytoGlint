import test from "node:test";
import assert from "node:assert/strict";
import { includesWindow, updateWindows, windowList, type PlotWindows } from "../src/plot-windows.ts";
import type { Sample, PlotView } from "../src/types";

const rows = [
  {sample_id:"s1",id:"a"}, {sample_id:"s2",id:"b"}, {sample_id:"s2",id:"c"}, {sample_id:"s3",id:"d"},
] as PlotView[];
const shown = (scope:PlotWindows, current="s1", active="a") =>
  rows.filter(v=>includesWindow(scope,v,current,active)).map(v=>v.id);

test("tree requests add only the requested windows to the active sample and close branches independently", () => {
  const small=updateWindows("current","s1",{type:"owner",id:"s2",plot:"c"});
  const more=updateWindows(small,"s1",{type:"open",ids:["s3","s3"],plot:"d"});
  assert.deepEqual(shown(more),["a","c","d"]);
  assert.deepEqual(shown(more,"s2","c"),["a","c","d"]);
  assert.deepEqual(shown(small),["a","c"]);
  const expanded=updateWindows(more,"s2",{type:"open",ids:["s1","s2"],plot:"a"});
  assert.deepEqual(shown(expanded),["a","b","c","d"]);
  assert.equal(updateWindows(expanded,"s1",{type:"close",ids:["s2","s3"]}),"current");
  assert.equal(updateWindows("current","s1",{type:"owner",id:"s1",plot:"a"}),"current");
  assert.equal(updateWindows("all","s1",{type:"close",ids:["s2"]}),"all");
});
test("multiple owner reveals do not drop previous windows or expand a partial sample",()=>{
  const one=updateWindows("current","s1",{type:"owner",id:"s2",plot:"c"});
  const both=updateWindows(one,"s2",{type:"owner",id:"s2",plot:"b"});
  assert.deepEqual(shown(one,"s2","c"),["a","c"]);
  assert.deepEqual(shown(both),["a","b","c"]);
  assert.deepEqual(shown(one,"s2","b"),["a","b","c"]);
});
test("navigation follows grid order with homonyms and excludes minimized, stale or foreign windows", () => {
  const samples=[{id:"s2",name:"Tube",plots:[{id:"b",visible:false},{id:"c",visible:true}]},
    {id:"s1",name:"Tube",plots:[{id:"a",visible:true}]}] as Sample[];
  const list=windowList(samples,[...rows,{sample_id:"s2",id:"a"} as PlotView]);
  assert.deepEqual(list.map(e=>e.plot.id),["a","c"]);
});
