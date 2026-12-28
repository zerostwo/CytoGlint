import { Fragment, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

export type OpenedSource = {
  type: "JSON" | "FFPACK" | "NCF" | "version";
  name: string;
  bytes?: number;
  time?: number;
  revision?: string;
  digest?: string;
};
export type FileDetails = {
  source?: OpenedSource;
  count: number;
  active?: { name:string; events:number };
  build: string;
};

export function FileInformation({info,zh,close}:{
  info:FileDetails;zh:boolean;close:()=>void;
}){
  const panel=useRef<HTMLDialogElement>(null);
  useLayoutEffect(()=>{
    const node=panel.current!;
    node.showModal();
    return ()=>node.close();
  },[]);
  const label=(en:string,cn:string)=>zh?cn:en;
  const title=label("File information","文件信息");
  const {source,active}=info;
  const loc=zh?"zh-CN":"en-US";
  const date=source?.time ? new Date(source.time) : undefined;
  const rows:[string,string|undefined][]=[
    [label("Source","来源"),source?.name],
    [label("Type","类型"),source?.type==="version" ? label("Saved version","已保存版本") :
      source?.type ?? label("Workspace","工作区")],
    [label("Source size","来源大小"),source?.bytes!==undefined ? source.bytes.toLocaleString(loc)+" B" : undefined],
    [source?.type==="version"?label("Version date","版本日期"):label("Modified","修改时间"),
      date && Number.isFinite(date.getTime()) ? date.toLocaleString(loc,{hour12:false}) : undefined],
    [label("Source version","来源版本"),source?.revision],
    [label("Source SHA-256","来源 SHA-256"),source?.digest],
    [label("Loaded samples","已载入样本"),info.count.toLocaleString(loc)],
    [label("Active sample","当前样本"),active?.name],
    [label("Sample events","样本事件数"),active?.events.toLocaleString(loc)],
    ["CytoGlint",info.build]
  ];
  return createPortal(<dialog ref={panel} className="ff-file-info" aria-label={title}
      onKeyDown={event=>event.stopPropagation()} onCancel={close}>
    <header><strong>{title}</strong>
      <button type="button" aria-label={label("Close","关闭")} onClick={close}><X size={15}/></button>
    </header>
    <dl>{rows.map(([key,value])=>value && <Fragment key={key}><dt>{key}</dt><dd>{value}</dd></Fragment>)}</dl>
  </dialog>,document.body);
}
