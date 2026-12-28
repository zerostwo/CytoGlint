import test from "node:test";
import assert from "node:assert/strict";
import { newSampleLotChanges, lotFields, planWithLots, sampleLots } from "../src/sample-lots.ts";
import { qcChannelSet } from "../src/qc-channel-set.ts";
import type { Workspace, Sample } from "../src/types";

const lot={type:"QC Particles",id:"SS008765",expires:"2099-05-03"};
const reagent={type:"Demo",id:"T1"};
const keys={"Lot ID · QC Particles":"SS008765","Lot expiry · QC Particles":"2099-05-03","Lot ID · Demo":"T1"};
function project(...ids:string[]) {
  return {samples:ids.map(id=>({id,name:"renamed",sourceName:"raw.fcs",events:32,
    annotations:{note:"keep",keywords:{Other:"x"}}}))} as unknown as Workspace;
}

test("assign lots only to newly imported IDs even if the view order changes",()=>{
  const old=project("old"), loaded=project("new-1","old","new-2");
  const original=structuredClone(loaded);
  const changes=newSampleLotChanges(old,loaded,2,[lot,reagent]);
  assert.deepEqual(changes.map(c=>c.id),["new-1","new-2"]);
  for (const c of changes) {
    assert.equal(c.source,"raw.fcs");
    assert.deepEqual(c.expected,{note:"keep",keywords:{Other:"x"}});
    assert.deepEqual(c.value,{note:"keep",keywords:{Other:"x",...keys}});
    assert.deepEqual(sampleLots({annotations:c.value}),[lot,reagent]);
  }
  assert.deepEqual(original,loaded);
  assert.deepEqual(newSampleLotChanges(null,loaded,3,[]),[]);
  assert.equal(newSampleLotChanges(null,loaded,3,[reagent]).length,3);
});
test("refuse changed prior identities, repeated sample IDs, partially imported batches",()=>{
  const old=project("a","b");
  for(const next of [project("b","new"),project("a","b","b"),project("a","new","other")])
    assert.throws(()=>newSampleLotChanges(old,next,1,[lot]));
});
test("no partial batch if one field would replace an annotation or statistic",()=>{
  const loaded=project("1","2");
  for(const collision of ["lot ID · demo","Lot expiry · Demo"]) {
    loaded.samples[1].annotations!.keywords={[collision]:"x"};
    assert.throws(()=>newSampleLotChanges(null,loaded,2,[reagent]));
    assert.deepEqual(loaded.samples[0].annotations!.keywords,{Other:"x"});
  }
  loaded.samples[1].annotations={note:"",keywords:{},statistics:{"Lot ID · Demo":{uid:"a",table:"abc",column:"x"}}} as Sample["annotations"];
  assert.throws(()=>newSampleLotChanges(null,loaded,2,[reagent]));
  assert.throws(()=>lotFields([lot],Array.from({length:127},(_,i)=>String(i))));
  assert.throws(()=>lotFields([lot,{...lot,type:"qc particles"}]));
});
test("plan keeps entered fields intact and rejects malformed lot metadata",()=>{
  const plan={name:"A",keywords:{Other:"keep"}};
  assert.equal(planWithLots(plan,[]),plan);
  assert.deepEqual(planWithLots(plan,[lot,reagent]).keywords,{Other:"keep",...keys});
  assert.deepEqual(plan.keywords,{Other:"keep"});
  assert.throws(()=>planWithLots(plan,[{...lot,expires:"2027-02-29"}]));
  assert.deepEqual(sampleLots({annotations:{note:"",keywords:{"Lot ID · Demo":"",Batch:"a"}}}),[]);
});

const channels=["Time","FL1-A","FL1-H","FSC-W","SSC-A"].map((name,i)=>({name,label:i===2?"CD3":"",range:10}));
function example(x=0,y=1,kind="scatter") {
  return {source_original_channels:channels,original_channels:[],channels:[channels[3],channels[1],channels[0]],
    plots:[{id:"active",kind,settings:{x,y}}],active_plot_id:"active"} as unknown as Sample;
}
test("QC groups use original identities, normalized label search and raw channel order",()=>{
  const s=example();
  assert.deepEqual(qcChannelSet(s,0," ｃｄ3 "),{
    current:[1,3],all:[1,2,3,4],visible:[2],area:[1,4],height:[2],width:[3],
  });
  assert.deepEqual(qcChannelSet(s,2,"fl1").visible,[1]);
  assert.deepEqual(qcChannelSet(s,null,"").all,[0,1,2,3,4]);
  assert.deepEqual(qcChannelSet(example(0,2,"histogram"),0,"").current,[3]);
});
test("QC omits ambiguous, derived, time or spectrum axis suggestions",()=>{
  for(const s of [example(0,2),example(1,9),example(0,1,"spectrum"),
    {...example(),source_original_channels:[...channels,channels[1]]}])
    assert.deepEqual(qcChannelSet(s,0,"").current,[]);
});
