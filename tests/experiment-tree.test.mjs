import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const server=await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});
after(()=>server.close());
const {default:Tree}=await server.ssrLoadModule('/src/ExperimentTree.tsx');
const {default:Organization}=await server.ssrLoadModule('/src/ExperimentOrganization.tsx');
const {default:Sharing,SharingTargetStatus,specimenSourceValue}=await server.ssrLoadModule('/src/SharingSettings.tsx');
const {default:Compensation,CopiedSpectralSelection}=await server.ssrLoadModule('/src/Compensation.tsx');
const {canRemoveContainer,sampleDestinations,nodeDestinations,sampleIsSpectral,targetsHaveCompensationSource}=await server.ssrLoadModule('/src/experiment-hierarchy.ts');
const {translate,translateDiagnostic}=await server.ssrLoadModule('/src/i18n-core.ts');
const node=(id,parent_id,kind,sample_ids=[],control=null)=>({id,parent_id,kind,sample_ids,control,name:id});
const hierarchy={name:'Study One',nodes:[node('Direct',null,'specimen',['raw']),node('Batch',null,'group'),node('Nested','Batch','group'),node('Control','Nested','specimen',['control'],{kind:'ordinary',source_id:'control'}),node('Empty','Batch','specimen')]};
const sample=id=>({id,name:id,events:0,gates:[],plots:[],compensation_group:'OBSOLETE GROUP',original_channels:[],compensation_state:null});
const workspace={experiment_hierarchy:hierarchy,explicit_experiment_hierarchy:true,samples:[sample('raw'),sample('control')],active_id:'control'};
const common={workspace,busy:false,error:'',onRun:async()=>false,onClose(){}};

test('tree renders actual optional nested containers, zero-event samples and distinct sample model entries',()=>{
 const html=renderToStaticMarkup(createElement(Tree,{...common,onSample(){},onPlot(){},onCreate(){},onGate(){},onFromGate(){},onLogicalGate(){},onModel(){}}));
 for(const text of ['Study One','Direct','Batch','Nested','Control','Empty','Compensation control specimen','Open Compensation for raw','Open Reference spectra for raw'])assert.ok(html.includes(text),text);
 assert.ok(!html.includes('OBSOLETE GROUP'));
 assert.match(html,/experiment-sample active-sample/);
 assert.match(html,/aria-label="Expand sample control" aria-expanded="false"/);
 assert.match(html,/aria-label="Expand sample raw" aria-expanded="false"/);
 assert.doesNotMatch(html,/<details[^>]*open=""[^>]*class="experiment-sample/);
 assert.ok(!html.includes('HeatMaps'));
 assert.ok(!html.includes('Instrument Settings'));
});

test('studio and large standalone trees keep every sample row without mounting hidden analysis controls',()=>{
 const samples=Array.from({length:96},(_,i)=>sample('s'+i));
 const view={active_id:'s37',samples,experiment_hierarchy:{name:'Plate',nodes:[node('box',null,'specimen',samples.map(s=>s.id))]}};
 for (const [studio,workspace] of [[true,view],[false,view],[true,common.workspace]]) {
   const html=renderToStaticMarkup(createElement(Tree,{...common,workspace,studio}));
   assert.equal(html.match(/data-tree-sample=/g)?.length,workspace.samples.length);
   assert.equal(html.match(/class="sample-expander"/g)?.length,workspace.samples.length);
   assert.match(html,/experiment-sample active-sample/);
   assert.doesNotMatch(html,/sample-children|data-tree-analysis|data-tree-cytometer/);
 }
});

test('container deletion checks whole subtree; ordinary/control sample moves and cyclic targets are filtered',()=>{
 assert.equal(canRemoveContainer(hierarchy,hierarchy.nodes.find(n=>n.id==='Empty')),true);
 assert.equal(canRemoveContainer(hierarchy,hierarchy.nodes.find(n=>n.id==='Batch')),false);
 assert.deepEqual(sampleDestinations(hierarchy,'raw').map(n=>n.id),['Direct','Empty']);
 assert.deepEqual(sampleDestinations(hierarchy,'control').map(n=>n.id),['Control']);
 assert.deepEqual(nodeDestinations(hierarchy,'Batch'),[]);
 const html=renderToStaticMarkup(createElement(Organization,{...common,selection:{kind:'node',id:'Batch'}}));
 assert.match(html,/<option value="delete" disabled="">Delete empty container/);
 assert.match(html,/Only a subtree with no samples or control bindings can be deleted/);
});

test('hosted organization uses reviewed branch deletion for empty and populated nodes and protects controls',()=>{
 const w={...workspace,samples:workspace.samples.map(s=>({...s,events:100}))};
 const render=(id,callback=()=>{})=>renderToStaticMarkup(createElement(Organization,{
  ...common,workspace:w,selection:{kind:'node',id},onRemoveBranches:callback,
 }));
 for(const id of ['Direct','Empty']){
  assert.match(render(id),/<option value="delete">Delete specimen…/);
  assert.doesNotMatch(render(id),/Delete empty container|Only a subtree/);
 }
 for(const id of ['Control','Nested','Batch']) assert.match(render(id),/<option value="delete" disabled="">/);
 assert.doesNotMatch(render('Empty',null),/value="delete"/);
 assert.equal(translate('tree.deleteGroup',{},'zh-CN'),'删除组…');
 assert.equal(translate('tree.reviewDeletion',{},'zh-CN'),'预览删除范围…');
});

test('control sample organization retains within-specimen ordering and explains link effects',()=>{
 const html=renderToStaticMarkup(createElement(Organization,{...common,selection:{kind:'sample',id:'control'}}));
 assert.match(html,/Samples in a control specimen can only be reordered/);
 assert.match(html,/existing link is removed while the applied numerical result is retained/);
 assert.ok(!html.includes('value="Direct"'));
 assert.ok(!html.includes('value="rename"'));
 assert.match(html,/value="Control" selected=""/);
});

test('explicit hierarchy removes legacy free-text group mutation while legacy mode retains it',()=>{
 const render=explicit=>renderToStaticMarkup(createElement(Sharing,{...common,workspace:{...workspace,explicit_experiment_hierarchy:explicit},run:async()=>false}));
 assert.match(render(true),/Organization is managed in the experiment tree/);
 assert.ok(!render(true).includes('value="OBSOLETE GROUP"'));
 assert.ok(render(false).includes('value="OBSOLETE GROUP"'));
 assert.equal(translate('tree.organize',{},'en-US'),'Organize selected node');
 assert.equal(translate('tree.organize',{},'zh-CN'),'管理所选节点');
 assert.equal(sampleIsSpectral({...sample('raw'),reference_spectra:{status:'invalid'}}),true);
});


test('empty control bindings still prevent deleting their ancestor and diagnostics keep repair guidance',()=>{
 const emptyControl=node('Binding','Batch','specimen',[],{kind:'spectral',specimen_id:'recipe'});
 const tree={...hierarchy,nodes:[...hierarchy.nodes.filter(n=>n.id!=='Control'),emptyControl]};
 assert.equal(canRemoveContainer(tree,emptyControl),false);
 assert.equal(canRemoveContainer(tree,tree.nodes.find(n=>n.id==='Batch')),false);
 const html=renderToStaticMarkup(createElement(Organization,{...common,workspace:{...workspace,experiment_hierarchy:tree},selection:{kind:'node',id:'Binding'}}));
 assert.match(html,/<option value="delete" disabled="">/);
 assert.match(html,/no samples or control bindings/);
 assert.equal(translateDiagnostic('Hierarchy names must be unique within the same parent and node kind','zh-CN'),'同一父节点下的同类节点名称不能重复');
 assert.equal(translateDiagnostic('Control specimen samples cannot move across specimen boundaries','zh-CN'),'对照标本中的样本不能跨标本移动，普通样本也不能移入对照标本');
});


test('explicit sharing scopes are independent from registered control role and must cover every link target',()=>{
 const control={...sample('control'),compensation_control:true,compensation_state:{method:'compensation'}};
 const scoped={...workspace,samples:[control,{...sample('raw'),effective_compensation_source_id:'control'},sample('outside')]};
 assert.equal(targetsHaveCompensationSource(scoped,'control',['raw']),true);
 assert.equal(targetsHaveCompensationSource(scoped,'control',['raw','outside']),false);
 assert.equal(targetsHaveCompensationSource(scoped,'control',['missing']),false);
 const render=enabled=>renderToStaticMarkup(createElement(Sharing,{...common,workspace:{...scoped,experiment_hierarchy:{...hierarchy,nodes:hierarchy.nodes.map(n=>n.id==='Control'?{...n,scope_enabled:enabled}:n)}},run:async()=>false}));
 assert.match(render(false),/Compensation sharing scope: disabled/);
 assert.match(render(false),/Enable compensation sharing scope/);
 assert.match(render(true),/Disable compensation sharing scope/);
 assert.match(render(true),/retaining their applied matrices/);
 const legacy=renderToStaticMarkup(createElement(Sharing,{...common,workspace:{...scoped,explicit_experiment_hierarchy:false},run:async()=>false}));
 assert.ok(!legacy.includes('Enable compensation sharing scope'));
});


test('scope activation wording covers automatic apply and link, while internal scope identifiers stay hidden',()=>{
 const scoped={...workspace,samples:workspace.samples.map(s=>({...s,compensation_group:'scope:hierarchy-1'}))};
 const html=renderToStaticMarkup(createElement(Sharing,{...common,workspace:scoped,run:async()=>false}));
 assert.ok(!html.includes('scope:hierarchy-1'));
 assert.match(html,/Direct/);
 assert.match(html,/applies and links this matrix to eligible ordinary samples/);
 assert.match(html,/Moving samples alone does not create new links/);
 assert.match(translate('tree.scopeHelp',{},'zh-CN'),/应用并链接此矩阵/);
});

test('organization undo and redo use global history even in an empty experiment and disclose shared compensation history',()=>{
 const render=(undo,redo)=>renderToStaticMarkup(createElement(Organization,{...common,workspace:{...workspace,samples:[],experiment_hierarchy:{name:'Empty study',nodes:[]},can_undo_compensation:undo,can_redo_compensation:redo},selection:{kind:'root'}}));
 assert.match(render(true,false),/<button class="button">Undo organization \/ compensation<\/button>/);
 assert.match(render(true,false),/<button class="button" disabled="">Redo organization \/ compensation<\/button>/);
 assert.match(render(false,true),/<button class="button" disabled="">Undo organization \/ compensation<\/button>/);
 assert.match(render(false,true),/<button class="button">Redo organization \/ compensation<\/button>/);
 assert.match(render(true,true),/including changes outside this dialog/);
 assert.equal(translateDiagnostic('Experiment organization requires project version 15','zh-CN'),'实验组织结构需要项目格式版本 15');
 assert.equal(translateDiagnostic('Register a compensation control before publishing its scope','zh-CN'),'启用作用域前请先注册补偿对照');
 assert.equal(translateDiagnostic('Only one ordinary control may publish within a parent scope','zh-CN'),'同一父作用域中只能启用一个常规补偿对照');
});


test('organization form fields expose stable explicit accessible names independent of option text',()=>{
 const root=renderToStaticMarkup(createElement(Organization,{...common,selection:{kind:'root'}}));
 for(const label of ['Organization action','New container type','Container name','Destination'])assert.ok(root.includes(`aria-label="${label}"`),label);
 const sample=renderToStaticMarkup(createElement(Organization,{...common,selection:{kind:'sample',id:'raw'}}));
 for(const label of ['Organization action','Destination','Position in destination'])assert.ok(sample.includes(`aria-label="${label}"`),label);
 assert.equal(translateDiagnostic('Hierarchy spectral control roster must belong to its configuration','zh-CN'),'层级光谱对照的样本名单必须属于其配置');
});

test('copy restrictions identify unavailable sources and control targets without disabling target selection',()=>{
 const source={...sample('control'),name:'Source 甲',compensation_state:{method:'compensation'},compensation_copy:{can_copy:false,copy_error:'复制补偿前，请刷新或修复所有待更新的对照参考',can_receive:true,receive_error:null}};
 const target={...sample('raw'),name:'Control 乙',compensation_copy:{can_copy:true,copy_error:null,can_receive:false,receive_error:'Control samples cannot receive pasted compensation; edit their control setup instead'}};
 const html=renderToStaticMarkup(createElement(Sharing,{...common,workspace:{...workspace,samples:[source,target]},run:async()=>false}));
 assert.match(html,/Source 甲: Refresh or repair all pending control references before copying compensation/);
 assert.match(html,/<button class="button primary" disabled="">Copy to selected samples<\/button>/);
 const row=html.match(/<div class="sharing-list">(.*?)<\/div>/)?.[1];
 assert.ok(row);assert.match(row,/Control 乙/);assert.match(row,/Control samples cannot receive pasted compensation; edit their control setup instead/);
 assert.match(row,/<input type="checkbox"\/>/);assert.doesNotMatch(row,/disabled=""/);
 assert.match(html,/An unlinked source creates an independent copy/);
 assert.match(html,/a target linked to another control may retain its own link/);
});

test('copy diagnostics localize both ways and legacy copy views still render without a target restriction',()=>{
 const messages=[
  ['Source sample has no compensation model to copy','来源样本没有可复制的补偿模型'],
  ['Refresh or repair all pending control references before copying compensation','复制补偿前，请刷新或修复所有待更新的对照参考'],
  ['Control samples cannot receive pasted compensation; edit their control setup instead','对照样本不能接收粘贴的补偿，请编辑其对照设置'],
 ];
 for(const [en,zh] of messages){assert.equal(translateDiagnostic(en,'zh-CN'),zh);assert.equal(translateDiagnostic(zh,'en-US'),en);}
 const html=renderToStaticMarkup(createElement(Sharing,{...common,workspace:{...workspace,samples:workspace.samples.map(s=>({...s,compensation_state:{method:'ls'}}))},run:async()=>false}));
 assert.doesNotMatch(html,/Cannot receive a copy|Source sample has no compensation model to copy/);
 assert.match(html,/Residual coefficients transfer only between matching outputs/);
 assert.match(html,/newly introduced output identities start with no residual cross-spillover/);
 assert.match(translate('signal.sharingDescription',{},'zh-CN'),/共享作用域.*来源未链接.*可以保留目标原链接/);
 assert.match(translate('signal.spectralCopyHint',{},'zh-CN'),/同名输出.*无残余交叉溢出/);
});

test('shared spectral target status names its configuration and explains detachment only for selected eligible recipients',()=>{
 const target={...sample('receiver'),name:'Recipient 甲',spectral_control:{specimen_id:'panel-a'},compensation_copy:{can_copy:true,copy_error:null,can_receive:true,receive_error:null}};
 // An ordinary incoming source must show the same target membership and detachment note.
 const source={...sample('control'),compensation_state:{method:'compensation'}};
 const view={...workspace,samples:[source,target],spectral_specimens:[{id:'panel-a',config:{name:'Panel 乙'}}]};
 const render=(selected,current=target)=>renderToStaticMarkup(createElement(SharingTargetStatus,{sample:current,workspace:view,selected,group:'Study'}));
 const selected=render(true);
 assert.match(selected,/Recipient 甲/);assert.match(selected,/Shared spectral configuration: Panel 乙/);assert.doesNotMatch(selected,/Independent matrix/);
 assert.match(selected,/Copying any scope to this sample removes it from its shared spectral configuration/);
 assert.match(selected,/no longer follow its previous spectral control donors/);assert.match(selected,/Undo restores the previous membership and model/);
 for(const html of [render(false),render(true,{...target,compensation_copy:{...target.compensation_copy,can_receive:false}}),render(true,{...target,compensation_copy:undefined}),render(true,{...target,spectral_control:null})])assert.doesNotMatch(html,/Copying any scope/);
 const full=renderToStaticMarkup(createElement(Sharing,{...common,workspace:view,run:async()=>false}));
 assert.match(full,/Shared spectral configuration: Panel 乙/);assert.doesNotMatch(full,/Copying any scope/);
 assert.equal(translate('signal.spectralSharedMember',{name:'Panel 乙'},'zh-CN'),'共享光谱配置：Panel 乙');
 assert.match(translate('signal.copyLeavesSpectral',{},'zh-CN'),/任何范围.*移出共享光谱配置.*不再跟随.*撤销可恢复/);
});

test('aggregate copy sources have distinct owner groups without changing sample option identities',()=>{
 const ordinary={kind:'ordinary_specimen',id:'same',name:'Ordinary controls',method:'compensation',can_copy:true,copy_error:null};
 const spectral={kind:'spectral_specimen',id:'same',name:'Spectral controls',method:'wls_event',can_copy:true,copy_error:null};
 const view={...workspace,samples:[...workspace.samples,sample('specimen:ordinary_specimen:same')],compensation_copy_sources:[ordinary,spectral]};
 const html=renderToStaticMarkup(createElement(Sharing,{...common,workspace:view,run:async()=>false}));
 assert.match(html,/<option value="control" selected="">control/);
 assert.match(html,/<option value="specimen:ordinary_specimen:same">specimen:ordinary_specimen:same/);
 assert.equal(specimenSourceValue(ordinary,view.samples),':specimen:ordinary_specimen:same');
 assert.match(html,/<option value=":specimen:ordinary_specimen:same">Ordinary controls/);
 assert.match(html,/<option value="specimen:spectral_specimen:same">Spectral controls/);
 for(const label of ['Samples — applied model','Ordinary control specimens — control matrix','Spectral control specimens — shared model'])assert.ok(html.includes(`label="${label}"`),label);
 assert.match(html,/Set as compensation control/);
});

test('ordinary aggregate copy exposes every target and only the entire-model copy workflow',()=>{
 const source={kind:'ordinary_specimen',id:'control-group',name:'Ordinary controls',method:'compensation',can_copy:true,copy_error:null};
 for(const explicit_experiment_hierarchy of [true,false]){
  const view={...workspace,explicit_experiment_hierarchy,compensation_copy_sources:[source]};
  const html=renderToStaticMarkup(createElement(Sharing,{...common,workspace:view,initialSource:source,run:async()=>false}));
  assert.match(html,/<option value="specimen:ordinary_specimen:control-group" selected="">Ordinary controls/);
  assert.match(html,/registered control matrix/);assert.match(html,/Only the entire model can be copied/);
  assert.match(html,/<select aria-label="Compensation copy scope" disabled=""><option value="all" selected="">/);
  const targets=html.match(/<div class="sharing-list">(.*?)<\/div>/)?.[1];assert.ok(targets);
  assert.match(targets,/<strong>control<\/strong>/);assert.match(targets,/<strong>raw<\/strong>/);
  assert.doesNotMatch(html,/Set as compensation control|Link selected samples|Unlink selected samples|Enable compensation sharing scope|Assign this group to the source/);
 }
 assert.match(translate('signal.ordinarySpecimenCopyHint',{},'zh-CN'),/已注册的对照矩阵.*整个模型/);
});

test('spectral aggregate copy explains canonical shared model and reports source errors without hiding copy scopes',()=>{
 const source={kind:'spectral_specimen',id:'panel',name:'Panel 甲',method:'ls',can_copy:false,copy_error:'复制补偿前，请刷新或修复所有待更新的对照参考'};
 const html=renderToStaticMarkup(createElement(Sharing,{...common,workspace:{...workspace,compensation_copy_sources:[source]},initialSource:source,run:async()=>false}));
 assert.match(html,/<option value="specimen:spectral_specimen:panel" selected="">Panel 甲/);
 assert.match(html,/before member-specific donor overrides and residual adjustments/);
 assert.match(html,/Panel 甲: Refresh or repair all pending control references before copying compensation/);
 assert.match(html,/<select aria-label="Compensation copy scope"><option value="all" selected="">/);
 assert.match(html,/<option value="reference">Reference spectra only/);assert.match(html,/<option value="residual">Residual compensation only/);
 assert.match(html,/<button class="button primary" disabled="">Copy to selected samples/);
 assert.doesNotMatch(html,/Set as compensation control|Link selected samples|Unlink selected samples/);
 assert.match(translate('signal.spectralSpecimenCopyHint',{},'zh-CN'),/共享模型.*成员专属.*已应用的模型/);
 for(const key of ['signal.sampleSources','signal.ordinarySpecimenSources','signal.spectralSpecimenSources'])assert.match(translate(key,{},'zh-CN'),/样本|试样/);
});

test('specimen copy failures localize exact backend messages and unavailable-source fallback is readable',()=>{
 const messages=[
  ['Compensation authority does not exist','补偿来源对照不存在'],
  ['Control specimen does not exist','对照试样不存在'],
  ['Control specimen has no samples to copy','对照试样没有可用于复制的样本'],
  ['Copy background library does not exist','复制所需的背景光谱库不存在'],
  ['Copy background sample does not exist','复制所需的背景样本不存在'],
  ['Copy target sample does not exist','复制的目标样本不存在'],
  ['Residual copy requires a spectral target model','残余复制要求目标具有光谱模型'],
  ['Source is not an ordinary control specimen','来源不是常规对照试样'],
  ['Specimen copy requires unique unstained source names','试样复制要求未染色来源的名称唯一'],
  ['Spectral aggregate has no available source columns','光谱聚合模型没有可用的来源列'],
  ['Spectral target has no output identities','光谱目标没有输出标识'],
  ['Unknown compensation copy scope','未知的补偿复制范围'],
  ['Unknown specimen copy source kind','未知的试样复制来源类型'],
 ];
 for(const [en,zh] of messages){assert.equal(translateDiagnostic(en,'zh-CN'),zh);assert.equal(translateDiagnostic(zh,'en-US'),en);}
 const source={kind:'spectral_specimen',id:'panel',name:'Panel 甲',method:'ls',can_copy:false,copy_error:null};
 const html=renderToStaticMarkup(createElement(Sharing,{...common,workspace:{...workspace,compensation_copy_sources:[source]},initialSource:source,run:async()=>false}));
 assert.match(html,/Panel 甲: This control specimen has no available model to copy/);
 assert.doesNotMatch(html,/signal\.copySourceUnavailable/);
 assert.equal(translate('signal.copySourceUnavailable',{},'zh-CN'),'此对照试样没有可复制的有效模型');
});

test('copied spectral selections show historical provenance and fixed choices without offering unsupported switching',()=>{
 const palette={revision:1,origin:{kind:'spectral_specimen',id:'old-source-id',name:'Panel at copy 甲'},owners:[{name:'Cells 乙',af:['AF 乙']},{name:'Alternate beads',af:['AF beads']}],dyes:['Dye-A','Dye-B'],active_owner:'Cells 乙',disabled_sources:['Dye-B'],available_sources:['Dye-A','AF 乙']};
 const html=renderToStaticMarkup(createElement(CopiedSpectralSelection,{palette}));
 assert.match(html,/Panel at copy 甲 · Spectral control specimen/);
 assert.match(html,/<dt>Selected unstained control<\/dt><dd>Cells 乙<\/dd>/);
 assert.match(html,/<dt>Disabled outputs<\/dt><dd>Dye-B<\/dd>/);
 assert.match(html,/<dt>Outputs available in this copy<\/dt><dd>Dye-A, AF 乙<\/dd>/);
 assert.match(html,/Changes to the original source do not update this model/);
 assert.match(html,/Background and output selections cannot be changed in this panel/);
 assert.doesNotMatch(html,/<input|<select|<button|old-source-id|Alternate beads/);
 const empty=renderToStaticMarkup(createElement(CopiedSpectralSelection,{palette:{...palette,origin:{...palette.origin,kind:'sample'},active_owner:null,disabled_sources:[],available_sources:[]}}));
 assert.match(empty,/Panel at copy 甲 · Sample/);assert.equal((empty.match(/<dd>None<\/dd>/g)??[]).length,3);
 assert.equal(translate('signal.copiedFrom',{},'zh-CN'),'复制时的来源');
 assert.match(translate('signal.copiedSelectionHelp',{},'zh-CN'),/只读.*不会更新.*不能更改/);
});

test('compensation dialog exposes saved copied selections only for spectral models with metadata',()=>{
 const raw={name:'D0-A',label:'',range:1e5},output={name:'Dye-A',label:'',range:1e5};
 const palette={revision:1,origin:{kind:'sample',id:'control',name:'Historical source'},owners:[],dyes:['Dye-A'],active_owner:null,disabled_sources:[],available_sources:['Dye-A']};
 const target={...sample('raw'),original_channels:[raw],channels:[raw,output],compensation_state:{method:'ls',channels:[0],matrix:[[1]],source_channels:[output]},compensation_palette:palette};
 const render=current=>renderToStaticMarkup(createElement(Compensation,{workspace:{...workspace,active_id:'raw',samples:[{...sample('control'),name:'Renamed source'},current]},busy:false,onClose(){},onApply:async()=>{},onResetResidual:async()=>{}}));
 const html=render(target);assert.match(html,/Copied spectral selections/);assert.match(html,/Historical source/);assert.doesNotMatch(html,/Renamed source/);
 for(const current of [{...target,compensation_palette:null},{...target,compensation_palette:undefined},{...target,compensation_state:{method:'compensation',channels:[0],matrix:[[1]]}}])assert.doesNotMatch(render(current),/Copied spectral selections/);
});

test('copied spectral selection schema and revision failures translate exactly in both directions',()=>{
 const messages=[
  ['Copied spectral selections require a spectral model','已复制的光谱选择需要光谱模型'],
  ['Invalid copied spectral selection identities','已复制的光谱选择标识无效'],
  ['Copied spectral selections require output identities','已复制的光谱选择需要输出标识'],
  ['Copied spectral selections do not match accepted outputs','已复制的光谱选择与已接受的输出不匹配'],
  ['Copied spectral selections require project version 32','已复制的光谱选择需要项目版本 32'],
  ['Shared spectral members cannot store independent copied selections','共享光谱成员不能保存独立的复制选择'],
  ['Copied selection revision exhausted','复制选择的修订计数已达上限'],
 ];
 for(const [en,zh] of messages){assert.equal(translateDiagnostic(en,'zh-CN'),zh);assert.equal(translateDiagnostic(zh,'en-US'),en);}
});

const copiedHelpers=await server.ssrLoadModule('/src/copied-references.ts');
function frozenPaletteFixture(){
 const option=(id,origin,title,unavailable_reason=null)=>({id,origin:{kind:'control',sample_id:origin},title,source:{name:'A-H',label:'',range:100},values:unavailable_reason?null:[1,0],normalization_index:0,unavailable_reason,provenance:{sample_name:title}});
 const sources=['A-H','A-A'].map(name=>({name,role:'dye',owner:null,options:[option(`${name}-1`,'first','First control'),option(`${name}-2`,'second','Second control'),option(`${name}-bad`,'bad','Invalid control','Frozen reference detector basis does not match the sample')]}));
 sources.push({name:'AF cells-H',role:'af',owner:'Cells',options:[option('af-cells','cells','Cells frozen')]},{name:'AF beads-H',role:'af',owner:'Beads',options:[option('af-beads','beads','Beads frozen')]});
 return {revision:3,origin:{kind:'sample',id:'removed-source',name:'Historical donor'},owners:[{name:'Cells',af:['AF cells-H']},{name:'Beads',af:['AF beads-H']}],dyes:['A-H','A-A'],active_owner:'Cells',disabled_sources:['AF beads-H'],available_sources:['A-H','A-A','AF cells-H'],frozen:{detectors:['D-H','D-A'],paired:true,sources,backgrounds:[],selected:{'A-H':'A-H-1','A-A':'A-A-1','AF cells-H':'af-cells','AF beads-H':'af-beads'},residual_names:[],residual_matrix:[],calibration:{}}};
}

test('frozen copied reference drafts couple H/A by source origin and keep accepted state immutable until Apply',()=>{
 const {copiedReferenceDraft,copiedReferenceGroups,selectCopiedReference,toggleCopiedReference,copiedReferencesRequest,copiedReferencesDirty}=copiedHelpers;
 const palette=frozenPaletteFixture(),before=JSON.stringify(palette),initial=copiedReferenceDraft(palette),groups=copiedReferenceGroups(palette);
 assert.equal(groups.length,3);assert.equal(groups[0].name,'A');assert.equal(copiedReferencesDirty(palette,initial),false);
 const changed=selectCopiedReference(initial,groups[0],'control:second');
 assert.equal(changed.selected['A-H'],'A-H-2');assert.equal(changed.selected['A-A'],'A-A-2');
 assert.equal(initial.selected['A-H'],'A-H-1');assert.equal(copiedReferencesDirty(palette,changed),true);
 const disabled=toggleCopiedReference(changed,groups[0],false);
 assert.deepEqual(new Set(disabled.disabled_sources),new Set(['AF beads-H','A-H','A-A']));
 const enabled=toggleCopiedReference(disabled,groups[0],true);assert.deepEqual(enabled.disabled_sources,['AF beads-H']);
 const request=copiedReferencesRequest('recipient',{...enabled,active_owner:'Beads'});
 assert.equal(request.sample_id,'recipient');assert.equal(request.active_owner,'Beads');assert.equal(request.selections.find(value=>value.source_name==='A-A').option_id,'A-A-2');
 assert.equal(JSON.stringify(palette),before);
 const reset=copiedReferenceDraft(palette);assert.equal(copiedReferencesDirty(palette,reset),false);
 const unpaired={...palette,frozen:{...palette.frozen,paired:false}};assert.equal(copiedReferenceGroups(unpaired).length,4);
});

test('copied owner references keep their own paired identity and source label',()=>{
 const palette=frozenPaletteFixture();
 for(const source of palette.frozen.sources.slice(0,2)){
  source.options[0].origin={kind:'owner_baseline'};
  source.options[0].title='Saved Panel';
 }
 const {copiedReferenceDraft,copiedReferenceGroups,selectCopiedReference}=copiedHelpers;
 const group=copiedReferenceGroups(palette)[0];
 const draft=selectCopiedReference(copiedReferenceDraft(palette),group,'owner_baseline');
 assert.equal(draft.selected['A-H'],'A-H-1');
 assert.equal(draft.selected['A-A'],'A-A-1');
 const html=renderToStaticMarkup(createElement(CopiedSpectralSelection,{palette,busy:false,onChange(){}}));
 assert.match(html,/<option value="owner_baseline" selected="">Saved Panel/);
 assert.match(html,/Frozen specimen reference · Saved Panel/);
 assert.doesNotMatch(html,/Frozen library · Saved Panel|library:undefined/);
});

test('output and owner changes exclude donor selections while source roundtrips remain explicit operations',()=>{
 const {copiedReferenceDraft,copiedReferenceGroups,selectCopiedReference,toggleCopiedReference,copiedReferenceOperation}=copiedHelpers;
 const palette=frozenPaletteFixture(),initial=copiedReferenceDraft(palette),group=copiedReferenceGroups(palette)[0];
 const alternative=selectCopiedReference(initial,group,'control:second');
 const outputs=copiedReferenceOperation({...toggleCopiedReference(alternative,group,false),active_owner:'Beads'},'outputs');
 assert.deepEqual(outputs,{kind:'outputs',active_owner:'Beads',disabled_sources:['AF beads-H','A-H','A-A']});
 assert.equal('selections' in outputs,false);
 const reference=copiedReferenceOperation(alternative,'references');
 assert.equal(reference.selections.find(row=>row.source_name==='A-A').option_id,'A-A-2');
 const roundtrip=copiedReferenceOperation(selectCopiedReference(alternative,group,'control:first'),'references');
 assert.equal(roundtrip.kind,'references');
 assert.deepEqual(roundtrip.selections,copiedReferenceOperation(initial,'references').selections);
 assert.equal(palette.frozen.selected['A-H'],'A-H-1');
 assert.match(translate('signal.nativeCopiedAlternatives',{},'en-US'),/Output and unstained selection retain applied reference values/);
 assert.match(translate('signal.nativeCopiedAlternatives',{},'zh-CN'),/切换输出或未染色对照保留已应用参考值/);
});

test('complete native inventory replaces donor dropdowns even when editor cache uses an older shape',()=>{
 const palette=frozenPaletteFixture(),editorFrozen=structuredClone(palette.frozen);
 palette.frozen.native_calibration={version:3};
 editorFrozen.native_calibration={version:1};
 const render=sourceTable=>renderToStaticMarkup(createElement(CopiedSpectralSelection,{palette,editorFrozen,sourceTable,onChange(){}}));
 const pending=render(undefined);
 assert.match(pending,/Preparing reference sources/);
 assert.doesNotMatch(pending,/aria-label="Reference source for A"/);
 const html=render({order:'unavailable',rows:[],unavailable_reason:'Unresolved source order'});
 assert.match(html,/data-native-copied-sources/);
 assert.match(html,/Unresolved source order/);
 assert.doesNotMatch(html,/aria-label="Reference source for A"/);
 // Outputs remain present and writable independently of source preparation.
 assert.match(html,/aria-label="Enable A"/);
 assert.doesNotMatch(html,/<input[^>]*disabled=""[^>]*aria-label="Enable A"/);
});

test('frozen copied reference UI exposes one paired selector, active-owner AF and unavailable reasons, with busy guard',()=>{
 const palette=frozenPaletteFixture();
 const render=(busy=false)=>renderToStaticMarkup(createElement(CopiedSpectralSelection,{palette,busy,onChange:()=>{}}));
 const html=render();
 assert.match(html,/Choose copied references/);assert.match(html,/aria-label="Reference source for A"/);
 assert.doesNotMatch(html,/aria-label="Reference source for A-H"|aria-label="Reference source for A-A"/);
 assert.match(html,/aria-label="Enable AF cells"/);assert.doesNotMatch(html,/aria-label="Enable AF beads"/);
 assert.match(html,/<option value="control:bad" disabled="">Invalid control · Unavailable<\/option>/);
 assert.match(html,/Frozen reference detector basis does not match the sample/);
 assert.match(html,/Frozen control · First control/);assert.match(html,/Height and area outputs of each dye share one reference source/);
 assert.doesNotMatch(html,/Apply copied references|Discard reference changes/);
 assert.match(render(true),/aria-label="Reference source for A" disabled=""/);
 assert.doesNotMatch(html,/signal\.copied|Background and output selections cannot be changed/);
 assert.equal(translate('signal.copiedApply',{},'zh-CN'),'应用已复制的参考');
 assert.match(translate('signal.copiedEditHelp',{},'zh-CN'),/当前求解器.*残余补偿/);
});

test('paired source availability remains explicit for missing alternatives and valid empty fits',()=>{
 const {copiedReferenceGroups,groupReferenceOptions}=copiedHelpers;
 const palette=frozenPaletteFixture();
 palette.frozen.sources[1].options=palette.frozen.sources[1].options.filter(option=>option.origin.sample_id!=='second');
 const groups=copiedReferenceGroups(palette),choices=groupReferenceOptions(groups[0]);
 assert.deepEqual(choices.find(choice=>choice.key==='control:second').missing,['A-A']);
 const html=renderToStaticMarkup(createElement(CopiedSpectralSelection,{palette,onChange:()=>{}}));
 assert.match(html,/<option value="control:second" disabled="">Second control · Unavailable/);assert.match(html,/No saved option for A-A/);
 palette.frozen.sources[0].options[0].values=null;
 const empty=renderToStaticMarkup(createElement(CopiedSpectralSelection,{palette,onChange:()=>{}}));
 assert.match(empty,/A saved empty fit has no output in that signal family/);
 assert.doesNotMatch(empty,/<option value="control:first" disabled/);
});

test('copied reference editor uses recipient-adapted options while accepted availability and input remain unchanged',()=>{
 const palette=frozenPaletteFixture(),editorFrozen=structuredClone(palette.frozen);
 for(const source of editorFrozen.sources.slice(0,2)){
  source.options[1].values=null;
  source.options[1].unavailable_reason='Frozen reference detector basis does not match the sample';
 }
 const before=JSON.stringify(palette);
 const accepted=renderToStaticMarkup(createElement(CopiedSpectralSelection,{palette,onChange(){}}));
 assert.match(accepted,/<option value="control:second">Second control<\/option>/);
 const html=renderToStaticMarkup(createElement(CopiedSpectralSelection,{palette,editorFrozen,onChange(){}}));
 assert.match(html,/<option value="control:second" disabled="">Second control · Unavailable<\/option>/);
 assert.match(html,/A-H, A-A, AF cells-H/);
 assert.equal(JSON.stringify(palette),before);
 assert.equal(editorFrozen.selected['A-H'],palette.frozen.selected['A-H']);
 assert.match(translate('signal.nativeCopiedAlternatives',{},'en-US'),/Apply commits the draft and Cancel keeps the applied model/);
 assert.match(translate('signal.nativeCopiedAlternatives',{},'zh-CN'),/取消则保留已应用模型/);
});

test('native alternative and assembly QC errors localize while retaining nested details',()=>{
 for(const message of [
  'Native source assembly QC evidence is unavailable',
  'Native source assembly QC record is invalid',
  'Native source assembly QC provenance is unavailable',
  'Native recipient acquisition is missing source assembly QC',
  'Native recipient acquisition has invalid source assembly QC: detector D1',
  'Native alternative setup authority is missing',
  'Native alternative setup identity is missing',
  'Invalid native alternative detector index',
  'Native accepted gain mode is unavailable',
  'Native source editing requires recorded raw acquisition QC evidence',
  'Native signed reference detector dimensions or values are invalid',
  'Native alternative setup identity or authority is invalid',
  'Native alternative setup lifecycle requires project version 62',
 ]){
  const translated=translateDiagnostic(message,'zh-CN');
  assert.notEqual(translated,message);
  assert.equal(translateDiagnostic(translated,'en-US'),message);
 }
});

test('frozen reference diagnostics localize schema, selection and nested failures in both directions',()=>{
 const pairs=[['Frozen reference snapshots require project version 33','参考快照需要项目版本 33'],['No active frozen reference outputs remain','没有剩余的启用参考快照输出'],['Frozen H/A source selections must use the same origin','H/A 参考快照必须选择相同来源'],['Frozen references require an independent sample','参考快照需要独立样本'],['Frozen reference option is missing its paired family','参考快照选项缺少配对信号类型'],['Frozen reference is unavailable: Dye 甲: Frozen reference detector basis does not match the sample','参考快照不可用：Dye 甲：参考快照的检测器基底与样本不匹配'],['Frozen background is unavailable: Cells 乙: Unknown frozen background owner','背景快照不可用：Cells 乙：未知的背景快照归属']];
 for(const [en,zh] of pairs){assert.equal(translateDiagnostic(en,'zh-CN'),zh);assert.equal(translateDiagnostic(zh,'en-US'),en);}
});

function inactiveCopiedSample(){
 const palette=frozenPaletteFixture();
 palette.disabled_sources=palette.frozen.sources.map(source=>source.name);palette.available_sources=[];
 const channels=['D-H','D-A'].map(name=>({name,label:'',range:100}));
 return {...sample('inactive'),compensated:false,compensation_palette:palette,channels,original_channels:channels,compensation_state:{method:'wls_event',channels:[0,1],matrix:[[],[]],weights:null,event_weight_models:[null,null],source_channels:[],residual_matrix:[],spectral_background:null,spectral_bases:[{basis:'height',detector_indices:[0],source_indices:[]},{basis:'area',detector_indices:[1],source_indices:[]}]}};
}

test('all-disabled copied spectral dialog retains references, solver and full residual clear without an editable raw matrix',()=>{
 const target=inactiveCopiedSample(),view={...workspace,active_id:target.id,samples:[target]};
 const html=renderToStaticMarkup(createElement(Compensation,{workspace:view,busy:false,onClose(){},onApply:async()=>{},onPreviewSpectralDraft:async()=>{},onApplySpectralDraft:async()=>{},onResetResidual:async()=>{}}));
 assert.match(html,/No available spectral outputs/);assert.match(html,/WLS/);assert.match(html,/requires enabled outputs with usable reference sources/);
 assert.match(html,/aria-label="Reference source for A"/);assert.match(html,/aria-label="Enable A"/);
 assert.match(html,/Enabled outputs \(0\/3\)/);assert.match(html,/aria-label="Enable all visible outputs"/);
 assert.doesNotMatch(html,/class="matrix-table"|type="number"|class="csv-toggle"|Legacy square|Matrix percentages/);
 assert.match(html,/<button class="button">Reset all residual compensation<\/button>/);
 assert.match(html,/currently hidden outputs/);
 assert.match(html,/<button class="button primary" disabled=""/);
 const draft=copiedHelpers.copiedReferenceDraft(target.compensation_palette),group=copiedHelpers.copiedReferenceGroups(target.compensation_palette)[0];
 const enabled=copiedHelpers.toggleCopiedReference(draft,group,true);
 assert.equal(copiedHelpers.copiedReferencesDirty(target.compensation_palette,enabled),true);
 assert.deepEqual(copiedHelpers.copiedReferencesRequest(target.id,enabled).disabled_sources,['AF cells-H','AF beads-H']);
 assert.deepEqual(target.compensation_state.source_channels,[]);
});

test('inactive spectral status stays spectral in tree and never presents raw axes as quick residual channels',async()=>{
 const target=inactiveCopiedSample(),view={...workspace,active_id:target.id,samples:[target],experiment_hierarchy:{name:'Test',nodes:[node('samples',null,'specimen',[target.id])]},settings:{x:0,y:1}};
 const tree=renderToStaticMarkup(createElement(Tree,{...common,workspace:view,onSample(){},onPlot(){},onCreate(){},onGate(){},onFromGate(){},onLogicalGate(){},onModel(){}}));
 assert.match(tree,/Raw signals · no spectral outputs/);assert.match(tree,/Open Residual compensation for inactive/);
 const {default:QuickCompensation}=await server.ssrLoadModule('/src/QuickCompensation.tsx');
 const quick=renderToStaticMarkup(createElement(QuickCompensation,{workspace:view,enabled:true,busy:false,previewing:false,onPreview(){},onCommit(){},onCancel(){},onUndo(){},onRedo(){}}));
 assert.match(quick,/No available spectral outputs/);assert.match(quick,/Raw signals · no spectral outputs/);
 assert.doesNotMatch(quick,/type="range"|type="number"|quick-slider/);
 const {default:SpectralSettings}=await server.ssrLoadModule('/src/SpectralSettings.tsx');
 const settings=renderToStaticMarkup(createElement(SpectralSettings,{sample:target,workspace:view,referenceActions:{},busy:false,error:'',onClose(){},onApply:async()=>{}}));
 assert.match(settings,/This saved spectral model currently produces no spectral outputs/);assert.doesNotMatch(settings,/Legacy square unmixing/);
 assert.equal(translate('signal.noActiveSpectralOutputs',{},'zh-CN'),'没有可用的光谱输出');
});


test('empty spectral schema and background failures localize in both directions',()=>{
 for(const [en,zh] of [['Empty spectral models require project version 34','无启用输出的光谱模型需要项目版本 34'],['Empty spectral models cannot apply a background','无启用输出的光谱模型不能应用背景']]){
  assert.equal(translateDiagnostic(en,'zh-CN'),zh);assert.equal(translateDiagnostic(zh,'en-US'),en);
 }
});

const copyCalibration=await server.ssrLoadModule('/src/copy-calibration.ts');
const {default:CopyTargetCalibration}=await server.ssrLoadModule('/src/CopyTargetCalibration.tsx');
const {default:CopiedCalibrationStatus}=await server.ssrLoadModule('/src/CopiedCalibrationStatus.tsx');
const acquisitionFixture={instrument_type:'Instrument X',gain_mode:'linear',gains:{'D1-A':100,'D2-A':200},laser_powers:{blue:20}};

test('recipient acquisition resolution never promotes unverified numerical basis and reports live conflicts',()=>{
 const {copyCalibrationRecord}=copyCalibration;
 const raw=sample('recipient'),empty={...workspace,samples:[raw],spectral_specimens:[]};
 const context={reference_basis:acquisitionFixture,recipient_basis:acquisitionFixture,target_verified:false};
 const copied={...raw,compensation_palette:{...frozenPaletteFixture(),frozen:{...frozenPaletteFixture().frozen,calibration_context:context}}};
 assert.deepEqual(copyCalibrationRecord(copied,empty),{kind:'missing',value:null});
 const verified={...copied,compensation_palette:{...copied.compensation_palette,frozen:{...copied.compensation_palette.frozen,calibration_context:{...context,target_verified:true}}}};
 assert.equal(copyCalibrationRecord(verified,empty).kind,'frozen');
 const group=record=>({config:{calibration_workflow:{samples:{recipient:record}}}});
 const live={...empty,spectral_specimens:[group(acquisitionFixture)]};
 assert.equal(copyCalibrationRecord(raw,live).kind,'specimen');
 assert.equal(copyCalibrationRecord(raw,{...live,spectral_specimens:[group(acquisitionFixture),group({...acquisitionFixture,gains:{'D2-A':200,'D1-A':100}})]}).kind,'specimen');
 assert.equal(copyCalibrationRecord(raw,{...live,spectral_specimens:[group(acquisitionFixture),group({...acquisitionFixture,gains:{'D1-A':101,'D2-A':200}})]}).kind,'conflict');
 assert.equal(copyCalibrationRecord({...raw,acquisition_calibration:acquisitionFixture},live).kind,'sample');
});

test('copy calibration overrides contain only touched selected recipients in supported copy modes',()=>{
 const {copyCalibrationSupported,copyCalibrationOverrides}=copyCalibration;
 const spectral={...sample('source'),compensation_state:{method:'ls',channels:[0,1]}},ordinary={...spectral,compensation_state:{...spectral.compensation_state,method:'compensation'}};
 assert.equal(copyCalibrationSupported(spectral,false,'all'),true);assert.equal(copyCalibrationSupported(spectral,false,'reference'),true);
 assert.equal(copyCalibrationSupported(spectral,false,'residual'),false);assert.equal(copyCalibrationSupported(spectral,true,'all'),false);assert.equal(copyCalibrationSupported(ordinary,false,'all'),false);
 assert.equal(copyCalibrationOverrides(['recipient'],{},true),undefined);
 const drafts={recipient:JSON.stringify(acquisitionFixture),unselected:JSON.stringify({...acquisitionFixture,instrument_type:'Unselected'})};
 assert.deepEqual(copyCalibrationOverrides(['recipient','untouched'],drafts,true),{recipient:acquisitionFixture});
 assert.equal(copyCalibrationOverrides(['recipient'],drafts,false),undefined);
 assert.deepEqual(copyCalibrationOverrides(['recipient'],{recipient:''},true),{recipient:{}});
 assert.equal(drafts.unselected.includes('Unselected'),true);
});

test('recipient calibration form uses named fields, preserves unknowns and isolates edited acquisition records',()=>{
 const recipient={...sample('recipient'),name:'Recipient 甲',acquisition_calibration:acquisitionFixture};
 const render=(sample,draft,disabled=false)=>renderToStaticMarkup(createElement(CopyTargetCalibration,{sample,workspace,detectors:['D1-A','D2-A'],draft,disabled,onChange(){},onDiscard(){}}));
 const saved=render(recipient,undefined);
 assert.match(saved,/<summary>Acquisition calibration for Recipient 甲<\/summary>/);
 assert.match(saved,/value="Instrument X"/);assert.match(saved,/Gain mode/);assert.match(saved,/D1-A/);
 assert.match(saved,/automatically unless you edit it below/);assert.doesNotMatch(saved,/<textarea|JSON/);
 assert.match(saved,/<button[^>]*disabled=""[^>]*>Discard acquisition edits<\/button>/);
 const unknown=render({...recipient,acquisition_calibration:null},undefined);assert.match(unknown,/No verified acquisition record is available/);assert.doesNotMatch(unknown,/value="Instrument X"/);
 const edited=render(recipient,JSON.stringify({...acquisitionFixture,instrument_type:'New instrument'}),true);
 assert.match(edited,/complete copy succeeds/);assert.match(edited,/value="New instrument"/);assert.match(edited,/<fieldset disabled="">/);
 assert.equal(recipient.acquisition_calibration.instrument_type,'Instrument X');
 assert.equal(translate('signal.copyAcquisitionFor',{sample:'Recipient 甲'},'zh-CN'),'Recipient 甲 的采集校准');
});

test('sharing exposes acquisition review only for sample spectral copy and copied status distinguishes verified and unknown basis',()=>{
 const source={...sample('source'),compensation_state:{method:'ls',channels:[]}},view={...workspace,active_id:'source',samples:[source,sample('recipient')]};
 const render=workspace=>renderToStaticMarkup(createElement(Sharing,{...common,workspace,run:async()=>false}));
 assert.match(render(view),/Recipient acquisition calibration/);
 assert.doesNotMatch(render({...view,samples:[{...source,compensation_state:{method:'compensation'}},sample('recipient')]}),/Recipient acquisition calibration/);
 const frozen=frozenPaletteFixture().frozen,status=context=>renderToStaticMarkup(createElement(CopiedCalibrationStatus,{frozen:{...frozen,calibration_context:context}}));
 assert.match(status(undefined),/No verified source calibration context/);
 const imported=renderToStaticMarkup(createElement(CopiedCalibrationStatus,{frozen:{...frozen,calibration:{kind:'fcs_spectral_import'}}}));
 assert.match(imported,/source FCS calibration and gain-adaptation rules/);assert.doesNotMatch(imported,/No verified source calibration context/);
 const context={reference_basis:acquisitionFixture,recipient_basis:{...acquisitionFixture,instrument_type:'Target instrument'},target_verified:false};
 assert.match(status(context),/Target acquisition matching is unverified/);assert.match(status(context),/Target instrument/);
 assert.match(status({...context,target_verified:true}),/verified acquisition basis/);assert.doesNotMatch(status({...context,target_verified:true}),/matching is unverified/);
});

test('share bridge sends explicit acquisition overrides without adding empty records to existing callers',async()=>{
 const previousWindow=globalThis.window,previousWorker=globalThis.Worker,requests=[];
 globalThis.window={};
 globalThis.Worker=class {postMessage(request){requests.push(request);queueMicrotask(()=>this.onmessage({data:{id:request.id,result:{samples:[]}}}));}};
 try{
  const bridge=await server.ssrLoadModule('/src/bridge.ts?copy-calibration-test');
  await bridge.shareCompensation('source',['recipient'],'copy','reference',{recipient:acquisitionFixture});
  await bridge.shareCompensation('source',['recipient'],'copy','all');
  await bridge.shareCompensation('source',['recipient'],'link');
  assert.equal(requests[0].command,'share_compensation');assert.deepEqual(requests[0].payload.target_calibrations,{recipient:acquisitionFixture});
  assert.equal(Object.hasOwn(requests[1].payload,'target_calibrations'),false);assert.equal(Object.hasOwn(requests[2].payload,'target_calibrations'),false);
 }finally{if(previousWindow===undefined)delete globalThis.window;else globalThis.window=previousWindow;if(previousWorker===undefined)delete globalThis.Worker;else globalThis.Worker=previousWorker;}
});


test('QC inherited into a numerical context is disclosed and never reused as an acquisition record',()=>{
 const raw=sample('recipient'),frozen=frozenPaletteFixture().frozen;
 const context={reference_basis:acquisitionFixture,recipient_basis:{...acquisitionFixture,qc_gains:{'D1-A':2,'D2-A':3}},target_verified:true,qc_fallback:true};
 const recipient={...raw,compensation_palette:{...frozenPaletteFixture(),frozen:{...frozen,calibration_context:context}}};
 assert.equal(copyCalibration.copyCalibrationRecord(recipient,workspace).kind,'missing');
 const recorded={...recipient,acquisition_calibration:acquisitionFixture};
 assert.deepEqual(copyCalibration.copyCalibrationRecord(recorded,workspace),{kind:'sample',value:acquisitionFixture});
 const html=renderToStaticMarkup(createElement(CopiedCalibrationStatus,{frozen:recipient.compensation_palette.frozen}));
 assert.match(html,/QC coefficients are inherited from the copied source/);assert.doesNotMatch(html,/verified acquisition basis/);
 const verified={...recipient,compensation_palette:{...recipient.compensation_palette,frozen:{...frozen,calibration_context:{...context,qc_fallback:false}}}};
 const conflicting={...workspace,spectral_specimens:[{config:{calibration_workflow:{samples:{recipient:acquisitionFixture}}}}]};
 assert.equal(copyCalibration.copyCalibrationRecord(verified,conflicting).kind,'conflict');
 assert.equal(translate('signal.copiedQcInherited',{},'zh-CN'),'QC 继承自复制来源');
 const diagnostics=[['Copied acquisition calibration requires project version 35','复制采集校准需要项目版本 35'],['Conflicting target acquisition records; provide an explicit copy calibration','目标采集记录相互冲突；请明确提供复制校准'],['Target acquisition records require full or reference spectral copy to selected targets','目标采集记录仅适用于向所选目标完整复制光谱模型或复制参考']];
 for(const [en,zh] of diagnostics){assert.equal(translateDiagnostic(en,'zh-CN'),zh);assert.equal(translateDiagnostic(zh,'en-US'),en);}
});

test('native copy status preserves source-bound evidence without generic calibration claims or overrides',()=>{
 const native={version:1,sources:[],backgrounds:{},recipient:null,recipient_provenance:null};
 const frozen={...frozenPaletteFixture().frozen,native_calibration:native};
 const source={...sample('source'),compensation_state:{method:'ls',channels:[]},compensation_palette:{...frozenPaletteFixture(),frozen}};
 const view={...workspace,active_id:'source',samples:[source,sample('recipient')]};
 assert.equal(copyCalibration.nativeCopySource(source,view),true);
 const html=renderToStaticMarkup(createElement(Sharing,{...common,workspace:view,run:async()=>false}));
 assert.match(html,/Native references use each recipient/);
 assert.doesNotMatch(html,/No verified source calibration context|If left blank/);
 const status=recipient=>renderToStaticMarkup(createElement(CopiedCalibrationStatus,{frozen:{...frozen,native_calibration:{...native,recipient}}}));
 assert.match(status(null),/copy requires the recipient/);
 assert.match(status({gains:{},lasers:{}}),/recipient’s native acquisition context/);
 assert.doesNotMatch(status({gains:{},lasers:{}}),/verified acquisition basis|acquisition settings are unknown/);
 const live={...source,compensation_palette:null,spectral_control:{specimen_id:'native-group'}};
 assert.equal(copyCalibration.nativeCopySource(live,{...view,spectral_specimens:[{id:'native-group',config:{native_projection:{}}}]}),true);
 assert.equal(copyCalibration.nativeCopySource(undefined,{...view,spectral_specimens:[{id:'native-group',config:{native_projection:{}}}]},'native-group'),true);
 assert.equal(copyCalibration.nativeCopySource(live,{...view,spectral_specimens:[{id:'other-group',config:{native_projection:{}}}]}),false);
 assert.equal(copyCalibration.nativeCopySource({...source,compensation_palette:null},view),false);
 assert.match(translate('signal.nativeCopyHelp',{},'zh-CN'),/不使用通用校准覆盖值/);
 assert.match(translate('signal.nativeAcquisitionRetained',{},'zh-CN'),/复制时将检查/);
});

test('native acquisition diagnostics translate field-specific missing/invalid evidence and immutable authority guards',()=>{
 const diagnostics=[
  ['Native copied references require source-bound recipient acquisition','原生参考复制需要与来源绑定的接收样本采集证据'],
  ['Native recipient acquisition detector layout is incomplete','原生接收样本的采集检测器布局不完整'],
  ['Native copied recipient calibration disagrees with acquisition evidence','原生复制接收样本的校准与采集证据不一致'],
  ['Native copied references require native recipient evidence, not a generic calibration override','原生参考复制需要接收样本的原生证据，不能使用通用校准覆盖值'],
  ['Native acquisition and copied reference evidence require project version 61','原生采集及复制参考证据需要项目版本 61'],
 ];
 for(const [field,label] of [['channel gains','通道增益'],['height QC','高度 QC'],['area QC','面积 QC'],['laser powers','激光功率'],['laser power percentages','激光功率百分比']]){
  diagnostics.push([`Native recipient acquisition is missing ${field}`,`原生接收样本的采集记录缺少${label}`]);
  diagnostics.push([`Native recipient acquisition has invalid ${field}: field format mismatch`,`原生接收样本的采集记录包含无效${label}：field format mismatch`]);
 }
 for(const [en,zh] of diagnostics){assert.equal(translateDiagnostic(en,'zh-CN'),zh);assert.equal(translateDiagnostic(zh,'en-US'),en);}
});


test('import invalidation appears in compensation and acquisition calibration review without changing archived reference values',()=>{
 const palette=frozenPaletteFixture();palette.frozen.calibration={kind:'fcs_spectral_import',references_invalidated:true};
 const original=structuredClone(palette);
 const compensation=renderToStaticMarkup(createElement(CopiedSpectralSelection,{palette}));
 assert.match(compensation,/reference spectra and backgrounds are unavailable/);
 assert.match(compensation,/Archived source data is preserved/);
 assert.doesNotMatch(compensation,/No verified source calibration context/);
 const recipient={...sample('recipient'),acquisition_calibration:acquisitionFixture,compensation_palette:palette};
 const calibration=renderToStaticMarkup(createElement(CopyTargetCalibration,{sample:recipient,workspace,detectors:['D1-A','D2-A'],draft:undefined,disabled:false,onChange(){},onDiscard(){}}));
 assert.match(calibration,/reference spectra and backgrounds are unavailable/);
 assert.match(calibration,/value="Instrument X"/);
 assert.deepEqual(palette,original);
 assert.match(translate('fcsImport.instrumentInvalidated',{},'zh-CN'),/选用兼容的参考/);
});

const {treeSampleIds,selectTreeSamples,templateEligible,incompatibleTarget}=await server.ssrLoadModule('/src/tree-template.ts');
test('tree marks only the supplied merged sample IDs, independently of sample names',()=>{
 const sameName={...workspace,samples:workspace.samples.map(s=>({...s,name:'Same name'}))};
 const render=mergedIds=>renderToStaticMarkup(createElement(Tree,{...common,workspace:sameName,mergedIds}));
 const html=render(new Set(['raw','missing']));
 assert.deepEqual([...html.matchAll(/data-merged-sample="([^"]+)"/g)].map(m=>m[1]),['raw']);
 assert.match(html,/aria-label="Merged sample"/);
 assert.equal((html.match(/lucide-test-tube\b/g)??[]).length,1);
 assert.doesNotMatch(render(undefined), /data-merged-sample=/);
});

test('tree template targets respect nested groups, active selection and Shift or Ctrl ranges',()=>{
 const ids=['one','two','three','four'];
 assert.deepEqual(selectTreeSamples(ids,['two'],'four','two',true,false),['two','three','four']);
 assert.deepEqual(selectTreeSamples(ids,['one','two'],'two','one',false,true),['one']);
 assert.deepEqual(selectTreeSamples(ids,['one'],'four','two',true,true),ids);
 assert.deepEqual(treeSampleIds(workspace,{kind:'node',id:'Batch'},[]),['control']);
 assert.deepEqual(treeSampleIds(workspace,{kind:'root'},[]),['raw','control']);
 assert.deepEqual(treeSampleIds(workspace,{kind:'sample',id:'control'},['raw']),['control']);
 assert.deepEqual(treeSampleIds(workspace,{kind:'sample',id:'control'},['raw','control']),['raw','control']);
});

test('template eligibility rejects legacy, quality, live control and spectrum sources and invalid targets',()=>{
 const channels=['FSC','SSC'].map(name=>({name}));
 const source={...sample('source'),channels,plots:[{id:'p1',kind:'scatter',settings:{x:0,y:1}}],gates:[{shape:{},owner_plot_id:'p1',dynamic_axes:true,x:0,y:1}]};
 const target={...sample('target'),channels:[...channels].reverse()};
 assert.equal(templateEligible(source),true);
 for(const update of [{control_gate_groups:[{}]},{ordinary_control:{}},{spectral_control:{}},{auto_compensation:{}},{plots:[{kind:'spectrum'}]},{gates:[{quality:{}}]},{gates:[{shape:{},dynamic_axes:false}]}]){
   assert.equal(templateEligible({...source,...update}),false);
 }
 assert.equal(incompatibleTarget(source,target,false),undefined);
 assert.match(incompatibleTarget(source,{...target,channels:[channels[1],channels[1]]},false),/FSC/);
 assert.match(incompatibleTarget(source,{...target,unavailable_channels:{0:'missing'}},true),/SSC/);
 assert.match(incompatibleTarget(source,source,true),/不可用/);
});

test('single-well NCF navigation does not offer local multi-sample template actions',()=>{
 const html=renderToStaticMarkup(createElement(Tree,{...common,source:analysis=>createElement('div',null,analysis),onSample(){},onPlot(){},onCreate(){},onGate(){},onFromGate(){},onLogicalGate(){},onModel(){}}));
 assert.doesNotMatch(html,/Copy template|Paste and append template|data-tree-sample/);
 assert.match(html,/Organize selected node/);
});

test("project numbers survive read-only preview and distinguish pending branches, groups and empty specimens",()=>{
 const session={};
 const blank={session,rows:[{id:"later",specimen_name:"Direct",parent_id:"Batch",name:"Pending"}]};
 const workLayout={before:new Map(),numbers:new Map([
   ["node:Direct","003B"],[JSON.stringify(["Batch","Direct"]),"0904"],
 ])};
 const render=tools=>renderToStaticMarkup(createElement(Tree,{...common,workLayout,blank:tools}));
 const preview=render(undefined);
 assert.match(preview,/data-tree-specimen-no="003B"/);
 assert.match(preview,/data-tree-specimen-no="3"/);
 assert.equal(preview.match(/data-tree-specimen-no=/g)?.length,3);
 assert.doesNotMatch(preview,/0904/);
 const pending=render(blank);
 assert.match(pending,/data-tree-specimen-no="0904"/);
 assert.equal(pending.match(/data-tree-specimen-no=/g)?.length,4);
});

test('raw SDs decorate the single workspace tree without duplicating imported or missing records',async()=>{
 const {rawInventory,acquisitionTree}=await server.ssrLoadModule('/src/raw-inventory.ts');
 const file={id:'id',digest:'version',path:'folder/test.ncf',samples:[
   {id:'4',name:'T',events:0},{id:'7',name:'T',events:0},{id:'9',name:'T',events:0,error:'Corrupt'},
 ]};
 const inventory=rawInventory(file,new Map([['id/4','control']]),[{id:'id',sha:'version',sample:'4'}],workspace);
 const raw={inventory,disabled:false,loadRemaining(){},open(){},
   capacity:{fits:()=>true,batch:[file.samples[1]],remaining:1}};
 const html=renderToStaticMarkup(createElement(Tree,{...common,studio:true,raw,onImport(){}}));
 assert.doesNotMatch(html,/raw-tabs|raw-columns|>All |>Loaded |<span>Events<\/span>/);
 assert.match(html,/class="experiment-root [^"]*" aria-expanded="true"/);
 assert.match(html,/class="tree-children file-children"/);
 assert.doesNotMatch(html,/class="tree-children sample-children"/);
 assert.match(html,/aria-label="Expand sample control" aria-expanded="false"/);
 assert.match(html,/data-sd="4" aria-label="SD 4 · control · 0 events"/);
 assert.equal(html.match(/data-tree-sample=/g)?.length,2);
 assert.equal(html.match(/data-sd=/g)?.length,3);
 assert.match(html,/data-tree-group="Control".*data-tree-sample="control" data-sd="4"/);
 assert.match(html,/data-sd="7"[^>]*Click to load/);
 assert.match(html,/data-sd="9"[^>]*Corrupt[^>]*disabled/);
 assert.match(html,/aria-label="New specimen…"/);
 assert.match(html,/aria-label="Import FCS files into Empty"/);
 assert.doesNotMatch(html,/aria-label="Import FCS files into Control"/);
 const bySd=acquisitionTree(inventory,workspace,'sd 4');
 assert.deepEqual([...bySd.branches].sort(),['Batch','Control','Nested']);
 assert.deepEqual([...bySd.samples.keys()],['control']);
 assert.equal(bySd.pending.length,0);
 assert.deepEqual([...acquisitionTree(inventory,workspace,'batch').samples.keys()],['control']);
 const byFcs=acquisitionTree(inventory,workspace,'raw');
 assert.deepEqual([...byFcs.branches],['Direct']);
 assert.deepEqual([...byFcs.samples.keys()],['raw']);
 assert.equal(acquisitionTree(inventory,workspace,'sd 7').pending[0].tube.id,'7');
});

test('many pending acquisitions render a bounded page, with the full list still searchable',async()=>{
 const {rawInventory,acquisitionTree}=await server.ssrLoadModule('/src/raw-inventory.ts');
 const {rawCapacity}=await server.ssrLoadModule('/src/ncf-opening.ts');
 const file={id:'id',digest:'version',path:'test.ncf',samples:Array.from({length:10000},(_,i)=>({
   id:String(i+1),name:'T',events:32,channels:['X','Y'],
 }))};
 const inventory=rawInventory(file,new Map(),[],workspace);
 const capacity=rawCapacity(inventory,8);
 assert.equal(capacity.batch.length,32);
 assert.equal(capacity.remaining,10000);
 const raw={inventory,capacity,disabled:false,loadRemaining(){},open(){}};
 const html=renderToStaticMarkup(createElement(Tree,{...common,studio:true,raw,onImport(){}}));
 assert.equal(html.match(/class="raw-row"/g)?.length,128);
 assert.match(html,/1–128 \/ 10000/);
 assert.match(html,/Next acquisitions/);
 assert.equal(acquisitionTree(inventory,workspace,'sd 9999').pending[0].tube.id,'9999');
});
