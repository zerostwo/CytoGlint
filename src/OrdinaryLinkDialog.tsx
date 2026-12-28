import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link2, Unlink, X } from "lucide-react";
import { useI18n } from "./i18n";
import { useOrdinaryGainCheck } from "./OrdinaryGainCheck";
import { applyOrdinaryAggregateDraft, linkOrdinarySpecimen, openOrdinaryAggregateDraft } from "./bridge";
import { checkSpecimenAction } from "./ordinary-tree-links";
import { hierarchyPath } from "./experiment-hierarchy";
import type { OrdinaryAggregateOpening } from "./ordinary-aggregate-draft";
import type { TransferProps } from "./TransferDialog";

// The transfer engine handles sample sources. A registered specimen instead
// uses its named aggregate and its own existing publication/link commands.
export default function OrdinaryLinkDialog(props:TransferProps) {
  const {locale,diagnostic}=useI18n();
  const l=(en:string,cn:string)=>locale==="zh-CN"?cn:en;
  const {action,workspace:w}=useRef(props).current;
  const {source}=action.specimenLink!;
  const {kind,ids}=action;
  const stale=props.workspace!==w || props.action!==action || action.specimenLink?.workspace!==w;
  const removing=kind==="unpublish";
  const dialog=useRef<HTMLDialogElement>(null);
  const alive=useRef(false), lock=useRef(false);
  const [opening,setOpening]=useState<OrdinaryAggregateOpening>();
  const [saving,save]=useState(false), [error,fail]=useState("");
  const review=useOrdinaryGainCheck(w,!removing&&!stale,undefined,source.node,ids);
  const byId=useMemo(()=>new Map(w.samples.map(s=>[s.id,s])),[w]);
  const h=w.experiment_hierarchy;
  const node=h?.nodes.find(n=>n.id===source.node);
  const changed=l("Workspace changed. Reopen the preview.","工作区已更改，请重新预览。");
  const title=removing?l("Unlink group","解除整组链接"):kind==="publish"?l("Link group","链接整组"):l("Link compensation","链接补偿");
  const Icon=removing?Unlink:Link2;
  const busy=props.busy||saving;
  const dismiss=()=>{if(!busy&&!lock.current)props.close()};
  useLayoutEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  useLayoutEffect(()=>{
    alive.current=!stale;
    return ()=>{alive.current=false};
  },[stale]);
  useEffect(()=>{
    if(stale)return;
    let active=true;
    void openOrdinaryAggregateDraft(source.specimen).then(value=>{
      if(!active)return;
      if(!checkSpecimenAction(w,action,value)) fail(changed);
      else setOpening(value);
    },cause=>{if(active)fail(diagnostic(cause instanceof Error?cause.message:String(cause)))});
    return ()=>{active=false};
  },[stale,action,w]);
  async function submit(){
    if(!opening||busy||lock.current||!alive.current||error||review.blocked)return;
    lock.current=true;
    save(true);
    try{
      let failure="";
      const ok=await props.run(async()=>{
        try{
          // Re-check after taking the application lock. No delayed reply
          // from a closed or superseded dialog may install a link.
          const current=await openOrdinaryAggregateDraft(source.specimen);
          if(!alive.current||current.base!==opening.base||!checkSpecimenAction(w,action,current)) throw Error(changed);
          if(kind==="link") return await linkOrdinarySpecimen(source.specimen,ids);
          return await applyOrdinaryAggregateDraft({specimen_id:source.specimen,base:current.base,preview_steps:[],
            change:{model:current.model,auto_calculate:current.auto_calculate,link:!removing}});
        }catch(cause){
          failure=diagnostic(cause instanceof Error?cause.message:String(cause));
          throw cause;
        }
      });
      if(ok)props.close();
      else fail(failure||changed);
    }finally{lock.current=false;save(false)}
  }
  return createPortal(<dialog ref={dialog} className="ff-preferences transfer-dialog" data-specimen-link={kind}
      aria-labelledby="specimen-link-heading" onCancel={e=>{e.preventDefault();dismiss()}} onKeyDown={e=>e.stopPropagation()}>
    <header>
      <strong id="specimen-link-heading"><Icon size={14}/>{title}</strong>
      <button aria-label={l("Close","关闭")} disabled={busy} onClick={dismiss}><X size={14}/></button>
    </header>
    <div className="mt-content">
      <div className="mt-source"><span>{l("Specimen aggregate","标本汇总")} · <b>{node&&h?hierarchyPath(h,node):source.name}</b></span>
        <span>{ids.length}{l(" targets"," 个目标")}</span></div>
      {!!ids.length&&<div className="mt-targets">{ids.map(id=>{
        const s=byId.get(id);
        return <div className="mt-row" key={id} data-link-target={id}>
          <span>{s?.display_name||s?.name}</span><span>{s?.location?.well} {id}</span>
          <span>{removing?l("Unlink","解除"):l("Link","链接")}</span>
        </div>;
      })}</div>}
      {!removing&&<section className="sharing-settings mt-gain">{review.panel}</section>}
      {(stale||error)&&<p role="alert">{stale?changed:error}</p>}
    </div>
    <footer>
      <span role="status">{removing?l("Keep the current matrices. New samples stay independent.","保留当前矩阵，新增样本不再跟随。")
        :kind==="publish"?l("Replace current matrices. New compatible samples also follow this control.","替换当前矩阵，新增兼容样本也将跟随此对照。")
        :l("Replace current matrices and follow the control.","替换当前矩阵并跟随对照。")}</span>
      <button disabled={busy} className="mt-cancel" onClick={dismiss}>{l("Cancel","取消")}</button>
      <button data-transfer-submit="" disabled={busy||stale||!opening||!!error||review.blocked} onClick={()=>void submit()}>{title}</button>
    </footer>
  </dialog>,document.body);
}
