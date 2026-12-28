import {signalMessages} from '../src/locales/signal.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {MainCompensationDraft,clearedMainCompensation,type MainCompensationPreview,type MainCompensationRequest} from '../src/main-compensation-draft.ts';
import type {Workspace} from '../src/types';
const turn=()=>new Promise<void>(resolve=>queueMicrotask(resolve));
const result=(name:string):MainCompensationPreview=>({workspace:{name} as unknown as Workspace,affected_sample_ids:['authority','recipient']});
function setup(){const requests:MainCompensationRequest[]=[],published:(MainCompensationPreview|null)[]=[],errors:string[]=[],pending:boolean[]=[],releases:((value:MainCompensationPreview)=>void)[]=[],rejects:((error:Error)=>void)[]=[];
 const draft=new MainCompensationDraft(request=>{requests.push(request);return new Promise((resolve,reject)=>{releases.push(resolve);rejects.push(reject);});},value=>published.push(value),error=>errors.push(error),value=>pending.push(value));
 draft.open({sample_id:'authority',base:'opaque-opening'});return {draft,requests,published,errors,pending,releases,rejects};}
test('preview starts off; stopping freezes the last projection while Apply reads the newer exact draft',async()=>{
 const s=setup(),first=clearedMainCompensation([0,1]);s.draft.update(first);assert.equal(s.requests.length,0);
 s.draft.setEnabled(true);assert.equal(s.requests.length,1);const shown=result('old draft');s.releases[0](shown);await turn();assert.equal(s.published[0],shown);
 s.draft.setEnabled(false);const newer=clearedMainCompensation([0,1]);if(newer.kind==='model')newer.model.matrix[0][1]=.0731234567890123;
 s.draft.update(newer);assert.equal(s.requests.length,1);assert.equal(s.published.at(-1),shown);assert.deepEqual(s.draft.request?.change,newer);
 s.draft.setEnabled(true);assert.deepEqual(s.requests[1].change,newer);
});
test('Clear changes only selected ordinary domain while Restore remains a distinct opening-state operation',()=>{
 const s=setup(),channels=[5,2];const clear=clearedMainCompensation(channels);channels.push(7);
 assert.deepEqual(clear,{kind:'model',model:{channels:[5,2],matrix:[[1,0],[0,1]],method:'compensation',weights:null}});
 s.draft.update(clear);s.draft.update({kind:'restore'});assert.deepEqual(s.draft.request,{sample_id:'authority',base:'opaque-opening',change:{kind:'restore'}});assert.equal(s.requests.length,0);
});
test('Cancel and unchecked preview discard late results and failures without replacing accepted state',async()=>{
 const s=setup();s.draft.update(clearedMainCompensation([0,1]));s.draft.setEnabled(true);s.draft.setEnabled(false);s.releases[0](result('late'));await turn();assert.deepEqual(s.published,[]);
 s.draft.setEnabled(true);s.draft.cancel();s.rejects[1](new Error('stale failure'));await turn();assert.deepEqual(s.published,[null]);assert.equal(s.draft.request,null);assert.equal(s.errors.includes('stale failure'),false);
});
test('latest enabled draft wins; failed preview retains earlier successful projection and exposes error',async()=>{
 const s=setup();s.draft.update(clearedMainCompensation([0,1]));s.draft.setEnabled(true);s.draft.update({kind:'restore'});
 s.releases[1](result('restore'));await turn();s.releases[0](result('obsolete'));await turn();assert.equal(s.published.length,1);
 s.draft.update(clearedMainCompensation([0,1,2]));s.rejects[2](new Error('preview invalid'));await turn();assert.equal(s.published.length,1);assert.equal(s.errors.at(-1),'preview invalid');assert.equal(s.pending.at(-1),false);
});
test('draft and request snapshots are isolated from caller edits, accepted workspace, and preview mutations',async()=>{
 const s=setup(),change=clearedMainCompensation([0,1]);s.draft.update(change);if(change.kind==='model')change.model.matrix[0][1]=99;
 const request=s.draft.request!;if(request.change.kind==='model'){assert.equal(request.change.model.matrix[0][1],0);request.change.model.matrix[0][1]=7;}
 s.draft.setEnabled(true);assert.equal(s.requests[0].change.kind,'model');if(s.requests[0].change.kind==='model')assert.equal(s.requests[0].change.model.matrix[0][1],0);
 if(s.requests[0].change.kind==='model')s.requests[0].change.model.matrix[0][1]=42;
 const preserved=s.draft.request!;if(preserved.change.kind==='model')assert.equal(preserved.change.model.matrix[0][1],0);
 s.releases[0](result('preview'));await turn();assert.equal(s.draft.request?.change.kind,'model');
});

test('spectral preview carries ordered operations and hidden Clear intent without rewriting reference inputs',()=>{
 const s=setup(),residual={kind:'residual' as const,residual_matrix:[[1,-1],[1,1]],clear_sources:['hidden-A']};s.draft.update(residual);
 residual.clear_sources.length=0;residual.residual_matrix[0][1]=9;
 assert.deepEqual(s.draft.request?.change,{kind:'residual',residual_matrix:[[1,-1],[1,1]],clear_sources:['hidden-A']});
 const spectral={kind:'spectral' as const,draft:{sample_id:'authority',base:{model:{matrix:[[1,.2],[.1,1]]},palette:{frozen:{selected:{A:'reference-A'}}}},operations:[{kind:'clear',family:'height'},{kind:'restore',family:'area'}]}} as unknown as import('../src/main-compensation-draft.ts').MainCompensationChange;
 s.draft.update(spectral);assert.deepEqual(s.draft.request?.change,spectral);assert.equal(s.requests.length,0);
});

test('Restore while Preview is off changes Apply request without replacing the frozen view',async()=>{
 const s=setup();s.draft.update(clearedMainCompensation([0,1]));s.draft.setEnabled(true);const frozen=result('clear');s.releases[0](frozen);await turn();
 s.draft.setEnabled(false);s.draft.update({kind:'restore'});assert.equal(s.requests.length,1);assert.equal(s.published.at(-1),frozen);assert.deepEqual(s.draft.request?.change,{kind:'restore'});
});
test('main preview lifecycle labels and all backend diagnostics provide independent English and Chinese text',()=>{
 for(const key of ['signal.mainPublishExperiment','signal.mainPublishGroup','signal.mainSpecimenOpen','signal.mainSpecimenEdit','signal.mainSpecimenContext','signal.mainPreview','signal.mainPreviewFrozen','signal.mainRestore','signal.mainClear','Main compensation draft requires the active sample','Main compensation draft requires a reproducible model','Main compensation draft is stale; reopen the editor','Main compensation draft cannot change the analysis method','Main residual edit must preserve the reference model','Main spectral draft sample does not match the editor']){
  assert.ok(signalMessages[key]?.en);assert.match(signalMessages[key]['zh-CN'],/[\u3400-\u9fff]/);
 }
});

test('switching from CSV back to the grid invalidates a late CSV projection and previews the values Apply will use',async()=>{
 const s=setup(),grid=clearedMainCompensation([0,1]),csv=clearedMainCompensation([0,1]);
 if(grid.kind==='model')grid.model.matrix[0][1]=.2;if(csv.kind==='model')csv.model.matrix[0][1]=.35;
 s.draft.update(grid);s.draft.setEnabled(true);s.releases[0](result('grid'));await turn();
 s.draft.update(csv);s.releases[1](result('CSV'));await turn();assert.deepEqual(s.draft.request?.change,csv);
 // A later CSV refresh is still pending when the user switches to the grid.
 s.draft.update(csv);s.draft.invalidate();s.draft.update(grid);
 s.releases[3](result('returned grid'));await turn();s.releases[2](result('late CSV'));await turn();
 assert.equal(s.published.length,3);assert.deepEqual(s.published.at(-1),result('returned grid'));assert.deepEqual(s.draft.request?.change,grid);
 s.draft.setEnabled(false);s.draft.invalidate();s.draft.update(csv);assert.equal(s.requests.length,4);assert.deepEqual(s.published.at(-1),result('returned grid'));assert.deepEqual(s.draft.request?.change,csv);
});


test('specimen previews serialize successful history; Apply drains even after Preview is unchecked',async()=>{
 const s=setup();s.draft.open({sample_id:'authority',base:'owner-base',specimen_node_id:'specimen'});
 const first=clearedMainCompensation([0,1]);s.draft.update(first);s.draft.setEnabled(true);await turn();assert.equal(s.requests.length,1);
 s.draft.update({kind:'restore'});await turn();assert.equal(s.requests.length,1);
 s.draft.setEnabled(false);let completed=false;const final=s.draft.finalRequest(first).then(value=>{completed=true;return value;});
 s.releases[0](result('obsolete first'));await turn();await turn();assert.equal(s.requests.length,2);assert.deepEqual(s.requests[1].preview_steps,[first]);assert.equal(completed,false);assert.deepEqual(s.published,[]);
 s.releases[1](result('obsolete restore'));const request=await final;assert.deepEqual(request,{sample_id:'authority',base:'owner-base',specimen_node_id:'specimen',change:first,preview_steps:[first,{kind:'restore'}]});assert.deepEqual(s.published,[]);
});
test('specimen toggles stage intent without dispatch; subsequent final preserves successful unlink history',async()=>{
 const s=setup();s.draft.open({sample_id:'authority',base:'owner-base',specimen_node_id:'specimen'});
 const model={method:'compensation' as const,channels:[0,1],matrix:[[1,.2],[.1,1]],weights:null};
 const linked={kind:'ordinary' as const,model,link:true,auto_calculate:false};const unlinked={...linked,link:false};
 s.draft.update(linked);s.draft.setEnabled(true);await turn();s.releases[0](result('published'));await turn();
 s.draft.update(unlinked,false);await turn();assert.equal(s.requests.length,1);assert.equal(s.published.length,1);
 s.draft.update(unlinked);await turn();s.releases[1](result('revoked'));await turn();s.draft.update(linked,false);
 const request=await s.draft.finalRequest(linked);assert.deepEqual(request?.preview_steps,[linked,unlinked]);assert.deepEqual(request?.change,linked);
});
test('failed specimen preview is excluded; Cancel invalidates queued and in-flight history and finalization',async()=>{
 const s=setup();s.draft.open({sample_id:'authority',base:'owner-base',specimen_node_id:'specimen'});const change=clearedMainCompensation([0,1]);
 s.draft.update(change);s.draft.setEnabled(true);await turn();s.rejects[0](new Error('invalid preview'));await turn();assert.deepEqual((await s.draft.finalRequest(change))?.preview_steps,[]);
 s.draft.update(change);await turn();s.draft.update({kind:'restore'});const final=s.draft.finalRequest(change);s.draft.cancel();s.releases[1](result('late cancelled'));assert.equal(await final,null);assert.equal(s.requests.length,2);assert.deepEqual(s.published,[null]);assert.equal(s.draft.request,null);
});
