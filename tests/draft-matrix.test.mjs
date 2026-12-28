import assert from 'node:assert/strict';
import {test} from 'node:test';
import {matrixDraftChanged} from '../src/draft-matrix.ts';

// Editor values are percentages. These asymmetric coefficients make accidental
// identity baselines and source/receiver transposition observable.
const names=['FITC-A','PE-A'];
const ordinary={names:[...names],cells:[['100','17.25'],['29.5','100']]};
const spectral={names:['A-H','B-H'],cells:[['100','-12.75'],['8.125','100']]};
const clone=value=>structuredClone(value);

test('opening an existing nonidentity compensation matrix is clean and comparison is immutable',()=>{
 const baseline=clone(ordinary),cells=clone(baseline.cells),before=JSON.stringify({baseline,cells});
 assert.equal(matrixDraftChanged(names,cells,baseline),false);
 assert.equal(JSON.stringify({baseline,cells}),before);
 assert.equal(matrixDraftChanged(names,[['100','0'],['0','100']],baseline),true);
 assert.equal(matrixDraftChanged(names,[['100','29.5'],['17.25','100']],baseline),true);
});

test('signed spectral values retain their sign and equivalent numeric formatting is clean',()=>{
 assert.equal(matrixDraftChanged(spectral.names,[['1e2',' -12.7500 '],['8.1250','100.000']],spectral),false);
 assert.equal(matrixDraftChanged(spectral.names,[['100','12.75'],['8.125','100']],spectral),true);
 const zeros={names,cells:[['100','0'],['0','100']]};
 assert.equal(matrixDraftChanged(names,[['100','-0'],['0e2','100']],zeros),false);
});

test('entering CSV mode with unchanged data is clean for accepted separators and CRLF',()=>{
 for(const csv of ['100,17.25\n29.5,100',' 1e2; 17.2500\r\n29.500;100.00 ','100\t17.25\n29.5\t100','100 17.25\n29.5 100']){
  assert.equal(matrixDraftChanged(names,ordinary.cells,ordinary,csv),false,JSON.stringify(csv));
 }
 assert.equal(matrixDraftChanged(spectral.names,spectral.cells,spectral,'100,-12.75\n8.125,100'),false);
});

test('active CSV text determines dirty state independently of the inactive cell grid',()=>{
 const changed=[['100','23'],['29.5','100']];
 assert.equal(matrixDraftChanged(names,changed,ordinary,'100,17.25\n29.5,100'),false);
 assert.equal(matrixDraftChanged(names,ordinary.cells,ordinary,'100,23\n29.5,100'),true);
 assert.equal(matrixDraftChanged(names,changed,ordinary),true);
});

test('blank, incomplete, and nonfinite cell text remains an unsaved edit',()=>{
 for(const value of ['', ' ', '\t', '-', '.', 'NaN', 'Infinity', '-Infinity', '1e999', '1e', '12x']){
  const cells=clone(ordinary.cells);cells[0][1]=value;
  assert.equal(matrixDraftChanged(names,cells,ordinary),true,JSON.stringify(value));
 }
});

test('invalid CSV text and matrix shape changes remain dirty',()=>{
 for(const csv of ['', '   ', '100,\n29.5,100', '100,NaN\n29.5,100', '100,Infinity\n29.5,100', '100,-\n29.5,100', '100,17.25', '100,17.25,0\n29.5,100,0', '100,17.25\n29.5,100\n0,0']){
  assert.equal(matrixDraftChanged(names,ordinary.cells,ordinary,csv),true,JSON.stringify(csv));
 }
 for(const cells of [[],[['100','17.25']],[['100'],['29.5','100']],[['100','17.25','0'],['29.5','100']]]){
  assert.equal(matrixDraftChanged(names,cells,ordinary),true,JSON.stringify(cells));
 }
});

test('channel identity and order count even when dimensions and numbers are unchanged',()=>{
 assert.equal(matrixDraftChanged(['PE-A','FITC-A'],ordinary.cells,ordinary),true);
 assert.equal(matrixDraftChanged(['FITC-A','APC-A'],ordinary.cells,ordinary),true);
 assert.equal(matrixDraftChanged(['FITC-A'],ordinary.cells,ordinary),true);
 assert.equal(matrixDraftChanged([...names,'APC-A'],ordinary.cells,ordinary),true);
});

test('zero-output baseline is clean until an axis, cell, or nonempty CSV value is added',()=>{
 const empty={names:[],cells:[]};
 assert.equal(matrixDraftChanged([],[],empty),false);
 assert.equal(matrixDraftChanged([],[],empty,''),false);
 assert.equal(matrixDraftChanged([],[],empty,' \n\t '),false);
 assert.equal(matrixDraftChanged(['new-H'],[],empty),true);
 assert.equal(matrixDraftChanged([],[['100']],empty),true);
 assert.equal(matrixDraftChanged([],[],empty,'100'),true);
});

test('typing a change and then the original value removes numerical dirtiness',()=>{
 const cells=clone(ordinary.cells);cells[1][0]='30';
 assert.equal(matrixDraftChanged(names,cells,ordinary),true);
 cells[1][0]='';assert.equal(matrixDraftChanged(names,cells,ordinary),true);
 cells[1][0]='29.500';assert.equal(matrixDraftChanged(names,cells,ordinary),false);
 assert.equal(matrixDraftChanged(names,cells,ordinary,'100,17.25\n30,100'),true);
 assert.equal(matrixDraftChanged(names,cells,ordinary,'100,17.25\n29.500,100'),false);
});
