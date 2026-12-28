import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const server=await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});
after(()=>server.close());
const {matrixToDraftCells,draftCellsToMatrix,biVariateDirty,visibleBiVariateAxes,changeBiVariateScope,biVariateGridPage,biVariateViewport,biVariatePanelKey,biVariateRectangleKeys,biVariateAnchorRectangleKeys,selectBiVariatePanels,refreshBiVariateViewports}=await server.ssrLoadModule('/src/bivariate-compensation.ts');
const {default:BiVariateCompensation,BiVariateQuickDirection}=await server.ssrLoadModule('/src/BiVariateCompensation.tsx');
const {factoryOptions}=await server.ssrLoadModule('/src/analysis-options.ts');
const warningProps={options:factoryOptions,patchOptions:()=>assert.fail('unexpected change to display preferences')};
const {bivariateMessages}=await server.ssrLoadModule('/src/locales/bivariate.ts');
const {translate}=await server.ssrLoadModule('/src/i18n-core.ts');
const axes=[
 {index:4,matrix_index:0,name:'A-H',label:'A',family:'height',is_af:false},
 {index:5,matrix_index:1,name:'B-H',label:'B',family:'height',is_af:false},
 {index:6,matrix_index:2,name:'AF-H',label:'AF',family:'height',is_af:true},
 {index:7,matrix_index:3,name:'A-A',label:'A',family:'area',is_af:false},
 {index:0,matrix_index:null,name:'FSC-H',label:'Scatter',family:'height',is_af:false,always_visible:true},
];
const baseline=[[1,.07,-.12,0],[.11,1,.16,0],[.04,-.09,1,0],[0,0,0,1]];
const all=baseline.map((row,r)=>row.map((_,c)=>r!==c&&r<3&&c<3));
const draft={sample_id:'s1',name:'Control',base:'opaque',spectral:true,matrix:baseline,axes,editable:all,clearable:all};

test('unchanged percentages preserve the exact protected backend ratios; tiny real edits remain dirty',()=>{
 const protectedMatrix=[[1,.0731234567890123],[.1987654321098765,1]];
 const cells=matrixToDraftCells(protectedMatrix);
 assert.deepEqual(draftCellsToMatrix(cells,protectedMatrix),protectedMatrix);
 assert.equal(biVariateDirty(cells,protectedMatrix),false);
 cells[0][1]=String((protectedMatrix[0][1]+1e-14)*100);
 assert.equal(biVariateDirty(cells,protectedMatrix),true);
});

test('invalid percentage text stays a dirty draft and never becomes a silent zero',()=>{
 for(const invalid of ['', ' ', 'NaN','Infinity','1abc']){
  const cells=matrixToDraftCells(baseline);cells[1][0]=invalid;
  assert.equal(draftCellsToMatrix(cells,baseline),null);assert.equal(biVariateDirty(cells,baseline),true);
 }
});

test('family and Hide AF scope retains plotting-only always-visible axes',()=>{
 assert.deepEqual(visibleBiVariateAxes(draft,'height',true).map(axis=>axis.name),['A-H','B-H','FSC-H']);
 assert.deepEqual(visibleBiVariateAxes(draft,'height',false).map(axis=>axis.name),['A-H','B-H','AF-H','FSC-H']);
 assert.deepEqual(visibleBiVariateAxes(draft,'area',false).map(axis=>axis.name),['A-A','FSC-H']);
});

test('Clear respects the full family/Hide AF scope and permissions without touching hidden receivers',()=>{
 const cells=matrixToDraftCells(baseline);cells[1][0]='27';cells[0][1]='-13';cells[2][1]='19';
 const result=changeBiVariateScope(draft,cells,visibleBiVariateAxes(draft,'height',true),'clear',0);
 assert.equal(result[1][0],'0');assert.equal(result[0][1],'0');assert.equal(result[2][1],'19');
 assert.equal(result[0][0],'100');assert.deepEqual(result[3],cells[3]);
 assert.equal(cells[1][0],'27','source draft must remain immutable');
 const locked={...draft,clearable:all.map(row=>[...row])};locked.clearable[1][0]=false;
 assert.equal(changeBiVariateScope(locked,cells,axes,'clear',null)[1][0],'27');
});

test('Restore Current restores both directions but preserves an unrelated edited pair',()=>{
 const cells=matrixToDraftCells(baseline);cells[1][0]='27';cells[0][1]='-13';cells[2][1]='16';cells[1][2]='-12';
 const result=changeBiVariateScope(draft,cells,axes,'restore_current',0);
 assert.equal(result[1][0],String(baseline[1][0]*100));assert.equal(result[0][1],String(baseline[0][1]*100));
 assert.equal(result[2][1],'16');assert.equal(result[1][2],'-12');
});

test('N × N Restore Current handles every checked parameter while source permission remains authoritative',()=>{
 const cells=matrixToDraftCells(baseline).map(row=>row.map((value,i)=>i===3?value:'28'));
 const locked={...draft,editable:all.map(row=>[...row])};locked.editable[2][1]=false;
 const result=changeBiVariateScope(locked,cells,axes,'restore_current',[0,1]);
 assert.equal(result[0][1],String(baseline[0][1]*100));assert.equal(result[1][2],String(baseline[1][2]*100));
 assert.equal(result[2][1],'28');assert.equal(result[2][2],'28');
});

test('Restore All affects available scope only and uses the opening baseline',()=>{
 const cells=matrixToDraftCells(baseline);cells[1][0]='27';cells[0][1]='-13';cells[2][1]='16';
 const hidden=changeBiVariateScope(draft,cells,visibleBiVariateAxes(draft,'height',true),'restore_all',null);
 assert.equal(hidden[2][1],'16');assert.equal(hidden[1][0],String(baseline[1][0]*100));
 const full=changeBiVariateScope(draft,cells,visibleBiVariateAxes(draft,'height',false),'restore_all',null);
 assert.deepEqual(draftCellsToMatrix(full,baseline),baseline);
});

test('paged N × N grid reaches each unique pair exactly once with no diagonal or reverse duplicates',()=>{
 const many=Array.from({length:11},(_,index)=>({...axes[0],index,name:`D${index}`}));
 const pairs=[];
 for(let row=0;row<4;row++)for(let column=0;column<4;column++){
  const page=biVariateGridPage(many,row,column);assert.ok(page.panels.length<=9);
  pairs.push(...page.panels.map(({x,y})=>{assert.ok(x<y);return `${x}:${y}`;}));
 }
 assert.equal(pairs.length,55);assert.equal(new Set(pairs).size,55);
 assert.equal(biVariateGridPage([],0,0).panels.length,0);
 const three=biVariateGridPage(many.slice(0,3),0,0);
 assert.deepEqual(three.rows.map(axis=>axis.index),[0,1]);
 assert.deepEqual(three.columns.map(axis=>axis.index),[1,2]);
 assert.deepEqual(three.panels,[{x:0,y:1},{x:0,y:2},{x:1,y:2}]);
 const two=biVariateGridPage(many.slice(0,2),0,0);
 assert.equal(two.rows.length,1);assert.equal(two.columns.length,1);
});

test('Bi-Variate opens as an independent accessible window with explicit Apply/OK/Cancel actions',()=>{
 const html=renderToStaticMarkup(createElement(BiVariateCompensation,{...warningProps,workspace:{samples:[{id:'s1',name:'Sample'}],active_id:'s1'},busy:false,onClose(){},onApply:async()=>true,onCreate:async()=>true}));
 assert.match(html,/role="dialog" aria-modal="true" aria-labelledby="bivariate-title"/);
 for(const label of ['Bi-Variate compensation','Apply','OK','Cancel','Restore Current','Restore All'])assert.ok(html.includes(label));
 assert.doesNotMatch(html,/<canvas/,'no fabricated data before backend open');
 assert.match(html,/<button class="button primary" disabled=""[^>]*>Create Selected<\/button>/);
 assert.match(html,/Selected plots: 0/);
});

test('persistent plot ranges use actual inverse-transformed raw bounds, never display coordinates',()=>{
 const data={raw_bounds:[-150,400,2,10000],bounds:[-.88,1.71,.3,4],available:true};
 assert.deepEqual(biVariateViewport(data,{type:'asinh',cofactor:150},{type:'log10'}),{x:[-150,400],y:[2,10000]});
 assert.equal(biVariateViewport({...data,raw_bounds:undefined},{type:'linear'},{type:'linear'}),null);
 assert.equal(biVariateViewport({...data,available:false},{type:'linear'},{type:'linear'}),null);
 for(const raw_bounds of [[null,2,0,1],[0,Infinity,0,1],[0,1,NaN,1],[1,1,0,1],[2,1,0,1],[0,1,4,3]])assert.equal(biVariateViewport({raw_bounds},{type:'linear'},{type:'linear'}),null);
 assert.equal(biVariateViewport({raw_bounds:[0,2,1,2]},{type:'log10'},{type:'linear'}),null);
});

test('panel identity is directional and independent of grid position or parameter checkbox identity',()=>{
 assert.equal(biVariatePanelKey({x:3,y:7}),'3:7');assert.notEqual(biVariatePanelKey({x:3,y:7}),biVariatePanelKey({x:7,y:3}));
 const ranges={x:[0,1],y:[0,1]},first={x:3,y:7,axis_ranges:ranges},second={x:7,y:9,axis_ranges:ranges};
 const previous={'3:7':first},available={'7:9':second};
 const added=selectBiVariatePanels(previous,available,['7:9','missing'],true);
 assert.deepEqual(Object.keys(added),['3:7','7:9']);assert.deepEqual(previous,{'3:7':first});
 assert.deepEqual(selectBiVariatePanels(added,available,['3:7'],false),{'7:9':second});
});

test('Shift selects the current-page physical rectangle with anchor state, excluding triangle blanks',()=>{
 const panels=[{x:0,y:1},{x:0,y:2},{x:0,y:3},{x:1,y:2},{x:1,y:3},{x:2,y:3}];
 assert.deepEqual(biVariateRectangleKeys(panels,[0,1,2],[1,2,3],{x:0,y:1},{x:1,y:3}),['0:1','0:2','0:3','1:2','1:3']);
 assert.deepEqual(biVariateRectangleKeys(panels,[0,1],[1,2,3],{x:3,y:4},{x:0,y:2}),[],'an anchor from another page must not define a rectangle');
 const available=Object.fromEntries(panels.map(panel=>[biVariatePanelKey(panel),{...panel,axis_ranges:{x:[0,1],y:[0,1]}}]));
 assert.deepEqual(Object.keys(selectBiVariatePanels(available,available,['0:1','1:2'],false)),['0:2','0:3','1:3','2:3']);
});

test('1 × N Shift follows the physical three-column grid, not the shared X channel identity',()=>{
 const panels=Array.from({length:6},(_,i)=>({x:0,y:i+1}));
 assert.deepEqual(biVariateAnchorRectangleKeys(panels,panels[0],panels[4]),['0:1','0:2','0:4','0:5']);
 assert.deepEqual(biVariateAnchorRectangleKeys(panels,{x:0,y:99},panels[4]),[]);
});

const refreshRequest={sample_id:'s1',base:'opening',matrix:[[1,0],[0,1]],mode:'blank',gate_id:'g1',max_events:2,x_transform:{type:'asinh',cofactor:150},y_transform:{type:'linear'},panels:Array.from({length:130},(_,i)=>({x:0,y:i+1}))};
const reply=request=>({sample_id:request.sample_id,population_total:6,sample_total:8,preview_events:2,mode:request.mode,panels:request.panels.map(panel=>({...panel,data:{raw_bounds:[-3,7,1,9]}}))});
test('all selected viewports refresh in bounded batches using the same current mode and config',async()=>{
 const calls=[];
 const result=await refreshBiVariateViewports(refreshRequest,async request=>{calls.push(request);return reply(request);},()=>false);
 assert.deepEqual(calls.map(request=>request.panels.length),[64,64,2]);
 assert.equal(result.length,130);assert.deepEqual(result.at(-1),{x:0,y:130,axis_ranges:{x:[-3,7],y:[1,9]}});
 for(const request of calls){assert.equal(request.mode,'blank');assert.equal(request.base,'opening');assert.equal(request.gate_id,'g1');assert.equal(request.max_events,2);}
});
test('a late cancellation cannot publish a partial cross-page selection or continue batching',async()=>{
 let cancelled=false,calls=0;
 const result=await refreshBiVariateViewports(refreshRequest,async request=>{calls++;cancelled=true;return reply(request);},()=>cancelled);
 assert.equal(result,null);assert.equal(calls,1);
});
test('batch failures and invalid inverse ranges fail atomically rather than returning partial valid pairs',async()=>{
 let calls=0;
 await assert.rejects(()=>refreshBiVariateViewports(refreshRequest,async request=>{if(++calls===2)throw Error('late preview failure');return reply(request);},()=>false),/late preview failure/);
 await assert.rejects(()=>refreshBiVariateViewports({...refreshRequest,panels:[{x:0,y:1}]},async request=>{const result=reply(request);result.panels[0].data.raw_bounds=[0,Infinity,1,2];return result;},()=>false),/no valid raw axis range/);
 await assert.rejects(()=>refreshBiVariateViewports({...refreshRequest,panels:[{x:0,y:1}]},async request=>({...reply(request),sample_id:'another'}),()=>false),/requested plot viewports/);
});

test('every Bi-Variate user-facing string has English and Chinese translations with matching parameters',()=>{
 for(const [key,value] of Object.entries(bivariateMessages)){
  assert.equal(translate(key,{},'en-US'),value.en);
  assert.equal(translate(key,{},'zh-CN'),value['zh-CN']);
  assert.deepEqual([...value.en.matchAll(/\{(\w+)\}/g)].map(match=>match[1]).sort(),[...value['zh-CN'].matchAll(/\{(\w+)\}/g)].map(match=>match[1]).sort(),key);
 }
});

test('quick controls have distinct physical directions, accessible orientation and spectral ranges',()=>{
 const render=vertical=>renderToStaticMarkup(createElement(BiVariateQuickDirection,{source:'A',target:'B',value:'-12',spectral:true,vertical,disabled:false,onChange(){}}));
 const vertical=render(true),horizontal=render(false);
 assert.match(vertical,/aria-orientation="vertical"/);assert.match(horizontal,/aria-orientation="horizontal"/);
 assert.match(vertical,/Down increases/);assert.match(horizontal,/Left increases/);
 for(const html of [vertical,horizontal]){assert.match(html,/aria-valuemin="-100"/);assert.match(html,/aria-valuemax="10"/);assert.match(html,/aria-valuenow="-12"/);}
});

test('standalone grid has a separate compensation entry and no inline matrix',()=>{
 const html=renderToStaticMarkup(createElement(BiVariateCompensation,{...warningProps,plotsOnly:true,workspace:{samples:[{id:'s1',name:'Sample'}],active_id:'s1'},busy:false,onClose(){},onApply:async()=>assert.fail(),onCreate:async()=>true}));
 assert.match(html,/data-plots-only="true"/);
 assert.match(html,/bi-compensation" aria-haspopup="dialog" disabled=""/);
 assert.match(html,/Compensation…/);
 for (const label of ['Bi-Variate plots','Create Selected','Close']) assert.ok(html.includes(label));
 assert.doesNotMatch(html,/Restore Current|Restore All|Bi-Variate compensation|>Apply<|>OK<|>Cancel<|bivariate-matrix|bivariate-quick/);
});

test('viewport batches reject missing, inconsistent and truncated event totals',async()=>{
 for(const adjustment of [{sample_total:undefined},{sample_total:5},{population_total:1},{preview_events:1}]) {
  await assert.rejects(()=>refreshBiVariateViewports(refreshRequest,async request=>({...reply(request),...adjustment}),()=>false),/requested plot viewports/);
 }
});

const {validRailPercent}=await server.ssrLoadModule('/src/BiVariateRail.tsx');
test('quick rail validates typed percentages before preview without rounding or accepting partial input',()=>{
 for (const spectral of [false,true]) {
  for (const text of ['0','100','0.000000000001','1.','+.7',' 1e-4 ']) assert.equal(validRailPercent(text,spectral),true,text);
  for (const text of ['',' ','-','+','.','1e','0x50','Infinity','1e999','NaN','100%','999','-100.001']) assert.equal(validRailPercent(text,spectral),false,text);
 }
 for (const text of ['-100','-.01']) {
  assert.equal(validRailPercent(text,true),true);
  assert.equal(validRailPercent(text,false),false);
 }
 for (const text of ['100.00001','800']) {
  assert.equal(validRailPercent(text,true),false);
  assert.equal(validRailPercent(text,false),true);
 }
 assert.equal(validRailPercent('800.00001',false),false);
});
