import test from 'node:test';
import assert from 'node:assert/strict';
import {MatrixCellAcknowledgement,type MatrixCellSequence} from '../src/matrix-cell-sequence.ts';
import {MatrixCellDraft} from '../src/matrix-cell-draft.ts';
const failed={source:2,target:3,percent:50,reason:'Matrix is singular'};
const partial={matrix:[[1,.2],[.5,1]],failures:[failed],attempted:3,applied:2};

test('blur and Apply wait for one acknowledgement then publish exact partial matrix once',async()=>{
 const published:number[][][]=[],notices:{result:MatrixCellSequence|null;open:boolean}[]=[];
 const ack=new MatrixCellAcknowledgement((result,open)=>notices.push({result,open}));let calls=0;
 const cell=new MatrixCellDraft<number[][]>(model=>published.push(model),()=>{});
 cell.begin([[1,.2],[.1,1]],'50',0,800,async()=>{calls++;return (await ack.review(Promise.resolve(partial))).matrix;});
 const blur=cell.confirm(),apply=cell.confirm();assert.equal(blur,apply);
 await Promise.resolve();await Promise.resolve();assert.equal(ack.pending,true);assert.equal(published.length,0);assert.equal(calls,1);
 ack.acknowledge();assert.equal((await apply).model,partial.matrix);assert.equal(published.length,1);assert.equal(cell.rejected,false);
 assert.deepEqual(notices,[{result:partial,open:true},{result:partial,open:false}]);
});
test('all failed pairs remain a reviewable valid baseline after acknowledgement',async()=>{
 const baseline=[[1,.2],[.1,1]],ack=new MatrixCellAcknowledgement(()=>{}),cell=new MatrixCellDraft<number[][]>(()=>{},()=>{});
 cell.begin(baseline,'50',0,800,async()=> (await ack.review(Promise.resolve({...partial,matrix:baseline,applied:0}))).matrix);
 const pending=cell.confirm();await Promise.resolve();await Promise.resolve();ack.acknowledge();assert.deepEqual(await pending,{ok:true,model:baseline});assert.equal(cell.rejected,false);
});
test('Cancel during acknowledgement settles awaiting Apply without publishing or leaking warning',async()=>{
 const notices:unknown[]=[],published:unknown[]=[],ack=new MatrixCellAcknowledgement((result,open)=>notices.push([result,open]));
 const cell=new MatrixCellDraft<number[][]>(model=>published.push(model),()=>{});
 cell.begin([[1,0],[0,1]],'50',0,800,async()=> (await ack.review(Promise.resolve(partial))).matrix);
 const task=cell.confirm();await Promise.resolve();await Promise.resolve();cell.cancel();ack.clear();assert.deepEqual(await task,{ok:false});assert.deepEqual(published,[]);assert.deepEqual(notices.at(-1),[null,false]);assert.equal(ack.pending,false);
});
test('late RPC after clear never opens a modal; new edits remain independent',async()=>{
 const notices:unknown[]=[],ack=new MatrixCellAcknowledgement((result,open)=>notices.push([result,open]));let release!:(value:typeof partial)=>void;
 const old=ack.review(new Promise<typeof partial>(done=>release=done));ack.clear();release(partial);await assert.rejects(old,/cancelled/);assert.deepEqual(notices,[[null,false]]);
 const success={...partial,failures:[],applied:3};assert.equal(await ack.review(Promise.resolve(success)),success);assert.equal(ack.pending,false);
});
test('preflight failures reject unchanged and silent unmount settles pending acknowledgement',async()=>{
 const notices:unknown[]=[],ack=new MatrixCellAcknowledgement((result,open)=>notices.push([result,open]));
 await assert.rejects(ack.review(Promise.reject(Error('stale draft'))),/stale draft/);assert.deepEqual(notices,[]);
 const pending=ack.review(Promise.resolve(partial));await Promise.resolve();ack.clear(false);await assert.rejects(pending,/cancelled/);assert.equal(notices.length,1);assert.equal(ack.pending,false);
});
