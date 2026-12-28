import test from 'node:test';
import assert from 'node:assert/strict';
import {readMatrixClipboardAt,MatrixClipboardDraft,matrixClipboardTSV,matrixClipboardPercent,matrixClipboardTrustedPercent} from '../src/matrix-clipboard.ts';
import {MatrixCellAcknowledgement} from '../src/matrix-cell-sequence.ts';

test('copy transports source rows and receiver columns as full precision header TSV with CRLF',()=>{
 const text=matrixClipboardTSV({labels:['FL1','FL2'],values:[['100','10'],['22.123456789','100']]});
 assert.equal(text,'Source / Receiver\tFL1\tFL2\r\nFL1\t100\t10\r\nFL2\t22.123456789\t100');
 assert.equal(matrixClipboardTSV({labels:['same','same'],values:[['100','1'],['2','100']]},{row:1,column:0,endRow:1,endColumn:1}),'Source / Receiver\tsame\tsame\r\nsame\t2\t100');
});
test('rectangular selection normalizes reverse endpoints and sanitizes labels without numeric rounding',()=>{
 const value=matrixClipboardTSV({labels:['A\tX','B\nY'],values:[['100','0.00000001'],['-100','100']]},{row:1,column:1,endRow:0,endColumn:0});
 assert.match(value,/A X/);assert.match(value,/B Y/);assert.match(value,/1e-8/);
 assert.throws(()=>matrixClipboardTSV({labels:['A'],values:[['NaN']]}),/clipboardInvalid/);
 assert.throws(()=>matrixClipboardTSV({labels:['A'],values:[['100']]},{row:0,column:0,endRow:1,endColumn:1}),/clipboardInvalid/);
});
test('copy threshold matches replay ratio threshold and trusted returned values retain exact acceptance',()=>{
 assert.equal(matrixClipboardPercent(-1e-11),'0');assert.equal(matrixClipboardPercent(1e-10),'1e-8');assert.equal(matrixClipboardPercent(.22123456789),String(.22123456789*100));
 const matrix=[[.0731234567890123,1],[-1,1]];
 assert.equal(matrixClipboardTrustedPercent(matrix[0][0]*100,0,0,matrix),true);
 assert.equal(matrixClipboardTrustedPercent(100,1,0,matrix),true);assert.equal(matrixClipboardTrustedPercent(-100,0,1,matrix),true);
 assert.equal(matrixClipboardTrustedPercent(150,1,0,matrix),false);assert.equal(matrixClipboardTrustedPercent(NaN,0,0,matrix),false);
});
test('Paste, Apply and Create share one task and await one partial-failure acknowledgement',async()=>{
 const notices:unknown[]=[],published:unknown[]=[],busy:boolean[]=[];const feedback=new MatrixCellAcknowledgement((value,open)=>notices.push([value,open]));
 const result={matrix:[[1,.25],[.1,1]],failures:[{source:2,target:3,percent:25,reason:'singular'}],attempted:3,applied:2};let calls=0;
 const draft=new MatrixClipboardDraft<typeof result>(value=>published.push(value),value=>busy.push(value),error=>assert.fail(error));
 const paste=draft.run(async()=>{calls++;return feedback.review(Promise.resolve(result));});const apply=draft.wait(),create=draft.wait();assert.equal(paste,apply);assert.equal(apply,create);
 await Promise.resolve();await Promise.resolve();assert.equal(calls,1);assert.equal(published.length,0);assert.equal(feedback.pending,true);
 feedback.acknowledge();assert.equal((await apply).result,result);assert.equal((await create).result,result);assert.equal((await draft.wait()).result,result);assert.equal(published.length,1);assert.deepEqual(busy,[true,false]);
});
test('Cancel invalidates late clipboard results and cannot unlock or overwrite a newer paste',async()=>{
 const published:number[]=[],busy:boolean[]=[];const draft=new MatrixClipboardDraft<number>(value=>published.push(value),value=>busy.push(value),error=>assert.fail(error));let release!:(value:number)=>void,releaseNew!:(value:number)=>void;
 const old=draft.run(async()=>new Promise(resolve=>release=resolve));await Promise.resolve();draft.clear();const next=draft.run(async()=>new Promise(resolve=>releaseNew=resolve));await Promise.resolve();release(1);assert.equal((await old).ok,false);assert.equal(draft.active,true);assert.deepEqual(published,[]);
 releaseNew(2);assert.equal((await next).result,2);assert.deepEqual(published,[2]);assert.deepEqual(busy,[true,false,true,false]);
});
test('failed or invalid prepared paste blocks Apply until corrected or explicitly cleared',async()=>{
 const errors:string[]=[],draft=new MatrixClipboardDraft<number>(()=>{},()=>{},value=>errors.push(value));
 assert.equal((await draft.run(async()=>{throw Error('stale model');})).ok,false);assert.deepEqual(errors,['stale model']);assert.equal((await draft.wait()).ok,false);
 assert.equal((await draft.run(async()=>null)).ok,false);draft.clear();assert.deepEqual(await draft.wait(),{ok:true});assert.equal((await draft.run(async()=>7)).result,7);
});
test('cancelled acknowledgement releases pending Apply without a publish or extra failure',async()=>{
 const feedback=new MatrixCellAcknowledgement(()=>{}),draft=new MatrixClipboardDraft<number>(()=>assert.fail('publish'),()=>{},()=>assert.fail('error'));
 const task=draft.run(async()=>{await feedback.review(Promise.resolve({failures:[{source:0,target:1,percent:50,reason:'rank'}],attempted:1,applied:0}));return 1;});
 await Promise.resolve();await Promise.resolve();draft.clear();feedback.clear();assert.equal((await task).ok,false);
});
test('preflight cancellation never sends work and silent unmount suppresses late failure',async()=>{
 let calls=0;const draft=new MatrixClipboardDraft<number>(()=>assert.fail('publish'),()=>{},()=>assert.fail('error'));
 const cancelled=draft.run(async()=>{calls++;return 1;});draft.clear(false);assert.equal((await cancelled).ok,false);assert.equal(calls,0);
 let reject!:(cause:Error)=>void;const pending=draft.run(async()=>new Promise((_,fail)=>reject=fail));await Promise.resolve();draft.clear(false);reject(Error('late'));assert.equal((await pending).ok,false);
});

test('OS clipboard read pins its starting target and discards obsolete data or errors',async()=>{
 let resolve!:(value:string)=>void;let reject!:(error:Error)=>void;let current=true;
 const position={row:1,column:0};const pending=readMatrixClipboardAt(()=>new Promise<string>(done=>{resolve=done;}),position,()=>current);
 position.row=0;position.column=1;resolve('25');assert.deepEqual(await pending,{text:'25',row:1,column:0});
 const stale=readMatrixClipboardAt(()=>new Promise<string>(done=>{resolve=done;}),position,()=>current);current=false;resolve('50');assert.equal(await stale,null);
 current=true;const failure=readMatrixClipboardAt(()=>new Promise<string>((_,fail)=>{reject=fail;}),position,()=>current);current=false;reject(new Error('old denied'));assert.equal(await failure,null);
 await assert.rejects(readMatrixClipboardAt(async()=>{throw Error('denied');},position,()=>true),/denied/);
});
