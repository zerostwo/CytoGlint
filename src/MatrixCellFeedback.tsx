import { formatNumber } from "./display-number";
import {useEffect,useId,useRef,useState} from 'react';
import {useI18n} from './i18n';
import {MatrixCellAcknowledgement,type MatrixCellSequence} from './matrix-cell-sequence';

export function MatrixCellFailureDetails({result,label}:{result:MatrixCellSequence;label:(index:number)=>string}){
 const {t,diagnostic}=useI18n();
 return <><p>{t('signal.cellSequenceSummary',{applied:result.applied,attempted:result.attempted})}</p><p>{t('signal.cellSequenceRetained')}</p><ul>{result.failures.map((failure,index)=><li key={index}>{label(failure.source)} → {label(failure.target)} ({formatNumber(failure.percent)}%): {diagnostic(t(failure.reason))}</li>)}</ul></>;
}
export function MatrixCellFailureDialog({result,label,onAcknowledge}:{result:MatrixCellSequence|null;label:(index:number)=>string;onAcknowledge:()=>void}){
 const {t}=useI18n(),id=useId(),dialog=useRef<HTMLDialogElement>(null),button=useRef<HTMLButtonElement>(null);
 useEffect(()=>{if(!result||!dialog.current)return;const element=dialog.current;element.showModal();button.current?.focus();return()=>{if(element.open)element.close();};},[!!result]);
 if(!result)return null;
 return <dialog ref={dialog} data-matrix-failures className="unsaved-draft-close" aria-labelledby={id} onCancel={event=>{event.preventDefault();onAcknowledge();}}>
  <header><h2 id={id}>{t('signal.cellSequenceTitle')}</h2></header>
  <MatrixCellFailureDetails result={result} label={label}/><p>{t('signal.cellSequenceAcknowledge')}</p>
  <footer><button ref={button} className="button primary" onClick={onAcknowledge}>{t('signal.cellSequenceOK')}</button></footer>
 </dialog>;
}
export function useMatrixCellFeedback(label:(index:number)=>string){
 const [result,setResult]=useState<MatrixCellSequence|null>(null),[open,setOpen]=useState(false);
 const controller=useRef<MatrixCellAcknowledgement|null>(null);
 if(!controller.current)controller.current=new MatrixCellAcknowledgement((result,open)=>{setResult(result);setOpen(open);});
 // This hook is called before either editor's frame-close hook. Its capture
 // listener consumes acknowledgement Escape before the underlying close guard;
 // App's global listener runs in the bubble phase.
 useEffect(()=>{
  const escape=(event:KeyboardEvent)=>{if(event.key!=='Escape'||!controller.current!.pending)return;event.preventDefault();event.stopPropagation();event.stopImmediatePropagation();controller.current!.acknowledge();};
  window.addEventListener('keydown',escape,true);
  return()=>{window.removeEventListener('keydown',escape,true);controller.current!.clear(false);};
 },[]);
 return {clear:()=>controller.current!.clear(),report:(result:MatrixCellSequence)=>controller.current!.report(result),review:<T extends MatrixCellSequence>(request:Promise<T>)=>controller.current!.review(request),
  warning:result&&!open?<div className="alert warning" role="status"><MatrixCellFailureDetails result={result} label={label}/></div>:null,
  dialog:<MatrixCellFailureDialog result={open?result:null} label={label} onAcknowledge={()=>controller.current!.acknowledge()}/>};
}
