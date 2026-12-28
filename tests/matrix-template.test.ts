import {test} from "node:test";
import assert from "node:assert/strict";
import { draftMatrixTemplate, matchMatrixTemplate, parseMatrixTemplate,
  sampleMatrixTemplate, serializeMatrixTemplate } from "../src/matrix-template.ts";
import { changeCatalog } from "../src/template-catalog.ts";
import type { SampleDetail } from "../src/sample-details";
import type { CompensationState, Sample } from "../src/types";

const channels=[{name:"FL1-A",label:"A",range:1024},{name:"FL2-A",label:"B",range:1024}];
const saved:CompensationState={channels:[0,1],method:"compensation",matrix:[[1,0.123456789012345],[0.125,1]],weights:null};
const target={id:"S",original_channels:channels,channels,plots:[],compensation_state:saved} as unknown as Sample;
const detail={sample_id:"S",keywords:{"$CYTSN":"demo","$P1G":"4","$P1N":"FL1-A","$P2N":"FL2-A",
  "$P1V":"450","$SRC":"private donor","$FIL":"secret.fcs"}} as unknown as SampleDetail;
const source=sampleMatrixTemplate(target,detail);
const text=serializeMatrixTemplate(source);
const draft={...saved,matrix:[[1,0],[0,1]]};
const imported=parseMatrixTemplate(text);

test("compensation templates export a precise independent matrix and no sample or event data",()=>{
  assert.equal(text.includes("private"),false);
  assert.equal(text.includes("secret"),false);
  assert.deepEqual(imported.instrument,{serial:"demo"});
  assert.deepEqual(imported.spillover.matrix,saved.matrix);
  assert.equal(imported.spillover.parameters[0].voltage,450);
  const shelf=changeCatalog({revision:0,folders:[],items:[]},{op:"save",text,item:{
    kind:"compensation",bytes:new TextEncoder().encode(text).length,name:"Spillover",id:"matrix",folder:"",created:1}});
  assert.equal(shelf.items[0].kind,"compensation");
  assert.equal(Object.hasOwn(shelf.items[0],"text"),false);
});

test("rejects wrong units, direction, unknown fields, malformed, singular and ambiguous matrices",()=>{
  const original=JSON.parse(text);
  for(const patch of [{version:2},{axes:"source-by-receiver"},{unit:"percent"},{events:[]},
    {instrument:{patient:"private"}},{spillover:{...source.spillover,events:[]}},
    {spillover:{...source.spillover,parameters:[channels[0],{...channels[0],name:"fl1-a"}]}},
    ...[[[1,1],[1,1]],[[1,1],[1,0]],[[1,9],[0,1]],[[1,"0"],[0,1]]].map(matrix=>({spillover:{...source.spillover,matrix}}))
  ])assert.throws(()=>parseMatrixTemplate(JSON.stringify({...original,...patch})));
  assert.throws(()=>parseMatrixTemplate(" ".repeat(1024*1024)+text));
});

test("reindex both axes together, keep exact coefficients, reject a different parameter selection",()=>{
  const result=matchMatrixTemplate(imported,target,detail,{...draft,channels:[1,0]});
  assert.deepEqual(result.model,{...draft,channels:[1,0],matrix:[[1,0.125],[0.123456789012345,1]]});
  assert.equal(result.changes,2);
  assert.ok(result.unknown);
  assert.equal(matchMatrixTemplate(imported,target,detail,saved).issue,"already");
  assert.equal(matchMatrixTemplate(imported,target,detail,{...draft,channels:[1,1]}).issue,"selection");
  assert.equal(matchMatrixTemplate(imported,target,detail,{...draft,channels:[0,1,2]}).issue,"selection");
  assert.deepEqual(draft.matrix,[[1,0],[0,1]]);
});

test("reject mismatched acquisition identity, known gains, labels, stale or partial metadata",()=>{
  const attempt=(keywords:Record<string,string>)=>matchMatrixTemplate(imported,target,
    {...detail,keywords:{...detail.keywords,...keywords}},draft);
  assert.equal(attempt({"$CYTSN":"other"}).issue,"instrument");
  assert.equal(attempt({"$P1G":"5"}).issue,"gain");
  assert.equal(attempt({"$P1V":"449"}).parameter,"FL1-A");
  assert.equal(matchMatrixTemplate(imported,{...target,original_channels:[{...channels[0],label:"other"},channels[1]]},detail,draft).issue,"channel");
  assert.equal(matchMatrixTemplate(imported,target,{...detail,sample_id:"other"},draft).issue,"source");
  assert.throws(()=>sampleMatrixTemplate(target,{...detail,sample_id:"other"}));
});

test("protect linked, spectral, control and legacy states and do not export a default empty draft",()=>{
  for(const patch of [{compensation_source_id:"owner"},{fcs_only_unmixed:true},{spectral_control:{}},
    {compensation_control:{}},{auto_compensation:{}},{compensation_state:{...saved,method:"unmixing"}}]){
    const protectedSample={...target,...patch} as Sample;
    assert.throws(()=>sampleMatrixTemplate(protectedSample,detail));
    assert.equal(matchMatrixTemplate(imported,protectedSample,detail,draft).issue,"protected");
  }
  const empty={...target,compensation_state:null} as Sample;
  assert.throws(()=>draftMatrixTemplate(empty,detail,draft));
  assert.deepEqual(draftMatrixTemplate(empty,detail,saved).spillover.matrix,saved.matrix);
  assert.throws(()=>draftMatrixTemplate({...empty,compensated:true},detail,saved));
  assert.equal(matchMatrixTemplate(imported,{...empty,compensated:true},detail,draft).issue,"protected");
});

test("a control in scope is only an available link, never an applied one",()=>{
  const receiver={...target,effective_compensation_source_id:"control",compensation_source_id:null};
  assert.deepEqual(sampleMatrixTemplate(receiver,detail).spillover.matrix,saved.matrix);
  assert.deepEqual(matchMatrixTemplate(imported,receiver,detail,draft).model,saved);
  const linked={...receiver,compensation_source_id:"control"};
  assert.throws(()=>sampleMatrixTemplate(linked,detail));
  assert.equal(matchMatrixTemplate(imported,linked,detail,draft).issue,"protected");
});

test("matrix templates reject explicit nonlinear, malformed and ambiguous $PnE in both directions",()=>{
  const linear={...detail,keywords:{...detail.keywords,$P1E:"0,0",$P2E:"0.0, 0.000"}};
  const checked=parseMatrixTemplate(serializeMatrixTemplate(sampleMatrixTemplate(target,linear)));
  assert.equal(checked.linearEncoding,true);
  assert.equal(imported.linearEncoding,undefined);
  assert.equal(matchMatrixTemplate(imported,target,linear,draft).unknown,true);
  assert.equal(matchMatrixTemplate(checked,target,detail,draft).unknown,true);
  assert.throws(()=>parseMatrixTemplate(JSON.stringify({...JSON.parse(text),linearEncoding:false})));
  const patches:Record<string,string>[]=[ ...["4,1","0,1","1,0","0,","0","0,,0","NaN,0","0x0,0","","1e-500,0"].map($P1E=>({$P1E})),
    {$p1e:"0,0"},{$P1N:"Different"}];
  for(const patch of patches) {
    const bad={...linear,keywords:{...linear.keywords,...patch}};
    assert.throws(()=>sampleMatrixTemplate(target,bad));
    assert.throws(()=>draftMatrixTemplate(target,bad,saved));
    assert.deepEqual(matchMatrixTemplate(checked,target,bad,draft),{issue:"encoding",parameter:"FL1-A"});
  }
});

test("matrix $PnE follows file order and ignores unselected channels",()=>{
  const reordered={...target,source_original_channels:[{...channels[0],name:"Other"},channels[1],channels[0]]};
  const data={...detail,keywords:{$P1N:"Other",$P1E:"4,1",$P2N:"FL2-A",$P2E:"0,0",$P3N:"FL1-A",$P3E:"0,0"}};
  const out=sampleMatrixTemplate(reordered,data);
  assert.equal(out.linearEncoding,true);
  assert.deepEqual(matchMatrixTemplate(out,reordered,data,{...draft,channels:[1,0]}).model?.matrix,[[1,0.125],[0.123456789012345,1]]);
  const bad={...data,keywords:{...data.keywords,$P3E:"4,1"}};
  assert.throws(()=>sampleMatrixTemplate(reordered,bad));
  assert.deepEqual(matchMatrixTemplate(out,reordered,bad,draft),{issue:"encoding",parameter:"FL1-A"});
});
