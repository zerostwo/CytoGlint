import NumberField from "./NumberField";
import {useEffect,useMemo,useRef,useState} from 'react';
import {X} from 'lucide-react';
import * as bridge from './bridge';
import {useI18n} from './i18n';
import type {Workspace} from './types';
import {MatrixCellDraft} from './matrix-cell-draft';
import {useMatrixCellFeedback} from './MatrixCellFeedback';
import {useMatrixClipboardTools} from './MatrixClipboardTools';
import {MatrixClipboardDraft,matrixClipboardPercent,type MatrixClipboardCopy,type MatrixClipboardGrid} from './matrix-clipboard';
import {compensationInverse} from './ordinary-inverse';
import type {MatrixTab} from './CompensationView';
import { OrdinaryInverse, OrdinarySlider } from './OrdinaryMatrixTools';
import { useUnsavedDraftClose } from './UnsavedDraftClose';
import { aggregateGrid, aggregateSelection, aggregateSliderEnabled, type AggregateCell } from './ordinary-aggregate-cell';
import './styles/OrdinaryAggregate.css';
import {aggregatePercent,aggregateNumericStart,resolveAggregateEdits,OrdinaryAggregateDraft,type AggregateNumericEdit,type AggregateNumericState,type OrdinaryAggregateOpening,type OrdinaryAggregatePreview,type OrdinaryAggregateRequest} from './ordinary-aggregate-draft';

export default function OrdinaryAggregate({workspace,specimenId,initialTab='spillover',busy,backendError='',onClose,onApply,onPreview}:{workspace:Workspace;specimenId:string;initialTab?:MatrixTab;busy:boolean;backendError?:string;onClose:()=>void;onApply:(r:OrdinaryAggregateRequest)=>Promise<boolean>;onPreview:(value:OrdinaryAggregatePreview|null)=>void}){
 const {t,diagnostic,locale}=useI18n();
 const zh=locale==='zh-CN';
 const [opening,setOpening]=useState<OrdinaryAggregateOpening|null>(null),[value,setValue]=useState<AggregateNumericState|null>(null);
 const [tab,setTab]=useState<MatrixTab>(initialTab);
 const inverse=useMemo(()=>tab==='inverse'&&value?compensationInverse(value.model.matrix):null,[tab,value]);
 const [auto,setAuto]=useState(false),[link,setLink]=useState(false),[restoring,setRestoring]=useState(false),[enabled,setEnabled]=useState(false);
 const [pending,setPending]=useState(false),[applying,setApplying]=useState(false),[cellPending,setCellPending]=useState(false),[actionPending,setActionPending]=useState(false);
 const [error,setError]=useState(''),[preview,setPreview]=useState<OrdinaryAggregatePreview|null>(null),[view,setView]=useState<'parameters'|'detectors'>('detectors');
 const [clipboardPending,setClipboardPending]=useState(false),[clipboardEpoch,setClipboardEpoch]=useState(0);
 const [selection, select] = useState<string | null>(null);
 const [previewDue, setPreviewDue] = useState(false);
 const [edit,setEdit]=useState<{key:string;text:string}|null>(null);
 const alive=useRef(true),applyLock=useRef(false),actionLock=useRef(false),current=useRef<AggregateNumericState|null>(null),callback=useRef(onPreview);callback.current=onPreview;
 const feedback=useMatrixCellFeedback(index=>opening?.model.parameters[index]??String(index));
 const draft=useRef<OrdinaryAggregateDraft|null>(null);
 if(!draft.current)draft.current=new OrdinaryAggregateDraft(bridge.previewOrdinaryAggregateDraft,v=>{if(alive.current){setPreview(v);callback.current(v);}},message=>{if(alive.current)setError(message);},v=>{if(alive.current)setPending(v);});
 const install=(next:AggregateNumericState)=>{current.current=next;setValue(next);setEdit(null);};
 const cell=useRef<MatrixCellDraft<AggregateNumericState>|null>(null);
 if(!cell.current)cell.current=new MatrixCellDraft((next,cause)=>{if(!alive.current)return;install(next);setError(cause??'');if(!cause)setRestoring(false);},v=>{if(alive.current)setCellPending(v);});
 const clipboard=useRef<MatrixClipboardDraft<AggregateNumericState>|null>(null);
 if(!clipboard.current)clipboard.current=new MatrixClipboardDraft(next=>{if(!alive.current)return;cell.current!.cancel();install(next);setRestoring(false);setError('');},v=>{if(alive.current)setClipboardPending(v);},message=>{if(alive.current)setError(message);});
 const resetClipboard=()=>{clipboard.current!.clear();setClipboardEpoch(v=>v+1);};
 useEffect(()=>{
  alive.current=true;let cancelled=false;
  void bridge.openOrdinaryAggregateDraft(specimenId).then(v=>{if(cancelled)return;setOpening(v);install(aggregateNumericStart(v.model));setAuto(v.auto_calculate);setLink(v.link);draft.current!.open(v);}).catch(cause=>{if(!cancelled)setError(String(cause));});
  return()=>{cancelled=true;alive.current=false;clipboard.current!.clear(false);cell.current!.cancel(false);draft.current!.cancel();callback.current(null);};
 },[specimenId]);
 const change=useMemo(()=>value?{model:value.model,numeric:value.numeric,auto_calculate:auto,link,restore:restoring}:null,[value,auto,link,restoring]);
 useEffect(() => {
   draft.current!.invalidate();
   const due = enabled && !!change && !edit && !cellPending && !clipboardPending &&
     !actionPending && !applying && !cell.current!.rejected;
   setPreviewDue(due);
   if (!due || !change) return;
   const timer = setTimeout(() => { setPreviewDue(false); draft.current!.update(change); }, 150);
   return () => clearTimeout(timer);
 }, [change,enabled,edit,cellPending,clipboardPending,actionPending,applying]);
 const actionLocked=busy||applying||actionPending||!opening;
 const locked=actionLocked||cellPending||clipboardPending;
 const layout=opening?.detector_layout??null,parameters=opening?.model.parameters??[];
 const detectors=layout?.detectors??[];
 const collapsed=view==='detectors'&&!!layout&&detectors.length>0;
 const grid = useMemo(() => opening && value ? aggregateGrid(opening, value.model, collapsed) : null,
   [opening, value, collapsed]);
 const selected = grid && aggregateSelection(grid.rows, selection);
 const begin=(source:number,target:number,key:string,text:string,scope:AggregateNumericEdit['scope'])=>{
  if(locked||auto||!opening||!current.current)return false;
  clipboard.current!.clear();feedback.clear();draft.current!.invalidate();
  const started=cell.current!.begin(current.current,text,0,800,async(state,percent)=>{
   const result=await feedback.review(resolveAggregateEdits(opening,state,[{source:parameters[source],target:parameters[target],percent,scope}],bridge.resolveOrdinaryAggregateNumeric));
   return result.next;
  });
  if(started){setEdit({key,text});setError('');}return started;
 };
 // Focus selects a direction without opening a numeric transaction. Even
 // confirming an unchanged fallback value can otherwise change other pulses.
 const input = (item: AggregateCell, row: number, column: number) => {
   const {key, source, target, scope, editable} = item;
   const display = aggregatePercent(item.ratio);
   const label = scope === "detector"
     ? t("signal.detectorCellPercent", {source: grid!.labels[row], target: grid!.labels[column]})
     : t("ordinaryAggregate.cell", {source: parameters[row], receiver: parameters[column]});
   return <td key={key} {...clipboardTools.cell(row,column)}
     data-spillover-active={(!auto && selected?.key === key) || undefined}
     tabIndex={auto ? 0 : -1}
     onFocus={() => select(key)}>
     <NumberField aria-label={label} inputMode="decimal" readOnly={!editable} disabled={locked || auto}
       value={edit?.key === key ? edit.text : display}
       onChange={event => {
         if (!editable || locked || auto) return;
         const text = event.target.value;
         if (text === display) { cell.current!.cancel(); setEdit(null); return; }
         if (!cell.current!.editing && !begin(source,target,key,display,scope)) return;
         cell.current!.change(text);
         setEdit({key,text});
         draft.current!.invalidate();
       }}
       onBlur={() => {if (edit?.key === key) void cell.current!.confirm();}}
       onKeyDown={event => {
         if (event.key === 'Enter' && edit?.key === key) {
           event.preventDefault();
           void cell.current!.confirm();
         }
       }}/>
   </td>;
 };
 const commitSlider = (percent: number) => {
   if (!selected || !aggregateSliderEnabled(selected) || locked || auto || clipboardTools.reading ||
       cell.current!.active || cell.current!.editing || clipboard.current!.active ||
       !Number.isFinite(percent) || percent < 0 || percent > 800) return;
   const {source,target,key,scope} = selected;
   if (!begin(source,target,key,String(percent),scope)) return;
   void cell.current!.confirm();
 };
 const perform=async(action:(state:AggregateNumericState)=>Promise<void>|void)=>{
  if(busy||applying||actionLock.current||!opening)return;actionLock.current=true;setActionPending(true);
  try{const pasted=await clipboard.current!.wait();if(!pasted.ok||!alive.current)return;const confirmed=await cell.current!.confirm();if(!alive.current||!confirmed.ok)return;const state=current.current;if(state)await action(state);}catch(cause){if(alive.current)setError(cause instanceof Error?cause.message:String(cause));}finally{actionLock.current=false;if(alive.current)setActionPending(false);}
 };
 const restore=()=>{if(!opening)return;resetClipboard();cell.current!.cancel();feedback.clear();draft.current!.invalidate();install(aggregateNumericStart(opening.model));setAuto(opening.auto_calculate);setLink(opening.link);setRestoring(true);setError('');};
 const clear=()=>{resetClipboard();cell.current!.cancel();feedback.clear();setEdit(null);void perform(async()=>{
  if(!opening)return;feedback.clear();
  const numeric={base:'cleared' as const,edits:[]};
  const result=await bridge.resolveOrdinaryAggregateNumeric({specimen_id:opening.specimen_id,base:opening.base,numeric});
  if(!alive.current)return;cell.current!.cancel();install({...result,numeric});setAuto(auto&&!!opening.automatic_model&&result.model.matrix.every((row,r)=>row.every((coefficient,c)=>coefficient.toFixed(6)===opening.automatic_model!.matrix[r][c].toFixed(6))));setRestoring(false);setError(''); });};
 const close=()=>{clipboard.current!.clear();cell.current!.cancel();feedback.clear();draft.current!.cancel();onClose();};
 const submit = async () => {
   if (busy || actionLock.current || !opening || applyLock.current) return false;
   applyLock.current = true;
   setApplying(true);
   try {
     const pasted = await clipboard.current!.wait();
     if (!pasted.ok || !alive.current) return false;
     const confirmed = await cell.current!.confirm();
     const state = current.current;
     if (!confirmed.ok || !alive.current || !state) return false;
     const request = await draft.current!.finalRequest({
       model: state.model, numeric: state.numeric, auto_calculate: auto, link,
       restore: restoring && state.numeric.edits.length === 0,
     });
     return !!request && alive.current && await onApply(request);
   } catch (cause) {
     if (alive.current) setError(cause instanceof Error ? cause.message : String(cause));
     return false;
   } finally {
     applyLock.current = false;
     if (alive.current) setApplying(false);
   }
 };
 const clipboardGrid:MatrixClipboardGrid=collapsed?{kind:'detector',ids:detectors.map(d=>d.id)}:{kind:'parameter',indices:parameters.map((_,i)=>i)};
 const copyValues=(state:AggregateNumericState|null):MatrixClipboardCopy=>{
   const data = opening && state && state !== value ? aggregateGrid(opening,state.model,collapsed) : grid;
   return {labels:data?.labels ?? [], values:data?.rows.map(row=>row.map(c=>matrixClipboardPercent(c.ratio))) ?? []};
 };
 const pasteMatrix=async(text:string,row:number,column:number)=>{
  if(actionLocked||auto||!opening||clipboard.current!.active)return;
  // Consume untouched focus before pending state disables the input and blurs it.
  const confirmation=cell.current!.confirmForPaste(),grid=structuredClone(clipboardGrid);setEdit(null);setError('');draft.current!.invalidate();
  await clipboard.current!.run(async isCurrent=>{
   const confirmed=await confirmation;if(!confirmed.ok||!isCurrent()||!alive.current||!current.current)return null;
   feedback.clear();
   const result=await feedback.review(resolveAggregateEdits(opening,current.current,[{paste:{grid,row,column,text}}],bridge.resolveOrdinaryAggregateNumeric));
   return isCurrent()?result.next:null;
  });
 };
 const clipboardTools=useMatrixClipboardTools({copy:copyValues(value),prepareCopy:async()=>{
  const pasted=await clipboard.current!.wait();if(!pasted.ok)return null;
  const confirmed=await cell.current!.confirmForPaste();if(!confirmed.ok||!alive.current)return null;
  setEdit(null);return copyValues(current.current);
 },preparePaste:async()=>{const confirmed=await cell.current!.confirmForPaste();if(!alive.current)return false;setEdit(null);return confirmed.ok;},onPaste:pasteMatrix,copyDisabled:actionLocked,pasteDisabled:actionLocked||auto||clipboardPending,scopeKey:JSON.stringify({specimenId,grid:clipboardGrid,epoch:clipboardEpoch})});
 const group=workspace.ordinary_specimens?.find(g=>g.id===specimenId),node=workspace.experiment_hierarchy?.nodes.find(n=>n.id===group?.config.node_id);
 const updating = enabled && (pending || previewDue || cellPending || clipboardPending || clipboardTools.reading);
 const frozen = !enabled || !!edit || !!error;
 const closeGuard = useUnsavedDraftClose({
   dirty: !!opening && (!!edit || !!value?.numeric.edits.length || value?.numeric.base !== "opening" ||
     auto !== opening.auto_calculate || link !== opening.link || !!preview?.affected_sample_ids.length),
   blocked: busy || applying || actionPending || cellPending || clipboardPending || clipboardTools.reading,
   onClose: close, onApply: submit, error: error || backendError,
 });
 return <div className={`modal-backdrop ${preview?'main-compensation-preview-backdrop':''}`}
   onClick={event=>{if(event.target===event.currentTarget) closeGuard.requestClose(event.currentTarget);}}>
 <section className={`modal compensation-modal ordinary-aggregate-editor ${preview?'main-compensation-preview-dock':''}`}
   role="dialog" aria-modal="true" aria-labelledby="ordinary-aggregate-title">
 <header className="modal-heading"><div><h2 id="ordinary-aggregate-title">{t('ordinaryAggregate.title')}</h2><p title={node?.name??specimenId}>{node?.name??specimenId}</p></div><div className="modal-heading-actions"><button className="icon-button" aria-label={t('signal.closeCompensation')} disabled={busy||applying||actionPending||cellPending||clipboardPending} onPointerDown={event=>event.preventDefault()} onClick={event=>closeGuard.requestClose(event.currentTarget)}><X size={18}/></button></div></header>
 <div className="spectral-specimen-body">
 <div className="aggregate-options">
 <div className="main-compensation-preview-controls">
   <label><input type="checkbox" checked={enabled} disabled={actionLocked} onChange={e=>setEnabled(e.target.checked)}/>{t('ordinaryAggregate.preview')}</label>
   {updating && <span role="status">{t('ordinaryAggregate.pending')}</span>}
   {preview && !updating && (frozen
     ? <span className="muted small" role="status">{t('signal.mainPreviewFrozen')}</span>
     : <span role="status">{t('ordinaryAggregate.affected',{count:preview.affected_sample_ids.length})}</span>)}
 </div>
 {tab==="spillover"&& <div className="specimen-actions"><label><input type="checkbox" checked={auto} disabled={actionLocked||(!auto&&!opening?.automatic_model)} onChange={e=>{const checked=e.target.checked;void perform(()=>{draft.current!.invalidate();setRestoring(false);setAuto(checked);resetClipboard();feedback.clear();cell.current!.cancel();if(checked&&opening?.automatic_model)install(aggregateNumericStart(opening.automatic_model,'automatic'));});}}/>{t('ordinaryAggregate.auto')}</label><label><input type="checkbox" checked={link} disabled={actionLocked||(!link&&!opening?.can_enable)} onChange={e=>{const checked=e.target.checked;void perform(()=>{draft.current!.invalidate();setRestoring(false);setLink(checked);});}}/>{node?.parent_id ? (zh?"链接本组样本":"Link group samples") : (zh?"链接本实验样本":"Link experiment samples")}</label></div>}
 </div>
 <div className="ordinary-matrix-tabs" role="group" aria-label={zh?'矩阵类型':'Matrix type'}>
   <button className="button compact" aria-pressed={tab==='spillover'} disabled={locked||clipboardTools.reading}
     onClick={()=>setTab('spillover')}>{zh?'溢出矩阵':'Spillover matrix'}</button>
   <button className="button compact" aria-pressed={tab==='inverse'} disabled={locked||clipboardTools.reading}
     onPointerDown={e=>e.preventDefault()} onClick={()=>void perform(()=>setTab('inverse'))}>
     {zh?'补偿矩阵（逆矩阵）':'Compensation matrix (inverse)'}
   </button>
 </div>
 {tab==='inverse' ? inverse && <OrdinaryInverse result={inverse} labels={parameters}/> : <>

 {opening&&!opening.automatic_model&&<p className="alert warning">{t('ordinaryAggregate.noAuto')}</p>}
 <div className="aggregate-tools"><label>{t('signal.matrixView')} <select aria-label={t('signal.matrixView')} value={collapsed?'detectors':'parameters'} disabled={actionLocked} onChange={e=>{const next=e.target.value as 'parameters'|'detectors';void perform(()=>{select(null);setView(next);});}}><option value="detectors" disabled={!layout||!detectors.length}>{t('signal.detectors')}</option><option value="parameters">{t('signal.parameters')}</option></select></label>
 {clipboardTools.toolbar}</div>
 {opening && !layout && <p className="muted small">{t('signal.detectorFallback')}</p>}
 {grid && <div className="matrix-table-scroll" {...clipboardTools.handlers}>
   <table className="matrix-table">
     <caption>{t('signal.matrixCaption')}</caption>
     <thead><tr><th>{t('signal.matrixCorner')}</th>{grid.labels.map((name,i)=><th key={i} scope="col">{name}</th>)}</tr></thead>
     <tbody>{grid.rows.map((row,i)=><tr key={i}><th scope="row">{grid.labels[i]}</th>
       {row.map((item,j)=>input(item,i,j))}
     </tr>)}</tbody>
   </table>
 </div>}
 {selected ? <OrdinarySlider key={selected.key} pair={selected.label} value={selected.ratio*100}
   disabled={locked || auto || !!edit || clipboardTools.reading || !aggregateSliderEnabled(selected)}
   preview={enabled&&preview&&opening&&value&&!pending&&!previewDue&&!error ? {
     resolve:async(percent,isCurrent)=>{
       const resolved=await resolveAggregateEdits(opening,value,[{source:parameters[selected.source],
         target:parameters[selected.target],percent,scope:selected.scope}],bridge.resolveOrdinaryAggregateNumeric);
       if(!isCurrent()||resolved.failures.length)return;
       const {model,numeric}=resolved.next;
       const request=draft.current!.request({model,numeric,auto_calculate:auto,link,restore:false});
       if(!request)return;
       const frame=await bridge.previewOrdinaryAggregateDraft(request);
       return ()=>callback.current(frame);
     },
     restore:()=>{if(alive.current)callback.current(preview);}
   }:undefined}
   commit={commitSlider}/> : grid && <div className="aggregate-readonly" role="status">
     {zh ? "只读 · 请选择可编辑的溢出系数" : "Read-only · Select an editable spillover coefficient"}
   </div>}
 </>}
 {link && opening && !opening.link && <p className="aggregate-note" role="status">
   {zh ? "新增链接在应用后生效，预览不包含新链接的样本。" : "New links take effect on Apply. Preview excludes newly linked samples."}
 </p>}
 {feedback.warning}
 {(error||backendError)&&<p className="inline-error" role="alert">{diagnostic(t(error||backendError))}</p>}
 {tab==="spillover"&&<>
 <div className="specimen-actions">
   <button className="button" disabled={actionLocked} title={t('ordinaryAggregate.restore')} aria-label={t('ordinaryAggregate.restore')} onClick={restore}>{zh?"恢复":"Restore"}</button>
   <button className="button" disabled={actionLocked||auto} title={t('ordinaryAggregate.clear')} aria-label={t('ordinaryAggregate.clear')} onClick={clear}>{zh?"清空":"Clear"}</button>
 </div>
 <details className="ordinary-matrix-help">
   <summary>{zh ? "编辑与联动说明" : "Editing and links"}</summary>
   <p>{t('ordinaryAggregate.help')}</p><p>{t('ordinaryAggregate.numericHelp')}</p><p>{t('signal.clipboardHint')}</p>
 </details></>}
 </div>
 <footer className="modal-footer">
   <button className="button" disabled={applying} onClick={close}>{t('signal.cancel')}</button>
   {tab==="spillover"&&<button className="button primary" disabled={busy||applying||actionPending||clipboardTools.reading||!value}
     title={t('ordinaryAggregate.apply')} aria-label={t('ordinaryAggregate.apply')} onClick={async()=>{if(await submit() && alive.current)close();}}>{zh?"应用":"Apply"}</button>}
 </footer>
 </section>
 {closeGuard.confirmation}{feedback.dialog}{clipboardTools.dialog}
 </div>;
}
