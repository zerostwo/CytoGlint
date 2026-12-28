import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const server=await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});after(()=>server.close());
const {NativeAddToLibraryController:Controller,nativeAddDisplayRows,nativeAddAcquisition,nativeAddSerial}=await server.ssrLoadModule('/src/native-add-to-library.ts');
const {NativeAddToLibraryView:View}=await server.ssrLoadModule('/src/NativeAddToLibrary.tsx');
const decoded=value=>({status:'decoded',value});
const entry=(id,dye=id,unstained=false)=>({id,revision:1,title:id,source_name:id,dye,is_unstained:unstained,reference:{height:null,area:null,signed:[-.2,-0,1]},emission:{status:'missing'},instrument:{status:'missing'},origin:{sample_id:'control',sample_name:'Control',identity:{kind:'control',sample_id:'control'},owner_acquisition:null},catalog:{source:decoded({source_name:decoded(id),acquisition_time:decoded({wall_ticks:'638713838450000000',kind:'unspecified',carrier:{kind:'nrbf',date_data_hex:'08dd2df5024da080'}}),display_name:decoded('Display'),marker:decoded('Marker'),control_type:decoded(0),note:decoded('Original note')}),is_standard:false,created_at:null}});
const target={specimen_id:'panel'};
const capture=(entries,scope=target)=>({entries,unavailable:[],scope:{...scope,name:'Native panel'},limitations:[]});
const catalog=(entries=[],generation=4)=>({format:'flowforge-user-library',version:4,generation,entries:[],native_entries:entries});
const complete=input=>({entries:[...input.existing,...input.candidates.map(row=>({...row.record,id:row.candidate_id}))],actions:input.candidates.map(row=>({candidate_id:row.candidate_id,kind:row.record.is_unstained?'unstained':'ordinary',outcome:'add'})),unresolved:0,blocked:0});
const pending=(input,index=0)=>({entries:input.existing,actions:[{candidate_id:input.candidates[index].candidate_id,kind:input.candidates[index].record.is_unstained?'unstained':'ordinary',outcome:'needs_decision',matched_id:input.existing[0].id}],next_prompt:{candidate_id:input.candidates[index].candidate_id,kind:input.candidates[index].record.is_unstained?'unstained':'ordinary',existing:input.existing[0],incoming:input.candidates[index].record},unresolved:1,blocked:0});
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return{promise,resolve,reject};};
function setup(options={}){let counter=0;const requests=[],writes=[],saved=[];const scope=options.target??target;const adapter={extract:async()=>capture([entry('Z'),entry('A'),entry('blank','Blank',true)],scope),loadCatalog:async()=>catalog(),preview:async input=>{requests.push(structuredClone(input));return complete(input);},commit:async(generation,entries)=>{writes.push({generation,entries});return catalog(entries,generation+1);},uuid:()=>`candidate-${++counter}`,now:()=> '2026-10-15T18:00:00.000Z',onSaved:value=>saved.push(value),...options};return{controller:new Controller(scope,adapter),adapter,requests,writes,saved};}
const selectAll=controller=>controller.getSnapshot().candidates.forEach(row=>controller.pick(row.candidate_id,true));

test('specimen picker starts unchecked, display sort does not reorder Add, and each candidate keeps stable identity',async()=>{
 const {controller,requests,writes}=setup();await controller.load();assert.deepEqual(controller.getSnapshot().picked,[]);
 assert.deepEqual(nativeAddDisplayRows(controller.getSnapshot().candidates,'ordinary').map(row=>row.record.dye),['A','Z']);
 selectAll(controller);await controller.add();assert.deepEqual(requests[0].candidates.map(row=>row.record.id),['Z','A','blank']);
 assert.deepEqual(requests[0].candidates.map(row=>row.candidate_id),['candidate-1','candidate-2','candidate-3']);assert.equal(requests[0].scope,'specimen');assert.equal(writes[0].generation,4);assert.equal(controller.getSnapshot().phase,'saved');await controller.add();assert.equal(writes.length,1);
});
test('current sample bypasses picker and submits all captured rows automatically',async()=>{
 const {controller,requests,writes}=setup({target:{specimen_id:'panel',sample_id:'control'}});await controller.load();
 assert.equal(requests.length,1);assert.equal(requests[0].scope,'sample');assert.equal(writes.length,1);assert.equal(controller.getSnapshot().phase,'saved');
});
test('empty selection confirmation never fabricates picks or writes',async()=>{
 const {controller,requests,writes}=setup();await controller.load();await controller.add();assert.equal(controller.getSnapshot().emptyConfirmation,true);assert.equal(requests.length,0);
 controller.dismissEmpty();assert.equal(controller.getSnapshot().emptyConfirmation,false);await controller.add();controller.cancel();await controller.add();assert.equal(writes.length,0);
});
test('source and note edits change only allowed metadata, enforce UTF16 limits, and retain signed immutable references',async()=>{
 const original=entry('source'),{controller,requests}=setup({extract:async()=>capture([original,entry('blank','Blank',true)])});await controller.load();
 controller.edit('candidate-1','source_name','😀'.repeat(32));controller.edit('candidate-1','note','n'.repeat(256));
 controller.edit('candidate-1','source_name','😀'.repeat(33));assert.match(controller.getSnapshot().error,/64/);
 controller.edit('candidate-1','note','n'.repeat(257));assert.match(controller.getSnapshot().error,/256/);
 controller.edit('candidate-2','source_name','forbidden');assert.equal(controller.getSnapshot().candidates[1].record.source_name,'blank');
 selectAll(controller);await controller.add();const sent=requests[0].candidates[0].record;assert.equal(sent.source_name,'source');assert.equal(sent.catalog.source.value.source_name.value,'😀'.repeat(32));assert.equal(sent.catalog.source.value.note.value.length,256);assert.deepEqual(sent.reference,original.reference);assert.ok(Object.is(sent.reference.signed[1],-0));assert.equal(original.source_name,'source');
});
test('ordinary and unstained Yes/No apply-to-similar decisions are explicitly replayed to backend, with pinned time and IDs',async()=>{
 const calls=[],{controller,writes}=setup({loadCatalog:async()=>catalog([entry('existing')]),preview:async input=>{calls.push(structuredClone(input));if(input.decisions.length===0)return pending(input,0);if(input.decisions.length===1)return pending(input,2);return {...complete(input),actions:input.candidates.map(row=>({candidate_id:row.candidate_id,kind:row.record.is_unstained?'unstained':'ordinary',outcome:row.record.is_unstained?'skip':'replace'}))};}});
 await controller.load();selectAll(controller);await controller.add();assert.equal(controller.getSnapshot().phase,'prompt');assert.equal(writes.length,0);
 await controller.answer(true,true);assert.equal(controller.getSnapshot().report.next_prompt.kind,'unstained');
 await controller.answer(false,true);assert.equal(writes.length,1);assert.deepEqual(calls[2].decisions,[{candidate_id:'candidate-1',replace:true,apply_to_similar:true},{candidate_id:'candidate-3',replace:false,apply_to_similar:true}]);assert.equal(new Set(calls.map(input=>input.created_at)).size,1);assert.deepEqual(calls[0].candidates,calls[2].candidates);
});
test('blocked or mismatched backend reports cannot reach catalog commit',async()=>{
 for(const preview of [async input=>({...complete(input),blocked:1,actions:[{candidate_id:input.candidates[0].candidate_id,kind:'ordinary',outcome:'unavailable',reason:'Missing native acquisition'}]}),async input=>({...complete(input),actions:[]}),async input=>({...complete(input),actions:[{candidate_id:'foreign',kind:'ordinary',outcome:'add'}]})]){
  const {controller,writes}=setup({preview});await controller.load();selectAll(controller);await controller.add();assert.equal(writes.length,0);assert.notEqual(controller.getSnapshot().phase,'saved');
 }
});
test('cancellation invalidates late extraction/preview and committing cannot race Cancel',async()=>{
 const extracting=deferred(),first=setup({extract:()=>extracting.promise});const load=first.controller.load();first.controller.cancel();extracting.resolve(capture([entry('late')]));await load;assert.equal(first.controller.getSnapshot().closed,true);assert.equal(first.requests.length,0);
 const preview=deferred(),second=setup({preview:()=>preview.promise});await second.controller.load();selectAll(second.controller);const adding=second.controller.add();second.controller.cancel();preview.resolve(complete({existing:[],candidates:[]}));await adding;assert.equal(second.writes.length,0);
 const committing=deferred(),third=setup({commit:()=>committing.promise});await third.controller.load();selectAll(third.controller);const save=third.controller.add();await new Promise(resolve=>setTimeout(resolve,0));assert.equal(third.controller.getSnapshot().phase,'committing');assert.equal(third.controller.cancel(),false);committing.resolve(catalog());await save;assert.equal(third.controller.getSnapshot().phase,'saved');
});
test('CAS failure retains edits but requires fresh catalog and clears stale answers before retry',async()=>{
 const {controller,adapter,requests}=setup({commit:async()=>{throw Error('User library changed in another window; reload before applying');}});await controller.load();controller.edit('candidate-1','note','Retained');selectAll(controller);await controller.add();assert.equal(controller.getSnapshot().reloadRequired,true);
 const firstIDs=controller.getSnapshot().candidates.map(row=>row.candidate_id);await controller.add();assert.equal(requests.length,1);
 adapter.loadCatalog=async()=>catalog([entry('other')],99);await controller.reloadCatalog();assert.equal(controller.getSnapshot().reloadRequired,false);assert.deepEqual(controller.getSnapshot().decisions,[]);assert.notDeepEqual(controller.getSnapshot().candidates.map(row=>row.candidate_id),firstIDs);assert.equal(controller.getSnapshot().candidates[0].record.catalog.source.value.note.value,'Retained');assert.equal(controller.getSnapshot().picked.length,3);
});
test('signed detached payloads and correct scope are enforced before native Add review',async()=>{
 const value=capture([entry('captured')]),{controller,requests,writes}=setup({extract:async()=>value});await controller.load();value.entries[0].reference.signed[0]=999;selectAll(controller);await controller.add();assert.equal(requests[0].candidates[0].record.reference.signed[0],-.2);
 const wrong=setup({extract:async()=>capture([entry('wrong')],{specimen_id:'other'})});await wrong.controller.load();assert.match(wrong.controller.getSnapshot().error,/selected scope/);assert.equal(wrong.writes.length,0);assert.equal(writes.length,1);
});
test('English and Chinese native picker expose restricted editors, one dialog and separate native Add rather than generic ID choices',async()=>{
 const {controller}=setup();await controller.load();const render=locale=>renderToStaticMarkup(createElement(View,{controller,locale,onClose(){}}));
 for(const [locale,texts] of [['en',['Add current references to library','Single stained','Unstained','Source name','Note','Add']],['zh-CN',['将当前参考添加到参考库','单染色','未染色','来源名称','备注','添加']]]){const html=render(locale);for(const text of texts)assert.ok(html.includes(text),text);assert.equal((html.match(/role="dialog"/g)??[]).length,1);assert.match(html,/maxLength="64"/);assert.match(html,/maxLength="256"/);assert.doesNotMatch(html,/Keep both|Stage reviewed native import/);}
 assert.match(nativeAddAcquisition(entry('time')), /^2025-01-\d\d /);
});
test('bridge native Add uses dedicated planner and signed JSON; catalog metadata requires transfer3',async()=>{
 const previous=globalThis.window,calls=[];globalThis.window={__TAURI_INTERNALS__:{invoke:async(command,args)=>{calls.push({command,args});if(args?.command==='validate_native_library_transfer')return JSON.parse(args.payload);return {};}}};
 try{const bridge=await server.ssrLoadModule('/src/bridge.ts');const input={existing:[],candidates:[{candidate_id:'new',record:entry('old')}],scope:'specimen',decisions:[],created_at:'2026-10-15T18:00:00.000Z'};await bridge.previewNativeLibraryAdd(input);assert.equal(calls[0].args.command,'preview_native_library_add');assert.ok(Object.is(JSON.parse(calls[0].args.payload).candidates[0].record.reference.signed[1],-0));calls.length=0;await bridge.commitNativeUserLibrary(2,[entry('catalog')]);assert.equal(JSON.parse(calls[0].args.payload).version,3);}
 finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;}
});

test('only specimen picker initializes known-empty source names; direct control preserves saved names',async()=>{
 const value=entry('source');value.catalog.source.value.source_name=decoded('');
 const specimen=setup({extract:async()=>capture([value])});await specimen.controller.load();assert.equal(specimen.controller.getSnapshot().candidates[0].record.catalog.source.value.source_name.value,'Marker Display');assert.equal(specimen.controller.getSnapshot().candidates[0].record.source_name,'source');
 const scope={specimen_id:'panel',sample_id:'control'},direct=setup({target:scope,extract:async()=>capture([value],scope)});await direct.controller.load();assert.equal(direct.requests[0].candidates[0].record.catalog.source.value.source_name.value,'');
 assert.equal(value.catalog.source.value.source_name.value,'');
});

test('post-save notification failure cannot turn a completed catalog write into a retryable Add',async()=>{
 const {controller,writes}=setup({onSaved(){throw Error('Consumer notification failed');}});await controller.load();selectAll(controller);await controller.add();assert.equal(controller.getSnapshot().phase,'saved');assert.equal(controller.getSnapshot().error,'Consumer notification failed');await controller.add();assert.equal(writes.length,1);
});

test('empty edited source name preserves nonempty archive donor label and pre1970 acquisition floors to saved second',async()=>{
 const {controller,requests}=setup();await controller.load();controller.edit('candidate-1','source_name','');controller.pick('candidate-1',true);await controller.add();assert.equal(requests[0].candidates[0].record.source_name,'Z');assert.equal(requests[0].candidates[0].record.catalog.source.value.source_name.value,'');
 const earlier=entry('time');earlier.catalog.source.value.acquisition_time.value.wall_ticks='621355967999999999';assert.equal(nativeAddAcquisition(earlier),'1969-12-31 23:59:59');
 earlier.catalog.source.value.acquisition_time.value.wall_ticks='621355968009999999';assert.equal(nativeAddAcquisition(earlier),'1970-01-01 00:00:00');
});

test('duplicate prompt identifies acquisition and recorded instrument serial rather than opaque archive IDs',async()=>{
 const existing=entry('opaque-existing-id'),incoming=entry('incoming');incoming.catalog.serial_number=decoded('RECORDED-SERIAL');
 const {controller}=setup({extract:async()=>capture([incoming]),loadCatalog:async()=>catalog([existing]),preview:async input=>pending(input)});await controller.load();selectAll(controller);await controller.add();
 const html=renderToStaticMarkup(createElement(View,{controller,onClose(){}}));assert.match(html,/Instrument serial/);assert.match(html,/RECORDED-SERIAL/);assert.doesNotMatch(html,/>Existing ID/);
 incoming.instrument=decoded({serial_number:decoded('INSTRUMENT-SERIAL')});assert.equal(nativeAddSerial(incoming),'RECORDED-SERIAL');incoming.catalog.serial_number=decoded('');assert.equal(nativeAddSerial(incoming),'');delete incoming.catalog.serial_number;assert.equal(nativeAddSerial(incoming),'INSTRUMENT-SERIAL');
});
