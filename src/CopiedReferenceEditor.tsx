import {useI18n} from './i18n';
import type {CompensationPalette,NativeSourceTable,NativeCopiedSetupRow} from './types';
import NativeCopiedSourceTable from './NativeCopiedSourceTable';
import {copiedReferenceDraft,copiedReferenceGroups,groupReferenceOptions,referenceOriginKey,selectCopiedReference,toggleCopiedReference, type CopiedReferenceDraft, type CopiedReferenceAction} from './copied-references';

export default function CopiedReferenceEditor({palette,sourceTable,completeNative=(palette.frozen?.native_calibration?.version??0)>=3,busy,onChange,onRemove,onImport}:{palette:CompensationPalette;sourceTable?:NativeSourceTable|null;completeNative?:boolean;busy:boolean;onRemove?:(identity:NativeCopiedSetupRow['identity'])=>void;onImport?:()=>void;onChange:(draft:CopiedReferenceDraft,action:CopiedReferenceAction)=>void}) {
  const {t,diagnostic}=useI18n();
  const draft=copiedReferenceDraft(palette),setDraft=onChange;
  const groups=copiedReferenceGroups(palette),locked=busy;
  const visibleGroups=groups.filter(group=>group.role==='dye'||group.owner===draft.active_owner);
  const visibleSources=visibleGroups.flatMap(group=>group.sources);
  const enabledCount=visibleSources.filter(source=>!draft.disabled_sources.includes(source.name)).length;
  const backgroundErrors=palette.frozen?.backgrounds.find(value=>value.owner===draft.active_owner)?.families.flatMap(value=>value.unavailable_reason?[value.unavailable_reason]:[])??[];
  return <section className="copied-reference-editor" aria-label={t('signal.copiedEditTitle')}>
    <h4>{t('signal.copiedEditTitle')}</h4>
    <p className="muted small">{t('signal.copiedEditHelp')}</p>
    {palette.frozen?.paired&&<p className="muted small">{t('signal.copiedPairedHelp')}</p>}
    <label className="copied-owner-label">{t('signal.copiedActiveOwner')}
      <select aria-label={t('signal.copiedActiveOwner')} value={draft.active_owner??''} disabled={locked} onChange={event=>setDraft({...draft,active_owner:event.target.value||null},'outputs')}>
        <option value="">{t('signal.copiedNone')}</option>
        {palette.owners.map(owner=><option key={owner.name} value={owner.name}>{owner.name}</option>)}
      </select>
    </label>
    {backgroundErrors.map((value,index)=><p className="alert warning" key={index}>{diagnostic(value)}</p>)}
    <div className="matrix-table-scroll"><table className="copied-reference-table"><thead><tr><th><label><input type="checkbox" aria-label={t('signal.copiedEnableAll')} ref={input=>{if(input)input.indeterminate=enabledCount>0&&enabledCount<visibleSources.length;}} aria-checked={enabledCount>0&&enabledCount<visibleSources.length?'mixed':visibleSources.length>0&&enabledCount===visibleSources.length} checked={visibleSources.length>0&&enabledCount===visibleSources.length} disabled={locked||!visibleSources.length} onChange={event=>{const enabled=event.target.checked;setDraft(visibleGroups.reduce((next,group)=>toggleCopiedReference(next,group,enabled),draft),'outputs');}}/>{t('signal.copiedEnabledCount',{enabled:enabledCount,total:visibleSources.length})}</label></th><th>{t('signal.copiedReferenceSource')}</th></tr></thead><tbody>
      {visibleGroups.map(group=>{
        const key=JSON.stringify([group.role,group.owner,group.name]);
        const choices=groupReferenceOptions(group);
        const selectedOrigins=new Set(group.sources.flatMap(source=>{const option=source.options.find(value=>value.id===draft.selected[source.name]);return option?[referenceOriginKey(option)]:[];}));
        const selectedOrigin=selectedOrigins.size===1?[...selectedOrigins][0]:'';
        const selected=choices.find(option=>option.key===selectedOrigin);
        const vacant=!!selected?.options.length&&selected.options.every(option=>option.id==='native:vacant');
        const enabled=group.sources.every(source=>!draft.disabled_sources.includes(source.name));
        const partiallyEnabled=!enabled&&group.sources.some(source=>!draft.disabled_sources.includes(source.name));
        return <tr key={key}><td><label><input type="checkbox" checked={enabled} disabled={locked} aria-label={t('signal.copiedEnableSource',{source:group.name})} onChange={event=>setDraft(toggleCopiedReference(draft,group,event.target.checked),'outputs')}/>{group.name}</label>
          <div className="muted small">{group.sources.map(source=>source.name).join(', ')}{partiallyEnabled?` · ${t('signal.copiedMixedEnabled')}`:''}</div>
        </td><td>{!completeNative&&<select aria-label={t('signal.copiedChooseSource',{source:group.name})} disabled={locked} value={selectedOrigin} onChange={event=>setDraft(selectCopiedReference(draft,group,event.target.value),'references')}>
          {!selectedOrigin&&<option value="" disabled>{t('signal.copiedMixedSelection')}</option>}
          {choices.map(choice=><option key={choice.key} value={choice.key} disabled={choice.options.some(option=>!!option.unavailable_reason)||!!choice.missing.length}>{choice.title}{choice.options.some(option=>!!option.unavailable_reason)||choice.missing.length?` · ${t('signal.copiedUnavailable')}`:''}</option>)}
        </select>}
          {selected&&<div className="muted small">{vacant?t('copiedTable.vacantSource'):<>{t(selected.options[0].origin.kind==='owner_baseline'?'signal.copiedFrozenOwner':selected.options[0].origin.kind==='control'?'signal.copiedFrozenControl':'signal.copiedFrozenLibrary')} · {selected.title}</>}</div>}
          {!vacant&&selected?.options.some(option=>!option.values&&!option.unavailable_reason)&&<p className="muted small">{t('signal.copiedEmptySource')}</p>}
          {choices.some(choice=>choice.options.some(option=>!!option.unavailable_reason)||choice.missing.length>0)&&<details><summary>{t('signal.copiedUnavailableDetails')}</summary>{choices.map(choice=>{
            const reasons=[...new Set(choice.options.flatMap(option=>option.unavailable_reason?[diagnostic(option.unavailable_reason)]:[]))];
            if(choice.missing.length)reasons.push(t('signal.copiedMissingFamily',{sources:choice.missing.join(', ')}));
            return reasons.length?<p key={choice.key} className="small">{choice.title}: {reasons.join(' · ')}</p>:null;
          })}</details>}
        </td></tr>;
      })}
    </tbody></table></div>
    {completeNative&&(sourceTable?<NativeCopiedSourceTable table={sourceTable} busy={busy} onRemove={onRemove} onImport={onImport} onSelect={bindings=>{
      const selected={...draft.selected};
      for(const binding of bindings)selected[binding.source_name]=binding.option_id;
      setDraft({...draft,selected},'references');
    }}/>:<p role="status" className="muted small">{t('copiedTable.loading')}</p>)}
  </section>;
}
