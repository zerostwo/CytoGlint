import {useEffect, useRef, useState, type ReactNode, type MouseEvent} from "react";
import {ChevronRight, TriangleAlert} from "lucide-react";
import type {RawInventory} from "./raw-inventory";
import {recordName,remainingRecords} from "./raw-inventory";
import type {Tube} from "./library";
import type {Sample} from "./types";

export type RawPanel = {
  inventory:RawInventory; disabled:boolean; loadRemaining:()=>void; open:(tube:Tube)=>void;
};

export function RawTabs({panel, zh, all, change, total}: {
  panel:RawPanel; zh:boolean; all:boolean; change:(all:boolean)=>void; total:number;
}){
  const {file,rows,loaded}=panel.inventory;
  const count=zh?("已载入 "+loaded+" / "+rows.length+" 条采集记录"):(loaded+" of "+rows.length+" acquisitions loaded");
  return <div className="raw-tabs" role="group" aria-label={count}>
    <button type="button" title={file.path+" · "+count} aria-pressed={all} onClick={()=>change(true)}>
      {zh?"全部":"All"} <b>{rows.length}</b>
    </button>
    <button type="button" title={count} aria-pressed={!all} onClick={()=>change(false)}>
      {total===loaded?(zh?"已载入":"Loaded"):(zh?"工作区":"Workspace")} <b>{total}</b>
    </button>
  </div>;
}

export function RawTools({panel,zh,filter,search}:{
  panel:RawPanel; zh:boolean; filter:string; search:(value:string)=>void;
}){
  const remaining=remainingRecords(panel.inventory).length;
  return <div className="studio-sample-tools raw-search">
    <input type="search" aria-label={zh?"搜索采集记录":"Find acquisition"} placeholder={zh?"样本名或 SD":"Sample name or SD"}
      value={filter} onChange={e=>search(e.target.value)}/>
    <button type="button" title={zh?"载入全部可用记录，跳过已载入的样本":"Load all available records, skipping open samples"}
      disabled={panel.disabled || !remaining} onClick={panel.loadRemaining}>
      {zh?"全部载入":"Load all"} ({remaining})
    </button>
  </div>;
}

export function RawSamples({panel,zh,filter,samples,analysis,context}: {
  panel:RawPanel; zh:boolean; filter:string; samples:Sample[]; analysis:(sample:Sample)=>ReactNode;
  context:(event:MouseEvent<HTMLElement>,sample:Sample)=>void;
}){
  const {file,active,rows}=panel.inventory;
  const list=useRef<HTMLDivElement>(null);
  const [expanded,expand]=useState<string>();
  const search=filter.trim().toLowerCase();
  const byId=new Map(samples.map(sample=>[sample.id,sample]));
  useEffect(()=>{
    list.current?.querySelector('[aria-current=true]')?.scrollIntoView({block:"nearest"});
  },[active?.tube.id,search]);
  const items=rows.map((row,i)=>{
    const {tube,sampleId,unavailable}=row;
    const sample=sampleId?byId.get(sampleId):undefined;
    const name=recordName(file,tube,sample?.name);
    const label="SD "+tube.id+" · "+name;
    if(search && !label.toLowerCase().includes(search))return null;
    const state=unavailable?(tube.error || (zh?"不可用":"Unavailable")):
      sample?(zh?"已载入":"Loaded"):(zh?"点按载入":"Click to load");
    const shown=sample && expanded===sampleId;
    return <div key={tube.id+"-"+i}>
      <div className="raw-row" data-active={row===active}>
        {sample ? <button type="button" aria-expanded={!!shown}
          title={zh?"查看样本分析":"Sample analysis"} onClick={()=>expand(shown?undefined:sampleId)}>
          <ChevronRight size={12} aria-hidden/>
        </button> : <span>{unavailable&&<TriangleAlert size={11}/>}</span>}
        <button type="button" data-sd={tube.id} aria-current={row===active||undefined}
          aria-label={label+" · "+state} title={label+" · "+state}
          disabled={panel.disabled||unavailable} data-unavailable={unavailable}
          onContextMenu={sample?event=>context(event,sample):undefined}
          onClick={()=>{if(active!==row)panel.open(tube)}}>
          <span>{tube.id}</span><b>{name}</b><span>{unavailable?"—":tube.events.toLocaleString(zh?"zh-CN":"en-US")}</span>
        </button>
      </div>
      {sample && shown && <div className="experiment-sample raw-analysis">{analysis(sample)}</div>}
    </div>;
  });
  return <>
    <div className="studio-columns raw-columns"><span>SD</span><span>{zh?"样本":"Sample"}</span><span>{zh?"事件":"Events"}</span></div>
    <div className="experiment-tree raw-list" ref={list} onKeyDown={e=>{
      if(!e.key.startsWith("Arrow")||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey)return;
      const targets=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-sd]:enabled"));
      const index=targets.indexOf(e.target as HTMLButtonElement);
      if(index<0 || (e.key!=="ArrowUp" && e.key!=="ArrowDown"))return;
      e.preventDefault();
      targets[index+(e.key==="ArrowUp"?-1:1)]?.focus();
    }}>
      {items.some(Boolean)?items:<p className="studio-empty">{zh?"未找到记录":"No matching acquisitions"}</p>}
    </div>
  </>;
}
