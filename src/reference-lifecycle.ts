import type {Sample} from './types';

function afDeletionEffects(samples:Sample[],sampleId:string,removedGateIds:string[]){
  const removed=new Set(removedGateIds),owner=samples.find(s=>s.id===sampleId);
  return samples.flatMap(target=>{
    if(owner?.spectral_control&&target.spectral_control&&owner.spectral_control.specimen_id!==target.spectral_control.specimen_id)return [];
    const retired:string[]=[],cleared:string[]=[];
    for(const control of target.reference_spectra?.input.autofluorescence??[]){
      const negative=control.negative?.sample_id===sampleId&&removed.has(control.negative.gate_id)?owner?.gates.find(g=>g.id===control.negative!.gate_id):undefined;
      if(control.sample_id===sampleId&&removed.has(control.positive_gate_id)||negative&&'logic' in negative)retired.push(control.source.name);
      else if(negative&&'shape' in negative)cleared.push(control.source.name);
    }
    return [{sample_id:target.id,sample_name:target.name,retired:[...new Set(retired)],cleared:[...new Set(cleared)]}];
  });
}
/** Positive deletion and referenced logical negative deletion retire AF declarations. */
export function affectedAfReferences(samples:Sample[],sampleId:string,removedGateIds:string[]){
 return afDeletionEffects(samples,sampleId,removedGateIds).filter(e=>e.retired.length).map(({sample_id,sample_name,retired})=>({sample_id,sample_name,sources:retired}));
}
/** Geometric negative deletion retains AF and switches to positive-only generation. */
export function affectedAfNegativeResets(samples:Sample[],sampleId:string,removedGateIds:string[]){
 return afDeletionEffects(samples,sampleId,removedGateIds).filter(e=>e.cleared.length).map(({sample_id,sample_name,cleared})=>({sample_id,sample_name,sources:cleared}));
}
