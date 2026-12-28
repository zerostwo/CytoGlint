import type {Sample, Workspace} from './types';
import type {LibraryCalibration} from './spectral-library-types';

export function nativeCopySource(source:Sample|undefined,workspace:Workspace,specimenId?:string):boolean {
  if(source?.compensation_palette?.frozen?.native_calibration)return true;
  const id=specimenId??source?.spectral_control?.specimen_id;
  return !!id&&!!workspace.spectral_specimens?.find(specimen=>specimen.id===id)?.config.native_projection;
}

export type CopyCalibrationRecord={kind:'sample'|'specimen'|'frozen';value:LibraryCalibration}|{kind:'missing'|'conflict';value:null};
const sortedValue=(value:unknown):unknown=>value&&typeof value==='object'&&!Array.isArray(value)?Object.fromEntries(Object.entries(value).filter(([,item])=>item!=null).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>[key,sortedValue(item)])):value;
/** Only an acquisition-verified frozen recipient basis is a reusable record. */
export function copyCalibrationRecord(sample:Sample,workspace:Workspace):CopyCalibrationRecord {
  if(sample.acquisition_calibration)return {kind:'sample',value:sample.acquisition_calibration};
  const records=workspace.spectral_specimens?.flatMap(specimen=>{const value=specimen.config.calibration_workflow?.samples[sample.id];return value?[value]:[];})??[];
  const liveCount=records.length;
  const context=sample.compensation_palette?.frozen?.calibration_context;
  if(context?.target_verified&&!context.qc_fallback)records.push(context.recipient_basis);
  const unique=new Map(records.map(value=>[JSON.stringify(sortedValue(value)),value]));
  if(unique.size>1)return {kind:'conflict',value:null};
  if(records.length)return {kind:liveCount?'specimen':'frozen',value:records[0]};
  return {kind:'missing',value:null};
}
export function copyCalibrationSupported(source:Sample|undefined,specimenSource:boolean,scope:'all'|'reference'|'residual'):boolean {
  return !source?.fcs_only_unmixed&&!specimenSource&&scope!=='residual'&&!!source?.compensation_state&&source.compensation_state.method!=='compensation';
}
/** Unchanged/expanded editors and unselected targets never create overrides. */
export function copyCalibrationOverrides(targets:string[],drafts:Record<string,string>,enabled:boolean):Record<string,LibraryCalibration>|undefined {
  if(!enabled)return undefined;
  const entries=targets.filter(id=>Object.hasOwn(drafts,id)).map(id=>[id,JSON.parse(drafts[id]||'{}') as LibraryCalibration] as const);
  return entries.length?Object.fromEntries(entries):undefined;
}
