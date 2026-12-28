import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, X } from "lucide-react";
import { matchTubes } from "./scope-book";
import { choicesFor, matrixDetail, sameTarget, type LinkTarget } from "./report-link";
import { resolveScopeObjects, type ObjectPlan } from "./scope-objects";
import type { ReportSelection } from "./report-objects";
import type { ReportLayout } from "./report-layout";
import type { Sample } from "./types";
import "./styles/ReportLinkDialog.css";
import "./styles/ScopeObjectDialog.css";

export type ObjectTarget = { sample:Sample; label:string; links:LinkTarget[] };
export function ScopeObjectDialog({plan, targets, zh, scoped, file, layout, page, cancel, insert}: {
  plan:ObjectPlan; targets:ObjectTarget[]; zh:boolean; scoped:boolean; file:boolean;
  layout:ReportLayout; page:number; cancel:()=>void; insert:(pick:ReportSelection,append:boolean)=>void;
}) {
  const canAppend=layout.pages.length+plan.order.length<=200;
  const currentFits=page+plan.order.length<=200 &&
    plan.order.every((group,i)=>group.length+(layout.pages[page+i]?.length ?? 0)<=120);
  const [append,setAppend]=useState(canAppend && (!currentFits ||
    plan.order.some((group,i)=>group.length && layout.pages[page+i]?.length)));
  const dialog=useRef<HTMLDialogElement>(null);
  const l=(en:string, cn:string)=>zh?cn:en;
  const match=(how:"name"|"order")=>matchTubes(plan.parts,targets.map(({sample:s},index)=>({
    id:s.id, index, name:s.display_name || s.name,
  })),how);
  const [choices,choose]=useState(()=>match("name"));
  const [links,link]=useState(new Map<string,LinkTarget>());
  function reset(how:"name"|"order") {
    choose(match(how));
    link(new Map());
  }
  const rows = useMemo(()=>{
    const used=new Map<string,number>();
    for(const id of choices.values()) if(id) used.set(id,(used.get(id)??0)+1);
    const catalog=new Map(targets.map(t=>[t.sample.id,t]));
    return plan.parts.map(part=>{
      const id=choices.get(part.id)||"";
      const duplicate=(used.get(id)??0)>1;
      const target=catalog.get(id);
      const sets=choicesFor(part.slots,target?.links ?? []);
      const selected=sets.map((list,j)=>{
        const pick=links.get(part.id+"-"+j);
        return pick && list.includes(pick) ? pick : undefined;
      });
      return {part,id,duplicate,target,sets,selected};
    });
  },[choices,links,plan,targets]);
  const preview=useMemo(()=>{
    if (append ? !canAppend : !currentFits)
      return {error:l("Up to 200 pages, 120 objects per page.","最多 200 页，每页 120 个对象。")};
    if (rows.some(row=>row.duplicate))
      return {error:l("Target used twice. Choose different samples.","目标管重复，请分别选择。")};
    if (rows.some(row=>!row.target))
      return {error:l("Choose a target for every sample.","请补全对应样本。")};
    if (rows.some(row=>row.sets.some((set,i)=>!set.length && row.part.slots[i].description.kind==="matrix")))
      return {error:l("Check the auto compensation source and detector order.","请检查自动补偿来源和通道顺序。")};
    if (rows.some(row=>row.sets.some(set=>!set.length)))
      return {error:l("No matching fit or table. Check the channel, gate and columns.","没有匹配的拟合或表。请检查通道、门和列。")};
    if (rows.some(row=>row.selected.includes(undefined)))
      return {error:l("Choose the linked results.","请选择对应的结果。")};
    try {
      const data=resolveScopeObjects(plan,targets.map(t=>t.sample),rows.map(row=>({
        id:row.id,links:row.selected as LinkTarget[],
      })),scoped,zh,file);
      return {data};
    } catch (e) {return {error:(e as Error).message};}
  },[rows,targets,scoped,file,zh,plan,append,canAppend,currentFits]);
  useLayoutEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    el.querySelector<HTMLSelectElement>('select[aria-invalid=true],select:enabled')?.focus();
    return ()=>el.close();
  },[]);
  return <dialog ref={dialog} className="report-link-dialog report-tube-dialog" aria-labelledby="tube-heading"
    onKeyDown={e=>e.stopPropagation()} onCancel={e=>{e.preventDefault();e.stopPropagation();cancel();}}>
    <header><strong id="tube-heading">{l("Match report objects","对象对应")}</strong>
      <button onClick={cancel} aria-label={l("Close","关闭")}><X size={15}/></button></header>
    <div className="rl-owner">
      <span>{plan.order.flat().length} {l("objects","个对象")} · {plan.order.length} {l("pages","页")}</span>
      {plan.parts[0].name && <>
        <button onClick={()=>reset("name")}>{l("By name","按名称")}</button>
        <button onClick={()=>reset("order")}>{l("By order","按顺序")}</button>
      </>}
    </div>
    <div className="rl-list">
      {rows.map(({part,id,duplicate,target,sets,selected})=><div key={part.id} className="rl-tube">
        <label>
          <strong>{part.name ? "#"+(part.index+1)+" · "+part.name : l("Sample","样本")}</strong>
          <ArrowRight size={14}/>
          <select data-object-source={part.index} value={id} title={target?.label} aria-invalid={!target || duplicate}
            onChange={e=>{
              choose(new Map(choices).set(part.id,e.currentTarget.value));
              const next=new Map(links);
              part.slots.forEach((_,i)=>next.delete(part.id+"-"+i));
              link(next);
            }}>
            <option value="">{l("Choose sample…","选择样本…")}</option>
            {targets.map(({sample,label},k)=><option key={sample.id} value={sample.id}>#{k+1} · {label}</option>)}
          </select>
        </label>
        {part.slots.map(({description:d},i)=>{
          const options=sets[i], key=part.id+"-"+i;
          const pick=selected[i];
          return <label key={i} data-link-kind={d.kind}>
            <span title={d.kind==="matrix" ? matrixDetail(d,zh) : undefined}><strong>{d.name}</strong><small>{d.kind==="matrix" ? matrixDetail(d,zh) : d.kind==="fit" ? [d.model,d.parameter,d.marker,d.path.join(" › ")].filter(Boolean).join(" · ") : l("Linked table","链接表")}</small></span>
            <ArrowRight size={14}/>
            <select value={pick ? options.indexOf(pick) : ""} title={pick?.label} disabled={!options.length}
              onChange={e=>{
                const next=new Map(links),value=e.currentTarget.value;
                if(value==="") next.delete(key); else next.set(key,options[Number(value)]);
                link(next);
              }}>
              <option value="">{!target ? l("Choose sample first","先选择样本") : !options.length ? l("No match","无匹配")
                : d.kind==="matrix" ? l("Choose matrix…","选择矩阵…") : d.kind==="fit" ? l("Choose fit…","选择拟合…") : l("Choose linked table…","选择链接表…")}</option>
              {options.map((t,j)=><option key={j} value={j} disabled={selected.some((s,k)=>s && k!==i && sameTarget(t,s))}>
                {j+1} · {t.label}</option>)}
            </select>
          </label>;
        })}
      </div>)}
    </div>
    <small role="status" data-invalid={!!preview.error}>{preview.error || l("Uses target data. Text and pictures are kept.","使用目标数据，文字和图片原样保留。")}</small>
    <footer>
      <label className="rl-append"><input type="checkbox" checked={append}
        disabled={!canAppend || !currentFits} onChange={e=>setAppend(e.currentTarget.checked)}/>
        {l("Append pages","追加新页")}</label>
      <button onClick={cancel}>{l("Cancel","取消")}</button>
      <button className="rl-apply" disabled={!preview.data} onClick={()=>preview.data && insert(preview.data,append)}>
        {l("Insert","插入")}</button></footer>
  </dialog>;
}
