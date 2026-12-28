import test from "node:test";
import assert from "node:assert/strict";
import { acquisitionSummary } from "../src/active-sample.ts";

const file = { $TOT: "3400", $BTIM: "14:02:00.75", $ETIM: "14:02:17.75", $VOL: "1250.5" };
const summary = (keywords: Record<string, string>) => acquisitionSummary(3400, {sample_id:"s",keywords});

test("Active sample uses file events per elapsed second and converts nanolitres to microlitres", () => {
  assert.deepEqual(summary(file),{seconds:17,interval:"14:02:00.75 – 14:02:17.75",rate:200,volume:1.2505});
  assert.equal(summary({$vol:"2.4e4"}).volume,24);
  assert.deepEqual(summary({VOLUME:"2",Time:"100","$TIMESTEP":"1"}),{});
});
test("Active sample distinguishes FCS 3.0 sixtieths and decimal fractions", () => {
  for (const [$BTIM, $ETIM, expected] of [
    ["13:59:59:30","14:00:01:15",1.75],
    ["13:59:59.30","14:00:01.15",1.85],
    ["13:59:59.123","14:00:00",0.877],
    ["13:59:59","14:00:00.001",1.001],
  ] as const) assert.equal(summary({$BTIM,$ETIM}).seconds,expected);
});
test("Active sample suppresses invalid, reversed and ambiguous clock readings", () => {
  for (const $ETIM of ["", "14:02:00.75","12:00:00","24:00:01","15:60:00","15:30:60","16:00:00:60","16:00:00:10"])
    assert.deepEqual(summary({...file,$ETIM}),{volume:1.2505});
  assert.deepEqual(summary({...file,"$btim":"10:00:00"}),{volume:1.2505});
  assert.equal(summary({$BTIM:"23:59:00",$ETIM:"00:00:20"}).seconds,undefined);
});
test("Active sample rejects conflicting totals, suspect volume and pooled acquisitions", () => {
  assert.equal(summary({...file,$tot:"12"}).rate,undefined);
  assert.equal(summary({...file,$TOT:"12"}).rate,undefined);
  assert.equal(summary({...file,$TOT:""}).conflictingTotal,true);
  for(const $VOL of ["-2","0","NaN","1E309","1 μL","1,2","0x11"]) assert.equal(summary({$VOL}).volume,undefined);
  assert.equal(summary({...file,$vol:"1"}).volume,undefined);
  const src={file:"demo.fcs",events:1700,start:1,end:1700,date:"",time:"",sample_name:"demo"};
  assert.deepEqual(acquisitionSummary(3400,{sample_id:"s",keywords:file,merge_sources:[src,{...src,start:1701,end:3400}]}),{merged:true});
});
