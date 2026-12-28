import {useId, useLayoutEffect, useRef, useState, type PointerEvent} from 'react';
import {Scan, X} from 'lucide-react';
import type {BiVariateAxis, BiVariateCreatePanel} from './bivariate-compensation';
import type {BivariateRegion} from './bivariate-grid';
import {gridBox, gridCorner, type GridCorner} from './bivariate-page';

type Props = {
  axes:BiVariateAxis[];
  row:number;
  column:number;
  pageSize:number;
  selection:Record<string,BiVariateCreatePanel>;
  limit:number;
  disabled:boolean;
  zh:boolean;
  select:(keys:string[],add:boolean)=>void;
  visit:(row:number,column:number)=>void;
};

// Use a lightweight map of parameters, not another N × N event preview.
// The caller resolves off-page viewports with the same checks as Shift-click.
export default function BiVariateRange(props:Props){
  const [open,setOpen]=useState(false);
  const title=props.zh?'跨页框选':'Select across pages';
  return <>
    <button type="button" className="button compact bi-range-open" aria-haspopup="dialog"
      aria-expanded={open} disabled={props.disabled} onClick={()=>setOpen(true)}>
      <Scan size={13}/>{title}
    </button>
    {open&&<RangeDialog {...props} close={()=>setOpen(false)} title={title}/>}
  </>;
}

function RangeDialog({axes,row,column,pageSize,selection,limit,disabled,zh,title,select,visit,close}:Props&{
  title:string;close:()=>void;
}){
  const d=useRef<HTMLDialogElement>(null),pattern=useId();
  const size=axes.length;
  const [start,setStart]=useState<GridCorner>({row,column});
  const [end,setEnd]=useState<GridCorner>({row:Math.min(size-1,row+pageSize-1),column:Math.min(size-1,column+pageSize-1)});
  const drag=useRef<{id:number;start:GridCorner;end:GridCorner}|null>(null);
  const [region,setRegion]=useState<BivariateRegion>('all');
  const box=gridBox(axes,start,end,region);
  const whole=box.rows===size&&box.columns===size;
  const selected=Object.values(selection);
  const added=box.keys.filter(k=>!selection[k]);
  const removed=box.keys.length-added.length;
  const excessive=added.length+selected.length>limit;
  const positions=new Map(axes.map(({index},i)=>[index,i]));
  const fullName=(axis:BiVariateAxis)=>[axis.name,axis.name!==axis.label&&axis.label].filter(Boolean).join(' · ');
  const cancelDrag=()=>{
    const old=drag.current;
    if(!old)return;
    drag.current=null;setStart(old.start);setEnd(old.end);
  };
  useLayoutEffect(()=>{
    const dialog=d.current!;
    dialog.showModal();
    window.addEventListener('blur',cancelDrag);
    return ()=>{window.removeEventListener('blur',cancelDrag);dialog.close();};
  },[]);
  const point=(e:PointerEvent<SVGSVGElement>)=>{
    const b=e.currentTarget.getBoundingClientRect();
    return gridCorner(e.clientX-b.left,e.clientY-b.top,b.width,b.height,size);
  };
  const input=(corner:GridCorner,change:(value:GridCorner)=>void,key:'row'|'column',from:boolean)=>{
    const axis=key==='row'?'X':'Y',side=from?(zh?'起点':'Start'):(zh?'终点':'End');
    return <select aria-label={side+' '+axis} title={fullName(axes[corner[key]])}
      value={corner[key]} onChange={e=>change({...corner,[key]:Number(e.target.value)})}>
      {axes.map((a,i)=><option key={a.index} value={i}>{fullName(a)}</option>)}
    </select>;
  };
  return <dialog ref={d} className="bi-range-popup" aria-label={title}
    onKeyDown={e=>e.stopPropagation()} onMouseDown={e=>{
      e.stopPropagation();
      if(e.target!==e.currentTarget)return;
      const r=e.currentTarget.getBoundingClientRect();
      if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close();
    }}
    onCancel={e=>{e.preventDefault();if(drag.current)cancelDrag();else close();}}>
    <header><strong>{title}</strong><span>{size} × {size}</span>
      <button type="button" className="button compact" aria-label={zh?'关闭':'Close'} onClick={close}><X size={14}/></button>
    </header>
    <div className="bi-range-body">
      <svg className="bi-range-map" viewBox={'0 0 '+size+' '+size} role="img"
        aria-label={zh?'拖动框选，或在下方选择起点和终点':'Drag a rectangle or choose the endpoints below'}
        onPointerDown={e=>{
          if(!e.isPrimary||e.button!==0||drag.current)return;
          e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);
          drag.current={id:e.pointerId,start,end};const corner=point(e);setStart(corner);setEnd(corner);
        }}
        onPointerMove={e=>{if(drag.current?.id===e.pointerId)setEnd(point(e))}}
        onPointerUp={e=>{if(drag.current?.id===e.pointerId){drag.current=null;setEnd(point(e))}}}
        onLostPointerCapture={cancelDrag} onPointerCancel={cancelDrag}>
        <defs><pattern id={pattern} width={1} height={1} patternUnits="userSpaceOnUse">
          <path d="M0 1V0H1" fill="none" stroke="var(--ff-hair,#b7c4d1)" strokeWidth={Math.min(.12,size/155)}/>
        </pattern></defs>
        <path d={'M0 0 L'+size+' '+size} stroke="var(--ff-muted,#71839a)" opacity=".23" strokeWidth=".7"/>
        {selected.map(({x,y})=><rect key={x+':'+y} x={positions.get(y)} y={positions.get(x)} width={1} height={1} fill="#d74c53" opacity=".77"/>)}
        <rect width={size} height={size} fill={'url(#'+pattern+')'}/>
        {Array.from({length:Math.ceil(size/pageSize)-1},(_,i)=>{
          const v=(i+1)*pageSize;
          return <path key={v} d={'M0 '+v+'H'+size+'M'+v+' 0V'+size} stroke="currentColor" opacity=".6" strokeDasharray=".2 .1" strokeWidth={size/200}/>;
        })}
        {region!=='all'&&<path d={box.spans.map(s=>'M'+s.column+' '+s.row+'h'+s.width+'v1H'+s.column+'Z').join('')}
          fill="var(--ff-blue,#0072ca)" fillOpacity=".46"/>}
        <rect x={box.column} y={box.row} width={box.columns} height={box.rows} fill="var(--ff-blue,#0072ca)"
          fillOpacity={region==='all'?'.25':0} stroke="var(--ff-blue,#0072ca)" strokeWidth={size/110}/>
      </svg>
      <div className="bi-range-inputs">
        <span>X</span>{input(start,setStart,'row',true)}<span>→</span>{input(end,setEnd,'row',false)}
        <span>Y</span>{input(start,setStart,'column',true)}<span>→</span>{input(end,setEnd,'column',false)}
      </div>
      <div className="bi-range-region">
        <select data-range-region="" aria-label={zh?'框内区域':'Region in rectangle'}
          value={region} onChange={e=>setRegion(e.target.value as BivariateRegion)}>
          <option value="all">{zh?'框内全部':'All in rectangle'}</option>
          <option value="lower">{zh?'左下三角':'Lower left'}</option>
          <option value="upper">{zh?'右上三角':'Upper right'}</option>
          <option value="diagonal">{zh?'对角直方图':'Histograms'}</option>
        </select>
        <button type="button" className="button compact" data-range-full="" disabled={whole}
          onClick={()=>{setStart({row:0,column:0});setEnd({row:size-1,column:size-1});}}>
          {zh?'框住全矩阵':'Full matrix'}
        </button>
      </div>
      <output aria-live="polite">{box.rows} × {box.columns} · {box.keys.length
        ? (zh?'已选 ':'Selected ')+removed+' / '+box.keys.length
        : zh?'框内没有匹配的图':'No matching plots'}</output>
      {excessive&&<div role="alert">{zh?'最多还能选择':'Remaining plot capacity'} {Math.max(0,limit-selected.length)}</div>}
    </div>
    <footer>
      <button type="button" className="button compact" data-range-go="" disabled={disabled}
        title={fullName(axes[end.row])+' × '+fullName(axes[end.column])} onClick={()=>{visit(end.row,end.column);close()}}>
        {zh?'定位终点':'Go to end'}
      </button>
      <button type="button" className="button compact" data-range-remove="" disabled={disabled||!removed}
        onClick={()=>{select(box.keys,false);close()}}>{zh?'取消选择':'Deselect'} ({removed})</button>
      <button type="button" className="button primary compact" data-range-add="" disabled={disabled||!added.length||excessive}
        onClick={()=>{select(added,true);close()}}>{zh?'加选':'Add'} ({added.length})</button>
    </footer>
  </dialog>;
}
