import assert from "node:assert/strict";
import test from "node:test";
import { restorePlotTransfer } from "../src/plot-transfer.ts";
import { plotUpdates } from "../src/plot-updates.ts";
import type { Workspace } from "../src/types";

function frame() {
  return {
    active_plot_id:"p", active_id:"s", plot:null,
    plot_views:["p","q"].map(id=>({id,sample_id:"s",
      data:{sample_id:"s",plot_id:id,shown:2,sample_total:12,points:[],indices:[]}})),
  } as unknown as Workspace;
}

const block=[0,2,1, Math.PI,-0,1,3, -1,Number.MIN_VALUE,0,11];

test("transferred workspace keeps f64 coordinates, acquisition order and independent drafts",()=>{
  const decode=plotUpdates();
  const accepted=frame();
  const both=new Float64Array([...block,1,2,0, 6,-2,0,7, 1,2,1,10]);
  restorePlotTransfer(accepted,both);
  decode(accepted);
  assert.equal(accepted.plot,accepted.plot_views[0].data);
  assert.deepEqual(accepted.plot.points,[[Math.PI,-0,true],[-1,Number.MIN_VALUE,false]]);
  assert.deepEqual(accepted.plot.indices,[3,11]);
  assert.deepEqual(accepted.plot_views[1].data.points,[[6,-2,false],[1,2,true]]);
  const draft=frame();
  const changed=both.slice();
  changed[3]=22;
  restorePlotTransfer({workspace:draft},changed);
  assert.equal(draft.plot?.points[0][0],22);
  const delta=frame();
  Object.assign(delta.plot_views[0],{data:{reuse_plot:true,membership:"01"}});
  Object.assign(delta,{plot:{reuse_plot:true}});
  restorePlotTransfer(delta,both.slice(block.length));
  decode(delta);
  assert.deepEqual(delta.plot?.points,[[Math.PI,-0,false],[-1,Number.MIN_VALUE,true]]);
  assert.equal(accepted.plot.points[0][2],true);
});

test("reject malformed buffers before accepting a plot revision",()=>{
  for (const [i,value] of [[0,-1],[0,2],[1,1],[1,2.5],[2,2],[3,Infinity],[4,NaN],[5,3],[6,-1],[6,12],[6,1.5]]) {
    const data=new Float64Array(block);
    data[i]=value;
    assert.throws(()=>restorePlotTransfer(frame(),data),/Invalid plot transfer/);
  }
  for (const data of [block.slice(0,-1),[...block,0],[...block,...block]]) {
    assert.throws(()=>restorePlotTransfer(frame(),new Float64Array(data)),/Invalid plot transfer/);
  }
  const wrong=frame();
  wrong.active_plot_id="q";
  assert.throws(()=>restorePlotTransfer(wrong,new Float64Array(block)),/Invalid plot transfer/);
});
