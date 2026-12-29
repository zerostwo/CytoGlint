import test from 'node:test';
import assert from 'node:assert/strict';
import {axisCaptionText,overlayHistogramTicks,axisLimitText,axisMultiplier,axisTickPixel,axisTicksForPlot,linearPreviewTicks,previewAxisTicks,formatAxisTick,layoutAxisTickLabels,plotAxisMultiplier} from '../src/axis-ticks.ts';
import {belowZeroAnchor,belowZeroDrag,belowZeroSource,logicleScale,maxBelowZero,previewBelowZero,sourceLogicle} from '../src/axis-preview.ts';
import {automaticLogicle,splitAxisReset} from '../src/axis-reset.ts';
import type {AxisTick,PlotData,PlotState,PlotSettings,Transform} from '../src/types';

const measure=(text:string)=>({width:text.length*6,height:11});
const tick=(value:number,position=value,major=true):AxisTick=>({value,position,major});
const linear:Transform={type:'linear'};

test('endpoint feedback inverts display units and does not apply a shared multiplier twice',()=>{
  assert.deepEqual(axisLimitText(linear,[-9062000,5196000]),['-9.062×10⁶','5.196×10⁶']);
  assert.deepEqual(axisLimitText({type:'log10'},[-2,6]),['0.01','10⁶']);
  assert.deepEqual(axisLimitText({type:'log10'},[0,3000],true),['0','3×10³']);
  const asinh={type:'asinh' as const,cofactor:150};
  assert.deepEqual(axisLimitText(asinh,[Math.asinh(-0.2),Math.asinh(4)]),['-30','600']);
  const transform=sourceLogicle(262144,850), scale=logicleScale(transform);
  assert.deepEqual(axisLimitText(transform,[scale.forward(-1825),scale.forward(65000)]),['-1.825×10³','6.5×10⁴']);
  assert.deepEqual(axisLimitText(linear,[1.00001,1.00002]),['1.00001','1.00002']);
  assert.deepEqual(axisLimitText({type:'log10'},[0,309]),['1','']);
});

test('raw tick labels preserve signs and small nonzero values without transformed coordinates',()=>{
  assert.equal(formatAxisTick(-0),'0');
  assert.equal(formatAxisTick(-.00000024),'-2.4×10⁻⁷');
  assert.equal(formatAxisTick(100000),'10⁵');
  assert.equal(formatAxisTick(.00125),'0.00125');
  assert.equal(formatAxisTick(1250),'1.25×10³');
  assert.equal(formatAxisTick(Infinity),'');
  assert.ok(!formatAxisTick(Number.MAX_VALUE).includes('Infinity'));
  const labels=layoutAxisTickLabels({ticks:[tick(-1000,.1),tick(0,.3),tick(100000,1)],
    bounds:[0,1],pixels:[70,670],extent:[0,700],scale:1,measure});
  assert.deepEqual(labels.map(item=>item.label),['-10³','0','10⁵']);
  assert.deepEqual(labels.map(item=>item.pixel),[130,250,670]);
});

test('legacy nonlinear axes never masquerade transformed coordinates as raw; histogram counts remain linear',()=>{
  for (const transform of [{type:'log10'},{type:'asinh',cofactor:150},
    {type:'logicle',t:262144,w:.5,m:4.5,a:0}] as Transform[]) {
    assert.deepEqual(axisTicksForPlot(undefined,transform,[0,1]),[]);
    const counts=axisTicksForPlot(undefined,transform,[0,50],true);
    assert.deepEqual(counts.map(item=>item.value),[0,10,20,30,40,50]);
  }
  const backend=[tick(1,0),tick(10,1)];
  assert.equal(axisTicksForPlot(backend,linear,[0,1]),backend);
  assert.deepEqual(axisTicksForPlot([],linear,[0,1]),[]);
  assert.deepEqual(axisTicksForPlot(undefined,linear,[2,2]),[]);
});

test('CSS-scaled thumbnail labels recull at unchanged internal dimensions and retain marks separately',()=>{
  const ticks=[tick(-1000,-1),tick(0),tick(10,.2),tick(100,.4),tick(1000,.6),tick(10000,.8),tick(100000,1)];
  const options={ticks,bounds:[-1,1] as const,pixels:[70,172] as const,extent:[0,200] as const,measure};
  const normal=layoutAxisTickLabels({...options,scale:1});
  const small=layoutAxisTickLabels({...options,scale:.4});
  assert.ok(small.length<normal.length);
  assert.ok(small.some(item=>item.tick.value===100000),'raw maximum wins collision');
  assert.ok(small.some(item=>item.tick.value===0),'zero wins neighboring decades');
  for (const labels of [normal,small]) for(let i=1;i<labels.length;i++)
    assert.ok(labels[i].start-labels[i-1].end>=6-1e-10);
  assert.equal(ticks.length,7,'label layout does not remove ticks');
  assert.deepEqual(layoutAxisTickLabels({...options,scale:0}),[]);
});

test('measured glyph widths affect collisions instead of estimated string length',()=>{
  const options={ticks:[tick(1111,0),tick(8888,1)],bounds:[0,1] as const,
    pixels:[40,90] as const,extent:[0,140] as const,scale:1};
  const narrow=layoutAxisTickLabels({...options,measure:()=>({width:20,height:11})});
  const wide=layoutAxisTickLabels({...options,measure:()=>({width:60,height:11})});
  assert.equal(narrow.length,2);
  assert.equal(wide.length,1);
  assert.equal(wide[0].tick.value,8888);
});

test('vertical histogram count labels use measured height and inverted screen positions',()=>{
  const ticks=axisTicksForPlot(undefined,{type:'log10'},[0,100],true);
  const labels=layoutAxisTickLabels({ticks,bounds:[0,100],pixels:[142,24],
    extent:[14,152],scale:1,vertical:true,measure});
  assert.equal(labels.length,6);
  assert.equal(labels[0].label,'100');
  assert.equal(labels[0].pixel,24);
  assert.equal(labels[5].label,'0');
  assert.equal(labels[5].pixel,142);
  const smaller=layoutAxisTickLabels({ticks,bounds:[0,100],pixels:[142,24],
    extent:[14,152],scale:.4,vertical:true,measure});
  assert.ok(smaller.length<labels.length);
});

test('nearby raw ticks increase precision rather than produce identical labels',()=>{
  const labels=layoutAxisTickLabels({ticks:[tick(1.00001,0),tick(1.00002,1)],bounds:[0,1],
    pixels:[70,570],extent:[0,640],scale:1,measure});
  assert.deepEqual(labels.map(item=>item.label),['1.00001','1.00002']);
});

test('minor, invalid and out-of-viewport ticks receive no labels; major decades outrank ordinary values',()=>{
  const ticks=[tick(0,-1),tick(4,.1,false),tick(NaN,.2),tick(10,.5),tick(12,.51),tick(15,2)];
  const labels=layoutAxisTickLabels({ticks,bounds:[0,1],pixels:[70,270],extent:[0,300],scale:1,measure});
  assert.deepEqual(labels.map(item=>item.label),['10']);
});

test('finite extreme endpoints use the same overflow-safe positions for marks and labels',()=>{
  const bounds=[-1e308,1e308] as const,pixels=[70,670] as const;
  assert.equal(axisTickPixel(-1e308,bounds,pixels),70);
  assert.equal(axisTickPixel(0,bounds,pixels),370);
  assert.equal(axisTickPixel(1e308,bounds,pixels),670);
  assert.equal(axisTickPixel(0,bounds,[460,24]),242);
  const labels=layoutAxisTickLabels({ticks:[tick(-1e308),tick(0),tick(1e308)],bounds,pixels,extent:[0,740],scale:1,measure});
  assert.deepEqual(labels.map(item=>item.pixel),[70,370,670]);
  assert.deepEqual(labels.map(item=>item.label),['-10³⁰⁸','0','10³⁰⁸']);
});


test('linear and count axes put a shared power in the title; positions remain unscaled',()=>{
  const bounds=[-1e6,5.196e6] as const;
  const unit=axisMultiplier(bounds,true);
  assert.deepEqual(unit,{factor:1e6,caption:'(10⁶)'});
  assert.deepEqual(axisMultiplier(bounds,false),{factor:1,caption:''});
  assert.deepEqual(axisMultiplier([0,100],true),{factor:1,caption:''});
  assert.deepEqual(axisMultiplier([0,1e-6],true),{factor:1e-6,caption:'(10⁻⁶)'});
  const ticks=[-1e6,0,2e6,5.196e6].map(x=>tick(x));
  const labels=layoutAxisTickLabels({ticks,bounds,pixels:[60,680],scale:1,extent:[0,720],measure,factor:unit.factor});
  assert.deepEqual(labels.map(t=>t.label),['-1','0','2','5.2']);
  assert.deepEqual(labels.map(t=>t.tick),ticks);
  assert.equal(labels[0].pixel,60);
  assert.equal(labels.at(-1)?.pixel,680);
});

test('raw scatter on Asinh shares units without moving its ticks or gates',()=>{
  const transform={type:'asinh',cofactor:150} as const;
  const ticks=[-47000, 0, 250, 608000, 3430000].map(v=>tick(v,Math.asinh(v/150)));
  const bounds=[ticks[0].position,ticks.at(-1)!.position] as const;
  const unit=plotAxisMultiplier(bounds,transform);
  assert.deepEqual(unit,{factor:1e6,caption:'(10⁶)'});
  const labels=layoutAxisTickLabels({ticks,bounds,pixels:[60,780],scale:1,extent:[0,820],measure,factor:unit.factor});
  assert.deepEqual(labels.map(t=>t.label),['-0.047','0','0.00025','0.608','3.43']);
  assert.deepEqual(labels.map(t=>t.pixel),ticks.map(t=>axisTickPixel(t.position,bounds,[60,780])));
  assert.deepEqual(plotAxisMultiplier([0,1.6e6],linear),unit);
  assert.equal(plotAxisMultiplier([0,Math.asinh(1000/150)],transform).caption,'(10³)');
  assert.equal(layoutAxisTickLabels({ticks:[tick(.25,1)],bounds:[0,2],pixels:[60,240],
    extent:[0,300],scale:1,measure,factor:unit.factor})[0].label,'0.00000025');
  assert.equal(plotAxisMultiplier([0,3],transform).caption,'(10³)');
  assert.equal(plotAxisMultiplier([0,2],transform).caption,'');
});

test('log limits use fractional decades when distinct from a regular tick',()=>{
  const transform={type:'log10'} as const;
  const bounds=[2.3,5.1] as const;
  const ticks=previewAxisTicks(transform,...bounds,5);
  const unit=plotAxisMultiplier(bounds,transform);
  assert.deepEqual(unit,{factor:1,caption:''});
  const labels=layoutAxisTickLabels({ticks,bounds,pixels:[60,230],scale:1,extent:[0,250],measure,logarithmic:true});
  assert.deepEqual(labels.map(t=>t.label),['10²·³','10³','10⁴','10⁵·¹']);
  assert.equal(formatAxisTick(10**-1.2,3,true),'10⁻¹·²');
  assert.equal(formatAxisTick(0.999999,3,true),'10⁰');
});

test('nonlinear decade labels use raised exponents with no ambiguous zero',()=>{
  const ticks=[-1000,0,1,10,100,1000,10000,100000,1.7e7].map((x,i)=>tick(x,i));
  const labels=layoutAxisTickLabels({ticks,bounds:[0,8],pixels:[50,850],scale:1,
    extent:[0,900],measure,logarithmic:true});
  assert.deepEqual(labels.map(t=>t.label),['-10³','0','10⁰','10¹','10²','10³','10⁴','10⁵','10⁷·²³']);
  assert.equal(formatAxisTick(1e-7,3,true),'10⁻⁷');
  assert.equal(formatAxisTick(2.31e6,3),'2.31×10⁶');
  assert.equal(formatAxisTick(-1e6),'-10⁶');
});

test('dense grids omit irregular raw extrema without changing bounds or dropping sparse limits',()=>{
  const bounds=[-214593,2572744.732] as const;
  const values=[bounds[0],0,600000,1200000,1800000,2400000,bounds[1]];
  const ticks=values.map(v=>tick(v));
  const opts={ticks,bounds,sourceBounds:bounds,pixels:[230,10] as const,scale:1,
    extent:[0,240] as const,measure,vertical:true,factor:1e6};
  assert.deepEqual(layoutAxisTickLabels(opts).map(i=>i.label),['2.4','1.8','1.2','0.6','0']);
  assert.deepEqual(ticks.map(i=>i.value),values);
  const sparse=layoutAxisTickLabels({...opts,ticks:[ticks[0],ticks[6]]});
  assert.deepEqual(sparse.map(i=>i.label),['2.57','-0.215']);
  const log=layoutAxisTickLabels({...opts,logarithmic:true,vertical:false,factor:1,bounds:[0,1],
    sourceBounds:[0,1],pixels:[40,240],extent:[0,280],
    ticks:[tick(-47803,0),tick(-10000,.02),tick(0,.35),tick(10000,.62),tick(100000,.92),tick(316228,1)]});
  assert.deepEqual(log.map(i=>i.label),['-10⁴','0','10⁴','10⁵']);
});

test('very narrow ranges keep distinct visible labels inside the axis gutter',()=>{
  const ticks=[tick(1234100,0),tick(1234200,1)];
  const options={ticks,bounds:[0,1] as const,pixels:[210,10] as const,extent:[0,220] as const,scale:1,measure};
  const labels=layoutAxisTickLabels({...options,vertical:true,maxWidth:32});
  assert.deepEqual(labels.map(t=>t.label),['1.2342×10⁶','1.2341×10⁶']);
  assert.ok(labels.every(t=>t.rotated && t.start>=0 && t.end<=220));
  assert.deepEqual(ticks.map(t=>t.position),[0,1]);
});

test('expanding a linear range extends the live grid and matches the final multiplier',()=>{
  const lo=-9062000, hi=17844154.29566924;
  const preview=linearPreviewTicks(lo,hi,5);
  assert.deepEqual(preview.filter(t=>t.major).map(t=>t.value),[lo,-5e6,0,5e6,1e7,1.5e7,hi]);
  assert.equal(axisMultiplier([lo,hi],true).caption,'(10⁷)');
  assert.ok(preview.every(t=>t.position===t.value && t.value>=lo && t.value<=hi));
  assert.equal(new Set(preview.map(t=>t.position)).size,preview.length);
  assert.deepEqual(linearPreviewTicks(0,3,3).filter(t=>t.major).map(t=>t.value),[0,1,2,3]);
  assert.deepEqual(linearPreviewTicks(1,1,5),[]);
  assert.deepEqual(linearPreviewTicks(-Infinity,1,5),[]);
});

test('expansion adds raw decades outside the old log window and recomputes zoomed minor marks',()=>{
  const log:Transform={type:'log10'};
  const majors=(lo:number,hi:number)=>previewAxisTicks(log,lo,hi,5).filter(t=>t.major);
  assert.deepEqual(majors(1,3).map(t=>t.value),[10,100,1000]);
  assert.deepEqual(majors(1,6).map(t=>t.value),[10,100,1000,10000,100000,1000000]);
  const zoomed=majors(2.01,2.19);
  assert.deepEqual(zoomed.map(t=>Number(t.position.toFixed(2))),[2.01,2.05,2.1,2.15,2.19]);
  assert.ok(zoomed.every(t=>Math.abs(Math.log10(t.value)-t.position)<1e-12));
  assert.deepEqual(previewAxisTicks(log,-999,0,5),[]);
  assert.deepEqual(previewAxisTicks(log,0,55,3,true),linearPreviewTicks(0,55,3));
});

test('Asinh chooses round raw values and projects them before laying out marks and labels',()=>{
  const transform:Transform={type:'asinh',cofactor:1};
  const bounds=[Math.asinh(.0606),Math.asinh(.808)] as const;
  const engine=[.0606,.341,.808].map(v=>tick(v,Math.asinh(v)));
  const saved=structuredClone(engine);
  const ticks=axisTicksForPlot(engine,transform,bounds);
  assert.deepEqual(ticks.map(t=>t.value),[.1,.2,.3,.4,.5,.6,.7,.8]);
  assert.deepEqual(ticks,previewAxisTicks(transform,...bounds,5));
  assert.deepEqual(engine,saved);
  assert.deepEqual(axisLimitText(transform,bounds),['0.0606','0.808']);
  for (const vertical of [false,true]) {
    const pixels=vertical ? [650,50] as const : [50,650] as const;
    const labels=layoutAxisTickLabels({ticks,bounds,pixels,vertical,asinh:true,
      extent:[0,700],sourceBounds:bounds,scale:1,measure});
    assert.equal(labels.length,8);
    for (const {label,pixel,tick} of labels) {
      const expected=Math.asinh(Number(label));
      assert.equal(tick.position,expected);
      assert.ok(Math.abs(pixel-axisTickPixel(expected,bounds,pixels))<1e-10);
    }
  }
  assert.notEqual(ticks[1].position-ticks[0].position,ticks[2].position-ticks[1].position);
  assert.equal(axisTicksForPlot(engine,transform,bounds,true),engine);
  assert.deepEqual(previewAxisTicks(transform,0,50,5,true),linearPreviewTicks(0,50,5));
  assert.deepEqual(axisTicksForPlot([],transform,bounds),[]);
});

test('Asinh includes raw decades and zero across wide signed ranges, also in compact plots',()=>{
  const transform:Transform={type:'asinh',cofactor:150};
  const ticks=previewAxisTicks(transform,-2,7,3);
  assert.deepEqual(ticks.map(t=>t.value),[-100,0,100,1000,10000,20000,40000,60000,80000]);
  assert.deepEqual(axisTicksForPlot([tick(0)],transform,[-2,7],false,3),ticks);
  assert.ok(ticks.every(t=>t.major && Math.abs(Math.asinh(t.value/150)-t.position)<1e-12));
  assert.ok(previewAxisTicks(transform,-2,8,5).at(-1)!.value>ticks.at(-1)!.value);
  assert.deepEqual(previewAxisTicks(transform,1,1,5),[]);
  assert.deepEqual(previewAxisTicks(transform,0,999,5),[]);
  for(const factor of [1,1e5,1e-6]){
    const bounds=[0,Math.asinh(5*factor/150)] as const;
    const grid=previewAxisTicks(transform,...bounds,5);
    const labels=layoutAxisTickLabels({ticks:grid,bounds,asinh:true,sourceBounds:bounds,
      factor:plotAxisMultiplier(bounds,transform).factor,pixels:[40,1040],scale:1,extent:[0,1100],measure});
    assert.deepEqual(labels.filter(l=>l.tick.value>=factor).map(l=>l.label),['1','2','3','4','5']);
  }
  const decimal=previewAxisTicks(transform,0,Math.asinh(.5/150),5);
  assert.deepEqual(decimal.map(t=>t.value),[0,.1,.2,.3,.4,.5]);
  const panned=previewAxisTicks(transform,Math.asinh(151/150),Math.asinh(249/150),3);
  assert.deepEqual(panned.map(t=>t.value),[160,180,200,220,240]);
});

test('narrow Asinh grids keep the exact value at each tick under a shared multiplier',()=>{
  const transform:Transform={type:'asinh',cofactor:150};
  const bounds=[Math.asinh(1234041/150),Math.asinh(1234145/150)] as const;
  const ticks=previewAxisTicks(transform,...bounds,5);
  const labels=layoutAxisTickLabels({ticks,bounds,asinh:true,sourceBounds:bounds,
    factor:1e6,pixels:[40,600],scale:1,extent:[0,640],measure});
  assert.deepEqual(labels.map(l=>l.label),['1.23406','1.23408','1.2341','1.23412','1.23414']);
  for(const {label,tick} of labels) assert.ok(Math.abs(Number(label)*1e6-tick.value)<1e-8);
});

test('a scatter viewport spanning several orders of magnitude has useful intermediate Asinh marks',()=>{
  const transform:Transform={type:'asinh',cofactor:150};
  const bounds=[Math.asinh(250000/150),Math.asinh(19000000/150)] as const;
  const ticks=previewAxisTicks(transform,...bounds,5);
  assert.deepEqual(ticks.map(t=>t.value),[500000,1000000,2000000,5000000,10000000,15000000]);
  const labels=layoutAxisTickLabels({ticks,bounds,asinh:true,sourceBounds:bounds,
    factor:plotAxisMultiplier(bounds,transform).factor,pixels:[70,235],extent:[2,261],scale:1,measure});
  assert.deepEqual(labels.map(l=>l.label),['0.1','0.2','0.5','1']);
  for(const {label,pixel} of labels) {
    const position=Math.asinh(Number(label)*1e7/150);
    assert.ok(Math.abs(pixel-(70+165*(position-bounds[0])/(bounds[1]-bounds[0])))<1e-10);
  }
});

test('Bi previews match the source transform and place both positive and negative raw ticks',()=>{
  const transform=sourceLogicle(16777216,850);
  assert.ok(Math.abs(transform.t-16779951.307357103)<1e-7);
  assert.ok(Math.abs(transform.w-1.6818567038087722)<1e-12);
  const scale=logicleScale(transform);
  const marks=previewAxisTicks(transform,scale.forward(-1800),scale.forward(1100000),5);
  for(const v of [-1000,-100,0,1,10,100,1000,10000,100000,1000000])
    assert.ok(marks.some(t=>t.major && t.value===v));
  assert.ok(marks.every((t,i)=>!i || t.position>marks[i-1].position));
  assert.ok(marks.every(t=>Math.abs(scale.inverse(t.position)-t.value)<1e-7));
  const custom=logicleScale({type:'logicle',t:262144,w:.5,m:4.5,a:1});
  for(const v of [-1e6,-1e3,-1,0,1,1e3,1e6])
    assert.ok(Math.abs(custom.inverse(custom.forward(v))-v)<1e-7);
});

test('the Bi slider uses only current source values and clamps drag magnitudes',()=>{
  const transform=sourceLogicle(262144,850);
  const setting={transform,source:{range:262144,below_zero:850}};
  assert.equal(belowZeroSource(transform,setting),setting.source);
  assert.equal(belowZeroSource(transform,{...setting,expired:true}),undefined);
  assert.equal(belowZeroSource({...transform,w:.5},setting),undefined);
  assert.equal(belowZeroAnchor(transform),850);
  assert.equal(belowZeroDrag(transform,850,0),850);
  assert.ok(belowZeroDrag(transform,850,.05)>850);
  assert.ok(belowZeroDrag(transform,850,-.05)<850);
  assert.equal(belowZeroDrag(transform,850,-1),0);
  assert.equal(belowZeroDrag(transform,850,10),maxBelowZero);
});

test('Bi changes retain raw viewport endpoints and project points with subpixel accuracy',()=>{
  const from=sourceLogicle(262144,850);
  const settings:PlotSettings={x:0,y:1,x_transform:from,y_transform:from,max_points:20000};
  const original=structuredClone(settings);
  const raw=logicleScale(from);
  const bounds=[raw.forward(-1e4),raw.forward(2e5),0,1];
  const pixels=724;
  for (const magnitude of [0,20,5000,1000000]) {
    const preview=previewBelowZero('x',magnitude,262144,settings,bounds,pixels,false)!;
    const next=logicleScale(preview.bi!.transform);
    const [lo,hi]=preview.x!;
    assert.ok(Math.abs(next.inverse(lo)+1e4)<1e-6);
    assert.ok(Math.abs(next.inverse(hi)-2e5)<1e-6);
    assert.equal(preview.y,undefined);
    for(let i=0;i<=400;i++) {
      const x=bounds[0]+(bounds[1]-bounds[0])*i/400;
      const [u,v]=preview.bi!.project([x,.25]);
      const reference=next.forward(raw.inverse(x));
      assert.ok(Math.abs(u-reference)*pixels/(hi-lo)<=.25);
      assert.equal(v,.25);
    }
  }
  assert.deepEqual(settings,original);
  const same={...settings,y:0};
  assert.ok(previewBelowZero('x',200,262144,same,bounds,pixels,false)?.y);
  assert.equal(previewBelowZero('x',200,262144,same,bounds,pixels,true)?.y,undefined);
  assert.equal(previewBelowZero('x',200,0,settings,bounds,pixels,false),null);
});

test('a decade at an inverse-transformed limit cannot inflate the precision of every label',()=>{
  const ticks=[tick(9.99999999999999,0),tick(10,1e-15),tick(100,.25),tick(1000,.5),tick(10000,.75),tick(100000,1)];
  const labels=layoutAxisTickLabels({ticks,bounds:[0,1],sourceBounds:[0,1],pixels:[66,287],scale:1,
    extent:[0,306],measure,logarithmic:true});
  assert.deepEqual(labels.map(t=>t.label),['10¹','10²','10³','10⁴','10⁵']);
});

function resetFixture(values:number[]) {
  const t=sourceLogicle(262144,850);
  const {forward}=logicleScale(t);
  const plot:PlotState={id:'p',kind:'scatter',name:'Bi',visible:true,order:1,
    selected_gate_id:'unrelated',population_gate_id:'current',axis_ranges:{x:[-100,5000],y:[-80,2000]},
    settings:{x:0,y:1,x_transform:t,y_transform:t,max_points:20000}};
  const data:PlotData={plot_id:'p',total:values.length*2,shown:values.length,population_total:values.length,
    bounds:[0,1,0,1],points:values.map(n=>[forward(n),forward(n/2),false]),indices:values.map((_,i)=>2*i)};
  return {plot,data};
}

test('Bi reset refits the lower limit of one axis from all events in this population, retaining its maximum',()=>{
  const {plot,data}=resetFixture(Array.from({length:4000},(_,i)=>i<200?-i-1:1));
  const edit=automaticLogicle('x',plot,data);
  assert.deepEqual(splitAxisReset(edit),{axis_ranges:{x:[-380,5000],y:[-80,2000]},logicle:{axis:'x',mode:'automatic'}});
  assert.deepEqual(automaticLogicle('y',plot,data).resetRanges,{x:[-100,5000],y:[-190,2000]});
  assert.deepEqual(plot.axis_ranges,{x:[-100,5000],y:[-80,2000]});
  assert.equal(data.points[0][2],false);
});

test('Bi display minimum rounds ties to even and respects rare tails and reversed ranges',()=>{
  for (const [input,expected] of [[[-1.25],-2],[[-1.75],-4],[[-10_000],-20_000],[[0,1],0],
    [[-100,...Array(4999).fill(3)],0]] as [number[],number][]) {
    const {plot,data}=resetFixture(input);
    assert.deepEqual(automaticLogicle('x',plot,data).resetRanges?.x,[expected,5000]);
  }
  const {plot,data}=resetFixture([1]);
  plot.axis_ranges!.x=[-100,-50];
  assert.deepEqual(automaticLogicle('x',plot,data).resetRanges?.x,[-100,-50]);
  plot.axis_ranges!.x=null;
  data.raw_bounds=[-100,0.1,1,50];
  assert.deepEqual(automaticLogicle('x',plot,data).resetRanges?.x,[0,1]);
});

test('Bi reset never estimates negative tails from previews, incomplete points, other plots or histogram bins',()=>{
  const {plot,data}=resetFixture([-5,10]);
  for (const patch of [{bounds_is_preview:true},{plot_id:'q'},{population_total:3},{indices:[0,0]},
    {indices:[-1,2]},{indices:undefined},{indices:[1,4]},{shown:0},{points:[[NaN,0,false],[1,2,true]]}] as Partial<PlotData>[]) {
    assert.deepEqual(automaticLogicle('x',plot,{...data,...patch}).resetRanges,{x:null,y:[-80,2000]});
  }
  plot.kind='histogram';
  assert.deepEqual(automaticLogicle('x',plot,data).resetRanges,{x:null,y:[-80,2000]});
  assert.deepEqual(automaticLogicle('y',plot,data),{axis:'y',mode:'automatic'});
});

test('reset metadata stops at the bridge and explicit ranges, manual edits and legacy requests retain precedence',()=>{
  const {plot,data}=resetFixture([-10]);
  const edit=automaticLogicle('x',plot,data);
  const logicle={axis:'x',mode:'automatic'} as const;
  assert.deepEqual(splitAxisReset(edit,plot.axis_ranges),{logicle,axis_ranges:plot.axis_ranges});
  assert.deepEqual(splitAxisReset(edit,undefined,{x:[1,2]}),{logicle,axis_ranges:undefined});
  for (const intent of [undefined,logicle,{axis:'x',mode:'below_zero',magnitude:5},{axis:'y',mode:'restore'}] as const)
    assert.deepEqual(splitAxisReset(intent),{logicle:intent,axis_ranges:undefined});
});

test('a long or hidden axis name never discards a shared multiplier',()=>{
  const width=(s:string)=>Array.from(s).length;
  assert.equal(axisCaptionText('','(10⁴)',2,width),'(10⁴)');
  assert.equal(axisCaptionText('FSC-A','(10⁴)',11,width),'FSC-A (10⁴)');
  assert.equal(axisCaptionText('FSC-A · marker','(10⁴)',12,width),'FSC-A… (10⁴)');
  assert.equal(axisCaptionText('FSC-A · marker','(10⁴)',6,width),'(10⁴)');
  assert.equal(axisCaptionText('标记🔬名称','',4,width),'标记🔬…');
  assert.equal(axisCaptionText('','',22,width),'');
  const shared = 'Very long marker '.repeat(5);
  for (const detector of ['FL1-A','FL2-A']) {
    const caption=axisCaptionText(shared+'('+detector+')*','(10⁴)',28,width);
    assert(caption.startsWith('Very')&&caption.endsWith('('+detector+')* (10⁴)')&&width(caption)<=28);
  }
});

test('offsets preserve one full-height scale and do not multiply displayed counts',()=>{
  for(const peak of [1, 82, 100, 4512]){
    const expected=linearPreviewTicks(0,peak,5);
    for(let n=1;n<=8;n++)for(const shift of [0,0.5,1]){
      const factor=1+(n-1)*shift;
      const ticks=overlayHistogramTicks({peak,factor});
      assert.deepEqual(ticks.map(t=>t.value), expected.map(t=>t.value));
      assert.equal(ticks.filter(t=>t.value===0).length,1);
      assert.equal(ticks.at(-1)?.position,peak*factor);
      for (const t of ticks){
        const pixel=axisTickPixel(t.position,[0,peak*factor],[296,24]);
        assert(Math.abs(pixel-(296-t.value/peak*272))<1e-8);
      }
    }
  }
});

test('normalized offsets show percent units on numbers when the title is hidden',()=>{
  for(const factor of [1,1.5,2,3,4.5,8]){
    const options={ticks:overlayHistogramTicks({peak:100,factor}),
      bounds:[0,100*factor],pixels:[296,24],scale:1,vertical:true,
      measure,extent:[14,306],maxWidth:38} as const;
    for(const percent of [true,false]){
      const labels=layoutAxisTickLabels({...options,percent});
      assert.deepEqual(labels.map(t=>t.label),[100,80,60,40,20,0].map(v=>String(v)+(percent?'%':'')));
      assert(labels.every((t,i)=>!i||t.start>=labels[i-1].end+6));
    }
  }
});

test('the upper limit and shared count multiplier belong to a single layer',()=>{
  const peak=4512, factor=4;
  const ticks=overlayHistogramTicks({peak,factor});
  const unit=axisMultiplier([0,peak],true);
  assert.equal(unit.caption,'(10³)');
  const labels=layoutAxisTickLabels({ticks,bounds:[0,peak*factor],pixels:[600,0],vertical:true,
    factor:unit.factor,scale:1,measure,extent:[-10,610],maxWidth:50});
  assert(labels.every(t=>!t.label.includes('%')&&Number(t.label)<5));
  assert.deepEqual(labels.map(t=>t.label),['4.51','4','3','2','1','0']);
});

test("shorten only the crowded axis and keep a shared power with its detector", () => {
  const width = (s: string) => Array.from(s).length;
  for (const scale of ["Linear", "线性"]) {
    const name = "FL1-A · BV650 CD45";
    const title = name + " / " + scale;
    assert.equal(axisCaptionText(title, "(10⁴)", 60, width), title + " (10⁴)");
    assert.equal(axisCaptionText(title, "(10⁴)", 24, width), name + " (10⁴)");
    const long = name + " · " + "参考 🔬 ".repeat(18) + " / " + scale;
    const text = axisCaptionText(long, "(10⁴)", 26, width);
    assert.ok(text.startsWith(name) && text.endsWith("… (10⁴)") && width(text) <= 26);
    assert.doesNotMatch(text, /[\ud800-\udfff]/u);
  }
});

test("repeated stains retain detector, index, gain and multiplier in compact outputs", () => {
  const width = (s: string) => Array.from(s).length;
  const shared = "Same very long marker ".repeat(5);
  for (const suffix of [" · A (FL1-A) #2*", " · A (FL2-A) #3*"]) {
    const short = axisCaptionText(shared + suffix, "(10⁻⁶)", 20, width);
    assert.equal(short,suffix.slice(5) + " (10⁻⁶)");
    const normal = axisCaptionText(shared + suffix, "(10⁻⁶)", 40, width);
    assert.ok(normal.includes("…") && normal.endsWith(suffix + " (10⁻⁶)") && width(normal) <= 40);
  }
});

test("narrow captions never turn CD45 into CD4 in either detector position", () => {
  const width = (s: string) => Array.from(s).length;
  for (const title of [
    "FL1-A · BV650 CD45 · reference control / Linear",
    "BV650 CD45 · reference control · A (FL1-A)",
  ]) {
    for (let span = 6; span <= 42; span++) {
      const caption = axisCaptionText(title, "(10⁴)", span, width);
      assert.ok(width(caption) <= span && caption.endsWith("(10⁴)"), caption);
      assert.doesNotMatch(caption, /CD4…|BV6(?:5)?…/u);
      if (span >= 24) assert.ok(caption.includes("CD45") && caption.includes("FL1-A"), caption);
    }
  }
});
