import {test} from "node:test";
import assert from "node:assert/strict";
import {defaultFormat} from "../src/plot-format.ts";
import {defaultDisplay} from "../src/fit-panel.ts";
import {plotDisplayChoices} from "../src/studio-plot-options.ts";
import type {PlotDisplayOptions} from "../src/PlotDisplayControls.tsx";
import type {PlotState} from "../src/types.ts";

function panel(kind: PlotState["kind"], options: Partial<PlotDisplayOptions> = {},
               fit?: Parameters<typeof plotDisplayChoices>[5], plot: Partial<PlotState> = {}) {
  const calls: unknown[] = [];
  const emit = (v:unknown) => {calls.push(v)};
  const rows = plotDisplayChoices({kind,...plot} as PlotState, {
    appearance: defaultFormat, changeAppearance: emit, togglePseudocolor: () => emit("color"),
    recent: () => emit("recent"), limited: true, contour:emit, ...options
  }, false, "mixed", emit, fit);
  const row = (id:string) => {
    const value = rows.find(r => r?.action === id);
    assert.ok(value, id);return value;
  };
  return {calls,row,keys:rows.flatMap(r=>r ? [r.action] : [])};
}

test("mixed titles turn on together and the active grid is independent",()=>{
  const {row,keys,calls}=panel("scatter");
  assert.deepEqual(keys,["titles","grid","recent"]);
  assert.equal(row("titles").checked,"mixed");
  assert.equal(row("recent").checked,true);
  row("titles").run();row("grid").run();row("recent").run();
  assert.deepEqual(calls,[true,{grid:true},"recent"]);
  assert.deepEqual(panel("scatter",{recent:undefined}).keys,["titles","grid"]);
});

test("density and spectrum delegate pseudocolor without overwriting the palette",()=>{
  for(const kind of ["density","spectrum"] as const){
    const {keys,row,calls}=panel(kind,{appearance:{...defaultFormat,gradient:"gray"}});
    assert.equal(row("color").checked,false);row("color").run();
    assert.deepEqual(calls,["color"]);
    if(kind==="density"){
      row("smooth").run();assert.deepEqual(calls[1],{smoothDensity:!defaultFormat.smoothDensity});
    } else assert.deepEqual(keys,["titles","grid","color"]);
  }
});

test("base fills and contour presets skip unchanged writes",()=>{
  const {row,calls}=panel("histogram",{appearance:{...defaultFormat,fill:"solid"}});
  row("fill-solid").run();row("fill-tint").run();row("smooth").run();
  assert.deepEqual(calls,[{fill:"tint"},{smoothHistogram:!defaultFormat.smoothHistogram}]);
  const contour=panel("contour");
  contour.row("contour-10").run();contour.row("contour-2").run();contour.row("outliers").run();
  assert.deepEqual(contour.calls,[{contour_percent:2},{show_outliers:false}]);
  assert.equal(contour.row("outliers").stay,false);
  const custom=panel("contour",{},undefined,{show_outliers:false,contour_percent:5});
  assert.equal(custom.row("contour-5").checked,true);
  custom.row("outliers").run();assert.deepEqual(custom.calls,[{show_outliers:true}]);
});

test("overlay changes only the four public format fields, with its own fill vocabulary",()=>{
  const calls:unknown[]=[];
  const fmt={normalize:false,smooth:true,style:"overlaid",fill:"none"} as const;
  const value={...fmt,internal:"test"};
  const overlayHistogram={value,onChange:(v:unknown)=>{calls.push(v)}};
  const overlay=panel("histogram",{overlayHistogram});
  for(const id of ["style-overlaid","fill-none","style-half","fill-solid","fill-tint","normalize","smooth"])
    overlay.row(id).run();
  assert.deepEqual(calls,[{...fmt,style:"half"},{...fmt,fill:"filled"},{...fmt,fill:"tinted"},
    {...fmt,normalize:true},{...fmt,smooth:false}]);
  assert.deepEqual(overlay.calls,[]);
  const disabled=panel("histogram",{overlayHistogram:{...overlayHistogram,disabled:true}});
  for(const name of disabled.keys.slice(2))assert.ok(disabled.row(name!).disabled);
});

test("fit options replace base histogram edits and respect dependencies",()=>{
  const calls:string[]=[];
  const fit={display:{...defaultDisplay,components:false},labels:{stats:"stats",sum:"sum",fill:"fill",components:"components"},
    toggle:(id:string)=>{calls.push(id)},ready:true};
  const {row,keys}=panel("histogram",{},fit);
  assert.deepEqual(keys,["titles","grid","fit-stats","fit-sum","fit-components","fit-fill"]);
  assert.equal(row("fit-fill").disabled,true);
  row("fit-stats").run();assert.deepEqual(calls,["stats"]);
  assert.ok(panel("histogram",{},{...fit,ready:false}).row("fit-sum").disabled);
});
