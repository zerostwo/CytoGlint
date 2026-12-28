import { useState } from "react";
import { useI18n } from "./i18n";
import { qcChannelSet } from "./qc-channel-set";
import type { Sample } from "./types";
import type { QcOptions } from "./smart-preview";

export default function QcChannels({sample,value,change,reset}:{
  sample:Sample;value:QcOptions;change:(selected:number[])=>void;reset:()=>void;
}) {
  const {locale}=useI18n();
  const zh=locale==="zh-CN";
  const [query,search]=useState("");
  const names=sample.source_original_channels??sample.original_channels;
  const {all,visible,current,area,height,width}=qcChannelSet(sample,value.time,query);
  const selected=new Set(value.channels);
  const inView=visible.filter(i=>selected.has(i)).length;
  const toggle=(indices:number[],checked:boolean)=>{
    for (const i of indices) {
      if(checked)selected.add(i);
      else selected.delete(i);
    }
    change(all.filter(i=>selected.has(i)));
  };
  const choices=[
    ["plot",zh?"当前图":"Current plot",current],
    ["area",zh?"面积 (-A)":"Area (-A)",area],
    ["height",zh?"高度 (-H)":"Height (-H)",height],
    ["width",zh?"宽度 (-W)":"Width (-W)",width],
  ] as const;
  return <>
    <div className="smart-channel-tools">
      <input type="search" value={query}
        placeholder={zh?"通道或标记":"Channel or marker"}
        aria-label={zh?"查找通道":"Find channel"} onChange={e=>search(e.target.value)}/>
      <select data-qc-select="" aria-label={zh?"选取通道组":"Select channels"} value=""
        onChange={e=>{
          const key=e.target.value;
          if(key==="reset")reset();
          else if(key==="matched")change(visible);
          else change(key==="all"?all:choices.find(([k])=>k===key)?.[2]??[]);
          search("");
        }}>
        <option disabled value="">{zh?"选取通道":"Select channels"}</option>
        <option value="all">{zh?"全部":"All"} ({all.length})</option>
        {query.trim() && <option value="matched" disabled={!visible.length}>{zh?"仅搜索结果":"Matches only"} ({visible.length})</option>}
        {choices.map(([k,title,indices])=>indices.length>0 && <option key={k} value={k}>{title} ({indices.length})</option>)}
        <option value="none">{zh?"全不选":"Clear selection"}</option>
        <option value="reset">{zh?"恢复质控默认值":"Reset QC defaults"}</option>
      </select>
      <span>{value.channels.length} / {all.length}</span>
    </div>
    <div className="smart-channels">
      {visible.length>0 ? <label>
        <input type="checkbox" checked={inView===visible.length}
          ref={n=>{if(n)n.indeterminate=!!inView&&inView<visible.length}}
          onChange={e=>toggle(visible,e.target.checked)}/>
        {query.trim()?(zh?"匹配项":"Matches"):(zh?"全选":"All")}
      </label> : <span>{zh?"没有匹配的通道":"No matching channels"}</span>}
      {visible.map(i=>{
        const {name,label}=names[i];
        const full=label && label!==name ? name+" · "+label:name;
        return <label key={i} title={full}>
          <input type="checkbox" checked={selected.has(i)} onChange={e=>toggle([i],e.target.checked)}/>
          {query.trim()?full:name}
        </label>;
      })}
    </div>
  </>;
}
