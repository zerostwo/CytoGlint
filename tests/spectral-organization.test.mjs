import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const server=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom'});
after(()=>server.close());
const {default:Editor,SpectralOrganizationReview,suggestedControlIds,releasedControlIds}=await server.ssrLoadModule('/src/SpectralOrganization.tsx');
const {default:Specimen}=await server.ssrLoadModule('/src/SpectralSpecimen.tsx');
const {serializeSpecimenDraft,removeMemberSource,selectMemberSource,addedSpecimenMember,memberReferenceSelection}=await server.ssrLoadModule('/src/spectral-specimen-draft.ts');
const {default:Tree}=await server.ssrLoadModule('/src/ExperimentTree.tsx');
const {translate,translateDiagnostic}=await server.ssrLoadModule('/src/i18n-core.ts');
const sample=id=>({id,name:id,events:0,original_channels:[],gates:[],plots:[],compensation_state:null});
const config={name:'Panel A',detectors:[],sources:[],members:[{sample_id:'owner',own_sources:['Weak-H'],disabled_sources:[],auto_update:true},{sample_id:'receiver',own_sources:[],disabled_sources:[],auto_update:false}],backgrounds:[{sample_id:'background',gate_id:'g'}],solver:{method:'ls'},calibration_workflow:{samples:{},qc_sources:{},qc_backgrounds:[],automatic_basis:{controls:[{kind:'sample',sample_id:'calibration',detectors:[]}],libraries:[]}}};
const node=(id,sample_ids,control=null)=>({id,name:id,parent_id:null,kind:'specimen',sample_ids,control});
const hierarchy={name:'Study',nodes:[node('Original',['owner','receiver','background','calibration']),node('Release',[])]};
const workspace={active_id:'receiver',samples:['owner','receiver','background','calibration'].map(sample),experiment_hierarchy:hierarchy,spectral_specimens:[{id:'a',config,status:'valid'}]};
const props={workspace,config,id:'a',disabled:false,onChange(){}};
const render=value=>renderToStaticMarkup(createElement(Editor,{...props,value}));

test('native specimen edits retain projection, local-only policy, and explicit self residual choices',()=>{
 const context={gains:{channel_gains:{BL1:2},height_qc:null},lasers:{powers:null,percentages:null}};
 const member={...config.members[0],assembly:'local_only',implicit_self_sources:false,residual_overrides:[{source_name:'Weak-H',selection:{kind:'control',sample_id:'owner'}}],overrides:[{source_name:'Weak-H',selection:{kind:'control',sample_id:'owner'}}]};
 const imported={...config,members:[member],native_projection:{owner_reference:{calibration:{origin_channel_gains:{status:'null'}}},sources:{owner:{height:{spectra:[{spectrum:[2,.4]}]}}},libraries:{},common:context,recipients:{owner:context}},saved_baseline:{model:{matrix:[[2],[.4]]}}};
 const before=structuredClone(imported);
 const payload=serializeSpecimenDraft({...imported,name:' Renamed '},{weights:'',calibration:undefined,imports:[],id:'native'});
 assert.equal(payload.name,'Renamed');assert.deepEqual(payload.native_projection,imported.native_projection);assert.deepEqual(payload.saved_baseline,imported.saved_baseline);assert.deepEqual(payload.members,[member]);
 payload.native_projection.sources.owner.height.spectra[0].spectrum[0]=99;
 assert.deepEqual(imported,before);
 assert.deepEqual(addedSpecimenMember({...imported,members:[]},'owner',imported),member);
 assert.throws(()=>addedSpecimenMember(imported,'receiver'),/acquisition context/);
 const donor=selectMemberSource(member,'Weak-H',{kind:'control',sample_id:'alternate'});
 assert.deepEqual(donor.residual_overrides,[{source_name:'Weak-H',selection:{kind:'control',sample_id:'alternate'}}]);
 assert.deepEqual(selectMemberSource(member,'Weak-H',{kind:'library',setup_id:'lib'}).residual_overrides,[{source_name:'Weak-H',selection:{kind:'identity'}}]);
 assert.deepEqual(selectMemberSource(member,'Weak-H',undefined).residual_overrides,[]);
 assert.deepEqual(removeMemberSource(member,'Weak-H').residual_overrides,[]);
 assert.equal(selectMemberSource(config.members[0],'Weak-H',{kind:'control',sample_id:'alternate'}).residual_overrides,undefined);
 const global={source_name:'Weak-H',selection:{kind:'control',sample_id:'global'},role:'dye'};
 assert.deepEqual(memberReferenceSelection({...member,assembly:'aggregate',overrides:[]},global),global.selection);
 assert.deepEqual(memberReferenceSelection(member,global),{kind:'control',sample_id:'owner'});
 const view={...workspace,spectral_specimens:[{id:'a',config:imported,status:'valid'}]};
 const html=renderToStaticMarkup(createElement(Specimen,{workspace:view,initialSpecimenId:'a',busy:false,error:'',onClose(){},onConfigure:async()=>false,onRefresh:async()=>false,onRemove:async()=>false,onLibraryAction:async()=>null}));
 assert.match(html,/<input[^>]*aria-label="Include receiver"[^>]*disabled=""/);
});

test('saved owner baseline is a selectable reference without a fabricated control or library',()=>{
 const ownerConfig={...config,calibration_workflow:undefined,backgrounds:[],detectors:['D-H'],
  sources:[{source_name:'X-H',role:'dye',selection:{kind:'owner_baseline'}}],
  members:[{sample_id:'receiver',own_sources:[],disabled_sources:[],auto_update:false}],
  saved_baseline:{model:{method:'ls',channels:[0],matrix:[[1]],source_channels:[{name:'X-H',label:'',range:100}]}}};
 const view={...workspace,spectral_specimens:[{id:'a',config:ownerConfig,status:'valid'}]};
 const before=JSON.stringify(view);
 const html=renderToStaticMarkup(createElement(Specimen,{workspace:view,initialSpecimenId:'a',busy:false,error:'',onClose(){},onConfigure:async()=>false,onRefresh:async()=>false,onRemove:async()=>false,onLibraryAction:async()=>null}));
 assert.match(html,/<option value="owner_baseline" selected="">Saved specimen reference/);
 assert.doesNotMatch(html,/library:undefined|control:undefined/);
 assert.equal(JSON.stringify(view),before);
});

test('candidate suggestions follow declarations despite unavailable numerical fits and do not adopt recipients or calibration-only inputs',()=>{
 assert.deepEqual(suggestedControlIds(config),['owner','background']);
 const kept=render(undefined);assert.match(kept,/value="keep" selected=""/);assert.ok(!kept.includes('type="checkbox"'));
 const bind=render({mode:'bind',name:'Controls',sample_ids:[]});assert.ok(!bind.includes('checked=""'));
 for(const id of ['owner','receiver','background','calibration'])assert.ok(bind.includes(`Declare ${id} as a physical control`));
 assert.match(bind,/Receiver member/);assert.match(bind,/Configured raw background input/);assert.match(bind,/they do not infer biology/);
});

test('a bound container cannot silently switch and omitted roster entries require a separate ordinary destination',()=>{
 const bound={...workspace,experiment_hierarchy:{...hierarchy,nodes:[node('Controls',['owner','background'],{kind:'spectral',specimen_id:'a'}),node('Release',['receiver','calibration'])]}};
 const value={mode:'bind',node_id:'Controls',name:'Controls',sample_ids:['owner']};
 assert.deepEqual(releasedControlIds(bound,value),['background']);
 const html=renderToStaticMarkup(createElement(Editor,{...props,workspace:bound,value}));
 assert.match(html,/disabled="" aria-label="Reference control container"/);
 assert.match(html,/Destination for released samples/);
 assert.match(html,/background/);assert.match(html,/first review and apply Unbind/);
 assert.match(html,/<option value="unbind">/);
});

test('other configurations and control containers cannot be selected, but independent raw backgrounds need no membership',()=>{
 const other={...workspace,samples:[...workspace.samples,{...sample('foreign'),spectral_control:{specimen_id:'b'}}],experiment_hierarchy:{...hierarchy,nodes:[...hierarchy.nodes,node('Other',['foreign'])]}};
 const html=renderToStaticMarkup(createElement(Editor,{...props,workspace:other,value:{mode:'bind',name:'Controls',sample_ids:['background']}}));
 assert.match(html,/<input[^>]*aria-label="Declare foreign as a physical control" disabled=""/);
 assert.match(html,/aria-label="Declare background as a physical control" checked=""/);
 assert.match(html,/No samples are invented or added to scientific membership/);
});

test('review uses returned exact roster and before/after paths, and unbind is explicitly nondestructive',()=>{
 const report={hierarchy:{name:'Study',nodes:[node('Original',['receiver','calibration']),node('Controls',['owner','background'],{kind:'spectral',specimen_id:'a'})]},node_id:'Controls',unbound:false,moves:[{sample_id:'owner',from_specimen_id:'Original',to_specimen_id:'Controls'}]};
 const html=renderToStaticMarkup(createElement(SpectralOrganizationReview,{workspace,report}));
 assert.match(html,/owner, background/);assert.match(html,/<td>Original<\/td><td>Controls<\/td>/);assert.match(html,/Back or Cancel does not move samples/);
 const unbind=renderToStaticMarkup(createElement(SpectralOrganizationReview,{workspace,report:{...report,node_id:null,unbound:true,moves:[]}}));assert.match(unbind,/scientific configuration and numerical models remain/);
 assert.equal(translateDiagnostic('Spectral control belongs to another shared configuration','zh-CN'),'光谱对照属于另一个共享配置');
 assert.match(translate('organization.help',{},'zh-CN'),/不推断生物学身份/);
});

test('a bound tree configuration opens by identity independently of the active sample membership',()=>{
 const otherConfig={...config,name:'Panel B',calibration_workflow:undefined};
 const view={...workspace,spectral_specimens:[...workspace.spectral_specimens,{id:'b',config:otherConfig,status:'valid'}],samples:workspace.samples.map(s=>s.id==='receiver'?{...s,spectral_control:{specimen_id:'a',status:'valid'}}:s),experiment_hierarchy:{...hierarchy,nodes:[...hierarchy.nodes,node('Bound B',[],{kind:'spectral',specimen_id:'b'})]}};
 const html=renderToStaticMarkup(createElement(Specimen,{workspace:view,initialSpecimenId:'b',busy:false,error:'',onClose(){},onConfigure:async()=>false,onRefresh:async()=>false,onRemove:async()=>false,onLibraryAction:async()=>null}));
 assert.match(html,/<option value="b" selected="">Panel B/);assert.match(html,/Bound control specimen: Bound B/);
 const tree=renderToStaticMarkup(createElement(Tree,{workspace:view,busy:false,error:'',onRun:async()=>false,onSample(){},onPlot(){},onCreate(){},onGate(){},onFromGate(){},onLogicalGate(){},onModel(){},onSpecimen(){}}));
 assert.match(tree,/aria-label="Open reference configuration Panel B"/);
});

test('specimen refresh identifies pending and invalid reference controls for the selected specimen only',()=>{
 const references=[
  {sample_id:'owner',needs_update:true,status:'valid',error:null,empty_result:false},
  {sample_id:'background',needs_update:false,status:'invalid',error:'参考对照未通过质量或归一化检查',empty_result:false},
  {sample_id:'calibration',needs_update:false,status:'invalid',error:null,empty_result:true},
 ];
 const view={...workspace,samples:workspace.samples.map(s=>({...s,name:`Named ${s.id}`})),spectral_specimens:[
  {...workspace.spectral_specimens[0],needs_update:true,status:'invalid',reference_controls:references},
  {id:'other',config:{...config,name:'Other panel'},needs_update:true,status:'valid',reference_controls:[{sample_id:'foreign',needs_update:true,status:'valid',error:null,empty_result:false}]},
 ]};
 const renderSpecimen=id=>renderToStaticMarkup(createElement(Specimen,{workspace:view,initialSpecimenId:id,busy:false,error:'',onClose(){},onConfigure:async()=>false,onRefresh:async()=>false,onRemove:async()=>false,onLibraryAction:async()=>null}));
 const html=renderSpecimen('a');
 const attention=html.match(/<section aria-label="Control reference spectra requiring attention">(.*?)<\/section>/)?.[1];
 assert.ok(attention);assert.match(attention,/Named owner/);assert.match(attention,/Reference spectrum needs recalculation/);
 assert.match(attention,/Named background/);assert.match(attention,/Reference spectrum is invalid/);
 assert.match(attention,/<p role="alert">Reference controls failed quality or normalization checks<\/p>/);
 assert.doesNotMatch(attention,/Named calibration|foreign/);
 assert.match(html,/first recalculates pending control reference spectra/);assert.match(html,/Automatic update preferences are preserved/);
 const other=renderSpecimen('other');
 const otherAttention=other.match(/<section aria-label="Control reference spectra requiring attention">(.*?)<\/section>/)?.[1];
 assert.match(otherAttention,/foreign/);assert.doesNotMatch(otherAttention,/Named owner|Named background/);
 for(const key of ['specimen.referenceAttention','specimen.referencePending','specimen.referenceInvalid'])assert.match(translate(key,{},'zh-CN'),/参考光谱/);
 assert.match(translate('specimen.refreshHelp',{},'zh-CN'),/先重新计算.*再.*自动更新设置保持不变/);
});

test('legacy specimen views and current references have no pending-reference warning',()=>{
 for(const reference_controls of [undefined,[],[{sample_id:'owner',needs_update:false,status:'valid',error:null,empty_result:false}],[{sample_id:'owner',needs_update:false,status:'invalid',error:null,empty_result:true}]]){
  const view={...workspace,spectral_specimens:[{...workspace.spectral_specimens[0],reference_controls}]};
  const html=renderToStaticMarkup(createElement(Specimen,{workspace:view,initialSpecimenId:'a',busy:false,error:'',onClose(){},onConfigure:async()=>false,onRefresh:async()=>false,onRemove:async()=>false,onLibraryAction:async()=>null}));
  assert.doesNotMatch(html,/Control reference spectra requiring attention/);
  assert.match(html,/Refresh all specimen members/);
 }
});


test('an empty reference with newer pending changes requires recalculation without an invalid badge',()=>{
 const reference_controls=[{sample_id:'owner',needs_update:true,status:'invalid',error:null,empty_result:true}];
 const view={...workspace,spectral_specimens:[{...workspace.spectral_specimens[0],needs_update:true,reference_controls}]};
 const html=renderToStaticMarkup(createElement(Specimen,{workspace:view,initialSpecimenId:'a',busy:false,error:'',onClose(){},onConfigure:async()=>false,onRefresh:async()=>false,onRemove:async()=>false,onLibraryAction:async()=>null}));
 const attention=html.match(/<section aria-label="Control reference spectra requiring attention">(.*?)<\/section>/)?.[1];
 assert.ok(attention);assert.match(attention,/Reference spectrum needs recalculation/);
 assert.doesNotMatch(attention,/Reference spectrum is invalid/);
});
