import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultFormat, loadStyle, serializeStyle, type PlotFormat } from "../src/plot-format.ts";
import { graphics, type GraphicObject } from "../src/plot-format-graphics.ts";
import { applyPlotFormat, formatTargets, formatOptions, type FormatPlan } from "../src/plot-format-targets.ts";

const items = formatOptions(["scatter","histogram","contour","density","spectrum"].map(
  (kind,i)=>({id:String(i),kind,name:"Same"})));
const targets = new Set(["0","1","2","3","4"]);
const expected:Record<GraphicObject, string[]> = {
  page:[...targets], grid:[...targets], dots:["0"], histogram:["1"], contour:["2"],
  palette:["3","4"], density:["3"], gates:["0","1","2","3"], values:["0","1","2","3"],
};

test("graphic selection intersects the requested scope with compatible plot identities",()=>{
  for(const key of graphics){
    assert.deepEqual([...formatTargets(items,"0","all",targets,key)],expected[key]);
    assert.deepEqual([...formatTargets(items,"0","selected",new Set(["0","3","stale"]),key)],
      expected[key].filter(id=>id==="0"||id==="3"));
    assert.equal(formatTargets(items,"deleted","all",targets,key).size,0);
  }
  assert.equal(formatTargets(items,"0","same",targets,"palette").size,0);
});

test("each graphic object transfers exactly its fields and preserves target typography and shared axis weights",()=>{
  const patches:Record<GraphicObject,Partial<PlotFormat>>={
    page:{background:"#fffeee",frame:false},grid:{grid:true,gridColor:"#ddbb99"},
    dots:{point:"#112233",outside:"#556677",dotSize:3,opacity:60,pointShape:"circle"},
    palette:{gradient:"custom",cold:"#000011",hot:"#ee3311"},
    density:{binSize:8,smoothDensity:true},
    histogram:{histogram:"#123456",fill:"none",smoothHistogram:true},contour:{contour:"#cc6633"},
    gates:{gateColor:"#ab6600",gateWidth:3,sourceColors:false,colorEvents:true},
    values:{gateName:false,percent:false,digits:3},
  };
  const from:PlotFormat=Object.assign({...defaultFormat,font:"Georgia",size:12,weight:3.5},...Object.values(patches));
  for(const graphic of graphics) {
    const to:PlotFormat={...defaultFormat,objects:{xTicks:{weight:2.25},title:{autoColor:true},gateLabel:{bold:true}}};
    const old=structuredClone(to);
    const plan:FormatPlan={value:from,graphic,targets};
    const applied=applyPlotFormat(to,plan,"0");
    assert.deepEqual(applied,{...old,...patches[graphic]});
    assert.deepEqual(loadStyle(serializeStyle(applied)),applied);
    assert.deepEqual(to,old);
    assert.deepEqual(applyPlotFormat(applied,plan,"0"),applied);
  }
});

test("a built-in palette does not override recipient custom stops or local density settings",()=>{
  const destination:PlotFormat={...defaultFormat,gradient:"custom",cold:"#340000",hot:"#99ffee",binSize:6,smoothDensity:true};
  const result=applyPlotFormat(destination,{graphic:"palette",value:{...defaultFormat,gradient:"gray"},targets});
  assert.deepEqual(result,{...destination,gradient:"gray"});
});
