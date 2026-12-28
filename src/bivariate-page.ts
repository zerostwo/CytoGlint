import {moveGridFocus} from './bivariate-compensation.ts';
import type {BivariateRegion} from './bivariate-grid';

// A page is identified by channel indices in the active parameter list.
// Never treat a stale position as a different channel or persist selections.
type Axis = {index:number};
type Page = {row:number;column:number};
export function restoreGridPage(axes:Axis[], pageSize:number, start:unknown):Page {
  const first={row:0,column:0};
  if(!Array.isArray(start)||start.length!==2||!start.every(Number.isSafeInteger))return first;
  const [x,y]=start.map(index=>axes.findIndex(a=>a.index===index));
  if(x<0||y<0)return first;
  return {row:Math.floor(x/pageSize),column:Math.floor(y/pageSize)};
}

export type GridCorner = {row:number;column:number};
// Paged previews are slices of a single ordered matrix. Navigation follows
// the full X row / Y column order without wrapping at the outer edges.
export function gridDestination(axes:Axis[],pair:{x:number;y:number},key:string):GridCorner|undefined {
  const n=axes.length;
  const row=axes.findIndex(a=>a.index===pair.x),column=axes.findIndex(a=>a.index===pair.y);
  if(row<0||column<0)return;
  const next=moveGridFocus(row*n+column,n,n*n,key);
  return {row:Math.floor(next/n),column:next%n};
}

export function gridCorner(x:number,y:number,width:number,height:number,size:number):GridCorner {
  const index=(value:number)=>Math.min(size-1,Math.max(0,Math.floor(value*size)));
  return {row:index(y/height),column:index(x/width)};
}

// Coordinates in the miniature follow the matrix, where X is the row.
// Work in visual order even if parameter indices are sparse or reordered.
export function gridBox(axes:Axis[],start:GridCorner,end:GridCorner,region:BivariateRegion='all') {
  const row=Math.min(start.row,end.row),column=Math.min(start.column,end.column);
  const rows=Math.abs(end.row-start.row)+1,columns=Math.abs(end.column-start.column)+1;
  const keys:string[]=[];
  const spans:{row:number;column:number;width:number}[]=[];
  // Clip against the diagonal of the full matrix, even if the box starts on
  // another page. The preview and add/remove commands consume the same spans.
  for(let r=row;r<row+rows;r++){
    const left=region==='upper'?r+1:region==='diagonal'?r:column;
    const right=region==='lower'?r:region==='diagonal'?r+1:column+columns;
    const from=Math.max(column,left),to=Math.min(column+columns,right);
    if(from>=to)continue;
    spans.push({row:r,column:from,width:to-from});
    for(let c=from;c<to;c++)keys.push(axes[r].index+':'+axes[c].index);
  }
  return {row,column,rows,columns,keys,spans};
}
