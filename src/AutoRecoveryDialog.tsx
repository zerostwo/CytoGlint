import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { RotateCcw, X } from "lucide-react";
import * as bridge from "./bridge";
import { useI18n } from "./i18n";
import { autoDependents, tubeName, type AutoRecovery } from "./auto-recovery";
import type { Workspace } from "./types";
import type { OrdinaryAggregateRequest } from "./ordinary-aggregate-draft";
import "./styles/AutoRecoveryDialog.css";

type Review = { token: string; ids:string[]; aggregate?:OrdinaryAggregateRequest };

export default function AutoRecoveryDialog(props:{
  workspace:Workspace;
  action:AutoRecovery;
  busy:boolean;
  close:()=>void;
  run:(request:()=>Promise<Workspace>,message?:string)=>Promise<boolean>;
}) {
  const {locale,diagnostic}=useI18n();
  const l=(en:string,cn:string)=>locale==="zh-CN"?cn:en;
  const { workspace:w,action:a }=useRef(props).current;
  const { close,busy,run }=props;
  const changed=props.workspace!==w || props.action!==a;
  const stale=l("Workspace changed. Reopen the preview.","工作区已变更，请重新预览。");
  const refreshing=a.mode==="refresh";
  const title=refreshing?l("Refresh auto compensation","刷新自动补偿"):l("Restore auto compensation","恢复自动补偿");
  const [review,show]=useState<Review>();
  const [error,fail]=useState("");
  const saving=useRef(false);
  const dialog=useRef<HTMLDialogElement>(null);
  const name=(id:string)=>{
    const s=w.samples.find(t=>t.id===id);
    return s?tubeName(s):id;
  };
  const message=(e:unknown)=>diagnostic(e instanceof Error?e.message:String(e));
  useLayoutEffect(()=>{
    const node=dialog.current!;
    node.showModal();
    return ()=>node.close();
  },[]);
  useEffect(()=>{
    let cancelled=false;
    async function prepare():Promise<Review>{
      if(!w.active_id || a.disabled || a.rows.some(row=>!w.samples.some(s=>s.id===row.id))) throw Error(stale);
      if(a.owner==="aggregate" && !refreshing) {
        const opening=await bridge.openOrdinaryAggregateDraft(a.id);
        const model=opening.automatic_model;
        if (!model || opening.auto_calculate || opening.specimen_id!==a.id) throw Error(stale);
        const change={model,auto_calculate:true,link:opening.link};
        const request={specimen_id:a.id,base:opening.base,preview_steps:[],change};
        const result=await bridge.previewOrdinaryAggregateDraft(request);
        if(result.state.link!==opening.link || !result.state.auto_calculate ||
           !result.affected_sample_ids.length || result.affected_sample_ids.some(id=>!w.samples.some(s=>s.id===id))) throw Error(stale);
        return { token:opening.base,ids:result.affected_sample_ids,aggregate:{...request,preview_steps:[change]} };
      }
      // The ID-based refresh/resume commands have no token parameter. Confirm
      // against the engine's whole workspace snapshot again under the app lock.
      const {base}=await bridge.openMainCompensationDraft(w.active_id);
      const ids=autoDependents(w,a.rows.map(row=>row.id)).map(s=>s.id);
      return {token:base,ids};
    }
    void prepare().then(result=>{if(!cancelled)show(result);},err=>{if(!cancelled)fail(message(err));});
    return ()=>{cancelled=true;};
  },[]);
  const disabled=busy||changed||!!error||!review||a.disabled;
  const cancel=()=>{if(!busy&&!saving.current)close();};
  const submit=async()=>{
    if(disabled || !review || saving.current) return;
    saving.current=true;
    let failure="";
    try {
      const ok=await run(async()=>{
        try {
          if(review.aggregate) return await bridge.applyOrdinaryAggregateDraft(review.aggregate);
          if(!w.active_id || (await bridge.openMainCompensationDraft(w.active_id)).base!==review.token) throw Error(stale);
          if(a.specimen) return await (refreshing?bridge.refreshOrdinarySpecimen(a.specimen):bridge.resumeOrdinaryControl(a.specimen,a.id));
          return await (refreshing?bridge.refreshAutoCompensation(a.id):bridge.resumeAutoCompensation(a.id,a.rows[0].parameters));
        } catch(e) {failure=message(e);throw e;}
      });
      if(ok)close(); else fail(failure||stale);
    } finally {saving.current=false;}
  };
  const others=review?.ids.filter(id=>!a.rows.some(row=>row.id===id))??[];
  return createPortal(
    <dialog className="ff-preferences transfer-dialog auto-recovery" ref={dialog}
      aria-labelledby="auto-recovery-title" onKeyDown={e=>e.stopPropagation()}
      onCancel={e=>{e.preventDefault();cancel()}}>
      <header>
        <strong id="auto-recovery-title"><RotateCcw size={14}/>{title}</strong>
        <button aria-label={l("Close","关闭")} onClick={cancel} disabled={busy}><X size={14}/></button>
      </header>
      <div className="mt-content">
        <strong>{a.name}</strong>
        <p>{refreshing?(a.specimen ? l("Check all controls in this specimen. Manual rows stay manual.","重新检查整个标本的所有对照，保留手动行。")
          :l("Check the saved setup again. Manual rows stay manual.","重新检查已保存的设置，保留手动行。"))
          :l("Replace the listed manual rows with automatic values.","将下列手动行恢复为自动计算值。")}</p>
        {a.reason&&<p className="alert warning">{diagnostic(a.reason)}</p>}
        <ul>{a.rows.map(row=><li key={row.id} data-auto-owner={row.id}>
          <span>{name(row.id)}</span><b>{row.parameters.join(", ") || l("Automatic","自动")}</b>
        </li>)}</ul>
        {others.length>0&&<>
          <strong>{l("Linked or dependent samples that may update","可能随之更新的链接或依赖样本")} · {others.length}</strong>
          <ul>{others.map(id=><li key={id} data-auto-dependent={id}>{name(id)}</li>)}</ul>
        </>}
        {(error||changed)?<p role="alert" className="inline-error">{changed?stale:error}</p>:!review&&<p role="status">{l("Checking…","核对中…")}</p>}
      </div>
      <footer>
        <button className="mt-cancel" disabled={busy} onClick={cancel}>{l("Cancel","取消")}</button>
        <button type="button" data-auto-confirm="" disabled={disabled} onClick={()=>void submit()}>
          {refreshing?l("Refresh","刷新"):l("Restore automatic","恢复自动计算")}
        </button>
      </footer>
    </dialog>,document.body);
}
