import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ListChecks, Search } from 'lucide-react';
import type { BiVariateAxis } from './bivariate-compensation';
import { filterParameters, toggleParameters } from './bivariate-grid';
import { useI18n } from './i18n';

type Props = {
  axes:BiVariateAxis[];
  selected:number[];
  anchor?:number;
  disabled:boolean;
  commit:(indices:number[])=>void;
};

// Do not request a new preview until OK. A filter only changes the rows
// touched by Select All; other pulse families and hidden channels survive.
export default function BiVariateParameters({axes,selected,anchor,disabled,commit}:Props) {
  const {locale,t}=useI18n();
  const zh=locale==='zh-CN';
  const [draft,setDraft]=useState<number[]|null>(null);
  const [query,setQuery]=useState('');
  const button=useRef<HTMLButtonElement>(null);
  const dialog=useRef<HTMLDialogElement>(null);
  const opened=draft!==null;
  const shown=filterParameters(axes,query);
  const included=new Set(draft??selected);
  const total=axes.filter(a=>included.has(a.index)).length;
  const checked=shown.filter(a=>included.has(a.index)).length;
  const apply=()=>{
    if(draft&&!disabled){
      if(axes.some(a=>included.has(a.index)!==selected.includes(a.index)))commit(draft);
      setDraft(null);
    }
  };
  useLayoutEffect(()=>{
    if(!opened)return;
    const node=dialog.current!;
    const trigger=button.current!;
    node.showModal();
    const position=()=>{
      const rect=trigger.getBoundingClientRect();
      const height=node.offsetHeight;
      const y=rect.bottom+height+5>innerHeight && rect.top>height+5 ? rect.top-height-3 : rect.bottom+3;
      node.style.left=Math.max(5,Math.min(rect.left,innerWidth-node.offsetWidth-5))+'px';
      node.style.top=Math.max(5,Math.min(y,innerHeight-height-5))+'px';
    };
    position();
    const resize=new ResizeObserver(position);
    resize.observe(node);
    window.addEventListener('resize',position);
    node.querySelector('input')?.focus();
    return ()=>{
      window.removeEventListener('resize',position);
      resize.disconnect();
      node.close();
      trigger.focus({preventScroll:true});
    };
  },[opened]);
  const title=t('bivariate.parameters');
  const search=zh?'通道或标记':'Channel or marker';
  const all=query.trim() ? (zh?'全选搜索结果':'Select matches') : (zh?'全选参数':'Select all parameters');
  const targets=axes.filter(a=>a.index!==anchor&&included.has(a.index)).length;
  return <>
    <button type="button" ref={button} className="button compact bi-choose-parameters"
      title={title} aria-label={title} aria-expanded={opened} aria-haspopup="dialog"
      disabled={disabled||!axes.length} onClick={()=>{setQuery('');setDraft([...selected]);}}>
      <ListChecks size={14}/>{title} {axes.filter(a=>selected.includes(a.index)).length}/{axes.length}<ChevronDown size={12}/>
    </button>
    {opened&&createPortal(<dialog ref={dialog} className="bi-parameter-menu" aria-label={title}
      onCancel={event=>{event.preventDefault();setDraft(null);}}
      onPointerDown={event=>{
        if(event.target!==event.currentTarget)return;
        const b=event.currentTarget.getBoundingClientRect();
        if(event.clientX<b.left||event.clientX>b.right||event.clientY<b.top||event.clientY>b.bottom)setDraft(null);
      }}
      onKeyDown={e=>{
        e.stopPropagation();
        if(e.key==='Enter'&&e.target instanceof HTMLInputElement&&!e.nativeEvent.isComposing){
          e.preventDefault();apply();
        }
      }}>
      <label className="bi-parameter-search"><Search size={13}/>
        <input type="search" autoComplete="off" placeholder={search} aria-label={search}
          value={query} onChange={e=>setQuery(e.target.value)}/>
      </label>
      <label className="bi-parameter-all">
        <input type="checkbox" checked={!!shown.length&&checked===shown.length} disabled={!shown.length}
          ref={e=>{if(e)e.indeterminate=checked>0&&checked<shown.length;}}
          onChange={e=>setDraft(toggleParameters(draft!,shown,e.target.checked))}/>
        {all}<small>{checked}/{shown.length}</small>
      </label>
      <section>
        {shown.map(axis=><label key={axis.index} title={[axis.name,axis.label].filter(Boolean).join(' · ')}>
          <input type="checkbox" checked={included.has(axis.index)} aria-label={axis.name}
            onChange={e=>setDraft(toggleParameters(draft!,[axis],e.target.checked))}/>
          <span>{axis.name}</span>
          {axis.label&&axis.label!==axis.name&&<small>{axis.label}</small>}
        </label>)}
        {!shown.length&&<p>{zh?'无匹配参数':'No matching parameters'}</p>}
      </section>
      <footer>
        <output aria-live="polite">{anchor===undefined?total:1} × {targets}</output>
        <button type="button" className="secondary" onClick={()=>setDraft(null)}>{zh?'取消':'Cancel'}</button>
        <button type="button" className="primary" disabled={disabled} onClick={apply}>{zh?'确定':'OK'}</button>
      </footer>
    </dialog>,document.body)}
  </>;
}
