import { test } from "node:test";
import assert from "node:assert/strict";
import { factoryOptions, parseOptions } from "../src/analysis-options.ts";
import { gatesForScaleEdit, scaleMode } from "../src/plot-scale-sync.ts";
import type { AxisRanges, PlotLogicleEdit, PlotSettings, PlotState, Sample } from "../src/types";

const linear = { type:"linear" } as const;
const log = { type:"log10" } as const;

function fixture() {
  const settings = { x:1, y:2, x_transform:linear, y_transform:linear } as PlotSettings;
  const source = {id:"p",kind:"scatter",settings,axis_ranges:{x:[10,100],y:[20,200]}} as PlotState;
  const other = { ...source, id:"q", visible:false, settings:{x:2,y:1,x_transform:log,y_transform:log} };
  const same = { ...source,id:"same" };
  const plotList = [source,other,same,
    {...other,id:"counts",kind:"histogram"},
    {...other,id:"spectrum",kind:"spectrum"},
    {...other,id:"hist",kind:"histogram",settings:{...settings,x_transform:log}},
  ];
  const sample = {channels:[] as Sample["channels"],plots:plotList, gates:plotList.map(({id})=>({id,owner_plot_id:id,shape:{}}))} as Sample;
  const affected = (next:PlotSettings, linked:boolean, raw?:AxisRanges, edit?:PlotLogicleEdit, display?:Partial<AxisRanges>) =>
    gatesForScaleEdit(sample,source,next,linked,raw,edit,display).map(g=>g.id);
  return {settings,affected,sample,source};
}
test("Synchronized scale is opt-in, including after migration from legacy preferences", () => {
  assert.equal(factoryOptions.synchronizeScale, false);
  for (const value of [null,1,{},false,"true",undefined]) assert.equal(parseOptions({synchronizeScale:value}).synchronizeScale,false);
  assert.equal(parseOptions({synchronizeScale:true}).synchronizeScale,true);
  assert.deepEqual(scaleMode(false,true),{local_viewport:true});
  assert.deepEqual(scaleMode(false,false),{synchronize_scale:false});
  assert.deepEqual(scaleMode(undefined,false),{});
  for (const rangeOnly of [false,true]) assert.deepEqual(scaleMode(true,rangeOnly),{synchronize_scale:true});
});
test("Only warn for an actual or possible gate transform change on a linked range edit", () => {
  const {settings,affected}=fixture();
  assert.deepEqual(affected(settings,false,{x:null,y:null}),[]);
  assert.deepEqual(affected(settings,true,{x:[10,100],y:[20,200]}),[]);
  assert.deepEqual(affected(settings,true,{x:[20,100],y:[20,200]}),["q","hist"]);
  assert.deepEqual(affected(settings,true,undefined,undefined,{x:[1,2]}),["q","hist"]);
  assert.deepEqual(affected(settings,true,undefined,undefined,{y:[1,2]}),["q","counts"]);
  assert.deepEqual(affected({...settings,x:4},true),["p"]);
  assert.deepEqual(affected({...settings,x_transform:log},false),["p"]);
  assert.deepEqual(affected({...settings,x_transform:log},true),["p","same"]);
  assert.deepEqual(affected(settings,true,undefined,{axis:"x",mode:"automatic"}),["p","q","same","hist"]);
});

test("Legacy static gates and non-linear time peers do not trigger a linked gate warning", () => {
  const {settings,affected,sample}=fixture();
  sample.channels[1]={name:"Time"} as Sample["channels"][number];
  const next={...settings,x_transform:log};
  assert.deepEqual(affected(next,true),["p"]);
  assert.deepEqual(affected(settings,true,{x:[11,100],y:[20,200]}),["q","hist"]);
  Object.assign(sample.gates[0],{dynamic_axes:false});
  assert.deepEqual(affected(next,true),[]);
});

test("Equal Bi widths retain warnings only for peers using a different scale", () => {
  const {settings,affected,sample,source}=fixture();
  settings.x_transform={type:"logicle",t:65536,w:0,m:4,a:0};
  source.logicle_settings={1:{transform:settings.x_transform,source:{range:65536,below_zero:0}}};
  sample.channels[1]={name:"FL1-A",range:65536} as Sample["channels"][number];
  assert.deepEqual(affected(settings,true,undefined,{axis:"x",mode:"below_zero",magnitude:1}),["q","hist"]);
  assert.deepEqual(affected(settings,true,undefined,{axis:"x",mode:"below_zero",magnitude:2}),["p","q","same","hist"]);
});

test("Restoring a saved Bi transform leaves already matching peer gates alone", () => {
  const {settings,affected,sample,source}=fixture();
  const bi={type:"logicle",t:65536,w:0,m:4,a:0} as const;
  const peer=sample.plots.find(p=>p.id==="q")!;
  peer.settings={...peer.settings,y_transform:bi};
  source.logicle_settings={1:{transform:bi}};
  const next={...settings,x_transform:{...bi,w:.5}};
  const restore={axis:"x",mode:"restore"} as const;
  assert.deepEqual(affected(next,true,undefined,restore),["p","same","hist"]);
  source.logicle_settings[1].expired=true;
  assert.deepEqual(affected(next,true,undefined,restore),["p","q","same","hist"]);
});

test("one paired scale warning includes affected gates on both channel directions exactly once",()=>{
  const {sample,source,settings}=fixture();
  const edit={mode:"pair",edits:[{axis:"x",mode:"automatic"},{axis:"y",mode:"below_zero",magnitude:97}]} as const;
  const affected=(linked:boolean)=>gatesForScaleEdit(sample,source,settings,linked,undefined,
    {mode:edit.mode,edits:[...edit.edits]}).map(g=>g.id);
  assert.deepEqual(affected(false),["p"]);
  assert.deepEqual(affected(true),["p","q","same","counts","hist"]);
});
