import {useState} from "react";
import {ChevronLeft,ChevronRight,ExternalLink,TestTube,TriangleAlert} from "lucide-react";
import {acquisitionPage} from "./acquisition-selection";
import type {rawCapacity} from "./ncf-opening";
import type {RawInventory, RawRecord} from "./raw-inventory";
import {recordName} from "./raw-inventory";
import type {Tube} from "./library";

export type RawPanel = {
  inventory:RawInventory; disabled:boolean; loadRemaining:()=>void; open:(tube:Tube)=>void;
  capacity:ReturnType<typeof rawCapacity>;
};

export function RawTools({panel,zh,filter,search}:{
  panel:RawPanel; zh:boolean; filter:string; search:(value:string)=>void;
}){
  const {remaining,batch}=panel.capacity;
  const next=batch.length;
  return <div className="studio-sample-tools raw-search" data-pending={remaining>0 || undefined}>
    <input type="search" aria-label={zh?"搜索采集记录":"Find acquisition"} placeholder={zh?"样本、SD 或标本":"Sample, SD or specimen"}
      value={filter} onChange={e=>search(e.target.value)} onKeyDown={e=>{if(e.key==="Escape")search("")}}/>
    {next>0 && !filter.trim() && <button type="button" title={next===remaining ? (zh?"载入其余可用记录":"Load remaining available records")
      : (zh?"按原始顺序分批载入剩余采集":"Load the next batch in source order")}
      disabled={panel.disabled} onClick={panel.loadRemaining}>
      {next===remaining ? (zh?"载入剩余":"Load remaining") : (zh?"载入下一批":"Load next")} ({next})
    </button>}
  </div>;
}

// Only records without workspace identities need their own controls. Imported
// samples keep the same selection, drag, context menu and analysis as FCS.
export function PendingAcquisitions({panel,zh,rows}: {
  panel:RawPanel; zh:boolean; rows:RawRecord[];
}){
  const [requested,setPage]=useState(0);
  const {visible,page,pages,offset}=acquisitionPage(rows,requested);
  return <>
    {pages>1 && <div className="raw-pager">
      <button type="button" disabled={!page} onClick={()=>setPage(page-1)}
        aria-label={zh?"上一页采集记录":"Previous acquisitions"}><ChevronLeft size={14}/></button>
      <span role="status">{offset+1}–{offset+visible.length} / {rows.length}</span>
      <button type="button" disabled={page===pages-1} onClick={()=>setPage(page+1)}
        aria-label={zh?"下一页采集记录":"Next acquisitions"}><ChevronRight size={14}/></button>
    </div>}
    {visible.map(({tube,unavailable},i)=>{
    const name=recordName(panel.inventory.file,tube);
    const separate=!panel.capacity.fits(tube);
    const state=unavailable?(tube.error || (zh?"不可用":"Unavailable")):separate
      ? (zh?"为控制内存，在新标签页打开":"Open in a new tab to limit memory use"):(zh?"点按载入":"Click to load");
    const label=["SD "+tube.id,name,state,!unavailable && tube.events.toLocaleString(zh?"zh-CN":"en-US")+(zh?" 事件":" events")].filter(Boolean).join(" · ");
    return <div key={tube.id+"-"+i} className="raw-row">
      <button type="button" data-sd={tube.id} aria-label={label} title={label}
        disabled={panel.disabled||unavailable} data-unavailable={unavailable}
        onClick={()=>panel.open(tube)}>
        {unavailable?<TriangleAlert size={13}/>:separate?<ExternalLink size={13}/>:<TestTube size={14}/>}
        <b><span className="sample-sd">SD {tube.id} · </span>{name}</b>
      </button>
    </div>;
  })}</>;
}
