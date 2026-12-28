import type {NamedOrdinaryMatrix} from './ordinary-specimen-types';
import type {Workspace} from './types';
import type {DetectorMatrixLayout} from './detector-matrix';
import type {ClipboardPaste,MatrixClipboardOutcome} from './matrix-clipboard';
export interface OrdinaryAggregateOpening {specimen_id:string;base:string;model:NamedOrdinaryMatrix;automatic_model:NamedOrdinaryMatrix|null;auto_calculate:boolean;link:boolean;can_enable:boolean;editable_parameters:string[];detector_layout?:DetectorMatrixLayout|null;detector_layout_error?:string|null}
export interface AggregateNumericEdit {source:string;target:string;percent:number;scope:'parameter'|'detector'}
export type AggregateNumericOperation=AggregateNumericEdit|{paste:ClipboardPaste};
export interface AggregateNumericPlan {base:'opening'|'automatic'|'cleared';edits:AggregateNumericOperation[]}
export interface AggregateNumericResolution {model:NamedOrdinaryMatrix;failures:{source:string;target:string;percent:number;reason:string}[];attempted:number;applied:number;clipboard?:Pick<MatrixClipboardOutcome,'placed_cells'|'placed_receivers'|'skipped_cells'|'replayed'>}
export interface AggregateNumericRequest {specimen_id:string;base:string;numeric:AggregateNumericPlan}
export interface AggregateNumericState extends AggregateNumericResolution {numeric:AggregateNumericPlan}
export function aggregateNumericStart(model:NamedOrdinaryMatrix,base:AggregateNumericPlan['base']='opening'):AggregateNumericState{return {model:structuredClone(model),numeric:{base,edits:[]},failures:[],attempted:0,applied:0};}
/** Recipes always replay against the opening snapshot. Feedback covers only new
 * attempts; an old rejected pulse is not presented again on every later edit. */
export async function resolveAggregateEdits(opening:OrdinaryAggregateOpening,state:AggregateNumericState,edits:AggregateNumericOperation[],resolve:(input:AggregateNumericRequest)=>Promise<AggregateNumericResolution>){
 const numeric={base:state.numeric.base,edits:[...state.numeric.edits,...edits]};
 const result=await resolve({specimen_id:opening.specimen_id,base:opening.base,numeric});
 return {next:{...result,numeric},attempted:result.attempted-state.attempted,applied:result.applied-state.applied,
 failures:result.failures.slice(state.failures.length).map(f=>({...f,source:result.model.parameters.indexOf(f.source),target:result.model.parameters.indexOf(f.target)}))};
}
export interface OrdinaryAggregateChange {model:NamedOrdinaryMatrix;auto_calculate:boolean;link:boolean;restore?:boolean;numeric?:AggregateNumericPlan}
export interface OrdinaryAggregateRequest {specimen_id:string;base:string;preview_steps:OrdinaryAggregateChange[];change:OrdinaryAggregateChange}
export interface OrdinaryAggregatePreview {workspace:Workspace;state:OrdinaryAggregateOpening;affected_sample_ids:string[]}
export const aggregatePercent=(value:number)=>String(Number((value*100).toFixed(6)));
export const aggregateCells=(model:NamedOrdinaryMatrix)=>model.parameters.map((_,source)=>model.parameters.map((__,receiver)=>aggregatePercent(model.matrix[receiver][source])));
export function aggregateModel(cells:string[][],baseline:NamedOrdinaryMatrix):NamedOrdinaryMatrix|null {
 const n=baseline.parameters.length;if(cells.length!==n||cells.some(row=>row.length!==n))return null;
 const matrix=baseline.matrix.map((row,receiver)=>row.map((old,source)=>{const text=cells[source][receiver].trim();if(text===aggregatePercent(old))return old;return text?Number(text)/100:NaN;}));
 return matrix.flat().every(Number.isFinite)?{parameters:[...baseline.parameters],matrix}:null;
}
/** Successful previews are replayed in order; stale UI replies cannot publish,
 * but a prior revocation still determines which receiver operator was frozen. */
export class OrdinaryAggregateDraft {
 private epoch=0;private generation=0;private opening:OrdinaryAggregateOpening|null=null;
 private steps:OrdinaryAggregateChange[]=[];private tail:Promise<void>=Promise.resolve();
 private preview:(input:OrdinaryAggregateRequest)=>Promise<OrdinaryAggregatePreview>;private publish:(value:OrdinaryAggregatePreview|null)=>void;private fail:(message:string)=>void;private pending:(value:boolean)=>void;
 constructor(preview:(input:OrdinaryAggregateRequest)=>Promise<OrdinaryAggregatePreview>,publish:(value:OrdinaryAggregatePreview|null)=>void,fail:(message:string)=>void,pending:(value:boolean)=>void){this.preview=preview;this.publish=publish;this.fail=fail;this.pending=pending;}
 open(value:OrdinaryAggregateOpening){this.epoch++;this.generation++;this.opening=structuredClone(value);this.steps=[];this.tail=Promise.resolve();}
 invalidate(){this.generation++;this.pending(false);}
 cancel(){this.epoch++;this.invalidate();this.opening=null;this.steps=[];this.tail=Promise.resolve();this.publish(null);}
 request(change:OrdinaryAggregateChange):OrdinaryAggregateRequest|null{return this.opening?{specimen_id:this.opening.specimen_id,base:this.opening.base,preview_steps:structuredClone(this.steps),change:structuredClone(change)}:null;}
 update(change:OrdinaryAggregateChange){const epoch=this.epoch,generation=++this.generation,snapshot=structuredClone(change);this.pending(true);this.fail('');this.tail=this.tail.then(async()=>{if(epoch!==this.epoch)return;const input=this.request(snapshot);if(!input)return;try{const result=await this.preview(input);if(epoch!==this.epoch)return;this.steps.push(snapshot);if(generation===this.generation)this.publish(result);}catch(error){if(epoch===this.epoch&&generation===this.generation)this.fail(error instanceof Error?error.message:String(error));}finally{if(epoch===this.epoch&&generation===this.generation)this.pending(false);}});}
 async finalRequest(change:OrdinaryAggregateChange){const epoch=this.epoch;this.invalidate();let tail:Promise<void>;do{tail=this.tail;await tail;}while(epoch===this.epoch&&tail!==this.tail);return epoch===this.epoch?this.request(change):null;}
}
