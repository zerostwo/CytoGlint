import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { History } from 'lucide-react';
import { previewBiVariateDraft } from './bridge';
import type { BiVariatePreview, BiVariatePreviewRequest } from './bivariate-compensation';
import { previewWindow, windowChoice, windowEvents, type WindowDraft, type WindowChoice } from './bivariate-window';
import { useI18n } from './i18n';
import { EventWindowDialog, EventWindowRow } from './EventWindowDialog';
import './styles/BiVariateEventWindow.css';

interface Options {
  request:BiVariatePreviewRequest|null;
  result:BiVariatePreview|null;
  names:Record<number,string>;
  overlay:boolean;
  live:boolean;
  maxEvents:number;
  percent:number|null;
  commit:(choice:WindowChoice)=>void;
}

type Trial = {key:string;data?:BiVariatePreview;raw?:BiVariatePreview;error?:string};

export function useBiVariateEventWindow({request,result,names,overlay,live,maxEvents,percent,commit}:Options) {
  const {locale,diagnostic}=useI18n();
  const zh=locale==='zh-CN';
  const title=zh?'显示最近事件':'Display last events';
  const [draft,setDraft]=useState<WindowDraft|null>(null);
  const [preview,setPreview]=useState(true);
  const [trial,setTrial]=useState<Trial|null>(null);
  const available=!!request&&!!result;
  const opened=available&&!!draft;
  const choice=draft&&windowChoice(draft);
  const total=result?.population_total??0;
  const events=choice?windowEvents(total,choice):null;
  const key=opened&&preview&&events!==null&&events!==result.preview_events
    ? JSON.stringify([request,events,overlay]) : '';
  const shown=key&&trial?.key===key?trial:null;
  const loading=!!key&&!shown;
  const close=()=>{setDraft(null);setTrial(null);};
  const apply=()=>{
    if (!choice||!available||loading||shown?.error) return;
    commit(choice);
    close();
  };

  useEffect(()=>{if (!available&&draft) close();},[available,draft]);

  // These data are display-only. Keep the grid's accepted preview and the user's
  // selected viewports intact so cancel can restore them without a second query.
  useEffect(()=>{
    if (!key||!request||!result||events===null) return;
    let active=true;
    const timer=setTimeout(()=>{
      previewWindow(request,result,names,events,overlay,previewBiVariateDraft,()=>active)
        .then(value=>{if (active&&value) setTrial({key,...value});})
        .catch(cause=>{if(active) setTrial({key,error:cause instanceof Error?cause.message:String(cause)});});
    },100);
    return ()=>{active=false;clearTimeout(timer);};
  },[key,result]);

  const button=<>
    <button type="button" className="button compact bi-window-open" title={title}
      aria-label={title} aria-haspopup="dialog" disabled={!available}
      onClick={()=>{
        setPreview(true);
        setDraft({unit:percent===null?'count':'percent',count:String(maxEvents),percent:String(percent??100)});
      }}><History size={13}/>{zh?'显示最近':'Display last'}</button>
    {opened&&createPortal(<EventWindowDialog zh={zh} title={title} close={close}
      live={preview} setLive={setPreview} apply={apply} disabled={!choice||loading||!!shown?.error}>
        {(['count','percent'] as const).map(unit=><EventWindowRow key={unit} unit={unit} zh={zh}
          matrix selected={draft.unit===unit} value={draft[unit]} invalid={!choice}
          set={value=>setDraft({...draft,unit,[unit]:value})}/>)}
        <output aria-live="polite" aria-busy={loading} data-invalid={!choice||undefined}>
          {events!==null
            ? events.toLocaleString(locale)+' / '+total.toLocaleString(locale)+(loading?' …':'')
            : draft.unit==='count'
              ? (zh?'请输入非负整数，最多 100,000,000':'Enter an integer from 0 to 100,000,000')
              : (zh?'请输入 0.01–100，最多两位小数':'Enter 0.01–100 with up to two decimals')}
        </output>
        {shown?.error&&<span role="alert">{diagnostic(shown.error)}</span>}
        {!live&&<small>{zh?'仅预览当前图。确定后点击“更新预览”生效。':'Preview uses the displayed grid. Click Update preview after OK.'}</small>}
    </EventWindowDialog>,document.body)}
  </>;
  return {button,trial:shown?.data,raw:shown?.raw};
}
