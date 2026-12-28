import {liveNativeCaptureDiagnostic} from './live-native-library-capture';
import type {LiveNativeLibraryTarget} from './native-library-types';
import type {Workspace} from './types';

/** Source-derived availability is projected by Rust; UI never invents permission,
 * third-party provenance, pending-validation state, or reference emptiness. */
export interface NativeLibraryEntry {visible:boolean;enabled:boolean;reason?:string|null;target:LiveNativeLibraryTarget}
export interface NativeLibraryEntryInventory {specimens:Record<string,NativeLibraryEntry>;samples:Record<string,NativeLibraryEntry>}
export function nativeLibraryEntry(workspace:Workspace,target:LiveNativeLibraryTarget):NativeLibraryEntry|null {
 const entry=target.sample_id?workspace.native_library_add?.samples[target.sample_id]:target.specimen_id?workspace.native_library_add?.specimens[target.specimen_id]:undefined;
 if(!entry||entry.target.sample_id!==target.sample_id||entry.target.specimen_id!==target.specimen_id)return null;
 if(target.sample_id&&!workspace.samples.some(sample=>sample.id===target.sample_id))return null;
 if(target.specimen_id&&!workspace.spectral_specimens?.some(specimen=>specimen.id===target.specimen_id))return null;
 return entry;
}
export function nativeLibrarySampleTarget(workspace:Workspace,sampleId:string):LiveNativeLibraryTarget|null {
 const target=workspace.native_library_add?.samples[sampleId]?.target;
 return target?.sample_id===sampleId&&nativeLibraryEntry(workspace,target)?target:null;
}
export function nativeLibraryEntryAllowed(workspace:Workspace,target:LiveNativeLibraryTarget):boolean {
 const entry=nativeLibraryEntry(workspace,target);return !!entry?.visible&&entry.enabled;
}
export const nativeLibraryEntryText=(locale:string)=>locale==='zh-CN'?{
 tree:'添加到参考光谱库',panel:'添加到参考库',plot:'参考光谱',residual:'残余补偿',tabs:'参考和补偿',saved:'参考库已保存',clean:'添加的是已接受的参考；当前参考和补偿草稿会保留在此对话框中。',unavailable:'此来源目前无法添加到参考库。',named:(name:string)=>`将 ${name} 添加到参考光谱库`,
}:{tree:'Add to Reference Spectra Library',panel:'Add to Library',plot:'Reference spectra',residual:'Residual compensation',tabs:'References and compensation',saved:'Reference library saved',clean:'Adds accepted references; pending reference and compensation changes stay in this dialog.',unavailable:'This source is no longer available for Add to Library.',named:(name:string)=>`Add ${name} to Reference Spectra Library`};

export const nativeLibraryEntryReason=(reason:string,locale:string)=>liveNativeCaptureDiagnostic(reason,locale);
