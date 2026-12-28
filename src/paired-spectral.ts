import type {ReferenceControl,AutofluorescenceControl} from './reference-types';
import type {SpectralBasis} from './types';

export function oppositeSource(name:string):string|null {
 const trimmed=name.trim();
 return /-(H|A)$/.test(trimmed)?trimmed.slice(0,-2)+(trimmed.endsWith('-H')?'-A':'-H'):null;
}

/** Shared raw population identity; normalization is deliberately source-specific. */
export function updatePairedControl(rows:ReferenceControl[],index:number,patch:Partial<ReferenceControl>,paired:boolean):ReferenceControl[] {
 const opposite=paired?oppositeSource(rows[index].source.name):null;
 return rows.map((row,i)=>{
  if(i===index)return {...row,...patch};
  if(!opposite||row.source.name.trim()!==opposite)return row;
  const {sample_id,positive_gate_id,negative,quality_channel}=patch;
  return {...row,...(sample_id!==undefined?{sample_id}:{}),...(positive_gate_id!==undefined?{positive_gate_id}:{}),...(negative!==undefined?{negative}:{}),...('quality_channel' in patch?{quality_channel}:{})};
 });
}

export function duplicatePairedControl(control:ReferenceControl):ReferenceControl {
 const name=oppositeSource(control.source.name);
 if(!name)throw Error('paired.error.nameSuffixes');
 return {...structuredClone(control),source:{...control.source,name,label:name},normalization:{mode:'data_peak'}};
}

export function pairedBases(detectors:string[],sources:string[]):SpectralBasis[] {
 if([...detectors,...sources].some(name=>!/-[HA]$/.test(name)))throw Error('paired.error.channelSuffix');
 const groups=(['height','area'] as const).map(basis=>{
  const suffix=basis==='height'?'-H':'-A';
  return {basis,detector_indices:detectors.flatMap((name,index)=>name.endsWith(suffix)?[index]:[]),source_indices:sources.flatMap((name,index)=>name.endsWith(suffix)?[index]:[])};
 }).filter(group=>group.detector_indices.length||group.source_indices.length);
 if(!groups.length||groups.some(group=>group.detector_indices.length<group.source_indices.length))throw Error('paired.error.detectors');
 return groups;
}

export function sameSpectralBasis(groups:SpectralBasis[]|null|undefined,source:number,target:number):boolean {
 return !groups?.length||groups.some(group=>group.source_indices.includes(source)&&group.source_indices.includes(target));
}

/** AF H/A populations are shared; activation flags and output identities remain per row. */
export function updatePairedAfControl(rows:AutofluorescenceControl[],index:number,patch:Partial<AutofluorescenceControl>,paired:boolean):AutofluorescenceControl[]{
 const opposite=paired?oppositeSource(rows[index].source.name):null;
 return rows.map((row,i)=>{if(i===index)return {...row,...patch};if(!opposite||row.source.name.trim()!==opposite)return row;const {sample_id,positive_gate_id,negative}=patch;return {...row,...(sample_id!==undefined?{sample_id}:{}),...(positive_gate_id!==undefined?{positive_gate_id}:{}),...('negative' in patch?{negative}:{})};});
}
