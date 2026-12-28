import NumberField from "./NumberField";
import {useEffect,useRef,useState} from 'react';
import {X} from 'lucide-react';
import {useUnsavedDraftClose} from './UnsavedDraftClose';
import {useI18n} from './i18n';
import {matrixToPercent} from './quick-compensation';
import {residualFamilies,residualFamily,type ResidualFamily} from './residual-edit';
import {aggregatePercentRows,aggregateFullSource,aggregateCellEditable,aggregateMatrixFromPercent,aggregateSelectedOrigin,aggregateSourceChoices,aggregateSourceEditable,aggregateSourceGroups,appendAggregateOperation} from './aggregate-spectral-draft';
import {parseSelection} from './spectral-library-types';
import {matchingLibrarySources} from './spectral-specimen-selectors';
import type {Workspace} from './types';
import type {AggregateSpectralDraftRequest,AggregateSpectralDraftView,AggregateSpectralOperation} from './spectral-specimen-types';

export default function AggregateSpectralDraft({initial,workspace,busy=false,externalError='',onClose,onPreview,onApply}:{
 initial:AggregateSpectralDraftView;workspace:Workspace;busy?:boolean;externalError?:string;onClose:()=>void;
 onPreview:(input:AggregateSpectralDraftRequest)=>Promise<AggregateSpectralDraftView>;
 onApply:(input:AggregateSpectralDraftRequest)=>Promise<boolean>;
}) {
 const {t,diagnostic}=useI18n();
 const [base]=useState(()=>structuredClone(initial.base));
 const [view,setView]=useState(()=>structuredClone(initial));
 const [operations,setOperations]=useState<AggregateSpectralOperation[]>([]);
 const [cells,setCells]=useState(()=>matrixToPercent(initial.matrix).map(row=>row.map(String)));
 const [family,setFamily]=useState<ResidualFamily>(()=>residualFamilies(initial.source_names,[...initial.editable_sources,...initial.restore_sources])[0]??'other');
 const [libraryDrafts,setLibraryDrafts]=useState<Record<string,{height:string;area:string}>>({});
 const hasLibraryDraft=Object.keys(libraryDrafts).length>0;
 const [pending,setPending]=useState(false),[applying,setApplying]=useState(false),[error,setError]=useState('');
 const generation=useRef(0),requestLock=useRef(false);
 useEffect(()=>()=>{generation.current++;},[]);
 const locked=busy||pending||applying;
 const visibleError=error==='aggregate.applyFailed'&&externalError?externalError:error;
 const families=residualFamilies(view.source_names,[...view.editable_sources,...view.restore_sources]);
 const visible=view.source_names.flatMap((name,index)=>residualFamily(name)===family?[index]:[]);
 const targets=visible.some(index=>aggregateFullSource(view,view.source_names[index]))?view.source_names.map((_,index)=>index):visible;
 const dirty=JSON.stringify(cells.map(row=>row.map(value=>value.trim()===''?NaN:Number(value))))!==JSON.stringify(matrixToPercent(view.matrix));
 const readRows=()=>{const rows=aggregatePercentRows(cells,view.source_names,!!view.config.paired,view);if(!rows)setError('aggregate.invalidMatrix');return rows;};
 const flush=(rows:number[][])=>dirty?appendAggregateOperation(operations,{kind:'residual',source_names:[...view.source_names],matrix:aggregateMatrixFromPercent(rows,view)}):operations;
 const request=(next:AggregateSpectralOperation[]):AggregateSpectralDraftRequest=>({specimen_id:initial.specimen_id,base,operations:next});
 const transition=async(operation:AggregateSpectralOperation)=>{
  if(locked||requestLock.current)return;
  const rows=readRows();if(!rows)return;
  const next=appendAggregateOperation(flush(rows),operation),current=++generation.current;
  requestLock.current=true;setPending(true);setError('');
  try{
   const result=await onPreview(request(next));if(current!==generation.current)return;
   setOperations(next);setView(result);setLibraryDrafts({});setCells(matrixToPercent(result.matrix).map(row=>row.map(String)));
   const available=residualFamilies(result.source_names,[...result.editable_sources,...result.restore_sources]);if(!available.includes(family))setFamily(available[0]??'other');
  }catch(cause){if(current===generation.current)setError(cause instanceof Error?cause.message:String(cause));}
  finally{if(current===generation.current){requestLock.current=false;setPending(false);}}
 };
 const submit=async():Promise<boolean>=>{
  if(locked||requestLock.current||hasLibraryDraft)return false;
  const rows=readRows();if(!rows)return false;
  const next=flush(rows);if(!next.length)return true;
  const current=++generation.current;requestLock.current=true;setApplying(true);setError('');
  try{const ok=await onApply(request(next));if(!ok&&current===generation.current)setError('aggregate.applyFailed');return ok;}
  catch(cause){if(current===generation.current)setError(cause instanceof Error?cause.message:String(cause));return false;}
  finally{if(current===generation.current){requestLock.current=false;setApplying(false);}}
 };
 const closeGuard=useUnsavedDraftClose({dirty:!!operations.length||dirty||hasLibraryDraft,blocked:locked,
  onClose,onApply:submit,error:visibleError?diagnostic(t(visibleError)):undefined,
  canApply:!hasLibraryDraft,applyDisabledReason:hasLibraryDraft?t('aggregate.libraryPairPending'):undefined});
 const sampleName=(id:string)=>workspace.samples.find(sample=>sample.id===id)?.name??id;
 return <div className="modal-backdrop" onClick={event=>{if(event.target===event.currentTarget)closeGuard.requestClose(event.currentTarget);}}>
  <section role="dialog" aria-modal="true" aria-labelledby="aggregate-draft-title" className="modal spectral-specimen-dialog" aria-busy={locked}>
   <header className="modal-heading"><div><h2 id="aggregate-draft-title">{t('aggregate.title')}</h2><p>{view.config.name}</p></div><div className="modal-heading-actions"><button className="icon-button" aria-label={t('aggregate.close')} disabled={locked} onClick={event=>closeGuard.requestClose(event.currentTarget)}><X size={18}/></button></div></header>
   <div className="spectral-specimen-body">
    <p>{t('aggregate.help')}</p><p className="muted small">{t('aggregate.previewHelp')}</p><p className="muted small">{t('aggregate.writebackHelp')}</p>
    {view.config.paired&&<p className="muted small">{t(view.residual_full_matrix?'aggregate.fullResidualHelp':'aggregate.pairedHelp')}</p>}
    {hasLibraryDraft&&<p className="alert warning" role="status">{t('aggregate.libraryPairPending')}</p>}
    {pending&&<p className="alert warning" role="status">{t('aggregate.pending')}</p>}
    {!!operations.length&&<p className="alert warning" role="status">{t('aggregate.unsaved')}</p>}
    {visibleError&&<p className="inline-error" role="alert">{diagnostic(t(visibleError))} {t('aggregate.failureHelp')}</p>}
    <section aria-label={t('aggregate.references')}><h3>{t('aggregate.references')}</h3>
     <div className="matrix-table-scroll"><table className="specimen-table"><thead><tr><th>{t('specimen.source')}</th><th>{t('aggregate.globalSelection')}</th></tr></thead><tbody>
      {aggregateSourceGroups(view.config).map(group=>{
       const choices=aggregateSourceChoices(view.config,group.source_names,workspace),selected=aggregateSelectedOrigin(view.config,group.source_names);
       const pairKey=group.source_names.join('|'),height=group.source_names.find(name=>name.endsWith('-H')),area=group.source_names.find(name=>name.endsWith('-A'));
       const pairAvailable=!!view.config.paired&&!!height&&!!area;
       const currentLibrary=(name:string|undefined)=>{const selection=view.config.sources.find(source=>source.source_name===name)?.selection;return selection?.kind==='library'?selection.setup_id:'';};
       const pair=libraryDrafts[pairKey]??{height:currentLibrary(height),area:currentLibrary(area)};
       const pairLocked=locked||(hasLibraryDraft&&!libraryDrafts[pairKey]);
       return <tr key={pairKey}><th>{group.name}<div className="muted small">{group.source_names.join(', ')}</div></th><td><select aria-label={t('aggregate.referenceFor',{source:group.name})} value={selected} disabled={locked||hasLibraryDraft} onChange={event=>void transition({kind:'select',source_name:group.source_names[0],selection:parseSelection(event.target.value)})}>
        {!choices.some(choice=>choice.key===selected)&&<option value={selected} disabled>{selected||t('aggregate.pairedSeparateSelection')}</option>}
        {choices.map(choice=><option key={choice.key} value={choice.key}>{choice.selection.kind==='owner_baseline'?t('specimen.ownerBaseline'):choice.title}{choice.selection.kind==='library'?` · ${t('library.library')}`:''}</option>)}
       </select>
       {pairAvailable&&<div className="specimen-saved" aria-label={t('aggregate.libraryPairFor',{source:group.name})}>
        {(['height','area'] as const).map(family=>{const sourceName=family==='height'?height!:area!;return <label key={family} className="form-field">{t(`aggregate.libraryPair.${family}`)}<select aria-label={t(`aggregate.libraryPairFor.${family}`,{source:group.name})} value={pair[family]} disabled={pairLocked} onChange={event=>{const value=event.target.value;setLibraryDrafts(previous=>({...previous,[pairKey]:{...pair,[family]:value}}));}}><option value="">{t('specimen.choose')}</option>{matchingLibrarySources(view.config,sourceName).map(item=><option key={item.setup_id} value={item.setup_id}>{item.entry.title} · {item.setup_id}</option>)}</select></label>;})}
        <p className="muted small">{t('aggregate.libraryPairHelp')}</p>
        <button className="button compact" disabled={pairLocked||!pair.height||!pair.area||!libraryDrafts[pairKey]} onClick={()=>void transition({kind:'select',source_name:height!,selection:{kind:'library',setup_id:pair.height},paired_selection:{kind:'library',setup_id:pair.area}})}>{t('aggregate.previewLibraryPair')}</button>{' '}
        <button className="button compact" disabled={locked||!libraryDrafts[pairKey]} onClick={()=>setLibraryDrafts(previous=>Object.fromEntries(Object.entries(previous).filter(([key])=>key!==pairKey)))}>{t('aggregate.discardLibraryPair')}</button>
       </div>}
       </td></tr>;
      })}
     </tbody></table></div>
    </section>
    <section aria-label={t('aggregate.residual')}><h3>{t('aggregate.residual')}</h3>
     <p className="muted small">{t('aggregate.matrixHelp')}</p>
     <label>{t('aggregate.family')}{' '}<select aria-label={t('aggregate.family')} value={family} disabled={locked} onChange={event=>setFamily(event.target.value as ResidualFamily)}>{families.map(value=><option key={value} value={value}>{t(`signal.residualFamily.${value}`)}</option>)}</select></label>{' '}
     <button className="button" disabled={locked||hasLibraryDraft||!view.source_names.some(name=>residualFamily(name)===family)} onClick={()=>void transition({kind:'clear',family})}>{t('signal.clearResidualDraft')}</button>{' '}
     <button className="button" disabled={locked||hasLibraryDraft||!view.restore_sources.some(name=>residualFamily(name)===family)} onClick={()=>void transition({kind:'restore',family})}>{t('signal.restoreResidualDraft')}</button>
     <p className="muted small">{t('aggregate.restoreHelp')}</p>
     {!pending&&(visible.length?<div className="matrix-table-scroll"><table className="matrix-table"><thead><tr><th>{t('signal.matrixCorner')}</th>{targets.map(index=><th key={index}>{view.source_names[index]}</th>)}</tr></thead><tbody>{visible.map(source=><tr key={source}><th>{view.source_names[source]}{!aggregateSourceEditable(view,view.source_names[source])&&<div className="muted small">{t('aggregate.readOnly')}</div>}</th>{targets.map(target=><td key={target}><NumberField type="number" step="0.01" min={-99} max={99} aria-label={t('signal.cellPercent',{source:view.source_names[source],target:view.source_names[target]})} value={cells[source]?.[target]??''} disabled={locked||!aggregateCellEditable(view,source,target)} onChange={event=>setCells(previous=>previous.map((row,i)=>i===source?row.map((value,j)=>j===target?event.target.value:value):row))}/><span>%</span></td>)}</tr>)}</tbody></table></div>:<p className="muted">{t('aggregate.noFamily')}</p>)}
    </section>
    <section aria-label={t('aggregate.memberEffects')}><h3>{t('aggregate.memberEffects')}</h3><p className="muted small">{t('aggregate.updateHelp')}</p>
     {!pending&&<div className="matrix-table-scroll"><table className="specimen-table"><thead><tr><th>{t('specimen.sample')}</th><th>{t('specimen.updateMode')}</th><th>{t('aggregate.modelOutputs')}</th><th>{t('aggregate.pendingOutputs')}</th></tr></thead><tbody>{view.members.map(member=><tr key={member.sample_id}><th>{sampleName(member.sample_id)}</th><td>{t(member.auto_update?'aggregate.autoEffect':'aggregate.manualEffect')}</td><td>{member.model?.source_channels?.map(source=>source.name).join(', ')||t('specimen.none')}</td><td>{member.pending_model?.source_channels?.map(source=>source.name).join(', ')||t('specimen.none')}{member.needs_update&&<span> · {t('specimen.pending')}</span>}</td></tr>)}</tbody></table></div>}
    </section>
   </div>
   <footer className="modal-footer"><button className="button" disabled={busy||applying} onClick={onClose}>{t('signal.cancel')}</button><button className="button primary" disabled={locked||hasLibraryDraft||(!operations.length&&!dirty)} onClick={()=>void submit()}>{t('signal.applySpectralDraft')}</button></footer>
  </section>
  {closeGuard.confirmation}
 </div>;
}
