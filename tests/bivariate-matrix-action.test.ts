import test from 'node:test';
import assert from 'node:assert/strict';
import {BiVariateMatrixActionDraft,type BiVariateMatrixActionResult} from '../src/bivariate-matrix-action.ts';
import {MatrixCellAcknowledgement} from '../src/matrix-cell-sequence.ts';
import {MatrixCellDraft} from '../src/matrix-cell-draft.ts';
const baseline=[[1,.2],[.1,1]],exact=[[1,.0731234567890123],[.1,1]];
const result:BiVariateMatrixActionResult={matrix:exact,failures:[],attempted:2,applied:2};
const failure={source:4,target:9,percent:50,reason:'singular'};

test('bulk waits for confirmed partial cell acknowledgement, submits exact returned matrix once, then reports bulk failures inline',async()=>{
 const notices:{open:boolean;value:unknown}[]=[],published:number[][][]=[],requests:number[][][]=[],pending:boolean[]=[];
 const feedback=new MatrixCellAcknowledgement((value,open)=>notices.push({value,open}));
 const cell=new MatrixCellDraft<number[][]>(()=>{},()=>{});
 cell.begin(baseline,'50',0,800,async()=> (await feedback.review(Promise.resolve({...result,failures:[failure],applied:1}))).matrix);
 const bulk=new BiVariateMatrixActionDraft(value=>{published.push(value.matrix);feedback.report(value);},value=>pending.push(value),error=>assert.fail(error));
 const execute=()=>bulk.run(()=>cell.confirm(),baseline,async matrix=>{requests.push(matrix);return {...result,failures:[failure],applied:1};});
 const running=execute();assert.equal(await execute(),false);await Promise.resolve();await Promise.resolve();assert.equal(requests.length,0);assert.equal(feedback.pending,true);
 feedback.acknowledge();assert.equal(await running,true);assert.equal(requests[0],exact);assert.equal(published[0],exact);
 assert.deepEqual(pending,[true,false]);assert.equal(notices.at(-1)?.open,false);assert.equal(feedback.pending,false);
});
test('invalid cell confirmation prevents bulk dispatch and its own diagnostic is retained',async()=>{
 let requests=0;const errors:string[]=[],bulk=new BiVariateMatrixActionDraft(()=>assert.fail('publish'),()=>{},error=>errors.push(error));
 assert.equal(await bulk.run(async()=>({ok:false}),baseline,async()=>{requests++;return result;}),false);assert.equal(requests,0);assert.deepEqual(errors,[]);assert.equal(bulk.active,false);
});
test('Cancel while waiting for cell acknowledgement prevents action request',async()=>{
 let requests=0;const feedback=new MatrixCellAcknowledgement(()=>{}),cell=new MatrixCellDraft<number[][]>(()=>{},()=>{});
 cell.begin(baseline,'50',0,800,async()=> (await feedback.review(Promise.resolve({...result,failures:[failure]}))).matrix);
 const bulk=new BiVariateMatrixActionDraft(()=>assert.fail('publish'),()=>{},()=>assert.fail('error'));
 const running=bulk.run(()=>cell.confirm(),baseline,async()=>{requests++;return result;});await Promise.resolve();await Promise.resolve();
 bulk.cancel();cell.cancel();feedback.clear();assert.equal(await running,false);assert.equal(requests,0);
});
test('late cancelled action cannot publish or unlock a new generation',async()=>{
 const published:unknown[]=[],pending:boolean[]=[];let oldRelease!:(value:BiVariateMatrixActionResult)=>void,newRelease!:(value:BiVariateMatrixActionResult)=>void;
 const bulk=new BiVariateMatrixActionDraft(value=>published.push(value),value=>pending.push(value),()=>assert.fail('error'));
 const old=bulk.run(async()=>({ok:true}),baseline,()=>new Promise(resolve=>oldRelease=resolve));await Promise.resolve();bulk.cancel();
 const next=bulk.run(async()=>({ok:true}),baseline,()=>new Promise(resolve=>newRelease=resolve));await Promise.resolve();oldRelease(result);assert.equal(await old,false);assert.equal(bulk.active,true);assert.deepEqual(published,[]);
 newRelease(result);assert.equal(await next,true);assert.deepEqual(published,[result]);assert.deepEqual(pending,[true,false,true,false]);
});
test('bulk preflight failure preserves confirmed draft and later actions remain possible',async()=>{
 const errors:string[]=[],published:unknown[]=[],bulk=new BiVariateMatrixActionDraft(value=>published.push(value),()=>{},error=>errors.push(error));
 assert.equal(await bulk.run(async()=>({ok:true,model:exact}),baseline,async matrix=>{assert.equal(matrix,exact);throw Error('stale');}),false);
 assert.deepEqual(errors,['stale']);assert.deepEqual(published,[]);assert.equal(await bulk.run(async()=>({ok:true}),exact,async()=>result),true);assert.equal(published[0],result);
});
test('silent unmount discards late failure without UI callbacks',async()=>{
 const pending:boolean[]=[],bulk=new BiVariateMatrixActionDraft(()=>assert.fail('publish'),value=>pending.push(value),()=>assert.fail('error'));let reject!:(cause:Error)=>void;
 const task=bulk.run(async()=>({ok:true}),baseline,()=>new Promise((_,fail)=>reject=fail));await Promise.resolve();bulk.cancel(false);reject(Error('late'));assert.equal(await task,false);assert.deepEqual(pending,[true]);
});
