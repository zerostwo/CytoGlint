import {useLayoutEffect, useRef, useState, type PointerEvent} from 'react';
import {biVariatePanelKey, selectBiVariatePanels, type BiVariateCreatePanel} from './bivariate-compensation';

type Pair = {x:number; y:number};
type Selection = Record<string, BiVariateCreatePanel>;
type Box = {left:number; top:number; width:number; height:number};
type Gesture = {
  target: HTMLElement;
  pointer: number;
  move: (x:number, y:number, release?:boolean) => Selection;
  cleanup: () => void;
};

function edgeStep(p:number, low:number, high:number) {
  const band=Math.min(30, (high-low)/4);
  const speed=(d:number)=>Math.min(18,Math.ceil(d/2));
  return p<low+band ? -speed(low+band-p) : p>high-band ? speed(p-high+band) : 0;
}

// A marquee is only a view over the accepted selection until pointer-up.
// Interruptions discard this view without replacing the last Shift anchor.
export function useGridSelection(
  scope:string, disabled:boolean, selected:Selection, available:Selection,
  commit:(value:Selection, anchor:Pair & {selected:boolean})=>void,
) {
  const active=useRef<Gesture|null>(null);
  const [draft,show]=useState<{value:Selection; box?:Box}>();
  function cancel() {
    const drag=active.current;
    if (!drag) return;
    active.current=null;
    drag.cleanup();
    if (drag.target.hasPointerCapture(drag.pointer)) drag.target.releasePointerCapture(drag.pointer);
    show(undefined);
  }
  useLayoutEffect(()=>cancel,[scope,disabled]);
  const start=(event:PointerEvent<HTMLElement>, pair:Pair, extend:()=>void)=>{
    const key=biVariatePanelKey(pair);
    if (disabled || !available[key] || !event.isPrimary || event.button!==0 || active.current ||
      (event.target as Element).closest('input,button,select,textarea,label,[role="slider"]')) return;
    const target=event.currentTarget;
    const grid=target.closest<HTMLElement>('.bivariate-grid');
    const content=target.closest<HTMLElement>('.bivariate-content');
    if (!grid || !content) return;
    event.preventDefault();
    target.focus({preventScroll:true});
    if (event.shiftKey) { extend(); return; }
    const pointer=event.pointerId;
    target.setPointerCapture(pointer);
    const adding=!selected[key];
    const initial=selectBiVariatePanels(selected,available,[key],adding);
    const sheet=grid.querySelector<HTMLElement>('[data-scope=page]');
    const scroller=sheet&&grid.scrollHeight>grid.clientHeight?grid:content;
    const startX=event.clientX,startY=event.clientY;
    // Keep the press point relative to the tile, including during edge scrolling.
    const bounds=target.getBoundingClientRect();
    const offsetX=startX-bounds.left, offsetY=startY-bounds.top;
    let frame=0, moved=false;
    const move=(x:number,y:number,release=false)=>{
      cancelAnimationFrame(frame);
      if (!moved && Math.hypot(x-startX,y-startY)<5) return initial;
      moved=true;
      const viewport=content.getBoundingClientRect();
      const pane=grid.getBoundingClientRect();
      const left=Math.max(pane.left+(sheet?.offsetWidth??0),viewport.left);
      const right=Math.min(pane.left+grid.clientWidth,viewport.right);
      const top=Math.max(pane.top+(sheet?.offsetHeight??0),viewport.top);
      const bottom=Math.min(pane.top+grid.clientHeight,viewport.top+content.clientHeight);
      const dx=edgeStep(x,left,right),dy=edgeStep(y,top,bottom);
      if (!release && (dx || dy)) frame=requestAnimationFrame(()=>{
        const sx=grid.scrollLeft,sy=scroller.scrollTop;
        if (dx) grid.scrollLeft+=dx;
        if (dy) scroller.scrollTop+=dy;
        if (grid.scrollLeft!==sx || scroller.scrollTop!==sy) move(x,y);
      });
      // Re-measure after scrolling so the origin stays on the original plot.
      const origin=target.getBoundingClientRect();
      const x0=origin.left+offsetX, y0=origin.top+offsetY;
      const x1=Math.max(left,Math.min(x,right)),y1=Math.max(top,Math.min(y,bottom));
      const l=Math.min(x0,x1),r=Math.max(x0,x1),t=Math.min(y0,y1),b=Math.max(y0,y1);
      const keys=Array.from(grid.querySelectorAll<HTMLElement>('[data-bivariate-pair]'))
        .filter(node=>{
          const bounds=node.getBoundingClientRect();
          return bounds.left<=r && bounds.right>=l && bounds.top<=b && bounds.bottom>=t;
        }).map(node=>node.dataset.bivariatePair!);
      const value=selectBiVariatePanels(selected,available,keys,adding);
      if (!release) {
        const clipLeft=Math.max(left,l),clipTop=Math.max(top,t);
        show({value,box:{left:clipLeft,top:clipTop,width:Math.max(0,Math.min(r,right)-clipLeft),
          height:Math.max(0,Math.min(b,bottom)-clipTop)}});
      }
      return value;
    };
    const escape=(e:KeyboardEvent)=>{
      if (e.key!=='Escape') return;
      e.preventDefault();e.stopImmediatePropagation();cancel();
    };
    window.addEventListener('keydown',escape,true);
    window.addEventListener('blur',cancel);
    window.addEventListener('resize',cancel);
    active.current={target,pointer,move,cleanup:()=>{
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown',escape,true);
      window.removeEventListener('blur',cancel);
      window.removeEventListener('resize',cancel);
    }};
    show({value:initial});
  };
  function owner(e:PointerEvent<HTMLElement>) {
    const drag=active.current;
    return drag && drag.pointer===e.pointerId && e.currentTarget===drag.target ? drag : null;
  }
  const stop=(e:PointerEvent<HTMLElement>)=>{ if (owner(e)) cancel(); };
  const events=(pair:Pair)=>({
    onPointerMove:(e:PointerEvent<HTMLElement>)=>{owner(e)?.move(e.clientX,e.clientY);},
    onPointerUp:(e:PointerEvent<HTMLElement>)=>{
      const drag=owner(e);
      if (!drag) return;
      const value=drag.move(e.clientX,e.clientY,true);
      cancel();
      commit(value,{...pair,selected:!!value[biVariatePanelKey(pair)]});
    },
    onPointerCancel:stop,
    onLostPointerCapture:stop,
  });
  return {start,events,active,marquee:draft?.box,display:draft?.value??selected};
}
