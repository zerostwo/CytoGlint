import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fitGridZoom,gridParameterFilter,matchedGridParameters,filterParameters,OVERVIEW_PAGE_SIZE,gridMatrixGuard,gridMatrixLabels,eventWindow,fullGrid,gridProfileKey,gridGateToken,readGridGate,gridRegion,readGridPreferences,squarePage,toggleParameters} from '../src/bivariate-grid.ts';
import {biVariateRangeKeys,moveGridFocus,biVariateAutoScaleAxes,biVariateBelowZeroPlan,biVariateViewport,refreshBiVariateViewportsWithAxes,type BiVariateAxis,type BiVariatePreviewRequest} from '../src/bivariate-compensation.ts';
import type {PlotData} from '../src/types';
import {dragGridAxis,gridBelowZero,setGridBelowZero,type GridAxis} from '../src/bivariate-axis-drag.ts';
import {logicleScale,sourceLogicle} from '../src/axis-preview.ts';

import {gridRows,gridSummary,gridTSV,type GridContext} from "../src/bivariate-statistics.ts";
import type {BiVariatePreview} from "../src/bivariate-compensation.ts";

const axes:BiVariateAxis[]=[4,1,7,8,9,2,5,6,0].map(index=>({name:'Ch'+index,label:'',index,matrix_index:null,family:'area',is_af:false}));
const key=({x,y}:{x:number;y:number})=>x+':'+y;
const histogram:PlotData={bounds:[0,1,0,10],raw_bounds:[1,10,null,null],points:[],total:2,shown:2,histogram:{included:2,excluded:0,bins:[{x0:0,x1:1,count:2}]}};
const scatter:PlotData={...histogram,histogram:null,raw_bounds:[1,10,-3,15]};
const linear={type:'linear'} as const;
const log={type:'log10'} as const;

test('bivariate endpoint edits keep the opposite raw endpoint while pan and zoom operate in display space',()=>{
  const axis:GridAxis={name:'Ch',view:{transform:linear,range:null},raw:[10,110],display:[10,110],channelRange:65536,pixels:100};
  assert.deepEqual(dragGridAxis(axis,'pan',20)?.range,[-10,90]);
  assert.deepEqual(dragGridAxis(axis,'zoom',Math.log(2)*50)?.range,[35,85]);
  assert.deepEqual(dragGridAxis(axis,'high',Math.log(2)*100)?.range,[10,60]);
  assert.deepEqual(dragGridAxis(axis,'low',Math.log(2)*100)?.range,[-90,110]);
  assert.equal(dragGridAxis(axis,'bi',20),undefined);
  assert.equal(dragGridAxis(axis,'low',0),undefined);
  const logarithmic:GridAxis={...axis,view:{transform:log,range:null},display:[1,5],raw:[10,100000]};
  assert.deepEqual(dragGridAxis(logarithmic,'high',Math.log(2)*100)?.range,[10,1000]);
  assert.equal(dragGridAxis({...logarithmic,display:[1,300]},'high',-100),undefined);
  const asinh:GridAxis={...axis,view:{transform:{type:'asinh',cofactor:2},range:null},display:[0,4],raw:[0,2*Math.sinh(4)]};
  assert.deepEqual(dragGridAxis(asinh,'high',Math.log(2)*100)?.range,[0,2*Math.sinh(2)]);
});

test('bivariate Bi uses the saved source and never inherits automatic fit provenance after a manual adjustment',()=>{
  const transform=sourceLogicle(65536,20),scale=logicleScale(transform);
  const source={range:65536,below_zero:20,automatic_population:{gate_name:'G'}};
  const setting={transform,source};
  const axis:GridAxis={name:'Ch',view:{transform,range:[-100,20000],logicle_setting:setting},
    raw:[-100,20000],display:[scale.forward(-100),scale.forward(20000)],channelRange:100000,pixels:120};
  const bi=gridBelowZero(axis)!;
  assert.equal(bi.approximate,false);
  assert.equal(bi.value,20);
  assert.ok(bi.marker>=22&&bi.marker<=98);
  const next=dragGridAxis(axis,'bi',25)!;
  assert.ok(next.logicle_setting!.source!.below_zero>20);
  assert.deepEqual(setGridBelowZero(axis.view,axis.channelRange,next.logicle_setting!.source!.below_zero),next);
  assert.equal(setGridBelowZero(axis.view,axis.channelRange,20),axis.view);
  assert.equal(next.logicle_setting!.source!.range,source.range);
  assert.equal(next.logicle_setting!.source!.automatic_population,undefined);
  assert.deepEqual(next.range,axis.view.range);
  const edited=dragGridAxis(axis,'low',7)!;
  assert.deepEqual(edited.logicle_setting,setting);
  assert.equal(edited.range![1],20000);
  assert.ok(edited.range![0]<-100);
  assert.equal(gridBelowZero({...axis,view:{transform,range:null}})?.approximate,true);
  assert.equal(gridBelowZero({...axis,view:{transform,range:null},channelRange:0}),undefined);
});
const request:BiVariatePreviewRequest={base:'draft',sample_id:'one',gate_id:null,mode:'editing',panels:fullGrid(axes),matrix:[],max_events:50_000,x_transform:linear,y_transform:linear,diagonal_histograms:true};

test('every ordered pair appears on exactly one page including the last partial page',()=>{
  for(const n of [0,1,3,4,7,9]){
    const active=axes.slice(0,n),{pages}=squarePage(active,0,0);
    const keys=[];
    for(let i=0;i<pages;i++)for(let j=0;j<pages;j++)keys.push(...squarePage(active,i,j).panels.map(key));
    assert.equal(keys.length,n*n);
    assert.deepEqual(keys.sort(),fullGrid(active).map(key).sort());
  }
});
test('triangle selection uses display order, excludes diagonals and spans page boundaries',()=>{
  const domain=fullGrid(axes);
  const upper=gridRegion(domain,'upper'),lower=gridRegion(domain,'lower'),diag=gridRegion(domain,'diagonal');
  assert.equal(upper.length,36);assert.equal(lower.length,36);
  assert.deepEqual(diag.map(p=>p.x),axes.map(a=>a.index));
  assert.deepEqual(upper[0],{x:4,y:1});assert.deepEqual(lower[0],{x:1,y:4});
  assert.deepEqual([...upper,...lower,...diag].map(key).sort(),domain.map(key).sort());
});
test('parameter toggle preserves hidden and out-of-family choices and validates remembered scope',()=>{
  assert.deepEqual(toggleParameters([4,11],axes.slice(0,2),true),[4,11,1]);
  assert.deepEqual(toggleParameters([4,11],axes.slice(0,2),false),[11]);
  const prefs={selected:[4,1],current:1,family:'area',overlay:true,percent:67.8};
  assert.deepEqual(readGridPreferences(JSON.stringify(prefs),axes),prefs);
  for(const change of [{selected:[4,4]},{selected:[12]},{percent:-1},{family:'height'},{current:22}]){
    assert.equal(readGridPreferences(JSON.stringify({...prefs,...change}),axes),null);
  }
  const sample={id:'s1',name:'Sample A',events:501,channels:axes.map(a=>({name:a.name,label:'',range:100}))};
  const profile=gridProfileKey([sample]);
  assert.ok(!profile.includes(sample.name));assert.notEqual(profile,gridProfileKey([{...sample,channels:[...sample.channels].reverse()}]));
});
test('last percent covers the entire accepted tail, rounded up without a point budget',()=>{
  assert.deepEqual(eventWindow(3300,10,1.3),43);
  assert.deepEqual(eventWindow(1,10,0.01),1);
  assert.deepEqual(eventWindow(100001,10,50),50001);
  assert.deepEqual(eventWindow(100001,10,null),10);
  assert.equal(eventWindow(1765078,50000,100),1765078);
  assert.equal(eventWindow(1765078,50000,75),1323809);
  assert.equal(eventWindow(999999,1000000,null),999999);
  assert.equal(eventWindow(0,900000,null),0);
});
test('histograms persist only the raw X range and reject a non-positive log lower bound',()=>{
  assert.deepEqual(biVariateViewport(histogram,log,log),{x:[1,10],y:null});
  assert.equal(biVariateViewport({...histogram,raw_bounds:[0,10,null,null]},log,linear),null);
  assert.equal(biVariateViewport({...scatter,raw_bounds:histogram.raw_bounds},linear,linear),null);
  const picked=[{x:4,y:1},{x:7,y:7}];
  assert.deepEqual(biVariateAutoScaleAxes(picked[0],'x',picked),[4,7]);
  assert.deepEqual(biVariateAutoScaleAxes(picked[0],'y',picked),[1]);
  assert.deepEqual(biVariateBelowZeroPlan(picked[0],'y',picked,{PE:{transform:{type:'logicle',t:262144,w:.5,m:4.5,a:0},range:[-2,10]}},{1:'PE'},{}),{axes:[{index:1,minimum:-2,maximum:10}],panels:[]});
});
test('preflight carries the diagonal opt-in across 64-panel batches and rejects the wrong kind',async()=>{
  const sizes:number[]=[];
  const result=await refreshBiVariateViewportsWithAxes(request,async input=>{
    sizes.push(input.panels.length);assert.equal(input.diagonal_histograms,true);
    return {...input,population_total:2,sample_total:2,preview_events:2,panels:input.panels.map(pair=>({...pair,data:pair.x===pair.y?histogram:scatter}))};
  },()=>false);
  assert.deepEqual(sizes,[64,17]);
  assert.equal(result?.panels.filter(p=>p.axis_ranges.y===null).length,9);
  await assert.rejects(refreshBiVariateViewportsWithAxes(request,async input=>({...input,population_total:2,sample_total:2,preview_events:2,panels:input.panels.map(pair=>({...pair,data:scatter}))}),()=>false),/requested plot viewports/);
});


test('standalone plotting remembers a scoped population without persisting gate labels',()=>{
  const selected={id:'g2',name:'Region A'};
  const gates=[{id:'g1',name:'Region B'},selected];
  const raw=JSON.stringify({gate:gridGateToken(selected)});
  assert.ok(!raw.includes(selected.name));
  assert.equal(readGridGate(raw,gates),'g2');
  assert.equal(readGridGate(raw,[{...selected,available:false}]),null);
  assert.equal(readGridGate(raw,[selected,selected]),null);
  assert.equal(readGridGate(raw,[{...selected,name:'Changed'}]),null);
  assert.equal(readGridGate(raw,[gates[0]]),null);
  assert.equal(readGridGate('{"gate":null}',gates),null);
  assert.equal(readGridGate(null,gates),undefined);
  assert.equal(readGridGate('broken',gates),undefined);
  assert.notEqual(gridProfileKey([],true),gridProfileKey([]));
});

import {validGrid,occupiedCells,stackedOpacity} from "../src/event-grid.ts";
test("Event grid checks every bin and redraws the selected range with multiplicities",()=>{
  const counts=Array<number>(128**2).fill(0);
  counts[1]=81249;counts[128*127+127]=3;
  const grid={size:128,counts,included:81252,outside:277,invalid:1};
  assert.equal(validGrid(grid,81530),true);
  assert.equal(validGrid(grid,50000),false);
  assert.deepEqual([...occupiedCells(grid,[-64,64,0,256])],[[-62.5,1,true,81249],[63.5,255,true,3]]);
  assert.equal(stackedOpacity(.5,3),.875);
  counts[1]--;
  assert.equal(validGrid(grid,81530),false);
  counts[1]+=2;counts[2]=-1;
  assert.equal(validGrid(grid,81530),false);
});

test('grid compensation guards effective linked and automatic owners without blocking independent samples',()=>{
  const free={compensation_source_id:null};
  assert.equal(gridMatrixGuard(free),undefined);
  assert.equal(gridMatrixGuard({...free,compensation_source_id:'s1'}),'linked');
  assert.equal(gridMatrixGuard({...free,ordinary_source:{specimen_id:'s2'}}),'linked');
  const automatic={input:{target_sample_id:'s1',controls:[],universal_negative:null},automatic_model:null,manual_parameters:[],status:'valid' as const,error:null,report:null};
  assert.equal(gridMatrixGuard({...free,auto_compensation:automatic}),'automatic');
  assert.equal(gridMatrixGuard({...free,auto_compensation:{...automatic,manual_parameters:['FL-A']}}),undefined);
  const ordinary={specimen_id:'s2',parameter:'FL-A',owned_parameters:['FL-A'],automatic_model:null,manual:false,status:'valid' as const,error:null,report:null};
  assert.equal(gridMatrixGuard({...free,ordinary_control:ordinary}),'automatic');
  assert.equal(gridMatrixGuard({...free,ordinary_control:{...ordinary,manual:true}}),undefined);
});
test('grid inverse labels use matrix positions including hidden parameters and other pulse families',()=>{
  const matrix=[[1,0],[0,1]];
  const channels=[{...axes[0],matrix_index:1},{...axes[1],matrix_index:null},
    {...axes[2],family:'height' as const,visible:false,matrix_index:0}];
  assert.deepEqual(gridMatrixLabels({matrix,axes:channels}),['Ch7','Ch4']);
});

test('batch parameters match detector names and markers while retaining other families and filtered rows',()=>{
  const rows=[{...axes[0],name:'FL1-A',label:'CD3 FITC'}, {...axes[1],name:'FL2-A',label:'CD4 PE'}];
  const matched=filterParameters(rows,'   cd3  fl1  ');
  assert.deepEqual(matched,[rows[0]]);
  assert.deepEqual(filterParameters(rows,'  '),rows);
  assert.deepEqual(filterParameters(rows,'fl3'),[]);
  assert.deepEqual(toggleParameters([7,1],matched,true),[7,1,4]);
  assert.deepEqual(toggleParameters([7,1,4],matched,false),[7,1]);
});

test('sample-specific absolute window and overview zoom support older profiles and validate each setting',()=>{
  const legacy={selected:[4,1],current:1,family:'area',overlay:true,percent:null};
  const read=(patch:object)=>readGridPreferences(JSON.stringify({...legacy,...patch}),axes);
  for(const patch of [{maxEvents:0},{fitGrid:true},{maxEvents:50000,overviewZoom:.22},{maxEvents:100000000,overviewZoom:1}]){
    assert.deepEqual(read(patch),{...legacy,...patch});
  }
  for(const patch of [{maxEvents:-1},{maxEvents:2.5},{maxEvents:100000001},{maxEvents:'80'},
    {overviewZoom:.19},{overviewZoom:1.01},{overviewZoom:'0.2'}])assert.deepEqual(read(patch),legacy);
});

test('overview tiles never exceed 64 requests per page and include the last partial row and column',()=>{
  const page=(x:number,y:number)=>squarePage(axes,x,y,OVERVIEW_PAGE_SIZE);
  assert.equal(page(0,0).panels.length,64);
  assert.equal(page(0,0).pages,2);
  const all=[...page(0,0).panels,...page(1,0).panels,...page(0,1).panels,...page(1,1).panels];
  assert.deepEqual(all.map(key).sort(),fullGrid(axes).map(key).sort());
});

test('rectangle spans pages in displayed order, regardless of drag direction or channel ids',()=>{
  const domain=fullGrid(axes), first={x:5,y:6}, last={x:0,y:0};
  const expected=['5:6','5:0','6:6','6:0','0:6','0:0'];
  assert.deepEqual(biVariateRangeKeys(domain,false,first,last),expected);
  assert.deepEqual(biVariateRangeKeys(domain,false,last,first),expected);
  assert.deepEqual(biVariateRangeKeys(domain,false,domain[0],last),domain.map(key));
  assert.deepEqual(biVariateRangeKeys(domain,false,{x:3,y:0},last),[]);
});

test('fixed-X range uses visual columns across a six-tile page and a partial last row',()=>{
  const domain=axes.slice(1).map(({index:y})=>({x:4,y}));
  assert.deepEqual(biVariateRangeKeys(domain,true,domain[7],domain[0]),['4:1','4:7','4:9','4:2','4:6','4:0']);
  assert.deepEqual(biVariateRangeKeys(domain,true,domain[2],domain[7]),['4:7','4:8','4:2','4:5','4:0']);
  assert.deepEqual(biVariateRangeKeys(domain,true,domain[2],{x:4,y:4}),[]);
});

test('keyboard navigation respects row boundaries and incomplete last rows',()=>{
  const move=(index:number,key:string)=>moveGridFocus(index,3,8,key);
  assert.equal(move(2,'ArrowRight'),2);
  assert.equal(move(6,'ArrowLeft'),6);
  assert.equal(move(7,'ArrowRight'),7);
  assert.equal(move(5,'ArrowDown'),5);
  assert.equal(move(4,'ArrowDown'),7);
  assert.equal(move(4,'ArrowUp'),1);
  assert.equal(move(6,'End'),7);
  assert.equal(move(7,'Home'),6);
  assert.equal(moveGridFocus(0,0,0,'ArrowDown'),0);
});

test('manual grid Bi input honors the source range, leaves automatic endpoints alone and rejects invalid numbers',()=>{
  const transform=sourceLogicle(65536,20);
  const view={transform,range:null};
  for(const value of [NaN,Infinity,-2,1.1,2147483648])assert.equal(setGridBelowZero(view,65536,value),undefined);
  for(const channel of [0,1,NaN,Infinity])assert.equal(setGridBelowZero(view,channel,1),undefined);
  assert.equal(setGridBelowZero({...view,transform:linear},65536,45),undefined);
  for(const value of [0,1,20,155,2147483647]){
    const fitted=setGridBelowZero(view,65536,value)!;
    assert.deepEqual(fitted.transform,sourceLogicle(65536,value));
    assert.deepEqual(fitted.logicle_setting?.source,{range:65536,below_zero:value});
    assert.equal(fitted.range,null);
  }
  const old={transform,source:{range:100000,below_zero:20},expired:true};
  assert.deepEqual(setGridBelowZero({...view,logicle_setting:old},65536,20)?.logicle_setting?.source,{range:65536,below_zero:20});
});

const context:GridContext={sampleId:"s3",sample:"Tube",gate:"Small",plotsOnly:false,plotType:"density"};
function summaryFor(extra:Partial<PlotData>,c=context) {
  const data:PlotData={...scatter,sample_id:"s3",total:4000,sample_total:4000,population_total:316,shown:1,...extra};
  const preview:BiVariatePreview={sample_id:"s3",mode:"editing",sample_total:4000,population_total:316,preview_events:40,
    panels:[{x:2,y:extra.histogram?2:3,data}]};
  return gridSummary(preview,extra.histogram?"2:2":"2:3",c,"One",true,false);
}

test("matrix export uses full sample membership for % and the accepted tail for chart counts",()=>{
  const s=summaryFor({scale_counts:{total:40,outside:4}})!;
  assert.deepEqual(gridRows(s,false).map(r=>r[1]),["4,000","316","7.9%","40","36","4"]);
  assert.deepEqual(gridTSV(s,false,false).split("\t").slice(5),["Yes","4000","316","7.9","40","36","4"]);
  const counts=Array(128**2).fill(0);counts[4]=32;
  const grid={size:128,counts,included:32,invalid:2,outside:6};
  assert.equal(summaryFor({event_grid:grid})?.included,32);
  assert.equal(summaryFor({event_grid:{...grid,outside:7}}),undefined);
  assert.equal(summaryFor({histogram:{bins:[],included:28,excluded:12}})?.included,28);
  const contour={grid_size:32,levels:[],lines:[],outliers:[],included:27,excluded:10,population_total:40,transform_excluded:3};
  assert.equal(summaryFor({contour},{...context,plotType:'contour'})?.included,27);
  assert.equal(summaryFor({contour:{...contour,transform_excluded:0}},{...context,plotType:'contour'}),undefined);
});
test("grid counts never infer unavailable events or attach another sample or gate",()=>{
  const scale_counts={total:40,outside:0};
  for(const mismatch of [{available:false},{population_total_is_preview:true},{sample_id:"s2"},{sample_total:3999},
    {population_total:15},{scale_counts:{total:316,outside:4}},{scale_counts:{total:40,outside:41}}])
    assert.equal(summaryFor({scale_counts,...mismatch}),undefined);
  assert.equal(summaryFor({scale_counts},{...context,gate:null}),undefined);
  assert.equal(summaryFor({scale_counts},{...context,sampleId:"s1"}),undefined);
  assert.equal(summaryFor({}),undefined);
});
test("grid text export protects spreadsheet cells and keeps rare populations distinct",()=>{
  const s=summaryFor({scale_counts:{total:40,outside:2}})!;
  const value={...s,sample:" =2+2\tTube",gate:"+label\nX",plot:"@A",population:999999,total:1000000};
  const out=gridTSV(value,true,true).split("\n");
  assert.equal(out.length,2);
  assert.equal(out[0].split("\t").length,out[1].split("\t").length);
  assert.deepEqual(out[1].split("\t").slice(0,3),["' =2+2 Tube","'+label X","'@A"]);
  assert.equal(gridRows(value,false)[2][1],">99.99%");
  assert.equal(gridRows({...value,total:0,population:0},true)[2][1],"—");
});

test('first-visit grid choices map unique exact channel names in target order only',()=>{
  const row=(name:string,index:number,extra:Partial<BiVariateAxis>={}):BiVariateAxis=>
    ({...axes[0],name,index,label:'same marker',...extra});
  const source=[row('D1-H',0),row('D2-H',1),row('D3-H',2)];
  const target=[row('D3-H',0),row('D1-H',2),row('D2-H',4)];
  assert.deepEqual(matchedGridParameters(source,[1,2],target),[0,4]);
  assert.deepEqual(matchedGridParameters(source,[1,2],[...target,row('D2-H',8)]),[0]);
  assert.deepEqual(matchedGridParameters([...source,row('D2-H',7)], [1],target),[]);
  assert.deepEqual(matchedGridParameters(source,[],target),[]);
  for(const other of [row('D1-H',0),row('D2-A',0),row('d2-h',0),row('D2-H ',0),
      row('D2-H',0,{visible:false}),row('D2-H',0,{family:'other'})])
    assert.deepEqual(matchedGridParameters(source,[1],[other]),[]);
  assert.deepEqual(matchedGridParameters([row('D2-H',1,{visible:false})],[1],target),[]);
});

test('default all follows a wider panel but a matched subset survives narrower panels and profile restore',()=>{
  const source = [0,1,2].map(index=>({...axes[0],name:"C"+index,index,family:"area" as const,visible:true}));
  const small = source.slice(1);
  assert.equal(gridParameterFilter(small,[1,2]),false);
  assert.equal(gridParameterFilter([...small,{...source[0],visible:false}],[1,2]),false);
  assert.equal(gridParameterFilter(source,[1,2]),true);
  const matched = matchedGridParameters(source,[1,2],small);
  assert.deepEqual(matched,[1,2]);
  const prefs={selected:matched,family:"area",current:1,overlay:false,percent:null,filtered:true};
  const saved=readGridPreferences(JSON.stringify(prefs),small)!;
  assert.deepEqual(saved,prefs);
  assert.equal(gridParameterFilter(small,saved.selected,saved.filtered),true);
  assert.deepEqual(matchedGridParameters(small,saved.selected,source),[1,2]);
  assert.equal(gridParameterFilter(small,[]),true);
});

test('fitted matrix respects both dimensions and the 8 by 8 preview ceiling',()=>{
  assert.equal(fitGridZoom(3000,3000,1),1);
  assert.equal(fitGridZoom(280,170,8),.2);
  for(const [w,h,n] of [[1100,730,4],[760,520,3],[960,900,8],[412,600,3]]){
    const zoom=fitGridZoom(w,h,n);
    const px=Math.round(400*zoom);
    assert.ok(zoom>=.2&&zoom<=1);
    assert.ok(28+n*(px+6)<=w&&27+n*(px+23)<=h);
    assert.ok(28+n*(px+10)>w||27+n*(px+27)>h);
  }
  assert.equal(fitGridZoom(1100,1120,24),fitGridZoom(1100,1120,8));
});
