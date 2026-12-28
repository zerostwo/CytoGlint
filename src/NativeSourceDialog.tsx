import NumberField from "./NumberField";
import NativeAddToLibrary from './NativeAddToLibrary';
import {nativeLibraryEntry,nativeLibraryEntryAllowed,nativeLibraryEntryText,nativeLibraryEntryReason} from './native-library-entry';
import type {LiveNativeLibraryTarget} from './native-library-types';
import NativeReferenceProfile from './NativeReferenceProfile';
import NativeAfInventory from './NativeAfInventory';
import {nativeMainSourceEditable,nativeSourceContext} from './native-source-scope';
import {useEffect,useRef,useState} from 'react';
import {MatrixCellDraft} from './matrix-cell-draft';
import {useMatrixCellFeedback} from './MatrixCellFeedback';
import {useMatrixClipboardTools} from './MatrixClipboardTools';
import {NativeSourceDraft,nativeResidualCopy,nativeResidualEditable,nativeResidualFamily,nativeResidualPaste} from './native-source-draft';
import {useI18n} from './i18n';
import type {Workspace} from './types';
import type {NativeResidualDiagnostic,NativeSourceAction,NativeSourceDialogPreview,NativeSourceDialogRequest,NativeSourceRegistry,NativeSourceScope,NativeSourceSelection,SpectralSpecimenConfig} from './spectral-specimen-types';

export interface NativeDialogRow {key:string;dye:string;name:string;selected:boolean;parameters:string[];selection:NativeSourceSelection;setupIds?:string[]}
export function nativeDialogRows(registry:NativeSourceRegistry,actions:NativeSourceAction[]=[]):NativeDialogRow[]{
  const rows:NativeDialogRow[]=[...registry.sample_order.flatMap(id=>registry.controls.filter(c=>c.sample_id===id).map(c=>({key:`control:${id}`,dye:c.dye,name:c.source_name,selected:c.selected,parameters:c.sources,selection:{kind:'control' as const,sample_id:id}}))),...registry.libraries.map(l=>({key:`library:${l.group_id}`,dye:l.dye,name:l.source_name,selected:l.selected,parameters:Object.keys(l.sources),setupIds:Object.values(l.sources),selection:{kind:'library' as const,setup_id:Object.values(l.sources)[0]}}))];
  for(const action of actions){if(action.kind!=='main')continue;const chosen=rows.find(row=>nativeRowMatches(row,action.selection));if(chosen)for(const row of rows)if(row.dye===chosen.dye)row.selected=row.name===chosen.name?action.checked:!action.checked;}
  return rows;
}
export function nativeRowMatches(row:NativeDialogRow,selection:NativeSourceSelection){return selection.kind==='control'?row.selection.kind==='control'&&row.selection.sample_id===selection.sample_id:!!row.setupIds?.includes(selection.setup_id);}
export function nativeSelfRows(config:SpectralSpecimenConfig,rows:NativeDialogRow[],actions:NativeSourceAction[]){
  return config.members.flatMap(member=>[...new Set(rows.filter(row=>row.parameters.some(name=>member.own_sources.includes(name))).map(row=>row.dye))].map(dye=>{
    const choices=rows.filter(row=>row.dye===dye),parameters=member.own_sources.filter(name=>choices.some(row=>row.parameters.includes(name)));
    const last=actions.filter((action):action is Extract<NativeSourceAction,{kind:'self'}>=>action.kind==='self'&&action.sample_id===member.sample_id&&choices.some(row=>nativeRowMatches(row,action.selection))).at(-1);
    const explicit=parameters.flatMap(name=>member.overrides?.filter(item=>item.source_name===name).map(item=>item.selection)??[]);
    const selections=explicit.length?explicit:[member.implicit_self_sources!==false?{kind:'control' as const,sample_id:member.sample_id}:null];
    const selected=last?choices.find(row=>nativeRowMatches(row,last.selection)):choices.find(row=>selections.every(selection=>selection&&selection.kind!=='owner_baseline'&&nativeRowMatches(row,selection)));
    return {sample_id:member.sample_id,dye,choices,selected};
  }));
}

export default function NativeSourceDialog({id,config:incomingConfig,scope:incomingScope={kind:'specimen'},workspace,busy,externalError='',onClose,onPreview,onApply}:{id:string;config:SpectralSpecimenConfig;scope?:NativeSourceScope;workspace:Workspace;busy:boolean;externalError?:string;onClose:()=>void;onPreview:(input:NativeSourceDialogRequest)=>Promise<NativeSourceDialogPreview>;onApply:(input:NativeSourceDialogRequest)=>Promise<boolean>}){
  const config=useRef(incomingConfig).current,scope=useRef(incomingScope).current;
  const {t,diagnostic,locale}=useI18n();
  const [page,setPage]=useState<'plot'|'residual'>('plot'),[adding,setAdding]=useState(false);
  // Hiding a focused residual cell can emit blur with no related target.
  // Reference viewing must retain that private text until an explicit edit action.
  const visiblePage=useRef<'plot'|'residual'>('plot');
  const libraryTarget:LiveNativeLibraryTarget=scope.kind==='control'?{specimen_id:id,sample_id:scope.sample_id}:{specimen_id:id};
  const libraryEntry=nativeLibraryEntry(workspace,libraryTarget),libraryText=nativeLibraryEntryText(locale);
  const [preview,setPreview]=useState<NativeSourceDialogPreview|null>(null),[pending,setPending]=useState(false),[cellPending,setCellPending]=useState(false),[working,setWorking]=useState(false),[applying,setApplying]=useState(false),[error,setError]=useState('');
  const [cells,setCells]=useState<string[][]>([]),[family,setFamily]=useState<'height'|'area'>('height'),[textDirty,setTextDirty]=useState(false),[bulkWarnings,setBulkWarnings]=useState<NativeResidualDiagnostic[]>([]),[pendingSource,setPendingSource]=useState<NativeSourceAction|null>(null);
  const live=useRef(false),generation=useRef(0),workLock=useRef(false),applyLock=useRef(false),labels=useRef<string[]>([]);
  const reviewSection=useRef<HTMLElement>(null);
  const feedback=useMatrixCellFeedback(index=>labels.current[index]??String(index));
  const feedbackRef=useRef(feedback);feedbackRef.current=feedback;
  const callbacks=useRef({onPreview,onApply});callbacks.current={onPreview,onApply};
  const controller=useRef<NativeSourceDraft|null>(null);
  const showMatrix=(view:NativeSourceDialogPreview)=>{
    setPreview(view);setCells(view.residual.source_names.map((_,source)=>view.residual.matrix.map(row=>String(row[source]*100))));setTextDirty(false);
    const names=view.residual.visible_source_names;if(!names.some(name=>nativeResidualFamily(name)===family)&&names.some(name=>nativeResidualFamily(name)==='area'))setFamily('area');
  };
  const showRef=useRef(showMatrix);showRef.current=showMatrix;
  if(!controller.current)controller.current=new NativeSourceDraft({id,scope,expected_config:config},input=>callbacks.current.onPreview(input),view=>showRef.current(view),value=>setPending(value),async(view,firstAction,action)=>{
    const failures=view.residual.diagnostics.filter(item=>item.action_index>=firstAction);
    labels.current=[...new Set([...view.residual.source_names,...failures.flatMap(item=>[item.source??'',item.receiver??''])])];
    if(!action)return;
    const count=action.kind==='paste'?action.cells.length:1;
    const result={attempted:count,applied:Math.max(0,count-failures.length),failures:failures.map(item=>({source:labels.current.indexOf(item.source??''),target:labels.current.indexOf(item.receiver??''),percent:action.kind==='cell'?action.coefficient*100:action.kind==='paste'?(action.cells[item.cell_index??0]?.coefficient??0)*100:0,reason:item.message}))};
    if(action.kind==='cell'||action.kind==='paste')await feedbackRef.current.review(Promise.resolve(result));
    else {feedbackRef.current.report({...result,failures:[]});setBulkWarnings(failures);}
  });
  const draft=controller.current;
  const cell=useRef<MatrixCellDraft<NativeSourceDialogPreview>|null>(null);
  if(!cell.current)cell.current=new MatrixCellDraft((view,message)=>{if(message){showRef.current(view);setError(message);}else setError('');},value=>setCellPending(value));
  useEffect(()=>{
    live.current=true;const token=++generation.current;
    void draft.run().catch(cause=>{if(live.current&&token===generation.current)setError(cause instanceof Error?cause.message:String(cause));});
    return()=>{live.current=false;generation.current++;draft.cancel();cell.current!.cancel(false);};
  },[draft]);
  const close=()=>{if(busy||applyLock.current)return;live.current=false;generation.current++;draft.cancel();cell.current!.cancel();feedback.clear();onClose();};
  // Registered after nested acknowledgement and clipboard handlers so Escape
  // acknowledges/closes those prompts without closing the parent draft.
  const registry=config.native_projection?.rebuild?.source_registry;
  const context=nativeSourceContext(config,scope,preview?.context);
  const afProfile=preview?.config.native_projection?.af_profile??config.native_projection?.af_profile;
  const displayedActions=pendingSource?[...draft.actions,pendingSource]:draft.actions;
  const rows=registry?nativeDialogRows(registry,displayedActions):[];
  const name=(sampleId:string)=>workspace.samples.find(sample=>sample.id===sampleId)?.name??sampleId;
  const shownError=error==='nativeSources.failed'&&externalError?externalError:error||externalError;
  const blocked=busy||working||pending||cellPending;
  const run=async(operation:()=>Promise<void>)=>{
    if(busy||workLock.current)return;workLock.current=true;setWorking(true);setError('');const token=generation.current;
    try{await operation();}catch(cause){if(live.current&&token===generation.current)setError(cause instanceof Error?cause.message:String(cause));}
    finally{workLock.current=false;if(live.current&&token===generation.current)setWorking(false);}
  };
  const flush=async(paste=false)=>{const result=await (paste?cell.current!.confirmForPaste():cell.current!.confirm());return result.ok&&live.current;};
  const add=(action:NativeSourceAction)=>void run(async()=>{
    if(action.kind==='main'||action.kind==='self')setPendingSource(action);
    try{if(!await flush())return;feedback.clear();setBulkWarnings([]);await draft.run(action);}
    finally{if(live.current)setPendingSource(null);}
  });
  const perform=(apply:boolean)=>void run(async()=>{
    if(!await flush())return;
    if(!apply){const result=await draft.run(undefined,true);requestAnimationFrame(()=>{if(live.current&&draft.view===result&&draft.reviewedRevision===draft.revision)reviewSection.current?.scrollIntoView({block:'nearest'});});return;}
    if(!draft.canApply){setError('nativeSources.reviewRequired');return;}
    applyLock.current=true;setApplying(true);
    try{if(await callbacks.current.onApply(draft.request())){if(live.current)onClose();}else if(live.current)setError('nativeSources.failed');}
    finally{applyLock.current=false;if(live.current)setApplying(false);}
  });
  const updateCell=(source:number,receiver:number,text:string)=>{
    if(blocked||!preview)return;
    if(!cell.current!.editing){
      const view=preview,sourceName=view.residual.source_names[source],receiverName=view.residual.source_names[receiver];
      if(!cell.current!.begin(view,cells[source][receiver],-100,100,async(baseline,percent)=>{
        const original=baseline.residual.matrix[receiver][source];
        const result=await draft.run({kind:'cell',source:sourceName,receiver:receiverName,coefficient:percent===original*100?original:percent/100});
        if(!result)throw Error('nativeSources.cancelled');return result;
      }))return;
    }
    cell.current!.change(text);draft.invalidateReview();feedback.clear();setBulkWarnings([]);setError('');setTextDirty(true);
    setCells(previous=>previous.map((row,r)=>r===source?row.map((value,c)=>c===receiver?text:value):row));
  };
  const copy=preview?nativeResidualCopy(preview.residual,family):{labels:[],values:[]};
  const clipboard=useMatrixClipboardTools({copy,hintKey:'nativeSources.clipboardHelp',scopeKey:`${id}:${scope.kind}:${scope.kind==='control'?scope.sample_id:''}:${family}:${preview?.residual.visible_source_names.join('|')??''}:${JSON.stringify(draft.actions.filter(action=>action.kind==='main'||action.kind==='self'))}`,
    copyDisabled:blocked||!preview||!copy.labels.length,pasteDisabled:blocked||!preview||!copy.labels.some(source=>copy.labels.some(receiver=>nativeResidualEditable(preview.residual,source,receiver))),
    prepareCopy:async()=>await flush()&&draft.view?nativeResidualCopy(draft.view.residual,family):null,
    preparePaste:()=>flush(true),onPaste:(text,row,column)=>run(async()=>{
      if(!await flush(true)||!draft.view)return;
      const next=nativeResidualPaste(text,draft.view.residual,family,row,column);if(!next.length){setError('nativeSources.pasteSkipped');return;}
      feedback.clear();setBulkWarnings([]);await draft.run({kind:'paste',cells:next});
    })});
  useEffect(()=>{const escape=(event:KeyboardEvent)=>{if(!adding&&event.key==='Escape'&&!event.defaultPrevented){event.preventDefault();event.stopPropagation();close();}};window.addEventListener('keydown',escape,true);return()=>window.removeEventListener('keydown',escape,true);});
  const visible=preview?.residual.visible_source_names.filter(name=>nativeResidualFamily(name)===family).map(name=>preview.residual.source_names.indexOf(name))??[];
  const libraryClean=!textDirty&&!draft.actions.length;
  if(adding)return <NativeAddToLibrary target={libraryTarget} onClose={()=>setAdding(false)} onSaved={()=>{}}/>;
  return <div className="modal-backdrop" onClick={event=>{if(event.target===event.currentTarget)close();}}><section className="modal spectral-specimen-dialog" role="dialog" aria-modal="true" aria-labelledby="native-sources-title" aria-busy={blocked}>
    <header className="modal-heading"><h2 id="native-sources-title">{scope.kind==='control'?t('nativeSources.controlTitle',{sample:name(scope.sample_id)}):t('nativeSources.title')}</h2><div className="modal-heading-actions"><button className="button compact" disabled={busy||applying} onClick={close}>{t('nativeSources.close')}</button></div></header>
    <div className="spectral-specimen-body"><p>{scope.kind==='control'?t(context.kind==='unstained'?'nativeSources.afControlHelp':'nativeSources.controlHelp',{sample:name(scope.sample_id),specimen:config.name}):t('nativeSources.help')}</p>{shownError&&<p className="alert error" role="alert">{diagnostic(t(shownError))}</p>}
      {afProfile&&<NativeAfInventory profile={afProfile} context={context} sampleName={name}/>}
      {context.source_choices_enabled&&rows.length>0&&<fieldset className="specimen-form" disabled={blocked||clipboard.reading||!preview}><legend>{t('nativeSources.main')}</legend><div className="matrix-table-scroll"><table className="specimen-table"><thead><tr><th>{t('nativeSources.dye')}</th><th>{t('nativeSources.source')}</th><th>{t('nativeSources.main')}</th></tr></thead><tbody>{rows.map(row=><tr key={row.key}><th>{row.dye}</th><td>{row.name} · {t(row.selection.kind==='control'?'nativeSources.control':'nativeSources.library')}</td><td><input data-native-source-choice type="checkbox" disabled={!registry||!nativeMainSourceEditable(scope,registry,row.dye)} aria-label={t('nativeSources.mainLabel',{dye:row.dye,source:row.name})} checked={row.selected} onChange={event=>add({kind:'main',selection:row.selection,checked:event.target.checked})}/></td></tr>)}</tbody></table></div>
      <h3>{t('nativeSources.self')}</h3><p className="muted small">{t('nativeSources.selfHelp')}</p>{nativeSelfRows(config,rows,displayedActions).map(item=><label className="form-field" key={`${item.sample_id}:${item.dye}`}>{name(item.sample_id)} · {item.dye}<select data-native-source-choice disabled={scope.kind==='control'&&(item.sample_id!==scope.sample_id||!registry||!nativeMainSourceEditable(scope,registry,item.dye))} aria-label={t('nativeSources.selfLabel',{sample:name(item.sample_id),dye:item.dye})} value={item.selected?.key??''} onChange={event=>{const row=item.choices.find(row=>row.key===event.target.value);if(row)add({kind:'self',sample_id:item.sample_id,selection:row.selection});}}><option value="" disabled>{t('nativeSources.mixed')}</option>{item.choices.map(row=><option key={row.key} value={row.key}>{row.name} · {t(row.selection.kind==='control'?'nativeSources.control':'nativeSources.library')}</option>)}</select></label>)}</fieldset>}
      <div role="tablist" aria-label={libraryText.tabs}>{(['plot','residual'] as const).map(value=><button type="button" role="tab" id={`native-panel-tab-${value}`} aria-controls={`native-panel-${value}`} data-native-reference-navigation={value==='plot'?true:undefined} aria-selected={page===value} key={value} className={`button compact${page===value?' primary':''}`} disabled={blocked} onPointerDown={event=>event.preventDefault()} onClick={()=>{visiblePage.current=value;setPage(value);}}>{value==='plot'?libraryText.plot:libraryText.residual}</button>)}</div>
      <section role="tabpanel" id="native-panel-plot" aria-labelledby="native-panel-tab-plot" hidden={page!=='plot'} data-native-reference-view>
        {page==='plot'&&libraryEntry?.visible&&<><button className="button compact" data-native-library-panel-add="true" disabled={blocked||!libraryEntry.enabled} title={libraryEntry.reason?diagnostic(nativeLibraryEntryReason(libraryEntry.reason,locale)):undefined} onClick={()=>{if(!blocked&&nativeLibraryEntryAllowed(workspace,libraryTarget))setAdding(true);}}>{libraryText.panel}</button>{!libraryClean&&<p className="muted small">{libraryText.clean}</p>}</>}
        {preview?.reference?<NativeReferenceProfile reference={preview.reference} pending={pending||cellPending||working}/>:<p>{t('nativeSources.referenceLoading')}</p>}
      </section>
      <section role="tabpanel" id="native-panel-residual" aria-labelledby="native-panel-tab-residual" hidden={page!=='residual'} aria-label={t('nativeSources.residual')}><h3>{t('nativeSources.residual')}</h3><p className="muted small">{t('nativeSources.residualHelp')}</p>
        {context.kind==='unstained'&&<p role="status">{t(context.owned_sources.length?'nativeSources.afOwnedHelp':'nativeSources.afBackgroundOnly',{names:context.owned_sources.join(', ')})}</p>}
        <div role="tablist" aria-label={t('nativeSources.pulse')}>{(['height','area'] as const).map(value=><button type="button" role="tab" aria-selected={family===value} key={value} className={`button compact${family===value?' primary':''}`} disabled={blocked} onPointerDown={event=>event.preventDefault()} onClick={()=>void run(async()=>{if(await flush())setFamily(value);})}>{t(`nativeSources.${value}`)}</button>)}</div>
        <div className="modal-actions"><button className="button compact" disabled={busy||working||!preview?.residual.can_clear} onPointerDown={event=>event.preventDefault()} onClick={()=>add({kind:'clear',family})}>{t('nativeSources.clear')}</button><button className="button compact" disabled={busy||working||!preview?.residual.can_restore} onPointerDown={event=>event.preventDefault()} onClick={()=>add({kind:'restore',family})}>{t('nativeSources.restore')}</button></div>
        {clipboard.toolbar}
        {preview&&<div className="matrix-table-scroll" {...clipboard.handlers}><table className="matrix-table"><thead><tr><th>{t('signal.matrixCorner')}</th>{visible.map(index=><th key={index}>{preview.residual.source_names[index]}</th>)}</tr></thead><tbody>{visible.map((source,r)=><tr key={source}><th>{preview.residual.source_names[source]}{!preview.residual.editable_sources.includes(preview.residual.source_names[source])&&<div className="muted small">{t('aggregate.readOnly')}</div>}</th>{visible.map((receiver,c)=><td key={receiver} {...clipboard.cell(r,c)}><NumberField type="text" inputMode="decimal" aria-label={t('nativeSources.cell',{source:preview.residual.source_names[source],receiver:preview.residual.source_names[receiver]})} value={cells[source]?.[receiver]??''} disabled={blocked||!nativeResidualEditable(preview.residual,preview.residual.source_names[source],preview.residual.source_names[receiver])} onChange={event=>updateCell(source,receiver,event.target.value)} onBlur={event=>{if(visiblePage.current==='plot')return;if(!(event.relatedTarget instanceof Element&&(event.relatedTarget.hasAttribute('data-native-source-choice')||event.relatedTarget.closest('[data-native-reference-view], [data-native-reference-navigation]'))))void cell.current!.confirm();}} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();void cell.current!.confirm();}}}/><span>%</span></td>)}</tr>)}</tbody></table></div>}
        {!preview&&<p>{t(pending?'nativeSources.loading':'nativeSources.previewNeeded')}</p>}{feedback.warning}{!!bulkWarnings.length&&<div className="alert warning" role="status"><ul>{bulkWarnings.map((item,index)=><li key={index}>{diagnostic(item.message)}</li>)}</ul></div>}
      </section>
      {preview&&<section ref={reviewSection} aria-label={t('nativeSources.review')}><h3>{t('nativeSources.review')}</h3>{!draft.canApply&&!!draft.actions.length&&<p role="status">{t('nativeSources.reviewRequired')}</p>}{preview.config.native_projection?.rebuild?.source_registry&&<ul>{nativeDialogRows(preview.config.native_projection.rebuild.source_registry).filter(row=>row.selected).map(row=><li key={row.key}>{t('nativeSources.selected',{dye:row.dye,source:row.name})}</li>)}</ul>}<p>{t('nativeSources.affected',{names:preview.affected_samples.map(name).join(', ')||'—'})}</p><p>{t('nativeSources.outputs',{names:preview.config.sources.map(source=>source.source_name).join(', ')||'—'})}</p><p>{t('nativeSources.removed',{names:preview.removed_sources.join(', ')||'—'})}</p><p>{t('nativeSources.pending',{names:preview.manual_pending.map(name).join(', ')||'—'})}</p></section>}
    </div><footer className="modal-actions"><button className="button" disabled={busy||applying} onClick={close}>{t('nativeSources.cancel')}</button><button className="button" disabled={busy||working||(!preview&&pending)||!registry} onPointerDown={event=>event.preventDefault()} onClick={()=>perform(false)}>{t('nativeSources.preview')}</button><button className="button primary" disabled={busy||working||!draft.canApply||textDirty} onPointerDown={event=>event.preventDefault()} onClick={()=>perform(true)}>{t(scope.kind==='control'?'nativeSources.controlApply':'nativeSources.apply')}</button></footer>
  </section>{feedback.dialog}{clipboard.dialog}</div>;
}
