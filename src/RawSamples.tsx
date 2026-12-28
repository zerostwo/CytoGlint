import {TestTube,TriangleAlert} from "lucide-react";
import type {RawInventory, RawRecord} from "./raw-inventory";
import {recordName,remainingRecords} from "./raw-inventory";
import type {Tube} from "./library";

export type RawPanel = {
  inventory:RawInventory; disabled:boolean; loadRemaining:()=>void; open:(tube:Tube)=>void;
};

export function RawTools({panel,zh,filter,search}:{
  panel:RawPanel; zh:boolean; filter:string; search:(value:string)=>void;
}){
  const remaining=remainingRecords(panel.inventory).length;
  return <div className="studio-sample-tools raw-search">
    <input type="search" aria-label={zh?"搜索采集记录":"Find acquisition"} placeholder={zh?"样本、SD 或标本":"Sample, SD or specimen"}
      value={filter} onChange={e=>search(e.target.value)} onKeyDown={e=>{if(e.key==="Escape")search("")}}/>
    {remaining>0 && <button type="button" title={zh?"载入其余可用记录":"Load remaining available records"}
      disabled={panel.disabled} onClick={panel.loadRemaining}>
      {zh?"载入剩余":"Load remaining"} ({remaining})
    </button>}
  </div>;
}

// Only records without workspace identities need their own controls. Imported
// samples keep the same selection, drag, context menu and analysis as FCS.
export function PendingAcquisitions({panel,zh,rows}: {
  panel:RawPanel; zh:boolean; rows:RawRecord[];
}){
  return <>{rows.map(({tube,unavailable},i)=>{
    const name=recordName(panel.inventory.file,tube);
    const state=unavailable?(tube.error || (zh?"不可用":"Unavailable")):(zh?"点按载入":"Click to load");
    const label=["SD "+tube.id,name,state,!unavailable && tube.events.toLocaleString(zh?"zh-CN":"en-US")+(zh?" 事件":" events")].filter(Boolean).join(" · ");
    return <div key={tube.id+"-"+i} className="raw-row">
      <button type="button" data-sd={tube.id} aria-label={label} title={label}
        disabled={panel.disabled||unavailable} data-unavailable={unavailable}
        onClick={()=>panel.open(tube)}>
        {unavailable?<TriangleAlert size={13}/>:<TestTube size={14}/>}
        <b><span className="sample-sd">SD {tube.id} · </span>{name}</b>
      </button>
    </div>;
  })}</>;
}
