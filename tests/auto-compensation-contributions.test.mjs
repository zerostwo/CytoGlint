import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const server=await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});after(()=>server.close());
const {default:Calculator,AutoCompensationContributionReview:Review,AutoCompensationContributionDetails:Details}=await server.ssrLoadModule('/src/AutoCompensation.tsx');
const {translate}=await server.ssrLoadModule('/src/i18n-core.ts');
const contribution={sample_id:'donor-1',parameter:'A-H',owned_parameters:['A-H'],automatic_column:{parameter:'A-H',receivers:['B-H','A-H','C-A'],values:[.25,1,-.125]}};
const samples=[{id:'donor-1',name:'Single stain A',gates:[{id:'positive',name:'Positive gate'}],original_channels:[{name:'C-A'},{name:'A-H'},{name:'B-H'}]},{id:'negative-2',name:'Universal negative',gates:[{id:'negative',name:'Negative gate'}]}];
const report={channels:['A-H','C-A','B-H'],matrix:[[1,.91,.92],[.44,1,.93],[.55,.94,1]],model:{channels:[0,1,2],matrix:[],method:'compensation'},pairs:[],warnings:[],populations:[{parameter:'A-H',sample_id:'wrong-donor',negative_sample_id:'wrong',negative_gate_id:'wrong',positive_gate_id:'wrong',positive_events:999,negative_events:999},{parameter:'A-H',sample_id:'donor-1',negative_sample_id:'negative-2',negative_gate_id:'negative',positive_gate_id:'positive',positive_events:43,negative_events:17}],contributions:[contribution]};
const details=(change={})=>renderToStaticMarkup(createElement(Details,{contribution,report,samples,...change}));
test('backend standalone columns use receiver/source orientation and independent named domains',()=>{
 const html=details();assert.match(html,/aria-label="Standalone A-H → B-H">25%/);assert.match(html,/aria-label="Aggregate A-H → B-H">55%/);
 assert.match(html,/aria-label="Standalone A-H → C-A">-12.5%/);assert.match(html,/aria-label="Aggregate A-H → C-A">44%/);
 assert.match(html,/aria-label="Standalone A-H → A-H">100%/);assert.doesNotMatch(html,/A-A/);assert.match(html,/H\/A counterparts are not added automatically/);
});
test('population evidence matches both donor ID and parameter and uses reported snapshot counts',()=>{
 const html=details();assert.match(html,/Single stain A \(donor-1\)/);assert.match(html,/Universal negative \(negative-2\)/);assert.match(html,/Positive gate \(positive\) · 43 events/);assert.match(html,/Negative gate \(negative\) · 17 events/);assert.doesNotMatch(html,/999|wrong-donor/);
});
test('missing donor, gate, population and matrix axes stay explicitly unavailable without inventing coefficients',()=>{
 const html=details({samples:[]});assert.match(html,/Unavailable sample \(donor-1\)/);assert.match(html,/Unavailable population \(positive\)/);assert.match(html,/43 events/);
 const missing=details({contribution:{...contribution,parameter:'Absent'},report:{...report,populations:[]}});assert.match(missing,/Population evidence is unavailable/);assert.match(missing,/aria-label="Standalone Absent → B-H">—/);assert.doesNotMatch(missing,/>0%|>100%/);
});
test('selection exposes distinct source contributions even when one donor supplies multiple parameters',()=>{
 const second={...contribution,parameter:'B-H',owned_parameters:['B-H']};const html=renderToStaticMarkup(createElement(Review,{report:{...report,contributions:[contribution,second]},samples}));
 assert.match(html,/A-H · Single stain A \(donor-1\)/);assert.match(html,/B-H · Single stain A \(donor-1\)/);assert.match(html,/data-contribution-source="A-H"/);assert.match(html,/Inspect each selected control/);
 const selected=details({contribution:{...second,automatic_column:{parameter:'B-H',receivers:['A-H','B-H'],values:[.07123456789,1]}}});assert.match(selected,/Standalone B-H → A-H"><data value="0\.07123456789" title="7\.123456789%">7\.12%<\/data>/);
});
test('older reports do not derive source evidence from aggregate and saved reports are clearly labelled',()=>{
 const html=renderToStaticMarkup(createElement(Review,{report:{...report,contributions:undefined},samples,saved:true}));assert.match(html,/Saved calculation: source contributions/);assert.match(html,/Calculate again to inspect contributions/);assert.doesNotMatch(html,/<output/);
 const target={id:'target',name:'Target',original_channels:[{name:'A-H',label:'A-H',range:100},{name:'B-H',label:'B-H',range:100}],channels:[],gates:[],compensation_state:null,auto_compensation:{status:'valid',error:null,automatic_model:null,manual_parameters:[],input:{target_sample_id:'target',controls:[],universal_negative:null},report}};
 const full=renderToStaticMarkup(createElement(Calculator,{workspace:{active_id:'target',samples:[target,...samples]},busy:false,onClose(){}}));assert.match(full,/Saved calculation: source contributions/);assert.match(full,/Standalone A-H → B-H">25%/);
});
test('all contribution UI labels have English default and independent Chinese text with scientific interpolation preserved',()=>{
 for(const key of ['Title','Saved','Help','Select','Donor','Owned','Events','MissingSample','MissingGate','NoPopulation','Column','Receiver','Standalone','Aggregate','Value','AggregateValue','Identity','Unavailable']){const id=`autoComp.contribution${key}`,args={source:'A-H',target:'B-H',id:'donor-1',name:'Control',parameters:'A-H',count:17};assert.notEqual(translate(id,args,'en-US'),id);assert.match(translate(id,args,'zh-CN'),/[㐀-鿿]/);}
 assert.equal(translate('autoComp.contributionValue',{source:'A-H',target:'B-H'},'zh-CN'),'独立贡献 A-H → B-H');
});
