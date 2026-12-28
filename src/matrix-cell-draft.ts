/** One confirmed cell is a transaction over its pre-edit model, never a partially
 * overwritten matrix. Shared by ordinary and Bi-Variate editors. */
export interface CellConfirmation<M>{ok:boolean;model?:M}
export class MatrixCellDraft<M>{
 private edit:{model:M;text:string;initialText:string;minimum:number;maximum:number;resolve:(model:M,percent:number)=>Promise<M>}|null=null;
 private running:Promise<CellConfirmation<M>>|null=null;
 private generation=0;
 private failed=false;
 private latest:M|undefined;private opening:M|undefined;
 private publish:(model:M,error:string|null)=>void;private pending:(value:boolean)=>void;
 constructor(publish:(model:M,error:string|null)=>void,pending:(value:boolean)=>void){this.publish=publish;this.pending=pending;}
 begin(model:M,text:string,minimum:number,maximum:number,resolve:(model:M,percent:number)=>Promise<M>):boolean{
  if(this.running)return false;
  this.opening=structuredClone(model);this.edit={model:this.opening,text,initialText:text,minimum,maximum,resolve};this.latest=undefined;this.failed=false;return true;
 }
 change(text:string){if(this.edit&&!this.running)this.edit.text=text;}
 get baseline(){return this.edit||this.running?this.opening:undefined;}
 get editing(){return !!this.edit;}
 get modified(){return !!this.edit&&this.edit.text!==this.edit.initialText;}
 get active(){return !!this.running;}
 get rejected(){return this.failed;}
 cancel(notify=true){this.generation++;this.edit=null;this.running=null;this.latest=undefined;this.failed=false;if(notify)this.pending(false);}
 /** Paste flushes changed text but must not normalize an untouched focused cell.
  * Consume synchronously, before disabling the input can cause a blur. */
 confirmForPaste():Promise<CellConfirmation<M>>{
  if(this.running)return this.running;
  const edit=this.edit;
  if(edit&&edit.text===edit.initialText){this.edit=null;this.latest=edit.model;return Promise.resolve({ok:true,model:edit.model});}
  return this.confirm();
 }
 confirm():Promise<CellConfirmation<M>>{
  if(this.running)return this.running;
  const edit=this.edit;if(!edit)return Promise.resolve({ok:!this.failed,model:this.latest});
  this.edit=null;const generation=this.generation;this.pending(true);
  const task=(async()=>{
   // Yield before publishing even an immediate validation failure so callers can
   // reuse this same promise when blur and Apply occur in one pointer sequence.
   await Promise.resolve();
   try{
    const percent=edit.text.trim()===''?NaN:Number(edit.text);
    if(!Number.isFinite(percent)||percent<edit.minimum||percent>edit.maximum)throw Error('signal.cellRange');
    const model=await edit.resolve(edit.model,percent);
    if(generation!==this.generation)return {ok:false};
    this.latest=model;this.failed=false;this.publish(model,null);return {ok:true,model};
   }catch(cause){
    if(generation!==this.generation)return {ok:false};
    this.latest=edit.model;this.failed=true;this.publish(edit.model,cause instanceof Error?cause.message:String(cause));return {ok:false};
   }finally{if(generation===this.generation){this.running=null;this.pending(false);}}
  })();this.running=task;return task;
 }
}

/** Preserve exact server ratios when percentage text represents the same cell. */
export function exactCellMatrix(cells:string[][],baseline?:number[][],sourceRows=false):number[][]|null{
 const rows=cells.map(row=>row.map(text=>text.trim()===''?NaN:Number(text)));
 if(rows.some(row=>row.some(value=>!Number.isFinite(value))))return null;
 return rows.map((row,r)=>row.map((_,c)=>{const value=sourceRows?rows[c][r]:rows[r][c];const previous=baseline?.[r]?.[c];return previous!==undefined&&value===previous*100?previous:value/100;}));
}

// Reindex both dimensions by channel identity. Values that are still displayed
// exactly as ratio * 100 must not pick up a rounding error on a channel change.
export function cellBaseline(
 model: {channels: number[]; matrix: number[][]} | null,
 channels: number[],
): number[][] | undefined {
 if (!model) return;
 const positions = new Map(model.channels.map((key,i)=>[key,i]));
 if (positions.size !== model.channels.length) return;
 const order = channels.map(key=>positions.get(key));
 if (order.length === model.channels.length && order.every((p,i)=>p===i)) return model.matrix;
 return order.map((r,i)=>order.map((c,j)=>
  r===undefined || c===undefined ? (i===j ? 1 : 0) : model.matrix[r][c]
 ));
}

/** Display the active edit without altering the accepted model. An incomplete
 * number keeps the slider in place, but the range and steppers are disabled. */
export function sliderPercent(text: string | undefined, fallback: number) {
 const value = text === undefined ? fallback : Number(text);
 const invalid = text?.trim() === '' || !Number.isFinite(value) || value < 0 || value > 800;
 return { value: invalid ? fallback : value, invalid };
}

/** Remove binary multiplication tails only when the short percentage maps
 * back to the identical stored ratio. Never round the underlying coefficient. */
export function editablePercent(ratio: number) {
 const percent=ratio*100;
 const short=Number(percent.toPrecision(15));
 return short/100===ratio ? short : percent;
}
export function spilloverPercents(matrix:number[][]) {
 return matrix.map((_,source)=>matrix.map(row=>editablePercent(row[source])));
}
