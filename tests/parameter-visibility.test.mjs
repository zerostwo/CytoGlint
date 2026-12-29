import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const server=await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});after(()=>server.close());
const {parameterVisible,parameterChoices,visibleMatrixPositions}=await server.ssrLoadModule('/src/parameter-visibility.ts');
const {visibleBiVariateAxes}=await server.ssrLoadModule('/src/bivariate-compensation.ts');
const {default:Axis}=await server.ssrLoadModule('/src/AxisControls.tsx');
const {default:Advanced}=await server.ssrLoadModule('/src/AdvancedAnalysis.tsx');
const {default:Compensation}=await server.ssrLoadModule('/src/Compensation.tsx');
const {nativeResidualCopy,nativeResidualEditable}=await server.ssrLoadModule('/src/native-source-draft.ts');
const {translate}=await server.ssrLoadModule('/src/i18n-core.ts');
const channel=name=>({name,label:name,range:100});
const raw=['D-H','D-A'].map(channel), outputs=['AF-H','X-H','AF-A','X-A'].map(channel);
const matrix=[[1,.11,.12,.13],[.21,1,.22,.23],[.31,.32,1,.33],[.41,.42,.43,1]];
const sample={id:'s',name:'Sample',events:4,original_channels:raw,channels:[...raw,...outputs],compensated:true,compensation_state:{channels:[0,1],method:'ls',matrix:[[1,.2,0,0],[0,0,1,.2]],weights:null,source_channels:outputs,residual_matrix:matrix},native_parameter_visibility:{'D-H':{available:false,skip:true},'AF-H':{available:false,skip:false},'X-H':{available:true,skip:true},'AF-A':{available:true,skip:false},'X-A':{available:true,skip:false}},residual_edit_sources:outputs.map(c=>c.name),plots:[],gates:[]};
const workspace={samples:[sample],active_id:'s',settings:{x:2,y:5,x_transform:{type:'linear'},y_transform:{type:'linear'}},gates:[],statistics:[],selected_gate:null};

test('display visibility preserves raw indices, independent pulse flags, Skip and present-map missing identities',()=>{
 assert.deepEqual(sample.channels.map((_,i)=>parameterVisible(sample,i)),[true,true,false,false,true,true]);
 assert.equal(parameterVisible({...sample,native_parameter_visibility:{}},2),false);
 assert.equal(parameterVisible({...sample,native_parameter_visibility:null},2),true);
 assert.equal(parameterVisible({...sample,native_parameter_visibility:undefined},3),true);
 assert.equal(parameterVisible(sample,99),false);
 const projected={...sample,hidden_channel_indices:[4]};
 assert.equal(parameterVisible(projected,2),true);assert.equal(parameterVisible(projected,4),false);
 assert.deepEqual(visibleMatrixPositions(projected,[2,3,4,5]),[{index:4,position:2},{index:5,position:3}]);
 assert.deepEqual(parameterChoices(sample,[2]).map(({index,visible})=>[index,visible]),[[0,true],[1,true],[2,false],[4,true],[5,true]]);
});
test('legacy minimal channel views need no original-domain metadata and retain explicit visibility contracts when supplied',()=>{
 const legacy={channels:['D1-A','D2-A'].map(channel)};
 assert.deepEqual(parameterChoices(legacy).map(item=>item.index),[0,1]);
 assert.deepEqual(visibleMatrixPositions(legacy,[0,1]),[{index:0,position:0},{index:1,position:1}]);
 assert.deepEqual(parameterChoices({...legacy,hidden_channel_indices:[1]}).map(item=>item.index),[0]);
 assert.deepEqual(parameterChoices({...legacy,native_parameter_visibility:{'D2-A':{available:true,skip:false}}}).map(item=>item.index),[1]);
 const html=renderToStaticMarkup(createElement(Axis,{axis:'x',workspace:{...workspace,samples:[{...legacy,id:'s'}],settings:{...workspace.settings,x:1}},disabled:false,onChange(){}}));
 assert.match(html,/<option value="1" selected="">D2-A/);assert.doesNotMatch(html,/Hidden|Unavailable/);
});
test('visible matrix positions and source-row copy retain exact complete matrix coordinates',()=>{
 const before=JSON.stringify(sample),positions=visibleMatrixPositions(sample,[2,3,4,5]);
 assert.deepEqual(positions,[{index:4,position:2},{index:5,position:3}]);
 const displayed=positions.map(s=>positions.map(t=>matrix[t.position][s.position]*100));
 assert.deepEqual(displayed,[[100,43],[33,100]]);
 assert.equal(JSON.stringify(sample),before);
});
test('axis and analysis retain an existing hidden selection with its original value and no computational-unavailable label',()=>{
 let calls=0;
 const axis=renderToStaticMarkup(createElement(Axis,{axis:'x',workspace,disabled:false,onChange(){calls++;}}));
 assert.match(axis,/<option value="2" selected="">AF-H · Hidden/);
 assert.doesNotMatch(axis,/<option value="3"/);assert.match(axis,/<option value="4">AF-A/);
 assert.doesNotMatch(axis,/Unavailable/);
 const analysis=renderToStaticMarkup(createElement(Advanced,{workspace,onClose(){calls++;}}));
 assert.match(analysis,/<option value="2" selected="">AF-H · Hidden/);assert.doesNotMatch(analysis,/<option value="3"/);assert.equal(calls,0);
});
test('individual main residual grid filters rendering only, preserving full input and non-contiguous matrix mapping',()=>{
 const before=JSON.stringify(sample);const html=renderToStaticMarkup(createElement(Compensation,{workspace,busy:false,onClose(){},onApply:async()=>true,onResetResidual:async()=>{},onApplyResidualEdit:async()=>{}}));
 assert.doesNotMatch(html,/aria-label="AF-H →/);assert.doesNotMatch(html,/aria-label="X-H →/);
 assert.match(html,/aria-label="AF-A → X-A compensation percent"[^>]*value="43"/);
 assert.match(html,/aria-label="X-A → AF-A compensation percent"[^>]*value="33"/);
 assert.match(html,/Hidden matrix coefficients are retained/);assert.equal(JSON.stringify(sample),before);
});
test('all hidden is distinct from empty numerical domain; no matrix cells are fabricated',()=>{
 const hidden={...sample,native_parameter_visibility:{}};
 const html=renderToStaticMarkup(createElement(Compensation,{workspace:{...workspace,samples:[hidden]},busy:false,onClose(){},onApply:async()=>true,onResetResidual:async()=>{}}));
 assert.match(html,/All derived parameters are hidden/);assert.doesNotMatch(html,/aria-label="(?:AF|X)-[HA] →/);
 assert.equal(hidden.compensation_state.source_channels.length,4);assert.deepEqual(hidden.compensation_state.residual_matrix,matrix);
 for(const locale of ['en-US','zh-CN'])for(const key of ['visibility.hidden','visibility.allHidden','visibility.matrixSubset'])assert.notEqual(translate(key,{},locale),key);
});
test('bivariate visible candidates preserve full matrix indices; Hide AF is an independent display filter',()=>{
 const axes=outputs.map((c,i)=>({index:i+2,matrix_index:i,name:c.name,family:i<2?'height':'area',is_af:c.name.startsWith('AF'),visible:i!==0}));
 const draft={axes,matrix};
 assert.deepEqual(visibleBiVariateAxes(draft,'height',false).map(a=>[a.index,a.matrix_index]),[[3,1]]);
 assert.deepEqual(visibleBiVariateAxes(draft,'area',false).map(a=>[a.index,a.matrix_index]),[[4,2],[5,3]]);
 assert.deepEqual(visibleBiVariateAxes(draft,'area',true).map(a=>a.index),[5]);
 assert.equal(draft.axes.length,4);assert.deepEqual(draft.matrix,matrix);
});
test('native source grid uses server scope mask: group may show hidden parameters while individual excludes them',()=>{
 const full={source_names:outputs.map(c=>c.name),matrix,editable_sources:outputs.map(c=>c.name)};
 const group={...full,visible_source_names:full.source_names};
 const individual={...full,visible_source_names:['AF-A','X-A']};
 assert.deepEqual(nativeResidualCopy(group,'height').labels,['AF-H','X-H']);
 assert.deepEqual(nativeResidualCopy(individual,'height').labels,[]);
 assert.equal(nativeResidualEditable(group,'AF-H','X-H'),true);
 assert.equal(nativeResidualEditable(individual,'AF-H','X-H'),false);
 assert.deepEqual(nativeResidualCopy(individual,'area').values,[['100','43'],['33','100']]);
 assert.deepEqual(group.matrix,individual.matrix);
});

const { parameterGroups, axisParameterChange } = await server.ssrLoadModule("/src/parameter-visibility.ts");

test("axis parameter families separate signal, pulse, Width and Time without assigning from marker labels", () => {
  const channels = [
    "FL1-H",
    "SSC-A",
    "FSC-H",
    "FL1-A",
    "Time",
    "SSC-Width",
    "BL1_Height",
    "VSSC Area",
    "EventWidth",
    "PE",
    "SSC",
    "Count",
    "Pressure-A",
    "Dye",
  ].map((name) => ({ ...channel(name), label: "Time" }));
  const groups = parameterGroups({ channels });
  assert.deepEqual(
    groups.map((g) => [g.id, g.items.map((row) => row.index)]),
    [
      ["height-scatter", [2]],
      ["height-fluorescence", [0, 6]],
      ["area-scatter", [1, 7]],
      ["area-fluorescence", [3]],
      ["width", [5, 8]],
      ["time", [4]],
      ["other-scatter", [10]],
      ["other-fluorescence", [9]],
      ["other", [11, 12, 13]],
    ],
  );
  assert.deepEqual(
    groups.map((g) => g.items.map((i) => channels.indexOf(i.channel))),
    groups.map((g) => g.items.map((i) => i.index)),
  );
  assert.equal(parameterGroups({ channels }, [], true)[0].label, "高度 · 散射光");
  assert.equal(parameterGroups({ channels }, [], false)[0].label, "Height · Scatter");
});

test("grouped parameter selectors preserve full matrix indices and only retain the supplied hidden channel", () => {
  const s = { ...sample, hidden_channel_indices: [2, 4] };
  const rows = parameterGroups(s, [4])
    .flatMap((g) => g.items)
    .sort((a, b) => a.index - b.index);
  assert.deepEqual(
    rows.map((x) => [x.index, x.visible]),
    [
      [0, true],
      [1, true],
      [3, true],
      [4, false],
      [5, true],
    ],
  );
  assert.deepEqual(
    parameterGroups(s).flatMap((g) => g.items.map((x) => x.index)),
    [0, 3, 1, 5],
  );
});

test("Count is a Y-axis role and choosing a measured parameter restores XY in a single edit", () => {
  const settings = {
    x: 0,
    y: 4,
    x_transform: { type: "linear" },
    y_transform: { type: "log10" },
    max_points: 4000,
  };
  const plot = { kind: "density", settings };
  const hist = { kind: "histogram", settings };
  assert.deepEqual(axisParameterChange(plot, "y", "count"), hist);
  assert.deepEqual(axisParameterChange(hist, "y", 4), { kind: "scatter", settings });
  assert.deepEqual(axisParameterChange(hist, "y", 3), { kind: "scatter", settings: { ...settings, y: 3 } });
  assert.deepEqual(axisParameterChange(hist, "x", 3), { settings: { ...settings, x: 3 } });
  assert.deepEqual(axisParameterChange(plot, "y", 1), { settings: { ...settings, y: 1 } });
  for (const [p, axis, value] of [
    [plot, "x", "count"],
    [plot, "x", 0],
    [plot, "y", 4],
    [hist, "y", "count"],
    [plot, "x", -1],
    [{ ...plot, kind: "spectrum" }, "y", "count"],
    [{ ...plot, allowed_kinds: ["density"] }, "y", "count"],
    [{ ...hist, allowed_kinds: ["histogram"] }, "y", 5],
  ])
    assert.equal(axisParameterChange(p, axis, value), undefined);
  assert.equal(plot.settings.y, 4);
});

test('Studio renders explicit acquired detector gain and suppresses unsupported effective defaults',async()=>{
  const {StudioPanels}=await server.ssrLoadModule('/src/StudioPanels.tsx');
  // These are synthetic CytoGlint view fields, not an instrument file.
  const field={status:'decoded',value:431};
  const acquisition={
    detector_channels:{'D-H':'D','D-A':'D'},
    linear_gain:{status:'decoded',value:true},
    channel_gains:{status:'decoded',value:{D:431}},
    provenance:{recipe:'ncf-native-acquisition-v1',diagnostics:[],layout:{
      gain_channels:{status:'decoded',value:[{name:'D',pmt_gain:field}]},
    }},
  };
  const panel=gainTube=>renderToStaticMarkup(createElement(StudioPanels,{
    sourceWell:true, gainTube, session:{}, zh:false, aliases:new Map(),
    sample:{...sample,channels:raw,native_acquisition:acquisition},
  }));
  // Only the graph-backed well inventory verifies that the stored PMT
  // settings were gain, not voltage. The legacy effective map lacks units.
  const tube={id:"1",sc:1,events:4,channels:["D-H","D-A"],detectorGains:[431,431]};
  assert.match(panel(tube),/Detector gain 431[^>]+NCF _pmtGain[^>]+>431<\/span>/);
  assert.doesNotMatch(panel(),/431/);
  assert.doesNotMatch(panel({...tube, channels:["D-A","D-H"]}),/431/);
  field.status='missing';
  assert.doesNotMatch(panel(),/431/);
  assert.match(panel(),/No verified detector gain[^>]+>—<\/span>/);
  acquisition.channel_gains={status:'invalid',error:'synthetic'};
  assert.match(panel(),/could not be decoded[^>]+>—<\/span>/);
});
