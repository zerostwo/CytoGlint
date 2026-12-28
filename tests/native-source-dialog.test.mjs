import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const server=await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});after(()=>server.close());
const {default:Dialog,nativeDialogRows,nativeSelfRows}=await server.ssrLoadModule('/src/NativeSourceDialog.tsx');
const {default:Specimen}=await server.ssrLoadModule('/src/SpectralSpecimen.tsx');
const {nativeSourceMessages}=await server.ssrLoadModule('/src/locales/native-sources.ts');
const {translate,translateDiagnostic}=await server.ssrLoadModule('/src/i18n-core.ts');
const {nativeControlSourceEligible,nativeMainSourceEditable,sameNativeSourceScope,nativeSourceContext}=await server.ssrLoadModule('/src/native-source-scope.ts');
const {default:Tree}=await server.ssrLoadModule('/src/ExperimentTree.tsx');
const {NativeSourceDraft,nativeResidualCopy,nativeResidualEditable,nativeResidualPaste}=await server.ssrLoadModule('/src/native-source-draft.ts');
const {MatrixCellDraft}=await server.ssrLoadModule('/src/matrix-cell-draft.ts');
const {default:ReferenceProfile,nativeReferenceDisplay,nativeReferenceOverlay,reconcileReferenceVisibility,toggleReferenceComparison,toggleReferenceDye,toggleReferenceCandidate,alignReferenceValues,referenceCurveSegments,referenceVisibilityGroups,referenceOverlayAxis,nativeReferenceFamilies,nativeReferencePlotDomain}=await server.ssrLoadModule('/src/NativeReferenceProfile.tsx');
const {default:AfInventory}=await server.ssrLoadModule('/src/NativeAfInventory.tsx');
const {nativeControlPendingKeys,nativeReferenceChangeParameters,controlStatusKey}=await server.ssrLoadModule('/src/availability.ts');
const {default:NativePendingStatus}=await server.ssrLoadModule('/src/NativeReferencePendingStatus.tsx');
const control=(id,name,selected)=>({native_id:1,sample_id:id,dye:'D',source_name:name,selected,sources:['D-H','D-A']});
const registry={sample_order:['b','a'],controls:[control('a','A',true),control('b','B',false)],libraries:[{native_id:3,group_id:'lib',dye:'D',source_name:'Library D',selected:false,sources:{'D-H':'lib-H','D-A':'lib-A'}}]};
const config={name:'Native group',detectors:['FL1-H','FL1-A'],sources:['D-H','D-A'].map(source_name=>({source_name,selection:{kind:'control',sample_id:'a'},role:'dye'})),members:[{sample_id:'a',own_sources:['D-H','D-A'],auto_update:true,disabled_sources:[],overrides:[{source_name:'D-H',selection:{kind:'library',setup_id:'lib-H'}},{source_name:'D-A',selection:{kind:'library',setup_id:'lib-A'}}]}],solver:{method:'ls'},native_projection:{rebuild:{source_registry:registry},recipients:{},sources:{},libraries:{},owner_reference:{},common:{gains:{},lasers:{}}}};
const workspace={samples:[{id:'a',name:'Control A',original_channels:[],compensation_state:null}],active_id:'a',spectral_specimens:[{id:'group',config,status:'valid',needs_update:false,error:null}]};
test('main source rows preserve native sample order and group library H/A into one checkbox',()=>{
 const rows=nativeDialogRows(registry);assert.deepEqual(rows.map(row=>row.key),['control:b','control:a','library:lib']);assert.deepEqual(rows[2].parameters,['D-H','D-A']);assert.deepEqual(rows[2].setupIds,['lib-H','lib-A']);
});
test('ordered main checkbox actions support complement selection and matching source names without mutating accepted registry',()=>{
 const original=structuredClone(registry);let rows=nativeDialogRows(registry,[{kind:'main',selection:{kind:'control',sample_id:'a'},checked:false}]);assert.deepEqual(rows.map(row=>row.selected),[true,false,true]);
 rows=nativeDialogRows(registry,[{kind:'main',selection:{kind:'control',sample_id:'a'},checked:false},{kind:'main',selection:{kind:'library',setup_id:'lib-A'},checked:true}]);assert.deepEqual(rows.map(row=>row.selected),[false,false,true]);assert.deepEqual(registry,original);
 const duplicate=structuredClone(registry);duplicate.libraries[0].source_name='A';rows=nativeDialogRows(duplicate,[{kind:'main',selection:{kind:'control',sample_id:'a'},checked:true}]);assert.deepEqual(rows.map(row=>row.selected),[false,true,true]);
});
test('self selection maps H/A library snapshots to one row and does not change main flags',()=>{
 const rows=nativeDialogRows(registry);assert.equal(nativeSelfRows(config,rows,[])[0].selected.key,'library:lib');
 const action={kind:'self',sample_id:'a',selection:{kind:'control',sample_id:'b'}};
 assert.equal(nativeSelfRows(config,rows,[action])[0].selected.key,'control:b');assert.deepEqual(nativeDialogRows(registry,[action]),rows);
});
test('dialog starts without Apply permission, exposes grouped sources and does not mutate opening configuration',()=>{
 const original=structuredClone(config);const html=renderToStaticMarkup(createElement(Dialog,{id:'group',config,workspace,busy:false,onClose(){},onPreview:async()=>{},onApply:async()=>true}));
 assert.equal((html.match(/type="checkbox"/g)||[]).length,3);assert.match(html,/Source for Control A: D/);assert.match(html,/disabled=""[^>]*>Apply sources/);assert.match(html,/Preview changes/);assert.deepEqual(config,original);
});
test('saved registry provides a source-dialog entry and missing registry does not',()=>{
 const props={workspace,busy:false,error:'',initialSpecimenId:'group',onClose(){},onConfigure:async()=>true,onRefresh:async()=>true,onRemove:async()=>true,onLibraryAction:async()=>null};
 assert.match(renderToStaticMarkup(createElement(Specimen,props)),/>Select reference sources<\/button>/);
 const other=structuredClone(workspace);delete other.spectral_specimens[0].config.native_projection.rebuild.source_registry;
 assert.doesNotMatch(renderToStaticMarkup(createElement(Specimen,{...props,workspace:other})),/>Select reference sources<\/button>/);
});
test('all source dialog labels register bilingual values with identical parameter contracts',()=>{
 for(const[key,message]of Object.entries(nativeSourceMessages)){assert.equal(translate(key,{},'en-US'),message.en);assert.equal(translate(key,{},'zh-CN'),message['zh-CN']);if(key.includes('.diagnostic.'))assert.equal(translateDiagnostic(message.en,'zh-CN'),message['zh-CN']);assert.deepEqual(message.en.match(/\{\w+\}/g)??[],message['zh-CN'].match(/\{\w+\}/g)??[]);}
});

test('missing self overrides never borrow global winner; one explicit pulse override sets the dye choice',()=>{
 const rows=nativeDialogRows(registry),copy=structuredClone(config);copy.members[0].overrides=[];copy.members[0].implicit_self_sources=false;
 assert.equal(nativeSelfRows(copy,rows,[])[0].selected,undefined);
 copy.members[0].implicit_self_sources=true;assert.equal(nativeSelfRows(copy,rows,[])[0].selected.key,'control:a');
 copy.members[0].overrides=[config.members[0].overrides[0]];assert.equal(nativeSelfRows(copy,rows,[])[0].selected.key,'library:lib');
});

test('parent apply diagnostics remain visible inside the independent dialog',()=>{
 const html=renderToStaticMarkup(createElement(Dialog,{id:'group',config,workspace,busy:false,externalError:'Native source preview is stale; preview the changes again',onClose(){},onPreview:async()=>{},onApply:async()=>false}));
 assert.match(html,/role="alert">Native source preview is stale; preview the changes again/);
});

test('unfinished native local validation is explicitly translated and displayed as an Apply limitation',()=>{
 const error='Native source change requires local reference validation; the complete native local matrix and parameter context is not yet available';
 assert.equal(translateDiagnostic(error,'en-US'),error);
 assert.equal(translateDiagnostic(error,'zh-CN'),'更改原生来源需要验证本地参考谱；完整的原生本地矩阵与参数上下文尚不可用');
 const html=renderToStaticMarkup(createElement(Dialog,{id:'group',config,workspace,busy:false,externalError:error,onClose(){},onPreview:async()=>{},onApply:async()=>false}));
 assert.ok(html.includes(error));
 assert.match(html,/role="alert"/);
});

test('native validation participation diagnostics retain missing provenance and repair guidance in both languages',()=>{
 const cases=[
  ['Native local validation participation is unknown because this project lacks raw self-source IDs; restore the original NCF or explicitly set self sources','此项目缺少原始自身来源 ID，无法确定哪些对照需要参与原生本地验证；请恢复原始 NCF 或显式设置自身来源'],
  ['Native local validation participation requires the original source registry','确定哪些对照参与原生本地验证需要原始来源注册表'],
 ];
 for(const [error,zh]of cases){
  assert.equal(translateDiagnostic(error,'en-US'),error);
  assert.equal(translateDiagnostic(error,'zh-CN'),zh);
 }
});

test('general review displays resolved pulse sources and membership while preserving original Apply payload',async()=>{
 const {reviewedSpecimenConfig,serializeSpecimenDraft}=await server.ssrLoadModule('/src/spectral-specimen-draft.ts');
 const draft=structuredClone(config),original=structuredClone(draft);
 draft.sources[0].selection={kind:'library',setup_id:'lib-H'};
 const before=structuredClone(draft);
 const report={resolved_sources:draft.sources.map(s=>({...s,selection:{kind:'library',setup_id:s.source_name==='D-H'?'lib-H':'lib-A'}})),resolved_members:[{...draft.members[0],overrides:[]}]};
 const resolved=reviewedSpecimenConfig(draft,report);
 assert.equal(resolved.sources[1].selection.setup_id,'lib-A');
 assert.deepEqual(resolved.members[0].overrides,[]);
 assert.deepEqual(draft,before);
 assert.equal(serializeSpecimenDraft(draft,{weights:'',imports:[],id:'group'}).sources[1].selection.kind,'control');
 assert.equal(reviewedSpecimenConfig(original,null),original);
});

function admittedFixture(){
 const cfg=structuredClone(config);cfg.native_projection.sources.a={};cfg.native_projection.recipients.a={gains:{},lasers:{}};cfg.native_projection.rebuild.acquired_recipients={a:{}};
 const sample={...workspace.samples[0],events:10,gates:[],plots:[],channels:[],compensation_state:{method:'ls'},spectral_control:{specimen_id:'group',source_model:{method:'ls'}}};
 return {cfg,sample};
}
test('control entry requires acquired aggregate membership and a complete unambiguous owned registry context',()=>{
 const {cfg,sample}=admittedFixture();assert.equal(nativeControlSourceEligible(cfg,sample),true);
 const bad=[c=>{delete c.native_projection.rebuild.acquired_recipients.a;},c=>{delete c.native_projection.sources.a;},c=>{c.members[0].assembly='local_only';},c=>{c.members[0].own_sources=['D-H'];},c=>{c.native_projection.rebuild.source_registry.controls.push({...c.native_projection.rebuild.source_registry.controls[0]});}];
 for(const mutate of bad){const copy=structuredClone(cfg);mutate(copy);assert.equal(nativeControlSourceEligible(copy,sample),false);}
 assert.equal(nativeControlSourceEligible(cfg,{...sample,events:0}),false);assert.equal(nativeControlSourceEligible(cfg,{...sample,spectral_control:{...sample.spectral_control,source_model:null}}),false);
});
test('individual scope allows only owned multi-candidate dye main changes and preserves explicit scope identity',()=>{
 const r=structuredClone(registry);r.controls.push({...control('c','C',true),dye:'E',sources:['E-H','E-A']});
 assert.equal(nativeMainSourceEditable({kind:'control',sample_id:'a'},r,'D'),true);
 assert.equal(nativeMainSourceEditable({kind:'control',sample_id:'a'},r,'E'),false);
 assert.equal(nativeMainSourceEditable({kind:'control',sample_id:'c'},r,'E'),false);
 assert.equal(nativeMainSourceEditable({kind:'specimen'},r,'E'),true);
 assert.equal(sameNativeSourceScope({kind:'control',sample_id:'a'},{kind:'control',sample_id:'b'}),false);assert.equal(sameNativeSourceScope({kind:'specimen'},{kind:'control',sample_id:'a'}),false);
});
test('individual dialog retains non-target rows read-only and clearly names shared effects',()=>{
 const {cfg,sample}=admittedFixture();cfg.members.push({...cfg.members[0],sample_id:'b'});cfg.native_projection.rebuild.source_registry.controls.push({...control('c','C',true),dye:'E',sources:['E-H']});cfg.native_projection.rebuild.source_registry.sample_order.push('c');
 const html=renderToStaticMarkup(createElement(Dialog,{id:'group',config:cfg,scope:{kind:'control',sample_id:'a'},workspace:{...workspace,samples:[sample,{...sample,id:'b',name:'Control B'}]},busy:false,onClose(){},onPreview:async()=>{},onApply:async()=>true}));
 assert.match(html,/Reference sources for Control A/);assert.match(html,/may update other members/);assert.match(html,/disabled=""[^>]*>Apply control source changes/);
 assert.match(html,/<select[^>]* disabled="" aria-label="Source for Control B: D"/);assert.match(html,/<select data-native-source-choice="true" aria-label="Source for Control A: D"/);
 assert.match(html,/<input[^>]* type="checkbox" disabled="" aria-label="Main source for E: C"/);
});
test('sample tree exposes an explicit inactive-control entry only with admitted native context',()=>{
 const {cfg,sample}=admittedFixture(),w={...workspace,active_id:'outside',samples:[sample],spectral_specimens:[{...workspace.spectral_specimens[0],config:cfg}]};
 const props={workspace:w,busy:false,error:'',onNativeControlSources(){},onRun:async()=>false,onSample(){},onPlot(){},onCreate(){},onGate(){},onFromGate(){},onLogicalGate(){},onModel(){}};
 assert.match(renderToStaticMarkup(createElement(Tree,props)),/aria-label="Select reference sources for Control A"/);assert.equal(w.active_id,'outside');
 const raw={...w,samples:[{...sample,events:0}]};assert.doesNotMatch(renderToStaticMarkup(createElement(Tree,{...props,workspace:raw})),/aria-label="Select reference sources for Control A"/);
});

test('individual entry rejects effective accepted/local backgrounds and unstained or AF roles while allowing exact zero background',()=>{
 const {cfg,sample}=admittedFixture();
 const zero={detector_values:[0,-0],addback:{mode:'explicit',values:[0,0]}};
 sample.compensation_state.spectral_background=structuredClone(zero);sample.spectral_control.source_model.spectral_background=structuredClone(zero);
 assert.equal(nativeControlSourceEligible(cfg,sample),true);
 for(const which of ['accepted','local'])for(const field of ['detector_values','addback']){
  const copy=structuredClone(sample),model=which==='accepted'?copy.compensation_state:copy.spectral_control.source_model;
  if(field==='detector_values')model.spectral_background.detector_values[0]=1e-30;else model.spectral_background.addback.values[0]=-1e-30;
  assert.equal(nativeControlSourceEligible(cfg,copy),false,`${which} ${field}`);
 }
 const bad=[c=>{c.backgrounds=[{sample_id:'a',gate_id:'negative'}];},c=>{c.sources[0].role='af';},c=>{c.sources[0].unstained_owner={kind:'sample',sample_id:'a'};},c=>{c.members[0].active_unstained_owner={kind:'sample',sample_id:'a'};}];
 for(const mutate of bad){const copy=structuredClone(cfg);mutate(copy);assert.equal(nativeControlSourceEligible(copy,sample),false);}
 sample.compensation_state.spectral_background={detector_values:[0,0],addback:{mode:'source_workflow',normalization_indices:[0,1]}};
 assert.equal(nativeControlSourceEligible(cfg,sample),true);
});

function residualView(){return {visible_source_names:['X-H','Y-H','X-A','Y-A'],source_names:['X-H','Y-H','X-A','Y-A'],matrix:[[1,.2,.03,0],[.1,1,0,0],[.04,0,1,.3],[0,0,.4,1]],comparison_source_names:['X-H','Y-H','X-A','Y-A'],comparison_matrix:[[1,.2,.03,0],[.1,1,0,0],[.04,0,1,.3],[0,0,.4,1]],editable_sources:['X-H','Y-H','X-A','Y-A'],library_readonly_sources:[],self_owned:true,source_changed:false,main_changed:false,residual_changed:false,can_clear:true,can_restore:false,diagnostics:[]};}
function combinedPreview(actions=[]){return {scope:{kind:'specimen'},base:JSON.stringify(actions),config,affected_samples:['a'],manual_pending:[],removed_sources:[],residual:residualView()};}
function draftController(preview=async request=>combinedPreview(request.actions),review=async()=>{}){
 const publications=[],pending=[];const draft=new NativeSourceDraft({id:'group',scope:{kind:'specimen'},expected_config:config},preview,view=>publications.push(view),value=>pending.push(value),review);return {draft,publications,pending};
}
test('native residual table copies source rows from receiver-major coefficients and restricts same-family editable sources',()=>{
 const view=residualView(),before=structuredClone(view);
 assert.deepEqual(nativeResidualCopy(view,'height'),{labels:['X-H','Y-H'],values:[['100','10'],['20','100']]});
 assert.deepEqual(nativeResidualCopy(view,'area').values,[['100','40'],['30','100']]);
 assert.equal(nativeResidualEditable(view,'X-H','Y-H'),true);assert.equal(nativeResidualEditable(view,'X-H','X-H'),false);assert.equal(nativeResidualEditable(view,'X-H','X-A'),false);
 view.editable_sources=['Y-H'];assert.equal(nativeResidualEditable(view,'X-H','Y-H'),false);assert.equal(nativeResidualEditable(view,'Y-H','X-H'),true);
 assert.deepEqual(view.matrix,before.matrix);
});
test('named residual paste skips headers, protected cells, invalid tokens, out-of-range and diagonal individually',()=>{
 const view=residualView();
 assert.deepEqual(nativeResidualPaste('Source / Receiver\tX-H\tY-H\r\nX-H\t100\t23\r\nY-H\t-100\t100',view,'height',0,0),[{source:'X-H',receiver:'Y-H',coefficient:.23},{source:'Y-H',receiver:'X-H',coefficient:-1}]);
 assert.deepEqual(nativeResidualPaste('NaN\tInfinity\n101\t-101',view,'height',0,0),[]);
 assert.deepEqual(nativeResidualPaste('1,5',view,'height',0,1),[]);
 view.editable_sources=['Y-H'];assert.deepEqual(nativeResidualPaste('100\t23\n25\t100',view,'height',0,0),[{source:'Y-H',receiver:'X-H',coefficient:.25}]);
 assert.deepEqual(nativeResidualPaste('50',view,'height',-1,-1),[]);assert.deepEqual(nativeResidualPaste('100',residualView(),'area',0,1),[{source:'X-A',receiver:'Y-A',coefficient:1}]);
});
test('private operations remain ordered across source, cell, Clear and Restore; explicit review binds exactly that sequence',async()=>{
 const requests=[],{draft}=draftController(async request=>{requests.push(structuredClone(request));return combinedPreview(request.actions);});
 await draft.run();assert.equal(draft.canApply,false);
 const ops=[{kind:'main',selection:{kind:'control',sample_id:'a'},checked:false},{kind:'cell',source:'X-H',receiver:'Y-H',coefficient:.23},{kind:'clear',family:'height'},{kind:'restore',family:'height'}];
 for(const op of ops)await draft.run(op);
 assert.deepEqual(draft.actions,ops);assert.equal(draft.canApply,false);await draft.run(undefined,true);assert.equal(draft.canApply,true);assert.deepEqual(draft.request().actions,ops);assert.equal(draft.request().base,JSON.stringify(ops));
 await draft.run({kind:'self',sample_id:'a',selection:{kind:'control',sample_id:'b'}});assert.equal(draft.canApply,false);
 assert.deepEqual(requests[3].actions,ops.slice(0,3));
});
test('source-refresh permissions and rebased comparison come from server, not final checked flags',async()=>{
 const {draft}=draftController(async request=>{const response=combinedPreview(request.actions);if(request.actions.length){response.residual.editable_sources=[];response.residual.comparison_matrix[1][0]=.37;response.residual.library_readonly_sources=['X-H'];}return response;});
 await draft.run();await draft.run({kind:'main',selection:{kind:'control',sample_id:'a'},checked:true});
 assert.deepEqual(draft.view.residual.editable_sources,[]);assert.equal(draft.view.residual.comparison_matrix[1][0],.37);assert.equal(nativeResidualEditable(draft.view.residual,'X-H','Y-H'),false);
});
test('serialized previews await acknowledgement and preserve partial backend result before allowing later actions',async()=>{
 let release;const gate=new Promise(resolve=>{release=resolve;});const calls=[];const {draft,publications}=draftController(async request=>{calls.push(structuredClone(request.actions));const result=combinedPreview(request.actions);if(request.actions.length){result.residual.matrix[1][0]=.23;result.residual.diagnostics=[{action_index:0,cell_index:1,source:'Y-H',receiver:'X-H',message:'singular'}];}return result;},async(_view,_first,action)=>{if(action?.kind==='paste')await gate;});
 const paste={kind:'paste',cells:[{source:'X-H',receiver:'Y-H',coefficient:.23},{source:'Y-H',receiver:'X-H',coefficient:1}]};
 const first=draft.run(paste);await new Promise(resolve=>setTimeout(resolve,0));const second=draft.run({kind:'restore',family:'height'});
 assert.equal(calls.length,1);assert.equal(publications.length,0);release();await Promise.all([first,second]);assert.equal(calls.length,2);assert.equal(publications[0].residual.matrix[1][0],.23);assert.deepEqual(draft.actions,[paste,{kind:'restore',family:'height'}]);
});
test('Cancel discards late previews and scope mismatch or transport failure cannot publish or append actions',async()=>{
 let finish;const {draft,publications}=draftController(()=>new Promise(resolve=>{finish=resolve;}));const pending=draft.run({kind:'clear',family:'height'});await new Promise(resolve=>setTimeout(resolve,0));draft.cancel();finish(combinedPreview());assert.equal(await pending,null);assert.equal(publications.length,0);assert.deepEqual(draft.actions,[]);
 const mismatch=draftController(async()=>({...combinedPreview(),scope:{kind:'control',sample_id:'a'}}));await assert.rejects(mismatch.draft.run(),/scopeMismatch/);assert.equal(mismatch.publications.length,0);
 const failed=draftController(async()=>{throw Error('stale');});await assert.rejects(failed.draft.run({kind:'clear',family:'height'}),/stale/);assert.deepEqual(failed.draft.actions,[]);
});
test('replayed diagnostics identify only the new operation for acknowledgement and failed refresh remains retryable',async()=>{
 const reviewed=[],{draft}=draftController(async request=>combinedPreview(request.actions),async(_view,first,action)=>{reviewed.push([first,action?.kind]);});
 await draft.run({kind:'cell',source:'X-H',receiver:'Y-H',coefficient:.25});await draft.run({kind:'clear',family:'height'});await draft.run(undefined,true);
 assert.deepEqual(reviewed,[[0,'cell'],[1,'clear'],[2,undefined]]);assert.equal(draft.canApply,true);draft.invalidateReview();assert.equal(draft.canApply,false);
});

test('visible output domain controls display, copy and paste without dropping latent matrix coefficients',()=>{
 const view=residualView();view.visible_source_names=['Y-H','X-H'];
 assert.deepEqual(nativeResidualCopy(view,'height'),{labels:['Y-H','X-H'],values:[['100','20'],['10','100']]});
 assert.equal(nativeResidualEditable(view,'X-A','Y-A'),false);assert.deepEqual(nativeResidualCopy(view,'area'),{labels:[],values:[]});
 assert.deepEqual(nativeResidualPaste('23',view,'height',0,1),[{source:'Y-H',receiver:'X-H',coefficient:.23}]);
 assert.equal(view.matrix[2][0],.04);assert.equal(view.matrix.length,4);
});

test('blur plus immediate source change shares one confirmation and sends the source event after the cell response',async()=>{
 const requests=[];let release;const held=new Promise(resolve=>{release=resolve;});
 const {draft}=draftController(async request=>{requests.push(request.actions.map(item=>item.kind));if(request.actions.length===1)await held;return combinedPreview(request.actions);});
 await draft.run();const cell=new MatrixCellDraft(()=>{},()=>{});
 cell.begin(draft.view,'10',-100,100,async(_old,percent)=>draft.run({kind:'cell',source:'X-H',receiver:'Y-H',coefficient:percent/100}));cell.change('23');
 const blur=cell.confirm(),sameClick=cell.confirm();assert.equal(blur,sameClick);
 const source=(async()=>{const confirmed=await sameClick;if(confirmed.ok)await draft.run({kind:'self',sample_id:'a',selection:{kind:'control',sample_id:'b'}});})();
 await new Promise(resolve=>setTimeout(resolve,0));assert.deepEqual(requests,[[],['cell']]);release();await Promise.all([blur,source]);assert.deepEqual(requests,[[],['cell'],['cell','self']]);
});
test('pending preview locks Apply and cancelled acknowledgement cannot publish its partial matrix',async()=>{
 let hold=false,release;let gate=Promise.resolve();const {draft}=draftController(async request=>{if(hold)await gate;return combinedPreview(request.actions);});
 await draft.run({kind:'clear',family:'height'});await draft.run(undefined,true);assert.equal(draft.canApply,true);
 hold=true;gate=new Promise(resolve=>{release=resolve;});const refresh=draft.run(undefined,true);assert.equal(draft.canApply,false);release();await refresh;assert.equal(draft.canApply,true);
 let acknowledge;const ack=new Promise(resolve=>{acknowledge=resolve;});const cancelled=draftController(async request=>combinedPreview(request.actions),()=>ack);const edit=cancelled.draft.run({kind:'cell',source:'X-H',receiver:'Y-H',coefficient:.23});await new Promise(resolve=>setTimeout(resolve,0));cancelled.draft.cancel();acknowledge();assert.equal(await edit,null);assert.equal(cancelled.publications.length,0);
});

function referenceView(){return {available:true,read_only:true,source_names:['X-A','Y-H','X-H','Y-A'],detector_names:['FL2-H','FL1-A','FL1-H','FL2-A'],matrix:[[0,.7,.2,0],[.6,0,0,.1],[0,.15,.55,0],[.25,0,0,.8]],method:'wls_event',basis:'temporary_sources',value_kind:'display_coefficients',display_scale:100,force_positive:true,detector_order:'reference_layout'};}
test('readonly reference table transposes detector-major values, scales once and preserves imported detector order and H/A independence',()=>{
 const reference=referenceView(),before=structuredClone(reference);
 const height=nativeReferenceDisplay(reference,'height'),area=nativeReferenceDisplay(reference,'area');
 assert.deepEqual(height,{available:true,sources:['Y-H','X-H'],detectors:['FL2-H','FL1-H'],rows:[[70,15],[20,55.00000000000001]]});
 assert.deepEqual(area,{available:true,sources:['X-A','Y-A'],detectors:['FL1-A','FL2-A'],rows:[[60,25],[10,80]]});
 assert.deepEqual(reference,before);
 const html=renderToStaticMarkup(createElement(ReferenceProfile,{reference}));
 assert.match(html,/<table[^>]*aria-label="Reference coefficients \(%\)"/);
 assert.match(html,/<th scope="row">X-H<\/th><td><output aria-label="Reference X-H at FL2-H \(%\)">20<\/output><\/td><td><output aria-label="Reference X-H at FL1-H \(%\)">55/);
 assert.match(html,/aria-label="Reference spectra \(%\)"/);assert.match(html,/data-reference-basis="temporary_sources"/);
 assert.match(html,/class="button compact primary" aria-label="Reference Height" aria-selected="true"/);assert.match(html,/aria-label="Reference Area" aria-selected="false"/);
 assert.doesNotMatch(html,/<input|<select|Restore/);
});
test('reference display never renormalizes larger coefficients or silently mutates negative, malformed or unavailable data',()=>{
 const reference=referenceView();reference.matrix[0][2]=1.5;assert.equal(nativeReferenceDisplay(reference,'height').rows[1][0],150);
 reference.matrix[0][2]=-.25;const original=structuredClone(reference);const invalid=nativeReferenceDisplay(reference,'height');assert.equal(invalid.available,false);assert.equal(invalid.reason,'nativeSources.referenceInvalid');assert.deepEqual(reference,original);
 const malformed=referenceView();malformed.matrix.pop();assert.equal(nativeReferenceDisplay(malformed,'height').available,false);
 const nonfinite=referenceView();nonfinite.matrix[0][0]=NaN;assert.equal(nativeReferenceDisplay(nonfinite,'height').available,false);
 const unavailable={available:false,read_only:true,reason:'No accepted reference'};assert.deepEqual(nativeReferenceDisplay(unavailable,'height'),{available:false,reason:'No accepted reference'});
 const html=renderToStaticMarkup(createElement(ReferenceProfile,{reference:unavailable}));assert.match(html,/No accepted reference/);assert.doesNotMatch(html,/<svg|<table|<output/);
});
test('reference zero values remain genuine zero while empty domains and Area-only references do not invent Height data',()=>{
 const zero=referenceView();zero.matrix=zero.matrix.map(row=>row.map(()=>0));assert.deepEqual(nativeReferenceDisplay(zero,'height').rows,[[0,0],[0,0]]);
 const area={...referenceView(),source_names:['X-A'],detector_names:['FL1-A'],matrix:[[.6]]};
 const html=renderToStaticMarkup(createElement(ReferenceProfile,{reference:area}));assert.match(html,/aria-label="Reference Area" aria-selected="true"/);assert.doesNotMatch(html,/aria-label="Reference Height"/);assert.match(html,/Reference X-A at FL1-A \(%\)">60/);
 const empty={...referenceView(),source_names:[],detector_names:[],matrix:[]};const emptyHtml=renderToStaticMarkup(createElement(ReferenceProfile,{reference:empty}));assert.match(emptyHtml,/No reference sources and detectors/);assert.doesNotMatch(emptyHtml,/<svg|<table/);
});
test('reference labels escape malicious source and detector strings in table, curve and accessible names',()=>{
 const reference={...referenceView(),source_names:['<script>alert(1)</script>-H'],detector_names:['<img src=x onerror=1>-H'],matrix:[[.23]]};
 const html=renderToStaticMarkup(createElement(ReferenceProfile,{reference,pending:true}));assert.doesNotMatch(html,/<script|<img/);assert.match(html,/&lt;script&gt;/);assert.match(html,/&lt;img/);assert.match(html,/showing the last completed reference preview/);assert.match(html,/aria-busy="true"/);
});
test('source dialog starts on the native reference plot page and retains a separate residual page',()=>{
 const html=renderToStaticMarkup(createElement(Dialog,{id:'group',config,workspace,busy:false,onClose(){},onPreview:async()=>{},onApply:async()=>true}));
 assert.match(html,/id="native-panel-tab-plot" aria-controls="native-panel-plot" data-native-reference-navigation="true" aria-selected="true"/);assert.match(html,/id="native-panel-residual" aria-labelledby="native-panel-tab-residual" hidden=""/);assert.match(html,/Reference spectra will appear after the draft preview loads/);
 assert.match(html,/aria-label="Residual matrix"/);assert.doesNotMatch(html,/Reference unmixing method/);
});

function referenceOverlayFixture(){
 const reference=referenceView();
 reference.overlay={available:true,default_enabled:false,detector_names:['FL1-H','FL2-H','FL1-A','FL2-A'],groups:['height','area'].map(family=>{
  const pulse=family==='height'?'H':'A';
  return {source_name:`X-${pulse}`,dye:'X',family,primary_candidate_id:`a-${pulse}`,candidates:[
   {id:`a-${pulse}`,source_key:'control:a',label:'Control A',selection:{kind:'control',sample_id:'a'},main_selected:true,is_primary:true,available:true,detector_names:[`FL1-${pulse}`,`FL2-${pulse}`],values:family==='height'?[.55,.2]:[.6,.25],basis:'displayed_reference'},
   {id:`b-${pulse}`,source_key:'control:b',label:'Control B',selection:{kind:'control',sample_id:'b'},main_selected:false,is_primary:false,available:true,detector_names:[`FL2-${pulse}`],values:[.4],basis:'opening_source'},
   {id:`lib-${pulse}`,source_key:'library:lib',label:'Library X',selection:{kind:'library',setup_id:`lib-${pulse}`},main_selected:false,is_primary:false,available:false,reason:'Alternate reference source values are unavailable'}]};})};
 return reference;
}
test('comparison defaults off, preserves accepted coefficient table, and invalid optional evidence cannot hide main reference',()=>{
 const reference=referenceOverlayFixture(),before=structuredClone(reference);
 const html=renderToStaticMarkup(createElement(ReferenceProfile,{reference}));
 assert.match(html,/<input type="checkbox"\/>Compare reference sources/);
 assert.doesNotMatch(html,/data-reference-candidate-id/);
 assert.equal((html.match(/data-reference-series-kind="primary"/g)||[]).length,2);
 assert.match(html,/data-reference-series-id="X-H"/);
 assert.match(html,/Reference X-H at FL1-H \(%\)">55</);
 assert.deepEqual(reference,before);
 reference.overlay.groups[0].candidates[1].values=[NaN];
 assert.deepEqual(nativeReferenceOverlay(reference),{available:false,reason:'nativeSources.overlayInvalid'});
 const invalid=renderToStaticMarkup(createElement(ReferenceProfile,{reference}));
 assert.match(invalid,/Source comparison unavailable/);assert.match(invalid,/Reference coefficients/);assert.doesNotMatch(invalid,/Compare reference sources/);
 reference.overlay={available:false,reason:'Alternate reference source labels are ambiguous'};
 assert.match(renderToStaticMarkup(createElement(ReferenceProfile,{reference})),/labels are ambiguous/);
});
test('alternate detector alignment omits missing points but connects retained physical positions without normalization',()=>{
 const axis=['H1','H2','A1','A2'],values=[.4,1.2,0],before=[...values];
 const aligned=alignReferenceValues(axis,['A1','H1','A2'],values);
 assert.deepEqual(aligned,[120,null,40,0]);assert.deepEqual(values,before);
 assert.deepEqual(referenceCurveSegments(aligned),[[{index:0,value:120},{index:2,value:40},{index:3,value:0}]]);
 assert.deepEqual(referenceCurveSegments([null,null]),[]);
});
test('primary alias and parent visibility are independent while any extra remains checked; OFF/ON resets from parent',()=>{
 const overlay=referenceOverlayFixture().overlay,group=overlay.groups[0];
 let state=reconcileReferenceVisibility({enabled:false,dyes:{}},overlay,'height');
 state=toggleReferenceComparison(state,true);
 assert.deepEqual(state.dyes.X,{parent:true,primary:true,extras:[],old_primary:'control:a'});
 state=toggleReferenceCandidate(state,group,'b-H',true);
 state=toggleReferenceCandidate(state,group,'a-H',false);
 assert.equal(state.dyes.X.parent,true);assert.equal(state.dyes.X.primary,false);assert.deepEqual(state.dyes.X.extras,['control:b']);
 state=toggleReferenceComparison(toggleReferenceComparison(state,false),true);
 assert.equal(state.dyes.X.primary,true);assert.deepEqual(state.dyes.X.extras,[]);
 state=toggleReferenceCandidate(state,group,'a-H',false);
 assert.equal(state.dyes.X.parent,false);
 state=toggleReferenceComparison(toggleReferenceComparison(state,false),true);
 assert.equal(state.dyes.X.primary,false);
});
test('parent on restores primary retaining extras, parent off clears all, unavailable candidates never become visible',()=>{
 const overlay=referenceOverlayFixture().overlay,group=overlay.groups[0];
 let state=toggleReferenceComparison(reconcileReferenceVisibility({enabled:false,dyes:{}},overlay,'height'),true);
 state=toggleReferenceCandidate(state,group,'b-H',true);
 state=toggleReferenceCandidate(state,group,'a-H',false);
 state=toggleReferenceDye(state,'X',true);
 assert.equal(state.dyes.X.primary,true);assert.deepEqual(state.dyes.X.extras,['control:b']);
 assert.deepEqual(toggleReferenceCandidate(state,group,'lib-H',true),state);
 state=toggleReferenceDye(state,'X',false);
 assert.equal(state.dyes.X.parent,false);assert.equal(state.dyes.X.primary,false);assert.deepEqual(state.dyes.X.extras,[]);
});
test('H/A refresh carries extras by shared source identity and resets primary alias from previous any-child visibility',()=>{
 const overlay=referenceOverlayFixture().overlay;
 let state=toggleReferenceComparison(reconcileReferenceVisibility({enabled:false,dyes:{}},overlay,'height'),true);
 state=toggleReferenceCandidate(state,overlay.groups[0],'b-H',true);
 state=toggleReferenceCandidate(state,overlay.groups[0],'a-H',false);
 state=reconcileReferenceVisibility(state,overlay,'area');
 assert.deepEqual(state.dyes.X.extras,['control:b']);assert.equal(state.dyes.X.primary,true);
 state=toggleReferenceCandidate(state,overlay.groups[1],'b-A',false);
 state=reconcileReferenceVisibility(state,overlay,'height');
 assert.deepEqual(state.dyes.X.extras,[]);
});
test('source preview refresh does not turn old primary into extra and transfers selected extra to new primary',()=>{
 const overlay=referenceOverlayFixture().overlay;
 let state=toggleReferenceComparison(reconcileReferenceVisibility({enabled:false,dyes:{}},overlay,'height'),true);
 state=toggleReferenceCandidate(state,overlay.groups[0],'b-H',true);
 const changed=structuredClone(overlay);
 for(const group of changed.groups){group.primary_candidate_id=group.candidates[1].id;group.candidates[0].is_primary=false;group.candidates[1].is_primary=true;}
 state=reconcileReferenceVisibility(state,changed,'height');
 assert.equal(state.dyes.X.old_primary,'control:b');assert.equal(state.dyes.X.primary,true);assert.deepEqual(state.dyes.X.extras,[]);
 state=reconcileReferenceVisibility(state,overlay,'height');
 assert.deepEqual(state.dyes.X.extras,[]);assert.equal(state.dyes.X.old_primary,'control:a');
 assert.deepEqual(reconcileReferenceVisibility(state,undefined,'height'),{enabled:false,dyes:{}});
});
test('overlay labels are escaped, source identities never translated, and absent candidate groups expose no compare action',()=>{
 const reference=referenceOverlayFixture();reference.overlay.groups[0].dye='<img src=x onerror=alert(1)>';
 const html=renderToStaticMarkup(createElement(ReferenceProfile,{reference}));
 assert.doesNotMatch(html,/<img/);assert.match(html,/&lt;img/);
 const before=structuredClone(reference);nativeReferenceOverlay(reference);assert.deepEqual(reference,before);
 reference.overlay.groups=[];assert.doesNotMatch(renderToStaticMarkup(createElement(ReferenceProfile,{reference})),/Compare reference sources/);
});

test('comparison uses full physical detectors only in current pulse, omitting missing alternate points and preserving singleton dye visibility',()=>{
 const reference=referenceOverlayFixture();reference.source_names.push('Z-H');reference.matrix.forEach(row=>row.push(0));
 assert.deepEqual(referenceOverlayAxis(reference.overlay,'height'),['FL1-H','FL2-H']);
 assert.deepEqual(referenceOverlayAxis(reference.overlay,'area'),['FL1-A','FL2-A']);
 const candidate=reference.overlay.groups[0].candidates[1];
 assert.deepEqual(alignReferenceValues(referenceOverlayAxis(reference.overlay,'height'),candidate.detector_names,candidate.values),[null,40]);
 const groups=referenceVisibilityGroups(reference.overlay,'height',reference.source_names);
 assert.deepEqual(groups.map(group=>group.dye),['Y','X','Z']);
 let state=reconcileReferenceVisibility({enabled:false,dyes:{}},reference.overlay,'height',reference.source_names);
 state=groups.reduce((value,group)=>toggleReferenceDye(value,group.dye,false),state);
 assert.ok(['X','Y','Z'].every(dye=>!state.dyes[dye].parent&&!state.dyes[dye].primary));
 state=groups.reduce((value,group)=>toggleReferenceDye(value,group.dye,true),state);
 assert.ok(['X','Y','Z'].every(dye=>state.dyes[dye].parent&&state.dyes[dye].primary));
 const html=renderToStaticMarkup(createElement(ReferenceProfile,{reference}));
 assert.match(html,/Show reference Y/);assert.match(html,/Show reference Z/);
});

test('a fully masked primary pulse remains inspectable through an alternate own mask without inventing primary coefficients',()=>{
 for(const family of ['height','area']){
  const reference=referenceOverlayFixture(),pulse=family==='height'?'-H':'-A';
  const kept=reference.detector_names.flatMap((name,index)=>name.endsWith(pulse)?[]:[index]);
  reference.detector_names=kept.map(index=>reference.detector_names[index]);reference.matrix=kept.map(index=>reference.matrix[index]);
  for(const group of reference.overlay.groups){
   const primary=group.candidates.find(candidate=>candidate.is_primary),source=reference.source_names.indexOf(group.source_name);
   const indices=reference.detector_names.flatMap((name,index)=>name.endsWith(group.family==='height'?'-H':'-A')?[index]:[]);
   primary.detector_names=indices.map(index=>reference.detector_names[index]);primary.values=indices.map(index=>reference.matrix[index][source]);
  }
  const before=structuredClone(reference);
  assert.deepEqual(nativeReferenceFamilies(reference),['height','area']);
  const off=nativeReferencePlotDomain(reference,family,false);
  assert.equal(off.chartAvailable,false);assert.equal(off.tableAvailable,false);assert.deepEqual(off.axis,[]);assert.deepEqual(off.view.detectors,[]);
  const on=nativeReferencePlotDomain(reference,family,true);
  assert.equal(on.chartAvailable,true);assert.equal(on.tableAvailable,false);assert.deepEqual(on.axis,[`FL1${pulse}`,`FL2${pulse}`]);
  const group=reference.overlay.groups.find(group=>group.family===family),alternate=group.candidates.find(candidate=>candidate.source_key==='control:b');
  let visibility=toggleReferenceComparison(reconcileReferenceVisibility({enabled:false,dyes:{}},reference.overlay,family,reference.source_names),true);
  visibility=toggleReferenceCandidate(visibility,group,alternate.id,true);
  assert.deepEqual(visibility.dyes.X.extras,['control:b']);
  assert.deepEqual(alignReferenceValues(on.axis,alternate.detector_names,alternate.values),[null,40]);
  const primary=group.candidates.find(candidate=>candidate.is_primary);
  assert.deepEqual(alignReferenceValues(on.axis,primary.detector_names,primary.values),[null,null]);
  assert.deepEqual(reference,before);
  const html=renderToStaticMarkup(createElement(ReferenceProfile,{reference}));
  assert.match(html,/aria-label="Reference Height"/);assert.match(html,/aria-label="Reference Area"/);assert.match(html,/Compare reference sources/);
  if(family==='height'){assert.match(html,/Reference coefficients \(%\): No reference sources/);assert.doesNotMatch(html,/<svg|<table|Reference X-H at/);}
 }
});
test('own-mask-only families require available alternate evidence and never manufacture an empty primary table',()=>{
 const reference=referenceOverlayFixture();reference.detector_names=[];reference.matrix=[];
 for(const group of reference.overlay.groups){const primary=group.candidates.find(candidate=>candidate.is_primary);primary.detector_names=[];primary.values=[];}
 assert.deepEqual(nativeReferenceFamilies(reference),['height','area']);
 for(const family of ['height','area']){const view=nativeReferencePlotDomain(reference,family,true);assert.equal(view.chartAvailable,true);assert.equal(view.tableAvailable,false);assert.deepEqual(view.view.detectors,[]);}
 for(const group of reference.overlay.groups)group.candidates=group.candidates.map(candidate=>candidate.is_primary?candidate:{...candidate,available:false,reason:'Alternate reference source values are unavailable'});
 assert.deepEqual(nativeReferenceFamilies(reference),[]);
});

function nativeAfFixture(){
 const {cfg,sample}=admittedFixture();
 const afSources=['AF cells-H','AF cells-A','AF beads-H','AF beads-A'];
 cfg.native_projection.af_profile={spectral_background_enabled:true,unstained_controls:[
  {sample_id:'u',name:'Unstained cells',selected:true,af_sources:afSources},
  {sample_id:'background',name:'Background reference',selected:false,af_sources:[]}],bindings:[
  {dye:'AF cells',sources:afSources.slice(0,2),positive_sample_id:'u',positive_gate_name:'Positive AF'},
  {dye:'AF beads',sources:afSources.slice(2),positive_sample_id:'u',positive_gate_name:'Bead singlets',negative_sample_id:'background',negative_gate_name:'Negative singlets'}]};
 for(const id of ['u','background']){
  cfg.native_projection.sources[id]={};cfg.native_projection.rebuild.acquired_recipients[id]={};
  cfg.members.push({sample_id:id,own_sources:id==='u'?afSources:[],auto_update:true,disabled_sources:[],assembly:'aggregate'});
 }
 cfg.sources.push(...afSources.map(source_name=>({source_name,selection:{kind:'control',sample_id:'u'},role:'af',unstained_owner:{kind:'sample',sample_id:'u'}})));
 const unstained={...structuredClone(sample),id:'u',name:'Positive owner',compensation_state:{method:'ls',spectral_background:{detector_values:[3,4],addback:{mode:'explicit',values:[1,2]}}}};
 const background={...structuredClone(sample),id:'background',name:'Negative donor',spectral_control:{...sample.spectral_control,source_model:null}};
 const w={...workspace,active_id:'outside',samples:[sample,unstained,background],spectral_specimens:[{...workspace.spectral_specimens[0],config:cfg}]};
 return {cfg,sample,unstained,background,w,afSources};
}
test('native AF profile admits positive-owner controls and pure background without widening legacy dye-only admission',()=>{
 const {cfg,sample,unstained,background}=nativeAfFixture();
 assert.equal(nativeControlSourceEligible(cfg,sample),true);assert.equal(nativeControlSourceEligible(cfg,unstained),true);assert.equal(nativeControlSourceEligible(cfg,background),true);
 assert.equal(nativeControlSourceEligible(cfg,{...unstained,spectral_control:{...unstained.spectral_control,source_model:null}}),false);
 const legacy=structuredClone(cfg);delete legacy.native_projection.af_profile;
 assert.equal(nativeControlSourceEligible(legacy,sample),false);assert.equal(nativeControlSourceEligible(legacy,unstained),false);
 for(const mutate of [c=>delete c.native_projection.sources.u,c=>delete c.native_projection.rebuild.acquired_recipients.u,c=>{c.members.find(member=>member.sample_id==='u').assembly='local_only';},c=>{c.native_projection.af_profile.unstained_controls.push(c.native_projection.af_profile.unstained_controls[0]);}]){
  const copy=structuredClone(cfg);mutate(copy);assert.equal(nativeControlSourceEligible(copy,unstained),false);
 }
});
test('AF entry ownership comes from positive sample bindings, never matching names or negative dependencies',()=>{
 const {cfg,unstained,background,afSources}=nativeAfFixture();
 const changed=structuredClone(cfg);changed.native_projection.af_profile.bindings[0].positive_sample_id='background';
 assert.equal(nativeControlSourceEligible(changed,unstained),false);
 const forged=structuredClone(cfg);forged.members.find(member=>member.sample_id==='background').own_sources=[...afSources];forged.native_projection.af_profile.unstained_controls[1].af_sources=[...afSources];
 assert.equal(nativeControlSourceEligible(forged,background),false);
 const context=nativeSourceContext(cfg,{kind:'control',sample_id:'background'});
 assert.equal(context.kind,'unstained');assert.equal(context.source_choices_enabled,false);assert.deepEqual(context.owned_sources,[]);
 const authoritative={...context,owned_sources:['server-owned'],source_choices_enabled:false};
 assert.equal(nativeSourceContext(cfg,{kind:'control',sample_id:'u'},authoritative),authoritative);
});
test('mixed AF profile preserves dye main/self pickers while individual unstained scope has none',()=>{
 const {cfg,w}=nativeAfFixture(),before=structuredClone(cfg);
 const props={id:'group',config:cfg,workspace:w,busy:false,onClose(){},onPreview:async()=>{},onApply:async()=>true};
 const group=renderToStaticMarkup(createElement(Dialog,props));
 assert.match(group,/Main source for D: A/);assert.match(group,/Source for Control A: D/);assert.match(group,/Unstained controls and AF ownership/);
 assert.doesNotMatch(group,/Main source for AF/);
 const individual=renderToStaticMarkup(createElement(Dialog,{...props,scope:{kind:'control',sample_id:'u'}}));
 assert.match(individual,/Reference sources for Positive owner/);assert.match(individual,/Owned AF parameters: AF cells-H, AF cells-A, AF beads-H, AF beads-A/);
 assert.doesNotMatch(individual,/data-native-source-choice|Main source for|Source for Control A/);
 const pure=renderToStaticMarkup(createElement(Dialog,{...props,scope:{kind:'control',sample_id:'background'}}));
 assert.match(pure,/This unstained control has no owned AF parameters/);assert.match(pure,/residual matrix is read-only/);
 assert.deepEqual(cfg,before);assert.equal(w.active_id,'outside');
});
test('AF inventory displays distinct immutable identity, multi-AF ownership and optional negative provenance without background percentages',()=>{
 const {cfg,w}=nativeAfFixture();cfg.native_projection.af_profile.unstained_controls[0].name='<img src=x onerror=alert(1)>';
 const profile=cfg.native_projection.af_profile,context=nativeSourceContext(cfg,{kind:'specimen'}),before=structuredClone(profile);
 const html=renderToStaticMarkup(createElement(AfInventory,{profile,context,sampleName:id=>w.samples.find(sample=>sample.id===id)?.name??id}));
 assert.match(html,/&lt;img/);assert.doesNotMatch(html,/<img|<input|<select|%/);
 assert.match(html,/AF cells-H, AF cells-A, AF beads-H, AF beads-A/);assert.match(html,/Positive owner · Positive AF/);assert.match(html,/Negative donor · Negative singlets/);assert.match(html,/No negative population/);assert.match(html,/None — background only/);
 assert.match(html,/Saved backgrounds can still be used when generation is disabled/);assert.match(html,/Enabled AF from the active unstained control suppresses its corresponding background/);assert.deepEqual(profile,before);
 profile.bindings[0].positive_sample_id='missing-id';assert.match(renderToStaticMarkup(createElement(AfInventory,{profile,context,sampleName:id=>w.samples.find(sample=>sample.id===id)?.name??id})),/missing-id · Positive AF/);
});
test('AF residual numeric and paste permissions remain exclusively preview-owned even when context lists more AF tags',()=>{
 const view=residualView();view.source_names=['AF cells-H','D-H','AF beads-H','AF cells-A'];view.visible_source_names=[...view.source_names];view.editable_sources=['AF cells-H'];view.library_readonly_sources=['AF beads-H'];
 assert.equal(nativeResidualEditable(view,'AF cells-H','D-H'),true);assert.equal(nativeResidualEditable(view,'AF beads-H','D-H'),false);assert.equal(nativeResidualEditable(view,'D-H','AF cells-H'),false);assert.equal(nativeResidualEditable(view,'AF cells-H','AF cells-A'),false);
 const paste=nativeResidualPaste('100\t23\t14\n19\t100\t22\n20\t21\t100',view,'height',0,0);
 assert.deepEqual(paste,[{source:'AF cells-H',receiver:'D-H',coefficient:.23},{source:'AF cells-H',receiver:'AF beads-H',coefficient:.14}]);
 view.editable_sources=[];assert.deepEqual(nativeResidualPaste('23',view,'height',0,1),[]);
});
test('inactive unstained and pure-background tree entries open their explicit sample scope without changing active sample',()=>{
 const {w}=nativeAfFixture();
 const props={workspace:w,busy:false,error:'',onNativeControlSources(){},onRun:async()=>false,onSample(){},onPlot(){},onCreate(){},onGate(){},onFromGate(){},onLogicalGate(){},onModel(){}};
 const html=renderToStaticMarkup(createElement(Tree,props));
 assert.match(html,/Select reference sources for Positive owner/);assert.match(html,/Select reference sources for Negative donor/);assert.equal(w.active_id,'outside');
});


function pendingControl(update=false,validate=false,unmix=false,parameters={status:'decoded',value:[]}){
 return {specimen_id:'group',source_model:null,pending_model:null,residual_columns:{},status:'valid',error:null,needs_update:false,manual_unmix_required:unmix,native_reference_pending:{need_manual_update:update,need_manual_validate:validate,manual_validate_parameters:parameters}};
}
test('reference update, validation and event unmixing remain independent across all eight states',()=>{
 for(const update of [false,true])for(const validate of [false,true])for(const unmix of [false,true]){
  const control=pendingControl(update,validate,unmix),before=structuredClone(control),keys=nativeControlPendingKeys(control);
  assert.equal(keys.includes('nativeSources.referenceRecalculationPending'),update);
  assert.equal(keys.includes('nativeSources.referenceValidationPending'),validate);
  assert.equal(keys.includes('nativeSources.eventUnmixingPending'),unmix);
  assert.equal(controlStatusKey(control),update||validate||unmix?'specimen.pending':'specimen.current');
  const html=renderToStaticMarkup(createElement(NativePendingStatus,{control}));
  assert.equal(html.includes('Reference recalculation pending'),update);
  assert.equal(html.includes('Reference validation pending'),validate);
  assert.equal(html.includes('Event unmixing pending'),unmix);
  assert.deepEqual(control,before);
 }
});
test('retained reference differences are visible after validation clears without setting a pending flag',()=>{
 const control=pendingControl(false,false,false,{status:'decoded',value:['D-H','D-A','AF-H']}),before=structuredClone(control);
 assert.deepEqual(nativeControlPendingKeys(control),[]);
 assert.deepEqual(nativeReferenceChangeParameters(control),['D-H','D-A','AF-H']);
 const html=renderToStaticMarkup(createElement(NativePendingStatus,{control}));
 assert.match(html,/Reference changes awaiting consumption: D-H, D-A, AF-H/);
 assert.doesNotMatch(html,/Reference validation pending|Event unmixing pending/);
 assert.deepEqual(control,before);
 const cleared=pendingControl();
 assert.equal(renderToStaticMarkup(createElement(NativePendingStatus,{control:cleared})), '');
});
test('missing, null and invalid change fields do not fabricate parameter names or erase native flags',()=>{
 for(const field of [{status:'missing'},{status:'null'},{status:'invalid',error:'unreadable'}]){
  const control=pendingControl(true,false,false,field);
  assert.deepEqual(nativeReferenceChangeParameters(control),[]);
  const html=renderToStaticMarkup(createElement(NativePendingStatus,{control}));
  assert.match(html,/Reference recalculation pending/);assert.doesNotMatch(html,/Reference changes awaiting consumption|unreadable/);
 }
 for(const pending of [undefined,null]){
  const control={...pendingControl(),native_reference_pending:pending,manual_unmix_required:true};
  assert.deepEqual(nativeControlPendingKeys(control),['nativeSources.eventUnmixingPending']);
 }
});
test('native lifecycle does not overwrite invalid and empty results or infer unmixing from assembly pending',()=>{
 assert.equal(controlStatusKey({...pendingControl(true,true,true),status:'invalid'}),'specimen.invalid');
 assert.equal(controlStatusKey({...pendingControl(true,true,true),empty_result:true}),'availability.emptyApplied');
 const assembly={...pendingControl(),needs_update:true};
 assert.equal(controlStatusKey(assembly),'specimen.pending');
 assert.deepEqual(nativeControlPendingKeys(assembly),[]);
});
test('tree and saved member views expose native pending flags and retained diff names for valid controls',()=>{
 const control=pendingControl(true,true,true,{status:'decoded',value:['D-H','D-A']}),sample={...workspace.samples[0],events:10,gates:[],plots:[],channels:[],spectral_control:control};
 const view={...workspace,samples:[sample],active_id:'a'},before=structuredClone(view);
 const tree=renderToStaticMarkup(createElement(Tree,{workspace:view,busy:false,error:'',onRun:async()=>false,onSample(){},onPlot(){},onCreate(){},onGate(){},onFromGate(){},onLogicalGate(){},onModel(){}}));
 const member=renderToStaticMarkup(createElement(Specimen,{workspace:view,busy:false,error:'',initialSpecimenId:'group',onClose(){},onConfigure:async()=>true,onRefresh:async()=>true,onRemove:async()=>true,onLibraryAction:async()=>null}));
 for(const html of [tree,member])for(const text of ['Reference recalculation pending','Reference validation pending','Event unmixing pending','Reference changes awaiting consumption: D-H, D-A'])assert.ok(html.includes(text),text);
 assert.doesNotMatch(member,/Applied model is current/);
 assert.deepEqual(view,before);
});
test('lifecycle labels distinguish recalculation, validation, event unmixing and retained differences in both languages',()=>{
 for(const [key,en,zh]of [
  ['referenceRecalculationPending','Reference recalculation pending','参考谱待重新计算'],
  ['referenceValidationPending','Reference validation pending','参考谱待验证'],
  ['eventUnmixingPending','Event unmixing pending','事件数据待解混'],
  ['referenceChangeParameters','Reference changes awaiting consumption: D-H','等待处理的参考谱变更参数：D-H'],
 ]){
  assert.equal(translate('nativeSources.'+key,{parameters:'D-H'},'en-US'),en);
  assert.equal(translate('nativeSources.'+key,{parameters:'D-H'},'zh-CN'),zh);
 }
});
