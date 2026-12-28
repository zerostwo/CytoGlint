import type {CellConfirmation} from './matrix-cell-draft';
import type {MatrixCellSequence} from './matrix-cell-sequence';
export type BiVariateMatrixAction='clear'|'restore_current'|'restore_all';
export interface BiVariateMatrixActionRequest {
 sample_id:string;base:string;matrix:number[][];action:BiVariateMatrixAction;scope:'detector'|'parameter';
 /** Global data-axis indices, never matrix positions or page slots. */
 displayed_parameters:number[];selected_parameters:number[];
}
export interface BiVariateMatrixActionResult extends MatrixCellSequence {matrix:number[][]}

/** Serialize confirmation and one pure action; cancellation invalidates both awaits. */
export class BiVariateMatrixActionDraft {
 private generation=0;private locked=false;
 private publish:(result:BiVariateMatrixActionResult)=>void;private pending:(pending:boolean)=>void;private fail:(error:string)=>void;
 constructor(publish:(result:BiVariateMatrixActionResult)=>void,pending:(pending:boolean)=>void,fail:(error:string)=>void){this.publish=publish;this.pending=pending;this.fail=fail;}
 get active(){return this.locked;}
 cancel(notify=true){this.generation++;this.locked=false;if(notify)this.pending(false);}
 async run(confirm:()=>Promise<CellConfirmation<number[][]>>,fallback:number[][],request:(matrix:number[][])=>Promise<BiVariateMatrixActionResult>):Promise<boolean>{
  if(this.locked)return false;
  this.locked=true;const generation=this.generation;this.pending(true);
  try{
   const confirmed=await confirm();
   if(generation!==this.generation||!confirmed.ok)return false;
   const result=await request(confirmed.model??fallback);
   if(generation!==this.generation)return false;
   this.publish(result);return true;
  }catch(cause){if(generation===this.generation)this.fail(cause instanceof Error?cause.message:String(cause));return false;}
  finally{if(generation===this.generation){this.locked=false;this.pending(false);}}
 }
}
