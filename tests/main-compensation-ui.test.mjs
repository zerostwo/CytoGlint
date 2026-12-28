import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const server=await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});after(()=>server.close());
const {default:Compensation,MainCompensationModeControls}=await server.ssrLoadModule('/src/Compensation.tsx');
const {translateDiagnostic}=await server.ssrLoadModule('/src/i18n-core.ts');
const channel=name=>({name,label:name,range:100});
const sample={id:'target',name:'target',original_channels:['A-H','B-H'].map(channel),channels:['A-H','B-H'].map(channel),compensation_state:{method:'compensation',channels:[0,1],matrix:[[1,.2],[.1,1]],weights:null},compensated:true};
test('main preview starts unchecked, exposes ordinary Clear/Restore, and requires opening token before editing',()=>{
 let calls=0;const html=renderToStaticMarkup(createElement(Compensation,{workspace:{samples:[sample],active_id:'target'},busy:false,onClose(){},onApply:async()=>{calls++;return true;},onResetResidual:async()=>{},onApplyMainDraft:async()=>{calls++;return true;},onPreviewWorkspace:()=>{calls++;}}));
 assert.match(html,/type="checkbox" disabled=""\/>Preview/);assert.match(html,/>Clear<\/button>/);assert.match(html,/>Restore<\/button>/);assert.match(html,/Opening compensation draft/);assert.doesNotMatch(html,/main-compensation-preview-dock/);assert.equal(calls,0);
});

test('mode controls honor capability availability and checked Auto can be turned off while its matrix stays read-only',()=>{
 const automatic={checked:true,can_enable:false,reason:'Automatic compensation baseline is unavailable',model:null,manual_parameters:['A-H']};
 let calls=0;const render=(values,extra={})=>renderToStaticMarkup(createElement(MainCompensationModeControls,{capabilities:{link:{checked:false,can_enable:false,reason:'Compensation authority has no model',model:null,source_id:'source-1',source_name:'Original authority'},automatic},values,locked:false,pending:false,error:'',onChange(){calls++;},...extra}));
 const html=render({link:false,auto_calculate:true});
 assert.match(html,/type="checkbox" disabled=""\/>Link to Auto Compensation Specimen/);
 assert.match(html,/type="checkbox" checked=""\/>Auto Calculate/);
 assert.match(html,/Original authority/);assert.match(html,/Copy and Restore remain available/);assert.match(html,/Automatic compensation baseline is unavailable/);
 const pending=render({link:true,auto_calculate:true},{pending:true});assert.equal((pending.match(/disabled=""/g)??[]).length,2);assert.match(pending,/Resolving compensation mode/);
 const none=render({link:null,auto_calculate:null},{capabilities:{link:null,automatic:null}});assert.doesNotMatch(none,/checkbox/);assert.equal(calls,0);
});
test('new backend mode diagnostics translate through the shared diagnostic mechanism in both directions',()=>{
 for(const message of ['Main ordinary modes require an ordinary compensation model','Link mode is unavailable for this sample','Auto Calculate requires an ordinary control with an automatic setup','Link is unavailable','Auto Calculate is unavailable','Compensation authority is missing','Compensation authority has no model','Automatic compensation baseline is unavailable','Auto Calculate draft must use its automatic baseline']){
  const chinese=translateDiagnostic(message,'zh-CN');assert.match(chinese,/[\u3400-\u9fff]/);assert.equal(translateDiagnostic(chinese,'en-US'),message);
 }
});

test('specimen editor selects its bound source without rewriting active background; publication scope is explicit',()=>{
 const source={...sample,id:'source',name:'Bound authority'};const workspace={active_id:'target',samples:[sample,source],experiment_hierarchy:{nodes:[{id:'node',name:'Controls'}]}};
 const html=renderToStaticMarkup(createElement(Compensation,{workspace,specimenOwner:{node_id:'node',source_id:'source'},busy:false,onClose(){},onApply:async()=>true,onResetResidual:async()=>{},onApplyMainDraft:async()=>true,onPreviewWorkspace(){}}));
 assert.match(html,/data-main-specimen-owner="node"/);assert.match(html,/Control specimen: Controls · Matrix source: Bound authority/);assert.equal(workspace.active_id,'target');
 for(const scope of ['experiment','group']){const text=renderToStaticMarkup(createElement(MainCompensationModeControls,{capabilities:{link:{checked:true,can_enable:true,reason:null,model:null,source_id:'source',source_name:'Scope',scope_kind:scope},automatic:null},values:{link:true,auto_calculate:null},locked:false,pending:false,error:'',onChange(){}}));assert.match(text,scope==='group'?/Link to All Samples under the Same Group/:/Link to All Samples in this Experiment File/);assert.doesNotMatch(text,/Link to Auto Compensation Specimen/);}
});

test('ordinary specimen tree entry is separate from sample model buttons and cannot open a missing bound source',async()=>{
 const {default:Tree}=await server.ssrLoadModule('/src/ExperimentTree.tsx');let calls=0;
 const workspace={samples:[{...sample,events:0,gates:[],plots:[]}],active_id:'target',experiment_hierarchy:{name:'Study',nodes:[{id:'owner',name:'Control owner',kind:'specimen',parent_id:null,sample_ids:[],control:{kind:'ordinary',source_id:'target'}},{id:'missing',name:'Missing owner',kind:'specimen',parent_id:null,sample_ids:[],control:{kind:'ordinary',source_id:'gone'}}]}};
 const html=renderToStaticMarkup(createElement(Tree,{workspace,busy:false,error:'',onRun:async()=>false,onSample(){calls++;},onModel(){calls++;},onOrdinarySpecimen(){calls++;}}));
 assert.match(html,/<button aria-label="Edit compensation specimen: Control owner">Edit specimen compensation<\/button>/);
 assert.match(html,/<button disabled="" aria-label="Edit compensation specimen: Missing owner">/);assert.equal(calls,0);assert.equal(workspace.active_id,'target');
});

test('ordinary specimen diagnostics preserve English identifiers and provide Chinese repair guidance',()=>{
 for(const message of ["Ordinary compensation specimen does not exist", "Ordinary specimen owner does not match its registered source", "Ordinary compensation source does not exist", "Ordinary specimen editor requires a reproducible ordinary control model", "Compensation scope parent does not exist", "An ancestor scope already publishes compensation", "Ordinary specimen requires an explicit publication choice", "Ordinary specimen drafts cannot contain spectral or residual edits"]){const chinese=translateDiagnostic(message,'zh-CN');assert.match(chinese,/[\u3400-\u9fff]/);assert.equal(translateDiagnostic(chinese,'en-US'),message);}
});


test('already-unmixed residual editor uses existing dye axes and explicitly disables reference reconstruction',async()=>{
 const model={method:'unmixed',channels:[0,1],matrix:[],weights:null,source_channels:null,residual_matrix:[[1,.25],[.5,1]]};
 const imported={...sample,fcs_only_unmixed:true,compensation_state:model};
 const html=renderToStaticMarkup(createElement(Compensation,{workspace:{samples:[imported],active_id:imported.id},busy:false,onClose(){},onApply:async()=>true,onResetResidual:async()=>{}}));
 assert.match(html,/already-unmixed dye values/);assert.match(html,/Detector measurements are unavailable/);
 assert.match(html,/A-H/);assert.match(html,/B-H/);assert.doesNotMatch(html,/method is UNMIXED/);
 const {default:Tree}=await server.ssrLoadModule('/src/ExperimentTree.tsx');
 const tree=renderToStaticMarkup(createElement(Tree,{workspace:{samples:[{...imported,events:3,gates:[],plots:[]}],active_id:imported.id},busy:false,error:'',onRun:async()=>false,onSample(){},onModel(){}}));
 assert.match(tree,/<button disabled=""[^>]*aria-label="[^"]*Reference/);
 assert.match(tree,/Residual compensation/);
});

test('sharing from an already-unmixed sample selects residual-only scope and omits calibration controls',async()=>{
 const {default:Sharing}=await server.ssrLoadModule('/src/SharingSettings.tsx');
 const imported={...sample,fcs_only_unmixed:true,compensation_group:'Default group',compensation_state:{method:'unmixed',channels:[0,1],matrix:[],weights:null,residual_matrix:null}};
 const html=renderToStaticMarkup(createElement(Sharing,{workspace:{samples:[imported],active_id:imported.id},busy:false,error:'',run:async()=>true,onClose(){}}));
 assert.match(html,/<option value="residual" selected="">/);
 assert.match(html,/Only residual compensation can be copied/);
 assert.doesNotMatch(html,/copy-acquisition/);
});
