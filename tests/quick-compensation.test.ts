import { motionPlan, type MotionFrame } from "../src/quick-motion.ts";
import { logicleScale } from "../src/axis-preview.ts";
import type { Workspace } from "../src/types";
import {matchingLibrarySources,selectSpecimenSource,validLibraryAfOwner} from '../src/spectral-specimen-selectors.ts';
import type {LibrarySnapshot} from '../src/spectral-library-types';
import {specimenDraftIsClean} from '../src/spectral-specimen-draft.ts';
import type {SpectralSpecimenConfig} from '../src/spectral-specimen-types';
import test from 'node:test';
import assert from 'node:assert/strict';
import {heldStepPercent,quickCellKey,quickIdentity,quickConfirmation,typedPercent} from '../src/quick-compensation.ts';
import {mixedPulseStatus,quickPairAvailable,QuickMatrixGesture,QuickGesture,SerialInteractionQueue,LatestPreviewQueue,compensationPercent,matrixToPercent,percentToMatrix,fluorescenceEligibility,stepPercent,quickSliderMaximum,quickSliderRange,quickPercent,residualChannels,spectralOutputsInactive} from '../src/quick-compensation.ts';

test('source-row percentage matrix transposes exactly to detector-row ratios',()=>{
  const sourceRows=[[100,20,1],[2,100,3],[4,5,100]],matrix=percentToMatrix(sourceRows);
  assert.deepEqual(matrix,[[1,.02,.04],[.2,1,.05],[.01,.03,1]]);
  assert.deepEqual(matrixToPercent(matrix),sourceRows);
  assert.equal(compensationPercent({channels:[2,4,6],matrix,method:'compensation'},2,4),20);
  assert.equal(compensationPercent({channels:[2,4,6],matrix,method:'compensation'},4,2),2);
});
test('fluorescence gating eligibility excludes scatter time width and requests unfamiliar name confirmation',()=>{
  const classify=(name:string)=>fluorescenceEligibility({name,label:'',range:100});
  for(const name of ['FSC-A','SSC-H','Time','FL1-W','DNA Width','FL1'])assert.equal(classify(name),'excluded');
  for(const name of ['FL1-A','FITC-H','PE-A'])assert.equal(classify(name),'known');
  assert.equal(classify('Detector7-A'),'confirm');assert.equal(stepPercent(20,.01),20.01);assert.equal(stepPercent(20,.1),20.1);assert.equal(stepPercent(0,-.1),0);assert.equal(stepPercent(800,.01),800);
});
test('preview queue only sends in-flight plus latest, and never paints superseded responses',async()=>{
  const sent:number[]=[],painted:number[]=[],resolvers:((n:number)=>void)[]=[];
  const queue=new LatestPreviewQueue<number,number>(input=>{sent.push(input);return new Promise(resolve=>resolvers.push(resolve));},result=>painted.push(result),()=>assert.fail('unexpected error'));
  queue.enqueue(1);queue.enqueue(2);queue.enqueue(3);assert.deepEqual(sent,[1]);resolvers[0](1);await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(sent,[1,3]);assert.deepEqual(painted,[]);resolvers[1](3);await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(painted,[3]);
});
test('only current gestures can report intermediate statistics, never paint older plots',async()=>{
  const completed:number[]=[],progress:number[]=[],resolvers:((n:number)=>void)[]=[];
  const queue=new LatestPreviewQueue<number,number>(
    ()=>new Promise(resolve=>resolvers.push(resolve)),n=>completed.push(n),
    ()=>assert.fail('unexpected error'),n=>progress.push(n));
  const finish=async(n:number)=>{resolvers.shift()!(n);await new Promise(resolve=>setImmediate(resolve));};
  queue.enqueue(1);queue.enqueue(2);queue.enqueue(3);
  await finish(1);
  assert.deepEqual(progress,[1]);assert.deepEqual(completed,[]);
  queue.cancel();queue.enqueue(4);
  await finish(3);
  assert.deepEqual(progress,[1]);assert.deepEqual(completed,[]);
  queue.enqueue(5);
  await finish(4);await finish(5);
  assert.deepEqual(progress,[1,4]);assert.deepEqual(completed,[5]);
});
test('slider range follows applied percentage at precise thresholds',()=>{
  for(const [value,maximum]of [[0,100],[99.99,100],[100,300],[199.99,300],[200,800],[800,800]])assert.equal(quickSliderMaximum(value),maximum);
});
test('cancelling on axis/sample change drops old results while retaining single flight',async()=>{
  const sent:number[]=[],painted:number[]=[],failures:unknown[]=[],resolvers:((n:number)=>void)[]=[];
  const queue=new LatestPreviewQueue<number,number>(input=>{sent.push(input);return new Promise(resolve=>resolvers.push(resolve));},result=>painted.push(result),error=>failures.push(error));
  queue.enqueue(1);queue.enqueue(2);queue.cancel();queue.enqueue(9);assert.deepEqual(sent,[1]);resolvers[0](1);await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(sent,[1,9]);assert.deepEqual(painted,[]);resolvers[1](9);await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(painted,[9]);assert.deepEqual(failures,[]);
});

test('spectral residual uses appended dye coordinates and leaves rectangular reference separate',()=>{
  const channel=(name:string)=>({name,label:name,range:100});
  const sample={plots:[],active_plot_id:null,gates:[],id:'s',name:'s',events:1,channels:['D1','D2','D3','A','B'].map(channel),original_channels:['D1','D2','D3'].map(channel),compensated:true,can_undo_compensation:false,can_redo_compensation:false,compensation_control:false,compensation_source_id:null,compensation_group:'g',compensation_state:{channels:[0,1,2],matrix:[[1,.1],[.2,1],[.4,.5]],method:'ls' as const,weights:null,source_channels:['A','B'].map(channel),residual_matrix:[[1,.25],[-.05,1]]}};
  assert.ok(quickPairAvailable(sample,3,4));
  assert.ok(!quickPairAvailable(sample,0,1));
  assert.deepEqual(residualChannels(sample),[3,4]);assert.equal(quickPercent(sample,3,4),-5);assert.equal(quickPercent(sample,4,3),25);assert.equal(quickPercent(sample,0,1),0);
  sample.compensation_state.residual_matrix=[[1,0],[0,1]];assert.equal(quickPercent(sample,3,4),0);
  assert.deepEqual(sample.compensation_state.matrix,[[1,.1],[.2,1],[.4,.5]]);
});
test('signed residual range thresholds and endpoint clamps match UI contract',()=>{
  assert.deepEqual(quickSliderRange(-9.998,true),[-10,10]);assert.deepEqual(quickSliderRange(9.998,true),[-10,10]);assert.deepEqual(quickSliderRange(-10,true),[-100,10]);assert.deepEqual(quickSliderRange(-10.01,true),[-100,10]);assert.deepEqual(quickSliderRange(10,true),[-10,100]);assert.deepEqual(quickSliderRange(10.01,true),[-10,100]);
  assert.equal(stepPercent(0,-.01,true),-.01);assert.equal(stepPercent(-99,-.01,true),-99);assert.equal(stepPercent(99,.01,true),99);assert.deepEqual(quickSliderRange(200,false),[0,800]);
});


test('saved spectral library mutations reject unapplied fixed-weight drafts',()=>{
  const saved:SpectralSpecimenConfig={name:'Control',detectors:['V1-A','V2-A'],sources:[],members:[],solver:{method:'wls',weights:[1,2]}};
  const draft=structuredClone(saved);
  assert.equal(specimenDraftIsClean(draft,saved,'1, 2','',0),true);
  assert.equal(specimenDraftIsClean(draft,saved,' 1 ; 2 ','',0),true);
  assert.equal(specimenDraftIsClean(draft,saved,'1, 3','',0),false);
  assert.equal(specimenDraftIsClean(draft,saved,'1,','',0),false);
  assert.equal(specimenDraftIsClean(draft,saved,'1, Infinity','',0),false);
  assert.equal(specimenDraftIsClean(draft,saved,'1, 2','',1),false);
  assert.equal(specimenDraftIsClean({...draft,name:'Changed'},saved,'1, 2','',0),false);
  assert.equal(specimenDraftIsClean(draft,saved,'1, 2','{"gain_mode":"linear"}',0),false);
  assert.equal(specimenDraftIsClean(draft,undefined,'1, 2','',0),false);
});


test('spectral library selectors enforce source roles and owned-AF override constraints',()=>{
  const snapshot=(setup_id:string,role:'dye'|'unstained'):LibrarySnapshot=>({setup_id,entry:{id:setup_id,revision:1,title:setup_id,role,material:'unknown',detectors:['V1-A'],spectra:[{source:{name:'Shared name',label:'',range:100},values:[1],normalization:'peak',use_qc_gain:false}]}});
  const config:SpectralSpecimenConfig={name:'Control',detectors:['V1-A'],sources:[{source_name:'Shared name',selection:{kind:'control',sample_id:'control'},role:'dye'}],members:[],solver:{method:'ls'},local_library:[snapshot('dye-library','dye'),snapshot('af-library','unstained')]};
  assert.deepEqual(matchingLibrarySources(config,'Shared name').map(item=>item.setup_id),['dye-library']);
  assert.deepEqual(matchingLibrarySources(config,'Shared name',true).map(item=>item.setup_id),['dye-library']);
  config.sources[0].role='af';
  assert.deepEqual(matchingLibrarySources(config,'Shared name').map(item=>item.setup_id),['af-library']);
  assert.deepEqual(matchingLibrarySources(config,'Shared name',true),[]);
  const selected=selectSpecimenSource({...config.sources[0],unstained_owner:{kind:'sample',sample_id:'raw-unstained'}},{kind:'library',setup_id:'af-library'});
  assert.deepEqual(selected.unstained_owner,{kind:'library',setup_id:'af-library'});
  assert.equal(validLibraryAfOwner(selected),true);
  assert.equal(validLibraryAfOwner({...selected,unstained_owner:{kind:'sample',sample_id:'raw-unstained'}}),false);
  assert.equal(validLibraryAfOwner({...selected,unstained_owner:{kind:'library',setup_id:'other-af'}}),false);
  assert.equal(validLibraryAfOwner({...selected,selection:{kind:'control',sample_id:'control'},unstained_owner:{kind:'sample',sample_id:'raw-unstained'}}),true);
});


test('explicit empty spectral outputs never fall back to raw detector residual coordinates',()=>{
 const channels=['D1-A','D2-A'].map(name=>({name,label:name,range:100}));
 const state={channels:[0,1],matrix:[[],[]],method:'ls' as const,weights:null,source_channels:[],residual_matrix:[]};
 const sample={plots:[],active_plot_id:null,gates:[],id:'s',name:'s',events:1,channels,original_channels:channels,compensated:false,can_undo_compensation:false,can_redo_compensation:false,compensation_control:false,compensation_source_id:null,compensation_group:'g',compensation_state:state};
 assert.equal(spectralOutputsInactive(state),true);assert.deepEqual(residualChannels(sample),[]);
 assert.equal(quickPercent(sample,0,0),0);assert.equal(quickPercent(sample,0,1),0);
 const legacy={...sample,compensation_state:{...state,matrix:[[1,0],[0,1]],source_channels:null}};
 assert.equal(spectralOutputsInactive(legacy.compensation_state),false);assert.deepEqual(residualChannels(legacy),[0,1]);
 assert.equal(spectralOutputsInactive({...state,method:'compensation'}),false);
});


test('interactive resolver preserves every callback and uses the last successful actual value',async()=>{
 const sent:{requested:number;previous:number}[]=[],painted:number[]=[],releases:((value:number)=>void)[]=[];
 const queue=new SerialInteractionQueue<number,number,number>(80,(requested,previous)=>{sent.push({requested,previous});return new Promise(resolve=>releases.push(resolve));},actual=>actual,actual=>painted.push(actual),()=>assert.fail('unexpected rejection'));
 const first=queue.enqueue(100),second=queue.enqueue(100),third=queue.enqueue(90);
 assert.deepEqual(sent,[{requested:100,previous:80}]);
 releases[0](100.1);await first;await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(sent[1],{requested:100,previous:100.1});
 releases[1](99.9);await second;await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(sent[2],{requested:90,previous:99.9});
 releases[2](90);await third;await queue.flush();assert.deepEqual(painted,[100.1,99.9,90]);
});
test('release waits for the complete interactive sequence instead of resolving the final raw value again',async()=>{
 let finish!:(n:number)=>void,flushed=false,calls=0;
 const queue=new SerialInteractionQueue(10,async(value:number)=>{calls++;return new Promise<number>(resolve=>finish=resolve);},actual=>actual,()=>{},()=>{});
 queue.enqueue(20);const release=queue.flush().then(()=>flushed=true);await Promise.resolve();assert.equal(flushed,false);
 finish(20.1);await release;assert.equal(flushed,true);assert.equal(calls,1);
});
test('cancelled interactive results cannot paint or advance the baseline for a new generation',async()=>{
 const sent:number[]=[],painted:number[]=[],releases:((value:number)=>void)[]=[];
 const queue=new SerialInteractionQueue(5,(_request:number,state)=>{sent.push(state);return new Promise<number>(resolve=>releases.push(resolve));},actual=>actual,actual=>painted.push(actual),()=>assert.fail('unexpected'));
 const old=queue.enqueue(10),dropped=queue.enqueue(11);queue.cancel();const fresh=queue.enqueue(12);
 assert.equal(await dropped,null);releases[0](10.1);assert.equal(await old,null);await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(sent,[5,5]);
 releases[1](12);assert.equal(await fresh,12);assert.deepEqual(painted,[12]);
});
test('a numerical rejection retains the preceding actual baseline and permits a later valid callback',async()=>{
 const previous:number[]=[],errors:string[]=[],painted:number[]=[];
 const queue=new SerialInteractionQueue(80,async(value:number,state)=>{previous.push(state);if(value===100)throw Error('both attempts rejected');return value;},actual=>actual,actual=>painted.push(actual),error=>errors.push(String(error)));
 assert.equal(await queue.enqueue(90),90);assert.equal(await queue.enqueue(100),null);assert.equal(await queue.enqueue(95),95);
 assert.deepEqual(previous,[80,90,90]);assert.deepEqual(painted,[90,95]);assert.equal(errors.length,1);
});
test('Bi-Variate interactive matrix state preserves exact returned coefficients between callbacks',async()=>{
 const initial=[[1,.0731234567890123],[.8,1]],actual=[[1,.0731234567890123],[1.0010000000000001,1]],seen:number[][][]=[];
 const queue=new SerialInteractionQueue(initial,async(_value:number,state)=>{seen.push(state);return actual;},matrix=>matrix,()=>{},()=>{});
 await queue.enqueue(100);await queue.enqueue(100);assert.equal(seen[0],initial);assert.equal(seen[1],actual);assert.equal(seen[1][1][0],actual[1][0]);
});


test('pulse finalization tracks successful gesture history, including a return to the opening value',()=>{
 const gesture=new QuickGesture();assert.equal(gesture.shouldFinalize(false),false);
 gesture.accept(20,20);assert.equal(gesture.shouldFinalize(false),false);
 gesture.accept(20,21);gesture.accept(21,20);assert.equal(gesture.shouldFinalize(false),true);
 assert.equal(gesture.shouldFinalize(true),false);
});
test('a rejected last callback blocks pulse finalization until another successful callback',()=>{
 const gesture=new QuickGesture();gesture.accept(20,21);gesture.reject();assert.equal(gesture.shouldFinalize(false),false);
 gesture.accept(21,21);assert.equal(gesture.shouldFinalize(false),true);
 const unchanged=new QuickGesture();unchanged.reject();unchanged.accept(20,20);assert.equal(unchanged.shouldFinalize(false),false);
});
test('queued release finalization sees the latest actual matrix after all pointer callbacks',async()=>{
 const gesture=new QuickGesture(),calls:{kind:string;previous:number;finalize:boolean}[]=[],pending:((value:number)=>void)[]=[];
 const queue=new SerialInteractionQueue<number,'move'|'finish',number>(20,(kind,previous)=>{calls.push({kind,previous,finalize:kind==='finish'&&gesture.shouldFinalize(false)});return kind==='move'?new Promise(resolve=>pending.push(resolve)):Promise.resolve(previous);},value=>value,(value,kind,previous)=>{if(kind==='move')gesture.accept(previous,value);},()=>assert.fail('unexpected'));
 const first=queue.enqueue('move'),second=queue.enqueue('move'),finished=queue.enqueue('finish');
 pending[0](21);await first;await new Promise(resolve=>setImmediate(resolve));pending[1](20);await second;await finished;
 assert.deepEqual(calls,[{kind:'move',previous:20,finalize:false},{kind:'move',previous:21,finalize:false},{kind:'finish',previous:20,finalize:true}]);
});
test('cancelling a delayed pointer callback prevents its queued pulse finalizer from running',async()=>{
 let resolve!:(value:number)=>void;const calls:string[]=[],gesture=new QuickGesture();
 const queue=new SerialInteractionQueue<number,string,number>(20,(kind,previous)=>{calls.push(kind);return kind==='move'?new Promise(done=>resolve=done):Promise.resolve(previous);},value=>value,(value,_,previous)=>gesture.accept(previous,value),()=>{});
 const moved=queue.enqueue('move'),finished=queue.enqueue('finish');queue.cancel();resolve(21);assert.equal(await moved,null);assert.equal(await finished,null);await queue.flush();assert.deepEqual(calls,['move']);assert.equal(gesture.shouldFinalize(false),false);
});


test('failed pulse finalization restores the entire gesture baseline and advances the queue from that restored matrix',async()=>{
 const opening=[[1,.0731234567890123],[.2,1]],gesture=new QuickMatrixGesture(),seen:number[][][]=[],painted:number[][][]=[];
 const queue=new SerialInteractionQueue<number[][],'move'|'finish'|'next',number[][]>(opening,async(kind,previous)=>{
  seen.push(previous);gesture.capture(previous);
  if(kind==='move')return [[1,.0731234567890123],[.21,1]];
  if(kind==='finish'){gesture.reject();return gesture.rollback();}
  return previous;
 },matrix=>matrix,matrix=>painted.push(matrix),()=>assert.fail('unexpected'));
 await queue.enqueue('move');await queue.enqueue('finish');await queue.enqueue('next');
 assert.deepEqual(painted[1],opening);assert.deepEqual(seen[2],opening);
 assert.notEqual(painted[1],opening);painted[1][0][1]=999;
 assert.equal(gesture.rollback()[0][1],.0731234567890123);
});


test('pulse finalization uses backend operator equivalence while retaining an earlier material change',()=>{
 const gesture=new QuickGesture();
 gesture.accept(20,20.0000000001,false);assert.equal(gesture.shouldFinalize(false),false);
 gesture.accept(20.0000000001,20.01,true);assert.equal(gesture.shouldFinalize(false),true);
 gesture.accept(20.01,20.0100000001,false);assert.equal(gesture.shouldFinalize(false),true);
 gesture.accept(20.0100000001,20.0100000001,false);assert.equal(gesture.shouldFinalize(false),true);
});

test("batched slider keeps all actual transitions, skips failed steps and paints only the last",async()=>{
 const accepted:number[][]=[],errors:string[]=[],frames:number[]=[];
 const queue=new SerialInteractionQueue<number,number,number>(0,async v=>v,
  actual=>actual,
  (actual,input,previous,more)=>{accepted.push([actual,input,previous]);if(!more)frames.push(actual);},
  reason=>errors.push(String(reason)),
  async(values,previous)=>{
   assert.deepEqual(values,[4,5,6]);assert.equal(previous,1);
   return [{value:3.9},{error:"invalid"},{value:6}];
  });
 const promises=[1,4,5,6].map(v=>queue.enqueue(v));
 await queue.flush();
 assert.deepEqual(await Promise.all(promises),[1,3.9,null,6]);
 assert.deepEqual(accepted,[[1,1,0],[3.9,4,1],[6,6,3.9]]);
 assert.deepEqual(frames,[6]);assert.deepEqual(errors,["Error: invalid"]);
});
test("cancelled batch never paints or advances a subsequent interaction",async()=>{
 let finish!:(data:{value:number}[])=>void,started!:()=>void;
 const active=new Promise<void>(resolve=>started=resolve);
 const queue=new SerialInteractionQueue<number,number,number>(0,async(v,s)=>s+v,
  v=>v,()=>{},()=>assert.fail("unexpected"),
  ()=>new Promise(resolve=>{finish=resolve;started();}));
 const tasks=[1,2,3].map(v=>queue.enqueue(v));
 await active;queue.cancel();
 const next=queue.enqueue(10);
 finish([{value:3},{value:6}]);
 assert.deepEqual(await Promise.all(tasks),[1,null,null]);
 assert.equal(await next,11);
});

test('quick compensation rejects scatter, missing and same axes but permits detector confirmation',()=>{
  const channels=['FSC-A','SSC-H','FL1-A','Detector7-H','PE-A'].map(name=>({name,label:name,range:100}));
  const sample={channels,original_channels:channels,plots:[],active_plot_id:null,gates:[],id:'s',name:'s',events:1,compensated:false,can_undo_compensation:false,can_redo_compensation:false,compensation_control:false,compensation_source_id:null,compensation_group:'g',compensation_state:null};
  for (const [x,y] of [[0,1],[0,2],[2,2],[2,9]]) assert.equal(quickPairAvailable(sample,x,y),false);
  assert.equal(quickPairAvailable({...sample,compensated:true},2,4),false);
  assert.equal(quickPairAvailable({...sample,unavailable_channels:{2:'missing'}},2,4),false);
  assert.ok(quickPairAvailable(sample,2,3));
  assert.ok(quickPairAvailable(sample,2,4));
  assert.equal(quickPairAvailable({...sample,fcs_only_unmixed:true},2,4),false);
  assert.equal(quickCellKey(sample,{sampleId:'s',source:4,target:2}),"parameter:4:2");
  for (const [sampleId,source,target] of [["other",2,4],["s",0,4],["s",2,2],["s",7,4]] as const)
    assert.equal(quickCellKey(sample,{sampleId,source,target}),undefined);
});

test("Temporary confirmations follow exact channels across plots and can be revoked", () => {
  const session = {};
  const channels = ["BL1-H","BL2-H","VL1-H"].map(name=>({name,label:"same",range:65536}));
  const sample = {
    id:"s1",name:"sample",events:200,channels,original_channels:channels,
    location:{plate:"A",well:"C1"},plots:[],active_plot_id:null,gates:[],
    compensated:false,can_undo_compensation:false,can_redo_compensation:false,
    compensation_control:false,compensation_source_id:null,compensation_group:"g",compensation_state:null,
  };
  const identity = quickIdentity(sample);
  const first = quickConfirmation(undefined, session, identity, [0,1]).update(true);
  assert.ok(quickConfirmation(first, session, identity, [1,0]).confirmed);
  assert.equal(quickConfirmation(first, session, identity, [0,2]).confirmed, false);
  const all = quickConfirmation(first, session, identity, [0,2]).update(true);
  assert.ok(quickConfirmation(all, session, identity, [1,2]).confirmed);
  const revoked = quickConfirmation(all, session, identity, [0,1]).update(false);
  assert.deepEqual(revoked.bySample.get(identity),[2]);
  assert.equal(quickConfirmation(revoked, session, identity, [2,0]).confirmed,false);
  assert.equal(quickConfirmation(first, {}, identity, [0,1]).confirmed,false);
  const other = quickIdentity({...sample,id:"s2"});
  const twoSamples = quickConfirmation(first,session,other,[0,2]).update(true);
  assert.ok(quickConfirmation(twoSamples,session,identity,[0,1]).confirmed);
  assert.equal(quickConfirmation(twoSamples,session,other,[0,1]).confirmed,false);
  for (const stale of [
    {...sample,id:"s2"}, {...sample,events:201}, {...sample,location:{plate:"A",well:"C2"}},
    {...sample,channels:[...channels].reverse()},
    {...sample,original_channels:[...channels].reverse()},
    {...sample,channels:channels.map(c=>({...c,label:"new"}))},
    {...sample,unavailable_channels:{1:"missing"}},
  ]) assert.equal(quickConfirmation(first,session,quickIdentity(stale),[0,1]).confirmed,false);
});

test("Quick numeric preview matches the committed hundredths without altering unchanged precision", () => {
  for (const raw of ["", " ", "NaN", "x", "Infinity", "-0.001", "800.0001"])
    assert.equal(typedPercent(raw,0,false),undefined);
  assert.equal(typedPercent("12.3456",10,false),12.35);
  assert.equal(typedPercent("12.3456",12.3456,false),12.3456);
  assert.equal(typedPercent("800",10,false),800);
  assert.equal(typedPercent("-2.776",10,true),-2.78);
  assert.equal(typedPercent("99.001",10,true),undefined);
});

function pulseFixture() {
  const channels = ["FL1-A", "FL2-H", "FL1-H", "FL2-A"].map(name => ({name, label: "same marker", range: 65536}));
  const sample = { channels, original_channels: structuredClone(channels), compensation_state: null };
  const layout: import("../src/detector-matrix").DetectorMatrixLayout = {
    third_party: true,
    detectors: [
      {id: "FL1", name: "same marker", parameters: [2, 0, null]},
      {id: "FL2", name: "same marker", parameters: [1, 3, null]},
    ],
  };
  return { sample, layout };
}

test("Mixed A/H adjustment needs distinct identified detectors and never relies on display markers", () => {
  const {sample, layout} = pulseFixture();
  assert.equal(mixedPulseStatus(sample,0,1), "checking");
  assert.equal(mixedPulseStatus(sample,0,1,layout), "single");
  assert.equal(mixedPulseStatus(sample,1,0,layout), "single");
  assert.equal(mixedPulseStatus(sample,2,3,layout), "single");
  assert.equal(mixedPulseStatus(sample,0,2,layout), "same");
  assert.equal(mixedPulseStatus(sample,3,1,layout), "same");
  assert.equal(mixedPulseStatus(sample,0,3,layout), undefined);
  assert.equal(mixedPulseStatus(sample,2,1,layout), undefined);
  const spectral = {...sample, compensation_state: {method:"unmixed" as const, channels:[0,1],matrix:[[1,0],[0,1]],weights:null}};
  assert.equal(mixedPulseStatus(spectral,0,1,layout), undefined);
});

test("Mixed sliders stay closed for ambiguous, absent, stale or unavailable detector slots", () => {
  const {sample, layout} = pulseFixture();
  assert.equal(mixedPulseStatus(sample,0,1,null), "unknown");
  assert.equal(mixedPulseStatus({...sample, unavailable_channels:{0:"missing"}},0,1,layout), "unknown");
  const invalid = structuredClone(layout);
  invalid.detectors.push(layout.detectors[1]);
  assert.equal(mixedPulseStatus(sample,0,1,invalid), "unknown");
  invalid.detectors.pop();
  invalid.detectors[1].parameters = [3,1,null];
  assert.equal(mixedPulseStatus(sample,0,1,invalid), "unknown");
  invalid.detectors[1].parameters = [null,null,1];
  assert.equal(mixedPulseStatus(sample,0,1,invalid), "unknown");
  invalid.detectors[1].parameters = [1,1,null];
  assert.equal(mixedPulseStatus(sample,0,1,invalid), "unknown");
  sample.channels[0].name = "FL4-A";
  assert.equal(mixedPulseStatus(sample,0,1,layout), "unknown");
});

test("A native acquisition can veto a mixed A/H pair even for different displayed parameter names", () => {
  const {sample, layout} = pulseFixture();
  const classify = (detector_channels:Record<string,string>) => mixedPulseStatus({
    ...sample, native_acquisition: { detector_channels } as import("../src/types").NativeAcquisition,
  },0,1,layout);
  assert.equal(classify({"FL1-A":"D1","FL2-H":"D1"}),"same");
  assert.equal(classify({"FL1-A":"D1"}),"unknown");
  assert.equal(classify({"FL1-A":"D1","FL2-H":"D2"}),"single");
  layout.detectors[1].id = "fl1";
  assert.equal(classify({"FL1-A":"D1","FL2-H":"D2"}),"same");
});


test("held compensation steps obey direction, visible bounds and spectral limits", () => {
  assert.equal(heldStepPercent(13, .01, false, [0, 100]), 13.01);
  assert.equal(heldStepPercent(13, -.1, false, [0, 100]), 12.9);
  assert.equal(heldStepPercent(99.98, .1, false, [0, 100]), 100);
  assert.equal(heldStepPercent(100, .01, false, [0, 100]), undefined);
  assert.equal(heldStepPercent(100, .01, false, [0, 300]), 100.01);
  assert.equal(heldStepPercent(0, -.01, false, [0, 100]), undefined);
  assert.equal(heldStepPercent(-9.95, -.1, true, [-10, 10]), -10);
  assert.equal(heldStepPercent(-99, -.1, true, [-100, 10]), undefined);
  assert.equal(heldStepPercent(99.1, .1, true, [-10, 100]), undefined);
});

test("a held track stops before the thumb passes its pointer on either axis", () => {
  assert.equal(heldStepPercent(13, .1, false, [0, 100], 13.1), 13.1);
  assert.equal(heldStepPercent(13.1, .1, false, [0, 100], 13.15), undefined);
  assert.equal(heldStepPercent(-2.1, -.1, true, [-10, 10], -2.2), -2.2);
  assert.equal(heldStepPercent(-2.2, -.1, true, [-10, 10], -2.23), undefined);
  assert.equal(heldStepPercent(13, .1, false, [0, 100], 8), undefined);
});

test("standard detector IDs need no acknowledgement, scatter aliases never authorize bars", () => {
  const check = (name: string) => fluorescenceEligibility({name,label:"FITC CD11b",range:262144});
  for (const name of ["BL1-A","RL1-A","VL4-H","YL2-Height","fl2_area"]) assert.equal(check(name),"known");
  for (const name of ["FS-A","SS-H","FSC2-A","Blue SSC-H","VSSC-A","BSSC-H","Side Scatter-A",
    "Time-A","EventWidth-H","Pressure-A","BL1-W","LightLoss (Violet)-A"]) assert.equal(check(name),"excluded");
  assert.equal(check("Unknown-A"),"confirm");
});

function motionRows(frame: MotionFrame) {
  return frame.points.map(([x,y,member], i) =>
    [frame.x?.[i] ?? x, frame.y?.[i] ?? y, member] as const);
}

test("display projection uses all detector paths, gains and event identities without modifying the baseline", () => {
  const linear = {type:"linear"};
  const plot = (id:string,x:number,y:number) => ({id,kind:"scatter",settings:{x,y,x_transform:linear,y_transform:linear}});
  // A = [[1,0,.2],[.1,1,0],[0,.5,1]]. New [.3] gives raw0=z0+.2*z2,
  // raw1=.3*z0+z1, raw2=.5*z1+z2. Validate by multiplying back into raw units.
  const model = {method:"compensation",channels:[0,1,2],matrix:[[1,0,.2],[.1,1,0],[0,.5,1]]};
  const sample = {id:"s",post_gain:[2,3,1],compensation_state:model,plots:[plot("p",0,1),plot("q",2,1)]};
  const view = (id:string,indices:number[],points:unknown[]) =>
    ({id,sample_id:"s",data:{points,indices,bounds:[-5000,5000,-5000,5000]}});
  const base = {active_id:"s",samples:[sample],plot_views:[
    view("p",[7,4],[[200,30,true],[-800,0,false]]),
    view("q",[4,7],[[50,0,false],[60,30,true]]),
  ]} as unknown as Workspace;
  const before = structuredClone(base);
  const plan = motionPlan(base, "p", {source:0,target:1,percent:30})!;
  const main = motionRows(plan.get("p")!(30)!), peer = motionRows(plan.get("q")!(30)!);
  for (const [i,[x,y,member]] of main.entries()) {
    const [other,receiver] = peer[1-i];
    assert.equal(member,!i);
    assert.equal(y,receiver);
    assert(Math.abs(x/2+.2*other-(i?-390:112))<1e-9);
    assert(Math.abs(.3*x/2+y/3-(i?-40:20))<1e-9);
    assert(Math.abs(.5*y/3+other-(i?50:65))<1e-9);
  }
  assert.deepEqual(motionRows(plan.get("p")!(10)!),base.plot_views[0].data.points);
  assert.deepEqual(base,before);
  base.plot_views[1].data.indices=[0,7];
  assert(!motionPlan(base,"p",{source:0,target:1,percent:30})?.has("q"));
  assert.equal(motionPlan(base,"p",{source:1,target:2,percent:30}),undefined);
  base.active_id="other";
  assert.equal(motionPlan(base,"p",{source:0,target:1,percent:30}),undefined);
});

test("motion keeps independent f64 frames and the opening membership at each sampled ordinal", () => {
  const linear = {type:"linear"};
  const points = Array.from({length:30001}, (_, i) => [i+0.125, i/3, i%3 === 0]);
  const base = {active_id:"s", samples:[{id:"s", plots:[{id:"p",kind:"scatter",
    settings:{x:1,y:0,x_transform:linear,y_transform:linear}}]}],
    plot_views:[{id:"p",sample_id:"s",data:{bounds:[0,32000,0,32000],points}}]} as unknown as Workspace;
  const project = motionPlan(base,"p",{source:0,target:1,percent:25})!.get("p")!;
  const first = project(25)!, second = project(50)!;
  assert.equal(first.basis,points);
  assert.equal(first.points.length,20000);
  assert.equal(first.points,second.points);
  assert.equal(first.y,undefined);
  assert.notEqual(first.x,second.x);
  for (let i = 0; i < first.points.length; i++) {
    const j = Math.floor(i * points.length / first.points.length);
    assert.equal(first.points[i],points[j]);
    assert.equal(first.x![i], j+0.125 - 0.25*(j/3));
    assert.equal(second.x![i], j+0.125 - 0.5*(j/3));
  }
});

test("Bi motion recomputes from opening events, retaining zero and signed spillover with missing matrix channels", () => {
  const bi = {type:"logicle",t:262144,w:.5,m:4.5,a:0} as const;
  const {forward} = logicleScale(bi);
  const points = [-40000,-1,0,1,40000].map(v=>[forward(v),forward(0),true]);
  const base = {active_id:"s",samples:[{id:"s",compensation_state:null,plots:[{
    id:"p",kind:"density",settings:{x:0,y:1,x_transform:bi,y_transform:bi},
  }]}],plot_views:[{id:"p",sample_id:"s",data:{bounds:[-1,1,-1,1],points}}]} as unknown as Workspace;
  const project = motionPlan(base,"p",{source:0,target:1,percent:15})!.get("p")!;
  for (const percent of [15,67.89,0,15]) {
    const next = motionRows(project(percent)!);
    for (const [i,v] of [-40000,-1,0,1,40000].entries()) {
      assert.equal(next[i][0],points[i][0]);
      assert(Math.abs(next[i][1]-forward(-v*percent/100))<1e-6);
    }
  }
});
