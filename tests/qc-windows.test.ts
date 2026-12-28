import { strict as assert } from "node:assert";
import test from "node:test";
import { summarizeWindows, windowAt, windowSeries, type WindowSummary } from "../src/qc-windows.ts";

const windows:WindowSummary[] = [0,1,2,3].map(i=>({
  start:i*50,end:i===3?231:(i+1)*50,rate:i===2?null:10,rate_flag:i===2,
  channels:[{channel:7,flagged:i===1,quantiles:[0,i+1,i+2]}]
}));
test("QC uses half-open acquisition intervals, including the longer last bin",()=>{
  assert.deepEqual([-1,0,49,50,149,150,230,231,NaN].map(i=>windowAt(windows,i)),[-1,0,0,1,2,3,3,-1,-1]);
  assert.equal(windowAt([],0),-1);
  assert.equal(windowAt([windows[0],windows[2]],95),-1);
});
test("QC window counts do not duplicate overlapping reasons and include isolated detector flags",()=>{
  const rows=summarizeWindows(windows,[[1,3,2],[49,50,1],[50,60,6],[60,100,4],[100,150,8]]);
  assert.deepEqual(rows.map(r=>[r.first,r.flagged,r.bits,r.marked]),[
    [1,3,3,true],[50,50,6,true],[100,50,8,true],[undefined,0,0,false]
  ]);
  assert.equal(rows[0].unstable,false);
  assert.deepEqual(summarizeWindows(windows,[[48,228,1]]).map(r=>r.flagged),[2,50,50,78]);
  assert.deepEqual(summarizeWindows(windows).map(r=>r.marked),[false,true,true,false]);
  assert.equal(summarizeWindows(windows)[0].flagged,undefined);
});
test("QC trace breaks at missing rates and uses reported channel indices, including zero",()=>{
  const rows=summarizeWindows(windows,[]);
  const series=windowSeries(rows,"rate",231);
  assert.equal(series.trace.match(/M/g)?.length,2);
  assert.ok(series.trace.endsWith(" 16H1000"));
  assert.equal(windowSeries(rows,0,231).trace,"");
  assert.deepEqual(windowSeries(rows,7,231).values.map(r=>r.value),[1,2,3,4]);
  assert.ok(windowSeries(rows,7,231).trace.endsWith("V2H1000"));
  assert.equal(windowSeries(rows,"flags",231).trace,"");
});

test("QC chart replay keeps the selected metric, gap and final bin boundaries",()=>{
  const rows=summarizeWindows(windows,[[1,3,1]]);
  const rate=windowSeries(rows,"rate",231);
  assert.deepEqual([rate.min,rate.max],[10,10]);
  assert.deepEqual([0,1,2,3].map(i=>rate.glyph(i).y),[16,16,null,16]);
  assert.deepEqual([0,1,2,3].map(i=>rate.glyph(i).state),[1,1,2,0]);
  assert.equal(rate.glyph(3).end,1000);
  const med=windowSeries(rows,7,231);
  assert.deepEqual([med.min,med.max,med.glyph(1).state],[1,4,2]);
  assert.deepEqual([med.glyph(0).y,med.glyph(3).y],[30,2]);
  assert.deepEqual([0,1,2,3].map(i=>windowSeries(rows,"flags",231).glyph(i).top),[9,1,1,15]);
});
