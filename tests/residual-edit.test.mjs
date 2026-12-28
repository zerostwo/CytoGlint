import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const server=await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});
after(()=>server.close());
const {clearResidualDraft,restoreResidualDraft,residualFamilies}=await server.ssrLoadModule('/src/residual-edit.ts');
const {appendSpectralOperation}=await server.ssrLoadModule('/src/spectral-draft.ts');
const {percentToMatrix}=await server.ssrLoadModule('/src/quick-compensation.ts');
const {default:Compensation}=await server.ssrLoadModule('/src/Compensation.tsx');
const {translate,translateDiagnostic}=await server.ssrLoadModule('/src/i18n-core.ts');

test('family clear changes source rows, preserves reciprocal and other-family coefficients, and stages hidden eligible sources',()=>{
 const rows=[['100','17','0'],['29','100','0'],['0','0','100']];
 const copy=JSON.stringify(rows);
 const draft=clearResidualDraft(rows,['A-H','B-H','A-A'],['A-H','hidden-H','A-A'],'height',[]);
 assert.equal(JSON.stringify(rows),copy);
 assert.deepEqual(draft.cells,[['100','0','0'],['29','100','0'],['0','0','100']]);
 assert.deepEqual(draft.clearSources,['A-H','hidden-H']);
 assert.deepEqual(percentToMatrix(draft.cells.map(row=>row.map(Number))),[[1,.29,0],[0,1,0],[0,0,1]]);
 const next=clearResidualDraft(draft.cells,['A-H','B-H','A-A'],['A-H','hidden-H','A-A'],'area',draft.clearSources);
 assert.deepEqual(next.clearSources,['A-H','hidden-H','A-A']);
 assert.deepEqual(clearResidualDraft(next.cells,['A-H','B-H','A-A'],['A-H'],'height',next.clearSources).clearSources,next.clearSources);
});

test('hidden-only clear remains a draft and family choices include accepted but uneditable outputs',()=>{
 assert.deepEqual(clearResidualDraft([],[],['hidden-A'],'area',[]),{cells:[],clearSources:['hidden-A']});
 assert.deepEqual(residualFamilies(['owner-A','Unpaired'],['hidden-H']),['height','area','other']);
 assert.deepEqual(clearResidualDraft([['100','5'],['6','100']],['owner-H','bad-H'],[],'height',[]),{cells:[['100','5'],['6','100']],clearSources:[]});
});

const channel=name=>({name,label:name,range:100});
const render=(overrides={},workspaceOverrides={})=>{
 const outputs=['A-H','B-H'].map(channel);
 const sample={id:'target',name:'target',events:0,original_channels:[channel('detector')],channels:[channel('detector'),...outputs],compensated:true,compensation_state:{method:'ls',channels:[0],matrix:[[1,.2]],source_channels:outputs,residual_matrix:[[1,.29],[.17,1]],weights:null},residual_edit_sources:['A-H','hidden-A'],...overrides};
 return renderToStaticMarkup(createElement(Compensation,{workspace:{samples:[sample],active_id:'target',...workspaceOverrides},busy:false,onClose(){},onApply:async()=>{},onResetResidual:async()=>{},onApplyResidualEdit:async()=>{}}));
};
test('dialog distinguishes deferred scoped Clear from immediate whole reset and obeys server ownership',()=>{
 const html=render();
 assert.match(html,/Clear selected family/);
 assert.match(html,/Reset all residual compensation now/);
 assert.match(html,/Apply saves the draft; Cancel discards it/);
 assert.match(html,/<option value="area">Area/);
 assert.match(html,/aria-label="B-H → A-H.*?disabled=""/);
 assert.ok(!render({residual_edit_sources:undefined}).includes('Clear selected family'));
});

test('all-disabled snapshot still offers scoped Clear but Apply starts disabled until a draft exists',()=>{
 const html=render({channels:[channel('detector')],compensation_state:{method:'ls',channels:[0],matrix:[[]],source_channels:[],residual_matrix:[],weights:null},residual_edit_sources:['hidden-A']});
 assert.match(html,/<button class="button">Clear selected family/);
 assert.match(html,/<button class="button primary" disabled=""/);
 assert.match(html,/<option value="area" selected="">Area/);
 for(const key of ['signal.residualClearScope','signal.clearResidualDraft','signal.residualClearPending','signal.residualClearDraftHelp','signal.residualFamily.other','signal.restoreResidualDraft','signal.residualRestoreCopiedHelp','signal.residualRestoreLocalHelp','signal.residualRestoreSelfHelp']){
   assert.notEqual(translate(key,{sources:'A-H'},'en-US'),key);
   assert.match(translate(key,{sources:'A-H'},'zh-CN'),/[\u3400-\u9fff]/);
 }
});

test('residual edit bridge sends visible matrix and latent clear identities as one command',async()=>{
 const previousWindow=globalThis.window,previousWorker=globalThis.Worker,requests=[];
 globalThis.window={};
 globalThis.Worker=class{postMessage(request){requests.push(request);queueMicrotask(()=>this.onmessage({data:{id:request.id,result:{samples:[]}}}));}};
 try{
  const bridge=await server.ssrLoadModule('/src/bridge.ts');
  const payload={sample_id:'target',residual_matrix:[[1,.29],[0,1]],clear_sources:['A-H','hidden-H']};
  await bridge.applyResidualEdit(payload);
  assert.equal(requests.length,1);assert.equal(requests[0].command,'apply_residual_edit');assert.deepEqual(requests[0].payload,payload);
  const draft={sample_id:'target',base:{model:{method:'wls'},palette:{revision:1},acquisition_calibration:null},operations:[{kind:'clear',family:'height'},{kind:'restore',family:'height'}]};
  await bridge.previewSpectralDraft(draft);await bridge.applySpectralDraft(draft);
  assert.deepEqual(requests.slice(1).map(item=>[item.command,item.payload]),[['preview_spectral_draft',draft],['apply_spectral_draft',draft]]);
 }finally{if(previousWindow===undefined)delete globalThis.window;else globalThis.window=previousWindow;if(previousWorker===undefined)delete globalThis.Worker;else globalThis.Worker=previousWorker;}
});


test('ordered spectral draft preserves reference and Clear chronology and only compacts adjacent same-axis overlays',()=>{
 const matrix={kind:'residual',source_names:['A','B'],matrix:[[1,.1],[.2,1]]};
 const edited={...matrix,matrix:[[1,.3],[.4,1]]};
 assert.deepEqual(appendSpectralOperation([matrix],edited),[edited]);
 const restore={kind:'restore',family:'other'};
 assert.deepEqual(appendSpectralOperation([matrix,restore],edited),[matrix,restore,edited]);
 const clear={kind:'clear',family:'other'};
 assert.deepEqual(appendSpectralOperation([matrix,clear],edited),[matrix,clear,edited]);
 const reference={kind:'references',active_owner:'Cells',disabled_sources:['B'],selections:[]};
 const changedAxes={kind:'residual',source_names:['A'],matrix:[[1]]};
 assert.deepEqual(appendSpectralOperation([matrix,reference],changedAxes),[matrix,reference,changedAxes]);
 const outputs={kind:'outputs',active_owner:'Cells',disabled_sources:[]};
 assert.deepEqual(appendSpectralOperation([matrix,reference,outputs],edited),[matrix,reference,outputs,edited]);
 const removal={kind:'remove_source',identity:{kind:'control',sample_id:'donor'}};
 assert.deepEqual(appendSpectralOperation([matrix,removal],changedAxes),[matrix,removal,changedAxes]);
 assert.deepEqual(appendSpectralOperation([matrix,removal],edited),[matrix,removal,edited]);
 assert.deepEqual(appendSpectralOperation([reference,removal],restore),[reference,removal,restore]);
 assert.deepEqual(appendSpectralOperation([matrix],changedAxes),[matrix,changedAxes]);
 assert.deepEqual(matrix.matrix,[[1,.1],[.2,1]]);
});

test('frozen compensation has one parent Apply and a deferred whole reset',()=>{
 const c=channel('A');
 const palette={revision:1,origin:{kind:'sample',id:'donor',name:'Donor'},owners:[],dyes:['A'],active_owner:null,disabled_sources:[],available_sources:['A'],frozen:{detectors:['detector'],paired:false,sources:[{name:'A',role:'dye',owner:null,options:[]}],backgrounds:[],selected:{},residual_names:['A'],residual_matrix:[[1]]}};
 const sample={id:'target',name:'target',original_channels:[channel('detector')],channels:[channel('detector'),c],compensation_palette:palette,residual_edit_sources:['A'],compensation_state:{method:'ls',channels:[0],matrix:[[1]],source_channels:[c],residual_matrix:[[1]],weights:null}};
 const html=renderToStaticMarkup(createElement(Compensation,{workspace:{samples:[sample],active_id:'target'},busy:false,onClose(){},onApply:async()=>{},onResetResidual:async()=>{},onPreviewSpectralDraft:async()=>{},onApplySpectralDraft:async()=>{}}));
 assert.match(html,/Apply changes/);assert.match(html,/Reset all residual compensation<\/button>/);
 assert.doesNotMatch(html,/Apply copied references|Discard reference changes|Reset all residual compensation now/);
 assert.match(html,/Apply saves all changes together; Cancel discards this draft/);
 assert.match(html,/<button class="button primary" disabled=""/);
 for(const key of ['signal.spectralDraftPending','signal.spectralDraftUnsaved','signal.spectralDraftFailed','signal.resetResidualDraft','signal.applySpectralDraft']){
  assert.notEqual(translate(key,{},'en-US'),key);assert.match(translate(key,{},'zh-CN'),/[\u3400-\u9fff]/);
 }
});


test('local Restore maps source and receiver identities, preserves unowned and other-family rows, and removes matching clears',()=>{
 const baseline={names:['A-H','B-H','A-A'],cells:[['100','17','8'],['29','100','9'],['6','7','100']]};
 const original=JSON.stringify(baseline);
 const names=['B-H','A-A','A-H','new-H'];
 const cells=[['100','1','2','3'],['4','100','5','6'],['7','8','100','9'],['10','11','12','100']];
 const draft=restoreResidualDraft(cells,names,['A-H','A-A','new-H'],'height',baseline,['A-H','B-H','A-A','new-H']);
 assert.deepEqual(draft.cells,[['100','1','2','3'],['4','100','5','6'],['17','8','100','0'],['0','0','0','100']]);
 assert.deepEqual(draft.clearSources,['B-H','A-A']);
 assert.equal(JSON.stringify(baseline),original);
 assert.equal(cells[2][0],'7');
 const restoredAfterClear=restoreResidualDraft(clearResidualDraft(baseline.cells,baseline.names,['A-H'],'height',[]).cells,baseline.names,['A-H'],'height',baseline,['A-H']);
 assert.deepEqual(restoredAfterClear,{cells:baseline.cells,clearSources:[]});
 assert.deepEqual(restoreResidualDraft(cells,names,[],'height',baseline,['B-H']),{cells,clearSources:['B-H']});
});

test('local Restore respects server edit eligibility',()=>{
 assert.match(render(),/<button class="button">Restore selected family<\/button>/);
 assert.match(render({residual_edit_sources:[]}),/<button class="button" disabled="">Restore selected family<\/button>/);
});

test('ordinary Restore includes full latent library-origin axes separately from Clear availability',()=>{
 const palette={revision:1,origin:{kind:'library',id:'library',name:'Library'},owners:[],dyes:['hidden-A'],active_owner:null,disabled_sources:['hidden-A'],available_sources:[],frozen:{detectors:['detector'],paired:false,sources:[{name:'hidden-A',role:'af',owner:'inactive',options:[{id:'numeric',title:'Numeric',origin:{kind:'library',setup_id:'numeric'},values:[1]}]},{name:'empty-H',role:'dye',options:[{id:'empty',title:'Empty',origin:{kind:'library',setup_id:'empty'},values:null}]}],backgrounds:[],selected:{'hidden-A':'numeric','empty-H':'empty'},residual_names:['hidden-A','empty-H'],residual_matrix:[[1]]}};
 const sample={id:'target',name:'target',original_channels:[channel('detector')],channels:[channel('detector')],compensation_palette:palette,residual_edit_sources:[],compensation_state:{method:'ls',channels:[0],matrix:[[]],source_channels:[],residual_matrix:[],weights:null}};
 const html=renderToStaticMarkup(createElement(Compensation,{workspace:{samples:[sample],active_id:'target'},busy:false,onClose(){},onApply:async()=>{},onResetResidual:async()=>{},onPreviewSpectralDraft:async()=>{},onApplySpectralDraft:async()=>{}}));
 assert.match(html,/<button class="button" disabled="">Clear selected family<\/button>/);
 assert.match(html,/<button class="button">Restore selected family<\/button>/);
 assert.match(html,/<option value="area" selected="">Area/);
 assert.match(html,/including disabled and inactive-owner outputs/);
 assert.doesNotMatch(html,/<option value="height"/);
});


test('individual Restore requires selected-self and resolves explicit overrides before implicit own source',()=>{
 const renderControl=(selection,globalSelection={kind:'library',setup_id:'global-library'})=>render({spectral_control:{specimen_id:'panel'},residual_edit_sources:['A-H']},{spectral_specimens:[{id:'panel',config:{sources:[{source_name:'A-H',selection:globalSelection}],members:[{sample_id:'target',own_sources:['A-H'],overrides:selection?[{source_name:'A-H',selection}]:[]}]}}]});
 const disabled=/<button class="button" disabled="">Restore selected family<\/button>/;
 const enabled=/<button class="button">Restore selected family<\/button>/;
 assert.match(renderControl({kind:'library',setup_id:'local-library'}),disabled);
 assert.match(renderControl({kind:'control',sample_id:'other'}),disabled);
 assert.match(renderControl({kind:'control',sample_id:'target'}),enabled);
 // Own-source fallback is self, independently of the aggregate's selected donor.
 assert.match(renderControl(undefined),enabled);
 assert.match(render({spectral_control:{specimen_id:'missing'},residual_edit_sources:['A-H']}),disabled);
});

test('native Restore respects disabled implicit self selection and local-only assembly',()=>{
 const renderNative=(assembly,selection)=>render({spectral_control:{specimen_id:'native'},residual_edit_sources:['A-H']},{spectral_specimens:[{id:'native',config:{sources:[{source_name:'A-H',selection}],members:[{sample_id:'target',own_sources:['A-H'],implicit_self_sources:false,assembly,overrides:[]}]}}]});
 const disabled=/<button[^>]*disabled=""[^>]*>Restore selected family<\/button>/;
 assert.match(renderNative('aggregate',{kind:'control',sample_id:'other'}),disabled);
 assert.match(renderNative('aggregate',{kind:'owner_baseline'}),disabled);
 assert.doesNotMatch(renderNative('aggregate',{kind:'control',sample_id:'target'}),disabled);
 assert.doesNotMatch(renderNative('local_only',{kind:'owner_baseline'}),disabled);
});


test('hidden owned Restore cancels pending Clear without inventing visible axes',()=>{
 const baseline={names:[],cells:[]};
 const cleared=clearResidualDraft([],[],['hidden-H'],'height',[]);
 assert.deepEqual(cleared,{cells:[],clearSources:['hidden-H']});
 assert.deepEqual(restoreResidualDraft(cleared.cells,[],['hidden-H'],'height',baseline,cleared.clearSources),{cells:[],clearSources:[]});
 const html=render({channels:[channel('detector')],compensation_state:{method:'ls',channels:[0],matrix:[[]],source_channels:[],residual_matrix:[],weights:null},spectral_control:{specimen_id:'panel'},residual_edit_sources:['hidden-H']},{spectral_specimens:[{id:'panel',config:{sources:[{source_name:'hidden-H',selection:{kind:'control',sample_id:'target'}}],members:[{sample_id:'target',own_sources:['hidden-H'],overrides:[]}]}}]});
 assert.match(html,/<button class="button">Restore selected family<\/button>/);
 assert.match(html,/<option value="height" selected="">Height/);
});


test('Restore eligibility diagnostic translates in both directions',()=>{
 assert.equal(translateDiagnostic('No restorable residual sources in the selected family','zh-CN'),'所选信号类型没有可恢复的残余补偿来源');
 assert.equal(translateDiagnostic('所选信号类型没有可恢复的残余补偿来源','en-US'),'No restorable residual sources in the selected family');
});

const pairedResidualModel=()=>({method:'ls',channels:[0,1],matrix:[[1,0],[0,1]],weights:null,source_channels:['Dye-H','Dye-A'].map(channel),spectral_bases:[{basis:'height',detector_indices:[0],source_indices:[0]},{basis:'area',detector_indices:[1],source_indices:[1]}],residual_matrix:[[1.25,.125],[-.25,.75]],residual_full_matrix:true});
const pairedResidualSample=model=>({id:'target',name:'Saved H/A',events:2,original_channels:['Detector-H','Detector-A'].map(channel),channels:['Detector-H','Detector-A','Dye-H','Dye-A'].map(channel),compensated:true,compensation_state:model,residual_edit_sources:['Dye-H','Dye-A']});

test('saved full residual matrix enables cross-family cells but keeps nonunit diagonal read-only',()=>{
 const sample=pairedResidualSample(pairedResidualModel());
 const html=render(sample);
 const input=name=>html.match(new RegExp(`<input[^>]*aria-label="${name}[^>]*>`))?.[0]??'';
 assert.match(input('Dye-H → Dye-H'),/value="125"/);assert.match(input('Dye-H → Dye-H'),/disabled=""/);
 assert.match(input('Dye-A → Dye-A'),/value="75"/);assert.match(input('Dye-A → Dye-A'),/disabled=""/);
 assert.match(input('Dye-H → Dye-A'),/value="-25"/);assert.doesNotMatch(input('Dye-H → Dye-A'),/disabled=/);
 assert.match(html,/Reference unmixing still uses separate H\/A solves/);
 assert.doesNotMatch(html,/Cross-family coefficients remain zero/);
 const regular=render({...sample,compensation_state:{...sample.compensation_state,residual_full_matrix:undefined}});
 assert.match(regular,/aria-label="Dye-H → Dye-A[^>]*disabled=""/);
 assert.match(regular,/Cross-family coefficients remain zero/);
 for(const key of ['paired.fullResidualHelp','paired.savedDiagonalReadOnly']){assert.notEqual(translate(key,{},'en-US'),key);assert.match(translate(key,{},'zh-CN'),/[\u3400-\u9fff]/);}
});

test('Restore reinstates saved nonunit diagonal and cross-family source coefficients after explicit Clear',()=>{
 const baseline={names:['Dye-H','Dye-A'],cells:[['125','-25'],['12.5','75']]};
 const cleared=clearResidualDraft(baseline.cells,baseline.names,baseline.names,'height',[]);
 assert.deepEqual(cleared.cells,[['100','0'],['12.5','75']]);
 const restored=restoreResidualDraft(cleared.cells,baseline.names,baseline.names,'height',baseline,cleared.clearSources);
 assert.deepEqual(restored,{cells:baseline.cells,clearSources:[]});
 const reordered=restoreResidualDraft([['100','0'],['0','100']],['Dye-A','Dye-H'],baseline.names,'height',baseline,[]);
 assert.deepEqual(reordered.cells,[['100','0'],['-25','125']]);
});

test('reference edits retain saved full residual semantics and independent H/A partition without guessing changed identities',async()=>{
 const {retainedResidualState,residualPairAllowed}=await server.ssrLoadModule('/src/residual-edit.ts');
 const model=pairedResidualModel(),before=structuredClone(model),names=model.source_channels.map(channel=>channel.name);
 assert.deepEqual(retainedResidualState(model,names),{residual_matrix:model.residual_matrix,residual_full_matrix:true});
 assert.throws(()=>retainedResidualState(model,['Different-H','Dye-A']),/paired.fullResidualIdentityChange/);
 assert.throws(()=>retainedResidualState(model,[...names].reverse()),/paired.fullResidualIdentityChange/);
 assert.throws(()=>retainedResidualState(model,names,false),/paired.fullResidualRequiresBases/);
 assert.deepEqual(retainedResidualState({...model,residual_full_matrix:false},['Different-H','Dye-A']),{residual_matrix:null});
 assert.equal(residualPairAllowed(model,0,1,names),true);
 assert.equal(residualPairAllowed({...model,residual_full_matrix:false},0,1,names),false);
 assert.equal(residualPairAllowed({...model,residual_full_matrix:undefined},0,1,names),false);
 assert.equal(residualPairAllowed({...model,method:'unmixed',residual_full_matrix:undefined,spectral_bases:null},0,1,names),false);
 assert.deepEqual(model,before);
 const ambiguous={...model,residual_full_matrix:false,source_channels:['A,B','C'].map(channel)};
 assert.deepEqual(retainedResidualState(ambiguous,['A','B,C']),{residual_matrix:null});
});

test('quick residual sliders honor full operator opt-in without removing reference partitions',async()=>{
 const {default:Quick}=await server.ssrLoadModule('/src/QuickCompensation.tsx');
 const renderQuick=model=>renderToStaticMarkup(createElement(Quick,{workspace:{samples:[pairedResidualSample(model)],active_id:'target',active_plot_id:'plot',settings:{x:2,y:3}},enabled:true,busy:false,previewing:false,onPreview(){},onCommit:async()=>true,onCancel(){},onUndo(){},onRedo(){}}));
 const model=pairedResidualModel(),html=renderQuick(model);
 assert.equal((html.match(/role="slider"/g)??[]).length,2);
 assert.match(html,/aria-orientation="horizontal"/);
 assert.match(html,/aria-orientation="vertical"/);
 assert.doesNotMatch(html,/data-warning="true"/);
 const regular=renderQuick({...model,residual_full_matrix:false});
 assert.match(regular,/data-warning="true"/);
 assert.match(regular,/Residual compensation cannot mix height and area families/);
 assert.doesNotMatch(regular,/role="slider"|type="number"/);
 assert.equal(model.spectral_bases.length,2);
});

test('shared full effective model does not grant a regular local donor cross-family editor or slider permissions',async()=>{
 const {default:Quick}=await server.ssrLoadModule('/src/QuickCompensation.tsx');
 const {residualPairAllowed}=await server.ssrLoadModule('/src/residual-edit.ts');
 const effective=pairedResidualModel(),regular={...effective,residual_matrix:[[1,0],[0,1]],residual_full_matrix:false};
 const specimens=[{id:'mixed',config:{members:[{sample_id:'target',own_sources:['Dye-A']}],sources:[]}}];
 const makeSample=local=>({...pairedResidualSample(effective),spectral_control:{specimen_id:'mixed',source_model:local},residual_edit_sources:['Dye-A']});
 const input=(html,name)=>html.match(new RegExp(`<input[^>]*aria-label="${name}[^>]*>`))?.[0]??'';
 const quick=sample=>renderToStaticMarkup(createElement(Quick,{workspace:{samples:[sample],active_id:'target',active_plot_id:'plot',spectral_specimens:specimens,settings:{x:2,y:3}},enabled:true,busy:false,previewing:false,onPreview(){},onCommit:async()=>true,onCancel(){},onUndo(){},onRedo(){}}));
 for(const local of [regular,null]){
  const sample=makeSample(local),html=render(sample,{spectral_specimens:specimens});
  assert.match(input(html,'Dye-A → Dye-H'),/disabled=""/);
  assert.doesNotMatch(quick(sample),/role="slider"/);
  assert.equal(residualPairAllowed(effective,1,0,['Dye-H','Dye-A'],local),false);
 }
 const full=makeSample(effective),html=render(full,{spectral_specimens:specimens});
 assert.doesNotMatch(input(html,'Dye-A → Dye-H'),/disabled=/);
 assert.match(input(html,'Dye-H → Dye-A'),/disabled=""/);
 assert.match(quick(full),/role="slider"/);
 // Same-family editing remains valid for a regular local donor.
 const sameFamily={...effective,spectral_bases:[{basis:'height',detector_indices:[0,1],source_indices:[0,1]}]};
 assert.equal(residualPairAllowed(sameFamily,0,1,['A-H','B-H'],regular),true);
});

test('model, clipboard and quick requests preserve full residual mode and exact diagonal through the bridge',async()=>{
 const previousWindow=globalThis.window,previousWorker=globalThis.Worker,requests=[];
 globalThis.window={};globalThis.Worker=class{postMessage(request){requests.push(request);queueMicrotask(()=>this.onmessage({data:{id:request.id,result:{samples:[]}}}));}};
 try{
  // Reset Vite's module graph to create a bridge worker owned by this test.
  const bridgeNode=await server.moduleGraph.getModuleByUrl('/src/bridge.ts');if(bridgeNode)server.moduleGraph.invalidateModule(bridgeNode);
  const bridge=await server.ssrLoadModule('/src/bridge.ts'),model=pairedResidualModel();
  await bridge.applyCompensation(model);
  await bridge.resolveMatrixClipboard({sample_id:'target',expected_model:model,model,paste:{grid:{kind:'parameter',indices:[2,3]},row:0,column:1,text:'-20'}});
  await bridge.resolveQuickCompensation({plot_id:'plot',source:2,target:3,percent:-20,interaction:{previous_percent:-25,expected_model:model}});
  assert.deepEqual(requests.map(request=>request.command),['compensate','resolve_matrix_clipboard','resolve_quick_compensation']);
  for(const actual of [requests[0].payload,requests[1].payload.model,requests[1].payload.expected_model,requests[2].payload.interaction.expected_model])assert.deepEqual(actual,model);
 }finally{if(previousWindow===undefined)delete globalThis.window;else globalThis.window=previousWindow;if(previousWorker===undefined)delete globalThis.Worker;else globalThis.Worker=previousWorker;}
});


test('reference editor keeps the saved full profile partitioned and explains unsupported output reshaping',async()=>{
 const {default:Settings}=await server.ssrLoadModule('/src/SpectralSettings.tsx');
 const sample=pairedResidualSample(pairedResidualModel());
 const html=renderToStaticMarkup(createElement(Settings,{sample,workspace:{samples:[sample]},referenceActions:{},busy:false,error:'',onClose(){},onApply:async()=>{}}));
 assert.match(html,/<input type="checkbox" disabled="" checked=""\/>/);
 assert.match(html,/saved full residual operator and H\/A reference partitions are retained/);
 assert.match(html,/Keep the output names and order unchanged/);
 for(const key of ['paired.fullResidualRequiresBases','paired.fullResidualIdentityChange','paired.fullResidualReferenceHelp']){assert.notEqual(translate(key,{},'en-US'),key);assert.match(translate(key,{},'zh-CN'),/[\u3400-\u9fff]/);}
});


test('unavailable derived plot keeps opted-in compensation history accessible without editing or preview controls',async()=>{
 const {default:Quick}=await server.ssrLoadModule('/src/QuickCompensation.tsx');
 const sample={...pairedResidualSample(pairedResidualModel()),can_undo_compensation:true,can_redo_compensation:true};
 const props={workspace:{samples:[sample],active_id:'target',active_plot_id:'plot',settings:{x:2,y:3},plot:{available:false}},enabled:false,historyEnabled:true,busy:false,previewing:false,onPreview(){throw Error('unavailable');},onCommit:async()=>{throw Error('unavailable');},onCancel(){},onUndo(){},onRedo(){},children:createElement('p',{},'Derived events unavailable')};
 const html=renderToStaticMarkup(createElement(Quick,props));
 const buttons=html.match(/<button[^>]*>[\s\S]*?<\/button>/g)??[];
 assert.equal(buttons.length,2);for(const button of buttons)assert.doesNotMatch(button,/disabled=/);
 assert.match(html,/Undo/);assert.match(html,/Redo/);assert.match(html,/Derived events unavailable/);
 assert.doesNotMatch(html,/role="slider"|<input|quick-preview-status|quick-confirm/);
 const busy=renderToStaticMarkup(createElement(Quick,{...props,busy:true}));assert.equal((busy.match(/disabled=""/g)??[]).length,2);
 const legacy=renderToStaticMarkup(createElement(Quick,{...props,historyEnabled:undefined}));assert.doesNotMatch(legacy,/quick-history|<button/);
 const unavailable=renderToStaticMarkup(createElement(Quick,{...props,workspace:{...props.workspace,samples:[{...sample,can_undo_compensation:false,can_redo_compensation:false}]}}));assert.equal((unavailable.match(/disabled=""/g)??[]).length,2);
});

test('plain plot tiles keep their sizing wrappers and do not inspect hidden compensation matrices', async () => {
  const {default: Quick} = await server.ssrLoadModule('/src/QuickCompensation.tsx');
  const sample = {
    id: 'target',
    get compensation_state() { throw Error('unused matrix was read'); },
  };
  for (const busy of [false, true]) {
    const html = renderToStaticMarkup(createElement(Quick, {
      workspace: {samples:[sample], active_id:'target', settings:{x:0,y:1}},
      enabled: false, historyEnabled: false, busy, previewing: false,
    }, createElement('canvas')));
    assert.equal(html, '<div class="quick-dock quick-plot-wrap"><div class="quick-plot-content"><canvas></canvas></div></div>');
  }
});
