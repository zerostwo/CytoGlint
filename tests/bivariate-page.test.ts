import assert from 'node:assert/strict';
import {test} from 'node:test';
import {gridBox,gridCorner,gridDestination,restoreGridPage} from '../src/bivariate-page.ts';
import {readGridPreferences,gridRegion,fullGrid} from '../src/bivariate-grid.ts';
import type {BiVariateAxis} from '../src/bivariate-compensation';

const ids=[21,3,1,6,11,4,13,8,7,2];
const axes:BiVariateAxis[]=ids.map(index=>({index,name:'P'+index,label:'',matrix_index:null,family:'area',is_af:false}));
const prefs={family:'area',selected:ids,current:21,overlay:false,percent:null};

test('restore both page coordinates from real channel indices in display order',()=>{
  const p=readGridPreferences(JSON.stringify({...prefs,pageStart:[7,21]}),axes);
  assert.deepEqual(restoreGridPage(axes,8,p?.pageStart),{row:1,column:0});
  assert.deepEqual(restoreGridPage(axes,3,[7,2]),{row:2,column:3});
  assert.deepEqual(restoreGridPage(axes,8,[2,7]),{row:1,column:1});
});
test('old, malformed and stale page references never choose a different parameter or discard other preferences',()=>{
  for(const pageStart of [undefined,null,2,[],[7],['7',21],[7,-1],[7,21,2],[7,93]]){
    assert.deepEqual(readGridPreferences(JSON.stringify({...prefs,pageStart}),axes),prefs);
    assert.deepEqual(restoreGridPage(axes,8,pageStart),{row:0,column:0});
  }
  assert.deepEqual(restoreGridPage(axes.slice(1),8,[2,21]),{row:0,column:0});
});
test('a reverse drag spanning four pages includes each pair once, using X rows and Y columns',()=>{
  const a={row:7,column:7},b={row:9,column:8};
  assert.deepEqual(gridBox(axes,a,b),gridBox(axes,b,a));
  assert.deepEqual(gridBox(axes,b,a).keys,['8:8','8:7','7:8','7:7','2:8','2:7']);
  assert.deepEqual(gridBox(axes,b,b).keys,['2:7']);
});
test('the miniature clamps outside drags and includes the complete trailing row and column',()=>{
  const first=gridCorner(-1,-14,100,100,10),last=gridCorner(100,147,100,100,10);
  assert.deepEqual(first,{row:0,column:0});assert.deepEqual(last,{row:9,column:9});
  assert.deepEqual(gridCorner(40,75,100,100,10),{row:7,column:4});
  assert.equal(new Set(gridBox(axes,last,first).keys).size,100);
});

test('a partial rectangle intersects the full matrix triangle, never a local diagonal',()=>{
  const first={row:9,column:8},last={row:7,column:7};
  assert.deepEqual(gridBox(axes,first,last,'lower').keys,['7:8','2:8','2:7']);
  assert.deepEqual(gridBox(axes,first,last,'upper').keys,['8:7']);
  assert.deepEqual(gridBox(axes,first,last,'diagonal').keys,['8:8','7:7']);
  const outside=gridBox(axes,{row:0,column:8},{row:2,column:9},'diagonal');
  assert.deepEqual(outside.keys,[]);
  assert.deepEqual(outside.spans,[]);
});

test('range highlights, adds and removals agree with visual-order menu regions on sparse axes',()=>{
  const matrix=fullGrid(axes);
  for(const region of ['all','lower','upper','diagonal'] as const){
    const order=gridRegion(matrix,region).map(p=>p.x+':'+p.y);
    for(const start of [{row:0,column:0},{row:7,column:6},{row:9,column:8}]){
      for(const end of [{row:9,column:9},{row:3,column:9},{row:1,column:5}]){
        const box=gridBox(axes,start,end,region);
        const domain=new Set(gridBox(axes,start,end).keys);
        const drawn=box.spans.flatMap(s=>ids.slice(s.column,s.column+s.width).map(y=>ids[s.row]+':'+y));
        assert.deepEqual(box.keys,order.filter(key=>domain.has(key)));
        assert.deepEqual(drawn,box.keys);
      }
    }
  }
});

test('logical focus crosses horizontal and vertical page edges and stops at actual matrix limits',()=>{
  const next=(r:number,c:number,key:string)=>gridDestination(axes,{x:ids[r],y:ids[c]},key);
  assert.deepEqual(next(7,7,'ArrowRight'),{row:7,column:8});
  assert.deepEqual(next(7,8,'ArrowDown'),{row:8,column:8});
  assert.deepEqual(next(8,8,'ArrowLeft'),{row:8,column:7});
  assert.deepEqual(next(8,7,'ArrowUp'),{row:7,column:7});
  assert.deepEqual(next(2,2,'ArrowRight'),{row:2,column:3});
  assert.deepEqual(next(9,9,'Home'),{row:9,column:0});
  assert.deepEqual(next(9,0,'End'),{row:9,column:9});
  assert.deepEqual(next(9,9,'ArrowRight'),{row:9,column:9});
  assert.deepEqual(next(0,0,'ArrowUp'),{row:0,column:0});
  assert.equal(gridDestination(axes,{x:21,y:999},'ArrowDown'),undefined);
  assert.equal(gridDestination([],{x:21,y:3},'ArrowDown'),undefined);
});
