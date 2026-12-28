import assert from 'node:assert/strict';
import {test,after} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const server=await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});after(()=>server.close());
const {nativeLibraryEntry,nativeLibrarySampleTarget,nativeLibraryEntryAllowed,nativeLibraryEntryText}=await server.ssrLoadModule('/src/native-library-entry.ts');
const {default:Tree}=await server.ssrLoadModule('/src/ExperimentTree.tsx');
const {LiveNativeLibraryCaptureView:Capture}=await server.ssrLoadModule('/src/LiveNativeLibraryCapture.tsx');
const {LiveNativeLibraryCapture:CaptureController}=await server.ssrLoadModule('/src/live-native-library-capture.ts');
const {default:Dialog}=await server.ssrLoadModule('/src/NativeSourceDialog.tsx');
const specimen={specimen_id:'group'},control={specimen_id:'group',sample_id:'control'};
const config={name:'Native group',detectors:[],sources:[],members:[],solver:{method:'ls'}};
const sample=id=>({id,name:id,events:100,gates:[],plots:[],original_channels:[],compensation_state:null});
const fixture=()=>({samples:[sample('control'),sample('outside')],active_id:'outside',spectral_specimens:[{id:'group',config}],experiment_hierarchy:{name:'Study',nodes:[{id:'node',name:'Control specimen',kind:'specimen',parent_id:null,sample_ids:['control'],control:{kind:'spectral',specimen_id:'group'}},{id:'other',name:'Other',kind:'specimen',parent_id:null,sample_ids:['outside']}]},native_library_add:{specimens:{group:{visible:true,enabled:true,target:specimen}},samples:{control:{visible:true,enabled:true,target:control},outside:{visible:true,enabled:false,target:{sample_id:'outside'},reason:'Native control setup is unavailable'}}}});
const common={busy:false,error:'',onRun:async()=>false,onSample(){},onPlot(){},onCreate(){},onGate(){},onFromGate(){},onLogicalGate(){},onModel(){},onNativeAddToLibrary(){}};
const render=(component,props)=>renderToStaticMarkup(createElement(component,props));
test('entry lookup keeps exact source scope independent of active sample',()=>{
 const workspace=fixture();assert.equal(nativeLibraryEntryAllowed(workspace,specimen),true);assert.equal(nativeLibraryEntryAllowed(workspace,control),true);
 assert.deepEqual(nativeLibrarySampleTarget(workspace,'control'),control);assert.equal(nativeLibraryEntryAllowed(workspace,{sample_id:'control'}),false);
 assert.equal(nativeLibraryEntryAllowed(workspace,{specimen_id:'other',sample_id:'control'}),false);
 assert.equal(nativeLibraryEntryAllowed(workspace,{sample_id:'outside'}),false);
});
test('missing inventory, deleted sources and mismatched projected target never enable an action',()=>{
 const workspace=fixture();delete workspace.native_library_add;assert.equal(nativeLibraryEntry(workspace,control),null);
 const removed=fixture();removed.samples=removed.samples.filter(sample=>sample.id!=='control');assert.equal(nativeLibrarySampleTarget(removed,'control'),null);
 const stale=fixture();stale.spectral_specimens=[];assert.equal(nativeLibraryEntry(stale,specimen),null);assert.equal(nativeLibraryEntry(stale,control),null);
 const wrong=fixture();wrong.native_library_add.samples.control.target={...control,sample_id:'outside'};assert.equal(nativeLibraryEntry(wrong,control),null);assert.equal(nativeLibrarySampleTarget(wrong,'control'),null);
});
test('native tree shows independently scoped sample and specimen actions, hides invisible and preserves disabled reasons',()=>{
 const workspace=fixture();let html=render(Tree,{...common,workspace});
 assert.match(html,/data-native-library-entry="specimen:group"[^>]*aria-label="Add Control specimen to Reference Spectra Library"/);
 assert.match(html,/data-native-library-entry="sample:control"[^>]*aria-label="Add control to Reference Spectra Library"/);
 assert.match(html,/data-native-library-entry="sample:outside" disabled="" title="Native control setup is unavailable"/);
 workspace.native_library_add.samples.control.visible=false;html=render(Tree,{...common,workspace});assert.doesNotMatch(html,/data-native-library-entry="sample:control"/);
 html=render(Tree,{...common,workspace:fixture(),busy:true});assert.match(html,/data-native-library-entry="sample:control" disabled=""/);
});
test('reference panel defaults to plot and exposes backend-gated Add without nesting dialogs',()=>{
 const workspace=fixture(),props={id:'group',config,scope:{kind:'control',sample_id:'control'},workspace,busy:false,onClose(){},onPreview:async()=>{},onApply:async()=>true};
 let html=render(Dialog,props);assert.match(html,/id="native-panel-tab-plot" aria-controls="native-panel-plot" data-native-reference-navigation="true" aria-selected="true"/);
 assert.match(html,/data-native-library-panel-add="true">Add to Library/);assert.equal((html.match(/role="dialog"/g)??[]).length,1);
 workspace.native_library_add.samples.control.enabled=false;workspace.native_library_add.samples.control.reason='Pending validation';html=render(Dialog,props);assert.match(html,/data-native-library-panel-add="true" disabled="" title="Pending validation"/);
 workspace.native_library_add.samples.control.visible=false;html=render(Dialog,props);assert.doesNotMatch(html,/data-native-library-panel-add/);
});
test('English default and Chinese action labels match source route semantics',()=>{
 assert.equal(nativeLibraryEntryText('en-US').tree,'Add to Reference Spectra Library');assert.equal(nativeLibraryEntryText('en-US').panel,'Add to Library');assert.equal(nativeLibraryEntryText('zh-CN').tree,'添加到参考光谱库');assert.equal(nativeLibraryEntryText('zh-CN').panel,'添加到参考库');
});

test('archive native Add shortcut honors the same authoritative visibility and availability as tree and panel',()=>{
 const controller=new CaptureController(async()=>{});controller.select(control);const workspace=fixture();const props={controller,workspace,onReview(){},onNativeAdd(){}};
 let html=render(Capture,props);assert.match(html,/data-native-add-open="true">Add current references/);
 workspace.native_library_add.samples.control.enabled=false;html=render(Capture,props);assert.match(html,/data-native-add-open="true" disabled=""/);
 workspace.native_library_add.samples.control.enabled=true;workspace.native_library_add.samples.control.visible=false;html=render(Capture,props);assert.match(html,/data-native-add-open="true" disabled=""/);
 delete workspace.native_library_add;html=render(Capture,props);assert.match(html,/data-native-add-open="true" disabled=""/);
});
