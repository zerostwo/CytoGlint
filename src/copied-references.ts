import type {ApplyCopiedReferences, CompensationPalette, FrozenReferenceOption, FrozenReferenceSource, SpectralDraftOperation} from './types';
import {selectionKey} from './spectral-library-types';

export interface CopiedReferenceDraft {
  active_owner:string|null;
  disabled_sources:string[];
  selected:Record<string,string>;
}
export type CopiedReferenceAction = 'references' | 'outputs';
/** Output selection uses accepted references; only a donor choice commits alternatives. */
export function copiedReferenceOperation(draft:CopiedReferenceDraft,kind:CopiedReferenceAction):SpectralDraftOperation {
  const outputs={active_owner:draft.active_owner,disabled_sources:[...draft.disabled_sources]};
  return kind==='outputs'?{kind,...outputs}:{kind,...outputs,selections:Object.entries(draft.selected).map(([source_name,option_id])=>({source_name,option_id}))};
}
export interface CopiedReferenceGroup {name:string;role:'dye'|'af';owner:string|null;sources:FrozenReferenceSource[]}
export const copiedReferenceDraft=(palette:CompensationPalette):CopiedReferenceDraft=>({active_owner:palette.active_owner,disabled_sources:[...palette.disabled_sources],selected:{...palette.frozen?.selected}});
export const referenceOriginKey=(option:FrozenReferenceOption)=>selectionKey(option.origin);
export function copiedReferenceGroups(palette:CompensationPalette):CopiedReferenceGroup[] {
  const groups=new Map<string,CopiedReferenceGroup>();
  for(const source of palette.frozen?.sources??[]){
    const name=palette.frozen?.paired?source.name.replace(/-[HA]$/,''):source.name;
    const key=JSON.stringify([source.role,source.owner,name]);
    const group=groups.get(key)??{name,role:source.role,owner:source.owner,sources:[]};
    group.sources.push(source);groups.set(key,group);
  }
  return [...groups.values()];
}
export function groupReferenceOptions(group:CopiedReferenceGroup) {
  const options=new Map<string,{key:string;title:string;options:FrozenReferenceOption[];missing:string[]}>();
  for(const source of group.sources)for(const option of source.options){
    const key=referenceOriginKey(option),existing=options.get(key);
    if(existing)existing.options.push(option);
    else options.set(key,{key,title:option.title,options:[option],missing:[]});
  }
  for(const option of options.values())option.missing=group.sources.filter(source=>!source.options.some(value=>referenceOriginKey(value)===option.key)).map(source=>source.name);
  return [...options.values()];
}
export function selectCopiedReference(draft:CopiedReferenceDraft,group:CopiedReferenceGroup,origin:string):CopiedReferenceDraft {
  const selected={...draft.selected};
  for(const source of group.sources){
    const option=source.options.find(value=>referenceOriginKey(value)===origin);
    if(option)selected[source.name]=option.id;
  }
  return {...draft,selected};
}
export function toggleCopiedReference(draft:CopiedReferenceDraft,group:CopiedReferenceGroup,enabled:boolean):CopiedReferenceDraft {
  const names=new Set(group.sources.map(source=>source.name));
  return {...draft,disabled_sources:enabled?draft.disabled_sources.filter(name=>!names.has(name)):[...new Set([...draft.disabled_sources,...names])]};
}
export function copiedReferencesRequest(sample_id:string,draft:CopiedReferenceDraft):ApplyCopiedReferences {
  return {sample_id,active_owner:draft.active_owner,disabled_sources:[...draft.disabled_sources],selections:Object.entries(draft.selected).map(([source_name,option_id])=>({source_name,option_id}))};
}
export function copiedReferencesDirty(palette:CompensationPalette,draft:CopiedReferenceDraft):boolean {
  return draft.active_owner!==palette.active_owner||JSON.stringify([...draft.disabled_sources].sort())!==JSON.stringify([...palette.disabled_sources].sort())||JSON.stringify(Object.entries(draft.selected).sort())!==JSON.stringify(Object.entries(palette.frozen?.selected??{}).sort());
}
