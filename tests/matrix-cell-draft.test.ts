import test from 'node:test';
import assert from 'node:assert/strict';
import {MatrixCellDraft,exactCellMatrix,cellBaseline,sliderPercent,editablePercent,spilloverPercents} from '../src/matrix-cell-draft.ts';

test('blur and Apply share one cell resolution and publish the exact returned matrix',async()=>{
 const baseline=[[1,.2],[.1,1]],actual=[[1,.25],[.0731234567890123,1]],published:number[][][]=[],busy:boolean[]=[];let release!:(matrix:number[][])=>void,calls=0;
 const cell=new MatrixCellDraft<number[][]>(model=>published.push(model),pending=>busy.push(pending));
 cell.begin(baseline,'20',0,800,async(model,percent)=>{calls++;assert.deepEqual(model,baseline);assert.equal(percent,25);return new Promise(resolve=>release=resolve);});
 cell.change('25');assert.deepEqual(cell.baseline,baseline);assert.equal(published.length,0);
 const blur=cell.confirm(),apply=cell.confirm();assert.equal(blur,apply);await Promise.resolve();assert.equal(calls,1);release(actual);
 const result=await apply;assert.equal(result.model,actual);assert.equal(published[0],actual);assert.deepEqual(busy,[true,false]);
});
test('unchanged confirmed values still resolve and failures restore the whole pre-edit model and block Apply',async()=>{
 const baseline=[[1,.2],[.1,1]],published:{model:number[][];error:string|null}[]=[];let calls=0;
 const cell=new MatrixCellDraft<number[][]>((model,error)=>published.push({model,error}),()=>{});
 cell.begin(baseline,'20',0,800,async(_model,percent)=>{calls++;assert.equal(percent,20);throw Error('singular counterpart');});
 assert.equal((await cell.confirm()).ok,false);assert.equal(calls,1);assert.deepEqual(published,[{model:baseline,error:'singular counterpart'}]);
 assert.equal((await cell.confirm()).ok,false);assert.equal(calls,1);
 cell.begin(baseline,'25',0,800,async model=>model);assert.equal((await cell.confirm()).ok,true);assert.equal(cell.rejected,false);
});
test('invalid cell text never sends a request, restores baseline and requires another confirmation',async()=>{
 for(const text of ['', 'Infinity', '-1', '801']){
  let calls=0;const cell=new MatrixCellDraft<number[]>(()=>{},()=>{});cell.begin([20,30],text,0,800,async model=>{calls++;return model;});
  assert.equal((await cell.confirm()).ok,false);assert.equal(calls,0);assert.equal(cell.rejected,true);
 }
 const cell=new MatrixCellDraft<number[]>(()=>{},()=>{});cell.begin([0],'-100',-100,100,async()=>[-100]);assert.deepEqual((await cell.confirm()).model,[-100]);
});
test('Cancel discards a late confirmation and cannot publish into a newly opened editor',async()=>{
 const published:number[]=[],busy:boolean[]=[];let resolve!:(model:number)=>void;
 const cell=new MatrixCellDraft<number>(model=>published.push(model),value=>busy.push(value));
 cell.begin(20,'25',0,800,async()=>new Promise(done=>resolve=done));const old=cell.confirm();await Promise.resolve();cell.cancel();
 cell.begin(30,'35',0,800,async()=>35);assert.equal((await cell.confirm()).model,35);resolve(25);assert.equal((await old).ok,false);assert.deepEqual(published,[35]);assert.deepEqual(busy,[true,false,true,false]);
});
test('percentage matrix conversion preserves protected non-round coefficients in both matrix orientations',()=>{
 const ratio=.0731234567890123,baseline=[[1,ratio],[.2,1]];
 assert.deepEqual(exactCellMatrix([['100',String(ratio*100)],['20','100']],baseline),baseline);
 assert.deepEqual(exactCellMatrix([['100','20'],[String(ratio*100),'100']],baseline,true),baseline);
 assert.equal(exactCellMatrix([['100',''],['20','100']],baseline),null);
});


test('paste consumes untouched focus synchronously without H/A normalization or publishing',async()=>{
 const baseline={upper:[.2,10,.4],lower:[.1,.15,.2]},published:unknown[]=[],busy:boolean[]=[];let calls=0;
 const cell=new MatrixCellDraft<typeof baseline>(model=>published.push(model),value=>busy.push(value));
 cell.begin(baseline,'20',0,800,async model=>{calls++;return {...model,upper:[.2,.2,.2]};});
 const paste=cell.confirmForPaste();assert.equal(cell.editing,false);
 // Disabling the focused input for paste may synchronously emit blur.
 const blur=cell.confirm();assert.deepEqual((await paste).model,baseline);assert.deepEqual((await blur).model,baseline);
 assert.equal(calls,0);assert.deepEqual(published,[]);assert.deepEqual(busy,[]);
});
test('paste confirms changed text and shares any running blur confirmation exactly once',async()=>{
 let calls=0,release!:(model:number[])=>void;const published:number[][]=[];
 const cell=new MatrixCellDraft<number[]>(model=>published.push(model),()=>{});
 cell.begin([20,30],'20',0,800,async(_model,percent)=>{calls++;assert.equal(percent,25);return new Promise(done=>release=done);});
 cell.change('25');const paste=cell.confirmForPaste();assert.equal(cell.confirm(),paste);assert.equal(cell.confirmForPaste(),paste);
 await Promise.resolve();assert.equal(calls,1);release([25,25]);assert.deepEqual((await paste).model,[25,25]);assert.deepEqual(published,[[25,25]]);
 cell.begin([25,30],'25',0,800,async model=>{calls++;return model;});const explicitBlur=cell.confirm();assert.equal(cell.confirmForPaste(),explicitBlur);await explicitBlur;assert.equal(calls,2);
});
test('paste still rejects modified invalid text and cancellation suppresses a late changed-text confirmation',async()=>{
 const published:number[]=[],cell=new MatrixCellDraft<number>(model=>published.push(model),()=>{});let release!:(model:number)=>void;
 cell.begin(20,'20',0,800,async()=>99);cell.change('NaN');assert.equal((await cell.confirmForPaste()).ok,false);assert.equal(cell.rejected,true);
 cell.begin(20,'20',0,800,async()=>new Promise(done=>release=done));cell.change('25');const pending=cell.confirmForPaste();await Promise.resolve();cell.cancel();release(25);
 assert.equal((await pending).ok,false);assert.deepEqual(published,[20]);
});


test('matrix shortcuts can distinguish a pending edit from unchanged focus',async()=>{
 const cell=new MatrixCellDraft<number>(value=>assert.equal(value,25),()=>{});
 cell.begin(20,'20',0,800,async(_model,percent)=>percent);
 assert.equal(cell.modified,false);
 cell.change('25');assert.equal(cell.modified,true);
 cell.change('20');assert.equal(cell.modified,false);
 cell.change('25');
 const pending=cell.confirmForPaste();
 assert.equal(cell.modified,false);assert.equal(cell.active,true);
 assert.deepEqual(await pending,{ok:true,model:25});
 assert.equal(cell.active,false);
});

test('unchanged spillover coefficients retain exact ratios through selection and reordering',()=>{
 const original={channels:[4,2,8],matrix:[[1,0.1,0.007],[0.05,1,0.25],[0.12,0.33,1]]};
 const moved=cellBaseline(original,[8,6,4]);
 const cells=[["100","0",String(0.007*100)],["0","100","0"],["12","0","100"]];
 assert.deepEqual(exactCellMatrix(cells,moved,true),[[1,0,0.12],[0,1,0],[0.007,0,1]]);
 cells[0][2]="0.75";
 assert.equal(exactCellMatrix(cells,moved,true)?.[2][0],0.0075);
 assert.deepEqual(cellBaseline(original,[4,8]),[[1,0.007],[0.12,1]]);
 assert.equal(cellBaseline(original,[4,2,8]),original.matrix);
 assert.equal(cellBaseline(null,[4,8]),undefined);
});

test('slider follows the active draft without rounding, keeping empty or invalid edits distinct from zero',()=>{
 const saved=0.0314159265358979;
 assert.deepEqual(sliderPercent(undefined,saved),{value:saved,invalid:false});
 for(const value of [0,800,25.235,0.00000000001])
  assert.deepEqual(sliderPercent(String(value),saved),{value,invalid:false});
 for(const invalid of ['', ' ', '1e', '-1','800.0001','NaN','Infinity'])
  assert.deepEqual(sliderPercent(invalid,saved),{value:saved,invalid:true});
});

test('shorter editable percentages round trip unmodified ratios in source rows',()=>{
 assert.equal(editablePercent(0.5678),56.78);
 assert.equal(editablePercent(0.25235),25.235);
 const matrix=[[1,0.5678,1/3],[0.25235,1,Math.PI/10],[1e-12,0.33333333333333304,1]];
 const percents=spilloverPercents(matrix);
 assert.equal(percents[1][0],56.78);
 assert.equal(percents[0][1],25.235);
 assert.deepEqual(exactCellMatrix(percents.map(row=>row.map(String)),matrix,true),matrix);
});
