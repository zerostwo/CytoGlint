import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const server=await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});
after(()=>server.close());
const {NativeSourceImportController:Controller,nativeImportRecordKey:key,nativeImportVisibleRecords:visible,existingNativeDyes}=await server.ssrLoadModule('/src/native-source-import.ts');
const {default:Dialog,NativeImportStatusLabel:Status}=await server.ssrLoadModule('/src/NativeSourceImport.tsx');
const {nativeImportDiagnostic}=await server.ssrLoadModule('/src/native-source-import-labels.ts');
const entry=(id='a',unstained=false)=>({id,revision:1,title:`Reference ${id}`,source_name:`Source ${id}`,dye:id,is_unstained:unstained,reference:{height:{spectra:[{values:[1,-0,-.5]}]}},emission:{status:'missing'},instrument:{status:'missing'},origin:{sample_id:'owner',sample_name:'Owner',identity:{kind:'control',sample_id:'control'},owner_acquisition:null}});
const report=(records,status='pass',fingerprint='target-1')=>({target_fingerprint:fingerprint,records:records.map(r=>({id:r.id,revision:r.revision,compatibility:{outcome:status,checks:[{code:'test-backend-check',status,detail:'Independent backend result'}]}}))});
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return{promise,resolve,reject};};
function setup(overrides={}){let n=0;const calls=[],cancelled=[];const adapters={loadCatalog:async()=>({generation:7,native_entries:[entry(),entry('blank',true)]}),evaluate:async records=>report(records),onConfirm:async op=>calls.push(op),onCancel:()=>cancelled.push(true),createId:()=>`instance-${++n}`,...overrides};return{controller:new Controller(adapters),calls,cancelled,adapters};}
const add=(controller,id='a')=>{controller.pick(key(entry(id,id==='blank')),true);controller.add();};

test('ordinary repeated Add creates independent IDs; unstained dedup is per dialog and removable',async()=>{
 const {controller}=setup();await controller.load();add(controller);add(controller);add(controller,'blank');add(controller,'blank');
 assert.deepEqual(controller.getSnapshot().staged.map(r=>r.instance_id),['instance-1','instance-2','instance-3']);
 controller.remove('instance-3');add(controller,'blank');assert.equal(controller.getSnapshot().staged.at(-1).instance_id,'instance-4');
 assert.equal(controller.getSnapshot().catalog.length,2);
});
test('exact signed snapshots survive caller mutation, reload and operation text transport',async()=>{
 const input=entry();const {controller,calls}=setup({loadCatalog:async()=>({generation:1,native_entries:[input]})});
 await controller.load();add(controller);input.reference.height.spectra[0].values[1]=10;
 await controller.load();await controller.confirm();const op=calls[0];
 assert.equal(op.kind,'import_sources');assert.equal(op.target_fingerprint,'target-1');
 const saved=JSON.parse(op.entries[0].record_json);assert.ok(Object.is(saved.reference.height.spectra[0].values[1],-0));
 assert.match(op.entries[0].record_json,/-0\.0/);assert.equal(controller.getSnapshot().closed,true);
});
test('Cancel discards staged additions without calling parent confirmation',async()=>{
 const {controller,calls,cancelled}=setup();await controller.load();add(controller);assert.equal(controller.cancel(),true);
 await controller.confirm();assert.equal(calls.length,0);assert.equal(cancelled.length,1);assert.equal(controller.cancel(),false);
});
test('late catalog completion after Cancel cannot revive the child draft',async()=>{
 const pending=deferred();let evaluated=0;const {controller}=setup({loadCatalog:()=>pending.promise,evaluate:async records=>{evaluated++;return report(records);}});
 const loading=controller.load();controller.cancel();pending.resolve({generation:1,native_entries:[entry()]});await loading;
 assert.equal(evaluated,0);assert.equal(controller.getSnapshot().catalog.length,0);assert.equal(controller.getSnapshot().closed,true);
});
test('newer filters supersede stale async results and invalidated selections',async()=>{
 const pending=[];const {controller}=setup({evaluate:async(records,options)=>{if(!options.exact_gains&&!options.serial_number)return report(records);const d=deferred();pending.push({d,records});return d.promise;}});
 await controller.load();controller.pick(key(entry()),true);
 const old=controller.setOptions({exact_gains:true}),latest=controller.setOptions({serial_number:'new'});
 pending[1].d.resolve(report(pending[1].records,'filtered_out'));await latest;
 pending[0].d.resolve(report(pending[0].records,'pass'));await old;
 assert.equal(controller.getSnapshot().options.serial_number,'new');assert.equal(controller.getSnapshot().report.records[0].compatibility.outcome,'filtered_out');
 assert.deepEqual(controller.getSnapshot().picked,[]);controller.pick(key(entry()),true);controller.add();assert.equal(controller.getSnapshot().staged.length,0);
});
test('existing dye display filter does not remove unstained references or rewrite backend status',async()=>{
 const {controller}=setup();await controller.load();const s=controller.getSnapshot();
 assert.equal(visible(s,'single',[],true,false).length,0);assert.equal(visible(s,'single',['a'],true,false).length,1);
 assert.equal(visible(s,'unstained',[],true,false).length,1);
 const filtered={...s,report:report(s.catalog,'unavailable')};assert.equal(visible(filtered,'single',[],false,false).length,0);assert.equal(visible(filtered,'single',[],false,true).length,1);
});
test('catalog filters are neutral on final recheck while hard checks still block',async()=>{
 const options=[];let rejectHard=false;const {controller,calls}=setup({evaluate:async(records,o)=>{options.push(o);return report(records,rejectHard?'incompatible':'pass');}});
 await controller.load();await controller.setOptions({serial_number:'only-one',exact_gains:true,edition:'research'});add(controller);
 rejectHard=true;await controller.confirm();assert.equal(calls.length,0);assert.equal(controller.getSnapshot().staged.length,1);assert.match(controller.getSnapshot().error,/no longer available/);
 rejectHard=false;await controller.confirm();assert.deepEqual(options.at(-1),{exact_gains:false,edition:'research'});assert.deepEqual(calls[0].options,{exact_gains:false,edition:'research'});
});
test('gain warnings require explicit acknowledgement and additions reset it',async()=>{
 const {controller,calls}=setup({evaluate:async records=>report(records,'confirmation_required')});await controller.load();add(controller);
 await controller.confirm();assert.equal(calls.length,0);assert.match(controller.getSnapshot().error,/Confirm the gain difference/);
 controller.acceptWarning(true);add(controller);assert.equal(controller.getSnapshot().warningAccepted,false);
 controller.acceptWarning(true);await controller.confirm();assert.equal(calls[0].confirm_gain_difference,true);assert.equal(calls[0].entries.length,2);
});
test('cancel during final compatibility check suppresses the parent callback',async()=>{
 const pending=deferred();let checks=0;const {controller,calls}=setup({evaluate:async records=>++checks===1?report(records):pending.promise});await controller.load();add(controller);
 const work=controller.confirm();controller.cancel();pending.resolve(report([entry()]));await work;assert.equal(calls.length,0);
});
test('parent preview errors preserve draft and committing cannot race Cancel',async()=>{
 const pending=deferred();const {controller,cancelled}=setup({onConfirm:()=>pending.promise});await controller.load();add(controller);
 const work=controller.confirm();await new Promise(resolve=>setTimeout(resolve,0));assert.equal(controller.getSnapshot().busy,'committing');assert.equal(controller.cancel(),false);
 pending.reject(new Error('Outer preview rejected'));await work;assert.equal(cancelled.length,0);assert.equal(controller.getSnapshot().closed,false);assert.equal(controller.getSnapshot().staged.length,1);assert.equal(controller.getSnapshot().error,'Outer preview rejected');
});
test('mismatched report records and target changes are rejected without changing pinned target',async()=>{
 const {controller,calls}=setup({evaluate:async records=>report(records)});await controller.load();add(controller);
 controller['adapter'].evaluate=async records=>report(records,'pass','target-2');await controller.confirm();
 assert.equal(calls.length,0);assert.match(controller.getSnapshot().error,/target changed/);assert.equal(controller.getSnapshot().targetFingerprint,'target-1');
 controller['adapter'].evaluate=async()=>report([]);await controller.setOptions({exact_gains:true});assert.equal(controller.getSnapshot().report,null);assert.match(controller.getSnapshot().error,/does not match/);
});
test('effect cleanup invalidates old requests and permits StrictMode setup replay',async()=>{
 const first=deferred();let count=0;const {controller}=setup({loadCatalog:async()=>++count===1?first.promise:{generation:2,native_entries:[entry('new')]}});
 const old=controller.load();controller.dispose();await controller.load();first.resolve({generation:1,native_entries:[entry('old')]});await old;
 assert.equal(controller.getSnapshot().generation,2);assert.equal(controller.getSnapshot().catalog[0].id,'new');
});
test('dialog defaults to English, has one modal, explicit child actions and no fabricated standard filter',()=>{
 const html=renderToStaticMarkup(createElement(Dialog,{existingRows:[],evaluate:async()=>report([]),onConfirm:async()=>{},onCancel(){}}));
 assert.equal((html.match(/role="dialog"/g)??[]).length,1);
 for(const text of ['Import from Library','Single stained','Unstained','Exact gains','Only existing dyes','Add selected','Cancel','Apply in the parent editor'])assert.ok(html.includes(text),text);
 assert.doesNotMatch(html,/Standard only|type="number"/);
 // Native normal-sample constructor leaves both WinForms checkboxes unchecked.
 assert.match(html,/<input type="checkbox"\/>Exact gains/);
 assert.match(html,/<input type="checkbox"\/>Only existing dyes/);
 assert.equal(renderToStaticMarkup(createElement(Status,{status:'confirmation_required'})),'Gain confirmation required');
});
test('new lifecycle errors have Chinese translations and preserve external diagnostics',()=>{
 assert.equal(nativeImportDiagnostic('The target changed. Close and reopen Import from Library','zh-CN'),'目标已改变，请关闭并重新打开“从参考库导入”');
 assert.equal(nativeImportDiagnostic('Outer preview rejected','zh-CN'),'Outer preview rejected');
});

test('bridge sends independent signed archive strings to read-only native import command',async()=>{
 const previous=globalThis.window,calls=[];
 globalThis.window={__TAURI_INTERNALS__:{invoke:async(command,args)=>{calls.push({command,args});return report([]);}}};
 try{
  const {nativeLibraryImportPreflight}=await server.ssrLoadModule('/src/bridge.ts');
  await nativeLibraryImportPreflight('target',[entry()],{serial_number:'',exact_gains:false});
  assert.equal(calls[0].command,'dispatch');assert.equal(calls[0].args.command,'native_library_import_preflight');
  const payload=calls[0].args.payload;assert.equal(payload.sample_id,'target');assert.equal(payload.options.serial_number,'');
  assert.equal(typeof payload.records_json[0],'string');assert.ok(Object.is(JSON.parse(payload.records_json[0]).reference.height.spectra[0].values[1],-0));
 }finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;}
});

test('parent copied editor exposes Import for empty native inventory while retaining independent imported identities',async()=>{
 const {CopiedSpectralSelection}=await server.ssrLoadModule('/src/Compensation.tsx');
 const {nativeCopiedRowKey}=await server.ssrLoadModule('/src/NativeCopiedSourceTable.tsx');
 assert.notEqual(nativeCopiedRowKey({kind:'imported_library',instance_id:'one'}),nativeCopiedRowKey({kind:'imported_library',instance_id:'two'}));
 assert.notEqual(nativeCopiedRowKey({kind:'library',group_id:'one'}),nativeCopiedRowKey({kind:'imported_library',instance_id:'one'}));
 const frozen={detectors:['BL1-H'],paired:false,sources:[],backgrounds:[],selected:{},residual_names:[],residual_matrix:[],calibration:{},native_calibration:{version:5}};
 const palette={revision:1,origin:{kind:'sample',id:'original',name:'Original'},owners:[],dyes:[],active_owner:null,disabled_sources:[],available_sources:[],frozen};
 const html=renderToStaticMarkup(createElement(CopiedSpectralSelection,{palette,sourceTable:{rows:[],order:'native_editor',unavailable_reason:null},onChange(){},onImport(){},onRemove(){}}));
 assert.match(html,/<button type="button" data-native-import-open="true">Import from Library<\/button>/);
 const busy=renderToStaticMarkup(createElement(CopiedSpectralSelection,{palette,sourceTable:{rows:[],order:'native_editor',unavailable_reason:null},busy:true,onChange(){},onImport(){}}));
 assert.match(busy,/data-native-import-open="true" disabled=""/);
});

test('existing dyes include vacant declarations by exact saved Dye identity, never parameter suffix guessing',()=>{
 const frozen={sources:[{name:'Custom parameter-A',role:'dye'},{name:'Other-H',role:'af'}],native_calibration:{accepted_template:{height:{spectra:[{parameter:'Custom parameter-A',dye:'Exact dye identity'},{parameter:'Other-H',dye:'Not ordinary'},{parameter:'Unrelated-H',dye:'Not declared'}]},area:null}}};
 assert.deepEqual(existingNativeDyes(frozen,[{dye:'Still present',is_unstained:false},{dye:'Background owner',is_unstained:true}]),['Still present','Exact dye identity']);
 assert.deepEqual(existingNativeDyes({sources:[],native_calibration:{accepted_template:{height:{spectra:[null,{parameter:3,dye:'bad'}]}}}},[]),[]);
});

test('backend authority and preparation failures translate while encoded reports stay concise in both languages',()=>{
 assert.match(nativeImportDiagnostic('Native library import unavailable: acquisition import context was not captured','zh-CN'),/未保存采集/);
 assert.match(nativeImportDiagnostic('Native library import preparation unavailable: unknown or invalid source gain','zh-CN'),/导入准备不可用：未知或无效：source gain/);
 assert.match(nativeImportDiagnostic('Native import authority disagrees with acquisition source binding','zh-CN'),/采集来源绑定不一致/);
 assert.match(nativeImportDiagnostic('Native source import requires a bounded nonempty batch','zh-CN'),/批量限制/);
 const encoded='Native source import compatibility rejected: '+JSON.stringify({checks:[{status:'pass',detail:'irrelevant'},{status:'unavailable',detail:'Unknown instrument type'}],candidate_channels:{private:'metadata'}});
 assert.equal(nativeImportDiagnostic(encoded,'en'),'Native source import compatibility rejected: Unknown instrument type');
 assert.equal(nativeImportDiagnostic(encoded,'zh-CN'),'原生来源导入兼容性检查未通过: 仪器类型未知');
 assert.equal(nativeImportDiagnostic('Native source import compatibility rejected: {broken','en'),'Native source import compatibility rejected');
});
