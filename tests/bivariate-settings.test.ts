import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PlotGridDisplay,plotGridSettings,BiVariateSettingsWriter,DEFAULT_BIVARIATE_SETTINGS as defaults,BIVARIATE_PROFILE_KEY,validBiVariateSettings,readBiVariateProfile,writeBiVariateProfile,closingBiVariateSettings} from '../src/bivariate-settings.ts';
const deferred=()=>{let resolve!:(value:any)=>void,reject!:(error:Error)=>void;const promise=new Promise<any>((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
test('settings validate all nine fields without coercion and enforce explicit preview/zoom bounds',()=>{
 assert.equal(validBiVariateSettings(defaults),true);
 for(const patch of [{zoom:.19},{zoom:1.01},{zoom:NaN},{max_events:-1},{max_events:100000001},{max_events:1.5},{quick:1},{layout:'grid'},{plot_type:'heatmap'},{matrix:[[1]]},{gate_id:'g1'}])assert.equal(validBiVariateSettings({...defaults,...patch}),false);
 for(const patch of [{zoom:.2},{zoom:1},{max_events:0},{max_events:50000},{max_events:3000000},{max_events:100000000}])assert.equal(validBiVariateSettings({...defaults,...patch}),true);
});
test('profile v1 round-trips exactly and rejects invalid or future versions',()=>{
 let raw='';const storage={getItem:(key:string)=>{assert.equal(key,BIVARIATE_PROFILE_KEY);return raw;},setItem:(key:string,value:string)=>{assert.equal(key,BIVARIATE_PROFILE_KEY);raw=value;}};
 assert.deepEqual(readBiVariateProfile(storage),{settings:undefined,unavailable:false});
 assert.equal(writeBiVariateProfile(storage,{...defaults,zoom:.73,layout:'anchor'}),true);
 assert.deepEqual(readBiVariateProfile(storage).settings,{...defaults,zoom:.73,layout:'anchor'});
 for(const value of [{version:2,settings:defaults},{version:1,settings:{...defaults,zoom:4}}]){raw=JSON.stringify(value);assert.equal(readBiVariateProfile(storage).settings,undefined);}
});
test('unavailable or corrupt profile storage falls back without throwing',()=>{
 assert.deepEqual(readBiVariateProfile({getItem(){throw Error('denied');}}),{settings:undefined,unavailable:true});
 assert.deepEqual(readBiVariateProfile({getItem(){return 'broken JSON';}}),{settings:undefined,unavailable:true});
 assert.equal(writeBiVariateProfile({setItem(){throw Error('quota');}},defaults),false);
});
test('ordinary last sample restores opening Hide AF only; spectral retains current setting',()=>{
 const edited={...defaults,hide_af:false,is_height:false,quick:true,zoom:.75};
 assert.deepEqual(closingBiVariateSettings(edited,false,true),{...edited,hide_af:true});
 assert.deepEqual(closingBiVariateSettings(edited,true,true),edited);
 assert.equal(edited.hide_af,false);
});
test('slow writes cannot overtake newer edits and pending updates coalesce to latest',async()=>{
 const first=deferred(),calls:any[]=[];
 const writer=new BiVariateSettingsWriter(async value=>{calls.push(value);if(calls.length===1)await first.promise;return value;},()=>assert.fail('unexpected failure'),()=>{});
 writer.push({...defaults,zoom:.3});writer.push({...defaults,zoom:.4});writer.push({...defaults,zoom:.9,quick:true});
 assert.equal(calls.length,1);
 first.resolve(null);assert.equal(await writer.flush(),true);
 assert.deepEqual(calls.map(value=>value.zoom),[.3,.9]);assert.equal(calls[1].quick,true);
});
test('failed writes retain latest complete settings until explicit retry and never spin',async()=>{
 const first=deferred(),calls:any[]=[],errors:any[]=[];
 const writer=new BiVariateSettingsWriter(async value=>{calls.push(value);if(calls.length===1)await first.promise;return value;},error=>errors.push(error),()=>{});
 writer.push({...defaults,zoom:.3});writer.push({...defaults,zoom:.8});first.reject(Error('transport'));
 await new Promise(resolve=>setTimeout(resolve,0));assert.equal(calls.length,1);assert.equal(errors.length,1);
 writer.push({...defaults,zoom:.95});assert.equal(calls.length,1);
 assert.equal(await writer.flush(),true);assert.deepEqual(calls.map(value=>value.zoom),[.3,.95]);
});
test('persistent save failure makes flush fail while a later retry succeeds without scientific calls',async()=>{
 let fail=true,calls=0;const writer=new BiVariateSettingsWriter(async value=>{calls++;if(fail)throw Error('offline');return value;},()=>{},()=>{});
 writer.push(defaults);assert.equal(await writer.flush(),false);const before=calls;
 fail=false;assert.equal(await writer.flush(),true);assert.equal(calls,before+1);
});

test('a queued microtask edit at drain completion is written and flush waits for it',async()=>{
 const calls:any[]=[];let scheduled=false;
 const writer=new BiVariateSettingsWriter(async value=>{calls.push(value);return value;},()=>assert.fail('unexpected'),()=>{if(!scheduled){scheduled=true;queueMicrotask(()=>writer.push({...defaults,zoom:.88}));}});
 writer.push({...defaults,zoom:.22});assert.equal(await writer.flush(),true);
 assert.deepEqual(calls.map(value=>value.zoom),[.22,.88]);
});
test('a reentrant saved callback edit cannot be lost or overwrite newer settings',async()=>{
 const calls:any[]=[];let again=true;
 const writer=new BiVariateSettingsWriter(async value=>{calls.push(value);return value;},()=>assert.fail('unexpected'),()=>{if(again){again=false;writer.push({...defaults,zoom:.63});}});
 writer.push(defaults);assert.equal(await writer.flush(),true);assert.deepEqual(calls.map(value=>value.zoom),[.5,.63]);
});

test('optional contour level retains legacy profile defaults and validates only supported numeric intervals',()=>{
 assert.equal(Object.keys(defaults).length,9);
 for(const level of [2,5,10] as const){const settings={...defaults,plot_type:'contour' as const,contour_percent:level};assert.equal(validBiVariateSettings(settings),true);let raw='';const storage={setItem:(_key:string,value:string)=>{raw=value;},getItem:()=>raw};assert.equal(writeBiVariateProfile(storage,settings),true);assert.deepEqual(readBiVariateProfile(storage).settings,settings);}
 assert.equal(validBiVariateSettings({...defaults,plot_type:'contour'}),true);
 for(const contour_percent of [0,1,3,20,NaN,'5',null,undefined])assert.equal(validBiVariateSettings({...defaults,contour_percent}),false);
 const {zoom,...missing}=defaults;assert.equal(validBiVariateSettings({...missing,contour_percent:5}),false);
});

test('plot-grid display settings are isolated from matrix preferences and editor affordances',()=>{
 const values=new Map<string,string>();
 const storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>values.set(key,value)};
 const editing={...defaults,layout:'anchor' as const,quick:true,show_matrix:true,zoom:.78};
 assert.equal(writeBiVariateProfile(storage,editing),true);
 const display=plotGridSettings({...editing,zoom:.33});
 assert.deepEqual(display,{...editing,layout:'all',quick:false,show_matrix:false,zoom:.33});
 assert.equal(writeBiVariateProfile(storage,display,'plots'),true);
 assert.deepEqual(readBiVariateProfile(storage).settings,editing);
 assert.deepEqual(readBiVariateProfile(storage,'plots').settings,display);
 assert.equal(plotGridSettings().show_matrix,false);
});

test('plot grid writes partial display preferences immediately without replacing a newer view on close',()=>{
 const values=new Map<string,string>();
 const storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>values.set(key,value)};
 writeBiVariateProfile(storage,{...defaults,quick:true,layout:'anchor'});
 const a=new PlotGridDisplay(storage,'tab.plots'),b=new PlotGridDisplay(storage,'tab.plots');
 assert.equal(a.read().settings.zoom,.45);
 assert.ok(a.save());
 assert.equal(values.size,1);
 assert.ok(a.save({plot_type:'contour',contour_percent:5,grid:true}));
 assert.ok(b.save({zoom:.61}));
 assert.equal(a.read().settings.zoom,.61);
 assert.ok(a.save({contour_percent:2}));
 assert.ok(b.save());
 assert.deepEqual(b.read(),{settings:{...plotGridSettings(),plot_type:'contour',contour_percent:2,zoom:.61},grid:true,unavailable:false});
 assert.ok(a.save({grid:undefined}));
 assert.equal(b.read().grid,undefined);
 assert.ok(!Object.hasOwn(JSON.parse(values.get('tab.plots.display')!),'grid'));
 assert.deepEqual(readBiVariateProfile(storage).settings,{...defaults,quick:true,layout:'anchor'});
 assert.equal(new PlotGridDisplay(storage,'other.plots').read().settings.plot_type,'density');
});

test('legacy settings keep appearance, blocked writes can retry, newer profile formats are untouched',()=>{
 let raw=JSON.stringify({version:1,settings:{...defaults,layout:'anchor',zoom:.65}});
 let blocked=true;
 const storage={getItem:()=>raw,setItem:(_:string,s:string)=>{if(blocked)throw Error('quota');raw=s;}};
 const view=new PlotGridDisplay(storage,'sample.plots');
 assert.deepEqual(view.read(),{settings:plotGridSettings({...defaults,zoom:.65}),unavailable:false});
 assert.equal(view.save({zoom:.71}),false);
 assert.equal(view.save({zoom:.73,live:false}),false);
 blocked=false;
 assert.ok(view.save());
 assert.deepEqual(view.read().settings,{...plotGridSettings(),zoom:.73,live:false});
 const future=JSON.stringify({version:2,settings:defaults});
 raw=future;
 assert.equal(view.save({zoom:.29}),false);
 assert.equal(raw,future);
 assert.equal(view.read().unavailable,true);
});
