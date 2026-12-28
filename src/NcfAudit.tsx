import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import FileAudit, {loadAudit} from "./FileAudit";
import type { AuditColumn, AuditRow } from "./file-audit";
import {useI18n} from "./i18n";
import "./styles/NcfAudit.css";

// A report may reference the immutable source only for the lifetime of the open
// dialog. Persisting the layout must never copy names, comments or event rows.
export type FileAuditSource = {
  key: string;
  sha: string;
  name: string;
  sd: string;
  well: string;
  rows: readonly AuditRow[];
  columns: AuditColumn[];
};

type Props = {
  sourceKey: string;
  sha: string;
  sd: string;
  well: string;
  name: string;
  disabled: boolean;
  onReport: (source: FileAuditSource) => void;
};

function ReadFileAudit({sourceKey, sha, name, sd, well, onReport, close}: Props & {close:()=>void}) {
  const zh = useI18n().locale === "zh-CN";
  const [rows,setRows] = useState<AuditRow[]>();
  const [error,fail] = useState<number>();
  const [attempt,retry] = useState(0);
  const dialog=useRef<HTMLDialogElement>(null);
  useLayoutEffect(()=>{
    const element=dialog.current!;
    element.showModal();
    const ctrl=new AbortController();
    loadAudit(sourceKey,sha,ctrl.signal).then(data=>{
      if (!ctrl.signal.aborted) setRows(data);
    }, e=>{
      if (!ctrl.signal.aborted) fail(Number(e?.status)||0);
    });
    return ()=>{ctrl.abort();element.close()};
  },[sourceKey,sha,attempt]);

  if (rows) return <FileAudit rows={rows} name={name} close={close}
    report={columns=>{close();onReport({key:sourceKey,sha,name,sd,well,rows,columns})}}/>;
  const title=zh?"文件审计轨迹":"File audit trail";
  const message = error===401 ? (zh?"登录已过期，请重新登录。":"Session expired. Sign in again.")
    : error===409 || error===404 ? (zh?"源文件已变化，请重新打开实验。":"Source changed. Reopen this experiment.")
    : error===422 || error===413 ? (zh?"此文件没有可读取的审计轨迹，或超出读取限制。":"No supported audit trail or the source exceeds the reading limit.")
    : (zh?"无法核对文件审计轨迹，请重试。":"Could not verify the file audit trail. Retry.");
  return createPortal(<dialog className="ncf-audit-load" aria-label={title} ref={dialog}
      onKeyDown={e=>e.stopPropagation()} onCancel={close}>
    <header><strong>{title}</strong><button onClick={close} aria-label={zh?"关闭":"Close"}><X size={14}/></button></header>
    <p role={error===undefined?"status":"alert"}>{error===undefined?(zh?"正在读取…":"Reading…"):message}</p>
    <footer>{error!==undefined && <button className="button compact" onClick={()=>{fail(undefined);retry(a=>a+1)}}>
      {zh?"重试":"Retry"}</button>}
    <button className="button compact" onClick={close}>{error===undefined?(zh?"取消":"Cancel"):(zh?"关闭":"Close")}</button></footer>
  </dialog>,document.body);
}

export default function NcfAudit(props: Props & {close:()=>void}) {
  useLayoutEffect(()=>{if(props.disabled)props.close()},[props.disabled]);
  return props.disabled ? null : <ReadFileAudit {...props}/>;
}
