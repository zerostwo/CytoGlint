import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const server=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom'});
after(()=>server.close());
const {default:Controls,spectrumConfigError}=await server.ssrLoadModule('/src/SpectrumControls.tsx');
const {default:Plot}=await server.ssrLoadModule('/src/SpectrumPlot.tsx');
const {defaultFormat}=await server.ssrLoadModule('/src/plot-format.ts');
const {spectrumPalette,spectrumDetectors,moveSpectrumDetector,spectrumCell,spectrumColor,moveSpectrumEndpoint,spectrumMarkerEditable,spectrumMarkerVisibility,spectrumEmissionColumn}=await server.ssrLoadModule('/src/spectrum-plot.ts');
const {translateDiagnostic,translate}=await server.ssrLoadModule('/src/i18n-core.ts');
const {setLocale}=await server.ssrLoadModule('/src/locale-store.ts');
const channel=name=>({name,label:name,range:10000});
const sample={id:'sample',original_channels:['FSC-H','SSC-A','Time-H','D1-H','D2-H','D1-A','D2-A'].map(channel),channels:[channel('Derived-H')],gates:[{id:'neg',name:'Negative population',x:3,shape:{type:'range',min:1,max:2}},{id:'pos',name:'Positive population',x:3,shape:{type:'range',min:4,max:8}}],plots:[]};
const config={detectors:['D2-H','D1-H'],family:'height',mode:'original',y_transform:{type:'linear'},y_range:null,markers:{emission_detector:'D1-H',negative_gate_id:'neg',positive_gate_id:'pos'}};
const renderControls=(value=config,extra={})=>renderToStaticMarkup(createElement(Controls,{sample,value,busy:false,onClose(){},onReview:async()=>null,onApply:async()=>true,...extra}));
const marker=(role,range)=>({gate_id:role==='negative'?'neg':'pos',role,detector_index:1,range,available:true,unavailable_reason:null});
const data={available:true,bounds:[0,2,0,10],points:[],total:12,shown:0,population_total:12,spectrum:{detectors:config.detectors,y_edges:[0,5,10],counts:[[2,10],[11,1]],color_indices:[[1,50],[50,1]],included:[12,12],excluded:[0,0],ticks:[{value:0,label:'0'},{value:10,label:'10000'}],markers:[marker('negative',[-5,-1]),marker('positive',[4,8])]}};
const renderPlot=(value=data,disabled=false)=>renderToStaticMarkup(createElement(Plot,{data:value,disabled,onRange(){},onSelect(){},onOpenGate(){}}));

test('Spectrum catalog uses unique raw fluorescence names in the requested family, never derived channels',()=>{
 assert.deepEqual(spectrumDetectors(sample.original_channels,'height'),['D1-H','D2-H']);
 assert.deepEqual(spectrumDetectors(sample.original_channels,'area'),['D1-A','D2-A']);
 assert.deepEqual(spectrumDetectors([...sample.original_channels,channel('D1-H')],'height'),['D2-H']);
 const order=['D2-H','D1-H'];assert.deepEqual(moveSpectrumDetector(order,1,-1),['D1-H','D2-H']);assert.deepEqual(order,['D2-H','D1-H']);
 assert.deepEqual(moveSpectrumDetector(order,0,-1),order);
});

test('configuration validation retains H/A gate units and rejects incompatible repairs until explicit',()=>{
 assert.equal(spectrumConfigError(config,sample),null);
 assert.equal(spectrumConfigError({...config,family:'area'},sample),'spectrum.chooseDetectors');
 assert.equal(spectrumConfigError({...config,family:'area',detectors:['D1-A']},sample),'spectrum.invalidMarkers');
 assert.equal(spectrumConfigError({...config,family:'area',detectors:['D1-A'],markers:{...config.markers,emission_detector:'D1-A'}},sample),'spectrum.invalidMarkers');
 assert.equal(spectrumConfigError({...config,family:'area',detectors:['D1-A'],markers:null},sample),null);
 assert.equal(spectrumConfigError({...config,markers:{...config.markers,positive_gate_id:'neg'}},sample),'spectrum.invalidMarkers');
 assert.equal(spectrumConfigError({...config,y_transform:{type:'log10'},y_range:[0,100]},sample),'spectrum.invalidRange');
 assert.equal(spectrumConfigError({...config,y_transform:{type:'logicle',t:100,w:3,m:4,a:0}},sample),'spectrum.invalidTransform');
 assert.equal(spectrumConfigError({...config,y_range:[NaN,100]},sample),'spectrum.invalidRange');
});

test('Spectrum settings preserve persisted detector order, palette, raw range and linked IDs; new dialog starts without inferred selection',()=>{
 const html=renderControls({...config,mode:'smooth',y_range:[-100,10000]});
 assert.ok(html.indexOf('<span>D2-H</span>')<html.indexOf('<span>D1-H</span>'));
 assert.match(html,/<option value="smooth" selected="">Smooth<\/option>/);
 assert.match(html,/aria-label="Minimum raw intensity" value="-100"/);
 assert.match(html,/<option value="neg" selected="">Negative population<\/option>/);
 assert.match(html,/<option value="pos" selected="">Positive population<\/option>/);
 assert.ok(!html.includes('Derived-H'));assert.ok(!html.includes('<option value="FSC-H"'));
 assert.match(renderControls(null),/Choose at least one unique original detector/);
 assert.match(renderControls(null),/<ol class="spectrum-detector-list"><\/ol>/);
 assert.match(renderControls(config,{busy:true}),/<fieldset disabled="">/);
});

test('endpoint edits clamp only the moved endpoint and never swap gates or rewrite the other clipped endpoint',()=>{
 const range=[-5,8];assert.deepEqual(moveSpectrumEndpoint(range,1,20,[0,10]),[-5,10]);assert.deepEqual(range,[-5,8]);
 assert.deepEqual(moveSpectrumEndpoint([1,8],0,-20,[0,10]),[0,8]);
 assert.equal(moveSpectrumEndpoint([1,8],0,9,[0,10]),null);
 assert.equal(moveSpectrumEndpoint([1,8],1,NaN,[0,10]),null);
 assert.equal(spectrumMarkerEditable(marker('positive',[4,8]),2),true);
 assert.equal(spectrumMarkerEditable({...marker('positive',[4,8]),available:false},2),false);
 assert.equal(spectrumMarkerEditable({...marker('positive',[4,8]),detector_index:2},2),false);
});

test('renderer uses supplied categorical bins and palette indices without rebucketing or per-view normalization',()=>{
 assert.deepEqual(spectrumCell(.5,0,2,[0,5,10]),[0,0]);assert.deepEqual(spectrumCell(1.8,10,2,[0,5,10]),[1,1]);assert.deepEqual(spectrumCell(.1,5,2,[0,5,10]),[0,1]);
 for(const [x,y] of [[-1,0],[2,0],[0,-1],[0,11]])assert.equal(spectrumCell(x,y,2,[0,5,10]),null);
 assert.equal(spectrumColor(0),'#ffffff');assert.equal(spectrumColor(1),'hsl(240,90%,50%)');assert.equal(spectrumColor(50),'hsl(0,90%,50%)');
 assert.equal(spectrumColor(500),spectrumColor(50));
});

test('spectrum palette indexes preserve engine levels across custom, gray and default ramps',()=>{
 const raw=spectrumPalette(defaultFormat);
 assert.equal(raw.length,51);
 assert.deepEqual(raw,Array.from({length:51},(_,i)=>spectrumColor(i)));
 const custom=spectrumPalette({...defaultFormat,gradient:'custom',background:'#aabbcc',cold:'#0099ff',hot:'#ff9900'});
 assert.equal(custom[0],'#aabbcc');assert.equal(custom[1],'rgb(0,153,255)');assert.equal(custom[50],'rgb(255,153,0)');
 assert.equal(new Set(custom).size,51);
 const gray=spectrumPalette({...defaultFormat,gradient:'gray'});
 assert.equal(gray[1],'rgb(223,223,223)');assert.equal(gray[50],'rgb(17,17,17)');
});

test('spectrum title, grid and axes are optional without changing detector marker geometry',()=>{
 const render=format=>renderToStaticMarkup(createElement(Plot,{
   data,disabled:true,titleText:'Spectrum 1',format,onRange(){},onOpenGate(){}
 }));
 const plain=render(defaultFormat);
 const styled=render({...defaultFormat,grid:true,gridColor:'#721ffc',frame:false,title:true,objects:{xTicks:{font:'Georgia',weight:3}}});
 assert.doesNotMatch(plain,/Spectrum 1|spectrum-grid|Georgia/);
 assert.match(styled,/>Spectrum 1<\/text>/);
 assert.match(styled,/class="spectrum-grid"/);
 assert.match(styled,/stroke="#721ffc"/);
 assert.match(styled,/stroke-weight="3"|stroke-width="3"/);
 assert.match(styled,/Georgia/);
 const positions=text=>text.match(/aria-valuenow="[^"]+"/g);
 assert.deepEqual(positions(styled),positions(plain));
});

test('spectrum export builds annotation geometry at the requested size without a screenshot canvas',()=>{
 const html=renderToStaticMarkup(createElement(Plot,{
   data,disabled:true,exportSize:{width:640,height:640},onRange(){},onOpenGate(){}
 }));
 assert.match(html,/viewBox="0 0 640 640"/);
 assert.match(html,/stroke="#087f5b"/);
 assert.match(html,/>10⁴<\/text>/);
 assert.match(html,/>D2-H<\/text>/);
 assert.doesNotMatch(html,/<canvas|<image|data:image/);
 assert.match(renderPlot(), /<canvas/);
});

test('spectrum export paints exact bin edges and levels, skips empty bins and rejects incomplete data',async()=>{
 const {spectrumScene}=await server.ssrLoadModule('/src/spectrum-scene.ts');
 const length=value=>({baseVal:{value}});
 const frame={
   x:length(72),y:length(24),width:length(330),height:length(306),
   getAttribute:()=>null,
 };
 const svg={
   viewBox:{baseVal:{width:420,height:420}},
   querySelector:selector=>selector===':scope > rect'?frame:null,
   querySelectorAll:()=>[],
 };
 const host={querySelector:selector=>selector==='.spectrum-overlay'?svg:null};
 const bins={ ...data.spectrum,y_edges:[0,1,3,6],color_indices:[[1,1,50],[0,50,0]] };
 const rects=[],ctx={
   fillRect(...box){rects.push([this.fillStyle,...box]);},
   save(){},restore(){},beginPath(){},rect(){},clip(){},strokeRect(){},
 };
 const scene=spectrumScene(host,bins);
 assert.deepEqual([scene.width,scene.height],[420,420]);
 scene.list[0].paint(ctx,true);
 assert.deepEqual(rects,[
   ['#ffffff',0,0,420,420],
   [spectrumColor(1),72,177,165.2,153.2],
   [spectrumColor(50),72,24,165.2,153.2],
   [spectrumColor(50),237,177,165.2,102.2],
 ]);
 rects.length=0;
 const custom={...defaultFormat,gradient:'custom',cold:'#100080',hot:'#902310',background:'#efffff'};
 spectrumScene(host,bins,custom).list[0].paint(ctx,true);
 assert.deepEqual(rects.map(row=>row[0]),['#efffff','rgb(16,0,128)','rgb(144,35,16)','rgb(144,35,16)']);
 assert.throws(()=>spectrumScene(host,{...bins,y_edges:[0,1,1,6]}),/Unavailable spectrum/);
 const invalid=spectrumScene(host,{...bins,color_indices:[[1,1,50],[0,50]]});
 assert.throws(()=>invalid.list[0].paint(ctx,true),/Invalid spectrum bins/);
});

test('offscale negative marker stays discoverable with histogram navigation while editable positive is green',()=>{
 const html=renderPlot();
 assert.match(html,/Open Negative gate on its source histogram/);
 assert.match(html,/Outside displayed intensity range/);
 assert.match(html,/aria-label="Positive lower endpoint at D1-H"/);
 assert.ok(!html.includes('aria-label="Negative lower endpoint'));
 assert.match(html,/stroke="#087f5b"/);
 assert.match(html,/>10⁴<\/text>/);
 assert.match(html,/aria-label="Detector intensity density heatmap"/);
 assert.equal(spectrumMarkerVisibility(marker('negative',[-1,5]),[0,10]),'clipped');
 const unavailable={...data,spectrum:{...data.spectrum,markers:[{...marker('negative',null),available:false,unavailable_reason:'Linked histogram gate is unavailable'}]}};
 const failed=renderPlot(unavailable);assert.match(failed,/Linked histogram gate is unavailable/);assert.match(failed,/Open Negative gate on its source histogram/);assert.ok(!failed.includes('role="slider"'));
 const noPop=renderPlot({...data,available:false,unavailable_reason:'Gate population is unavailable: Missing',spectrum:null});assert.match(noPop,/Gate population is unavailable: Missing/);assert.ok(!noPop.includes('role="slider"'));
});

test('localized Spectrum labels preserve scientific identities and SSR keeps the English hydration default',()=>{
 setLocale('zh-CN',null);
 try{const html=renderControls();assert.match(html,/Spectrum measurement family/);assert.match(html,/>D2-H<\/span>/);}finally{setLocale('en-US',null);}
 assert.equal(translate('spectrum.family',{},'zh-CN'),'Spectrum 测量类型');
 assert.equal(translate('spectrum.endpoint',{role:'阳性',edge:'下',detector:'D1-H'},'zh-CN'),'D1-H 上阳性门的下端点');
 assert.equal(translateDiagnostic('Spectrum plots require project version 17','zh-CN'),'Spectrum 图需要项目格式版本 17');
 assert.equal(translateDiagnostic('Spectrum detector is missing or ambiguous: CD3-H','zh-CN'),'Spectrum 检测器不存在或不唯一：CD3-H');
 assert.match(translate('spectrum.markerLinkHelp',{},'en-US'),/Thresholds are not converted between H and A/);
});


test('automatic range settings preserve legacy policy and expose source family and Log10 floor explicitly',()=>{
 assert.match(renderControls(config),/<option value="full_extent" selected="">Full finite extent/);
 assert.match(renderControls(null),/<option value="fluorescence_staircase" selected="">Fluorescence staircase/);
 const source={...config,auto_range:'fluorescence_staircase',log_floor:10,y_transform:{type:'log10'}};
 const html=renderControls(source);
 assert.match(html,/including hidden columns/);
 assert.match(html,/aria-label="Log10 minimum intensity" value="10"/);
 assert.equal(spectrumConfigError(source,sample),null);
 for(const floor of [0,-1,NaN,Infinity,16777217])assert.equal(spectrumConfigError({...source,log_floor:floor},sample),'spectrum.invalidLogFloor');
 const asinh={...source,y_transform:{type:'asinh',cofactor:150}};
 assert.equal(spectrumConfigError(asinh,sample),'spectrum.staircaseAsinh');
 assert.equal(spectrumConfigError({...asinh,y_range:[-100,10000]},sample),null);
 assert.equal(spectrumConfigError({...asinh,auto_range:'full_extent'},sample),null);
 assert.ok(!renderControls({...source,y_range:[1,10000]}).includes('aria-label="Automatic range method"'));
 assert.equal(translateDiagnostic('Spectrum staircase and explicit Log10 floor require project version 18','zh-CN'),'Spectrum 阶梯范围及自定义 Log10 下限需要项目格式版本 18');
});


test('source grid is explicit for new views and rejects Asinh without changing legacy settings',()=>{
 assert.match(renderControls(config),/<option value="continuous_f64_v1" selected="">Continuous/);
 assert.match(renderControls(null),/<option value="source_grid_f32_v1" selected="">Logicle grid/);
 const grid={...config,display_policy:'source_grid_f32_v1'};
 assert.equal(spectrumConfigError(grid,sample),null);
 assert.equal(spectrumConfigError({...grid,y_transform:{type:'asinh',cofactor:150},y_range:[-100,10000]},sample),'spectrum.gridAsinh');
 assert.match(renderControls(grid),/Gate markers remain continuous/);
 assert.equal(translateDiagnostic('Spectrum float32 grid display requires project version 19','zh-CN'),'Spectrum 32 位网格显示需要项目格式版本 19');
 assert.equal(translate('spectrum.displayPolicy',{},'zh-CN'),'强度显示方式');
});


test('display exclusions explain missing heatmap events without deleting original events',()=>{
 const detailed={...data,spectrum:{...data.spectrum,excluded:[3,0],display_exclusions:[{nonfinite_input:1,transform_domain:0,outside_grid:1,outside_density:1},{nonfinite_input:0,transform_domain:0,outside_grid:0,outside_density:0}]}};
 const html=renderPlot(detailed);assert.match(html,/Events excluded from this display/);assert.match(html,/outside grid: 1/);assert.match(html,/Original events are retained/);
 assert.ok(!renderPlot(data).includes('Events excluded from this display'));
});


test('emission targets follow visible column order and ignore invalid or out-of-plot coordinates',()=>{
 assert.equal(spectrumEmissionColumn(0,2),0);assert.equal(spectrumEmissionColumn(.499,2),0);
 assert.equal(spectrumEmissionColumn(.5,2),1);assert.equal(spectrumEmissionColumn(.999,2),1);
 for(const f of [-.1,1,NaN,Infinity])assert.equal(spectrumEmissionColumn(f,2),null);
 for(const n of [0,-1,2.5,Infinity])assert.equal(spectrumEmissionColumn(.5,n),null);
});

test('emission controls require a resolved specimen owner and retain detector identity when disabled',()=>{
 const render=(value,disabled=false)=>renderToStaticMarkup(createElement(Plot,{data:value,disabled,onRange(){},onOpenGate(){},onEmission(){}}));
 assert.ok(!render(data).includes('Move emission detector'));
 const owned={...data,spectrum:{...data.spectrum,emission:{group_id:'control',detector:'D1-H',control_count:2}}};
 const html=render(owned);assert.match(html,/aria-label="Move emission detector"/);
 assert.match(html,/aria-valuetext="D1-H"/);assert.match(html,/<option value="D1-H" selected="">/);
 assert.match(render(owned,true),/aria-label="Change emission detector" disabled=""/);
});


test('emission axis preferences retain explicit false and recover from invalid or unavailable storage',async()=>{
 const {loadEmissionAxisPreferences,rememberEmissionAxisPreferences}=await server.ssrLoadModule('/src/emission-axis-preferences.ts');
 const descriptor=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
 let value=null;
 try {
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:()=>value,setItem:(_key,next)=>{value=next;}}});
  assert.deepEqual(loadEmissionAxisPreferences(),{reuse_across_populations:true});
  rememberEmissionAxisPreferences({reuse_across_populations:false});
  assert.deepEqual(loadEmissionAxisPreferences(),{reuse_across_populations:false});
  for(const invalid of ['invalid','null','{"reuse_across_populations":"false"}']) {
   value=invalid;assert.deepEqual(loadEmissionAxisPreferences(),{reuse_across_populations:true});
  }
  Object.defineProperty(globalThis,'localStorage',{configurable:true,get(){throw Error('storage unavailable');}});
  assert.deepEqual(loadEmissionAxisPreferences(),{reuse_across_populations:true});
  assert.doesNotThrow(()=>rememberEmissionAxisPreferences({reuse_across_populations:false}));
 } finally {if(descriptor)Object.defineProperty(globalThis,'localStorage',descriptor);else delete globalThis.localStorage;}
});

test('channel synchronization preference exposes state and preserves English SSR with bilingual labels',async()=>{
 const {default:Preference}=await server.ssrLoadModule('/src/AxisSyncPreference.tsx');
 const render=(checked,disabled)=>renderToStaticMarkup(createElement(Preference,{checked,disabled,onChange(){}}));
 setLocale('en-US');
 assert.match(render(true,false),/Synchronize channel transforms/);
 assert.match(render(true,false),/checked=""/);
 assert.ok(!render(false,true).includes('checked=""'));
 assert.match(render(false,true),/disabled=""/);
 setLocale('zh-CN');assert.match(render(true,false),/Synchronize channel transforms/);
 assert.equal(translate('spectrum.reuseAxes',{},'zh-CN'),'同步通道坐标变换');setLocale('en-US');
});

test('axis range editor distinguishes raw numeric limits from histogram counts and disables invalid input',async()=>{
 const {default:Ranges}=await server.ssrLoadModule('/src/PlotAxisRanges.tsx');
 const render=(kind,ranges,disabled=false,xType='linear')=>renderToStaticMarkup(createElement(Ranges,{
   plot:{id:'plot',kind,axis_ranges:ranges,settings:{x:0,y:1,x_transform:{type:xType},y_transform:{type:'linear'}}},
   bounds:[-10,100,-20,200],disabled,onApply(){}
 }));
 const html=render('scatter',{x:[1,50],y:null});
 assert.match(html,/X range minimum/);assert.match(html,/value="50"/);assert.match(html,/Automatic Y range/);
 const full = render('scatter',{x:[-214592.923453,9425987.975720966],y:null});
 assert.match(full,/value="-214592\.923453"/);
 assert.match(full,/value="9425987\.975720966"/);
 assert.match(full,/aria-hidden="true">-214,592\.92</);
 assert.match(full,/aria-hidden="true">9\.426×10⁶</);
 assert.match(render('histogram',{x:null,y:[0,15]}),/Event counts/);
 assert.match(render('scatter',{x:[2,1],y:null}),/type="submit" disabled=""/);
 assert.match(render('scatter',{x:[0,15],y:null},false,'log10'),/type="submit" disabled=""/);
 assert.doesNotMatch(render('scatter',{x:[0,15],y:null}),/type="submit" disabled=""/);
 assert.match(render('histogram',{x:null,y:[-1,15]}),/type="submit" disabled=""/);
 assert.match(render('scatter',undefined,true),/<fieldset disabled="">/);
 assert.equal(translate('axisRanges.title',{},'zh-CN'),'坐标轴范围');
});

test('compact spectrum retains every detector tick, both edge names, and distinct axis strokes',()=>{
 const detectors=Array.from({length:48},(_,i)=>'D'+(i+1)+'-H');
 const spectrum={...data.spectrum,detectors,markers:[]};
 for (const frame of [true,false]){
  const format={...defaultFormat,frame,objects:{xTicks:{text:'#ad2652',weight:2.5,size:12},yTicks:{text:'#005fb4',weight:2}}};
  const html=renderToStaticMarkup(createElement(Plot,{data:{...data,spectrum},disabled:true,exportSize:{width:320,height:270},format,onRange(){},onOpenGate(){}}));
  assert.equal((html.match(/stroke="#ad2652" stroke-width="2.5"/g)??[]).length,49+Number(frame));
  assert.equal((html.match(/stroke="#005fb4" stroke-width="2"/g)??[]).length,3+Number(frame));
  assert.equal((html.match(/aria-label="D\d+-H"/g)??[]).length,48);
  assert.match(html,/>D1-H<\/text>/);
  assert.match(html,/>D48-H<\/text>/);
  assert.ok((html.match(/>D\d+-H<\/text>/g)??[]).length<20);
 }
});
