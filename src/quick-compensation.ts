import { fluorescenceEligibility } from "./axis-channel.ts";
import type {DetectorMatrixLayout} from './detector-matrix';
import type {Channel,CompensationInput,CompensationState,Sample} from './types';
export interface QuickInteraction {previous_percent:number;expected_model:CompensationState|null}
export interface QuickInput {source:number;target:number;percent:number;interaction?:QuickInteraction;finalize_pulses?:boolean}
export interface QuickPreviewInput extends QuickInput {
  plot_id: string;
  comparison_gate_ids?: [string, string];
}
export interface QuickResolution {requested_percent:number;percent:number;retried:boolean;operator_changed?:boolean}
export { fluorescenceEligibility };
export type MixedPulseStatus = "checking" | "same" | "unknown" | "single";

/** Acknowledgement belongs to this open sample only. Do not use marker aliases
 * or plot IDs: an axis may be reversed or reused in several open plots. */
export interface QuickConfirmation {
  session: object;
  bySample: ReadonlyMap<string, readonly number[]>;
}

export function quickIdentity(sample: Sample) {
  const channel = ({name, label, range}: Channel) => [name, label, range];
  return JSON.stringify([
    sample.id, sample.sourceName ?? sample.name, sample.events, sample.location,
    sample.original_channels.map(channel), sample.channels.map(channel),
    sample.native_acquisition?.detector_channels, sample.unavailable_channels,
  ]);
}

export function quickConfirmation(
  previous: QuickConfirmation | undefined, session: object, identity: string, required: number[],
) {
  const previousSamples = previous?.session === session ? previous.bySample : undefined;
  const channels = previousSamples?.get(identity) ?? [];
  return {
    confirmed: required.every(index => channels.includes(index)),
    update: (allow: boolean): QuickConfirmation => {
      const bySample = new Map(previousSamples);
      const next = allow
        ? Array.from(new Set([...channels, ...required]))
        : channels.filter(index => !required.includes(index));
      if (next.length) bySample.set(identity, next);
      else bySample.delete(identity);
      return {session, bySample};
    },
  };
}

export type QuickCell = Pick<QuickInput, "source" | "target"> & {sampleId: string};

export function quickCellKey(sample: Sample, cell?: QuickCell): string | undefined {
  if (!cell || sample.id !== cell.sampleId ||
      (sample.compensation_state && sample.compensation_state.method !== "compensation") ||
      !quickPairAvailable(sample, cell.source, cell.target)) return;
  return `parameter:${cell.source}:${cell.target}`;
}

/** A numeric preview and its eventual commit use the same precision.
 * Leave the exact opening coefficient alone when the field wasn't changed. */
export function typedPercent(raw: string, opening: number, spectral: boolean): number | undefined {
  const value = Number(raw);
  if (!raw.trim() || !Number.isFinite(value) ||
      value < (spectral ? -99 : 0) || value > (spectral ? 99 : 800)) return;
  return value === opening ? opening : Math.round(value * 100) / 100;
}

// Only request an identity check for conventional fluorescence A/H plots.
// Suffixes distinguish pulse families, never detector identity or markers.
export function mixedPulseStatus(
  sample: Pick<Sample, "channels" | "original_channels" | "native_acquisition" | "compensation_state" | "unavailable_channels">,
  x: number,
  y: number,
  layout?: DetectorMatrixLayout | null,
): MixedPulseStatus | undefined {
  if (sample.compensation_state && sample.compensation_state.method !== "compensation") return;
  const slot = (name?: string) => {
    const suffix = /[-_\s](A|AREA|H|HEIGHT)$/i.exec(name?.trim() ?? "")?.[1];
    return suffix ? (suffix[0].toUpperCase() === "H" ? 0 : 1) : undefined;
  };
  const a = slot(sample.channels[x]?.name), b = slot(sample.channels[y]?.name);
  if (a === undefined || b === undefined || a === b) return;
  if (layout === undefined) return "checking";
  if (!Array.isArray(layout?.detectors)) return "unknown";
  const identify = (index: number, pulse: 0 | 1) => {
    const name = sample.original_channels[index]?.name;
    if (!name || sample.channels[index].name !== name || sample.unavailable_channels?.[index]) return;
    const matches = layout.detectors.filter(d => Array.isArray(d?.parameters) && d.parameters.includes(index));
    const detector = matches[0];
    if (matches.length !== 1 || detector.parameters[pulse] !== index ||
        detector.parameters.filter(n => n === index).length !== 1 ||
        typeof detector.id !== "string" || !detector.id.trim()) return;
    const native = sample.native_acquisition;
    const physical = native ? native.detector_channels?.[name] : detector.id;
    if (typeof physical !== "string" || !physical.trim()) return;
    return { id: detector.id.trim().toUpperCase(), physical: physical.trim().toUpperCase() };
  };
  const left = identify(x, a), right = identify(y, b);
  if (!left || !right) return "unknown";
  return left.id === right.id || left.physical === right.physical ? "same" : "single";
}

export function compensationPercent(state:Pick<CompensationInput,"channels"|"matrix"|"method">|null|undefined,source:number,target:number):number{
  if(!state)return 0;const s=state.channels.indexOf(source),t=state.channels.indexOf(target);
  return s<0||t<0?0:state.matrix[t][s]*100;
}
export const percentToMatrix=(sourceRows:number[][]):number[][]=>sourceRows.map((_,target)=>sourceRows.map(row=>row[target]/100));
export const matrixToPercent=(matrix:number[][]):number[][]=>matrix.map((_,source)=>matrix.map(row=>row[source]*100));
export function stepPercent(value:number,delta:number,spectral=false):number{return Math.max(spectral?-99:0,Math.min(spectral?99:800,Math.round((value+delta)*100)/100));}
/** A sustained press stays within the visible rail for this gesture.
 * A track press stops at the pointer. Releasing can expand the range. */
export function heldStepPercent(
  current: number, delta: number, spectral: boolean,
  [minimum, maximum]: [number, number], pointerLimit?: number,
) {
  const requested = stepPercent(current, delta, spectral);
  const next = Math.max(minimum, Math.min(maximum, requested));
  if ((next - current) * delta <= 0) return;
  if (pointerLimit !== undefined && (next - pointerLimit) * delta > 0) return;
  return next;
}

export function quickSliderRange(value:number,spectral:boolean):[number,number]{return spectral?(value < -9.999?[-100,10]:value>9.999?[-10,100]:[-10,10]):[0,quickSliderMaximum(value)];}
export const spectralOutputsInactive=(state:CompensationState|null|undefined):boolean=>!!state&&state.method!=='compensation'&&Array.isArray(state.source_channels)&&state.source_channels.length===0;
export function residualChannels(sample:Sample):number[]{const state=sample.compensation_state;if(!state||state.method==='compensation')return [];return state.source_channels!=null?state.source_channels.map((_,i)=>(sample.original_channels?.length??sample.channels.length-state.source_channels!.length)+i):state.channels;}
export function quickPercent(sample:Sample,source:number,target:number):number{const state=sample.compensation_state;if(!state||state.method==='compensation')return compensationPercent(state,source,target);const channels=residualChannels(sample),s=channels.indexOf(source),t=channels.indexOf(target);return s<0||t<0?0:(state.residual_matrix?.[t]?.[s]??(s===t?1:0))*100;}
/** Unknown detector pairs still need confirmation in QuickControls. Spectral
 * residuals use output channels and do not require an Area/Height suffix. */
export function quickPairAvailable(sample: Sample, x: number, y: number): boolean {
  if (x === y || !sample.channels[x] || !sample.channels[y] ||
      sample.unavailable_channels?.[x] || sample.unavailable_channels?.[y]) return false;
  const state = sample.compensation_state;
  if (sample.fcs_only_unmixed && state?.method !== "unmixed") return false;
  if (state && state.method !== "compensation") {
    const axes = residualChannels(sample);
    return axes.includes(x) && axes.includes(y);
  }
  return !(sample.compensated && !state) &&
    [x,y].every(i => fluorescenceEligibility(sample.channels[i]) !== "excluded");
}

export function quickSliderMaximum(appliedPercent:number):number{return appliedPercent<99.999?100:appliedPercent<199.999?300:800;}

/** One in-flight request and one replaceable latest request. Cancellation never paints stale data. */
export class LatestPreviewQueue<T,R>{
  private pending:{input:T;generation:number}|null=null;
  private inFlight=false;
  private generation=0;
  private send:(input:T)=>Promise<R>;
  private paint:(result:R)=>void;
  private fail:(error:unknown,input:T)=>void;
  private progress?: (result:R)=>void;
  constructor(send:(input:T)=>Promise<R>, paint:(result:R)=>void,
    fail:(error:unknown,input:T)=>void, progress?: (result:R)=>void) {
    this.send=send;this.paint=paint;this.fail=fail;this.progress=progress;
  }
  enqueue(input:T):void{this.pending={input,generation:this.generation};void this.pump();}
  cancel():void{this.generation++;this.pending=null;}
  private async pump():Promise<void>{
    if(this.inFlight||!this.pending)return;const request=this.pending;this.pending=null;this.inFlight=true;
    try {
      const result=await this.send(request.input);
      if(request.generation!==this.generation)return;
      if(this.pending)this.progress?.(result);
      else this.paint(result);
    }
    catch(error){if(request.generation===this.generation&&!this.pending)this.fail(error,request.input);}
    finally{this.inFlight=false;void this.pump();}
  }
}

/** Processes every callback against the last successful state. Unlike plot previews,
 * numerical interaction resolution must never coalesce intermediate callbacks. */
export class SerialInteractionQueue<S,I,R>{
 private state:S;private generation=0;private running=false;
 private items:{input:I;generation:number;done:(result:R|null)=>void}[]=[];
 private waiters:(()=>void)[]=[];
 private send:(input:I,state:S)=>Promise<R>;
 private advance:(result:R,input:I,previous:S)=>S;
 private accept:(result:R,input:I,previous:S,morePending:boolean)=>void;
 private sendBatch?: (inputs:I[],state:S)=>Promise<({value:R}|{error:string})[]>;
 private fail:(error:unknown)=>void;
 constructor(state:S,send:(input:I,state:S)=>Promise<R>,advance:(result:R,input:I,previous:S)=>S,accept:(result:R,input:I,previous:S,morePending:boolean)=>void,fail:(error:unknown)=>void,sendBatch?:SerialInteractionQueue<S,I,R>["sendBatch"]){this.sendBatch=sendBatch;this.state=state;this.send=send;this.advance=advance;this.accept=accept;this.fail=fail;}
 enqueue(input:I):Promise<R|null>{return new Promise(done=>{this.items.push({input,generation:this.generation,done});void this.pump();});}
 cancel(){this.generation++;for(const item of this.items)item.done(null);this.items=[];if(!this.running)this.release();}
 flush():Promise<void>{return this.running||this.items.length?new Promise(resolve=>this.waiters.push(resolve)):Promise.resolve();}
 private release(){for(const resolve of this.waiters)resolve();this.waiters=[];}
 private async pump(){
  if(this.running)return;this.running=true;
  while(this.items.length){
   // Only same-gesture, pure resolutions can travel together. Apply every
   // outcome, advancing the interaction state only on successful callbacks.
   const batch=this.items.splice(0,this.sendBatch?32:1);
   let results:({value:R}|{error:string})[];
   try {
    results=this.sendBatch && batch.length>1
      ? await this.sendBatch(batch.map(item=>item.input),this.state)
      : [{value:await this.send(batch[0].input,this.state)}];
    if(results.length!==batch.length)throw Error("Incomplete slider response.");
   } catch(error) {
    if(batch[0].generation===this.generation)this.fail(error);
    for(const item of batch)item.done(null);
    continue;
   }
   for(const [index,item] of batch.entries()){
    if(item.generation!==this.generation){item.done(null);continue;}
    const previous=this.state, result=results[index];
    try{
     if("error" in result)throw Error(result.error);
     this.state=this.advance(result.value,item.input,previous);
     const pending=index+1<batch.length || this.items.length>0;
     this.accept(result.value,item.input,previous,pending);
     item.done(result.value);
    }catch(error){this.fail(error);item.done(null);}
   }
  }
  this.running=false;this.release();
 }
}

/** A drag can return to its opening value after real edits. Finalization must use
 * its whole successful interaction history, rather than just compare endpoints. */
export class QuickGesture {
 changed=false;failed=false;
 accept(previous:number,actual:number,changed=actual!==previous){this.changed||=changed;this.failed=false;}
 reject(){this.failed=true;}
 shouldFinalize(spectral:boolean){return !spectral&&this.changed&&!this.failed;}
}

/** Capture at dequeue time, so an earlier queued gesture is already reflected. */
export class QuickMatrixGesture extends QuickGesture {
 private opening:number[][]|null=null;
 capture(matrix:number[][]){this.opening??=matrix.map(row=>[...row]);}
 rollback():number[][] {if(!this.opening)throw new Error('Quick gesture baseline is unavailable');return this.opening.map(row=>[...row]);}
}
