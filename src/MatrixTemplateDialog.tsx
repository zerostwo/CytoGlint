import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Download, FileInput, FolderOpen, Save, X } from "lucide-react";
import { sampleDetails } from "./bridge";
import { copySource } from "./experiment-source";
import { isProjectFormat } from "./project-presentation";
import { useI18n } from "./i18n";
import { formatFieldValue } from "./display-number";
import { TemplateShelf } from "./TemplateShelf";
import {
  draftMatrixTemplate, matchMatrixTemplate, parseMatrixTemplate, sampleMatrixTemplate,
  serializeMatrixTemplate, type MatrixTemplate, type MatchIssue,
} from "./matrix-template";
import type { SampleDetail } from "./sample-details";
import type { CompensationState, Sample } from "./types";
import "./styles/MatrixTemplateDialog.css";

type Entry = { label:string; value?:MatrixTemplate };
type Options = { target:Sample; draft:CompensationState; unavailable:boolean;
  close:()=>void; stage:(value:CompensationState)=>void };

async function readSource(file:File,signal:AbortSignal,zh:boolean):Promise<Entry[]> {
  if(file.size<=1024*1024) {
    const text=await file.text();
    signal.throwIfAborted();
    if(!isProjectFormat(JSON.parse(text)?.format))
      return [{label:file.name,value:parseMatrixTemplate(text)}];
  }
  // Inspect a project in its own local worker. Only the small validated
  // descriptors leave this function. Close the worker after extraction.
  const input=await copySource({kind:"file",file},signal,zh);
  const entries:Entry[]=[];
  const labels=new Map(input.workspace.experiment_hierarchy?.nodes.flatMap(node=>
    node.sample_ids.map(id=>[id,node.name] as const)));
  const samples=input.workspace.samples.filter(s=>s.compensation_state);
  for(let i=0;i<samples.length;i+=24) {
    signal.throwIfAborted();
    const group=samples.slice(i,i+24);
    const details=await input.details(group.map(s=>s.id));
    const byId=new Map(details.map(d=>[d.sample_id,d]));
    if(byId.size!==group.length || details.length!==group.length)throw Error("invalid");
    for(const s of group) {
      const label=[labels.get(s.id),s.location?.well,s.display_name||s.name,s.id].filter(Boolean).join(" · ");
      const d=byId.get(s.id);
      if(!d)throw Error("invalid");
      try { entries.push({label,value:sampleMatrixTemplate(s,d)}); }
      catch { entries.push({label}); }
    }
  }
  for(const row of input.rows) {
    if(!row.plannedMatrix)continue;
    const label=[zh?"预排":"Planned",row.location?.plate,row.location?.well,row.name].filter(Boolean).join(" · ");
    entries.push({label,value:{spillover:row.plannedMatrix,instrument:{}}});
  }
  return entries;
}

export default function MatrixTemplateDialog({target,draft,unavailable,close,stage}:Options) {
  const {locale}=useI18n();
  const zh=locale==="zh-CN", l=(en:string,cn:string)=>zh?cn:en;
  const dialog=useRef<HTMLDialogElement>(null);
  const file=useRef<HTMLInputElement>(null);
  const controller=useRef<AbortController|undefined>(undefined);
  const [shelf,browse]=useState<"open"|"save">();
  const [detail,setDetail]=useState<SampleDetail>();
  const [invalid,fail]=useState(false);
  const [source,setSource]=useState("");
  const [entries,list]=useState<Entry[]>([]);
  const [index,choose]=useState(-1);
  const [busy,lock]=useState(false);
  const [error,report]=useState("");
  const title=l("Compensation template","补偿模板");
  const current=useMemo(()=>{
    if(!detail)return;
    try {
      const value=draftMatrixTemplate(target,detail,draft);
      return {value,text:serializeMatrixTemplate(value)};
    }catch{return;}
  },[target,draft,detail]);
  const incoming=entries[index]?.value;
  const match=useMemo(()=>incoming&&detail?matchMatrixTemplate(incoming,target,detail,draft):undefined,
    [incoming,target,detail,draft]);
  const messages:Record<MatchIssue,string>={
    source:l("Invalid template","模板无效"),
    protected:l("Independent ordinary samples only","仅限独立常规样本"),
    file:l("Resolve file compensation first","请先核对文件补偿"),
    already:l("Already matches the draft","与草稿一致"),
    unstable:l("Singular or unstable matrix","矩阵奇异或不稳定"),
    instrument:l("Instrument or optics mismatch","仪器或光学配置不符"),
    encoding:l("Invalid or nonlinear FCS encoding ($PnE)","FCS 编码无效或非线性 ($PnE)"),
    gain:l("Gain or voltage mismatch","增益或电压不符"),
    channel:l("Channel, marker or range mismatch","通道、标记或量程不符"),
    selection:l("Select the same parameters in the editor first","请先在矩阵编辑器中选择相同的参数"),
  };
  useLayoutEffect(()=>{
    const d=dialog.current!;
    d.showModal();
    return ()=>{controller.current?.abort();d.close();};
  },[]);
  useEffect(()=>{
    let active=true;
    void sampleDetails([target.id]).then(records=>{
      if(!active)return;
      if(records.length!==1||records[0].sample_id!==target.id)fail(true);
      else setDetail(records[0]);
    },()=>{if(active)fail(true)});
    return ()=>{active=false;};
  },[target]);
  const load=async(selected:File)=>{
    controller.current?.abort();
    const ctl=controller.current=new AbortController();
    setSource(selected.name);list([]);choose(-1);report("");lock(true);
    try {
      const rows=await readSource(selected,ctl.signal,zh);
      if(ctl.signal.aborted)return;
      list(rows);
      if(!rows.some(r=>r.value))report(l("No reusable ordinary matrices","没有可复用的常规补偿矩阵"));
      else if(rows.length===1)choose(0);
    }catch {
      if(!ctl.signal.aborted)report(l("Choose a CytoGlint compensation template or project JSON.",
        "请选择 CytoGlint 补偿模板或实验 JSON。"));
    }finally {
      if(ctl===controller.current && !ctl.signal.aborted)lock(false);
      ctl.abort();
    }
  };
  const save=()=>{
    if(!current)return;
    const link=document.createElement("a");
    link.href=URL.createObjectURL(new Blob([current.text],{type:"application/json"}));
    link.download="CytoGlint-compensation-template.json";
    link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
  };
  const show=incoming??(!source?current?.value:undefined);
  const indices=match?.indices??(!source?draft.channels:undefined);
  const comparison=!!(incoming && match?.model);
  const waiting=busy||(!detail&&!invalid);
  return createPortal(<dialog className="tree-command-dialog matrix-template" ref={dialog}
    aria-label={title} onKeyDown={e=>e.stopPropagation()}
    onCancel={e=>{e.preventDefault();if(!shelf)close();}}>
    <header><strong>{title}</strong><span>{target.display_name||target.name}</span>
      <button type="button" aria-label={l("Close","关闭")} onClick={close}><X size={14}/></button></header>
    <section>
      <div className="mt-row">
        <b>{l("Current draft","当前草稿")}</b>
        <button type="button" data-mt="export" disabled={!current||unavailable} onClick={save}>
          <Download size={13}/>{l("Export JSON","导出 JSON")}</button>
        <button type="button" data-mt="save" disabled={!current||unavailable} onClick={()=>browse("save")}>
          <Save size={13}/>{l("Save locally","存入模板库")}</button>
      </div>
      <div className="mt-row">
        <b>{l("Import","导入")}</b>
        <input ref={file} type="file" hidden accept=".json,application/json" onChange={e=>{
          const f=e.target.files?.[0];e.target.value="";if(f)void load(f);
        }}/>
        <button type="button" data-mt="file" onClick={()=>file.current?.click()}>
          <FileInput size={13}/>{l("Template or project…","模板或实验…")}</button>
        <button type="button" data-mt="open" onClick={()=>browse("open")}>
          <FolderOpen size={13}/>{l("Local templates","本地模板库")}</button>
      </div>
      {source&&<div className="mt-source"><span title={source}>{source}</span>
        {entries.length>1&&<select aria-label={l("Source sample","来源样本")} value={index} onChange={e=>choose(Number(e.target.value))}>
          <option value={-1} disabled>{l("Choose a sample","选择样本")}</option>
          {entries.map((entry,i)=><option key={i} value={i} disabled={!entry.value}>
            {i+1} · {entry.label}{entry.value?"":l(" · unavailable"," · 不可用")}
          </option>)}
        </select>}
        {entries.length===1&&entries[0].label!==source&&<span>{entries[0].label}</span>}
      </div>}
      {show&&<>
        <div className="mt-basis">
          <b>{source?l("Source","来源"):l("Draft","草稿")}</b>
          {[show.instrument.model,show.instrument.serial,show.instrument.optics].filter(Boolean).join(" · ")}
          {comparison&&<strong>{l("Changed cells","变化单元格")} · {match!.changes}</strong>}
        </div>
        <div className="planned-matrix"><table>
          <thead><tr><th>{l("From → To %","源 → 接收 %")}</th>{show.spillover.parameters.map((c,i)=>
            <th key={c.name} title={c.label}>{c.name}{indices&&<small> · P{indices[i]+1}</small>}</th>)}</tr></thead>
          <tbody>{show.spillover.parameters.map((c,i)=><tr key={c.name}><th title={c.label}>{c.name}</th>
            {show.spillover.matrix.map((row,j)=>{
              const before=comparison?draft.matrix[draft.channels.indexOf(indices![j])][draft.channels.indexOf(indices![i])]:undefined;
              const from=before!==undefined&&before!==row[i]?String(before*100):undefined;
              const to=String(row[i]*100);
              return <td key={j} title={to} data-diff={from!==undefined||undefined}>
                {from!==undefined&&<small title={from}>{formatFieldValue(from,to,4)} → </small>}
                {formatFieldValue(to,from,4)}
              </td>;
            })}
          </tr>)}</tbody>
        </table></div>
      </>}
      {invalid||unavailable?<div role="alert">{l("Reopen the matrix to refresh the target.","请重新打开矩阵，核对目标。")}</div>:
       waiting?<div role="status">{l("Reading…","读取中…")}</div>:
       error?<div role="alert">{error}</div>:
       match?.issue?<div role="alert">{[match.parameter,messages[match.issue]].filter(Boolean).join(" · ")}</div>:
       match?.model?<div role="status" className="mt-warning">
        {match.unknown&&<b>{l("Instrument, gain or encoding not fully verified. ","仪器、增益或编码未完全核实。")}</b>}
        {l("Review changes before replacing the draft.","请核对差异后替换草稿。")}
       </div>:
       !source&&<div className="mt-note">{current?l("Exports parameters, gains, instrument IDs and spillover only.",
        "仅导出参数、增益、仪器标识和溢出矩阵。"):l("No independent draft to export.","没有可导出的独立草稿。")}</div>}
    </section>
    <footer>
      <button type="button" onClick={close}>{l("Cancel","取消")}</button>
      <button type="button" className="mt-stage" disabled={!match?.model||waiting||unavailable||invalid||!!error}
        onClick={()=>{if(match?.model)stage(match.model)}}>
        {l("Use in draft","载入草稿")}</button>
    </footer>
    {shelf&&<TemplateShelf kind="compensation" close={()=>browse(undefined)}
      draft={shelf==="save"&&current?{kind:"compensation",name:title,text:current.text}:undefined}
      pick={f=>void load(f)}/>}
  </dialog>,document.body);
}
