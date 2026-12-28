import type {ConfigureSpectralSpecimen,SpectralSpecimenConfig,SpectralSpecimenMember,SpectralSpecimenSource,SpectralOrganization,SpecimenChoicePreview} from './spectral-specimen-types';
import type {SpectralSelection} from './spectral-library-types';
import type {LibraryCalibration} from './spectral-library-types';

/** Preserve saved native projection and member policies while editing UI fields. */
export function serializeSpecimenDraft(draft:SpectralSpecimenConfig,options:{weights:string;calibration:LibraryCalibration|undefined;imports:{catalog_id:string;setup_id:string}[];id?:string;organization?:SpectralOrganization}):ConfigureSpectralSpecimen {
 const {weights,calibration,imports,id,organization}=options;
 return {...structuredClone(draft),...(organization?{organization}:{}),local_library:draft.local_library?.filter(item=>!imports.some(pending=>pending.setup_id===item.setup_id)),name:draft.name.trim(),target_calibration:calibration,library_imports:imports,...(id?{id}:{}),solver:{...draft.solver,weights:draft.solver.method==='wls'?weights.trim().split(/[,;\s]+/).map(Number):null,event_weight_models:draft.solver.method==='wls_event'?draft.solver.event_weight_models:null}};
}

export function removeMemberSource(member:SpectralSpecimenMember,name:string):SpectralSpecimenMember {
 return {...member,own_sources:member.own_sources.filter(value=>value!==name),overrides:member.overrides?.filter(item=>item.source_name!==name),residual_overrides:member.residual_overrides?.filter(item=>item.source_name!==name),disabled_sources:member.disabled_sources.filter(value=>value!==name)};
}

/** Native self selectors choose both the reference and its control residual. */
export function selectMemberSource(member:SpectralSpecimenMember,name:string,selection:SpectralSelection|undefined):SpectralSpecimenMember {
 const result={...member,overrides:[...(member.overrides??[]).filter(item=>item.source_name!==name),...(selection?[{source_name:name,selection}]:[])]};
 if(member.residual_overrides!==undefined)result.residual_overrides=[...member.residual_overrides.filter(item=>item.source_name!==name),...(selection?[{source_name:name,selection:selection.kind==='control'?{kind:'control' as const,sample_id:selection.sample_id}:{kind:'identity' as const}}]:[])];
 return result;
}

export function memberReferenceSelection(member:SpectralSpecimenMember,source:SpectralSpecimenSource):SpectralSelection {
 if(member.assembly==='local_only')return {kind:'control',sample_id:member.sample_id};
 return member.overrides?.find(item=>item.source_name===source.source_name)?.selection??(member.implicit_self_sources!==false&&member.own_sources.includes(source.source_name)?{kind:'control',sample_id:member.sample_id}:source.selection);
}

/** Re-adding an imported member retains its saved assembly policy. */
export function addedSpecimenMember(config:SpectralSpecimenConfig,sample_id:string,saved?:SpectralSpecimenConfig):SpectralSpecimenMember {
 const retained=saved?.members.find(member=>member.sample_id===sample_id);
 if(retained)return structuredClone(retained);
 if(config.native_projection&&!config.native_projection.recipients[sample_id])throw Error('Native spectral recipient acquisition context is unavailable');
 return {sample_id,own_sources:[],overrides:[],auto_update:true,active_unstained_owner:null,disabled_sources:[],...(config.native_projection?{assembly:'aggregate' as const,implicit_self_sources:false,residual_overrides:[]}: {})};
}

/** Saved-library mutations must not bypass an unapplied specimen draft. */
export function specimenDraftIsClean(draft:SpectralSpecimenConfig,saved:SpectralSpecimenConfig|undefined,weights:string,calibration:string,importCount:number):boolean {
  if(!saved||importCount||JSON.stringify(draft)!==JSON.stringify(saved)||calibration!==(saved.target_calibration?JSON.stringify(saved.target_calibration):''))return false;
  if(draft.solver.method!=='wls')return true;
  const values=weights.trim()?weights.trim().split(/[,;\s]+/).map(Number):[];
  return values.length===draft.detectors.length&&values.every((value,index)=>Number.isFinite(value)&&value>0&&value===(saved.solver.weights?.[index]??1));
}

/** Display the engine's resolved H/A rows without replacing the user's Apply request. */
export function reviewedSpecimenConfig(draft:SpectralSpecimenConfig,report:SpecimenChoicePreview|null):SpectralSpecimenConfig {
 return report?.resolved_sources&&report?.resolved_members
  ? {...draft,sources:report.resolved_sources,members:report.resolved_members}
  : draft;
}
