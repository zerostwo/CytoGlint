import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const server=await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});after(()=>server.close());
const {default:Status,fcsImportNotices}=await server.ssrLoadModule('/src/FcsCompensationImportStatus.tsx');
const {fcsImportMessages}=await server.ssrLoadModule('/src/locales/fcs-import.ts');
const {translate,translateDiagnostic}=await server.ssrLoadModule('/src/i18n-core.ts');
const applied={keyword:'$SPILLOVER',status:'applied',message:'Embedded ordinary compensation was validated and selected for import'};
const invalid={keyword:'$SPILL',status:'invalid',message:'Spillover matrix is singular or fails numerical validation'};
const unsupported={keyword:'$NCUnmixed',status:'unsupported',message:'Embedded compensation was not applied because NCUnmixed is true or is not a recognized boolean'};
const sample=(id,report)=>({id,name:`Sample ${id}`,compensation_state:null,compensated:false,fcs_compensation_import:report});
const render=workspace=>renderToStaticMarkup(createElement(Status,{workspace,busy:false,onReview(){}}));

test('successful import remains explicitly historical after current compensation is reset',()=>{
 const html=render({samples:[sample('a',applied)],active_id:'a'});
 assert.match(html,/was applied at import/);assert.match(html,/data-fcs-import-status="applied"/);assert.match(html,/role="status"/);assert.doesNotMatch(html,/role="alert"|Original events were retained/);
});
test('batch failures remain visible with exact sample and keyword, reason, retained original events and review action',()=>{
 const workspace={samples:[sample('a',applied),sample('b',invalid),sample('c',unsupported),sample('d',null)],active_id:'d'};
 assert.deepEqual(fcsImportNotices(workspace).map(item=>item.id),['b','c']);
 const html=render(workspace);assert.equal((html.match(/role="alert"/g)||[]).length,2);assert.match(html,/Sample b/);assert.match(html,/\$SPILL/);assert.match(html,/singular or fails numerical validation/);assert.match(html,/Original events were retained at import/);assert.equal((html.match(/>Review compensation<\/button>/g)||[]).length,2);assert.doesNotMatch(html,/<dialog|NCF/);
});
test('older reports absent are quiet; active compatibility field is used once and sample report has priority',()=>{
 assert.equal(render({samples:[sample('a',null)],active_id:'a'}),'');
 const workspace={samples:[sample('a',null)],active_id:'a',fcs_compensation_import:invalid};assert.equal(fcsImportNotices(workspace).length,1);
 assert.equal(fcsImportNotices({...workspace,samples:[sample('a',applied)]})[0].report,applied);
});
test('FCS status labels and actual backend diagnostics have English and Chinese translations',()=>{
 for(const[key,message]of Object.entries(fcsImportMessages)){
  assert.equal(translate(key,{},'en-US'),message.en);assert.equal(translate(key,{},'zh-CN'),message['zh-CN']);assert.match(message['zh-CN'],/[\u3400-\u9fff]/);
  if(key.startsWith('fcsImportDiagnostic.'))assert.equal(translateDiagnostic(message.en,'zh-CN'),message['zh-CN']);
 }
 assert.match(translate('fcsImport.applied',{},'zh-CN'),/导入时/);
});

test('restored import units remain distinct from compensation history after reset',()=>{
 const html=render({samples:[{...sample('a',applied),fcs_import_basis_restored:true}],active_id:'a'});
 assert.match(html,/Import units were restored/);assert.match(html,/Resetting compensation keeps these restored units/);
 assert.doesNotMatch(html,/compensation was applied/);
});

test('native import reports source to canonical identity without replacing raw provenance',()=>{
 const html=render({samples:[{...sample('a',applied),fcs_import_basis_restored:true,fcs_native_identity_restored:true,source_original_channels:[{name:'FITC-A'},{name:'Time'}],original_channels:[{name:'BL1-A'},{name:'Time'}]}],active_id:'a'});
 assert.match(html,/Detector identities and input units were restored/);assert.match(html,/FITC-A → BL1-A/);assert.doesNotMatch(html,/Time → Time/);
});

test('expanded matrix import explains its measured fluorescence domain alongside restored units and native identities',()=>{
 const report={...applied,message:'Embedded ordinary compensation was expanded to the imported fluorescence domain'};
 for(const properties of [{},{fcs_import_basis_restored:true},{fcs_import_basis_restored:true,fcs_native_identity_restored:true,source_original_channels:[{name:'FITC-A'}],original_channels:[{name:'BL1-A'}]}]){
  const workspace={samples:[{...sample('domain',report),...properties}],active_id:'domain'};
  assert.equal(fcsImportNotices(workspace)[0].report,report);
  const html=render(workspace);
  assert.match(html,/matrix was matched to all measured fluorescence parameters and applied at import/);
  assert.match(html,/data-fcs-import-status="applied"/);assert.match(html,/role="status"/);
  assert.match(html,/>Review compensation<\/button>/);assert.doesNotMatch(html,/role="alert"/);
  if(properties.fcs_native_identity_restored){assert.match(html,/Detector identities and input units were restored/);assert.match(html,/FITC-A → BL1-A/);}
  else if(properties.fcs_import_basis_restored)assert.match(html,/Import units were restored/);
 }
 assert.match(translate('fcsImport.domainMatched',{},'zh-CN'),/已匹配全部已测量的荧光参数/);
});

test('an import without eligible fluorescence never claims that a compensation matrix was applied even when units were restored',()=>{
 const report={...applied,message:'Embedded compensation has no eligible fluorescence parameters'};
 for(const properties of [{},{fcs_import_basis_restored:true},{fcs_import_basis_restored:true,fcs_native_identity_restored:true,source_original_channels:[{name:'Forward-A'}],original_channels:[{name:'FSC-A'}]}]){
  const html=render({samples:[{...sample('empty-domain',report),...properties}],active_id:'empty-domain'});
  assert.match(html,/no fluorescence channels are available for compensation; no compensation matrix was applied/);
  assert.match(html,/role="status"/);assert.doesNotMatch(html,/embedded compensation was applied|matched to all measured|matrix was restored/);
  if(properties.fcs_native_identity_restored){assert.match(html,/Forward-A → FSC-A/);assert.match(html,/Detector identities and input units were restored/);}
  else if(properties.fcs_import_basis_restored)assert.match(html,/Import units were restored/);
 }
 assert.match(translate('fcsImport.noFluorescence',{},'zh-CN'),/没有可应用补偿的荧光通道，未应用补偿矩阵/);
});

test('domain outcome text cannot turn failed import status into successful application',()=>{
 const report={...invalid,message:'Embedded ordinary compensation was expanded to the imported fluorescence domain'};
 const html=render({samples:[sample('failed',report)],active_id:'failed'});
 assert.match(html,/role="alert"/);assert.match(html,/invalid embedded compensation was not applied/);
 assert.match(html,/Original events were retained at import/);
 assert.doesNotMatch(html,/matrix was matched to all measured fluorescence parameters and applied at import/);
});


test('already-unmixed import describes its fixed dye basis without claiming detector recovery',()=>{
 const s={...sample('dye',applied),fcs_only_unmixed:true};
 const html=render({samples:[s],active_id:s.id});
 assert.match(html,/pre-residual dye values were retained/);
 assert.match(html,/Detector measurements are unavailable/);
 assert.doesNotMatch(html,/Detector identities and input units were restored|method is LS/);
 const invalidHtml=render({samples:[{...s,fcs_compensation_import:invalid}],active_id:s.id});
 assert.match(invalidHtml,/role="alert"/);assert.doesNotMatch(invalidHtml,/imported residual setup was restored/);
});

test('raw detector spectral import reports restored spectra independently of its current model',()=>{
 const s={...sample('spectral',applied),fcs_detector_spectral:true,fcs_import_basis_restored:true};
 const html=render({samples:[s],active_id:s.id});
 assert.match(html,/detector units, reference spectra, background and residual setup were restored/);
 assert.match(html,/reopening keeps the accepted model/);
 assert.doesNotMatch(html,/Detector measurements are unavailable|pre-residual dye values/);
 assert.equal(fcsImportNotices({samples:[s],active_id:s.id})[0].spectral,true);
 assert.match(translate('fcsImport.spectralRestored',{},'zh-CN'),/参考光谱、背景及残余补偿/);
});


test('current imported reference invalidation is visible independently of historical import success or absent history',()=>{
 const frozen={calibration:{kind:'fcs_spectral_import',references_invalidated:true}};
 const invalidated={...sample('spectral',applied),fcs_detector_spectral:true,compensation_palette:{frozen}};
 const html=render({samples:[invalidated],active_id:invalidated.id});
 assert.match(html,/data-fcs-import-status="applied"/);
 assert.match(html,/reference spectra, background and residual setup were restored/);
 assert.match(html,/reference spectra and backgrounds are unavailable/);
 assert.match(html,/Archived source data is preserved/);
 assert.doesNotMatch(html,/reopening keeps the accepted model/);
 const noHistory=render({samples:[{...invalidated,fcs_compensation_import:null}],active_id:invalidated.id});
 assert.match(noHistory,/reference spectra and backgrounds are unavailable/);
 assert.doesNotMatch(noHistory,/were restored|Review compensation/);
 const inactive=render({samples:[invalidated,sample('other',null)],active_id:'other'});
 assert.doesNotMatch(inactive,/reference spectra and backgrounds are unavailable/);
 for(const calibration of [null,{}, {kind:'other',references_invalidated:true},{kind:'fcs_spectral_import'}, {kind:'fcs_spectral_import',references_invalidated:false},{kind:'fcs_spectral_import',references_invalidated:'true'}]){
  assert.doesNotMatch(render({samples:[{...invalidated,compensation_palette:{frozen:{calibration}}}],active_id:invalidated.id}),/reference spectra and backgrounds are unavailable/);
 }
 assert.match(translate('fcsImport.instrumentInvalidated',{},'zh-CN'),/参考光谱与背景已失效/);
});

test("editable import labels are historical and preserve filenames on error",()=>{
 const item={...sample("s",applied),editable_fcs_restored:true};
 const html=renderToStaticMarkup(createElement(Status,{workspace:{samples:[item],active_id:"s"},busy:false,onReview(){},onGain(){}}));
 assert.match(html,/editable-restored/);
 assert.match(html,/original values restored at import/);
 assert.match(html,/Post gain/);
 assert.match(html,/Compensation/);
 assert.equal(translateDiagnostic("Sample · A.fcs · Invalid or damaged editable FCS","zh-CN"),"Sample · A.fcs · 可编辑 FCS 不完整或已损坏，未导入。");
});
