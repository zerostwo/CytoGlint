import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const server=await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});
after(()=>server.close());
const {LiveNativeLibraryCapture:Controller,liveNativeLibraryOptions,liveNativeCaptureDiagnostic}=await server.ssrLoadModule('/src/live-native-library-capture.ts');
const {LiveNativeLibraryCaptureView:View}=await server.ssrLoadModule('/src/LiveNativeLibraryCapture.tsx');
const entry=id=>({id,revision:1,title:`Reference ${id}`,source_name:'Current source',dye:'Dye',is_unstained:false,reference:{height:null,area:null,negative_zero:-0},emission:{status:'missing'},instrument:{status:'missing'},origin:{sample_id:'control',sample_name:'Control',identity:{kind:'control',sample_id:'control'},owner_acquisition:null}});
const target={specimen_id:'native',sample_id:'control'};
const report=(scope=target,id='a')=>({entries:[entry(id)],unavailable:[{source_key:'library:missing',reason:'Missing origin calibration'}],scope:{...scope,name:'Current control'},limitations:['Uses accepted references only']});
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return {resolve,reject,promise};};
const workspace={active_id:'control',samples:[{id:'control',name:'Control',spectral_control:{specimen_id:'native'}},{id:'member',name:'Member'},{id:'outside',name:'Outside'}],spectral_specimens:[{id:'native',config:{name:'Native panel',native_projection:{},members:[{sample_id:'member'}]}},{id:'generic',config:{name:'Generic',members:[]}}]};

test('picker exposes native specimens and actual control/member identities without claiming eligibility',()=>{
 assert.deepEqual(liveNativeLibraryOptions(workspace),[{target:{specimen_id:'native'},name:'Native panel',controls:[{id:'control',name:'Control'},{id:'member',name:'Member'}]}]);
 assert.deepEqual(liveNativeLibraryOptions(),[]);
});
test('explicit preparation is read-only, isolated, signed and requires selection before review',async()=>{
 const calls=[],input=report(),controller=new Controller(async t=>{calls.push(t);return input;});
 controller.select(target);assert.equal(calls.length,0);assert.deepEqual(controller.selected(),[]);
 await controller.prepare();assert.deepEqual(calls,[target]);assert.deepEqual(controller.selected(),[]);
 controller.pick('unknown',true);assert.deepEqual(controller.selected(),[]);controller.pick('a',true);controller.pick('a',true);
 const selected=controller.selected();assert.equal(selected.length,1);assert.ok(Object.is(selected[0].reference.negative_zero,-0));
 input.entries[0].title='External mutation';selected[0].title='Review mutation';
 assert.equal(controller.getSnapshot().report.entries[0].title,'Reference a');assert.equal(controller.selected()[0].title,'Reference a');
});
test('target change immediately clears report and picks; stale success and failure cannot replace latest target',async()=>{
 const old=deferred(),latest=deferred();let count=0;
 const controller=new Controller(async()=>++count===1?report():count===2?old.promise:latest.promise);
 controller.select(target);await controller.prepare();controller.pick('a',true);
 const older=controller.prepare();controller.select({specimen_id:'other'});
 assert.equal(controller.getSnapshot().report,null);assert.deepEqual(controller.getSnapshot().picked,[]);assert.equal(controller.getSnapshot().busy,false);
 const newer=controller.prepare();latest.resolve(report({specimen_id:'other'},'b'));await newer;
 old.reject(Error('Obsolete failure'));await older;assert.equal(controller.getSnapshot().report.entries[0].id,'b');assert.equal(controller.getSnapshot().error,'');
 const pending=deferred(),c=new Controller(()=>pending.promise);c.select(target);const loading=c.prepare();c.reset();pending.resolve(report());await loading;
 assert.equal(c.getSnapshot().report,null);assert.equal(c.getSnapshot().target,null);
});
test('scope mismatch, malformed report and duplicate IDs fail closed without stale picks',async()=>{
 for(const invalid of [report({specimen_id:'wrong'}),report({specimen_id:'native'}),{...report(),entries:[entry('a'),entry('a')]},{...report(),unavailable:[{sample_id:'obsolete',reason:'Bad contract'}]}]){
  const controller=new Controller(async()=>invalid);controller.select(target);await controller.prepare();
  assert.equal(controller.getSnapshot().report,null);assert.deepEqual(controller.selected(),[]);assert.ok(controller.getSnapshot().error);
 }
});
test('failed refresh clears prior candidates; disposal suppresses replies and supports effect replay',async()=>{
 let count=0;const pending=deferred(),controller=new Controller(async()=>++count===1?report():count===2?Promise.reject(Error('Preparation failed')):pending.promise);
 controller.select(target);await controller.prepare();controller.pick('a',true);await controller.prepare();
 assert.equal(controller.getSnapshot().report,null);assert.equal(controller.getSnapshot().error,'Preparation failed');assert.deepEqual(controller.selected(),[]);
 const work=controller.prepare();controller.dispose();controller.select({specimen_id:'native'});pending.resolve(report());await work;assert.equal(controller.getSnapshot().report,null);
});
test('English and Chinese show current-control semantics, scope, unavailable reasons and explicit staged save workflow',async()=>{
 const controller=new Controller(async()=>report());controller.select(target);await controller.prepare();
 const render=locale=>renderToStaticMarkup(createElement(View,{controller,workspace,locale,onReview(){}}));
 for(const [locale,phrases] of [['en',['Current native control references','Native specimen','Capture scope','Prepare current references','Prepared scope','own acquisition frame','recorded origin gain','Apply native archive','Unavailable sources','Preparation limitations']],['zh-CN',['当前原生对照参考','原生标本','捕获范围','准备当前参考','已准备范围','自身采集坐标','原始增益','应用原生归档','不可用来源','准备限制']]]){
  const html=render(locale);for(const phrase of phrases)assert.ok(html.includes(phrase),phrase);
  assert.match(html,/library:missing/);assert.match(html,/Missing origin calibration/);assert.match(html,/data-live-library-report-sample="control"/);
  assert.match(html,/data-live-library-review="true" disabled=""/);
 }
 controller.pick('a',true);assert.doesNotMatch(render('en'),/data-live-library-review="true" disabled=""/);
 assert.equal(liveNativeCaptureDiagnostic('Prepared references do not match the selected scope','zh-CN'),'准备的参考与所选范围不一致');
 assert.equal(liveNativeCaptureDiagnostic('Unknown backend evidence','zh-CN'),'Unknown backend evidence');
});
test('bridge dispatches only the read-only extraction command and exact selected scope',async()=>{
 const previous=globalThis.window,calls=[];globalThis.window={__TAURI_INTERNALS__:{invoke:async(command,args)=>{calls.push({command,args});return report();}}};
 try{const {liveNativeLibraryCandidates}=await server.ssrLoadModule('/src/bridge.ts');await liveNativeLibraryCandidates(target);assert.deepEqual(calls,[{command:'dispatch',args:{command:'native_add_to_library_candidates',payload:target}}]);}
 finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;}
});
test('native catalog validation uses specimen-aware transfer version while legacy sample records keep version 1',async()=>{
 const previous=globalThis.window,calls=[];
 globalThis.window={__TAURI_INTERNALS__:{invoke:async(command,args)=>{calls.push({command,args});if(command==='dispatch')return JSON.parse(args.payload);return {generation:8};}}};
 try{
  const {commitNativeUserLibrary}=await server.ssrLoadModule('/src/bridge.ts');
  for(const specimen of [false,true]){
   calls.length=0;const value=entry('snapshot');if(specimen){delete value.origin.sample_id;delete value.origin.sample_name;value.origin.specimen={specimen_id:'native',name:'Native panel'};}
   await commitNativeUserLibrary(7,[value]);
   assert.equal(calls.length,2);const transfer=JSON.parse(calls[0].args.payload);assert.equal(transfer.version,specimen?2:1);
   assert.equal(calls[1].command,'commit_native_user_library');assert.equal(calls[1].args.expected,7);assert.ok(Object.is(JSON.parse(calls[1].args.entries)[0].reference.negative_zero,-0));
   if(specimen)assert.equal('sample_id' in transfer.entries[0].origin,false);
  }
 }finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;}
});
test('specimen-origin prepared references display the specimen provenance without an invented donor',async()=>{
 const prepared=report({specimen_id:'native'});prepared.entries[0].origin={specimen:{specimen_id:'native',name:'Native provenance'},identity:{kind:'library',group_id:'saved'},owner_acquisition:null};
 const controller=new Controller(async()=>prepared);controller.select({specimen_id:'native'});await controller.prepare();
 const html=renderToStaticMarkup(createElement(View,{controller,workspace,onReview(){}}));assert.match(html,/Native provenance · Current source/);assert.doesNotMatch(html,/Control · Current source/);
});
test('current-reference eligibility diagnostics and preparation limits translate without hiding unknown evidence',()=>{
 for(const message of [
  'Native Add to Library requires acquired control data',
  'Native Add to Library requires control update or validation first',
  'Native Add to Library is unavailable for third-party data',
  'Native library original-gain restoration requires non-null original gains',
  'Native library preparation requires known source QC coefficients',
  'Gain-map equality uses retained keys and values; original dictionary iteration order is unavailable.',
  'Preparation is read-only. Original-gain restoration affects the candidate snapshot, not the live specimen or library setup.',
 ]){assert.equal(liveNativeCaptureDiagnostic(message,'en'),message);assert.notEqual(liveNativeCaptureDiagnostic(message,'zh-CN'),message);}
 assert.equal(liveNativeCaptureDiagnostic('External payload detail: abc','zh-CN'),'External payload detail: abc');
});
