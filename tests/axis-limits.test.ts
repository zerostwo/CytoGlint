import assert from "node:assert/strict";
import test from "node:test";
import type { AxisRanges, PlotData, PlotState, Transform } from "../src/types.ts";
import { logicleScale, sourceLogicle } from "../src/axis-preview.ts";
import { splitAxisReset } from "../src/axis-reset.ts";
import { axisDialogPlan, belowChanged, startBelow, rangeChanged, resetSubmission, axisSubmission, fullLimits, limitHint, rangeProblem, startLimits, switchUnits, typeLimit } from "../src/axis-limits.ts";

const plot = (transform: Transform, histogram = false) =>
  ({
    kind: histogram ? "histogram" : "scatter",
    settings: { x_transform: transform, y_transform: transform },
    axis_ranges: { x: [0.12345678912345678, 45678], y: null },
  }) as PlotState;

test("numeric axis edits keep the raw peer exactly, including under a shared multiplier", () => {
  const source = plot({ type: "linear" });
  const x = startLimits(source, "x");
  const scaled = switchUnits(x, "scaled");
  assert.equal(scaled.caption, "(10⁴)");
  assert.equal(scaled.text[1], "4.5678");
  const changed = typeLimit(scaled, 1, "5.25");
  assert.deepEqual(changed.raw, [source.axis_ranges!.x![0], 52500]);
  assert.deepEqual(switchUnits(changed, "raw").text, [x.text[0], "52500"]);
  assert.deepEqual(x.raw, [0.12345678912345678, 45678]);
});

test("Asinh unit switching keeps nonlinear display positions out of raw limit edits", () => {
  const source = plot({ type: "asinh", cofactor: 150 });
  const y = startLimits(source, "y", [0, 1, 47100, 3060000]);
  const scaled = switchUnits(y, "scaled");
  assert.equal(scaled.caption, "(10⁶)");
  assert.deepEqual(scaled.text, ["0.0471", "3.06"]);
  assert.deepEqual(typeLimit(scaled, 1, "3.5").raw, [47100, 3500000]);
  assert.deepEqual(switchUnits(scaled, "raw"), y);
});

test("automatic limits stay automatic through display changes until edited", () => {
  const source = plot({ type: "log10" });
  const y = startLimits(source, "y", [0, 2, 1, 100000]);
  assert.equal(y.mode, "auto");
  const exps = switchUnits(y, "scaled");
  assert.equal(exps.mode, "auto");
  const full = fullLimits(exps, 1000000);
  assert.equal(full.mode, "full");
  assert.deepEqual(full.raw, [1, 1000000]);
  assert.deepEqual(full.text, ["0", "6"]);
  assert.equal(typeLimit(full, 1, "4").mode, "manual");
  assert.deepEqual(exps.text, ["0", "5"]);
  const next = typeLimit(exps, 0, "-1");
  assert.equal(next.mode, "manual");
  assert.deepEqual(next.raw, [0.1, 100000]);
  assert.equal(rangeProblem(source, "y", next.raw), undefined);
  assert.equal(rangeProblem(source, "y", typeLimit(exps, 0, "0").raw), undefined);
  assert.equal(rangeProblem(source, "y", typeLimit(exps, 1, "309").raw), "limits");
  assert.equal(rangeProblem(source, "y", typeLimit(exps, 0, "-500").raw), "log");
  assert.equal(rangeProblem(source, "y", typeLimit(exps, 0, "").raw), "limits");
  assert.deepEqual(source.axis_ranges!.y, null);
});

test("Log exponents are display-only and untouched values never round-trip via pow", () => {
  const source = plot({ type: "log10" });
  const x = startLimits(source, "x");
  assert.notEqual(10 ** Math.log10(x.raw[0]), x.raw[0]);
  assert.deepEqual(switchUnits(switchUnits(x, "scaled"), "raw"), x);
  assert.deepEqual(typeLimit(switchUnits(x, "scaled"), 1, "5").raw, [x.raw[0], 100000]);
});

test("axis input validation agrees with finite transformed and count domains", () => {
  const log = plot({ type: "log10" });
  const hist = plot({ type: "log10" }, true);
  assert.equal(rangeProblem(log, "x", [0, 99]), "log");
  assert.equal(rangeProblem(hist, "x", [-9, 30]), "log");
  assert.equal(rangeProblem(hist, "y", [-1, 99]), "counts");
  assert.equal(rangeProblem(hist, "y", [0, 99]), undefined);
  assert.equal(startLimits(hist, "y", [0, 1, 0, 2400]).caption, "(10³)");
  const linear = plot({ type: "linear" }, true);
  assert.equal(rangeProblem(linear, "x", [0, Number.MIN_VALUE]), "limits");
  assert.equal(rangeProblem(linear, "x", [-1e308, 1e308]), "limits");
  const bi = plot({ type: "logicle", t: 262144, w: 0.5, m: 4.5, a: 0 });
  assert.equal(startLimits(bi, "x").caption, "");
  assert.equal(rangeProblem(bi, "y", [-99, 0]), undefined);
  assert.equal(rangeProblem(bi, "x", [Number.MIN_VALUE, 2 * Number.MIN_VALUE]), "limits");
  for (const error of ["limits", "log", "counts"] as const) {
    assert.ok(limitHint(error, true));
    assert.ok(limitHint(error, false));
  }
});

test("range and Bi share one submission, with each unchanged part omitted", () => {
  const p = plot({ type:"logicle", t:262144, w:0.5, m:4.5, a:0 });
  const x = startLimits(p,"x"), y = startLimits(p,"y",[0,1,0,2]);
  const edit = { axis:"x", mode:"below_zero", magnitude:333 };
  const next = { original:0, text:"333", badInput:false };
  assert.deepEqual(axisSubmission(p,"x",{x,y},false,next), {edit,ranges:undefined});
  const rows = { x:typeLimit(x,1,"47500"), y:typeLimit(y,1,"45123.45") };
  const ranges = {x:[p.axis_ranges!.x![0],47500],y:[0,45123.45]};
  assert.deepEqual(axisSubmission(p,"x",rows,false,next),{ranges,edit});
  assert.deepEqual(axisSubmission(p,"x",rows,false,{...next,text:"0.00"}),{ranges,edit:undefined});
  assert.deepEqual(axisSubmission(p,"x",rows,true,next),{ranges:{x:ranges.x,y:null},edit});
  assert.deepEqual(axisSubmission(p,"x",rows,false,{text:"",badInput:false}),{ranges,edit:undefined});
  assert.deepEqual(axisSubmission(p,"x",{x,y},false,{...next,original:333}),{ranges:undefined,edit:undefined});
});

test("no partial write for invalid limits or magnitude, histogram count axis never sends Bi", () => {
  const p = plot({ type:"logicle", t:262144, w:0.5, m:4.5, a:0 });
  const x = typeLimit(startLimits(p,"x"),1,"12345"), y = startLimits(p,"y");
  for(const text of ["","-1","2147483648","abc","0.5","1e350"])
    assert.equal(axisSubmission(p,"x",{x,y},false,{text,original:0,badInput:false}).invalid,"bi");
  assert.equal(axisSubmission(p,"x",{x,y},false,{text:"",badInput:true}).invalid,"bi");
  const below = { text:"0",original:1,badInput:false };
  assert.equal(axisSubmission(p,"x",{x,y:typeLimit(y,1,"-1")},false,below).invalid,"y");
  assert.equal(axisSubmission(p,"x",{x,y},false,below).edit?.mode,"below_zero");
  assert.equal(axisSubmission({...p,kind:"histogram"},"y",{x,y},false,below).edit,undefined);
});

function twoBiAxes() {
  const x = sourceLogicle(65536, 325), y = sourceLogicle(65536, 65);
  const fixture: PlotState = {
    ...plot(x), id: "detail", axis_ranges:{ x:[-100,50000],y:[-140,60000] },
    settings: {x:2,y:3,x_transform:x,y_transform:y,max_points:20000},
    logicle_settings:{
      2:{transform:x,source:{range:65536,below_zero:325}},
      3:{transform:y,source:{range:65536,below_zero:65}},
    },
  };
  return fixture;
}

test("Bi fields restore each detector's own source and never submit a visual estimate", () => {
  const p = twoBiAxes();
  assert.equal(startBelow(p,"x")?.text,"325");
  assert.equal(startBelow(p,"y")?.text,"65");
  assert.equal(belowChanged(startBelow(p,"y")),false);
  assert.equal(belowChanged({...startBelow(p,"y")!,text:"65.0"}),false);
  assert.equal(belowChanged({...startBelow(p,"y")!,text:""}),true);
  assert.equal(belowChanged({...startBelow(p,"y")!,badInput:true}),true);
  p.logicle_settings![3].expired = true;
  assert.equal(startBelow(p,"y")?.original,undefined);
  assert.equal(startBelow(p,"y")?.text,"");
  assert.equal(belowChanged(startBelow(p,"y")),false);
  assert.equal(belowChanged({...startBelow(p,"y")!,text:"0"}),true);
  assert.equal(startBelow(p,"x")?.original,325);
  assert.equal(startBelow(p,"y",true),undefined);
  assert.equal(startBelow({...p,kind:"histogram"},"y"),undefined);
  p.settings.x_transform={type:"linear"};
  assert.equal(startBelow(p,"x"),undefined);
});

test("a Y Bi edit includes X and Y manual ranges in one validated command", () => {
  const p = twoBiAxes(), before = structuredClone(p);
  const x = startLimits(p,"x"), y = startLimits(p,"y");
  assert.equal(rangeChanged(p,"x",x),false);
  assert.equal(rangeChanged(p,"y",{...y,mode:"auto"}),true);
  const rows = {x:typeLimit(x,1,"49491.123456789"), y:typeLimit(y,0,"-191")};
  const below={...startBelow(p,"y")!,text:"213"};
  assert.deepEqual(axisSubmission(p,"y",rows,false,below),{
    ranges:{x:[-100,49491.123456789],y:[-191,60000]},
    edit:{axis:"y",mode:"below_zero",magnitude:213},
  });
  assert.equal(axisSubmission(p,"y",{...rows,x:typeLimit(x,0,"70000")},false,below).invalid,"x");
  assert.deepEqual(p,before);
});

test("a staged reset keeps peer edits, refits only the requested axis, and never infers from partial data", () => {
  const p = twoBiAxes();
  const x = logicleScale(p.logicle_settings![2].transform as ReturnType<typeof sourceLogicle>);
  const y = logicleScale(p.logicle_settings![3].transform as ReturnType<typeof sourceLogicle>);
  const data:PlotData = { plot_id:p.id,total:1,shown:1,population_total:1,indices:[0],
    bounds:[0,1,0,1],points:[[x.forward(-35),y.forward(-12),false]] };
  const modifications: AxisRanges = {x:[-100,50000],y:[-190,61234.56789123]};
  const original = structuredClone(modifications);
  const ready = resetSubmission(p,data,"x",modifications);
  assert.deepEqual(splitAxisReset(ready.edit,ready.ranges),{
    axis_ranges:{x:[-70,50000],y:modifications.y},logicle:{axis:"x",mode:"automatic"},
  });
  const partial = resetSubmission(p,{...data,bounds_is_preview:true},"x",modifications);
  assert.deepEqual(partial.ranges,{x:null,y:modifications.y});
  const noPeer = resetSubmission(p,data,"y");
  assert.equal(noPeer.ranges,undefined);
  assert.deepEqual(splitAxisReset(noPeer.edit).axis_ranges,{x:[-100,50000],y:[-24,60000]});
  assert.deepEqual(modifications,original);
});

test("two Bi rows validate before one commit, with raw endpoints and no partial range updates",()=>{
  const p=twoBiAxes();
  const draft={x:typeLimit(startLimits(p,"x"),1,"49001.123456789"),y:startLimits(p,"y")};
  const fields={x:{...startBelow(p,"x")!,text:"137"},y:{...startBelow(p,"y")!,text:"213"}};
  const before=structuredClone({p,draft,fields});
  const data={} as PlotData;
  const plan=axisDialogPlan(p,draft,false,fields,{});
  assert.deepEqual(plan.resolve(data),{
    ranges:{x:[-100,49001.123456789],y:[-140,60000]},
    edit:{mode:"pair",edits:[{axis:"x",mode:"below_zero",magnitude:137},{axis:"y",mode:"below_zero",magnitude:213}]}
  });
  for(const text of ["0.5","-1","2147483648",""]){
    const invalid=axisDialogPlan(p,draft,false,{...fields,y:{...fields.y,text}},{});
    assert.equal(invalid.invalidBi,"y");
    assert.equal(invalid.resolve(data),undefined);
  }
  assert.deepEqual({p,draft,fields},before);
});

test("Bi resets use full data from their own axis, partial preview is never fixed into a range",()=>{
  const p=twoBiAxes();
  const f=(n:number)=>logicleScale(p.logicle_settings![n].transform as ReturnType<typeof sourceLogicle>).forward;
  const data:PlotData={plot_id:p.id,total:1,shown:1,population_total:1,indices:[0],
    bounds:[0,1,0,1],points:[[f(2)(-35),f(3)(-12),false]]};
  const rows={x:startLimits(p,"x"),y:startLimits(p,"y")};
  const fields={x:startBelow(p,"x"),y:startBelow(p,"y")};
  const plan=axisDialogPlan(p,rows,false,fields,{x:true,y:true});
  const edit={mode:"pair",edits:[{axis:"x",mode:"automatic"},{axis:"y",mode:"automatic"}]};
  assert.deepEqual(plan.resolve(data),{ranges:{x:[-70,50000],y:[-24,60000]},edit});
  assert.deepEqual(plan.resolve({...data,bounds_is_preview:true}),{ranges:{x:null,y:null},edit});
  const mixed=axisDialogPlan(p,{...rows,y:typeLimit(rows.y,1,"58001.125")},false,
    {...fields,y:{...fields.y!,text:"0"}},{x:true});
  assert.deepEqual(mixed.resolve(data),{ranges:{x:[-70,50000],y:[-140,58001.125]},
    edit:{mode:"pair",edits:[{axis:"x",mode:"automatic"},{axis:"y",mode:"below_zero",magnitude:0}]}});
});

test("shared channels and profile axes never send contradictory Bi settings",()=>{
  const p=twoBiAxes();
  const draft={x:startLimits(p,"x"),y:startLimits(p,"y")};
  const fields={x:{...startBelow(p,"x")!,text:"101"},y:{...startBelow(p,"y")!,text:"202"}};
  const one=axisDialogPlan(p,draft,true,fields,{});
  assert.deepEqual(one.resolve({} as PlotData)?.edit,{axis:"x",mode:"below_zero",magnitude:101});
  p.settings.y=p.settings.x;
  assert.equal(axisDialogPlan(p,draft,false,fields,{}).resolve({} as PlotData),undefined);
});
