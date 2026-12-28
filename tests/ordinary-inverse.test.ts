import assert from 'node:assert/strict';
import test from 'node:test';
import {compensationInverse, INVERSE_CHANNEL_LIMIT, inverseTable} from '../src/ordinary-inverse.ts';
import {matrixToPercent,percentToMatrix} from '../src/quick-compensation.ts';

const close = (a:number,b:number) => assert.ok(Math.abs(a-b) < 1e-11, a+' vs '+b);
test('inverse converts measured rows to corrected outputs and preserves asymmetric coefficients',()=>{
  const matrix = [[1,0.05],[0.2,1]];
  const snapshot = structuredClone(matrix);
  const result = compensationInverse(matrix);
  assert.ok(result.ok);
  close(result.rows[0][1],-.2/.99);
  close(result.rows[1][0],-.05/.99);
  close(result.condition,1.2*1.2/.99);
  const measured = [110,220];
  close(measured[0]*result.rows[0][0]+measured[1]*result.rows[1][0],100);
  close(measured[0]*result.rows[0][1]+measured[1]*result.rows[1][1],200);
  assert.deepEqual(matrix,snapshot);
});
test('full precision percentage grid inverts including pivot swaps and non-displayed parameters',()=>{
  const spillover = [[100,251.123456789,50],[10,100,.0123456789],[4,80,100]];
  const result = compensationInverse(percentToMatrix(spillover));
  assert.ok(result.ok);
  const csv = inverseTable(['A','B','C'],result.rows,true,',');
  const displayed = csv.split('\r\n').slice(1).map(row=>row.split(',').slice(1).map(Number));
  for(let i=0;i<3;i++)for(let j=0;j<3;j++){
    close(spillover[i].reduce((sum,v,k)=>sum+v*displayed[k][j],0)/10000,Number(i===j));
  }
  assert.notEqual(displayed[0][1],Number(displayed[0][1].toFixed(3)));
  assert.deepEqual(matrixToPercent(percentToMatrix([[100,12],[10,100]])),[[100,12],[10,100]]);
});
test('invalid, singular, near singular and oversized matrices cannot produce exportable coefficients',()=>{
  for (const a of [null, [], [[1],[0,1]], [[1,NaN],[1,1]], [[Infinity]]]) {
    assert.deepEqual(compensationInverse(a),{ok:false,reason:'invalid'});
  }
  for (const a of [[[0]], [[1,1],[1,1]], [[1,1],[.9999999,1]], [[1,1],[1.0000005,1]], [[Number.MIN_VALUE]]]) {
    assert.deepEqual(compensationInverse(a),{ok:false,reason:'unstable'});
  }
  assert.deepEqual(compensationInverse(Array(INVERSE_CHANNEL_LIMIT+1).fill([])),{ok:false,reason:'size'});
  assert.equal(compensationInverse([[1,.99],[1,1]]).ok,true);
});
test('copy and CSV encode orientation, unit, signed values and unsafe labels',()=>{
  const labels=['A,"α"', ' =1+1\nTest'];
  const m=[[1,-.0123456789],[-.3125,1]];
  assert.equal(inverseTable(labels,m,false,','), 'Measured -> Corrected (x1),"A,""α""",\' =1+1 Test\r\n"A,""α""",1,-0.0123456789\r\n\' =1+1 Test,-0.3125,1');
  assert.match(inverseTable(labels,m,true,'\t'),/Corrected \(%\)\t.*\r\n.*\r\n.*\t-31.25\t100$/);
});
