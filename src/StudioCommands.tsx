import { Fragment, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CircleAlert, Check, ChevronLeft, ChevronRight, FileChartColumn, Minus } from "lucide-react";
import type { MenuTarget } from "./HomeClipboard";
import { GateMenu, type GateMenuPoint } from "./GateManagerMenu";
import { moveMenu, runMenuShortcut } from "./studio-menu-keys";
import { copyPlotFromMenu } from "./plot-output-key";
import { shortcutAria, studioShortcut } from "./studio-shortcuts";
import {useI18n} from "./i18n";
import "./styles/StudioPages.css";

type Entry = {
  title: string;
  disabled?: boolean;
  checked?: boolean | "mixed";
  key?: string;
  icon?: ReactNode;
  detail?: string;
  hint?: string;
};
export type Command = Entry & {
  action?: string;
  shortcut?: string;
  radio?: boolean;
  run: () => void;
  stay?: boolean;
  repeat?:()=>void;
};
export type StudioPage = Entry & {
  page: string;
  choices: () => (Command|null)[];
  editor?: (finish: () => void) => ReactNode;
  footer?: (finish: () => void) => ReactNode;
};
type Item = Command | StudioPage | "selection" | null | ((finish: () => void) => ReactNode);

export function StudioMenu({name, items, selection, plotCommands, plotTools}: {
  plotCommands?: boolean;
  plotTools?: boolean;
  name:string;
  items:Item[];
  selection?:(target:MenuTarget|null)=>void;
}) {
  const [point, setPoint] = useState<GateMenuPoint>();
  const [page, setPage] = useState<string>();
  const root=useRef<HTMLDivElement>(null);
  const previous=useRef<string|undefined>(undefined);
  const zh=useI18n().locale==="zh-CN";
  const close = useCallback(() => {setPoint(undefined);setPage(undefined)}, []);
  const finish = useCallback(()=>{
    close();
    point?.trigger.focus({preventScroll:true});
  },[point,close]);
  const attach = useCallback((node:HTMLDivElement|null)=>{
    selection?.(node ? {node,finish} : null);
  },[selection,finish]);
  const active = page && items.find((item): item is StudioPage =>
    !!item && typeof item==="object" && "page" in item && item.page===page);
  const back=()=>setPage(undefined);

  // Render a child page in the same popup. It remains inside the viewport
  // even with a narrow workspace, and Esc goes back one level at a time.
  useLayoutEffect(()=>{
    const panel=root.current, last=previous.current;
    previous.current=page;
    typeAhead.current={when:0,keys:""};
    if(!panel || (!page&&!last))return;
    const focus=page
      ? (active && active.editor ? panel.querySelector<HTMLInputElement>('input:enabled') : null) ??
        panel.querySelector<HTMLButtonElement>('button:enabled[aria-checked="true"], button:enabled[aria-checked="mixed"]') ??
        panel.querySelector<HTMLButtonElement>("button:enabled:not([data-studio-back])")
      : Array.from(panel.querySelectorAll<HTMLButtonElement>("button:enabled[data-studio-page]")).find(b=>b.dataset.studioPage===last);
    const target=focus??panel.querySelector<HTMLButtonElement>("button:enabled");
    target?.focus({preventScroll:true});
    const scroller=panel.parentElement;
    if (scroller && target) {
      scroller.scrollTop=0;
      // Keep the check mark and the keyboard cursor visible in long lists.
      const bottom=target.getBoundingClientRect().bottom-scroller.getBoundingClientRect().top;
      if(bottom>scroller.clientHeight)scroller.scrollTop=bottom-scroller.clientHeight+5;
    }
  },[page]);
  const typeAhead=useRef({when:0,keys:""});
  function render(item:Item,i:number){
    if(!item)return <hr key={i}/>;
    if(typeof item==="function")return <Fragment key={i}>{item(finish)}</Fragment>;
    if(item==="selection")return <div key="selection" ref={attach} className="studio-selection"/>;
    const child="page" in item;
    return <button key={(page??"root")+"-"+i} type="button" disabled={item.disabled}
      data-studio-page={child?item.page:undefined} aria-haspopup={child?"menu":undefined}
      data-studio-action={child?undefined:item.action}
      data-menu-shortcut={child?undefined:item.shortcut}
      aria-keyshortcuts={child?undefined:shortcutAria(item.shortcut)}
      role={item.checked == null ? "menuitem" : !child && item.radio ? "menuitemradio" : "menuitemcheckbox"}
      aria-checked={item.checked} title={item.hint ?? item.detail}
      onKeyDown={e=>{
        if(e.key==="ArrowRight" && child && !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.nativeEvent.isComposing){
          e.preventDefault();e.stopPropagation();setPage(item.page);
        }else if(!child && item.repeat && e.key==="Enter" && e.shiftKey){
          e.preventDefault();e.stopPropagation();finish();item.repeat();
        }
      }}
      onClick={e=>{
        if(child){setPage(item.page);return;}
        if(!item.stay)finish();
        const target=e.currentTarget;
        item.run();
        if(item.stay)requestAnimationFrame(()=>{
          // A one-percent step can reach a limit and disable its own button.
          const panel=root.current;
          if(target.disabled && panel?.contains(target) && (document.activeElement===document.body || document.activeElement===target))
            panel.querySelector<HTMLButtonElement>("button:enabled:not([data-studio-back])")?.focus();
        });
      }}>
      <span aria-hidden="true">{item.checked==="mixed"?<Minus size={14}/>:item.checked?<Check size={14}/>:item.icon}</span>
      <span>{item.title}</span>
      {child?<span className="studio-page-next">{item.detail && <small>{item.detail}</small>}<ChevronRight size={13}/></span>
        :<kbd>{item.shortcut??item.key}</kbd>}
    </button>;
  }
  return <>
    <button type="button" className="studio-menu" aria-haspopup="menu" data-plot-commands={plotCommands||undefined} data-plot-tools={plotTools||plotCommands||undefined}
      aria-expanded={!!point} onKeyDown={e=>{
        if(e.key==="ArrowDown"&&!point){e.preventDefault(); e.currentTarget.click()}
        else moveMenu(e,e.currentTarget,point?close:undefined);
      }} onClick={event => {
        if(point){close();return;}
        const trigger = event.currentTarget;
        const {left, bottom} = trigger.getBoundingClientRect();
        setPoint({trigger, x:left, y:bottom});
      }}>{name}</button>
    {point && <GateMenu point={point} label={active?active.title:name} close={close}>
      <div className="studio-items" ref={root} data-studio-current={page} onKeyDown={e=>{
        // Match the shortcuts on this menu page only. A click keeps the
        // disabled, focus restoration and preview rules of the original item.
        if (plotCommands && !active && copyPlotFromMenu(e)) return;
        if (!(active && active.editor) && runMenuShortcut(e, studioShortcut(e.nativeEvent))) return;
        if(active){
          // Text editing must keep native cursor, composition and undo behavior.
          if(active.editor && (e.key!=="Escape" || e.nativeEvent.isComposing)){
            e.stopPropagation();
            return;
          }
          if(e.key==="ArrowLeft"||e.key==="Escape"){
            e.preventDefault();e.stopPropagation();back();
          }else if(!e.nativeEvent.isComposing && e.key.length===1 && e.key!==" " && !e.ctrlKey && !e.metaKey && !e.altKey){
            const last=typeAhead.current;
            const keys=(e.timeStamp-last.when<750?last.keys:"")+e.key.toLowerCase();
            const choices=e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled:not([data-studio-back])");
            const match=Array.from(choices).find(b=>b.children[1]?.textContent?.toLowerCase().startsWith(keys));
            typeAhead.current={when:e.timeStamp,keys};
            if(match){e.preventDefault();e.stopPropagation();match.focus()}
          }
        }else if(!(e.target as HTMLElement).closest(".studio-output [role=menu]"))moveMenu(e,point.trigger,close);
      }}>
        {active?<><button type="button" data-studio-back role="menuitem" onClick={back}
          aria-label={(zh?"返回":"Back to ")+name}>
          <ChevronLeft size={14}/><span>{active.title}</span><kbd>Esc</kbd>
        </button>{active.choices().map(render)}{active.editor?.(finish)}{active.footer?.(finish)}</>:items.map(render)}
      </div>
    </GateMenu>}
  </>;
}

export function QcGlyph() {
  return <svg viewBox="0 0 18 18" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M2.5 15V9m4 6V4m4 11v-3M9 6.5l2.5 2.4L16 3.5"/>
  </svg>;
}
export function BarsGlyph() {
  return <svg viewBox="0 0 18 18" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round">
    <path d="M2 3h10m3 3v10M2 6v10h10" />
    <path strokeWidth="3.2" d="M6 3h2m7 7v2"/>
  </svg>;
}

export function SamplePath({file,well,name,zh,previous,next,source,sourceTitle,rawReason,rawLoaded,labels,preview}: {
  preview?: ReactNode;
  labels:{previous:string; next:string};
  rawReason?:string;
  rawLoaded?:[number,number];
  file?: string; well?: string; name:string; zh:boolean; sourceTitle?:string;
  previous?:()=>void; next?:()=>void; source?:()=>void;
}) {
  return <div className="workspace-toolbar studio-path">
    <div>
      {file && <>
        <button type="button" onClick={source} disabled={!source} title={sourceTitle||file}>
          <FileChartColumn size={14}/><span>{file.split(/[\\/]/).pop()}</span>
        </button>
        <ChevronRight size={12}/>
      </>}
      {well && <span>{well}</span>}<strong title={name}>{name}</strong>
    </div>
    {preview}
    <div>
      {rawReason && <>
        <button type="button" className="raw-origin" popoverTarget="raw-details"
          title={rawReason+" · "+(zh?"查看导入详情":"View import details")}
          onClick={e=>{
            const box=e.currentTarget.getBoundingClientRect(), panel=document.getElementById("raw-details");
            if(panel){
              panel.style.top=box.bottom+4+"px";
              panel.style.right=Math.max(5,window.innerWidth-box.right)+"px";
            }
          }}>
          <CircleAlert size={13} aria-hidden/>{zh?"原始事件":"Raw events"}
          {rawLoaded && rawLoaded[0]<rawLoaded[1] && ` ${rawLoaded[0]}/${rawLoaded[1]}`}
          <span> · {rawReason}</span>
        </button>
        <aside id="raw-details" popover="auto" aria-label={zh?"NCF 导入详情":"NCF import details"}>
          <b>{rawReason}</b>
          <p>{zh?"仅载入原始事件。未应用原图、圈门和补偿。":"Only raw events are loaded. Saved plots, gates and compensation are off."}</p>
          {rawLoaded && <p>{zh?`已载入 ${rawLoaded[0]} / ${rawLoaded[1]} 条可用记录。`:`${rawLoaded[0]} of ${rawLoaded[1]} available acquisitions loaded.`}</p>}
          <p>{zh?"保存版本仅包含当前工作区中的样本。":"Only samples in this workspace are included when saving a version."}</p>
        </aside>
      </>}
      <button type="button" disabled={!previous} title={labels.previous} aria-keyshortcuts="Control+[" onClick={previous}><ChevronLeft size={14}/></button>
      <button type="button" disabled={!next} title={labels.next} aria-keyshortcuts="Control+]" onClick={next}><ChevronRight size={14}/></button>
    </div>
  </div>;
}

export function PanelDivider({side,zh}:{side:"left"|"right";zh:boolean}) {
  const left=side==="left";
  const prop="--ff-"+side;
  const panel=left?".studio-left":".plot-inspector:not([hidden]),.experiment-panel";
  function resize(node:HTMLElement, delta:number) {
    const parent = node.parentElement!;
    const width = parent.querySelector(panel)?.getBoundingClientRect().width;
    if (!width) return;
    const value=Math.min(450,parent.clientWidth*.35,Math.max(left?212:195,width+(left?delta:-delta)));
    parent.style.setProperty(prop,value+"px");
  }
  return <div className={"studio-divider "+side} role="separator" aria-orientation="vertical"
    aria-label={left?(zh?"左栏宽度":"Left panel width"):(zh?"右栏宽度":"Right panel width")}
    tabIndex={0} onDoubleClick={e=>e.currentTarget.parentElement!.style.removeProperty(prop)}
    onKeyDown={e=>{
      if(e.key==="ArrowLeft"||e.key==="ArrowRight"){
        e.preventDefault(); resize(e.currentTarget,e.key==="ArrowLeft"?-8:8);
      }
    }}
    onPointerDown={e=>{
      if (e.button!==0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      e.currentTarget.dataset.pointer=String(e.clientX);
    }}
    onPointerMove={e=>{
      const node=e.currentTarget;
      if (!node.hasPointerCapture(e.pointerId)) return;
      resize(node,e.clientX-Number(node.dataset.pointer));
      node.dataset.pointer=String(e.clientX);
    }}/>;
}

// Keep QC, compensation and panel switches reachable while browsing long tool groups.
export function StudioStrip({children,zh,activeTool}:{children:ReactNode;zh:boolean;activeTool?:string}) {
  const strip=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    if(!activeTool)return;
    const row=strip.current!;
    const button=row.querySelector<HTMLButtonElement>(
      'button[aria-pressed=true]:is([data-draw],[data-partition],[data-range-tool])');
    if(!button || !button.offsetWidth)return;
    const edge=row.getBoundingClientRect(), box=button.getBoundingClientRect();
    if(box.left<edge.left || box.right>edge.right){
      row.scrollLeft+=box.left<edge.left?box.left-edge.left:box.right-edge.right;
      // Keep arrow navigation on the newly revealed tool without taking
      // focus from a plot, a menu, or an editor outside the strip.
      if(row.contains(document.activeElement))button.focus({preventScroll:true});
    }
  },[activeTool]);
  const [edges,setEdges]=useState(0);
  useLayoutEffect(()=>{
    const row=strip.current!;
    const measure=()=>{
      // The paging buttons consume space in the same flex row. Include their
      // footprint when deciding whether the tools fit after a resize.
      const step = row.nextElementSibling;
      const gap = parseFloat(getComputedStyle(row.parentElement!).columnGap) || 0;
      const reserved = step?.classList.contains("tool-step") ? 2 * (step.getBoundingClientRect().width + gap) : 0;
      if (row.firstElementChild!.scrollWidth <= row.clientWidth + reserved) {
        setEdges(0);
        return;
      }
      const start=row.scrollLeft>1 ? 1 : 0;
      const end=row.scrollLeft+row.clientWidth<row.scrollWidth-1 ? 2 : 0;
      setEdges(start | end);
    };
    const resize=new ResizeObserver(measure);
    resize.observe(row);
    resize.observe(row.firstElementChild!);
    row.addEventListener("scroll",measure);
    measure();
    return ()=>{resize.disconnect();row.removeEventListener("scroll",measure)};
  },[]);
  const step=(sign:number)=>{
    const row=strip.current!;
    row.scrollBy({left:sign*Math.max(32,row.clientWidth-24)});
  };
  return <>
    <div ref={strip} className="studio-strip" onKeyDown={e=>{
      if(e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||e.defaultPrevented||
         !["ArrowLeft","ArrowRight","Home","End"].includes(e.key)||!(e.target instanceof HTMLButtonElement))return;
      const row=e.currentTarget;
      const buttons=Array.from(row.querySelectorAll<HTMLButtonElement>("button:enabled")).filter(b=>b.offsetWidth);
      const i=buttons.indexOf(e.target);
      if(i<0)return;
      e.preventDefault();e.stopPropagation();
      const next=e.key==="Home"?0:e.key==="End"?buttons.length-1:
        (i+(e.key==="ArrowLeft"?-1:1)+buttons.length)%buttons.length;
      buttons[next].focus({preventScroll:true});
      buttons[next].scrollIntoView({inline:"nearest",block:"nearest"});
    }}><div className="studio-tools">{children}</div></div>
    {edges!==0&&<>
      <button type="button" className="tool-step" aria-label={zh?"上一组工具":"Previous tools"} disabled={!(edges&1)}
        onClick={()=>step(-1)}><ChevronLeft size={13}/></button>
      <button type="button" className="tool-step" aria-label={zh?"下一组工具":"Next tools"} disabled={!(edges&2)}
        onClick={()=>step(1)}><ChevronRight size={13}/></button>
    </>}
  </>;
}
