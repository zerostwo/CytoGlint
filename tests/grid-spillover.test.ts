import assert from "node:assert/strict";
import { test } from "node:test";
import { gridParameterKey, gridSpillover } from "../src/grid-spillover.ts";
import type { BiVariateAxis } from "../src/bivariate-compensation";
import { detectorCellKey, type DetectorMatrixLayout } from "../src/detector-matrix.ts";

const axes: BiVariateAxis[] = [5,8,6,7].map((index,i) => ({
  index, name: "C" + index, matrix_index: i, family: i < 2 ? "height" : "area", label: "", is_af: false,
}));
const indices = new Map(axes.map(axis => [axis.index, axis.matrix_index!]));
const matrix = [[1,.34,0,0],[0,1,0,0],[0,0,1,.12],[0,0,.178923456789,1]];
const draft = { spectral: false, editable: matrix.map((row,r) => row.map((_,c) => r!==c)) };
const layout: DetectorMatrixLayout = {third_party:false,detectors:[
  {id:"a",name:"FL",parameters:[5,6,null]},
  {id:"b",name:"FL",parameters:[8,7,null]},
]};
test("Grid slider maps ordered source rows to nonconsecutive, permuted detector indices", () => {
  const key=gridParameterKey(6,7);
  const cell=gridSpillover(draft,matrix,[axes[3],axes[2]],null,indices,key);
  assert.deepEqual(cell,{key,label:"C6 → C7",source:2,target:3,value:matrix[3][2]*100});
  assert.equal(gridSpillover(draft,matrix,[axes[3],axes[2]],null,indices,null)?.value,12);
});
test("Grid slider does not offer a hidden, missing, diagonal or locked parameter", () => {
  const shown=[axes[1],{...axes[2],visible:false},{...axes[0],matrix_index:null}];
  assert.equal(gridSpillover(draft,matrix,shown,null,indices,null),undefined);
  const none={spectral:false,editable:matrix.map((row,r)=>row.map((_,c)=>r===c))};
  for(const view of [layout,null])assert.equal(gridSpillover(none,matrix,axes,view,indices,null),undefined);
});
test("Grid slider shows a fallback detector value without normalizing its writable pulse", () => {
  const before=structuredClone(matrix);
  const result=gridSpillover(draft,matrix,axes,layout,indices,null);
  assert.deepEqual(result,{key:detectorCellKey(layout.detectors[0],layout.detectors[1]),
    label:"FL (a) → FL (b)",value:matrix[3][2]*100,source:0,target:1});
  assert.deepEqual(matrix,before);
  const key=detectorCellKey(layout.detectors[1],layout.detectors[0]);
  assert.equal(gridSpillover(draft,matrix,axes,layout,indices,key)?.value,34);
});
test("Grid slider follows detector eligibility, with no controls for spectral matrices", () => {
  const primaryLocked=structuredClone(draft);
  primaryLocked.editable[1][0]=false;
  const value=gridSpillover(primaryLocked,matrix,axes,layout,indices,null)!;
  assert.deepEqual([value.source,value.target],[2,3]);
  for(const view of [layout,null])assert.equal(gridSpillover({...draft,spectral:true},matrix,axes,view,indices,null),undefined);
});
