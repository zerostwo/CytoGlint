import { eventPercentLabel, formatEventPercent, formatEventShare, formatFieldValue } from '../src/display-number.ts';
import { getLocale, setLocale } from '../src/locale-store.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {dataToPixel,pixelToData,transformMatches,gateMatches,formatNumber,gateHandles,resizeGate} from '../src/plot-math.ts';
import {dependentGates,populationCsv,gateRows,gateTableCsv} from '../src/population-table.ts';
import {draggedOffset,labelAt,labelBox} from '../src/gate-labels.ts';
import type {Gate,PlotSettings,Sample,Statistic} from '../src/types';

test('label hits follow paint order and yield only to the visible part of a resize handle',()=>{
  const area={left:10,top:5,width:200,height:160};
  const a=labelBox('a',[40,20],60,20,area);
  const b=labelBox('b',[50,20],44,20,area);
  assert.equal(labelAt([a,b],[43,30]),undefined);
  assert.equal(labelAt([a,b],[44,30]),a);
  assert.equal(labelAt([a,b],[68,32]),b);
  assert.equal(labelAt([a,b],[68,32],[[64,32]]),undefined);
  assert.equal(labelAt([a,b],[68,32],[[62,32]]),b);
  const large=labelBox('c',[40,20],80,36,area);
  assert.equal(labelAt([a,large],[112,57]),large);
  assert.equal(labelAt([a,large],[112,61]),undefined);
});

test('label drags use CSS pixels, ignore jitter and follow gate movement and resizing of the plot',()=>{
  const area={left:10,top:5,width:200,height:160};
  const box=labelBox('g',[30.5,50.25],45,20,area);
  const drag={box,pointerId:1,start:[50,60] as const};
  assert.equal(draggedOffset(drag,[54,60],area),undefined);
  const offset=draggedOffset(drag,[90,40],area);
  assert.deepEqual(offset,[.2,-.125]);
  const moved=labelBox('g',[40.5,50.25],45,20,{...area,width:400,height:320},offset);
  assert.equal(moved.left,124.5);
  assert.equal(moved.top,14.25);
});

test('a label clamped against the edge remains draggable from its visible position',()=>{
  const area={left:10,top:5,width:200,height:160};
  const box=labelBox('g',[206,150],60,20,area);
  assert.deepEqual([box.left,box.top],[140,145]);
  const drag={box,pointerId:2,start:[150,155] as const};
  const move=(x:number,y:number)=>labelBox('g',box.anchor,60,20,area,draggedOffset(drag,[x,y],area));
  assert.equal(move(142,150).left,132);
  assert.equal(move(-800,600).left,10);
  assert.equal(move(-800,600).top,145);
});

test('canvas coordinates invert screen y and round-trip signed transformed values',()=>{
  const bounds=[-100,500,-20,60],area={left:70,top:24,width:600,height:400};
  assert.deepEqual(dataToPixel([-100,60],bounds,area),[70,24]);
  assert.deepEqual(dataToPixel([500,-20],bounds,area),[670,424]);
  assert.deepEqual(pixelToData([370,224],bounds,area),[200,20]);
  for(const point of [[-30,-15],[333,17],[0,0]]as [number,number][]){const back=pixelToData(dataToPixel(point,bounds,area),bounds,area);assert.ok(Math.abs(back[0]-point[0])<1e-10);assert.ok(Math.abs(back[1]-point[1])<1e-10);}
});
test('gates disappear when axes or any transform parameter differ',()=>{
  const settings:PlotSettings={x:0,y:1,x_transform:{type:'logicle',t:262144,w:.5,m:4.5,a:0},y_transform:{type:'asinh',cofactor:150},max_points:10000};
  const gate={...settings,id:'p1',name:'P1',parent_id:null,count:12,percent_parent:10,percent_total:10,shape:{type:'rectangle',x_min:0,x_max:1,y_min:0,y_max:1}}as Gate;
  assert.equal(gateMatches(gate,settings),true);
  assert.equal(gateMatches(gate,{...settings,x:2}),false);
  assert.equal(gateMatches(gate,{...settings,y_transform:{type:'asinh',cofactor:200}}),false);
  assert.equal(gateMatches(gate,{...settings,x_transform:{type:'logicle',t:262144,w:1,m:4.5,a:0}}),false);
  assert.equal(gateMatches(gate,{...settings,x_transform:{type:'linear'}}),false);
  assert.equal(transformMatches({type:'logicle',t:262144,w:.5,m:4.5,a:0},{a:0,m:4.5,w:.5,t:262144,type:'logicle'}),true);
});
test('nonfinite statistics remain missing, including null from JSON',()=>{
  for(const value of [null,undefined,NaN,Infinity,-Infinity])assert.equal(formatNumber(value),'—');
  assert.equal(formatNumber(0),'0');assert.equal(formatNumber(1000),'1,000');
});

test('gate handles keep the opposite edge, polygon vertices and rotated ellipse axes',()=>{
  const rect={type:'rectangle' as const,x_min:1,x_max:4,y_min:2,y_max:7};
  assert.deepEqual(resizeGate(rect,0,[6,4]),{...rect,x_min:4,x_max:6,y_min:4});
  assert.deepEqual(resizeGate({type:'range',min:3,max:7},1,[2,3]),{type:'range',min:2,max:3});
  assert.deepEqual(resizeGate({type:'polygon',vertices:[[1,1],[5,1],[2,4]]},1,[4,2]),
    {type:'polygon',vertices:[[1,1],[4,2],[2,4]]});
  const ellipse={type:'ellipse' as const,cx:1,cy:1,rx:2,ry:3,angle:Math.PI/2};
  assert.equal(gateHandles(ellipse,0)[0][1],3);
  assert.deepEqual(resizeGate(ellipse,0,[1,5]),{...ellipse,rx:4});
  assert.equal(formatNumber(1000001,0),'1,000,001');
});

test('parent picker excludes owned geometry and its transitive logical dependents',()=>{
  const gates=[{id:'c',logic:{left_id:'b',right_id:'other'}},{id:'b',parent_id:'a'},{id:'a',owner_plot_id:'p'},{id:'other'}] as Gate[];
  assert.deepEqual([...dependentGates(gates,'p')],['a','b','c']);
});

test('statistics CSV preserves counts, ratio CV, missing values and quoted labels',()=>{
  const sample={id:'s1',name:'=mock',events:100,channels:[{label:'A,"B"'},{label:'C'}],gates:[],compensated:false} as unknown as Sample;
  const gate={id:'g1',name:'P1',count:42,percent_parent:42,percent_total:42} as Gate;
  const rows=populationCsv(sample,gate,[{channel:'FSC',count:42,valid_count:41,mean:-1.5,cv:-0.15},
    {channel:'SSC',available:false,unavailable_reason:'missing',count:0}] as Statistic[]).split('\r\n');
  assert.ok(rows[1].includes('"\'=mock",100,"current",false,"g1","P1",,"All events",100,42,42,42'));
  assert.ok(rows[1].includes('"A,""B""",true,,42,41,-1.5,,,-0.15,'));
  assert.ok(rows[2].endsWith('false,"missing"'+','.repeat(15)));
});

test('batch counts resolve repeated gate labels within each sample and preserve unavailable parents',()=>{
  const sample=(id:string,count:number|null)=>({id,name:'same',events:400,location:{plate:'=plate',well:'A2'},gates:[
    {id:'p'+id,name:'P',count,parent_id:null},
    {id:'c'+id,name:'C',count:12,parent_id:'p'+id}
  ]}) as Sample;
  const inputs=[sample('A',130),sample('B',60),sample('C',null)];
  assert.deepEqual(gateRows(inputs).map(row=>row.denominator),[400,130,400,60,400,null]);
  assert.ok(gateTableCsv(inputs).includes('"\'=plate"'));
});

test('NCF compatibility statistics have separate CSV columns for the same events',()=>{
  const sample={id:'s',name:'test',events:20,channels:[{label:'A'}],gates:[]} as unknown as Sample;
  const rows=populationCsv(sample,undefined,[{channel:'FSC',count:20,mean:1.08,p95:89,
    ncf_156:{mean:1.08000004,p95:87}} as Statistic]).split('\r\n');
  const fields=rows[0].split(','), data=rows[1].split(',');
  assert.equal(fields.length,data.length);
  assert.equal(data[fields.indexOf('mean')],'1.08');
  assert.equal(data[fields.indexOf('p95')],'89');
  assert.equal(data[fields.indexOf('ncf_156_mean')],'1.08000004');
  assert.equal(data[fields.indexOf('ncf_156_p95')],'87');
});


test('compact readouts preserve signs, small non-zero measurements and integer event counts', (t) => {
  const original = getLocale();
  t.after(() => setLocale(original, null));
  for (const locale of ['zh-CN', 'en-US'] as const) {
    setLocale(locale, null);
    assert.equal(formatNumber(-0), '0');
    assert.equal(formatNumber(-2.456789), '-2.46');
    assert.equal(formatNumber(12345.60000000001), '12,345.6');
    assert.equal(formatNumber(0.00125), '0.0013');
    assert.equal(formatNumber(-0.00000024), '-2.4×10⁻⁷');
    assert.equal(formatNumber(1765078, 0), '1,765,078');
    assert.equal(formatNumber(1200000), '1.2×10⁶');
  }
});

test('field presentation preserves blank and invalid edits and distinguishes narrow axis ranges', () => {
  assert.equal(formatFieldValue(''), '');
  assert.equal(formatFieldValue('1765078', undefined, 0), '1,765,078');
  assert.equal(formatFieldValue('12.5', undefined, 0), '12.5');
  assert.equal(formatFieldValue('-'), '-');
  assert.equal(formatFieldValue('1e'), '1e');
  assert.equal(formatFieldValue('0.10000000000000003'), '0.1');
  assert.equal(formatFieldValue('-5196123.456'), '-5.1961×10⁶');
  for (const pair of [['1.00001', '1.00002'], ['5196123.45', '5196123.46'], ['-1e-8', '-1.0001e-8']]) {
    assert.notEqual(formatFieldValue(pair[0], pair[1]), formatFieldValue(pair[1], pair[0]));
  }
});

test('population shares distinguish rare, absent, missing and complete results', () => {
  assert.equal(formatEventShare(1, 1_000_000), '10⁻⁴%');
  assert.equal(formatEventShare(3, 100_000), '0.003%');
  assert.equal(formatEventShare(999_999, 1_000_000), '>99.99%');
  assert.equal(formatEventShare(9999, 10_000), '99.99%');
  assert.equal(formatEventShare(1, 3), '33.33%');
  assert.equal(formatEventShare(1, 4), '25%');
  assert.equal(formatEventShare(0, 3), '0%');
  assert.equal(formatEventShare(3, 3), '100%');
  for (const count of [undefined, -1, NaN, 1.5, 4]) assert.equal(formatEventShare(count, 3), '—');
  for (const total of [NaN, 0, -1, Infinity]) assert.equal(formatEventShare(0, total), '—');
});

test('only exact zero and all-event boundaries may appear as 0 and 100 percent', () => {
  const part = 100 * 32767 / 32768;
  assert.equal(eventPercentLabel(part, 1), '>99.9%');
  assert.equal(formatEventPercent(part, 2), '>99.99');
  assert.equal(formatEventPercent(part, 4), '99.9969');
  assert.equal(eventPercentLabel(99.999, 0), '>99%');
  assert.equal(eventPercentLabel(0.02, 0), '<1%');
  assert.equal(eventPercentLabel(0, 0), '0%');
  assert.equal(eventPercentLabel(100, 0), '100%');
  for (const n of [NaN, Infinity, -1, 101, null, undefined]) assert.equal(eventPercentLabel(n), '—');
  assert.equal(formatNumber(part), '100');
});
