import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { useI18n } from "./i18n";
import { formatNumber } from "./display-number";
import { applyPlannedMatrices, cancelPlannedMatrices, importOrganized, previewPlannedMatrices } from "./bridge";
import type { MatrixImport } from "./matrix-import";
import type { MatrixBinding, PlannedMatrix } from "./planned-matrix";
import "./styles/MatrixImportReview.css";

export function MatrixCells({value,indices}:{value:PlannedMatrix;indices?:number[]}) {
  const {locale}=useI18n();
  const zh=locale==="zh-CN";
  return <div className="planned-matrix"><table>
    <thead><tr><th>{zh?"源 → 接收 %":"From → To %"}</th>{value.parameters.map((c,i)=>
      <th key={c.name} title={c.label}>{c.name}{indices && <small> · P{indices[i]+1}</small>}</th>)}</tr></thead>
    <tbody>{value.parameters.map((c,i)=><tr key={c.name}><th title={c.label}>{c.name}</th>
      {value.matrix.map((row,j)=><td key={j} title={String(row[i]*100)}>{formatNumber(row[i]*100)}</td>)}
    </tr>)}</tbody>
  </table></div>;
}
type Review = {input:MatrixImport; matches:(MatrixBinding|null)[]; resolve:(ids:string[]|null)=>void};

function Confirmation({input,matches,resolve}:Review) {
  const {locale}=useI18n();
  const l=(en:string,cn:string)=>locale==="zh-CN"?cn:en;
  const dialog=useRef<HTMLDialogElement>(null);
  const [chosen,select]=useState(new Set<string>());
  const [current,show]=useState(matches.findIndex(m=>m!==null));
  const reasons={
    source:l("Incomplete matrix","矩阵不完整"),
    protected:l("Control, linked or protected data","对照、关联或受保护数据"),
    channel:l("Channel, marker or range mismatch","通道、标记或量程不符"),
    gain:l("Gain or voltage mismatch","增益或电压不符"),
    file:l("Check FCS compensation","检查文件补偿设置"),
    already:l("Matrix already matches","文件矩阵已匹配"),
  };
  const canSelect=matches.flatMap((m,i)=>m&&!m.unavailable&&!m.replace?[input.planned[i].id]:[]);
  const all=canSelect.every(id=>chosen.has(id));
  const cancel=()=>resolve(null);
  useLayoutEffect(()=>{const d=dialog.current!; d.showModal(); return ()=>d.close()},[]);
  return createPortal(<dialog ref={dialog} className="tree-command-dialog matrix-import" aria-labelledby="matrix-import-title"
    onCancel={e=>{e.preventDefault();cancel()}} onKeyDown={e=>e.stopPropagation()}>
    <header><strong id="matrix-import-title">{l("Review compensation","核对补偿矩阵")}</strong>
      <button type="button" onClick={cancel} aria-label={l("Close","关闭")}><X size={14}/></button></header>
    <section>
      <div className="matrix-review-hint">{l("Check a sample to apply its template matrix. Unchecked samples keep FCS settings.",
        "勾选后使用模板矩阵。未勾选的样本沿用 FCS 设置。")}</div>
      {canSelect.length>1 && <label className="matrix-review-all"><input type="checkbox" checked={all}
        onChange={e=>{
          const next=new Set(chosen);
          canSelect.forEach(id=>e.target.checked?next.add(id):next.delete(id));
          select(next);
        }}/>{l("Select matches without a file matrix","全选匹配且文件无矩阵的样本")}</label>}
      <div className="matrix-review-list">
        {matches.map((m,i)=>{if(!m)return null;
          const r=input.planned[i], title=[r.location?.well,r.name].filter(Boolean).join(" · ");
          const status=m.unavailable?[m.parameter,reasons[m.unavailable]].filter(Boolean).join(" · "):
            [m.replace?l("Replace FCS matrix","替换文件矩阵"):l("Channels matched","通道匹配"),
              m.unknown?l("Gain unverified","增益未完全核实"):""].filter(Boolean).join(" · ");
          return <div key={r.id} className={current===i?"viewed":""}>
            <input type="checkbox" aria-label={title} disabled={!!m.unavailable} checked={chosen.has(r.id)}
              onChange={e=>{const next=new Set(chosen);if(e.target.checked)next.add(r.id);else next.delete(r.id);select(next);show(i)}}/>
            <button type="button" onClick={()=>show(i)} aria-pressed={current===i}>
              <b>{title}</b><span>{input.files[i].name}</span>
              <span className={m.unavailable||m.replace||m.unknown?"matrix-review-caution":""}>{status}</span>
            </button>
          </div>})}
      </div>
      {current>=0&&<MatrixCells value={input.planned[current].plannedMatrix!} indices={matches[current]?.indices}/>}
    </section>
    <footer>
      <span>{l("Use template","沿用模板")} · {chosen.size} / {input.files.length}</span>
      <button type="button" onClick={cancel}>{l("Cancel","取消")}</button>
      <button type="button" className="matrix-import-confirm" onClick={()=>resolve([...chosen])}>
        {chosen.size?l("Import & apply","导入并应用"):l("Import without template matrix","不带模板矩阵导入")}</button>
    </footer>
  </dialog>,document.body);
}

// The parent dialog remains locked through review and commit. The ticket
// never enters a project or moves to another file selection.
export function useMatrixImport(stale:boolean) {
  const [review,set]=useState<Review>();
  const token=useRef<string|undefined>(undefined);
  const waiting=useRef<Review["resolve"]|undefined>(undefined);
  const discard=()=>{
    const id=token.current;
    token.current=undefined;
    if(id) void cancelPlannedMatrices(id).catch(()=>{});
    waiting.current?.(null);
    waiting.current=undefined;
  };
  useLayoutEffect(()=>discard,[]);
  useLayoutEffect(()=>{if(stale){discard();set(undefined)}},[stale]);
  const check=async(input:MatrixImport)=>{
    if(!input.planned.some(r=>r.plannedMatrix))return ()=>importOrganized(input);
    const id=token.current=crypto.randomUUID();
    const matches=await previewPlannedMatrices(id,input);
    if(token.current!==id)return;
    const ids=await new Promise<string[]|null>(resolve=>{
      waiting.current=resolve;
      set({input,matches,resolve});
    });
    if(token.current!==id)return;
    waiting.current=undefined;
    set(undefined);
    if(ids)return ()=>applyPlannedMatrices(id,ids);
  };
  return { check, discard, dialog: review && <Confirmation {...review}/> };
}
