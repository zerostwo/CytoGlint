import {MainCompensationDraft,type MainCompensationPreview} from '../src/main-compensation-draft.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {MainModeDraft,openingMainModes,mainModesChanged,type MainCompensationModes,type MainModeRequest,type MainModeResolution} from '../src/main-compensation-modes.ts';
import {signalMessages} from '../src/locales/signal.ts';
const model={channels:[0,1],matrix:[[1,.2],[.1,1]],method:'compensation' as const,weights:null};
const request=(extra:Partial<MainModeRequest>={}):MainModeRequest=>({sample_id:'recipient',base:'opening',model:structuredClone(model),link:true,auto_calculate:null,action:'edit',...extra});
const tick=()=>new Promise<void>(resolve=>queueMicrotask(resolve));
function setup(){const calls:MainModeRequest[]=[],published:MainModeResolution[]=[],pending:boolean[]=[],errors:string[]=[],release:((value:MainModeResolution)=>void)[]=[],reject:((error:Error)=>void)[]=[];
 const draft=new MainModeDraft(input=>{calls.push(input);return new Promise((ok,fail)=>{release.push(ok);reject.push(fail);});},value=>published.push(value),value=>pending.push(value),message=>errors.push(message));return {draft,calls,published,pending,errors,release,reject};}
test('opening modes distinguish unavailable from unchecked and preserve partial manual metadata',()=>{
 const caps:MainCompensationModes={link:null,automatic:{checked:false,can_enable:true,reason:null,model,manual_parameters:['A-H']}};
 assert.deepEqual(openingMainModes(caps),{link:null,auto_calculate:false});assert.equal(mainModesChanged({link:null,auto_calculate:false},caps),false);assert.equal(mainModesChanged({link:null,auto_calculate:true},caps),true);assert.deepEqual(caps.automatic?.manual_parameters,['A-H']);
});
test('Apply shares the pending authoritative edit resolution and uses returned flags, without frontend equality guesses',async()=>{
 const s=setup(),input=request();input.model.matrix[0][1]=.2000000049;
 const edit=s.draft.resolve(input),apply=s.draft.resolve(input);assert.equal(edit,apply);await tick();assert.equal(s.calls.length,1);
 const response={model:input.model,link:false,auto_calculate:null};s.release[0](response);assert.deepEqual(await apply,response);assert.equal(s.published[0].link,false);
 const repeated=await s.draft.resolve(input);assert.deepEqual(repeated,response);assert.equal(s.calls.length,1);
});
test('Restore/Cancel invalidate late cached-model responses; a new choice remains independent',async()=>{
 const s=setup();const old=s.draft.resolve(request({action:'link'}));await tick();s.draft.invalidate();
 const current=s.draft.resolve(request({action:'automatic',link:null,auto_calculate:true}));await tick();const next={model:{...model,matrix:[[1,.35],[.15,1]]},link:null,auto_calculate:true};s.release[1](next);assert.deepEqual(await current,next);
 s.release[0]({model,link:true,auto_calculate:null});assert.equal(await old,null);assert.deepEqual(s.published,[next]);
});
test('failed mode resolution leaves the current matrix and flags untouched and supports explicit retry',async()=>{
 const s=setup(),input=request({action:'link'});const failed=s.draft.resolve(input);await tick();s.reject[0](Error('Unavailable authority'));assert.equal(await failed,null);assert.deepEqual(s.published,[]);assert.equal(s.errors.at(-1),'Unavailable authority');
 const retry=s.draft.resolve(input);await tick();s.release[1]({model,link:true,auto_calculate:null});assert.ok(await retry);assert.equal(s.calls.length,2);
});
test('a newer edit supersedes older resolver errors and requests capture exact input snapshots',async()=>{
 const s=setup(),input=request();const first=s.draft.resolve(input);input.model.matrix[0][1]=99;await tick();assert.equal(s.calls[0].model.matrix[0][1],.2);
 const second=s.draft.resolve(request({link:false}));await tick();s.reject[0](Error('old failure'));assert.equal(await first,null);assert.equal(s.errors.includes('old failure'),false);
 s.release[1]({model,link:false,auto_calculate:null});await second;assert.equal(s.published.length,1);
});
test('mode labels and read-only explanation are independently English and Chinese',()=>{
 for(const key of ['signal.mainLink','signal.mainAutoCalculate','signal.mainAutoReadOnly','signal.mainModePending']){assert.ok(signalMessages[key]?.en);assert.match(signalMessages[key]['zh-CN'],/[\u3400-\u9fff]/);}
});

test('unchecking a mode stages its intent and invalidates pending Preview without publishing or restoring the visible view',async()=>{
 const calls:unknown[]=[],visible:(MainCompensationPreview|null)[]=[],release:((value:MainCompensationPreview)=>void)[]=[];
 const preview=new MainCompensationDraft(input=>{calls.push(input);return new Promise(done=>release.push(done));},value=>visible.push(value),()=>{},()=>{});
 preview.open({sample_id:'recipient',base:'opening'});
 const ordinary={kind:'ordinary' as const,model,link:true,auto_calculate:null};preview.update(ordinary);preview.setEnabled(true);
 const shown={workspace:{label:'linked preview'},affected_sample_ids:['recipient']} as unknown as MainCompensationPreview;release[0](shown);await tick();
 preview.update(ordinary);preview.update({...ordinary,link:false},false);release[1]({workspace:{label:'obsolete'},affected_sample_ids:[]} as unknown as MainCompensationPreview);await tick();
 assert.deepEqual(visible,[shown]);assert.equal(calls.length,2);assert.deepEqual(preview.request?.change,{...ordinary,link:false});
 // A later confirmed edit is the next publication opportunity.
 preview.update({...ordinary,link:false});assert.equal(calls.length,3);
});
