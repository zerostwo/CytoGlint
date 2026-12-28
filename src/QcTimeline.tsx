import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ListFilter } from "lucide-react";
import { useI18n } from "./i18n";
import { formatNumber } from "./display-number";
import type { QcReasonReport } from "./smart-qc-export";
import type { Sample } from "./types";
import { summarizeWindows, windowAt, windowSeries, type WindowMetric, type WindowSummary } from "./qc-windows";
import { useReviewOutput, type ReviewStyle } from "./ReviewChart";
import { timelineScene, windowColors } from "./review-scene";
import "./styles/QcTimeline.css";

const perPage = 40;
const count = (n?:number) => formatNumber(n,0);
const span = (w:WindowSummary) => count(w.start+1)+"–"+count(w.end);

export default function QcTimeline({windows,sample,reasons,inspect,style}:{
  style: ReviewStyle;
  windows:WindowSummary[];
  sample:Sample;
  reasons?:QcReasonReport["reason_ranges"];
  inspect?:(event:number)=>void;
}) {
  const zh = useI18n().locale === "zh-CN";
  const l = (en:string,cn:string)=>zh?cn:en;
  const channels = sample.source_original_channels ?? sample.original_channels;
  const rows = useMemo(()=>summarizeWindows(windows,reasons),[windows,reasons]);
  const marked = useMemo(()=>rows.filter(r=>r.marked),[rows]);
  const [metric,setMetric]=useState<WindowMetric>("flags");
  const [index,select]=useState(()=>marked[0]?.index ?? 0);
  const [open,expand]=useState(false);
  const [filtered,filter]=useState(false);
  const table=useRef<HTMLDivElement>(null);
  const series=useMemo(()=>windowSeries(rows,metric,sample.events),[rows,metric,sample.events]);
  const current=rows[index] ?? rows[0];
  const w=current.window;
  const listing=filtered?marked:rows;
  const position=filtered?marked.findIndex(r=>r.index===index):index;
  const page=Math.max(0,Math.floor(position/perPage));
  let prev:typeof current | undefined;
  for (const row of marked) { if(row.index>=index)break;prev=row; }
  const next=marked.find(r=>r.index>index);
  const value=series.values[index]?.value;
  const unit=metric==="rate"?l("Events / time unit","每时间单位事件数"):l("Median · asinh(signal / 150)","中位数 · asinh(信号 / 150)");
  const flags=(row:typeof current)=>{
    const names=row.window.channels.filter(c=>c.flagged).map(c=>channels[c.channel]?.name ?? "#"+(c.channel+1));
    if(row.window.rate_flag) names.push(l("Time / rate","时间或速率"));
    if(row.bits&1) names.push(l("Nonfinite","非有限值"));
    if(row.bits&2) names.push(l("Detector limit","检测器上限"));
    return names.join(", ") || "—";
  };
  const description=flags(current);
  const valueText=span(w)+" · "+l("Flagged","标记")+" "+count(current.flagged)+" · "+description;
  const metricTitle = metric==="flags" ? l("Acquisition order","采集顺序")
    : metric==="rate" ? unit : (channels[metric]?.name ?? "#"+(metric+1))+" · "+unit;
  const output = useReviewOutput(sample.name+" - SmartQC",timelineScene(style.format,series,
    sample.name+" · SmartQC · "+l("Flagged windows","标记窗口")+" "+count(marked.length)+"/"+count(rows.length),
    metricTitle, current.index, [
      span(w), metric==="flags" ? "" : formatNumber(value),
      current.flagged==null ? "" : l("Flagged","标记")+" "+count(current.flagged),
      description==="—" ? "" : description,
    ].filter(Boolean).join(" · "), count(sample.events), zh),style);
  const move=(idx:number)=>{
    if(idx<0 || idx>=rows.length)return;
    if(!rows[idx].marked)filter(false);
    select(idx);
  };
  useEffect(()=>{
    const box=table.current;
    const target=box?.querySelector<HTMLTableRowElement>('tr[aria-current="true"]');
    if(box && target) {
      const rect=target.getBoundingClientRect(), bounds=box.getBoundingClientRect();
      if(rect.top<bounds.top+25 || rect.bottom>bounds.bottom)
        box.scrollTop+=rect.top-bounds.top-box.clientHeight/2;
    }
  },[index,open,filtered]);
  const pick=(e:React.PointerEvent<HTMLDivElement>)=>{
    const box=e.currentTarget.getBoundingClientRect();
    const pos=Math.min(sample.events-1,Math.max(0,Math.floor((e.clientX-box.left)*sample.events/box.width)));
    move(windowAt(windows,pos));
  };
  return <div className="qc-trend">
    <div className="qc-trend-tools">
      <select aria-label={l("Review by","查看指标")} value={metric}
        onChange={e=>setMetric(e.target.value==="flags"||e.target.value==="rate"?e.target.value:Number(e.target.value))}>
        <option value="flags">{l("Acquisition order","采集顺序")}</option>
        {windows.some(r=>r.rate!=null||r.rate_flag)&&<option value="rate">{l("Event rate","事件速率")}</option>}
        {windows[0].channels.map(c=>c.quantiles&&<option key={c.channel} value={c.channel}>{channels[c.channel]?.name} · {l("Median","中位数")}</option>)}
      </select>
      <span className="qc-trend-key" title={l("Orange marks a signal or rate flag for this view. Amber marks other flagged events.","橙色为当前指标的信号或速率异常，浅橙色为其他标记。")}>
        {l("Flagged windows","标记窗口")} {count(marked.length)}/{count(rows.length)}
      </span>
      <button type="button" className="icon-button" disabled={!prev}
        aria-label={l("Previous flagged window","上一个标记窗口")} title={l("Previous flagged window","上一个标记窗口")}
        onClick={()=>prev&&move(prev.index)}><ChevronLeft size={14}/></button>
      <button type="button" className="icon-button" disabled={!next}
        aria-label={l("Next flagged window","下一个标记窗口")} title={l("Next flagged window","下一个标记窗口")}
        onClick={()=>next&&move(next.index)}><ChevronRight size={14}/></button>
      {output.button}
    </div>
    <div {...output.chart} className="qc-track" role="slider" tabIndex={0} aria-label={l("Acquisition window","采集窗口")}
      aria-valuemin={1} aria-valuemax={windows.length} aria-valuenow={index+1} aria-valuetext={valueText}
      onKeyDown={e=>{
        const to:Record<string,number>={Home:0,End:rows.length-1,ArrowRight:index+1,ArrowUp:index+1,
          ArrowLeft:index-1,ArrowDown:index-1,PageUp:index-perPage,PageDown:index+perPage};
        if(!Object.hasOwn(to,e.key))return;
        e.preventDefault();e.stopPropagation();
        move(Math.max(0,Math.min(rows.length-1,to[e.key])));
      }}
      onPointerDown={e=>{
        if(e.button||!e.isPrimary)return;
        e.currentTarget.focus({preventScroll:true});e.currentTarget.setPointerCapture(e.pointerId);pick(e);
      }}
      onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))pick(e);}}
      style={{background:style.format.background}}>
      <svg viewBox="0 0 1000 40" preserveAspectRatio="none" aria-hidden="true"
        className="smart-timeline" data-metric={metric}>
        {series.paths.map((d,k)=><path key={k} fill={windowColors[k]} d={d}/>)}
        {series.trace&&<path d={series.trace} stroke={style.format.point} fill="none" strokeWidth={1.3} vectorEffect="non-scaling-stroke"/>}
      </svg>
      <i style={{left:100*w.start/sample.events+"%",width:100*(w.end-w.start)/sample.events+"%"}}/>
    </div>
    {output.popup}
    <div className="qc-trend-details" aria-live="polite">
      <b>{span(w)}</b>
      {metric!=="flags"&&<span>{unit} <b>{formatNumber(value)}</b></span>}
      {current.flagged!=null&&<span>{l("Flagged","标记")} <b>{count(current.flagged)}</b></span>}
      <span title={description}>{description}</span>
      {inspect&&current.first!=null&&<button type="button" className="button compact" data-inspect-qc=""
        onClick={()=>inspect(current.first!+1)}>{l("View event","查看事件")} {count(current.first+1)}</button>}
    </div>
    <details onToggle={e=>expand(e.currentTarget.open)}>
      <summary>{l("Acquisition windows","采集窗口")} · {count(rows.length)}</summary>
      {open&&<>
        <div className="qc-trend-tools">
          <button type="button" className="button compact" aria-pressed={filtered} disabled={!marked.length}
            onClick={()=>{if(!filtered&&!current.marked)move(marked[0].index);filter(!filtered);}}>
            <ListFilter size={13}/>{l("Flagged only","仅标记窗口")}
          </button>
          <button type="button" className="button compact" disabled={!page} onClick={()=>move(listing[(page-1)*perPage].index)}>{l("Previous","上一页")}</button>
          {page+1} / {Math.ceil(listing.length/perPage)}
          <button type="button" className="button compact" disabled={(page+1)*perPage>=listing.length}
            onClick={()=>move(listing[(page+1)*perPage].index)}>{l("Next","下一页")}</button>
        </div>
        <div className="smart-table" ref={table}>
          <table>
            <thead><tr>
              <th>{l("Events","事件")}</th>
              <th>{l("Flagged","标记")}</th>
              <th>{l("Flags","原因")}</th>
              <th title={l("Events / time unit","每时间单位事件数")}>{l("Rate","速率")}</th>
            </tr></thead>
            <tbody>{listing.slice(page*perPage,(page+1)*perPage).map(r=><tr key={r.index}
              aria-current={r.index===index} onClick={()=>move(r.index)}>
              <td><button type="button">{span(r.window)}</button></td>
              <td>{count(r.flagged)}</td>
              <td>{flags(r)}</td>
              <td>{formatNumber(r.window.rate)} {r.window.rate_flag?"⚑":""}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </>}
    </details>
  </div>;
}
