import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const server=await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});
after(()=>server.close());
const {default:NativeUserLibrary,NativeLibraryInspector,NativeLibraryReviewStatus}=await server.ssrLoadModule('/src/NativeUserLibrary.tsx');
const {default:UserLibrary}=await server.ssrLoadModule('/src/UserLibrary.tsx');
const {translateDiagnostic}=await server.ssrLoadModule('/src/i18n-core.ts');
const {nativeArchiveJson}=await server.ssrLoadModule('/src/native-archive-json.ts');
const render=component=>renderToStaticMarkup(component);
const pulse=(parameter,values,background)=>({channels:['FL1','FL2'],channel_parameters:[`FL1-${parameter}`,`FL2-${parameter}`],spectra:[{dye:'X',parameter:`X-${parameter}`,unstained_owner:null,values}],backgrounds:[{name:'Cells',parameter:`BG-${parameter}`,unstained_owner:'saved-owner',values:background}]});
const entry={id:'signed',revision:1,title:'Signed reference',dye:'X',source_name:'Saved source',is_unstained:false,reference:{height:pulse('H',[-.25,2],[-3,4]),area:pulse('A',[1.5,-2],[5,-6]),calibration:{channel_gains:{status:'decoded',value:{FL1:100}}},height_qc:{status:'decoded',value:{FL1:2}},area_qc:{status:'decoded',value:{FL1:7}}},emission:{status:'missing'},instrument:{status:'null'},origin:{sample_id:'a',sample_name:'A',identity:{kind:'control',sample_id:'b'},owner_acquisition:null}};
test('native review renders readable English status labels instead of transport enums',()=>{
 for(const [status,label] of Object.entries({new:'New entry',exact_duplicate:'Exact duplicate',id_conflict:'Identity conflict'}))assert.equal(render(createElement(NativeLibraryReviewStatus,{status})),label);
});
test('native inspector retains signed H/A, backgrounds and the complete saved payload without mutating it',()=>{
 const before=structuredClone(entry),html=render(createElement(NativeLibraryInspector,{entry}));
 for(const value of [-.25,2,-3,4,1.5,-2,5,-6])assert.ok(html.includes(`>${value}</td>`),String(value));
 for(const text of ['Height','Area','Background','saved-owner','FL1-H','FL2-A','height_qc','area_qc','channel_gains','missing','null'])assert.ok(html.includes(text),text);
 assert.doesNotMatch(html,/type="number"|spinbutton|[%]/);assert.deepEqual(entry,before);
});
test('background-only and unavailable saved vectors remain inspectable without fabricating zero spectra',()=>{
 const background=structuredClone(entry);background.reference.height.spectra=[];background.reference.area=null;background.reference.height.backgrounds[0].values=null;
 const html=render(createElement(NativeLibraryInspector,{entry:background}));
 assert.match(html,/Saved vector is null/);assert.match(html,/Complete saved payload and provenance/);assert.doesNotMatch(html,/>0<\/td>/);
});
test('a single-channel signed reference still draws a visible data point',()=>{
 const single=structuredClone(entry);single.reference.area=null;single.reference.height.backgrounds=[];single.reference.height.spectra[0].values=[-.25];single.reference.height.channel_parameters=['FL1-H'];single.reference.height.channels=['FL1'];
 const html=render(createElement(NativeLibraryInspector,{entry:single}));assert.match(html,/<circle cx="10" cy="68" r="2"><\/circle>/);assert.match(html,/>-0.25<\/td>/);
});
test('native dialog defaults English and clearly describes archive-only semantics',()=>{
 const html=render(createElement(NativeUserLibrary,{onClose(){}}));
 assert.equal((html.match(/role="dialog"/g)??[]).length,1);
 assert.match(html,/Saved native references/);assert.match(html,/does not apply references to samples or establish instrument compatibility/);
 assert.match(html,/Apply native archive/);assert.match(html,/not capture from current gates/);
 assert.doesNotMatch(html,/Copy selected into project|Replace from selected catalog/);
});
test('generic dialog native entry starts unavailable while the catalog is loading',()=>{
 const html=render(createElement(UserLibrary,{workspace:{spectral_library:[]},onClose(){},onRun:async()=>true}));
 assert.match(html,/<button class="button" disabled="">Saved native references<\/button>/);
 assert.equal((html.match(/role="dialog"/g)??[]).length,1);
});
test('native archive diagnostics translate while preserving field names and error details',()=>{
 assert.equal(translateDiagnostic('Unsupported native reference library format','zh-CN'),'不支持的原生参考库格式');
 assert.equal(translateDiagnostic('Unknown native library archive field: future_signed_values','zh-CN'),'未知的原生库归档字段：future_signed_values');
 assert.equal(translateDiagnostic('Invalid native library transfer: invalid JSON at byte 7','zh-CN'),'原生库传输文件无效：invalid JSON at byte 7');
 assert.equal(translateDiagnostic('Native library calibration metadata is invalid','en-US'),'Native library calibration metadata is invalid');
});
test('native archive serialization preserves nested negative zero without confusing keys or strings',()=>{
 const value={'quoted"key':[-0,0,1e-300,{negative:-0}],text:'-0, "value"',missing:{status:'missing'},empty:null};
 const serialized=nativeArchiveJson(value),decoded=JSON.parse(serialized);
 assert.match(serialized,/-0\.0/);assert.ok(Object.is(decoded['quoted"key'][0],-0));assert.ok(Object.is(decoded['quoted"key'][3].negative,-0));assert.ok(Object.is(decoded['quoted"key'][1],0));assert.equal(decoded.text,value.text);
 assert.notEqual(nativeArchiveJson({value:-0}),nativeArchiveJson({value:0}));assert.equal(nativeArchiveJson([{},{}]),'[{},{}]');
 const cyclic={};cyclic.self=cyclic;
 for(const bad of [NaN,Infinity,-Infinity,undefined,1n,new Date(),cyclic,[undefined],{v:undefined}])assert.throws(()=>nativeArchiveJson(bad));
});
test('native inspector renders negative zero as signed and retains it in full saved payload',()=>{
 const zero=structuredClone(entry);zero.reference.height.spectra[0].values[0]=-0;
 const html=render(createElement(NativeLibraryInspector,{entry:zero}));assert.match(html,/>-0<\/td>/);assert.match(html,/-0\.0/);
});
