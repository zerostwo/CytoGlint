import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Pin, PinOff, X } from "lucide-react";
import type { Sample, Workspace } from "./types";
import { sampleDetails } from "./bridge";
import { bindSubjects, type SampleDetail } from "./sample-details";
import { instrumentGroups, type InstrumentView } from "./cytometer-record";
import { formatNumber } from "./display-number";
import "./styles/CytometerPanel.css";

type Point = { x:number; y:number };
type Props = {
  workspace:Workspace; current:InstrumentView; zh:boolean;
  change:(value?:InstrumentView)=>void;
};

export function CytometerPanel({workspace,current,zh,change}:Props) {
  const l = (en:string, cn:string) => zh ? cn : en;
  const node = useRef<HTMLElement>(null);
  const moving = useRef<(Point & { id:number }) | undefined>(undefined);
  const [pos, move] = useState<Point>();
  const [attempt, retry] = useState(0);
  const [loaded, set] = useState<{ workspace:Workspace; id:string; record?:SampleDetail }>();
  const id = current.pinned ?? workspace.active_id;
  const sample = workspace.samples.find(s => s.id === id);
  const ready = loaded?.workspace === workspace && id === loaded.id ? loaded : undefined;

  useEffect(() => {
    if (!id || !sample) return;
    let live=true;
    sampleDetails([id]).then(records => {
      if (!live) return;
      const [{record}] = bindSubjects(workspace, [id], records);
      set({workspace, id, record});
    }).catch(()=>{if(live) set({workspace,id});});
    return ()=>{live=false;};
  }, [attempt, workspace, id, sample]);

  useLayoutEffect(()=>{
    const el=node.current!;
    el.focus({preventScroll:true});
    const clamp=()=>move(prev=>prev&&keepVisible(el,prev));
    const size=new ResizeObserver(clamp);
    size.observe(el);
    window.addEventListener("resize",clamp);
    return ()=>{size.disconnect();window.removeEventListener("resize",clamp);};
  },[]);
  useLayoutEffect(()=>{
    node.current?.querySelector(".cy-scroll")?.scrollTo(0,0);
  },[id,current.page]);

  const status = l("Cytometer status","仪器状态");
  const info = l("Instrument information","仪器信息");
  const title = current.page==="status"?status:info;
  const pin = current.pinned ? l("Follow active sample","跟随当前样本") : l("Pin this sample","固定此样本");
  const close = l("Close panel","关闭面板");
  const recorded = l("At acquisition","采集时");
  return <aside className="cy-panel" ref={node} aria-label={title} tabIndex={-1}
    data-record-id={id} data-record-page={current.page} data-pinned={!!current.pinned}
    style={pos?{left:pos.x,top:pos.y,right:"auto"}:undefined}
    onKeyDown={event=>{
      event.stopPropagation();
      if(event.key==="Escape"){event.preventDefault();change();}
    }}>
    <header>
      <strong onPointerDown={e=>{
        if(e.button!==0 || !e.isPrimary)return;
        const rect=node.current!.getBoundingClientRect();
        moving.current={id:e.pointerId,x:e.clientX-rect.left,y:e.clientY-rect.top};
        e.currentTarget.setPointerCapture(e.pointerId);
      }} onPointerMove={e=>{
        const drag=moving.current;
        if(drag && drag.id===e.pointerId)
          move(keepVisible(node.current!,{x:e.clientX-drag.x,y:e.clientY-drag.y}));
      }} onLostPointerCapture={()=>{moving.current=undefined;}} onDoubleClick={()=>move(undefined)}>{title}</strong>
      <button aria-label={pin} title={pin} disabled={!sample && !current.pinned} aria-pressed={!!current.pinned}
        onClick={()=>change({page:current.page,pinned:current.pinned?undefined:sample?.id})}>
        {current.pinned?<PinOff size={13}/>:<Pin size={13}/>}</button>
      <button aria-label={close} title={close} onClick={()=>change()}><X size={14}/></button>
    </header>
    <div className="cy-source">
      <b title={sample?.name}>{sample?[sample.location?.well,sample.name,sample.id].filter(Boolean).join(" · "):id}</b>
      <small>{recorded}</small>
    </div>
    <div className="cy-pages">
      <button aria-pressed={current.page==="status"} onClick={()=>change({...current,page:"status"})}>{status}</button>
      <button aria-pressed={current.page==="device"} onClick={()=>change({...current,page:"device"})}>{info}</button>
    </div>
    <div className="cy-scroll" tabIndex={0}>
      {!sample?<p role="status">{l("Sample unavailable","样本不可用")}</p>
        :!ready?<p role="status">{l("Reading…","读取中…")}</p>
        :!ready.record?<p role="alert">{l("Could not verify record","未能核对记录")}
          <button onClick={()=>{set(undefined);retry(n=>n+1);}}>{l("Retry","重试")}</button></p>
        :<Readings sample={sample} record={ready.record} page={current.page} l={l}/>}
    </div>
  </aside>;
}
function keepVisible(el:HTMLElement,p:Point):Point {
  return {x:Math.max(4,Math.min(p.x,window.innerWidth-el.offsetWidth-4)),
    y:Math.max(4,Math.min(p.y,window.innerHeight-el.offsetHeight-4))};
}
function Readings({sample,record,page,l}:{sample:Sample;record:SampleDetail;page:InstrumentView["page"];l:(en:string,cn:string)=>string}) {
  const groups=instrumentGroups(sample,record,page,l);
  const missing=l("Not recorded","未记录");
  let n=0;
  return <table>
    <thead><tr><th>#</th><th>{l("Parameter","参数")}</th><th>{l("Value","数值")}</th></tr></thead>
    {groups.map(section=><tbody key={section.title}>
      <tr className="cy-section"><th scope="rowgroup" colSpan={section.rows.length?3:2}>{section.title}</th>
        {!section.rows.length&&<td>{missing}</td>}
      </tr>
      {section.rows.map(({label,value,field})=><tr key={label}>
        <td>{++n}</td><th scope="row" title={field}>{label}</th>
        <td title={value===undefined?missing:String(value)} data-field={field}>
          {typeof value==="number"?formatNumber(value,3):value??"—"}
        </td>
      </tr>)}
    </tbody>)}
  </table>;
}
