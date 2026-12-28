import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const server=await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});after(()=>server.close());
const {default:Editor,OrdinarySpecimenMatrices:Matrices,OrdinaryRemovalReview:Removal,OrdinaryNegativeRemovalReview:NegativeRemoval}=await server.ssrLoadModule('/src/OrdinarySpecimen.tsx');
const {ordinaryNamedCoefficient,ordinarySetupComplete}=await server.ssrLoadModule('/src/ordinary-specimen-types.ts');
const {ordinarySpecimenMessages}=await server.ssrLoadModule('/src/locales/ordinary-specimen.ts');
const {translate,translateDiagnostic}=await server.ssrLoadModule('/src/i18n-core.ts');
const model={parameters:['B-H','A-H'],matrix:[[1,.25],[.12,1]]};
const automatic={parameters:['A-H','B-H'],matrix:[[1,.07],[.2,1]]};
const config={node_id:'node',controls:[{sample_id:'donor',parameter:'A-H',negative_gate_id:'neg',positive_gate_id:'pos',statistic:'median'}],universal_negative:null,empty_population_policy:'zero_statistics'};
const report={sample_id:'donor',parameter:'A-H',negative_sample_id:'negative',negative_gate_id:'neg',positive_gate_id:'pos',negative_events:17,positive_events:43,warnings:[],pairs:[],empty_population_policy:'zero_statistics'};
const state={id:'registry',config,parameters:['A-H','B-H'],aggregate:model,automatic_aggregate:automatic,published:false,donors:[{sample_id:'donor',specimen_id:'registry',parameter:'A-H',owned_parameters:['A-H'],current_model:model,automatic_model:automatic,manual:true,status:'valid',error:null,report}]};
const samples=[{id:'donor',name:'Donor A',original_channels:[{name:'A-H',label:'A',range:100}],gates:[{id:'pos',name:'Positive'},{id:'neg',name:'Negative'}]},{id:'negative',name:'Universal negative',original_channels:[],gates:[{id:'neg',name:'Negative'}]}];
const workspace={samples,active_id:'negative',experiment_hierarchy:{name:'Study',nodes:[{id:'node',name:'Controls',parent_id:'group',kind:'specimen',sample_ids:['donor'],control:null},{id:'group',name:'Group A',parent_id:null,kind:'group',sample_ids:[],control:null}]}};
const props={workspace,node_id:'node',opened:{base:'base',config,state},busy:false,onClose(){},onPreview:async()=>({state,moves:[]}),onApply:async()=>true,onRefresh:async()=>true,onResume:async()=>true,onPublish:async()=>true,onClear:async()=>true};
test('named matrices map receiver rows/source columns independently for current and automatic values',()=>{
 assert.equal(ordinaryNamedCoefficient(model,'A-H','B-H'),.25);assert.equal(ordinaryNamedCoefficient(automatic,'A-H','B-H'),.2);assert.equal(ordinaryNamedCoefficient(model,'absent','B-H'),undefined);
 const html=renderToStaticMarkup(createElement(Matrices,{state,samples}));assert.match(html,/Current contribution: A-H → B-H">25%/);assert.match(html,/Automatic baseline: A-H → B-H">20%/);assert.match(html,/Current aggregate matrix: B-H → A-H">12%/);assert.match(html,/Universal negative \(negative\) · Negative · 17 events/);assert.match(html,/Donor A \(donor\) · Positive · 43 events/);
});
test('setup guards unique donors, explicit populations and universal negatives without guessing H/A identity',()=>{
 assert.equal(ordinarySetupComplete(config),true);assert.equal(ordinarySetupComplete({...config,controls:[]}),false);assert.equal(ordinarySetupComplete({...config,controls:[...config.controls,{...config.controls[0],parameter:'A-A'}]}),false);
 assert.equal(ordinarySetupComplete({...config,controls:[{...config.controls[0],negative_gate_id:'pos'}]}),false);
 assert.equal(ordinarySetupComplete({...config,universal_negative:{sample_id:'negative',gate_id:'neg'},controls:[{...config.controls[0],negative_gate_id:null}]}),true);
 assert.equal(ordinarySetupComplete({...config,universal_negative:{sample_id:'donor',gate_id:'pos'}}),false);
 assert.equal(ordinarySetupComplete({...config,controls:[...config.controls,{...config.controls[0],sample_id:'other',parameter:'A-A'}]}),true);
});
test('new node setup starts unpublished with no Apply until a backend review exists',()=>{
 const html=renderToStaticMarkup(createElement(Editor,{...props,opened:{base:'base',config:null,state:null}}));assert.match(html,/Ordinary control specimen/);assert.match(html,/>Add control<\/button>/);assert.match(html,/disabled=""[^>]*>Save control setup/);assert.doesNotMatch(html,/>Publish to samples/);assert.match(html,/spectral-specimen-dialog/);assert.equal(workspace.active_id,'negative');
});
test('saved setup exposes explicit group or experiment publication, refresh, contribution editing and resume controls',()=>{
 const html=renderToStaticMarkup(createElement(Editor,{...props,onEditDonor(){}}));for(const label of ['Publish to samples in this group','Refresh automatic contributions','Open control sample and edit contribution','Return all to automatic','Remove control setup'])assert.ok(html.includes(label),label);
 const root={...workspace,experiment_hierarchy:{...workspace.experiment_hierarchy,nodes:workspace.experiment_hierarchy.nodes.map(node=>node.id==='node'?{...node,parent_id:null}:node)}};
 assert.match(renderToStaticMarkup(createElement(Editor,{...props,workspace:root})),/Publish to samples in this experiment/);
 assert.match(renderToStaticMarkup(createElement(Editor,{...props,opened:{...props.opened,state:{...state,published:true}}})),/Stop publishing compensation/);
});
test('missing automatic baseline and invalid donor retain current evidence while resume is disabled',()=>{
 const invalid={...state,donors:[{...state.donors[0],automatic_model:null,status:'invalid',error:'Missing population'}]};const html=renderToStaticMarkup(createElement(Matrices,{state:invalid,samples:[],onResume(){}}));assert.match(html,/Unavailable control \(donor\)/);assert.match(html,/Current contribution: A-H → B-H">25%/);assert.match(html,/Automatic baseline: A-H → B-H">—/);assert.match(html,/disabled=""[^>]*>Return all to automatic/);assert.match(html,/Missing population/);
});
test('ordinary specimen labels are registered in English and Chinese with matching interpolation',()=>{
 for(const [key,message]of Object.entries(ordinarySpecimenMessages)){assert.equal(translate(key,{},'en-US'),message.en);assert.match(translate(key,{},'zh-CN'),/[\u3400-\u9fff]/);assert.deepEqual(message.en.match(/\{\w+\}/g)??[],message['zh-CN'].match(/\{\w+\}/g)??[]);}
});

test('registry node routes to setup and readonly aggregate while legacy node retains its old main editor',async()=>{
 const {default:Tree}=await server.ssrLoadModule('/src/ExperimentTree.tsx');
 const {default:Organization}=await server.ssrLoadModule('/src/ExperimentOrganization.tsx');
 const nodes=[{id:'node',name:'Registry owner',kind:'specimen',parent_id:null,sample_ids:['donor'],control:{kind:'ordinary_specimen',specimen_id:'registry'}},{id:'empty',name:'Unbound',kind:'specimen',parent_id:null,sample_ids:[],control:null},{id:'legacy',name:'Legacy owner',kind:'specimen',parent_id:null,sample_ids:[],control:{kind:'ordinary',source_id:'donor'}}];
 const view={...workspace,ordinary_specimens:[state],samples:samples.map(sample=>({...sample,events:0,plots:[],ordinary_control:sample.id==='donor'?state.donors[0]:undefined})),experiment_hierarchy:{name:'Study',nodes}};
 const html=renderToStaticMarkup(createElement(Tree,{workspace:view,busy:false,error:'',onRun:async()=>false,onModel(){},onOrdinarySpecimen(){},onOrdinarySetup(){},onOrdinaryDonor(){}}));
 assert.match(html,/aria-label="Control setup for specimen Registry owner"/);assert.match(html,/aria-label="Control setup for specimen Unbound"/);assert.match(html,/aria-label="Edit compensation specimen: Legacy owner"/);assert.doesNotMatch(html,/Edit compensation specimen: Registry owner|Control setup for specimen Legacy owner/);assert.match(html,/Open control sample Donor A and edit contribution/);assert.match(html,/Ordinary specimen control/);
 const organization=renderToStaticMarkup(createElement(Organization,{workspace:view,selection:{kind:'node',id:'node'},busy:false,error:'',onRun:async()=>false,onClose(){},onOrdinarySetup(){}}));assert.match(organization,/Control setup for specimen Registry owner/);assert.match(organization,/Control setup and aggregate/);
});
test('ordinary registry bridge preserves node/base/request and specimen mutation identities',async()=>{
 const previousWindow=globalThis.window,previousWorker=globalThis.Worker,requests=[];globalThis.window={};globalThis.Worker=class{postMessage(request){requests.push(request);queueMicrotask(()=>this.onmessage({data:{id:request.id,result:{}}}));}};
 try{const bridge=await server.ssrLoadModule('/src/bridge.ts?ordinary-registry-test');const request={node_id:'node',base:{version:'opaque'},config};await bridge.openOrdinarySpecimen('node');await bridge.previewOrdinarySpecimen(request);await bridge.configureOrdinarySpecimen(request);await bridge.refreshOrdinarySpecimen('registry');await bridge.resumeOrdinaryControl('registry','donor');await bridge.publishOrdinarySpecimen('registry',true);await bridge.clearOrdinarySpecimen('registry');const removal={specimen_id:'registry',sample_id:'donor',base:'stale-guard'};await bridge.previewOrdinaryControlRemoval(removal);await bridge.removeOrdinaryControl(removal);const negative={...removal,sample_id:'negative'};await bridge.previewOrdinaryNegativeRemoval(negative);await bridge.removeOrdinaryNegative(negative);
 assert.deepEqual(requests.map(item=>item.command),['open_ordinary_specimen','preview_ordinary_specimen','configure_ordinary_specimen','refresh_ordinary_specimen','resume_ordinary_control','publish_ordinary_specimen','clear_ordinary_specimen','preview_ordinary_control_removal','remove_ordinary_control','preview_ordinary_negative_removal','remove_ordinary_negative']);assert.deepEqual(requests[9].payload,negative);assert.deepEqual(requests[10].payload,negative);assert.deepEqual(requests[7].payload,removal);assert.deepEqual(requests[8].payload,removal);assert.deepEqual(requests[0].payload,{node_id:'node'});assert.deepEqual(requests[1].payload,request);assert.deepEqual(requests[2].payload,request);assert.deepEqual(requests[4].payload,{specimen_id:'registry',sample_id:'donor'});assert.deepEqual(requests[5].payload,{specimen_id:'registry',enabled:true});assert.equal(requests.some(item=>item.command==='select_sample'),false);
 }finally{if(previousWindow===undefined)delete globalThis.window;else globalThis.window=previousWindow;if(previousWorker===undefined)delete globalThis.Worker;else globalThis.Worker=previousWorker;}
});

test('donor removal requires a read-only review entry and keeps existing setup controls separate',()=>{
 const html=renderToStaticMarkup(createElement(Editor,{...props,onPreviewRemoval:async()=>({}),onRemove:async()=>true}));assert.match(html,/>Review donor removal<\/button>/);assert.match(html,/>Remove control setup<\/button>/);
 const empty={...state,config:{...config,controls:[]},donors:[]};const e=renderToStaticMarkup(createElement(Editor,{...props,opened:{...props.opened,config:empty.config,state:empty},onEditAggregate(){}}));assert.match(e,/No stained donors remain/);assert.match(e,/disabled=""[^>]*>Edit aggregate matrix/);
});
test('removal review identifies partial direction failures, retained data and empty published aggregate',()=>{
 const preview={state:{...state,config:{...config,controls:[]},donors:[],published:true},removed_sample_id:'donor',detached_node_id:'new',attempted:8,applied:7,failures:[{sample_id:'donor',baseline:'automatic',source:'A-H',target:'B-H',percent:0,reason:'Rank deficient'}],affected_sample_ids:['recipient']};
 const html=renderToStaticMarkup(createElement(Removal,{preview,samples,busy:false,error:'',onApply(){},onCancel(){}}));assert.match(html,/Remove Donor A/);assert.match(html,/8 coefficient cleanup attempts; 7 succeeded/);assert.match(html,/Automatic baseline · A-H → B-H: Rank deficient/);assert.match(html,/No stained donors remain/);assert.match(html,/original events/);assert.match(html,/>Remove donor and update compensation<\/button>/);
 const busy=renderToStaticMarkup(createElement(Removal,{preview,samples,busy:true,error:'',onApply(){},onCancel(){}}));assert.match(busy,/disabled=""[^>]*>Remove donor and update compensation/);
});

test('universal negative removal entry requires a saved negative and both separate callbacks',()=>{
 const callbacks={onPreviewNegativeRemoval:async()=>({}),onRemoveNegative:async()=>true};
 const negativeConfig={...config,universal_negative:{sample_id:'negative',gate_id:'neg'}};
 const saved={...props,opened:{...props.opened,config:negativeConfig,state:{...state,config:negativeConfig}}};
 const html=renderToStaticMarkup(createElement(Editor,{...saved,...callbacks,onPreviewRemoval:async()=>({}),onRemove:async()=>true}));
 assert.match(html,/>Review universal negative removal<\/button>/);assert.match(html,/>Review donor removal<\/button>/);assert.match(html,/>Remove control setup<\/button>/);
 assert.doesNotMatch(renderToStaticMarkup(createElement(Editor,{...props,...callbacks})),/>Review universal negative removal<\/button>/);
 assert.doesNotMatch(renderToStaticMarkup(createElement(Editor,{...saved,onPreviewNegativeRemoval:callbacks.onPreviewNegativeRemoval})),/>Review universal negative removal<\/button>/);
 const busy=renderToStaticMarkup(createElement(Editor,{...saved,...callbacks,busy:true}));assert.match(busy,/disabled=""[^>]*>Review universal negative removal/);
});
test('universal negative review reports gate changes, manual current evidence and invalid refit diagnostics',()=>{
 const preview={state:{...state,donors:[{...state.donors[0],automatic_model:null,status:'invalid',error:'Local negative population missing'}]},removed_sample_id:'negative',detached_node_id:'new',affected_sample_ids:['donor','recipient'],gate_updates:[{sample_id:'donor',changed_gate_ids:['neg','pos'],reasons:['Retained manual scatter gate']}]};
 const review={preview,samples,busy:false,error:'',onApply(){},onCancel(){}};
 const html=renderToStaticMarkup(createElement(NegativeRemoval,review));
 assert.match(html,/Remove Universal negative as the shared negative/);assert.match(html,/Compensation changes in 2 samples/);assert.match(html,/2 gates change in this preview/);assert.match(html,/Negative \(neg\)/);assert.match(html,/Positive \(pos\)/);assert.match(html,/Retained manual scatter gate/);assert.match(html,/Local negative population missing/);assert.match(html,/Donors with invalid automatic fits: 1/);
 assert.match(html,/Current contribution: A-H → B-H">25%/);assert.match(html,/Automatic baseline: A-H → B-H">—/);assert.match(html,/Undo restores gates and compensation together/);assert.doesNotMatch(html,/coefficient cleanup attempts|Remove donor and update compensation/);
 assert.match(html,/>Remove negative and update gates and compensation<\/button>/);
 const busy=renderToStaticMarkup(createElement(NegativeRemoval,{...review,busy:true,error:'Stale base'}));assert.match(busy,/aria-busy="true"/);assert.match(busy,/disabled=""[^>]*>Cancel/);assert.match(busy,/disabled=""[^>]*>Remove negative and update gates and compensation/);assert.match(busy,/Stale base/);
 const noGates=renderToStaticMarkup(createElement(NegativeRemoval,{...review,preview:{...preview,gate_updates:[]}}));assert.match(noGates,/0 gates change in this preview/);
});

test('missing local negative reset shows its warning without inventing fit population counts',()=>{
 const warning='Local negative population is missing; automatic compensation was reset to identity';
 const resetReport={...report,reset_reason:'missing_negative_population',negative_gate_id:null,negative_events:null,positive_events:null,warnings:[warning]};
 const resetState={...state,donors:[{...state.donors[0],status:'valid',report:resetReport}]};
 const html=renderToStaticMarkup(createElement(Matrices,{state:resetState,samples}));assert.match(html,/Automatic baseline reset to identity/);assert.match(html,/Local negative population is missing/);assert.doesNotMatch(html,/null events|0 events|17 events|43 events|Valid calculation/);assert.match(html,/<dd>—<\/dd>/);
 const zh=translateDiagnostic(warning,'zh-CN');assert.match(zh,/缺少本地阴性群体/);assert.equal(translateDiagnostic(zh,'en-US'),warning);
 const preview={state:resetState,removed_sample_id:'negative',detached_node_id:'new',affected_sample_ids:[],gate_updates:[]};
 const review=renderToStaticMarkup(createElement(NegativeRemoval,{preview,samples,busy:false,error:'',onApply(){},onCancel(){}}));assert.match(review,/Donor A · A-H: Automatic baseline reset to identity/);assert.doesNotMatch(review,/Donors with invalid automatic fits/);
});

test('negative reset schema and history conflict diagnostics localize in both directions',()=>{
 for(const message of ['Ordinary missing-negative reset policy requires project version 43','Control metadata changed after this compensation operation; undo the conflicting edits first']){
  const zh=translateDiagnostic(message,'zh-CN');assert.notEqual(zh,message);assert.match(zh,/[\u3400-\u9fff]/);assert.equal(translateDiagnostic(zh,'en-US'),message);
 }
 assert.equal(ordinarySetupComplete({...config,reset_missing_negative:true,controls:[{...config.controls[0],negative_gate_id:null}]}),false);
});
