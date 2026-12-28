import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Workspace } from '../src/types';
import { treeExpansion, branchSamples, scopedSamples, plotNameMatches, plotNameEdit, plotDeletionIssue, setTreePlots, planTreeMove, moveTreeSamples } from '../src/tree-operations.ts';

function setup() {
  const sample=(id:string)=>({
    id, active_plot_id:id+'1', gates:[{id:'gate-'+id}],
    plots:[{id:id+'1',visible:true},{id:id+'2',visible:false}],
  });
  const node=(id:string,parent_id:string|null,sample_ids?:string[])=>({
    id,name:id,parent_id,sample_ids:sample_ids??[],kind:sample_ids?'specimen':'group',control:null,
  });
  return {
    samples:[sample('a'),sample('b'),sample('c')],active_id:'a',
    experiment_hierarchy:{name:'Study',nodes:[
      node('parent',null),node('child','parent'),node('source','child',['a','b']),
      node('destination',null,['c']),node('empty','parent',[]),
    ]},
  } as unknown as Workspace;
}

test('expansion covers only the requested branch, including descendants and nested leaves',()=>{
  const w=setup(),patch=treeExpansion(w,{kind:'node',id:'parent'},['a','b'],false);
  assert.equal(patch['node:child'],false);
  assert.equal(patch['node:empty'],false);
  assert.equal(patch['node:destination'],undefined);
  assert.equal(patch['logical:b'],false);
  assert.equal(patch['sample:c'],undefined);
  const all=treeExpansion(w,{kind:'root'},['a','b','c'],true);
  assert.ok(all['fits:b']&&all['legacy:c']&&all['node:destination']);
  assert.deepEqual(scopedSamples(w,['b','a','b','missing']).map(s=>s.id),['b','a']);
});

test('a plot rename survives activation but cannot cross samples, stale names or protected plots',()=>{
  const w=setup(), s=w.samples[1], plot={...s.plots[1], name:"Old"};
  const draft={sampleId:s.id,plotId:plot.id,original:plot.name};
  assert.equal(plotNameMatches(draft,s,{...plot,visible:true}),true);
  assert.equal(plotNameMatches(draft,w.samples[0],plot),false);
  assert.equal(plotNameMatches(draft,s,{...plot,id:s.plots[0].id}),false);
  assert.equal(plotNameMatches(draft,s,{...plot,name:"New"}),false);
  assert.equal(plotNameMatches(draft,s,{...plot,can_rename:false}),false);
});
test('plot names preserve internal spaces and text, never write blanks, no-ops or truncated names',()=>{
  assert.deepEqual(plotNameEdit("Old","  图  A  "),{name:"图  A"});
  assert.equal(plotNameEdit("Old"," 　").issue,"blank");
  assert.equal(plotNameEdit("Old"," Old ").issue,"unchanged");
  assert.equal(plotNameEdit(" Old "," Old ").issue,"unchanged");
  assert.equal(plotNameEdit("Old","图".repeat(120)).name,"图".repeat(120));
  assert.equal(plotNameEdit("Old","a".repeat(121)).issue,"long");
});

test('delete all plots targets the clicked sample, including minimized plots, independently of activation',()=>{
  const w=setup(), sample=w.samples[1];
  for(const p of sample.plots)p.visible=false;
  assert.notEqual(sample.id,w.active_id);
  assert.equal(plotDeletionIssue(sample,[]),undefined);
  assert.equal(plotDeletionIssue(sample,[w.active_id!]),undefined);
  assert.equal(plotDeletionIssue(sample,[sample.id]),undefined);
  assert.equal(plotDeletionIssue(sample,[sample.id,w.active_id!]),'multiple');
  assert.equal(plotDeletionIssue({...sample,plots:[]},[]),'empty');
});
test('a protected minimized plot blocks deleting the entire set without affecting siblings',()=>{
  const w=setup(), sample=w.samples[0];
  sample.plots[1].can_delete=false;
  assert.equal(plotDeletionIssue(sample,[sample.id]),'protected');
  assert.equal(plotDeletionIssue(w.samples[1],[]),undefined);
  assert.equal(sample.plots.length,2);
});

function windows(before:Workspace, failId=''){
  let w=structuredClone(before);
  const calls:string[]=[];
  const bridge={
    initialize:async()=>w,
    setPlotVisible:async(id:string,visible:boolean)=>{
      calls.push(id);
      w=structuredClone(w);
      const s=w.samples.find(s=>s.plots.some(p=>p.id===id))!;
      s.plots.find(p=>p.id===id)!.visible=visible;
      s.active_plot_id=visible?id:s.plots.find(p=>p.visible)?.id??null;
      if(id===failId&&visible)throw Error('Lost response');
      return w;
    },
  };
  return {calls,bridge};
}
test('visibility uses scoped IDs, preserves focus, supports closing every plot and re-opening it',async()=>{
  const w=setup(),{calls,bridge}=windows(w);
  const opened=await setTreePlots(w,['b','b'],true,bridge);
  assert.deepEqual(calls,['b2','b1']);
  assert.equal(opened.workspace.active_id,'a');
  assert.equal(opened.workspace.samples[1].active_plot_id,'b1');
  assert.deepEqual(opened.workspace.samples[0],w.samples[0]);
  const closed=await setTreePlots(opened.workspace,['a','b','c'],false,bridge);
  assert.ok(closed.workspace.samples.every(s=>!s.active_plot_id&&!s.plots.some(p=>p.visible)));
  const again=await setTreePlots(closed.workspace,['a','b','c'],true,bridge);
  assert.ok(again.workspace.samples.every(s=>s.active_plot_id===s.id+'1'&&s.plots.every(p=>p.visible)));
  assert.deepEqual(again.workspace.samples.map(s=>s.gates),w.samples.map(s=>s.gates));
});
test('visibility recovery re-reads the engine and restores every affected sample after lost response',async()=>{
  const w=setup(),{bridge}=windows(w,'b2');
  const result=await setTreePlots(w,['a','b'],true,bridge);
  assert.equal(result.error,'Lost response');
  assert.equal(result.restored,true);
  assert.deepEqual(result.workspace,w);
});
test('current-well visibility includes protected plots and leaves other samples and all gates untouched',async()=>{
  const w=setup(), current=w.samples[0];
  current.location={plate:'Source',well:'B2'};
  current.events=1765078;
  current.plots[0].can_delete=false;
  const {bridge,calls}=windows(w);
  const closed=await setTreePlots(w,[current.id],false,bridge);
  assert.deepEqual(calls,['a1']);
  assert.equal(closed.workspace.active_id,current.id);
  assert.equal(closed.workspace.samples[0].active_plot_id,null);
  assert.ok(closed.workspace.samples[0].plots.every(p=>!p.visible));
  await setTreePlots(closed.workspace,[current.id],false,bridge);
  assert.deepEqual(calls,['a1']);
  const reopened=await setTreePlots(closed.workspace,[current.id],true,bridge);
  assert.deepEqual(calls,['a1','a2','a1']);
  const expected=structuredClone(w);
  expected.samples[0].plots[1].visible=true;
  assert.deepEqual(reopened.workspace,expected);
});

test('failed close restores visibility and focus, even if the last restoration response is lost',async()=>{
  const w=setup();
  w.samples[0].plots[1].visible=true;
  const {bridge,calls}=windows(w);
  const result=await setTreePlots(w,['a'],false,{
    initialize:bridge.initialize,
    async setPlotVisible(id,visible){
      const next=await bridge.setPlotVisible(id,visible);
      if(calls.length===2 || calls.length===5)throw Error('Lost response');
      return next;
    },
  });
  assert.deepEqual(calls,['a1','a2','a1','a2','a1']);
  assert.equal(result.error,'Lost response');
  assert.equal(result.restored,true);
  assert.deepEqual(result.workspace,w);
});

test('a different active sample, well or plot roster stops both forward and recovery commands',async()=>{
  for (const change of ['sample','well','plot']) for (const lost of [false,true]) {
    const w=setup();
    w.samples[0].location={plate:'Source',well:'B2'};
    const other=structuredClone(w);
    if(change==='sample')other.active_id='b';
    if(change==='well')other.samples[0].location!.well='B3';
    if(change==='plot')other.samples[0].plots[0].id='new';
    const calls:string[]=[];
    await assert.rejects(()=>setTreePlots(w,['a'],true,{
      initialize:async()=>other,
      async setPlotVisible(id){
        calls.push(id);
        if(lost)throw Error('Lost response');
        return other;
      },
    }),/Invalid plot visibility/);
    assert.deepEqual(calls,['a2']);
  }
});

test('recovery never unhides an unrequested plot changed after failure',async()=>{
  const w=setup();
  w.samples[0].plots[1].visible=true;
  w.samples[0].active_plot_id='a2';
  const changed=structuredClone(w);
  changed.samples[0].plots[1].visible=false;
  changed.samples[0].active_plot_id='a1';
  const calls:string[]=[];
  const result=await setTreePlots(w,['a'],false,{
    initialize:async()=>changed,
    async setPlotVisible(id){
      calls.push(id);
      throw Error('Rejected');
    },
  });
  assert.deepEqual(calls,['a1']);
  assert.equal(result.error,'Rejected');
  assert.equal(result.restored,false);
  assert.deepEqual(result.workspace,changed);
});

test('one batch for a 384-well plate and no extra undo after a lost success response',async()=>{
  const w=setup();
  w.can_undo_organization=false;
  w.samples=Array.from({length:384},(_,i)=>({...w.samples[0],id:String(i)}));
  const ids=w.samples.map(s=>s.id).reverse();
  w.active_id=ids[0];
  const nodes=w.experiment_hierarchy!.nodes;
  nodes[2].sample_ids=ids.slice().reverse();
  nodes[3].sample_ids=[];
  assert.deepEqual(planTreeMove(w,ids).destinations.map(n=>n.id),['destination','empty']);
  let calls=0;
  const placed=structuredClone(w);
  placed.experiment_hierarchy!.nodes[2].sample_ids=[];
  placed.experiment_hierarchy!.nodes[3].sample_ids=ids;
  const result=await moveTreeSamples(w,ids,'destination',{
    organizeSamples: async({rows})=>{
      calls++;
      assert.deepEqual(rows,ids.map(sample_id=>({sample_id,specimen_id:'destination'})));
      throw Error('lost response');
    },
    initialize:async()=>placed,
    moveExperimentSample:async()=>assert.fail('unexpected extra command'),
    undoCompensation:async()=>assert.fail('wrong undo')
  });
  assert.equal(calls,1);
  assert.equal(result.error,undefined);
  assert.equal(result.workspace,placed);
});
test('moves reject controls, linked samples, missing members, self-destination, and batches beyond undo capacity',async()=>{
  const w=setup();
  assert.deepEqual(planTreeMove(w,['b','a']).destinations.map(n=>n.id),['destination','empty']);
  assert.equal(planTreeMove(w,['b','missing']).problem,'unavailable');
  w.samples[1].compensation_source_id='c';
  assert.equal(planTreeMove(w,['a','b']).problem,'bound');
  w.samples[1].compensation_source_id=null;
  w.experiment_hierarchy!.nodes[2].control={kind:'ordinary',source_id:'a'};
  assert.equal(planTreeMove(w,['a','b']).problem,'bound');
  assert.ok(!planTreeMove(w,['c']).destinations.some(n=>n.id==='source'));
  w.samples=Array.from({length:51},(_,i)=>({...w.samples[0],id:String(i)}));
  assert.equal(planTreeMove(w,w.samples.map(s=>s.id)).problem,'limit');
});
function moves(before:Workspace, failure:'none'|'lost'|'foreign'='none'){
  let w=structuredClone(before);
  const history:Workspace[]=[];
  const bridge={
    initialize:async()=>w,
    moveExperimentSample:async(id:string,dest:string)=>{
      history.push(w);
      w=structuredClone(w);
      const nodes=w.experiment_hierarchy!.nodes;
      nodes.reverse(); // Rust may canonicalize node order on commit.
      for(const node of nodes)node.sample_ids=node.sample_ids.filter(s=>s!==id);
      nodes.find(n=>n.id===dest)!.sample_ids.push(id);
      w.can_undo_compensation=true;
      if(history.length===2&&failure!=='none'){
        if(failure==='foreign')nodes[0].name='Unexpected hierarchy';
        throw Error('Lost response');
      }
      return w;
    },
    undoCompensation:async()=>w=history.pop()!,
  };
  return {bridge,history};
}
test('sample moves preserve selection order through canonicalized node ordering',async()=>{
  const w=setup(),{bridge,history}=moves(w);
  const result=await moveTreeSamples(w,['b','a'],'destination',bridge);
  assert.equal(result.error,undefined);
  assert.deepEqual(result.workspace.experiment_hierarchy!.nodes[3].sample_ids,['c','b','a']);
  assert.deepEqual(result.workspace.samples,w.samples);
  assert.equal(result.workspace.active_id,w.active_id);
  assert.equal(history.length,2);
  await assert.rejects(()=>moveTreeSamples(w,['a'],'source',bridge),/Invalid destination/);
  assert.equal(history.length,2);
});
test('lost response rolls back matching moves, unrelated organization changes block undo',async()=>{
  const w=setup(),first=moves(w,'lost'),second=moves(w,'foreign');
  const result=await moveTreeSamples(w,['a','b'],'empty',first.bridge);
  assert.equal(result.restored,true);
  assert.deepEqual(result.workspace,w);
  assert.equal(first.history.length,0);
  const conflict=await moveTreeSamples(w,['a','b'],'empty',second.bridge);
  assert.equal(conflict.restored,false);
  assert.equal(second.history.length,2);
});

test('branch actions take the sample union once, excluding siblings, mixed kinds and obsolete IDs',()=>{
  const workspace=setup();
  assert.deepEqual(branchSamples(workspace,['parent','child']),['a','b']);
  assert.deepEqual(branchSamples(workspace,['empty','destination']),['c']);
  assert.deepEqual(branchSamples(workspace,['destination','source']),['a','b','c']);
  assert.deepEqual(branchSamples(workspace,['parent','source']),[]);
  assert.deepEqual(branchSamples(workspace,['parent','missing']),[]);
  assert.deepEqual(branchSamples(workspace,[]),[]);
});

test('selected plot visibility uses exact owner pairs and leaves sibling visibility untouched',async()=>{
  const w=setup(),{calls,bridge}=windows(w);
  const items=[{sampleId:'b',plotId:'b2'},{sampleId:'c',plotId:'c2'}];
  const opened=await setTreePlots(w,['b','c'],true,bridge,items);
  assert.deepEqual(calls,['b2','c2']);
  assert.equal(opened.workspace.active_id,'a');
  const closed=await setTreePlots(opened.workspace,['b','c'],false,bridge,items);
  assert.deepEqual(calls,['b2','c2','b2','c2']);
  assert.deepEqual(closed.workspace,w);
});

test('ambiguous, stale or wrong-sample plot selections reject the entire operation before writing',async()=>{
  const w=setup(),{calls,bridge}=windows(w);
  const valid={sampleId:'b',plotId:'b2'};
  for(const items of [[],[valid,valid],[valid,{sampleId:'a',plotId:'b1'}],
    [valid,{sampleId:'c',plotId:'c1'}],[valid,{sampleId:'a',plotId:'deleted'}]]){
    await assert.rejects(setTreePlots(w,['a','b'],true,bridge,items),/Invalid plot selection/);
  }
  w.samples[2].plots[1].id='b2';
  await assert.rejects(setTreePlots(w,['b'],true,bridge,[valid]),/Invalid plot selection/);
  assert.deepEqual(calls,[]);
});

test('multi-plot write failure restores visibility and focus in both touched samples',async()=>{
  const w=setup(),{bridge}=windows(w,'c2');
  const items=[{sampleId:'b',plotId:'b2'},{sampleId:'c',plotId:'c2'}];
  const recovery=await setTreePlots(w,['b','c'],true,bridge,items);
  assert.equal(recovery.restored,true);
  assert.deepEqual(recovery.workspace,w);
});
