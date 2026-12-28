import {useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {ChevronDown,LocateFixed,Search} from 'lucide-react';
import {biVariatePanelKey,type BiVariateAxis,type BiVariateCreatePanel} from './bivariate-compensation';
import {useI18n} from './i18n';

type Props = {
  panels:{x:number;y:number}[];
  selection:Record<string,BiVariateCreatePanel>;
  axes:BiVariateAxis[];
  pageKeys:string[];
  disabled:boolean;
  visit?:(pair:{x:number;y:number})=>void;
  remove:(keys:string[])=>void;
};

// The matrix is paged, but creation uses the whole selection. Review in
// creation order and only commit exclusions when the user confirms them.
export default function BiVariateSelection({panels,selection,axes,pageKeys,disabled,visit,remove}:Props) {
  const {locale,t}=useI18n();
  const zh=locale==='zh-CN';
  const dialog=useRef<HTMLDialogElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  const [excluded,setExcluded]=useState<Set<string>|null>(null);
  const [query,search]=useState('');
  const open=!!excluded;
  const count=Object.keys(selection).length;
  const other=count-pageKeys.filter(key=>selection[key]).length;
  const title=zh?'核对已选图':'Review selected plots';
  const filter=zh?'搜索通道或标记':'Filter by channel or marker';
  useLayoutEffect(()=>{
    if(!open)return;
    const popup=dialog.current!;
    const button=trigger.current!;
    popup.showModal();
    // Size to the original list. Filtering should not move the search field.
    popup.style.height=popup.offsetHeight+'px';
    const position=()=>{
      const rect=button.getBoundingClientRect();
      popup.style.left=Math.max(6,Math.min(rect.left,innerWidth-popup.offsetWidth-6))+'px';
      popup.style.top=Math.max(6,rect.top-popup.offsetHeight-4)+'px';
    };
    const observer=new ResizeObserver(position);
    observer.observe(popup);
    window.addEventListener('resize',position);
    position();
    popup.querySelector('input')?.focus();
    return ()=>{
      observer.disconnect();
      window.removeEventListener('resize',position);
      popup.close();
      button.focus({preventScroll:true});
    };
  },[open]);
  const text=<>{t('bivariate.selectedCount',{count})}
    {other>0&&<small><span aria-hidden="true"> · </span>{zh?'其他页':'Other pages'} {other.toLocaleString(locale)}</small>}</>;
  if(!count)return <span className="bivariate-selection-count">{text}</span>;
  const terms=query.toLowerCase().trim().split(/\s+/);
  const byIndex=new Map(axes.map(axis=>[axis.index,axis]));
  const name=(index:number)=>{
    const axis=byIndex.get(index);
    return axis ? [axis.name,axis.label!==axis.name&&axis.label].filter(Boolean).join(' · ') : String(index);
  };
  const choices=!open?[]:panels.filter(pair=>selection[biVariatePanelKey(pair)]).map(({x,y})=>({
    key:biVariatePanelKey({x,y}),pair:{x,y},x:name(x), y:x===y?(zh?'直方图':'Histogram'):name(y)
  })).filter(row=>terms.every(term=>(row.x+' '+row.y).toLowerCase().includes(term)));
  const included=choices.filter(row=>!excluded?.has(row.key)).length;
  const toggle=(keys:string[],keep:boolean)=>{
    const next=new Set(excluded);
    for(const key of keys)if(keep)next.delete(key);else next.add(key);
    setExcluded(next);
  };
  const close=()=>setExcluded(null);
  return <>
    <button type="button" className="bivariate-selection-count" ref={trigger} aria-haspopup="dialog"
      title={title} aria-expanded={open} disabled={disabled}
      onClick={()=>{search('');setExcluded(new Set());}}>{text}<ChevronDown size={12}/></button>
    {excluded&&createPortal(<dialog ref={dialog} className="bi-parameter-menu bi-selected-menu"
      onCancel={e=>{e.preventDefault();close();}} aria-label={title}
      onPointerDown={e=>{
        if(e.target!==e.currentTarget)return;
        const r=e.currentTarget.getBoundingClientRect();
        if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close();
      }} onKeyDown={e=>e.stopPropagation()}>
      <label className="bi-parameter-search"><Search size={14}/>
        <input type="search" value={query} onChange={e=>search(e.target.value)} aria-label={filter} placeholder={filter}/>
      </label>
      <label className="bi-parameter-all">
        <input type="checkbox" aria-label={zh?'勾选筛选结果':'Check matching plots'}
          disabled={!choices.length} checked={!!choices.length&&included===choices.length}
          ref={el=>{if(el)el.indeterminate=included>0&&included<choices.length;}}
          onChange={e=>toggle(choices.map(c=>c.key),e.target.checked)}/>
        <span>{zh?'X 轴':'X axis'}</span><span>{zh?'Y 轴':'Y axis'}</span>
        <small>{included} / {choices.length}</small>
      </label>
      <section>
        {choices.map(row=>{
          const pair=row.x+' × '+row.y;
          const where=pageKeys.includes(row.key)?(zh?'本页':'Here'):(zh?'其他页':'Other');
          const locate=(zh?'定位图 ':'Locate plot ')+pair;
          const pending=excluded.size>0;
          return <div key={row.key} className="bi-selected-row">
            <label title={pair}>
              <input type="checkbox" value={row.key} checked={!excluded.has(row.key)}
                onChange={e=>toggle([row.key],e.target.checked)}/>
              <span>{row.x}</span><span>{row.y}</span>
            </label>
            {visit?<button type="button" data-grid-locate={row.key} aria-label={locate}
              title={pending?(zh?'请先确定或取消选择更改':'Apply or cancel selection changes first'):locate}
              disabled={disabled||pending} onClick={()=>{close();visit(row.pair);}}>
              {where}<LocateFixed size={13}/>
            </button>:<small>{where}</small>}
          </div>;
        })}
        {!choices.length&&<p>{zh?'没有匹配的图':'No matching plots'}</p>}
      </section>
      <footer>
        <output aria-live="polite">{t('bivariate.selectedCount',{count:count-excluded.size})}</output>
        <button type="button" onClick={close}>{zh?'取消':'Cancel'}</button>
        <button type="button" className="primary" disabled={disabled}
          onClick={()=>{if(excluded.size)remove([...excluded]);close();}}>{zh?'确定':'OK'}</button>
      </footer>
    </dialog>,document.body)}
  </>;
}
