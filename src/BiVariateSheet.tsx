import {useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import {fitGridZoom} from './bivariate-grid';
import type {BiVariateAxis} from './bivariate-compensation';

// Measure the actual space below the wrapping toolbar. Resizing a thumbnail
// must never refetch its events or rewrite its accepted data-domain bounds.
export function useGridRoom(automatic:boolean, ready:boolean, count:number) {
  const body=useRef<HTMLDivElement>(null);
  const [room,setRoom]=useState({width:0,height:0});
  useLayoutEffect(()=>{
    const element=body.current;
    if(!element||!ready||!automatic)return;
    const measure=()=>{
      const width=element.clientWidth, height=element.clientHeight;
      if(width&&height)setRoom(old=>old.width===width&&old.height===height?old:{width,height});
    };
    measure();
    const observer=new ResizeObserver(measure);
    observer.observe(element);
    return ()=>observer.disconnect();
  },[automatic,ready]);
  return {body,zoom:fitGridZoom(room.width,room.height,count)};
}

type Props={
  rows:number[];columns:number[];axes:BiVariateAxis[];zh:boolean;
  canPick:(key:string)=>boolean; picked:(key:string)=>boolean;
  toggle:(keys:string[],on:boolean)=>void; disabled:boolean;
  panel:(x:BiVariateAxis,y:BiVariateAxis)=>ReactNode;
};
export default function BiVariateSheet({rows,columns,axes,zh,canPick,picked,toggle,disabled,panel}:Props){
  // X indexes the rows in this matrix. Use the original channel indices
  // even when the user filters parameters or changes to a partial page.
  const byIndex=new Map(axes.map(a=>[a.index,a]));
  const x=rows.map(id=>byIndex.get(id)).filter((a):a is BiVariateAxis=>!!a);
  const y=columns.map(id=>byIndex.get(id)).filter((a):a is BiVariateAxis=>!!a);
  if(!x.length||!y.length)return null;
  function header(side:'row'|'column'|'page',axis?:BiVariateAxis){
    const pairs=x.flatMap(a=>y.map(b=>({a,b}))).filter(({a,b})=>!axis||(side==='row'?a:b)===axis);
    const keys=pairs.map(({a,b})=>a.index+':'+b.index).filter(canPick);
    const n=keys.filter(picked).length;
    const all=n>0&&n===keys.length;
    const scope=side==='page'?(zh?'本页':'page'):side==='row'?(zh?'行 X':'row X'):(zh?'列 Y':'column Y');
    const channel=axis?[axis.name,axis.label!==axis.name&&axis.label].filter(Boolean).join(' · '):'';
    const action=all?(zh?'取消选择':'Deselect'):(zh?'选择':'Select');
    const caption=[action,scope,channel].filter(Boolean).join(' ');
    return <button type="button" key={side+(axis?.index??'')} className="bi-sheet-heading" data-scope={side}
      aria-pressed={all?true:n?'mixed':false} disabled={disabled||!keys.length}
      aria-label={caption} title={caption+' · '+n+' / '+keys.length} onClick={()=>toggle(keys,!all)}>
      <span>{axis?axis.name:'X/Y'}</span>
    </button>;
  }
  return <>
    {header('page')}
    {y.map(b=>header('column',b))}
    {x.flatMap(a=>[header('row',a),...y.map(b=>panel(a,b))])}
  </>;
}
