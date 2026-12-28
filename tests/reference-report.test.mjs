import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';

const server=await createServer({server:{middlewareMode:true},appType:'custom'});
after(()=>server.close());
const {default:ReferenceReportPreview}=await server.ssrLoadModule('/src/ReferenceReportPreview.tsx');
const {default:SpectralSpecimen}=await server.ssrLoadModule('/src/SpectralSpecimen.tsx');
const {isKnownExcludedControlSource,isSpecimenDonor}=await server.ssrLoadModule('/src/spectral-specimen-selectors.ts');
const {translate,translateDiagnostic}=await server.ssrLoadModule('/src/i18n-core.ts');
const channel=name=>({name,label:name,range:262144});
const baseline={target_sample_id:'target',detectors:['D1-H'],sources:[channel('Valid-H')],matrix:[[1]],model:null,valid:true,error:null,controls:[],warnings:[]};
const render=report=>renderToStaticMarkup(createElement(ReferenceReportPreview,{report}));
const successful='All controls and the assembled matrix passed validation.';

test('Logicle controls expose source magnitude and disable every numerical edit while busy',async()=>{
 const {default:Axis}=await server.ssrLoadModule('/src/AxisControls.tsx');
 const transform={type:'logicle',t:65884.7551216215,w:1.217147240951626,m:4.816479930623699,a:0};
 const workspace={active_id:'s',samples:[{id:'s',channels:[channel('D1-A')]}],settings:{x:0,y:0,x_transform:transform,y_transform:transform,max_points:100}};
 const html=renderToStaticMarkup(createElement(Axis,{axis:'x',workspace,disabled:true,onChange(){},logicleSetting:{transform,source:{range:65536,below_zero:100}}}));
 assert.match(html,/aria-label="X below-zero range"[^>]*disabled=""[^>]*value="100"/);
 assert.match(html,/aria-label="Calculate X automatic Logicle"/);
 const inputs=html.match(/<input[^>]+>/g);assert.equal(inputs.length,5);assert.ok(inputs.every(input=>input.includes('disabled=""')));
 assert.equal(translate('app.axisBelowZero',{axis:'X'},'zh-CN'),'X 轴零以下范围');
 assert.equal(translate('app.axisAutoLogicle',{axis:'Y'},'zh-CN'),'自动计算 Y 轴 Logicle');
});

test('separate advanced axes do not display the other axis cached source magnitude',async()=>{
 const {default:Axis}=await server.ssrLoadModule('/src/AxisControls.tsx');
 const transform={type:'logicle',t:262144,w:0.5,m:4.5,a:0};
 const workspace={active_id:'s',samples:[{id:'s',channels:[channel('D1-A')]}],settings:{x:0,y:0,x_transform:transform,y_transform:transform,max_points:100}};
 const html=renderToStaticMarkup(createElement(Axis,{axis:'x',workspace,disabled:false,onChange(){},logicleSetting:{transform:{...transform,w:1},source:{range:65536,below_zero:999}}}));
 assert.match(html,/aria-label="X below-zero range"[^>]*placeholder="Custom parameters"[^>]*value=""/);
 assert.ok(!html.includes('value="999"'));
});

test('automatic background accepts one dye or its matching H/A pair, not mixed dyes or AF',async()=>{
 const {allowsAutomaticBackground}=await server.ssrLoadModule('/src/spectral-specimen-selectors.ts');
 const config={paired:true,sources:[{source_name:'A-H',role:'dye'},{source_name:'A-A',role:'dye'},{source_name:'B-A',role:'dye'},{source_name:'AF-H',role:'af'}]};
 for(const own_sources of [['A-H'],['A-H','A-A'],['A-A','A-H']])assert.equal(allowsAutomaticBackground(config,{own_sources}),true);
 for(const own_sources of [[],['A-H','B-A'],['AF-H'],['A-H','A-H'],['missing']])assert.equal(allowsAutomaticBackground(config,{own_sources}),false);
 assert.equal(allowsAutomaticBackground({...config,paired:false},{own_sources:['A-H','A-A']}),false);
 assert.equal(translate('choices.afReenabled',{sources:'AF-H, AF-A'},'en-US'),'AF references re-enabled: AF-H, AF-A');
 assert.equal(translate('choices.afReenabled',{sources:'AF-H, AF-A'},'zh-CN'),'重新启用的 AF 参考：AF-H, AF-A');
});

test('a valid result with an excluded source names the omission and never claims all controls passed',()=>{
 const html=render({...baseline,excluded_sources:[channel('Weak-H')]});
 assert.match(html,/Excluded outputs: Weak-H/);
 assert.match(html,/Only retained outputs passed validation/);
 assert.ok(!html.includes(successful));
 assert.ok(!html.includes('auto-comp-valid'));
 assert.match(html,/<th>Valid-H<\/th>/);
 assert.ok(!html.includes('<th>Weak-H</th>'));
});

test('a failed result retains excluded output names while preserving invalid status',()=>{
 const html=render({...baseline,valid:false,matrix:null,sources:[],excluded_sources:[channel('Weak-H'),channel('AF-H')],error:'No usable references'});
 assert.match(html,/Excluded outputs: Weak-H, AF-H/);
 assert.match(html,/The reference cannot be applied/);
 assert.match(html,/No usable references/);
 assert.ok(!html.includes(successful));
});

test('nested family and aggregate omissions are visible even when another family fully passed',()=>{
 const partial={...baseline,excluded_sources:[channel('Weak-H')]};
 const complete={...baseline,detectors:['D1-A'],sources:[channel('Valid-A')]};
 const html=render({...baseline,excluded_sources:[channel('Weak-H')],basis_reports:[{basis:'height',report:partial},{basis:'area',report:complete}]});
 const aggregate=html.split('aria-label="Height reference results"')[0];
 assert.ok(!aggregate.includes(successful));
 assert.match(aggregate,/Excluded outputs: Weak-H/);
 assert.equal((html.match(/Excluded outputs: Weak-H/g)??[]).length,2);
 assert.equal((html.match(/All controls and the assembled matrix passed validation/g)??[]).length,1);
});

test('complete results retain success wording; source names survive both localized Apply warnings',()=>{
 assert.ok(render(baseline).includes(successful));
 const sources='CD3-H, AF-A';
 assert.equal(translate('ref.applyExcludesOutputs',{sources},'en-US'),'Apply excludes outputs: CD3-H, AF-A.');
 assert.equal(translate('ref.applyExcludesOutputs',{sources},'zh-CN'),'应用时排除输出：CD3-H, AF-A。');
});


test('known fitted omissions keep owned donor choices but arbitrary missing or invalid references do not',()=>{
 const model={source_channels:[channel('Valid-H')]};
 const sample={id:'donor',compensation_state:{source_channels:[channel('Weak-H')]},spectral_control:{source_model:model},reference_spectra:{status:'valid',report:{...baseline,excluded_sources:[channel('Weak-H')]}}};
 const config={members:[{sample_id:'donor',own_sources:['Weak-H']}]};
 assert.equal(isKnownExcludedControlSource(sample,'Weak-H'),true);
 assert.equal(isSpecimenDonor(config,sample,'Weak-H'),true);
 assert.equal(isSpecimenDonor({members:[]},sample,'Weak-H'),false);
 for(const change of [
   {reference_spectra:null},
   {reference_spectra:{...sample.reference_spectra,status:'invalid'}},
   {reference_spectra:{...sample.reference_spectra,report:{...sample.reference_spectra.report,valid:false}}},
   {spectral_control:{source_model:null}},
 ]){
   assert.equal(isKnownExcludedControlSource({...sample,...change},'Weak-H'),false);
   assert.equal(isSpecimenDonor(config,{...sample,...change},'Weak-H'),false);
 }
 assert.equal(isKnownExcludedControlSource({...sample,spectral_control:{source_model:{source_channels:[channel('Weak-H')]}}},'Weak-H'),false);
 assert.equal(isSpecimenDonor(config,sample,'Unknown-H'),false);
});

test('specimen renders the retained omitted donor and identifies pending member exclusions',()=>{
 const config={name:'Panel',detectors:['D1-H'],sources:[{source_name:'Weak-H',role:'dye',selection:{kind:'control',sample_id:'donor'}}],members:[{sample_id:'donor',own_sources:['Weak-H'],disabled_sources:[],auto_update:false}],solver:{method:'ls'}};
 const sample={id:'donor',name:'Donor',original_channels:[channel('D1-H')],gates:[],compensation_state:null,spectral_control:{specimen_id:'panel',source_model:{source_channels:[channel('Valid-H')]},excluded_sources:['Weak-H'],status:'valid',needs_update:true,pending_model:null},reference_spectra:{status:'valid',report:{...baseline,excluded_sources:[channel('Weak-H')]}}};
 const workspace={active_id:'donor',samples:[sample],spectral_specimens:[{id:'panel',config,status:'valid',needs_update:true}]};
 const html=renderToStaticMarkup(createElement(SpectralSpecimen,{workspace,busy:false,error:'',onClose(){},onConfigure:async()=>false,onRefresh:async()=>false,onRemove:async()=>false,onLibraryAction:async()=>null}));
 assert.match(html,/<option value="control:donor" selected="">Donor · output excluded by fit<\/option>/);
 assert.match(html,/Pending assembly excludes outputs: Weak-H/);
 assert.match(html,/The applied model is retained until refresh/);
 assert.equal(translateDiagnostic('No usable reference sources remain after quality and signal checks','zh-CN'),'质量与信号检查后未剩余可用参考光谱');
});


test('AF deletion impact follows positive gates across recipes, including disabled AF, but ignores negative-only references',async()=>{
 const {affectedAfReferences}=await server.ssrLoadModule('/src/reference-lifecycle.ts');
 const control=(name,sample,positive,negative,enabled=true)=>({source:channel(name),sample_id:sample,positive_gate_id:positive,negative:{sample_id:'raw',gate_id:negative},enabled});
 const samples=[{id:'target',name:'Target',reference_spectra:{input:{autofluorescence:[control('AF-H','raw','child','negative'),control('AF-A','raw','child','negative',false),control('Other','other','child','negative'),control('Negative only','raw','unaffected','parent')]}}}];
 assert.deepEqual(affectedAfReferences(samples,'raw',['parent','child']),[{sample_id:'target',sample_name:'Target',sources:['AF-H','AF-A']}]);
 assert.deepEqual(affectedAfReferences(samples,'raw',['negative']),[]);
 assert.deepEqual(affectedAfReferences(samples,'missing',['child']),[]);
 assert.match(translate('af.deleteUndoHelp',{},'en-US'),/does not restore AF associations/);
 assert.match(translate('af.deleteUndoHelp',{},'zh-CN'),/不会恢复 AF 关联/);
});

test('manual pending reference separates shrunk recipe from retained applied AF outputs with warning styling',async()=>{
 const {default:ReferenceGeneration}=await server.ssrLoadModule('/src/ReferenceGeneration.tsx');
 const source=channel('Dye-H');
 const input={target_sample_id:'target',detectors:['D1-H'],controls:[{source,sample_id:'raw',positive_gate_id:'positive',negative:{sample_id:'raw',gate_id:'negative'},normalization:{mode:'data_peak'}}],autofluorescence:[],auto_update:false,statistic:'median',background_enabled:false};
 const target={id:'target',name:'Target',original_channels:[channel('D1-H')],gates:[],compensation_state:{method:'ls',channels:[0],source_channels:[source,channel('AF-H')],matrix:[[1,.2]]},reference_spectra:{input,status:'valid',needs_update:true,report:null,automatic_reference:null}};
 const html=renderToStaticMarkup(createElement(ReferenceGeneration,{workspace:{active_id:'target',samples:[target]},busy:false,error:'',onClose(){}}));
 assert.match(html,/Current recipe output sources: Dye-H/);
 assert.match(html,/Applied output sources: Dye-H, AF-H/);
 assert.match(html,/Applied outputs are retained until recalculation, including outputs removed from the recipe/);
 assert.ok(!html.includes('auto-comp-valid'));
 assert.ok(!html.includes('Excluded outputs: AF-H'));
 assert.ok(!html.includes('AF reference 1'));
 assert.match(translate('ref.pendingRecipeHelp',{},'zh-CN'),/包括已从配方中移除的输出/);
});


test('unavailable gate, axis, plot and statistic rendering preserves named identities without reporting zero measurements',async()=>{
 const {default:StatisticsRows}=await server.ssrLoadModule('/src/StatisticsRows.tsx');
 const {default:Plot}=await server.ssrLoadModule('/src/Plot.tsx');
 const {default:Axis}=await server.ssrLoadModule('/src/AxisControls.tsx');
 const {default:Tree}=await server.ssrLoadModule('/src/ExperimentTree.tsx');
 const settings={x:1,y:0,x_transform:{type:'linear'},y_transform:{type:'linear'},max_points:100};
 const reason='Derived channel is unavailable: AF-H';
 const gate={id:'gate',name:'AF positive',parent_id:null,count:null,percent_parent:null,percent_total:null,available:false,unavailable_reason:reason,owner_plot_id:'plot',x:1,y:0,x_transform:settings.x_transform,y_transform:settings.y_transform,shape:{type:'range',min:1,max:2}};
 const plot={id:'plot',name:'AF plot',kind:'scatter',settings,population_gate_id:null,selected_gate_id:'gate',visible:true,order:0};
 const sample={id:'target',name:'Target',events:20,channels:[channel('Raw-H'),channel('AF-H')],original_channels:[channel('Raw-H')],unavailable_channels:{1:reason},plots:[plot],gates:[gate],compensation_group:''};
 const workspace={samples:[sample],active_id:'target',settings};
 const stats=renderToStaticMarkup(createElement('table',null,createElement('tbody',null,createElement(StatisticsRows,{statistics:[{channel:'AF-H',available:false,unavailable_reason:reason,valid_count:null,median:null,mean:null,sd:null,cv:null,p05:null,p95:null},{channel:'Raw-H',available:true,valid_count:20,median:0,mean:0,sd:0,cv:null,p05:0,p95:0}]}))));
 assert.match(stats,/<td>AF-H<\/td>(?:<td>Unavailable<\/td>){7}/);
 assert.match(stats,/<td>Raw-H<\/td><td>20<\/td><td>0<\/td>/);
 assert.match(stats,/<td>—<\/td>/);
 const tree=renderToStaticMarkup(createElement(Tree,{workspace,busy:false}));
 assert.match(tree,/AF positive<\/span><small>Unavailable<\/small>/);
 assert.ok(!tree.includes('Unavailable%'));
 const axis=renderToStaticMarkup(createElement(Axis,{axis:'x',workspace,disabled:false,onChange(){}}));
 assert.match(axis,/<option value="1" selected="">AF-H · Unavailable<\/option>/);
 assert.match(axis,/<option value="0">Raw-H<\/option>/);
 const plotHtml=renderToStaticMarkup(createElement(Plot,{data:{available:false,unavailable_reason:reason,population_total:null,sample_total:20,total:0,shown:0,points:[],bounds:[0,1,0,1]},settings,gates:[gate],selected:'gate',tool:'select',density:false,xLabel:'AF-H',yLabel:'Raw-H',disabled:false,onDraw(){},onSelect(){}}));
 assert.match(plotHtml,/role="status"/);
 assert.match(plotHtml,/<strong>Unavailable<\/strong>/);
 assert.match(plotHtml,/Derived channel is unavailable: AF-H/);
 assert.equal(translateDiagnostic(reason,'zh-CN'),'派生通道不可用：AF-H');
 assert.equal(translateDiagnostic('Gate population is unavailable: AF positive','zh-CN'),'门群体不可用：AF positive');
});

test('completed empty and pending empty states do not falsely claim an applied matrix exists',async()=>{
 const {referenceStatusKey,controlStatusKey,formatAvailableNumber}=await server.ssrLoadModule('/src/availability.ts');
 const {setLocale}=await server.ssrLoadModule('/src/locale-store.ts');
 const sample={compensation_state:null,reference_spectra:{status:'invalid',needs_update:false,report:{outcome:'empty'}}};
 assert.equal(referenceStatusKey(sample),'availability.emptyApplied');
 assert.equal(referenceStatusKey({...sample,compensation_state:{source_channels:[channel('Shared-H')]}}),'availability.emptyLocalReference');
 assert.equal(translate('availability.emptyLocalReference',{},'zh-CN'),'无可用本地参考光谱；共享输出的可用状态单独显示。');
 assert.ok(!translate('availability.emptyFamilyReference',{},'en-US').includes('retained'));
 assert.equal(referenceStatusKey({...sample,reference_spectra:{...sample.reference_spectra,needs_update:true}}),'ref.needsUpdate');
 assert.equal(referenceStatusKey({...sample,reference_spectra:{...sample.reference_spectra,needs_update:true,pending_empty:true}}),'availability.emptyPendingReference');
 assert.equal(translate('availability.emptyPendingReference',{},'zh-CN'),'待应用参考结果无派生输出。重新计算前保留已应用输出。');
 assert.equal(controlStatusKey({empty_result:true,needs_update:true,status:'invalid'}),'availability.emptyPending');
 assert.equal(controlStatusKey({empty_result:true,needs_update:false,status:'invalid'}),'availability.emptyApplied');
 assert.ok(!render({...baseline,valid:false,outcome:'empty',matrix:null,sources:[]}).includes('The reference cannot be applied'));
 try{setLocale('zh-CN');assert.equal(formatAvailableNumber(null,false,2,'%'),'不可用');assert.equal(formatAvailableNumber(0,true,0),'0');assert.equal(formatAvailableNumber(null,true),'—');}finally{setLocale('en-US');}
});


test('raw exports require an explicit full-event choice for unavailable gates and never bypass missing derived data in current-channel mode',async()=>{
 const {exportUnavailableReason}=await server.ssrLoadModule('/src/availability.ts');
 const sample={unavailable_channels:{4:'Derived channel is unavailable: AF-H'}};
 const unavailableGate={available:false};
 assert.equal(exportUnavailableReason(sample,undefined,true,false),'availability.processedExportHelp');
 assert.equal(exportUnavailableReason(sample,unavailableGate,false,true),'availability.gatedExportHelp');
 assert.equal(exportUnavailableReason(sample,unavailableGate,true,true),null);
 assert.equal(exportUnavailableReason(sample,{available:true},false,true),null);
 assert.equal(exportUnavailableReason({unavailable_channels:{}},{available:true},false,false),null);
 assert.equal(translate('availability.rawFormat',{format:'FCS'},'en-US'),'Raw FCS');
 assert.equal(translate('availability.rawFormat',{format:'CSV'},'zh-CN'),'原始 CSV');
});


test('background QC reopening distinguishes absent/null legacy, explicit off and independently selected H/A',async()=>{
 const {default:Policy}=await server.ssrLoadModule('/src/BackgroundQcPolicy.tsx');
 const renderPolicy=policy=>renderToStaticMarkup(createElement(Policy,{name:'Control',detectors:['D1-H','D1-A'],legacy:true,onChange:()=>{},...JSON.parse(JSON.stringify(policy))}));
 for(const policy of [{},{families:null}]){
  const html=renderPolicy(policy);assert.match(html,/<option value="legacy" selected=""/);assert.match(html,/legacy shared switch on/);assert.ok(!html.includes('aria-label="Height (H) background QC'));
 }
 const off=renderPolicy({families:[]});assert.match(off,/<option value="families" selected=""/);assert.match(off,/off for all families/);assert.ok(!off.includes('checked=""'));
 const height=renderPolicy({families:['height']});assert.match(height,/aria-label="Height \(H\) background QC for Control" checked=""/);assert.match(height,/aria-label="Area \(A\) background QC for Control"\/>/);assert.match(height,/Background QC for Control: Height \(H\)/);
 const area=renderPolicy({families:['area']});assert.match(area,/aria-label="Area \(A\) background QC for Control" checked=""/);assert.match(area,/Background QC for Control: Area \(A\)/);
 assert.equal(translate('backgroundQc.familyFor',{name:'细胞对照',family:translate('backgroundQc.height',{},'zh-CN')},'zh-CN'),'细胞对照 的高度（H）背景 QC');
});

test('background QC requires named families and pruning removes deleted backgrounds without reverting explicit off',async()=>{
 const {backgroundQcFamilies}=await server.ssrLoadModule('/src/background-qc-policy.ts');
 const {pruneCalibrationPolicies}=await server.ssrLoadModule('/src/SpecimenCalibration.tsx');
 assert.deepEqual(backgroundQcFamilies(['D-H','D-A']),['height','area']);assert.deepEqual(backgroundQcFamilies(['D-H']),['height']);
 for(const detectors of [['D-H','FSC'],['-H'],['D-h'],[]])assert.deepEqual(backgroundQcFamilies(detectors),[]);
 const config={detectors:['D-H','D-A'],members:[{sample_id:'keep',own_sources:['A-H']}],backgrounds:[{sample_id:'keep',gate_id:'gate'}],calibration_workflow:{samples:{keep:{qc_gains:{'D-H':7}}},qc_sources:{keep:['A-H']},qc_backgrounds:['keep','removed'],qc_background_families:{keep:[],removed:['area']}}};
 const next=pruneCalibrationPolicies(config);assert.deepEqual(next.calibration_workflow.qc_background_families,{keep:[]});assert.deepEqual(next.calibration_workflow.qc_backgrounds,['keep']);assert.deepEqual(next.calibration_workflow.samples.keep.qc_gains,{'D-H':7});assert.deepEqual(config.calibration_workflow.qc_background_families.removed,['area']);
});


test('partial QC acquisition records keep unselected-family inputs blank rather than fabricating gains',async()=>{
 const {default:Editor}=await server.ssrLoadModule('/src/LibraryCalibrationEditor.tsx');
 const html=renderToStaticMarkup(createElement(Editor,{title:'Acquisition',detectors:['D-H','D-A'],value:JSON.stringify({gain_mode:'linear',gains:{'D-H':100,'D-A':100},qc_gains:{'D-H':7}}),onChange:()=>{}}));
 assert.match(html,/aria-label="Acquisition QC gain D-H" placeholder="—" value="7"/);
 assert.match(html,/aria-label="Acquisition QC gain D-A" placeholder="—" value=""/);
});


test('family QC rejection diagnostics localize without obscuring the selected-family requirement',()=>{
 assert.equal(translateDiagnostic('Background QC family overrides require project version 13','zh-CN'),'背景 QC 类型覆盖设置需要项目格式版本 13');
 assert.equal(translateDiagnostic('QC calibration values must be finite and positive','zh-CN'),'QC 校准值必须为有限正数');
 assert.equal(translateDiagnostic('QC-enabled legacy references require complete named detector coverage','zh-CN'),'启用 QC 的原有参考需要完整覆盖具名检测器');
 assert.equal(translateDiagnostic('Explicit background QC requires linear mode and complete selected-family gains and QC values','zh-CN'),'明确选择的背景 QC 需要线性模式，以及所选类型的完整增益和 QC 值');
 assert.equal(translateDiagnostic('Background QC families require matching explicit -H/-A detectors','zh-CN'),'背景 QC 类型需要匹配且明确以 -H/-A 结尾的检测器');
});


test('persisted unavailable QC family can be unchecked while unsupported new selection remains disabled',async()=>{
 const {default:Policy}=await server.ssrLoadModule('/src/BackgroundQcPolicy.tsx');
 const html=renderToStaticMarkup(createElement(Policy,{name:'Control',detectors:['FSC'],legacy:false,families:['height'],onChange:()=>{}}));
 const height=html.match(/<input[^>]+aria-label="Height \(H\) background QC for Control"[^>]*>/)[0];
 const area=html.match(/<input[^>]+aria-label="Area \(A\) background QC for Control"[^>]*>/)[0];
 assert.match(height,/checked=""/);assert.ok(!height.includes('disabled'));
 assert.match(area,/disabled=""/);assert.ok(!area.includes('checked'));
});


test('automatic common basis does not infer candidate controls from specimen members',async()=>{
 const {default:Common}=await server.ssrLoadModule('/src/CommonCalibration.tsx');
 const config={name:'Test',detectors:['D-H','D-A'],sources:[],members:[{sample_id:'member',auto_update:true}],calibration_workflow:{samples:{},qc_sources:{},qc_backgrounds:[],automatic_basis:{controls:[],libraries:[]}},solver:{method:'ls'}};
 const workspace={samples:[{id:'member',name:'Unselected member',original_channels:[channel('D-H'),channel('D-A')]}]};
 const html=renderToStaticMarkup(createElement(Common,{workspace,config,calibration:'',disabled:false,onChange:()=>{}}));
 assert.match(renderToStaticMarkup(createElement(Common,{workspace,config,calibration:'',disabled:true,onChange:()=>{}})),/<fieldset disabled="">/);
 assert.match(html,/value="automatic" selected=""/);assert.match(html,/<option value="member">Unselected member<\/option>/);assert.ok(!html.includes('aria-label="Calibration candidate 1"'));assert.match(html,/Loaded samples are considered before planned controls/);
});

test('common basis review separates selected component provenance and proposed from retained manual output',async()=>{
 const {default:Report}=await server.ssrLoadModule('/src/CommonCalibrationReport.tsx');
 const config={local_library:[{setup_id:'g',entry:{title:'Gain library'}},{setup_id:'q',entry:{title:'QC library'}}],calibration_workflow:{automatic_basis:{controls:[{kind:'planned',id:'p',name:'Planned base'}],libraries:['g','q']}}};
 const report={mode:'automatic',detectors:['D-H','D-A'],base:{kind:'planned',id:'p'},gains:{kind:'library',setup_id:'g'},lasers:{kind:'planned',id:'p'},qc_candidate:{kind:'sample',sample_id:'first'},qc:{kind:'library',setup_id:'q'},calibration:{instrument_type:'Mock',gain_mode:'linear',gains:{'D-H':100,'D-A':100},qc_gains:{'D-H':2},laser_powers:{blue:10}},diagnostics:[],error:null};
 const html=renderToStaticMarkup(createElement(Report,{report,config,workspace:{samples:[{id:'first',name:'First QC control'}]},proposed:true,pending:true}));
 for(const text of ['Proposed common basis','Planned base','Gain library','First QC control','QC library','previously accepted numerical model until refresh','not a record of the historical basis'])assert.ok(html.includes(text),text);
 assert.match(html,/<th>D-A<\/th><td>100<\/td><td>—<\/td><td>—<\/td>/);
 const errorHtml=renderToStaticMarkup(createElement(Report,{report:{...report,calibration:null,error:'Automatic common calibration has no eligible base'},config,workspace:{samples:[]}}));assert.match(errorHtml,/Configured common basis/);assert.match(errorHtml,/role="alert"/);
});

test('candidate order changes are immutable and planned negative acquisition values remain explicit',async()=>{
 const {moveCalibrationCandidate,default:Common}=await server.ssrLoadModule('/src/CommonCalibration.tsx');
 const original=[{kind:'planned',id:'p',name:'Waiting',detectors:['D-H'],calibration:{gains:{'D-H':-1}}},{kind:'sample',sample_id:'s',detectors:['D-H']}];
 const moved=moveCalibrationCandidate(original,1,-1);assert.equal(moved[0].sample_id,'s');assert.equal(original[0].id,'p');assert.deepEqual(moved[1].calibration.gains,{'D-H':-1});
 const config={detectors:['D-H'],members:[],calibration_workflow:{samples:{},qc_sources:{},qc_backgrounds:[],automatic_basis:{controls:original,libraries:[]}}};
 const html=renderToStaticMarkup(createElement(Common,{workspace:{samples:[{id:'s',name:'Loaded',original_channels:[channel('D-H')]}]},config,calibration:'',disabled:false,onChange:()=>{}}));
 assert.match(html,/Stable planned-control ID: p/);assert.match(html,/aria-label="Planned acquisition — Waiting Gain D-H" placeholder="—" value="-1"/);
 assert.equal(translateDiagnostic('Automatic common calibration has no eligible base','zh-CN'),'自动公共校准没有符合条件的基准');
});

test('negative selection distinguishes all raw events, automatic lookup and a custom gate without magic IDs',async()=>{
 const {negativeOption,negativeSelection,resolvedNegativeGate}=await server.ssrLoadModule('/src/reference-negative.ts');
 const sample={id:'u',gates:[{id:'main',name:'Main',shape:{type:'range'},owner_plot_id:'scatter'},{id:'neg',name:'Negative',shape:{type:'range'},owner_plot_id:'stain'},{id:'all_events',name:'Custom',shape:{type:'range'}}],control_gate_groups:[{input:{purpose:'spectral_unstained'},scatter_channels:['FSC','SSC'],main_gate_id:'main',plot_ids:['scatter']}]};
 for(const mode of ['all_events','automatic']){const selection=negativeSelection('u',mode);assert.equal(selection.gate_id,null);assert.equal(negativeOption(selection),mode);}
 assert.equal(negativeSelection('u','gate:all_events').gate_id,'all_events');
 assert.equal(resolvedNegativeGate(negativeSelection('u','all_events'),sample,'stain'),null);
 assert.equal(resolvedNegativeGate(negativeSelection('u','automatic'),sample,'stain'),'main');
 assert.equal(resolvedNegativeGate(negativeSelection('u','automatic'),sample,'u'),'neg');
 assert.equal(resolvedNegativeGate(negativeSelection('u','automatic'),{...sample,control_gate_groups:[]},'stain'),undefined);
 assert.equal(resolvedNegativeGate(negativeSelection('u',''),sample,'stain'),undefined);
 for(const [raw,expected] of [['Reference negative mode and gate selection disagree','参考阴性群体的选择方式与门不一致'],['Automatic reference negative population is unavailable','自动选择的参考阴性群体不可用'],['Reference negative selection modes require project version 30','参考阴性群体选择方式需要项目版本 30']])assert.equal(translateDiagnostic(raw,'zh-CN'),expected);
});

test('reference preview labels the effective negative population including automatic resolution',()=>{
 const control={source:channel('Dye-A'),negative_events:200,positive_events:100,negative_selection:{sample_id:'u',gate_id:null,mode:'all_events'},estimate:{quality:{stain_index:100},normalize_detector:0,clipped_difference:[1000],rejection_reasons:[],negative_discarded:false}};
 const html=render({...baseline,controls:[control]});assert.match(html,/<td>All Events<\/td>/);
 const automatic=render({...baseline,controls:[{...control,negative_selection:{sample_id:'u',gate_id:null,mode:'automatic'},resolved_negative_gate_name:'Main'}]});assert.match(automatic,/<td>Main<small> · Automatic/);
});

test('AF deletion distinguishes geometric negative reset from logical negative retirement and scopes native specimens',async()=>{
 const {affectedAfReferences,affectedAfNegativeResets}=await server.ssrLoadModule('/src/reference-lifecycle.ts');
 const {default:Notice}=await server.ssrLoadModule('/src/AfDeletionNotice.tsx');
 const control=(name,gate)=>({source:channel(name),sample_id:'raw',positive_gate_id:'positive',negative:{sample_id:'raw',gate_id:gate},enabled:true});
 const raw={id:'raw',name:'Owner',spectral_control:{specimen_id:'a'},gates:[{id:'negative',shape:{type:'range'}},{id:'logic',logic:{op:'not',right_id:'positive'}}]};
 const target={id:'target',name:'Target',spectral_control:{specimen_id:'a'},reference_spectra:{input:{autofluorescence:[control('AF-H','negative'),control('AF-A','logic')]}}};
 const unrelated={...target,id:'other',name:'Other specimen',spectral_control:{specimen_id:'b'}};const samples=[raw,target,unrelated];
 assert.deepEqual(affectedAfNegativeResets(samples,'raw',['negative','logic']),[{sample_id:'target',sample_name:'Target',sources:['AF-H']}]);
 assert.deepEqual(affectedAfReferences(samples,'raw',['negative','logic']),[{sample_id:'target',sample_name:'Target',sources:['AF-A']}]);
 assert.deepEqual(affectedAfNegativeResets(samples,'raw',['positive','negative']),[]);
 const html=renderToStaticMarkup(createElement(Notice,{samples,sampleId:'raw',removedGateIds:['negative','logic']}));
 assert.match(html,/AF references removed from saved recipes/);assert.match(html,/AF negative associations cleared/);assert.match(html,/use only their positive populations/);assert.match(html,/does not reselect them/);assert.ok(!html.includes('Other specimen'));
 assert.equal(translate('af.negativeResetTitle',{},'zh-CN'),'清除的 AF 阴性关联');
});


test('automatic background selection accepts missing Main but not missing samples, and preserves gate ID collisions',async()=>{
 const {backgroundSelection,backgroundOption,validBackgroundSelection}=await server.ssrLoadModule('/src/background-selection.ts');
 const sample={id:'background',gates:[{id:'control_main',name:'Custom background'},{id:'gate:custom',name:'Another'}]};
 const automatic=backgroundSelection(sample.id,'control_main');
 assert.deepEqual(automatic,{sample_id:'background',gate_id:null,mode:'control_main'});
 assert.equal(validBackgroundSelection(automatic,sample),true);
 assert.equal(validBackgroundSelection(automatic,undefined),false);
 assert.equal(validBackgroundSelection(automatic,{...sample,id:'other'}),false);
 assert.equal(validBackgroundSelection({...automatic,gate_id:'control_main'},sample),false);
 for(const id of ['control_main','gate:custom']) {
  const legacy={sample_id:sample.id,gate_id:id};
  assert.deepEqual(backgroundSelection(sample.id,backgroundOption(legacy)),legacy);
  assert.equal(validBackgroundSelection(legacy,sample),true);
 }
 assert.equal(validBackgroundSelection({sample_id:sample.id,gate_id:'missing'},sample),false);
});

test('background population selector reopens automatic and explicit choices without collision or silent migration',async()=>{
 const {default:Select}=await server.ssrLoadModule('/src/BackgroundPopulationSelect.tsx');
 const sample={id:'background',gates:[{id:'control_main',name:'Custom background'}]};
 const html=selection=>renderToStaticMarkup(createElement(Select,{sample,selection,label:'Background population',onChange(){}}));
 const automatic=html({sample_id:sample.id,gate_id:null,mode:'control_main'});
 assert.match(automatic,/<option value="control_main" selected="">Automatic Main/);
 assert.match(automatic,/<option value="gate:control_main">Custom background/);
 const explicit=html({sample_id:sample.id,gate_id:'control_main'});
 assert.match(explicit,/<option value="gate:control_main" selected="">Custom background/);
 assert.match(explicit,/<option value="control_main">Automatic Main/);
 assert.match(html({sample_id:sample.id,gate_id:'missing'}),/<option value="gate:missing" selected="">/);
 assert.match(translate('bg.automaticMainHelp',{},'en-US'),/manual samples retain their applied model until refreshed/);
 assert.match(translate('bg.automaticMainHelp',{},'zh-CN'),/没有 Main 时，染料参考仍可使用/);
});

test('missing background Main remains a valid reference preview without fabricated subtraction values',()=>{
 const background={enabled:true,selection:{sample_id:'background',gate_id:null,mode:'control_main'},resolved_gate_id:null,resolved_gate_name:null,events:0,center:[],detector_values:null,output_addback:null,valid:true,reason:'missing_control_main'};
 const html=render({...baseline,background});
 assert.match(html,/All controls and the assembled matrix passed validation/);
 assert.match(html,/This result uses dye references without background correction/);
 assert.ok(!html.includes('Background population: 0 events'));
 assert.ok(!html.includes('Background subtraction for detector'));
 assert.ok(!html.includes('Output offset restored'));
 const resolved=render({...baseline,background:{...background,reason:null,resolved_gate_id:'main',resolved_gate_name:'Main',events:25,center:[5],detector_values:[5],output_addback:[5]}});
 assert.match(resolved,/Automatic Main \(control scatter\) · Main/);
 assert.match(resolved,/Background population: 25 events/);
 assert.match(resolved,/Background subtraction for detector D1-H/);
 assert.equal(translate('bg.reason.missing_control_main',{},'zh-CN'),'没有可用的对照散点图 Main 群体。本次结果使用染料参考，不应用背景校正。');
});


test('reference setup permits calculation with automatic background and no Main, while explicit missing gates stay invalid',async()=>{
 const {default:ReferenceGeneration}=await server.ssrLoadModule('/src/ReferenceGeneration.tsx');
 const source=channel('Dye-H');
 const raw={id:'raw',name:'Raw',original_channels:[channel('D1-H')],gates:[{id:'positive',name:'Positive',shape:{type:'range',min:10,max:20},x:0,owner_plot_id:'plot'},{id:'negative',name:'Negative'}]};
 const background={id:'background',name:'Background',original_channels:[channel('D1-H')],gates:[]};
 const input={target_sample_id:'target',detectors:['D1-H'],controls:[{source,sample_id:'raw',positive_gate_id:'positive',negative:{sample_id:'raw',gate_id:'negative'},normalization:{mode:'data_peak'}}],autofluorescence:[],statistic:'median',background_enabled:true,active_unstained_sample_id:'background'};
 const target={id:'target',name:'Target',original_channels:[channel('D1-H')],gates:[],compensation_state:{method:'ls',channels:[0],source_channels:[source],matrix:[[1]]}};
 const html=selection=>renderToStaticMarkup(createElement(ReferenceGeneration,{workspace:{active_id:'target',samples:[{...target,reference_spectra:{input:{...input,background:selection},status:'valid',needs_update:false,report:null,automatic_reference:null}},raw,background]},busy:false,error:'',onClose(){}}));
 const automatic=html({sample_id:'background',gate_id:null,mode:'control_main'});
 assert.match(automatic,/<option value="control_main" selected="">Automatic Main/);
 const calculate=translate('ref.calculate',{},'en-US');
 assert.ok(automatic.includes(`<button class="button">${calculate}</button>`));
 const explicit=html({sample_id:'background',gate_id:'missing'});
 assert.ok(explicit.includes(`<button class="button" disabled="">${calculate}</button>`));
 assert.match(explicit,/<option value="gate:missing" selected="">/);
});

test('shared specimen setup reopens automatic Main backgrounds even when Main is absent',()=>{
 const config={name:'Panel',detectors:['D1-H'],sources:[{source_name:'Dye-H',role:'dye',selection:{kind:'control',sample_id:'donor'}}],members:[{sample_id:'donor',own_sources:['Dye-H'],disabled_sources:[],auto_update:true}],backgrounds:[{sample_id:'donor',gate_id:null,mode:'control_main'}],solver:{method:'ls'}};
 const sample={id:'donor',name:'Donor',original_channels:[channel('D1-H')],gates:[],compensation_state:{method:'ls',channels:[0],source_channels:[channel('Dye-H')],matrix:[[1]]},spectral_control:{specimen_id:'panel',source_model:null,status:'valid',needs_update:false,pending_model:null}};
 const workspace={active_id:'donor',samples:[sample],spectral_specimens:[{id:'panel',config,status:'valid',needs_update:false}]};
 const html=renderToStaticMarkup(createElement(SpectralSpecimen,{workspace,busy:false,error:'',onClose(){}}));
 assert.match(html,/<option value="control_main" selected="">Automatic Main/);
 assert.match(html,/Without Main, dye references remain usable without background correction/);
});
