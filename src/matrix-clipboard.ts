import type {CompensationState,SpectralDraftRequest} from './types';
import type {MatrixCellSequence} from './matrix-cell-sequence';
export type MatrixClipboardGrid={kind:'detector';ids:string[]}|{kind:'parameter';indices:number[]};
export interface ClipboardPaste {grid:MatrixClipboardGrid;row:number;column:number;text:string}
export interface MatrixClipboardOutcome extends MatrixCellSequence {placed_cells:{row:number;column:number}[];placed_receivers:string[];skipped_cells:number;replayed:boolean}
export interface MatrixClipboardResult extends MatrixClipboardOutcome {model:CompensationState}
export interface BiVariateClipboardResult extends MatrixClipboardOutcome {matrix:number[][]}
export interface MatrixClipboardRequest {sample_id:string;expected_model:CompensationState|null;model:CompensationState;paste:ClipboardPaste;spectral_draft?:SpectralDraftRequest}
export interface BiVariateClipboardRequest {sample_id:string;base:string;matrix:number[][];paste:ClipboardPaste}
/** Same ratio-level display threshold as the replay snapshot; no decimal rounding. */
export const matrixClipboardPercent=(ratio:number):string=>String((Math.abs(ratio)<1e-10?0:ratio)*100);
/** Already validated server coefficients may exceed legacy text-editor limits or have nonunit diagonals. */
export const matrixClipboardTrustedPercent=(value:number,source:number,target:number,matrix:number[][]|null|undefined):boolean=>Number.isFinite(value)&&matrix?.[target]?.[source]!==undefined&&value===matrix[target][source]*100;
export interface MatrixClipboardCopy {labels:string[];values:string[][]}
export interface MatrixClipboardRange {row:number;column:number;endRow:number;endColumn:number}
export function matrixClipboardTSV({labels,values}:MatrixClipboardCopy,range?:MatrixClipboardRange):string {
 const size=labels.length;if(!size||values.length!==size||values.some(row=>row.length!==size))throw Error('signal.clipboardInvalid');
 const top=range?Math.min(range.row,range.endRow):0,bottom=range?Math.max(range.row,range.endRow):size-1,left=range?Math.min(range.column,range.endColumn):0,right=range?Math.max(range.column,range.endColumn):size-1;
 if(top<0||left<0||bottom>=size||right>=size)throw Error('signal.clipboardInvalid');
 const clean=(value:string)=>value.replace(/[\t\r\n]/g,' ');
 const rows=[['Source / Receiver',...labels.slice(left,right+1)].map(clean).join('\t')];
 for(let row=top;row<=bottom;row++)rows.push([clean(labels[row]),...values[row].slice(left,right+1).map(value=>{if(value.trim()===''||!Number.isFinite(Number(value)))throw Error('signal.clipboardInvalid');return String(Number(value));})].join('\t'));
 return rows.join('\r\n');
}
/** Capture the target before asynchronous OS access; a new scope invalidates both data and errors. */
export async function readMatrixClipboardAt(read:()=>Promise<string>,position:{row:number;column:number},current:()=>boolean):Promise<{text:string;row:number;column:number}|null>{
 const target={...position};
 try{const text=await read();return current()?{text,...target}:null;}catch(cause){if(current())throw cause;return null;}
}
export interface ClipboardCompletion<R>{ok:boolean;result?:R}
/** A single paste can be awaited by Apply/Create without being dispatched twice. */
export class MatrixClipboardDraft<R>{
 private generation=0;private running:Promise<ClipboardCompletion<R>>|null=null;private latest:ClipboardCompletion<R>={ok:true};
 private publish:(result:R)=>void;private pending:(value:boolean)=>void;private fail:(message:string)=>void;
 constructor(publish:(result:R)=>void,pending:(value:boolean)=>void,fail:(message:string)=>void){this.publish=publish;this.pending=pending;this.fail=fail;}
 get active(){return this.running!==null;}
 clear(notify=true){this.generation++;this.running=null;this.latest={ok:true};if(notify)this.pending(false);}
 wait():Promise<ClipboardCompletion<R>>{return this.running??Promise.resolve(this.latest);}
 run(work:(current:()=>boolean)=>Promise<R|null>):Promise<ClipboardCompletion<R>>{
  if(this.running)return this.running;
  const generation=this.generation,current=()=>generation===this.generation;this.pending(true);
  const task=(async()=>{await Promise.resolve();try{
   if(!current())return {ok:false};const result=await work(current);if(!current())return {ok:false};
   if(result===null){this.latest={ok:false};return this.latest;}
   this.publish(result);this.latest={ok:true,result};return this.latest;
  }catch(cause){if(current()){this.latest={ok:false};this.fail(cause instanceof Error?cause.message:String(cause));}return {ok:false};}
  finally{if(current()){this.running=null;this.pending(false);}}})();this.running=task;return task;
 }
}
