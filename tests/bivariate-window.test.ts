import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {BiVariatePreview, BiVariatePreviewRequest} from '../src/bivariate-compensation.ts';
import {MAX_WINDOW_EVENTS} from '../src/bivariate-settings.ts';
import {previewWindow, windowChoice, windowEvents} from '../src/bivariate-window.ts';

test('only the selected unit is used; enforce the same count bounds and 0.01% precision as the grid',()=>{
  const count=(count:string)=>windowChoice({unit:'count',count,percent:'0'});
  const percent=(percent:string)=>windowChoice({unit:'percent',count:'-1',percent});
  for (const n of ['','   ','1.5','-1','NaN','Infinity',String(MAX_WINDOW_EVENTS+1)]) assert.equal(count(n),null);
  for (const n of ['','-1','NaN','Infinity','0','100.01','0.001','99.992']) assert.equal(percent(n),null);
  assert.equal(windowEvents(120013,count('0')!),0);
  assert.equal(windowEvents(120013,count(String(MAX_WINDOW_EVENTS))!),120013);
  assert.equal(windowEvents(120013,count('50001')!),50001);
  assert.equal(windowEvents(120013,percent('75')!),90010);
  assert.equal(windowEvents(120013,percent('0.01')!),13);
  assert.equal(windowEvents(1,percent('0.01')!),1);
  assert.equal(windowEvents(0,percent('100')!),0);
  assert.deepEqual(percent('33.30'),{unit:'percent',value:33.3});
});

const request:BiVariatePreviewRequest={
  sample_id:'test',base:'base',mode:'editing',gate_id:'displayed',plot_type:'density',
  matrix:[[1,.03],[.07,1]],panels:[{x:0,y:1}],max_events:50,
  x_transform:{type:'linear'},y_transform:{type:'linear'},
};
function response(input:BiVariatePreviewRequest):BiVariatePreview {
  return {
    sample_id:input.sample_id,mode:input.mode,preview_events:input.max_events,population_total:100,sample_total:120,
    panels:[{x:0,y:1,data:{bounds:[0,1,0,1],points:[],shown:0,total:input.max_events}}],
  };
}

test('a trial reuses the painted gate, matrix and axes and never mutates the accepted request or result',async()=>{
  const result=response(request);
  const before=structuredClone({request,result});
  const calls:BiVariatePreviewRequest[]=[];
  const run=async(q:BiVariatePreviewRequest)=>{calls.push(q);return response(q);};
  const trial=await previewWindow(request,result,{},75,true,run,()=>true);
  const expected={...before.request,max_events:75};
  assert.deepEqual(calls,[expected,{...expected,mode:'blank',plot_type:'scatter'}]);
  assert.deepEqual(trial,{data:response(expected),raw:response({...expected,mode:'blank'})});
  assert.deepEqual({request,result},before);
  const single=await previewWindow(request,result,{},40,false,run,()=>true);
  assert.deepEqual(single,{data:response({...before.request,max_events:40})});
  assert.equal(calls.length,3);
});

test('a dismissed trial never starts another layer or publishes either stale response',async()=>{
  for(const end of [1,2]){
    let sent=0;
    const trial=await previewWindow(request,response(request),{},75,true,async q=>{++sent;return response(q);},()=>sent<end);
    assert.equal(sent,end);
    assert.equal(trial,undefined);
  }
});

test('a mismatched sample, population, event count or raw layer rejects the entire preview',async()=>{
  for(const layer of ['editing','blank']) for(const change of [
    {sample_id:'other'},{sample_total:200},{population_total:101},{preview_events:50},{panels:[]},
  ]) {
    await assert.rejects(previewWindow(request,response(request),{},75,true,async q=>({
      ...response(q),...(q.mode===layer?change:{}),
    }),()=>true),/requested plot viewports/);
  }
});
