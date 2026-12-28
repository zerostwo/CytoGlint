import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const server=await createServer({server:{middlewareMode:true},appType:'custom'});
after(()=>server.close());
const {default:Generator,matchingGatePurpose,generatedPopulationMatches,controlGateRequest,HistogramPreview}=await server.ssrLoadModule('/src/ControlGateGenerator.tsx');
const {default:ReferenceGeneration}=await server.ssrLoadModule('/src/ReferenceGeneration.tsx');
const {updatePairedControl,updatePairedAfControl}=await server.ssrLoadModule('/src/paired-spectral.ts');
const {translateDiagnostic,translate}=await server.ssrLoadModule('/src/i18n-core.ts');
const { ordinaryPlotGroups, preferredPlotGroup, resetIssue, resetRequest } =
  await server.ssrLoadModule('/src/control-plot-reset.ts');
const channel=name=>({name,label:name,range:262144});
const raw=['FSC-A','SSC-A','D1-H','D1-A'].map(channel);
const sample={id:'raw',name:'Raw control',original_channels:raw,channels:[...raw,channel('Derived dye-H')],gates:[],control_gate_groups:[]};
const generator=props=>renderToStaticMarkup(createElement(Generator,{sample,parameter:'',parameters:['D1-H','D1-A'],sharedNegative:false,busy:false,backendError:'',onBack(){},onPreview:async()=>{},onApply:async()=>null,onGenerated(){},...props}));

test('regeneration isolates ordinary, spectral stain, Main-only and explicit instrument profiles',()=>{
 const input={sample_id:'raw',source_parameter:'D1-H',mode:'height',shared_negative:false};
 const generic={kind:'generic'},native={kind:'novo_cyte_a10',third_party:false},external={kind:'novo_cyte_a10',third_party:true};
 assert.equal(matchingGatePurpose(input,'ordinary',generic),true);
 assert.equal(matchingGatePurpose(input,'spectral_stain',generic),false);
 const spectral={...input,purpose:'spectral_stain'};
 assert.equal(matchingGatePurpose(spectral,'spectral_stain',generic),true);
 assert.equal(matchingGatePurpose(spectral,'spectral_unstained',generic),false);
 assert.equal(matchingGatePurpose({...spectral,spectral_profile:native},'spectral_stain',generic),false);
 assert.equal(matchingGatePurpose({...spectral,spectral_profile:native},'spectral_stain',external),false);
 assert.equal(matchingGatePurpose({...spectral,spectral_profile:external},'spectral_stain',external),true);
});

test('raw selector excludes appended unmixed outputs and defaults to no detector and generic profile',()=>{
 const html=generator({purpose:'spectral_stain'});
 assert.match(html,/aria-label="Raw emission detector"/);
 assert.match(html,/<option value="D1-H">D1-H<\/option>/);
 assert.ok(!html.includes('Derived dye-H'));
 assert.match(html,/<option value="generic" selected="">Generic raw data<\/option>/);
 assert.match(html,/<button class="button" disabled="">Preview control gates<\/button>/);
 assert.match(html,/Cancelling the reference draft does not undo applied gates/);
 const ordinary=generator({parameter:'D1-H'});
 assert.ok(!ordinary.includes('aria-label="Raw emission detector"'));
 assert.ok(!ordinary.includes('aria-label="Spectral gate instrument profile"'));
 assert.match(ordinary,/Generate control gates/);
 const duplicate=generator({purpose:'spectral_stain',sample:{...sample,original_channels:[...raw,channel('D1-H')]}});
 assert.ok(!duplicate.includes('<option value="D1-H">'));
});

test('Main-only generation has no emission selection or fabricated negative/positive values',()=>{
 const html=generator({purpose:'spectral_unstained'});
 assert.ok(!html.includes('aria-label="Raw emission detector"'));
 assert.match(html,/does not identify biological autofluorescence or create Negative \/ Positive gates/);
 assert.match(html,/<button class="button">Preview control gates<\/button>/);
 const main={sample_id:'raw',source_parameter:'',purpose:'spectral_unstained',main_gate_id:'main',negative_gate_id:null,positive_gate_id:null};
 assert.equal(generatedPopulationMatches(main,'raw','','spectral_unstained'),true);
 assert.equal(generatedPopulationMatches({...main,main_gate_id:null},'raw','','spectral_unstained'),false);
 assert.equal(generatedPopulationMatches({...main,positive_gate_id:'fake'},'raw','','spectral_unstained'),false);
 assert.equal(generatedPopulationMatches(main,'raw','','spectral_stain'),false);
 const stain={...main,source_parameter:'D1-H',purpose:'spectral_stain',negative_gate_id:'neg',positive_gate_id:'pos'};
 assert.equal(generatedPopulationMatches(stain,'raw','D1-H','spectral_stain'),true);
 assert.equal(generatedPopulationMatches(stain,'different','D1-H','spectral_stain'),false);
 assert.equal(generatedPopulationMatches(stain,'raw','D1-A','spectral_stain'),false);
 assert.equal(generatedPopulationMatches({...stain,purpose:undefined},'raw','D1-H','ordinary'),true);
 assert.equal(generatedPopulationMatches({...stain,negative_gate_id:null},'raw','D1-H','spectral_stain'),false);
});

test('generated paired stain and AF population assignment preserves normalization and per-family activation',()=>{
 const rows=['H','A'].map(f=>({source:channel(`Dye-${f}`),sample_id:'before',positive_gate_id:'before',negative:{sample_id:'external',gate_id:'external'},normalization:{mode:'detector',detector:`D1-${f}`}}));
 const before=structuredClone(rows);
 const next=updatePairedControl(rows,0,{sample_id:'raw',positive_gate_id:'new-pos',negative:{sample_id:'raw',gate_id:'new-neg'},quality_channel:undefined},true);
 assert.deepEqual(next.map(r=>r.positive_gate_id),['new-pos','new-pos']);
 assert.deepEqual(next.map(r=>r.normalization),before.map(r=>r.normalization));
 assert.deepEqual(rows,before);
 const keepExternal=updatePairedControl(rows,1,{positive_gate_id:'new-pos'},true);
 assert.deepEqual(keepExternal.map(r=>r.negative),before.map(r=>r.negative));
 const af=rows.map((r,i)=>({...r,source:channel(`AF-${i?'A':'H'}`),enabled:!i}));
 const updated=updatePairedAfControl(af,0,{sample_id:'raw',positive_gate_id:'main'},true);
 assert.deepEqual(updated.map(r=>r.positive_gate_id),['main','main']);
 assert.deepEqual(updated.map(r=>r.enabled),[true,false]);
 assert.deepEqual(updated.map(r=>r.source.name),['AF-H','AF-A']);
 const cleared=updatePairedAfControl(af,1,{negative:null},true);
 assert.deepEqual(cleared.map(r=>r.negative),[null,null]);
 assert.equal(updatePairedAfControl(af,0,{positive_gate_id:'main'},false)[1],af[1]);
});

test('saved reference with no existing gates can generate positive, background and AF Main populations',()=>{
 const source=channel('Dye-H');
 const input={target_sample_id:'target',detectors:['D1-H','D1-A'],controls:[{source,sample_id:'raw',positive_gate_id:'',negative:{sample_id:'raw',gate_id:''},normalization:{mode:'data_peak'}}],autofluorescence:[{source:channel('AF-H'),sample_id:'raw',positive_gate_id:'',negative:null,enabled:true}],statistic:'median',background_enabled:true,background:{sample_id:'raw',gate_id:''}};
 const target={...sample,id:'target',name:'Target',compensation_state:null,reference_spectra:{input,status:'invalid',needs_update:false,report:null}};
 const html=renderToStaticMarkup(createElement(ReferenceGeneration,{workspace:{active_id:'target',samples:[target,sample]},busy:false,error:'',onClose(){},onProposeGates:async()=>{},onApplyGates:async()=>null}));
 for(const label of ['Generate spectral gates for control 1','Generate Main for negative control 1','Generate Main for background','Generate Main for AF population 1']){
  assert.ok(html.includes(`>${label}</button>`),label);
  assert.ok(!html.includes(`disabled="">${label}</button>`),label);
 }
 assert.match(html,/no AF phenotype is inferred/);
});

test('new backend rejection and persistence explanations translate without changing scientific names',()=>{
 assert.equal(translateDiagnostic('Unstained control Main generation requires raw FSC and SSC parameters','zh-CN'),'生成未染对照 Main 主群体需要原始 FSC 和 SSC 参数');
 assert.equal(translateDiagnostic('Spectral control gate inspections require raw detector parameters','zh-CN'),'光谱对照门的检查图需要原始检测器参数');
 assert.equal(translate('spectralGates.stainFor',{number:2},'zh-CN'),'为对照 2 生成光谱门');
 assert.match(translate('spectralGates.persistHelp',{},'zh-CN'),/取消参考草稿不会撤销已应用的门/);
});


test('Main-only new and regeneration requests discard inspection parameters without changing stored groups',()=>{
 const saved={sample_id:'raw',source_parameter:'',mode:'area',shared_negative:false,inspection_parameters:['D1-H','D1-A']};
 const before=structuredClone(saved);
 for(const input of [saved,{...saved,regenerate_group_id:'existing'}]){
  const request=controlGateRequest(input,'spectral_unstained',{kind:'generic'},false);
  assert.deepEqual(request.inspection_parameters,[]);
  assert.equal(request.regenerate_group_id,input.regenerate_group_id);
  assert.equal(request.source_parameter,'');
 }
 assert.deepEqual(saved,before);
 assert.deepEqual(controlGateRequest({...saved,source_parameter:'D1-H'},'spectral_stain',{kind:'generic'},false).inspection_parameters,saved.inspection_parameters);
});

test('histogram bands use provided detection coordinates instead of raw gate ranges or display transformation',()=>{
 const proposal={resolved_source:'D1-H',stain:{negative:[100,200],positive:[300,400]},preview:{histogram:{x:[0,1,2,3],counts:[1,4,3,1],negative:[.5,1],positive:[2,2.5]}}};
 const html=renderToStaticMarkup(createElement(HistogramPreview,{proposal,label:'Detection preview'}));
 assert.match(html,/<rect x="90" y="25" width="55"/);
 assert.match(html,/<rect x="255" y="25" width="55"/);
 assert.match(html,/points="35,160 145,25 255,70 365,160"/);
 assert.equal(renderToStaticMarkup(createElement(HistogramPreview,{proposal:{...proposal,preview:{histogram:null}},label:'No histogram'})),'');
});

const ordinaryGroup = {
  id: 'gstable',
  input: {sample_id:'raw',source_parameter:'D1-H', inspection_parameters: ['D2-H'], mode: 'height', shared_negative: true},
  plot_ids: ['p1','p2','p3'], scatter_channels: ['FSC-H','SSC-H'], manual_gate_ids: ['neg'],
  main_gate_id: 'main', negative_gate_id: 'neg', positive_gate_id: 'pos',
};

test('Reset plots uses only matching ordinary group provenance and retains the exact group inputs',()=>{
  const g=ordinaryGroup;
  const sibling={...g,id:'sibling',plot_ids:['p4'],manual_gate_ids:[]};
  const raw={...sample,active_plot_id:'p4',control_gate_groups:[
    {...g,input:{...g.input,purpose:'spectral_stain'}},
    {...g,input:{...g.input,purpose:'spectral_unstained'}},
    {...g,input:{...g.input,sample_id:'other'}},
    {...g,input:{...g.input,spectral_profile:{kind:'novo_cyte_a10',third_party:false}}},
    {...g,positive_gate_id:null},
    sibling,g
  ]};
  const groups=ordinaryPlotGroups(raw);
  assert.deepEqual(groups,[sibling,g]);
  assert.equal(preferredPlotGroup(raw,groups),sibling);
  assert.equal(preferredPlotGroup({...raw,active_plot_id:null},groups),g);
  assert.deepEqual(resetRequest(g),{...g.input,regenerate_group_id:g.id});
  assert.equal(g.input.regenerate_group_id,undefined);
  assert.deepEqual(ordinaryPlotGroups({...sample,gates:[{name:'Positive'}]}),[]);
});

test('Reset plots rejects stale groups and failed fits without treating retained manual shapes as defaults',()=>{
  const g=ordinaryGroup, raw={...sample,events:200};
  const proposal={
    input:resetRequest(g),resolved_source:g.input.source_parameter,scatter_channels:g.scatter_channels,
    input_events:200,parent_events:150,negative_events:120,positive_events:30,
    main:{status:'fitted',raw_vertices:[[1,1],[2,1],[2,2]]},
    stain:{status:'fitted',negative:[10,15],positive:[15,30]},
  };
  const issue=(edits)=>resetIssue(raw,g,{...proposal,...edits});
  assert.equal(issue({}),undefined);
  for(const delta of [{mode:'area'},{shared_negative:false},{sample_id:'other'},{source_parameter:'missing'},
    {regenerate_group_id:'wrong'},{purpose:'spectral_stain'},{inspection_parameters:[]}]){
    assert.equal(issue({input:{...proposal.input,...delta}}),'mismatch');
  }
  for(const delta of [{input_events:300},{parent_events:207},{negative_events:NaN},{positive_events:157},
    {scatter_channels:['SSC-H','FSC-H']},{resolved_source:'D2-H'}]){
    assert.equal(issue(delta),'mismatch');
  }
  assert.equal(issue({main:{...proposal.main,status:'unchanged'}}),'scatter');
  assert.equal(issue({stain:{...proposal.stain,status:'unchanged'}}),'stain');
  assert.equal(issue({stain:{...proposal.stain,positive:[15,15]}}),'stain');
  assert.equal(issue({stain:{...proposal.stain,negative:[NaN,15]}}),'stain');
  assert.equal(resetIssue(raw,{...g,scatter_channels:null,main_gate_id:null},
    {...proposal,scatter_channels:null,main:{status:'unavailable'}}),undefined);
});
