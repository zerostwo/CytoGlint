import type {CompensationState} from './types';
export interface MainModeCapability {checked:boolean;can_enable:boolean;reason:string|null;model:CompensationState|null}
export interface MainCompensationModes {
 link:(MainModeCapability&{source_id:string|null;source_name:string|null;scope_kind?:'experiment'|'group'})|null;
 automatic:(MainModeCapability&{manual_parameters:string[]})|null;
}
export interface MainModeValues {link:boolean|null;auto_calculate:boolean|null}
export interface MainModeResolution extends MainModeValues {model:CompensationState}
export interface MainModeRequest extends MainModeResolution {sample_id:string;base:string;specimen_node_id?:string;action:'edit'|'link'|'automatic'}
export const openingMainModes=(modes:MainCompensationModes):MainModeValues=>({link:modes.link?.checked??null,auto_calculate:modes.automatic?.checked??null});
export const mainModesChanged=(value:MainModeValues,opening:MainCompensationModes|null)=>!!opening&&(value.link!==(opening.link?.checked??null)||value.auto_calculate!==(opening.automatic?.checked??null));
/** Share identical pending requests with Apply; obsolete responses never change controls. */
export class MainModeDraft {
 private generation=0;private key='';private running:Promise<MainModeResolution|null>|null=null;private latest:MainModeResolution|null=null;
 private resolveRequest:(input:MainModeRequest)=>Promise<MainModeResolution>;private publish:(value:MainModeResolution)=>void;private pending:(value:boolean)=>void;private failure:(message:string)=>void;
 constructor(resolve:(input:MainModeRequest)=>Promise<MainModeResolution>,publish:(value:MainModeResolution)=>void,pending:(value:boolean)=>void,failure:(message:string)=>void){this.resolveRequest=resolve;this.publish=publish;this.pending=pending;this.failure=failure;}
 get active(){return !!this.running;}
 invalidate(notify=true){this.generation++;this.key='';this.running=null;this.latest=null;if(notify)this.pending(false);}
 resolve(input:MainModeRequest):Promise<MainModeResolution|null>{
  const key=JSON.stringify(input);if(key===this.key){if(this.running)return this.running;if(this.latest)return Promise.resolve(structuredClone(this.latest));}
  const generation=++this.generation;this.key=key;this.latest=null;this.pending(true);this.failure('');const snapshot=structuredClone(input);
  const task=(async()=>{await Promise.resolve();try{if(generation!==this.generation)return null;const result=await this.resolveRequest(snapshot);if(generation!==this.generation)return null;this.latest=structuredClone(result);this.publish(result);return result;}catch(cause){if(generation===this.generation){this.key='';this.failure(cause instanceof Error?cause.message:String(cause));}return null;}finally{if(generation===this.generation){this.running=null;this.pending(false);}}})();this.running=task;return task;
 }
}
