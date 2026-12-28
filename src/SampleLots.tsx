import { useState } from "react";
import { FlaskConical } from "lucide-react";
import { qcParticles, activeReagentLots, isExpiredLot, type ReagentLot } from "./reagent-lots";
import { ReagentLots } from "./ReagentLots";
import "./styles/SampleLots.css";

export function LotSettings({zh, onSave, disabled}:{
  zh:boolean; onSave?:(lots:ReagentLot[])=>void; disabled?:boolean;
}) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" disabled={disabled} className="lot-open" data-reagent-lots="" aria-haspopup="dialog"
      onClick={()=>setOpen(true)}>
      <FlaskConical size={13}/>{zh?"试剂批号…":"Reagent lots…"}
    </button>
    {open && <ReagentLots zh={zh} close={()=>setOpen(false)} onSave={onSave}/>}
  </>;
}

export function useSampleLots(zh:boolean, newPlan:boolean, disabled:boolean) {
  const [active, setActive]=useState(()=>activeReagentLots());
  // Capture the selection shown to the operator. A storage change in another
  // tab cannot relabel a batch on the way from preview to import.
  const [enabled, setEnabled]=useState(()=>new Set(newPlan?active.filter(l=>!isExpiredLot(l)).map(l=>l.type):[]));
  const lots=active.filter(l=>enabled.has(l.type));
  function save(next:ReagentLot[]) {
    setActive(next);
    setEnabled(new Set(next.filter(l=>!isExpiredLot(l)).map(l=>l.type)));
  }
  const selector = <div className="sample-lot-row">
    <LotSettings zh={zh} disabled={disabled} onSave={save}/>
    {active.map(lot=>{
      const expired=isExpiredLot(lot);
      const title = [lot.type,lot.id,lot.expires,lot.file].filter(Boolean).join(" · ");
      return <label data-expired={expired} key={lot.type} title={title}>
        <input type="checkbox" disabled={disabled} checked={enabled.has(lot.type)}
          onChange={e=>{
            const next=new Set(enabled);
            if(e.target.checked)next.add(lot.type);else next.delete(lot.type);
            setEnabled(next);
          }}/>
        <span>{zh && lot.type===qcParticles?"质控微球":lot.type} · <bdi>{lot.id}</bdi></span>
        {expired && <em>{zh?"已过期":"Expired"}</em>}
      </label>;
    })}
    {active.length>0 && <small>{zh?"勾选后写入样本关键字":"Check to add as sample keywords"}</small>}
  </div>;
  return { lots, selector, available:active.length>0 };
}
