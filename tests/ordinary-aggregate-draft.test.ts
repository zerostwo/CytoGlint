import test from 'node:test';
import assert from 'node:assert/strict';
import {aggregateCells,aggregateModel,aggregateNumericStart,resolveAggregateEdits,OrdinaryAggregateDraft} from '../src/ordinary-aggregate-draft.ts';
const model={parameters:['A','B'],matrix:[[1,.10000000286102295],[.2000000057220459,1]]};
const opening={specimen_id:'registry',base:'accepted',model,automatic_model:model,auto_calculate:true,link:true,can_enable:true,editable_parameters:['A','B']};
const change={model,auto_calculate:false,link:true};
const response={workspace:{} as never,state:opening,affected_sample_ids:['donor','receiver']};
const deferred=<T>()=>{let resolve!:(v:T)=>void,reject!:(v:unknown)=>void;const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
test('aggregate cells transpose display but preserve unchanged exact coefficients',()=>{const cells=aggregateCells(model);assert.deepEqual(cells,[['100','20.000001'],['10','100']]);assert.deepEqual(aggregateModel(cells,model),model);cells[0][1]='35';assert.deepEqual(aggregateModel(cells,model)?.matrix,[[1,model.matrix[0][1]],[.35,1]]);cells[1][0]=' ';assert.equal(aggregateModel(cells,model),null);cells[1][0]='Infinity';assert.equal(aggregateModel(cells,model),null);assert.equal(aggregateModel([['1']],model),null);});
test('aggregate Apply waits for successful preview history and retains revocation order',async()=>{const first=deferred<typeof response>(),second=deferred<typeof response>();const requests:unknown[]=[],published:unknown[]=[];const draft=new OrdinaryAggregateDraft(async input=>{requests.push(input);return requests.length===1?first.promise:second.promise;},v=>published.push(v),()=>{},()=>{});draft.open(opening);draft.update(change);draft.update({...change,link:false});const final=draft.finalRequest({...change,link:true});await Promise.resolve();first.resolve(response);await new Promise(r=>setTimeout(r,0));second.resolve(response);const request=await final;assert.deepEqual(request?.preview_steps.map(step=>step.link),[true,false]);assert.equal(request?.change.link,true);assert.deepEqual(published,[]);assert.equal((requests[1] as {preview_steps:unknown[]}).preview_steps.length,1);});
test('cancel ignores late previews and never carries steps into a reopened registry',async()=>{const pending=deferred<typeof response>();const published:unknown[]=[];const draft=new OrdinaryAggregateDraft(()=>pending.promise,v=>published.push(v),()=>{},()=>{});draft.open(opening);draft.update(change);await Promise.resolve();draft.cancel();draft.open({...opening,specimen_id:'other'});pending.resolve(response);await new Promise(r=>setTimeout(r,0));const request=await draft.finalRequest(change);assert.equal(request?.specimen_id,'other');assert.deepEqual(request?.preview_steps,[]);assert.deepEqual(published,[null]);});
test('failed previews are excluded from the applied operation sequence',async()=>{const errors:string[]=[];const draft=new OrdinaryAggregateDraft(async()=>{throw Error('singular');},()=>{},e=>errors.push(e),()=>{});draft.open(opening);draft.update(change);const request=await draft.finalRequest(change);assert.deepEqual(request?.preview_steps,[]);assert.deepEqual(errors,['']);});

test('aggregate numeric recipe keeps the opening base and reports only newly failed pairs',async()=>{
 const first={source:'A',target:'B',percent:200,scope:'detector' as const};
 const previous=aggregateNumericStart(model);previous.numeric.edits=[first];previous.failures=[{source:'A',target:'B',percent:200,reason:'singular'}];previous.attempted=2;previous.applied=1;
 const snapshot=structuredClone(previous),requests:unknown[]=[];
 const second={source:'B',target:'A',percent:50,scope:'parameter' as const};
 const result=await resolveAggregateEdits(opening,previous,[second],async request=>{requests.push(request);return {model,failures:[...previous.failures,{source:'B',target:'A',percent:50,reason:'singular'}],attempted:3,applied:1};});
 assert.deepEqual(requests,[{specimen_id:'registry',base:'accepted',numeric:{base:'opening',edits:[first,second]}}]);
 assert.deepEqual(result.failures,[{source:1,target:0,percent:50,reason:'singular'}]);assert.equal(result.attempted,1);assert.equal(result.applied,0);assert.deepEqual(result.next.numeric.edits,[first,second]);assert.deepEqual(previous,snapshot);
});
test('automatic baseline and empty clear recipe retain exact model without text conversion',async()=>{
 const start=aggregateNumericStart(model,'automatic');
 const result=await resolveAggregateEdits(opening,start,[],async request=>{assert.deepEqual(request.numeric,{base:'automatic',edits:[]});return {model,failures:[],attempted:0,applied:0};});
 assert.deepEqual(result.next.model,model);assert.equal(result.next.numeric.base,'automatic');assert.deepEqual(result.failures,[]);
});

test('aggregate clipboard operation preserves exact grid text and ordered preceding cell recipe',async()=>{
 const previous=aggregateNumericStart(model);previous.numeric.edits=[{source:'A',target:'B',percent:35,scope:'parameter'}];previous.attempted=1;previous.applied=1;
 const operation={paste:{grid:{kind:'parameter' as const,indices:[0,1]},row:0,column:0,text:'wrong names\tB\tA\nB\t100\t45\nA\t15\t100'}};
 const placed={placed_cells:[{row:0,column:1},{row:1,column:0}],placed_receivers:['B','A'],skipped_cells:2,replayed:true};
 const result=await resolveAggregateEdits(opening,previous,[operation],async request=>{
  assert.deepEqual(request.numeric.edits,[...previous.numeric.edits,operation]);
  return {model:{...model,matrix:[[1,.15],[.45,1]]},attempted:5,applied:4,failures:[{source:'A',target:'B',percent:45,reason:'singular'}],clipboard:placed};
 });
 assert.equal(result.attempted,4);assert.equal(result.applied,3);assert.deepEqual(result.next.clipboard,placed);assert.equal(result.next.numeric.edits.length,2);assert.equal(previous.numeric.edits.length,1);assert.deepEqual(result.failures,[{source:0,target:1,percent:45,reason:'singular'}]);
});
test('numeric step after clipboard retains the paste snapshot and drops last-paste feedback',async()=>{
 const previous=aggregateNumericStart(model,'cleared');previous.numeric.edits=[{paste:{grid:{kind:'detector',ids:['FL1','FL2']},row:0,column:1,text:'NaN'}}];previous.clipboard={placed_cells:[],placed_receivers:[],skipped_cells:1,replayed:true};previous.attempted=8;previous.applied=8;
 const result=await resolveAggregateEdits(opening,previous,[{source:'A',target:'B',percent:40,scope:'parameter'}],async request=>{
  assert.equal(request.numeric.base,'cleared');assert.deepEqual(request.numeric.edits[0],previous.numeric.edits[0]);return {model,attempted:9,applied:9,failures:[]};
 });
 assert.equal(result.next.clipboard,undefined);assert.equal(result.attempted,1);assert.equal(result.applied,1);
});
