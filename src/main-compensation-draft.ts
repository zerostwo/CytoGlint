import type {CompensationState,SpectralDraftRequest,Workspace} from './types';
export type MainOrdinaryChange =
 | {kind:'model';model:CompensationState}
 | {kind:'ordinary';model:CompensationState;link:boolean|null;auto_calculate:boolean|null;finalize?:boolean}
 | {kind:'restore'};
export type MainCompensationChange = MainOrdinaryChange
 | {kind:'residual';residual_matrix:number[][];clear_sources:string[]}
 | {kind:'spectral';draft:SpectralDraftRequest};
export interface MainSpecimenOwner {node_id:string;source_id:string}
export interface MainCompensationOpening {sample_id:string;base:string;specimen_node_id?:string}
export interface MainCompensationRequest extends MainCompensationOpening {change:MainCompensationChange;preview_steps?:MainOrdinaryChange[]}
export interface MainCompensationPreview {workspace:Workspace;affected_sample_ids:string[]}
export function clearedMainCompensation(channels:number[]):MainCompensationChange{
 return {kind:'model',model:{channels:[...channels],matrix:channels.map((_,r)=>channels.map((__,c)=>r===c?1:0)),method:'compensation',weights:null}};
}
/** Sample previews only publish the latest view. Specimen dispatches additionally
 * preserve their successful order because a prior revocation changes final scope activation. */
export class MainCompensationDraft {
 private generation=0;private epoch=0;private enabled=false;private opening:MainCompensationOpening|null=null;private change:MainCompensationChange|null=null;
 private steps:MainOrdinaryChange[]=[];private tail:Promise<void>=Promise.resolve();
 private preview:(request:MainCompensationRequest)=>Promise<MainCompensationPreview>;private publish:(value:MainCompensationPreview|null)=>void;private fail:(message:string)=>void;private pending:(value:boolean)=>void;
 constructor(preview:(request:MainCompensationRequest)=>Promise<MainCompensationPreview>,publish:(value:MainCompensationPreview|null)=>void,fail:(message:string)=>void,pending:(value:boolean)=>void){this.preview=preview;this.publish=publish;this.fail=fail;this.pending=pending;}
 open(opening:MainCompensationOpening){this.epoch++;this.opening={...opening};this.steps=[];this.tail=Promise.resolve();}
 private build(change:MainCompensationChange):MainCompensationRequest|null{return this.opening?{...this.opening,change:structuredClone(change),...(this.opening.specimen_node_id?{preview_steps:structuredClone(this.steps)}:{})}:null;}
 get request():MainCompensationRequest|null{return this.change?this.build(this.change):null;}
 update(change:MainCompensationChange,publish=true){this.change=structuredClone(change);if(!publish){this.invalidate();return;}if(this.enabled)this.refresh();}
 setEnabled(enabled:boolean){this.enabled=enabled;this.generation++;this.pending(false);if(enabled)this.refresh();}
 invalidate(){this.generation++;this.pending(false);}
 cancel(){this.epoch++;this.enabled=false;this.opening=null;this.change=null;this.steps=[];this.tail=Promise.resolve();this.invalidate();this.publish(null);}
 async finalRequest(change:MainCompensationChange):Promise<MainCompensationRequest|null>{
  const epoch=this.epoch;this.invalidate();
  if(this.opening?.specimen_node_id){let tail:Promise<void>;do{tail=this.tail;await tail;}while(epoch===this.epoch&&tail!==this.tail);}
  return epoch===this.epoch?this.build(change):null;
 }
 private refresh(){
  if(!this.opening||!this.change)return;
  const change=structuredClone(this.change),epoch=this.epoch,generation=++this.generation,specimen=!!this.opening.specimen_node_id;
  this.pending(true);this.fail('');
  const execute=async()=>{
   if(epoch!==this.epoch)return;const request=this.build(change);if(!request)return;
   try{const result=await this.preview(request);if(epoch!==this.epoch)return;
    if(specimen&&(change.kind==='ordinary'||change.kind==='model'||change.kind==='restore'))this.steps.push(structuredClone(change));
    if(this.enabled&&generation===this.generation)this.publish(result);
   }catch(cause){if(epoch===this.epoch&&generation===this.generation)this.fail(cause instanceof Error?cause.message:String(cause));}
   finally{if(epoch===this.epoch&&generation===this.generation)this.pending(false);}
  };
  if(specimen)this.tail=this.tail.then(execute);else void execute();
 }
}
