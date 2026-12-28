import assert from 'node:assert/strict';
import {test} from 'node:test';
import {biVariateGateId,biVariateGateName,plotGridDuplicateGates,plotGridGateId,editedBiVariateAxisView,validBiVariateAxisView,refreshBiVariateViewports,biVariateAutoScaleAxes,validateBiVariateAutoScaleResult,biVariateInitializationAxes,resolvedBiVariateAxes,mergeResolvedBiVariateAxes,refreshBiVariateViewportsWithAxes,biVariateBelowZeroPlan,validateBiVariateBelowZeroResult} from '../src/bivariate-compensation.ts';
import {gridGateToken,readGridGate} from '../src/bivariate-grid.ts';
import type {BiVariatePreviewRequest,BiVariatePreview,BiVariateAutoScaleRequest,BiVariateAutoScaleResult,BiVariateBelowZeroRequest} from '../src/bivariate-compensation.ts';
const gates=[{id:'old',name:'Cells'},{id:'blocked',name:'Unavailable',available:false}];
test('sample switch carries exact gate names including explicit All, without following IDs or unavailable gates',()=>{
 assert.equal(biVariateGateId([{id:'new',name:'Cells'}],biVariateGateName(gates,'old')),'new');
 for(const name of [null,'Missing','Unavailable'])assert.equal(biVariateGateId(gates,name),null);
 assert.equal(biVariateGateName(gates,'missing'),null);
});
test('plot-only grids restore the exact saved duplicate and explicit All before carry by name',()=>{
  const local=[{id:'g1',name:'Cells'},{id:'g2',name:'Cells'},{id:'g3',name:'Unique'}];
  const saved=readGridGate(JSON.stringify({gate:gridGateToken(local[1])}),local);
  assert.equal(saved,'g2');
  assert.equal(plotGridGateId(local,saved,'Unique'),'g2');
  assert.equal(plotGridGateId([...local].reverse(),saved,null),'g2');
  assert.equal(plotGridGateId(local,null,'Unique'),null);
  assert.equal(plotGridGateId(local,'missing','Unique'),null);
  assert.equal(plotGridGateId(local,undefined,'Unique'),'g3');
  assert.equal(plotGridGateId(local,undefined,'Cells'),undefined);
  assert.equal(plotGridGateId(local,undefined,null,true),undefined);
  assert.equal(plotGridGateId(local,undefined,'Missing'),null);
  assert.equal(plotGridGateId(local,undefined,null),null);
  assert.deepEqual([...plotGridDuplicateGates(local)],[['g1',1],['g2',2]]);
  // The compensation editor still uses the original name-only view.
  assert.equal(biVariateGateId(local,'Cells'),'g1');
});
test('unavailable gates count toward ordinals for engines with first-label validation',()=>{
  const local=[{id:'a',name:'X',available:false},{id:'b',name:'X'},{id:'c',name:'Y'}];
  assert.equal(plotGridGateId(local,undefined,'X'),'b');
  assert.equal(plotGridGateId(local,'a','X'),null);
  assert.equal(plotGridDuplicateGates(local).get('b'),2);
  assert.equal(plotGridDuplicateGates(local).has('c'),false);
  assert.equal(plotGridGateId(local.filter(g=>g.id!=='b'),undefined,'X'),null);
});
test('parameter view validation accepts signed linear/asinh ranges and rejects invalid log/logicle domains',()=>{
 assert.ok(validBiVariateAxisView({transform:{type:'linear'},range:[-10,5]}));
 assert.ok(validBiVariateAxisView({transform:{type:'asinh',cofactor:2},range:null}));
 assert.ok(validBiVariateAxisView({transform:{type:'logicle',t:262144,w:.5,m:4.5,a:0},range:[-100,1e5]}));
 for(const cofactor of [0,-1,Infinity,NaN])assert.equal(validBiVariateAxisView({transform:{type:'asinh',cofactor},range:null}),false);
 for(const range of [[0,10],[-1,10],[5,5],[10,1],[1,Infinity]] as [number,number][])assert.equal(validBiVariateAxisView({transform:{type:'log10'},range}),false);
 for(const change of [{t:0},{w:-1},{w:3},{m:0},{a:-2},{a:4},{a:5},{m:100,a:1}])assert.equal(validBiVariateAxisView({transform:{type:'logicle',t:262144,w:.5,m:4.5,a:0,...change},range:null}),false);
});
const request:BiVariatePreviewRequest={sample_id:'s',base:'b',matrix:[[1]],mode:'editing',gate_id:null,panels:[{x:0,y:1},{x:1,y:2}],max_events:100,x_transform:{type:'log10'},y_transform:{type:'log10'},axis_views:{'A-H':{transform:{type:'linear'},range:null},'B-H':{transform:{type:'asinh',cofactor:37},range:null},'A-A':{transform:{type:'log10'},range:null}}};
const names:Record<number,string>={0:'A-H',1:'B-H',2:'A-A'};
const reply=(input:BiVariatePreviewRequest):BiVariatePreview=>({sample_id:'s',mode:'editing',sample_total:10,population_total:10,preview_events:10,panels:input.panels.map(panel=>({...panel,data:{raw_bounds:panel.y===2?[-5,100,1,100]:[-5,100,-5,100]}}))} as BiVariatePreview);
test('selected viewport validation uses parameter transform on either axis and keeps H/A distinct',async()=>{
 const before=structuredClone(request);
 const panels=await refreshBiVariateViewports(request,async input=>reply(input),()=>false,names);
 assert.deepEqual(panels,[{x:0,y:1,axis_ranges:{x:[-5,100],y:[-5,100]}},{x:1,y:2,axis_ranges:{x:[-5,100],y:[1,100]}}]);
 assert.deepEqual(request,before);
});
test('selected viewport rejects nonpositive raw bounds for a mapped Log10 parameter',async()=>{
 await assert.rejects(refreshBiVariateViewports(request,async input=>({...reply(input),panels:reply(input).panels.map(panel=>({...panel,data:{...panel.data,raw_bounds:[-5,100,-1,100]}}))}),()=>false,names),/valid raw axis range/);
});
test('legacy callers without parameter names retain global transform validation',async()=>{
 await assert.rejects(refreshBiVariateViewports(request,async input=>reply(input),()=>false),/valid raw axis range/);
});
test('axis actions affect only an unselected initiating plot, or the same orientation of all selected peers when the initiator is selected',()=>{
 const clicked={x:0,y:1},selected=[{x:2,y:1},{x:0,y:2},{x:2,y:0}];
 assert.deepEqual(biVariateAutoScaleAxes(clicked,'x',selected),[0]);
 assert.deepEqual(biVariateAutoScaleAxes(clicked,'y',selected),[1]);
 assert.deepEqual(biVariateAutoScaleAxes(clicked,'x',[...selected,clicked]),[0,2]);
 assert.deepEqual(biVariateAutoScaleAxes(clicked,'y',[...selected,clicked]),[1,2,0]);
 assert.deepEqual(selected,[{x:2,y:1},{x:0,y:2},{x:2,y:0}]);
});
const scaleRequest:BiVariateAutoScaleRequest={...request,auto_scale_axes:[0,1]};
const scaleReply=():BiVariateAutoScaleResult=>({sample_id:'s',mode:'editing',axis_views:{...structuredClone(request.axis_views!),'A-H':{transform:{type:'linear'},range:[-10,250]},'B-H':{transform:{type:'asinh',cofactor:37},range:[-20,200]}},updated_parameters:['A-H','B-H'],unavailable_parameters:[],sample_total:10,population_total:10,preview_events:10});
test('Auto Scale accepts only finite fitted raw endpoints and preserves input parameters',()=>{
 const before=structuredClone(scaleRequest);
 validateBiVariateAutoScaleResult(scaleRequest,scaleReply(),names);
 const noData=scaleReply();noData.unavailable_parameters=['B-H'];noData.updated_parameters=['A-H'];noData.axis_views['B-H']=structuredClone(request.axis_views!['B-H']);
 validateBiVariateAutoScaleResult(scaleRequest,noData,names);
 assert.deepEqual(scaleRequest,before);
});
test('Auto Scale refuses mismatched context, partial/overlapping statuses, invalid ranges and unrequested H/A changes',()=>{
 const changes:((reply:BiVariateAutoScaleResult)=>void)[]=[
  reply=>{reply.sample_id='other';},reply=>{reply.mode='blank';},
  reply=>{reply.updated_parameters=['A-H'];},reply=>{reply.unavailable_parameters=['A-H'];},
  reply=>{reply.updated_parameters.push('A-H');},reply=>{delete reply.axis_views['A-A'];},
  reply=>{reply.axis_views['A-H'].range=[5,5];},reply=>{reply.axis_views['A-H'].range=null;},
  reply=>{reply.axis_views['B-H'].transform={type:'asinh',cofactor:150};},
  reply=>{reply.axis_views['A-A'].range=[1,50];},
  reply=>{reply.updated_parameters.push('A-A');},
 ];
 for(const change of changes){const reply=scaleReply();change(reply);assert.throws(()=>validateBiVariateAutoScaleResult(scaleRequest,reply,names),/inconsistent axis settings/);}
});
test('Auto Scale retains complete Logicle settings even when response object properties are reordered',()=>{
 const transform={type:'logicle',t:262144,w:.5,m:4.5,a:0} as const;
 const input:BiVariateAutoScaleRequest={...scaleRequest,auto_scale_axes:[0],axis_views:{...scaleRequest.axis_views,'A-H':{transform,range:null,logicle_setting:{transform,source:{range:262144,below_zero:.1},expired:false}}}};
 const reply=scaleReply();reply.updated_parameters=['A-H'];reply.axis_views=structuredClone(input.axis_views!);
 reply.axis_views['A-H']={range:[-100,3000],transform:{a:0,m:4.5,w:.5,t:262144,type:'logicle'},logicle_setting:{expired:false,source:{below_zero:.1,range:262144},transform:{...transform}}};
 validateBiVariateAutoScaleResult(input,reply,names);
 reply.axis_views['A-H'].logicle_setting!.expired=true;
 assert.throws(()=>validateBiVariateAutoScaleResult(input,reply,names),/inconsistent axis settings/);
});
const lazyAxis={transform:{type:'linear'} as const,range:[-10,100] as [number,number]};
const lazyRequest:BiVariatePreviewRequest={...request,resolve_axes:true,panels:[{x:0,y:1}],initialize_axes:[0,1,2],axis_views:{'Dormant':{transform:{type:'asinh',cofactor:37},range:[-20,200]}}};
const lazyReply=(input=lazyRequest):BiVariatePreview=>({...reply(input),axis_views:{...structuredClone(input.axis_views),...Object.fromEntries((input.initialize_axes??biVariateInitializationAxes(input.panels)).map(index=>[names[index],input.axis_views?.[names[index]]??structuredClone(lazyAxis)]))}});
test('lazy initialization follows all configured pairs across pages, keeping H/A endpoints distinct and excluding names absent from the grid',()=>{
 const domain=[{x:0,y:1},{x:0,y:2},{x:0,y:4},{x:1,y:2},{x:1,y:4},{x:2,y:4}];
 assert.deepEqual(biVariateInitializationAxes(domain),[0,1,2,4]);
 assert.deepEqual(biVariateInitializationAxes(domain.slice(0,2)),[0,1,2]);
 assert.deepEqual(biVariateInitializationAxes([]),[]);
});
test('lazy preview accepts configured off-page axes without mutating saved/dormant settings; empty grids accept populations without initializing axes',()=>{
 const before=structuredClone(lazyRequest),response=lazyReply();
 assert.deepEqual(Object.keys(resolvedBiVariateAxes(lazyRequest,response,names)).sort(),['A-A','A-H','B-H','Dormant']);
 assert.deepEqual(lazyRequest,before);
 const empty={...lazyRequest,panels:[],initialize_axes:[]};
 assert.deepEqual(resolvedBiVariateAxes(empty,lazyReply(empty),names),empty.axis_views);
});
test('lazy preview refuses removed or altered saved entries, unsolicited axes, missing endpoints and malformed or unrelated responses',()=>{
 const mutations:((response:BiVariatePreview)=>void)[]=[
  r=>{delete r.axis_views!['Dormant'];},r=>{r.axis_views!['Dormant'].range=[0,1];},
  r=>{r.axis_views!['Unexpected']=structuredClone(lazyAxis);},r=>{delete r.axis_views!['A-A'];},
  r=>{r.axis_views!['B-H'].range=[4,4];},r=>{r.axis_views!['B-H'].range=null;},
  r=>{delete r.axis_views;},r=>{r.mode='blank';},r=>{r.sample_id='other';},
  r=>{r.panels=[r.panels[0],r.panels[0]];},r=>{r.panels=[{...r.panels[0],y:2}];},
 ];
 for(const mutation of mutations){const response=lazyReply();mutation(response);assert.throws(()=>resolvedBiVariateAxes(lazyRequest,response,names),/Bivariate preview/);}
});
test('late first-use results merge missing axes but preserve pending Live-off edits and independently pending axes',()=>{
 const requested={A:structuredClone(lazyAxis)};
 const pendingView={A:{transform:{type:'asinh',cofactor:37} as const,range:null},B:{...lazyAxis,range:[-50,500] as [number,number]}};
 const resolved={A:structuredClone(lazyAxis),B:structuredClone(lazyAxis),C:structuredClone(lazyAxis)};
 const before=structuredClone(pendingView),merged=mergeResolvedBiVariateAxes(pendingView,requested,resolved);
 assert.deepEqual(merged.A,pendingView.A);assert.deepEqual(merged.B,pendingView.B);assert.deepEqual(merged.C,resolved.C);assert.deepEqual(pendingView,before);
 assert.deepEqual(mergeResolvedBiVariateAxes(merged,resolved,resolved),merged);
});
test('accepted Unicode map key order survives merging so request identity cannot alternate between engine and JS sort orders',()=>{
 const resolved={'\uE000-H':structuredClone(lazyAxis),'\u{10000}-H':structuredClone(lazyAxis)};
 const pending=Object.fromEntries(Object.entries(resolved).reverse());
 const merged=mergeResolvedBiVariateAxes(pending,pending,resolved);
 assert.deepEqual(Object.keys(merged),Object.keys(resolved));assert.equal(JSON.stringify(merged),JSON.stringify(resolved));
});
const manyNames=Object.fromEntries(Array.from({length:67},(_,index)=>[index,`P${index}`]));
const lazyBatch:BiVariatePreviewRequest={...request,resolve_axes:true,axis_views:{Dormant:structuredClone(lazyAxis)},panels:Array.from({length:66},(_,index)=>({x:0,y:index+1}))};
function batchReply(input:BiVariatePreviewRequest):BiVariatePreview {
 const axes={...input.axis_views};for(const index of input.initialize_axes??biVariateInitializationAxes(input.panels))axes[manyNames[index]]??=structuredClone(lazyAxis);
 return {sample_id:input.sample_id,mode:input.mode,sample_total:4,population_total:4,preview_events:4,axis_views:axes,panels:input.panels.map(panel=>({...panel,data:{raw_bounds:[-10,100,-10,100]}}))} as BiVariatePreview;
}
test('lazy bounded preflight carries accepted maps into later batches and validates bounds with resolved transforms',async()=>{
 const before=structuredClone(lazyBatch),sent:BiVariatePreviewRequest[]=[];
 const refreshed=await refreshBiVariateViewportsWithAxes(lazyBatch,async input=>{sent.push(structuredClone(input));return batchReply(input);},()=>false,manyNames);
 assert.equal(sent.length,2);assert.equal(refreshed?.panels.length,66);assert.equal(Object.keys(sent[1].axis_views!).length,66);assert.equal(Object.keys(refreshed!.axis_views).length,68);
 assert.deepEqual(refreshed!.axis_views.Dormant,lazyBatch.axis_views!.Dormant);assert.deepEqual(refreshed!.panels[65].axis_ranges,{x:[-10,100],y:[-10,100]});assert.deepEqual(lazyBatch,before);
});
test('full-grid initialization is sent once with complete map carried across every bounded preflight batch',async()=>{
 const input={...lazyBatch,initialize_axes:biVariateInitializationAxes(lazyBatch.panels)},sent:BiVariatePreviewRequest[]=[];
 await refreshBiVariateViewportsWithAxes(input,async value=>{sent.push(structuredClone(value));return batchReply(value);},()=>false,manyNames);
 assert.deepEqual(sent[0].initialize_axes,Array.from({length:67},(_,i)=>i));assert.equal(Object.keys(sent[1].axis_views!).length,68);
});
test('lazy multi-batch cancellation and a malformed later response publish neither partial panels nor partial axes',async()=>{
 const before=structuredClone(lazyBatch);let sent=0,cancelled=false;
 assert.equal(await refreshBiVariateViewportsWithAxes(lazyBatch,async input=>{sent++;cancelled=true;return batchReply(input);},()=>cancelled,manyNames),null);assert.equal(sent,1);
 sent=0;await assert.rejects(refreshBiVariateViewportsWithAxes(lazyBatch,async input=>{const response=batchReply(input);if(++sent===2)delete response.axis_views!.P1;return response;},()=>false,manyNames),/inconsistent parameter axes/);
 assert.equal(sent,2);assert.deepEqual(lazyBatch,before);
});
const bzTransform={type:'logicle',t:10000,w:.5,m:4.5,a:0} as const;
const bzViews={'A-H':{transform:bzTransform,range:[-100,10000] as [number,number]},'B-H':{transform:bzTransform,range:[-50,5000] as [number,number]},'A-A':{transform:{type:'linear'} as const,range:[0,200] as [number,number]}};
test('Below Zero requires Logicle only on affected same-orientation axes and ignores unrelated selected plots for an unselected initiator',()=>{
 const clicked={x:0,y:1},peers=[{x:2,y:1}];
 assert.deepEqual(biVariateBelowZeroPlan(clicked,'x',peers,bzViews,names,{}),{axes:[{index:0,minimum:-100,maximum:10000}],panels:[]});
 assert.equal(biVariateBelowZeroPlan(clicked,'x',[clicked,...peers],bzViews,names,{}),null);
 assert.deepEqual(biVariateBelowZeroPlan(clicked,'y',[clicked,...peers],bzViews,names,{}),{axes:[{index:1,minimum:-50,maximum:5000}],panels:[]});
});
test('Below Zero uses concrete maxima before viewports and requests fresh bounded preflight for missing automatic peer ranges',()=>{
 const clicked={x:0,y:1},peer={x:1,y:2,axis_ranges:{x:[-9,.2],y:[0,200]}},views={...bzViews,'B-H':{transform:bzTransform,range:null}};
 const viewport={...clicked,axis_ranges:{x:[-2,20] as [number,number],y:[-3,30] as [number,number]}};
 const plan=biVariateBelowZeroPlan(clicked,'x',[clicked,peer],views,names,{'0:1':viewport});
 assert.deepEqual(plan,{axes:[{index:0,minimum:-100,maximum:10000},{index:1,minimum:null,maximum:null}],panels:[{x:1,y:2}]});
 const resolved=biVariateBelowZeroPlan(clicked,'x',[clicked,peer],views,names,{'0:1':viewport,'1:2':{...peer,axis_ranges:{x:[-9,.2],y:[0,200]}}});
 assert.deepEqual(resolved,{axes:[{index:0,minimum:-100,maximum:10000},{index:1,minimum:-9,maximum:.2}],panels:[]});
});
const bzRequest:BiVariateBelowZeroRequest={...request,axis_views:bzViews,below_zero_axes:[{index:0,maximum:10000}]};
const bzReply=():BiVariateAutoScaleResult=>{
 const transform={...bzTransform,w:.7};
 return {sample_id:'s',mode:'editing',axis_views:{...structuredClone(bzViews),'A-H':{transform,range:[-200,10000],logicle_setting:{transform,source:{range:10000,below_zero:200,automatic_population:{gate_name:'Cells'}}}}},updated_parameters:['A-H'],unavailable_parameters:[],sample_total:4,population_total:4,preview_events:4};
};
test('Below Zero accepts coherent refitted settings/provenance, original bounds on conflict and explicit no-op/unavailable results',()=>{
 const before=structuredClone(bzRequest),fitted=bzReply();validateBiVariateBelowZeroResult(bzRequest,fitted,names,'Cells');
 const conflict=bzReply();conflict.axis_views['A-H'].range=structuredClone(bzViews['A-H'].range);validateBiVariateBelowZeroResult(bzRequest,conflict,names,'Cells');
 const noop=bzReply();noop.axis_views=structuredClone(bzViews);validateBiVariateBelowZeroResult(bzRequest,noop,names,'Other gate');
 const unchangedSetting=bzReply();unchangedSetting.axis_views['A-H']={...structuredClone(bzViews['A-H']),range:[-200,10000]};validateBiVariateBelowZeroResult(bzRequest,unchangedSetting,names,'Other gate');
 const unavailable=bzReply();unavailable.updated_parameters=[];unavailable.unavailable_parameters=['A-H'];unavailable.axis_views=structuredClone(bzViews);validateBiVariateBelowZeroResult(bzRequest,unavailable,names,'Cells');
 assert.deepEqual(bzRequest,before);
});
test('Below Zero uses the fresh automatic viewport for original bounds and the source minimum-plus-one subunit maximum rule',()=>{
 const input={...bzRequest,axis_views:{...bzViews,'A-H':{transform:bzTransform,range:null}},below_zero_axes:[{index:0,minimum:-.5,maximum:.2}]};
 const fitted=bzReply();fitted.axis_views['A-H'].range=[0,1];fitted.axis_views['A-H'].logicle_setting!.source!.below_zero=0;validateBiVariateBelowZeroResult(input,fitted,names,'Cells');
 fitted.axis_views['A-H'].range=[-.5,.2];validateBiVariateBelowZeroResult(input,fitted,names,'Cells');
 fitted.axis_views['A-H'].range=[0,2];assert.throws(()=>validateBiVariateBelowZeroResult(input,fitted,names,'Cells'),/inconsistent axis settings/);
});
test('Below Zero rejects wrong population provenance, unrelated edits, missing outcomes and invalid transforms without changing input',()=>{
 const changes:((reply:BiVariateAutoScaleResult)=>void)[]=[
  r=>{r.mode='blank';},r=>{r.sample_id='other';},r=>{r.updated_parameters=[];},r=>{r.unavailable_parameters=['A-H'];},
  r=>{r.axis_views['A-H'].transform={type:'linear'};},r=>{r.axis_views['A-H'].logicle_setting!.source!.automatic_population!.gate_name='Wrong';},
  r=>{delete r.axis_views['A-H'].logicle_setting!.source!.automatic_population;},r=>{r.axis_views['A-H'].logicle_setting!.expired=true;},
  r=>{r.axis_views['A-H'].range=[-200,9000];},r=>{r.axis_views['B-H'].range=[-50,6000];},r=>{delete r.axis_views['A-A'];},
 ];
 for(const change of changes){const reply=bzReply();change(reply);assert.throws(()=>validateBiVariateBelowZeroResult(bzRequest,reply,names,'Cells'),/inconsistent axis settings/);}
});

test('axis editor preserves fitted source for bounds-only edits regardless of transport key ordering',()=>{
 const value=bzReply().axis_views['A-H'],transform=value.transform;
 assert.equal(transform.type,'logicle');if(transform.type!=='logicle')return;
 const reordered={a:transform.a,m:transform.m,t:transform.t,type:transform.type,w:transform.w};
 assert.equal(editedBiVariateAxisView(value,reordered,value.range),value);
 const bounded=editedBiVariateAxisView(value,reordered,[-50,10000]);
 assert.equal(bounded.logicle_setting,value.logicle_setting);assert.deepEqual(bounded.range,[-50,10000]);
 assert.equal(editedBiVariateAxisView(value,{...reordered,w:.9},value.range).logicle_setting,undefined);
});
