import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const server=await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});
after(()=>server.close());
const helpers=await server.ssrLoadModule('/src/aggregate-spectral-draft.ts');
const {matrixToPercent,percentToMatrix}=await server.ssrLoadModule('/src/quick-compensation.ts');
const {default:Aggregate}=await server.ssrLoadModule('/src/AggregateSpectralDraft.tsx');
const {default:Specimen}=await server.ssrLoadModule('/src/SpectralSpecimen.tsx');
const {translate,translateDiagnostic}=await server.ssrLoadModule('/src/i18n-core.ts');
const sample=id=>({id,name:`Sample ${id}`,original_channels:[],channels:[],events:0,gates:[],plots:[],compensation_state:null});
const source=(name,selection={kind:'control',sample_id:'both'})=>({source_name:name,role:'dye',selection});
const library=(setup_id,names,role='dye')=>({setup_id,entry:{title:setup_id,role,detectors:[],spectra:names.map(name=>({source:{name}}))}});
const config={name:'Paired aggregate',paired:true,detectors:['D-H','D-A'],sources:[source('A-H'),source('A-A'),source('B-H',{kind:'library',setup_id:'both-library'}),source('B-A',{kind:'library',setup_id:'both-library'})],members:[{sample_id:'both',own_sources:['A-H','A-A'],auto_update:true,disabled_sources:[]},{sample_id:'partial',own_sources:['A-H'],auto_update:false,disabled_sources:[]},{sample_id:'missing',own_sources:['A-H','A-A'],auto_update:true,disabled_sources:[]}],local_library:[library('both-library',['A-H','A-A','B-H','B-A']),library('partial-library',['A-H']),library('area-only',['A-A']),library('wrong-role',['A-H','A-A'],'unstained')],solver:{method:'ls'}};
const workspace={samples:[sample('both'),sample('partial')],active_id:'both'};
const matrix=[[1,0,0,0],[0,1,0,0],[.23,0,1,0],[0,-.19,0,1]];
const view={specimen_id:'sp1',base:{token:'baseline'},config,source_names:['A-H','A-A','B-H','B-A'],matrix,editable_sources:['A-H','A-A'],restore_sources:['A-H','A-A'],members:[{sample_id:'both',auto_update:true,needs_update:false,model:null,pending_model:null},{sample_id:'partial',auto_update:false,needs_update:true,model:null,pending_model:null}]};

test('aggregate owner reference requires complete paired coverage and stays read-only',()=>{
 const saved=structuredClone(config);
 saved.saved_baseline={model:{source_channels:[{name:'A-H'},{name:'A-A'}]}};
 saved.sources[0].selection={kind:'owner_baseline'};
 saved.sources[1].selection={kind:'owner_baseline'};
 assert.equal(helpers.aggregateSourceChoices(saved,['A-H','A-A'],workspace)[0].key,'owner_baseline');
 const local={...view,config:saved};
 assert.equal(helpers.aggregateCellEditable(local,0,2),false);
 const html=renderToStaticMarkup(createElement(Aggregate,{initial:local,workspace,onClose(){},onPreview:async()=>local,onApply:async()=>false}));
 assert.match(html,/<option value="owner_baseline" selected="">Saved specimen reference/);
 saved.saved_baseline.model.source_channels.pop();
 assert.ok(!helpers.aggregateSourceChoices(saved,['A-H','A-A'],workspace).some(choice=>choice.key==='owner_baseline'));
 saved.sources[0].role='af';
 assert.ok(!helpers.aggregateSourceChoices(saved,['A-H'],workspace).some(choice=>choice.key==='owner_baseline'));
});

test('paired aggregate choices require complete member ownership and matching library families and roles',()=>{
 const groups=helpers.aggregateSourceGroups(config);
 assert.deepEqual(groups,[{name:'A',source_names:['A-H','A-A']},{name:'B',source_names:['B-H','B-A']}]);
 assert.deepEqual(helpers.aggregateSourceChoices(config,groups[0].source_names,workspace).map(choice=>choice.key),['control:both','library:both-library']);
 assert.equal(helpers.aggregateSelectedOrigin(config,groups[0].source_names),'control:both');
 const mixed=structuredClone(config);mixed.sources[1].selection={kind:'control',sample_id:'partial'};
 assert.equal(helpers.aggregateSelectedOrigin(mixed,groups[0].source_names),'');
 assert.ok(helpers.aggregateSourceEditable(view,'A-H'));assert.ok(!helpers.aggregateSourceEditable({...view,editable_sources:view.source_names},'B-H'));
});

test('full aggregate percentage matrix preserves source direction and other-family values across filtered edits',()=>{
 const cells=matrixToPercent(matrix).map(row=>row.map(String));
 cells[0][2]='31';
 const rows=helpers.aggregatePercentRows(cells,view.source_names,true);
 assert.ok(rows);const actual=percentToMatrix(rows);
 assert.equal(actual[2][0],.31);assert.equal(actual[0][2],0);assert.equal(actual[3][1],-.19);
 for(const value of ['', 'Infinity','100']){const invalid=structuredClone(cells);invalid[0][2]=value;assert.equal(helpers.aggregatePercentRows(invalid,view.source_names,true),null);}
 const cross=structuredClone(cells);cross[0][1]='2';assert.equal(helpers.aggregatePercentRows(cross,view.source_names,true),null);
 assert.ok(helpers.aggregatePercentRows(cross,view.source_names,false));
 assert.deepEqual(helpers.aggregatePercentRows([],[],true),[]);
});

test('aggregate operation compaction preserves selection and Clear boundaries',()=>{
 const first={kind:'residual',source_names:['A','B'],matrix:[[1,.1],[.2,1]]},last={...first,matrix:[[1,.3],[.4,1]]};
 const restore={kind:'restore',family:'height'};
 assert.deepEqual(helpers.appendAggregateOperation([first,restore],last),[first,restore,last]);
 const choose={kind:'select',source_name:'A',selection:{kind:'library',setup_id:'x'}},clear={kind:'clear',family:'other'};
 assert.deepEqual(helpers.appendAggregateOperation([first],last),[last]);
 assert.deepEqual(helpers.appendAggregateOperation([first,choose,clear],last),[first,choose,clear,last]);
 assert.deepEqual(first.matrix,[[1,.1],[.2,1]]);
});

test('aggregate dialog displays filtered source rows, read-only library rows and one Apply with member policy',()=>{
 const html=renderToStaticMarkup(createElement(Aggregate,{initial:view,workspace,onClose(){},onPreview:async()=>view,onApply:async()=>false}));
 assert.match(html,/Aggregate reference for A/);assert.doesNotMatch(html,/Aggregate reference for A-H/);
 assert.match(html,/aria-label="A-H → B-H compensation percent" value="23"/);
 assert.match(html,/aria-label="B-H → A-H compensation percent" disabled=""/);
 assert.doesNotMatch(html,/aria-label="A-A → B-A compensation percent"/);
 assert.match(html,/Member-specific reference overrides remain separate/);assert.match(html,/Automatic members receive the new model on Apply/);
 assert.match(html,/Keep applied model; stage update/);assert.match(html,/Update on Apply/);
 assert.match(html,/<button class="button primary" disabled="">Apply changes/);
 assert.equal((html.match(/>Apply changes<\/button>/g)??[]).length,1);
});

test('saved clean specimen retains full configuration form and exposes aggregate entry',()=>{
 const minimal={name:'Saved panel',detectors:[],sources:[],members:[],solver:{method:'ls'}};
 const workspace={samples:[sample('both')],active_id:'both',spectral_specimens:[{id:'saved',config:minimal,status:'valid',needs_update:false}]};
 const props={workspace,initialSpecimenId:'saved',busy:false,error:'',onClose(){},onConfigure:async()=>false,onRefresh:async()=>false,onRemove:async()=>false,onLibraryAction:async()=>null};
 const html=renderToStaticMarkup(createElement(Specimen,props));
 assert.match(html,/<button class="button">Edit aggregate references and residuals<\/button>/);
 assert.match(html,/aria-label="Saved specimen"/);assert.match(html,/aria-label="Specimen name"/);
 assert.match(renderToStaticMarkup(createElement(Specimen,{...props,busy:true})),/<button class="button" disabled="">Edit aggregate references and residuals<\/button>/);
 const fresh=renderToStaticMarkup(createElement(Specimen,{...props,workspace:{...workspace,spectral_specimens:[]},initialSpecimenId:undefined}));
 assert.doesNotMatch(fresh,/Edit aggregate references and residuals/);
});

test('aggregate messages and backend errors localize in English and Chinese',()=>{
 for(const key of ['aggregate.open','aggregate.help','aggregate.previewHelp','aggregate.pending','aggregate.matrixHelp','aggregate.updateHelp','aggregate.cleanRequired','aggregate.restoreHelp']){
  assert.notEqual(translate(key,{},'en-US'),key);assert.match(translate(key,{},'zh-CN'),/[\u3400-\u9fff]/);
 }
 assert.equal(translateDiagnostic('Aggregate spectral draft is stale; reopen the editor','zh-CN'),'汇总光谱草稿已过期，请重新打开编辑器');
 assert.equal(translateDiagnostic('参考库来源的残余补偿列为只读','en-US'),'Library source residual columns are read-only');
});

test('aggregate bridge keeps open and read-only preview separate from atomic Apply',async()=>{
 const oldWindow=globalThis.window,oldWorker=globalThis.Worker,requests=[];globalThis.window={};
 globalThis.Worker=class{postMessage(request){requests.push(request);queueMicrotask(()=>this.onmessage({data:{id:request.id,result:view}}));}};
 try{
  const bridge=await server.ssrLoadModule('/src/bridge.ts');
  const payload={specimen_id:'sp1',base:view.base,operations:[{kind:'select',source_name:'A-H',selection:{kind:'library',setup_id:'partial-library'},paired_selection:{kind:'library',setup_id:'area-only'}},{kind:'clear',family:'height'},{kind:'restore',family:'height'}]};
  await bridge.openSpecimenSpectralDraft('sp1');await bridge.previewSpecimenSpectralDraft(payload);await bridge.applySpecimenSpectralDraft(payload);
  assert.deepEqual(requests.map(item=>[item.command,item.payload]),[['open_specimen_spectral_draft',{id:'sp1'}],['preview_specimen_spectral_draft',payload],['apply_specimen_spectral_draft',payload]]);
 }finally{if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;if(oldWorker===undefined)delete globalThis.Worker;else globalThis.Worker=oldWorker;}
});


test('single-spectrum H/A libraries can be chosen explicitly as a pair without guessing titles',()=>{
 const html=renderToStaticMarkup(createElement(Aggregate,{initial:view,workspace,onClose(){},onPreview:async()=>view,onApply:async()=>false}));
 const h=html.match(/aria-label="Height library for A"[^>]*>(.*?)<\/select>/)?.[1];
 const a=html.match(/aria-label="Area library for A"[^>]*>(.*?)<\/select>/)?.[1];
 assert.match(h,/value="partial-library"/);assert.doesNotMatch(h,/value="area-only"/);
 assert.match(a,/value="area-only"/);assert.doesNotMatch(a,/value="partial-library"/);
 assert.match(html,/Select each signal family&#x27;s library explicitly/);
 assert.match(html,/Preview library pair/);assert.match(html,/Discard library pair selection/);
 assert.equal(translateDiagnostic('Paired library selection requires two matching family sources','zh-CN'),'配对参考库选择需要两个匹配信号类型的来源');
});


test('library-only aggregate permits family Clear while keeping every source row read-only',()=>{
 const local={...view,config:{...config,sources:config.sources.map(source=>({...source,selection:{kind:'library',setup_id:'both-library'}}))},matrix:matrix.map((row,i)=>row.map((_,j)=>i===j?1:0)),editable_sources:[],restore_sources:[]};
 const html=renderToStaticMarkup(createElement(Aggregate,{initial:local,workspace,onClose(){},onPreview:async()=>local,onApply:async()=>false}));
 assert.match(html,/<button class="button">Clear selected family<\/button>/);
 assert.match(html,/<button class="button" disabled="">Restore selected family<\/button>/);
 assert.match(html,/aria-label="A-H → B-H compensation percent" disabled=""/);
 assert.match(html,/all its owned residual columns are updated/);
});


test('aggregate Restore eligibility is independent of editable/Clear sources and respects busy state',()=>{
 const render=(initial,busy=false)=>renderToStaticMarkup(createElement(Aggregate,{initial,workspace,busy,onClose(){},onPreview:async()=>initial,onApply:async()=>false}));
 assert.match(render({...view,editable_sources:[]}),/<button class="button">Restore selected family<\/button>/);
 assert.match(render({...view,restore_sources:['A-A']}),/<button class="button" disabled="">Restore selected family<\/button>/);
 assert.match(render(view,true),/<button class="button" disabled="">Restore selected family<\/button>/);
});

test('full aggregate permits cross-family edits only for eligible selected source rows and preserves exact diagonals',()=>{
 const local={...view,residual_full_matrix:true,full_residual_sources:['A-H'],matrix:[[1.2,0,0,0],[.07,1,0,0],[.23,0,1,0],[0,-.19,0,1]]};
 const cells=matrixToPercent(local.matrix).map(row=>row.map(String));
 assert.ok(helpers.aggregatePercentRows(cells,local.source_names,true,local));
 cells[0][1]='18';
 const rows=helpers.aggregatePercentRows(cells,local.source_names,true,local);
 assert.ok(rows);
 const mapped=helpers.aggregateMatrixFromPercent(rows,local);
 assert.equal(mapped[1][0],.18);assert.equal(mapped[0][1],0);assert.equal(mapped[0][0],1.2);assert.equal(mapped[3][1],-.19);
 for(const [source,target,value] of [[0,0,'100'],[1,0,'12'],[2,0,'12'],[0,1,'100'],[0,1,'Infinity']]){
  const invalid=structuredClone(cells);invalid[source][target]=value;
  assert.equal(helpers.aggregatePercentRows(invalid,local.source_names,true,local),null);
 }
 assert.equal(helpers.aggregateCellEditable({...local,full_residual_sources:undefined},0,1),false);
 assert.equal(helpers.aggregateCellEditable({...local,full_residual_sources:['B-H']},2,1),false);
 // Restored values outside the interactive range must remain transferable unchanged.
 const restored={...local,matrix:local.matrix.map(row=>[...row])};restored.matrix[1][0]=1.25;
 const accepted=helpers.aggregatePercentRows(matrixToPercent(restored.matrix).map(row=>row.map(String)),restored.source_names,true,restored);
 assert.deepEqual(helpers.aggregateMatrixFromPercent(accepted,restored),restored.matrix);
});

test('full aggregate renders all receivers with source-specific permission and read-only nonunit diagonal',()=>{
 const local={...view,residual_full_matrix:true,full_residual_sources:['A-H'],matrix:[[1.2,0,0,0],[.07,1,0,0],[.23,0,1,0],[0,-.19,0,1]]};
 const html=renderToStaticMarkup(createElement(Aggregate,{initial:local,workspace,onClose(){},onPreview:async()=>local,onApply:async()=>false}));
 assert.match(html,/aria-label="A-H → A-A compensation percent" value="7\.000000000000001"/);
 assert.match(html,/aria-label="A-H → A-H compensation percent" disabled="" value="120"/);
 assert.match(html,/aria-label="B-H → A-A compensation percent" disabled=""/);
 assert.doesNotMatch(html,/aria-label="A-A → A-H compensation percent"/);
 assert.match(html,/Saved diagonal values are read-only/);
 const noPermission={...local,full_residual_sources:[]};
 const restricted=renderToStaticMarkup(createElement(Aggregate,{initial:noPermission,workspace,onClose(){},onPreview:async()=>noPermission,onApply:async()=>false}));
 assert.doesNotMatch(restricted,/aria-label="A-H → A-A compensation percent"/);
 assert.notEqual(translate('aggregate.fullResidualHelp',{},'en-US'),'aggregate.fullResidualHelp');
 assert.match(translate('aggregate.fullResidualHelp',{},'zh-CN'),/[\u3400-\u9fff]/);
});
