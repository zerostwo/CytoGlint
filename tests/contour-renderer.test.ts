import assert from 'node:assert/strict';
import {test} from 'node:test';
import {drawContour} from '../src/contour-renderer.ts';
import type {ContourData} from '../src/types.ts';

function recorder(){
 const commands:unknown[][]=[];
 const ctx={strokeStyle:'',fillStyle:'',lineWidth:0,beginPath(){commands.push(['begin']);},moveTo(...p:number[]){commands.push(['move',...p]);},lineTo(...p:number[]){commands.push(['line',...p]);},closePath(){commands.push(['close']);},stroke(){commands.push(['stroke']);},fillRect(...p:number[]){commands.push(['dot',...p]);}};
 return {ctx,commands};
}
test('contours paint only engine polylines and outliers, preserving open/closed topology and transformed coordinates',()=>{
 const contour:ContourData={grid_size:64,levels:[.2,.4],included:999999,excluded:2,lines:[{level:.2,closed:true,points:[[1,2],[3,4],[5,6]]},{level:.4,closed:false,points:[[-1,-2],[0,0]]}],outliers:[[10,20]]};
 const before=structuredClone(contour),{ctx,commands}=recorder();drawContour(ctx,contour,([x,y])=>[100+2*x,200-3*y]);
 assert.deepEqual(commands,[['begin'],['move',102,194],['line',106,188],['line',110,182],['close'],['stroke'],['begin'],['move',98,206],['line',100,200],['stroke'],['dot',119.25,139.25,1.5,1.5]]);assert.deepEqual(contour,before);
});
test('empty geometry does not invent a contour and invalid coordinates do not poison the canvas',()=>{
 const {ctx,commands}=recorder(),contour:ContourData={grid_size:64,levels:[],included:0,excluded:0,lines:[{level:1,closed:true,points:[]},{level:2,closed:false,points:[[0,0],[NaN,1]]}],outliers:[[Infinity,2]]};
 drawContour(ctx,contour,p=>p);assert.deepEqual(commands,[]);
 drawContour(ctx,{...contour,lines:[{level:1,closed:false,points:[[0,0],[1,1]]}],outliers:[[1,2]]},()=>[Infinity,0]);assert.deepEqual(commands,[]);
});


test('hiding outliers suppresses only glyphs while retaining every contour stroke and source value',()=>{
 const contour:ContourData={grid_size:256,levels:[.1],included:100,excluded:0,lines:[{level:.1,closed:true,points:[[0,0],[1,0],[0,1]]}],outliers:[[2,3],[4,5]]};
 const before=structuredClone(contour),shown=recorder(),hidden=recorder();
 drawContour(shown.ctx,contour,p=>p);drawContour(hidden.ctx,contour,p=>p,false);
 assert.equal(shown.commands.filter(c=>c[0]==='dot').length,2);
 assert.deepEqual(hidden.commands,shown.commands.filter(c=>c[0]!=='dot'));
 assert.deepEqual(contour,before);
});
