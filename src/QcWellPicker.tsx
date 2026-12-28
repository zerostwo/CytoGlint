import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Activity, Play, X } from "lucide-react";
import type { PlateTarget } from "./ncf-qc";
import { formatNumber } from "./display-number";

type Props = {
  targets: PlateTarget[];
  active?: string;
  zh: boolean;
  initial?: PlateTarget[];
  start: (samples:PlateTarget[])=>void;
  close: ()=>void;
};

export default function QcWellPicker({targets, initial, active, zh, start, close}:Props) {
  const l = (en:string,cn:string) => zh ? cn : en;
  const el = useRef<HTMLDialogElement>(null);
  const [picked,setPicked] = useState(()=>new Set((initial??targets).map(t=>t.id)));
  const current = targets.find(t=>t.id===active);
  const multiPlate=new Set(targets.map(t=>t.location.plate)).size>1;
  const selected = targets.filter(t=>picked.has(t.id));
  const groupIds = [...new Set(targets.map(t=>t.tube.group))];
  const groups = groupIds.map(group=>targets.filter(t=>t.tube.group===group));
  useLayoutEffect(()=>{
    const dialog = el.current!;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  function select(group:PlateTarget[]) {
    setPicked(new Set(group.map(t=>t.id)));
  }
  function checkbox(list:PlateTarget[], label:string) {
    const all = list.every(t=>picked.has(t.id));
    return <input type="checkbox" aria-label={label} checked={all}
      ref={node=>{if(node)node.indeterminate=!all && list.some(t=>picked.has(t.id))}}
      onChange={()=>{
        const result=new Set(picked);
        for (const t of list) all?result.delete(t.id):result.add(t.id);
        setPicked(result);
      }}/>;
  }
  return createPortal(
    <dialog className="ff-preferences qc-batch qcb-picker" ref={el} aria-labelledby="qc-pick-title"
      onKeyDown={e=>e.stopPropagation()} onCancel={e=>{e.preventDefault();close()}}>
      <header><Activity size={15}/><strong id="qc-pick-title">{l("Batch QC","批量质控")}</strong>
        <span>{l("NCF · Original events","NCF · 原始事件")}</span>
        <button aria-label={l("Close","关闭")} onClick={close}><X size={15}/></button></header>
      <section className="qcb-top">
        <strong role="status">{l("Selected","已选")} {selected.length}/{targets.length}</strong>
        <button className="button compact" onClick={()=>select(targets)}>{l("All","全部")}</button>
        {current&&<button className="button compact qcb-current" onClick={()=>select([current])}>{l("Current","当前孔")} {current.tube.well}</button>}
        {current&&groups.length>1&&<button className="button compact qcb-group" onClick={()=>select(targets.filter(t=>t.tube.group===current.tube.group))}>{l("Same group","同组")}</button>}
        <button className="button compact" onClick={()=>select([])}>{l("Clear","清空")}</button>
      </section>
      <section className="qcb-scroll">
        <table>
          <thead><tr><th>{checkbox(targets,l("Select all wells","选择全部孔"))}</th><th>{l("Sample","样本")}</th><th>{multiPlate?l("Plate / Well","板 / 孔"):l("Well","孔位")}</th><th>SD</th><th>{l("Events","事件数")}</th></tr></thead>
          {groups.map((list,i)=>{
            const name = groupIds[i] || l("Ungrouped","未分组");
            return <tbody key={groupIds[i]}>
              <tr className="qcb-heading"><td>{checkbox(list,name)}</td>
                <th colSpan={4} scope="rowgroup"><button title={l("Only this group","仅选此组")} onClick={()=>select(list)}>{name} · {list.length}</button></th></tr>
              {list.map(t=><tr key={t.id} data-sample={t.id} aria-current={t.id===active}>
                <td>{checkbox([t], t.tube.well+" · "+t.name+" · SD "+t.id)}</td>
                <th scope="row" title={t.name}>{t.tube.displayName||t.tube.name}</th>
                <td>{multiPlate && t.location.plate+" / "}{t.tube.well}</td><td>{t.id}</td><td>{formatNumber(t.events,0)}</td>
              </tr>)}
            </tbody>;
          })}
        </table>
      </section>
      <footer>
        <span>{l("Original events · Current well stays open","原始事件 · 保持当前孔")}</span>
        <button onClick={close}>{l("Cancel","取消")}</button>
        <button className="qcb-save qcb-start" disabled={!selected.length} onClick={()=>start(selected)}>
          <Play size={13}/>{l("Check","开始检查")} · {selected.length}</button>
      </footer>
    </dialog>,document.body);
}
