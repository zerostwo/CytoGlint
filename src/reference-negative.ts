import type {ReferenceNegativeSelection} from './reference-types';
import type {Sample} from './types';

/** UI option encoding never becomes a fabricated gate ID in a saved project. */
export function negativeOption(n:ReferenceNegativeSelection):string {
 return n.mode&&n.mode!=='gate'?n.mode:n.gate_id?`gate:${n.gate_id}`:'';
}
export function negativeSelection(sample_id:string,value:string):ReferenceNegativeSelection {
 if(value==='all_events'||value==='automatic')return {sample_id,gate_id:null,mode:value};
 return {sample_id,gate_id:value.startsWith('gate:')?value.slice(5):''};
}
export function resolvedNegativeGate(n:ReferenceNegativeSelection,sample:Sample|undefined,positiveSample:string):string|null|undefined {
 if(!sample)return undefined;
 if(n.mode==='all_events')return n.gate_id===null?null:undefined;
 if(n.mode==='automatic'){
  if(n.gate_id!==null)return undefined;
  if(sample.id===positiveSample)return sample.gates.find(g=>g.name==='Negative')?.id;
  for(const group of sample.control_gate_groups??[]){
   if(!['spectral_stain','spectral_unstained'].includes(group.input.purpose??'ordinary')||!group.scatter_channels)continue;
   const gate=sample.gates.find(g=>g.id===group.main_gate_id&&g.name==='Main');
   if(gate&&'shape' in gate&&gate.owner_plot_id===group.plot_ids[0])return gate.id;
  }
  return undefined;
 }
 return sample.gates.find(g=>g.id===n.gate_id)?.id;
}
