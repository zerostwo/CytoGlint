import { useLayoutEffect,useRef } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import type { Sample,Workspace } from "./types";
import type { SampleBundle } from "./sample-bundle";
import "./styles/SampleTemplatePaste.css";

export function SampleTemplatePaste({source,bundle,after,targets,matrix,zh,busy,close,apply}:{
  source:Sample;bundle:SampleBundle;after:Workspace;targets:Sample[];matrix:boolean;
  zh:boolean;busy:boolean;close:()=>void;apply:()=>void;
}) {
  const l=(en:string,cn:string)=>zh?cn:en;
  const ref=useRef<HTMLDialogElement>(null);
  const back=useRef<HTMLButtonElement>(null);
  useLayoutEffect(()=>{
    const d=ref.current!;
    d.showModal();back.current?.focus({preventScroll:true});
    return ()=>d.close();
  },[]);
  const title=l("Paste sample template","粘贴样本模板");
  const dest=new Map(after.samples.map(s=>[s.id,s]));
  const format=new Intl.NumberFormat(zh?"zh-CN":"en-US");
  // Disambiguate duplicate names across specimens without adding a column.
  const counts=new Map<string,number>();
  for(const sample of after.samples){
    const name=sample.display_name||sample.name;
    counts.set(name,(counts.get(name)??0)+1);
  }
  const label=(sample:Sample)=>{
    const name=sample.display_name||sample.name;
    return (counts.get(name)??0)>1?name+" · "+sample.id:name;
  };
  const size=(sample:Sample)=>{
    const n=sample.compensation_state?.channels.length;
    return n?n+"×"+n:"—";
  };
  return createPortal(
    <dialog className="tree-command-dialog paste-sample-template" ref={ref} aria-label={title}
      aria-busy={busy} onCancel={e=>{e.preventDefault();if(!busy)close();}}>
      <header><strong>{title}</strong><button type="button" disabled={busy} onClick={close}
        aria-label={l("Close","关闭")}><X size={14}/></button></header>
      <div className="bundle-summary">
        <strong>{label(source)}</strong>
        <span>{matrix?l("Independent matrix","独立补偿矩阵"):l("No matrix","无补偿矩阵")}</span>
        <span data-report-mode={bundle.automatic?"automatic":"custom"}>
          {bundle.automatic?l("Automatic report","自动报告"):l("Custom report","自定义报告")}
          {" · "}{bundle.report.pages}{l(bundle.report.pages===1?" page":" pages"," 页")}
        </span>
      </div>
      <div className="bundle-targets">
        <table><thead><tr>
          <th>{l("Target","目标样本")}</th><th>{l("Events","事件")}</th>
          <th>{l("Matrix","矩阵")}</th><th>{l("Plots","图")}</th><th>{l("Gates","门")}</th>
        </tr></thead><tbody>{targets.map(s=>{
          const next=dest.get(s.id)!;
          return <tr key={s.id} data-bundle-target={s.id}><td>{label(s)}</td><td>{format.format(s.events)}</td>
            <td>{matrix?size(s)+" → "+size(next):"—"}</td>
            <td>{s.plots.length} → {next.plots.length}</td><td>{s.gates.length} → {next.gates.length}</td></tr>;
        })}</tbody></table>
      </div>
      <p>{l("Replace analysis and report. Keep events, settings and aliases. Undo before the next edit.",
        "替换分析和报告，保留事件、仪器设置及别名。下次编辑前可撤销。")}</p>
      {bundle.report.staticContent&&<p role="alert">{l("The report includes fixed text or pictures. Check the sample labels.",
        "报告含固定文字或图片，请核对样本标注。")}</p>}
      <footer><button type="button" ref={back} disabled={busy} onClick={close}>{l("Cancel","取消")}</button>
        <button type="submit" disabled={busy} onClick={apply}>{l("Replace","替换")} · {targets.length}</button></footer>
    </dialog>,document.body);
}
