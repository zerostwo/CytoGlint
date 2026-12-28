import {useMemo} from "react";
import {useI18n} from "./i18n";
import type {Sample, Workspace} from "./types";
import type {AutoCompensationInput,AutoCompensationReport} from "./auto-compensation-types";
import {useOrdinaryGainCheck} from "./OrdinaryGainCheck";
import {formatNumber} from "./display-number";
import {groupPreviewIds, tubeName} from "./auto-recovery";

export function useAutoGroupLinks(w: Workspace, target: Sample | undefined,
  input: AutoCompensationInput, report: AutoCompensationReport | null) {
  const {locale,diagnostic} = useI18n();
  const l=(en:string,zh:string)=>locale==="zh-CN"?zh:en;
  const links=report?.group_links;
  const ids=useMemo(()=>links && target ? groupPreviewIds(w,target,links) : undefined,[w,links,target]);
  // The gain review has to use the proposed matrix AND its contributing tubes.
  // Create a display-only sample for the review, never alter the active sample.
  const review=useMemo(()=>{
    if(!report || !links || !target || !ids)return;
    const source: Sample={...target,compensation_state:report.model,auto_compensation:{
      input,automatic_model:report.model,manual_parameters:[],status:"valid",error:null,report
    }};
    return {source,workspace:{...w,samples:w.samples.map(s=>s===target?source:s)}};
    // Edits invalidate the report synchronously. Keep review identity stable
    // when gain acknowledgements, disclosure panels or progress change.
  },[w,target,report,links,ids]);
  const gains=useOrdinaryGainCheck(review?.workspace??w,!!review,review?.source,undefined,ids??[]);
  if(!links)return {panel:null,blocked:false};
  if(!ids || !review) return {blocked:true,panel:<p role="alert" className="inline-error">
    {l("Group changed. Recalculate to preview links.","组范围已变化，请重新计算。")}</p>};
  const byId=new Map(w.samples.map(s=>[s.id,s]));
  const names=(keys:string[])=>keys.map(id=>tubeName(byId.get(id)!)).join(" / ");
  const scope=w.experiment_hierarchy?.nodes.find(n=>n.id===links.scope)?.name??l("Experiment","实验");
  const blocked=links.rows.some(row=>row.blocked!==null);
  return {blocked:blocked||gains.blocked,panel:<section className="ac-group-review" aria-label={l("Group link preview","组链接预览")}>
    <div className="ac-follow">
      <strong>{scope}</strong>
      <span>{links.registered?l("Control","对照"):l("Register as control","登记为对照")} · {tubeName(review.source)}</span>
      <span>{l("New links","新增链接")} {links.rows.length}</span>
      {!!links.following.length && <details><summary>{l("Linked","已链接")} {links.following.length}</summary>{names(links.following)}</details>}
      {!!links.excluded.length && <details><summary>{l("Controls excluded","排除对照")} {links.excluded.length}</summary>{names(links.excluded)}</details>}
      <small>{l("Includes future compatible samples in this scope.","此范围以后导入的兼容样本也会继承补偿。")}</small>
    </div>
    {!!links.rows.length && <div className="matrix-table-scroll"><table className="auto-comp-counts">
      <thead><tr><th>{l("Sample","样本")}</th><th>{l("Cells changed","变化系数")}</th><th>{l("Link","链接")}</th></tr></thead>
      <tbody>{links.rows.map(row=><tr key={row.sample_id} data-group-target={row.sample_id}>
        <td>{names([row.sample_id])}</td>
        <td>{row.changes.length ? <details><summary>{row.changed_cells}</summary>
          {row.changes.map((v,i)=><div key={i}>{v.row} → {v.column}　{v.before===null?"—":formatNumber(v.before,3)+"%"} → {v.after===null?"—":formatNumber(v.after,3)+"%"}</div>)}
        </details>:row.changed_cells}</td>
        <td>{row.blocked?<span role="alert" className="inline-error">{diagnostic(row.blocked)}</span>:l("Ready","可链接")}</td>
      </tr>)}</tbody>
    </table></div>}
    <div className="sharing-settings">{gains.panel}</div>
  </section>};
}
