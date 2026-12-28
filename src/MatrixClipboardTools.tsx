import {useEffect,useRef,useState,type ClipboardEvent,type FocusEvent,type PointerEvent} from 'react';
import {useI18n} from './i18n';
import {readMatrixClipboardAt,matrixClipboardTSV,type MatrixClipboardCopy,type MatrixClipboardRange} from './matrix-clipboard';

/** Browser clipboard transport and positional selection are separate from scientific replay. */
export function useMatrixClipboardTools(options:{copy:MatrixClipboardCopy;prepareCopy:()=>Promise<MatrixClipboardCopy|null>;preparePaste?:()=>Promise<boolean>;onPaste:(text:string,row:number,column:number)=>Promise<unknown>;copyDisabled:boolean;pasteDisabled:boolean;scopeKey:string;hintKey?:string}){
 const {t,diagnostic}=useI18n(),latest=useRef(options);latest.current=options;
 const [range,setRange]=useState<MatrixClipboardRange|null>(null),focused=useRef({row:0,column:0}),anchor=useRef({row:0,column:0});
 const [fallback,setFallback]=useState<'copy'|'paste'|null>(null),[text,setText]=useState(''),[error,setError]=useState(''),[reading,setReading]=useState(false);
 const dialog=useRef<HTMLDialogElement>(null),textarea=useRef<HTMLTextAreaElement>(null),mounted=useRef(false),generation=useRef(0),fallbackOpen=useRef(false),fallbackTarget=useRef({row:0,column:0});
 fallbackOpen.current=fallback!==null;
 useEffect(()=>{mounted.current=true;const escape=(event:KeyboardEvent)=>{if(event.key!=='Escape'||!fallbackOpen.current)return;event.preventDefault();event.stopPropagation();event.stopImmediatePropagation();setFallback(null);};window.addEventListener('keydown',escape,true);return()=>{mounted.current=false;generation.current++;window.removeEventListener('keydown',escape,true);};},[]);
 useEffect(()=>{focused.current={row:0,column:0};anchor.current={row:0,column:0};setRange(null);generation.current++;setReading(false);setFallback(null);setError('');},[options.scopeKey]);
 useEffect(()=>{if(!fallback||!dialog.current)return;const element=dialog.current;element.showModal();textarea.current?.focus();if(fallback==='copy')textarea.current?.select();return()=>{if(element.open)element.close();};},[fallback]);
 const copy=async()=>{if(latest.current.copyDisabled||reading)return;const current=generation.current;setError('');try{const data=await latest.current.prepareCopy();if(!data||!mounted.current||generation.current!==current)return;const value=matrixClipboardTSV(data,range??undefined);try{if(!navigator.clipboard?.writeText)throw Error();await navigator.clipboard.writeText(value);}catch{if(mounted.current&&generation.current===current){setText(value);setFallback('copy');}}}catch(cause){if(mounted.current&&generation.current===current)setError(cause instanceof Error?cause.message:String(cause));}};
 const paste=async()=>{
  if(latest.current.pasteDisabled||reading)return;
  const generationAtStart=++generation.current,current=()=>mounted.current&&generation.current===generationAtStart,target={...focused.current};
  setError('');setReading(true);
  try{
   const prepared=latest.current.preparePaste?.();
   if(prepared&&(!await prepared||!current()))return;
   let value;
   try{value=await readMatrixClipboardAt(()=>{if(!navigator.clipboard?.readText)throw Error();return navigator.clipboard.readText();},target,current);}
   catch{if(current()){fallbackTarget.current=target;setText('');setFallback('paste');}return;}
   if(value&&current())await latest.current.onPaste(value.text,value.row,value.column);
  }catch(cause){if(current())setError(cause instanceof Error?cause.message:String(cause));}
  finally{if(current())setReading(false);}
 };
 const coordinate=(target:EventTarget|null)=>{const cell=target instanceof Element?target.closest<HTMLElement>('[data-matrix-row][data-matrix-column]'):null;return cell?{row:Number(cell.dataset.matrixRow),column:Number(cell.dataset.matrixColumn)}:null;};
 const handlers={onFocusCapture:(event:FocusEvent<HTMLElement>)=>{const value=coordinate(event.target);if(value)focused.current=value;},onPointerDownCapture:(event:PointerEvent<HTMLElement>)=>{const value=coordinate(event.target);if(!value)return;focused.current=value;if(event.shiftKey){event.preventDefault();setRange({...anchor.current,endRow:value.row,endColumn:value.column});}else{anchor.current=value;setRange(null);}},onPaste:(event:ClipboardEvent<HTMLElement>)=>{if(latest.current.pasteDisabled)return;event.preventDefault();event.stopPropagation();generation.current++;setReading(false);setFallback(null);setError('');const value=coordinate(event.target)??focused.current;void latest.current.onPaste(event.clipboardData.getData('text/plain'),value.row,value.column);},onCopy:(event:ClipboardEvent<HTMLElement>)=>{if(latest.current.copyDisabled)return;try{event.clipboardData.setData('text/plain',matrixClipboardTSV(latest.current.copy,range??undefined));event.preventDefault();event.stopPropagation();}catch(cause){setError(cause instanceof Error?cause.message:String(cause));}}};
 const cell=(row:number,column:number)=>({'data-matrix-row':row,'data-matrix-column':column,tabIndex:0,...(range&&row>=Math.min(range.row,range.endRow)&&row<=Math.max(range.row,range.endRow)&&column>=Math.min(range.column,range.endColumn)&&column<=Math.max(range.column,range.endColumn)?{style:{outline:'2px solid var(--accent, #278b8b)',outlineOffset:'-2px'}}:{})});
 return {handlers,cell,reading,copy,toolbar:<div className="matrix-clipboard-tools"><button className="button compact" disabled={options.copyDisabled||reading} onPointerDown={event=>event.preventDefault()} onClick={()=>void copy()}>{t('signal.copyMatrix')}</button>{' '}<button className="button compact" disabled={options.pasteDisabled||reading} onPointerDown={event=>event.preventDefault()} onClick={()=>void paste()}>{t('signal.pasteMatrix')}</button><p className="muted small">{t(options.hintKey??'signal.clipboardHint')}</p>{error&&<p className="inline-error" role="alert">{diagnostic(t(error))}</p>}</div>,dialog:fallback?<dialog ref={dialog} data-matrix-clipboard className="unsaved-draft-close" onCancel={event=>{event.preventDefault();setFallback(null);}}><h2>{t(fallback==='paste'?'signal.pasteMatrix':'signal.copyMatrix')}</h2><p>{t('signal.clipboardFallback')}</p><textarea ref={textarea} aria-label={t('signal.clipboardText')} rows={8} style={{width:'100%'}} value={text} onChange={event=>setText(event.target.value)} spellCheck={false}/><footer>{fallback==='paste'&&<button className="button primary" disabled={options.pasteDisabled} onClick={()=>{const value=text;setFallback(null);void latest.current.onPaste(value,fallbackTarget.current.row,fallbackTarget.current.column);}}>{t('signal.pasteMatrix')}</button>}<button className="button" onClick={()=>setFallback(null)}>{t('signal.clipboardClose')}</button></footer></dialog>:null};
}
