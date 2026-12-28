import { parseMatrixTemplate } from "./matrix-template";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Copy, Download, FilePlus2, FolderInput, FolderPlus, Info, Pencil, RefreshCw, Trash2, X } from "lucide-react";
import { GateMenu, type GateMenuPoint } from "./GateManagerMenu";
import { useI18n } from "./i18n";
import { api, hosted } from "./library";
import { emptyExperiment } from "./experiment-source";
import { launchCopy } from "./experiment-window";
import { parseTemplateFile } from "./template-file";
import { readBatchTemplate } from "./batch-template";
import { shelf, type Catalog, type Change, type TemplateKind, type LocalTemplate } from "./template-catalog";
import "./styles/TemplateShelf.css";

type Draft = {kind:TemplateKind; name:string; text:string};
type Props = { draft?:Draft; kind?:TemplateKind; pick?:(file:File)=>void; close:()=>void };
type Edit = Change["op"] | "copy" | "info";
type Operation = {mode:Edit; name:string; entry?:LocalTemplate};
const allFolders = "*";
const safeName = (name:string) => name.replace(/[\x00-\x1f\x7f\\/:*?"<>|]/g,"_").trim().slice(0,96).trim();

async function account(signal:AbortSignal) {
  if (!hosted) return JSON.stringify(["device"]);
  const {owner} = await (await api("library",undefined,signal)).json();
  if(typeof owner!=="string" || !owner.trim()) throw Error("owner");
  return JSON.stringify(["account",owner]);
}

export function TemplateShelf({draft,kind,pick,close}:Props) {
  const {locale} = useI18n();
  const zh=locale==="zh-CN", l=(en:string,cn:string)=>zh?cn:en;
  const title=l("Local templates","本地模板库");
  const dialog=useRef<HTMLDialogElement>(null);
  const input=useRef<HTMLInputElement>(null);
  const abort=useRef<AbortController | undefined>(undefined);
  const [scope,setScope]=useState("");
  const [catalog,update]=useState<Catalog>();
  const [folder,navigate]=useState(draft?"":allFolders);
  const [query,filter]=useState("");
  const [id,select]=useState("");
  const [menu,show]=useState<GateMenuPoint>();
  const hide=useCallback(()=>show(undefined),[]);
  const [edit,setEdit]=useState<Operation|undefined>(()=>draft?{mode:"save",name:safeName(draft.name)}:undefined);
  const [error,report]=useState("");
  const [pending,lock]=useState(false);
  const [attempt,retry]=useState(0);
  const root=l("Templates","模板");
  const label={compensation:l("Compensation","补偿"),analysis:l("Analysis","分析"),table:l("Table","统计表"),heat:l("Heat map","热图"),experiment:l("Experiment","实验")};
  const action={
    save:l("Save","保存"),copy:l("Save as…","另存为…"),rename:l("Rename…","重命名…"),move:l("Move…","移动…"),
    remove:l("Delete…","删除…"),info:l("Template information","模板信息"),download:l("Download JSON","下载 JSON"),
    createFolder:l("New folder","新建文件夹"),renameFolder:l("Rename folder","重命名文件夹"),deleteFolder:l("Delete folder","删除文件夹")
  };
  function message(e:unknown) {
    const code=e instanceof Error?e.message:"";
    const messages:Record<string,string>={
      occupied:l("Move all templates out first.","请先移出文件夹内的模板。"),
      duplicate:l("This name is already in use.","名称已被使用。"),
      invalid:l("Check the template and its name.","请检查模板及名称。"),
      stale:l("Templates changed. Refresh and try again.","模板已变化，请刷新后重试。"),
      owner:l("Reopen the library after signing in.","请登录后重新打开模板库。")
    };
    report(Object.hasOwn(messages,code)?messages[code]:l("Browser storage unavailable. Check permissions and space.","无法访问本地存储，请检查权限及空间。"));
  }
  useLayoutEffect(()=>{
    const panel=dialog.current!;
    panel.showModal();
    return ()=>panel.close();
  },[]);
  useEffect(()=>{
    const request=abort.current=new AbortController();
    void account(request.signal).then(async owner=>{
      if (request.signal.aborted) return;
      const result=await shelf(owner);
      if(request.signal.aborted)return;
      setScope(owner); update(result.catalog);
    }).catch(e=>{if(!request.signal.aborted)message(e);});
    return ()=>request.abort();
  },[attempt]);
  useLayoutEffect(()=>input.current?.select(),[edit?.mode,edit?.entry?.id]);
  const forMatrix=kind==="compensation"&&!!pick;
  const rows=catalog?.items.filter(t=>(!kind || kind===t.kind || forMatrix&&t.kind==="experiment") && (folder===allFolders||folder===t.folder) &&
    [t.name,t.folder,label[t.kind]].join(" ").toLowerCase().includes(query.trim().toLowerCase()))??[];
  const active=rows.find(t=>t.id===id);
  const path=(t:LocalTemplate)=>[root,t.folder,t.name+".json"].filter(Boolean).join(" / ");
  const canUse=(t:LocalTemplate)=>t.kind==="experiment"||!!pick&&t.kind===(kind??"analysis");
  const useLabel=(t:LocalTemplate)=>forMatrix?l("Review matrix…","核对矩阵…"):t.kind==="experiment"?l("New experiment ↗","从模板新建实验 ↗"):
    !kind?l("Apply to current sample…","应用到当前样本…"):
    kind==="analysis"?l("Use template","选用模板"):l("New from template…","从模板新建…");
  function begin(mode:Edit,entry?:LocalTemplate) {
    hide();report("");
    setEdit({mode,entry,name:mode==="move"?entry!.folder:mode==="copy"?safeName(entry!.name+l(" copy"," 副本")):
      mode==="createFolder"?"":entry?.name??folder});
  }
  const cancel=()=>{if(edit&&edit.mode!=="save"){setEdit(undefined);report("");}else close();};
  function validate(type:TemplateKind,text:string) {
    if (typeof text!=="string" || new TextEncoder().encode(text).length>16*1024*1024) throw Error("invalid");
    try {
      if(type==="analysis")parseTemplateFile(text);
      else if(type==="compensation")parseMatrixTemplate(text);
      else if(type==="experiment"){if(!emptyExperiment(text))throw Error();}
      else if(!readBatchTemplate(text,type,l)) throw Error();
    } catch {throw Error("invalid");}
    return text;
  }
  async function content(entry:LocalTemplate) {
    const r=await shelf(scope,{revision:catalog!.revision,read:entry.id});
    return validate(entry.kind,r.text!);
  }
  async function useEntry(entry:LocalTemplate,download=false) {
    if (pending || edit) return;
    hide();
    if (!download && !canUse(entry))return begin("info",entry);
    lock(true);report("");
    const signal=abort.current!.signal;
    try {
      const text=await content(entry);
      if(signal.aborted)return;
      const file=new File([text],entry.name+".json",{type:"application/json"});
      if(download){
        const a=document.createElement("a");
        a.href=URL.createObjectURL(file);
        a.download=file.name;
        a.click();
        setTimeout(()=>URL.revokeObjectURL(a.href),30000);
      }else if(entry.kind==="experiment"&&!forMatrix){
        try {await launchCopy(text,signal,zh);if(!signal.aborted)close();}
        catch(e){if(!signal.aborted)report(String(e instanceof Error?e.message:e));}
      }else if(pick){
        pick(file);close();
      }
    } catch(e){message(e);}
    finally{lock(false);}
  }
  async function commit() {
    if (!edit||pending||!catalog)return;
    const {mode,entry}=edit;
    const name=edit.name.trim();
    if(mode==="info")return cancel();
    lock(true);report("");
    try {
      let change:Change;
      let destination=folder===allFolders?"":folder;
      let selected=id;
      if(mode==="save"||mode==="copy"){
        const value=mode==="save"?draft!:{kind:entry!.kind,text:await content(entry!)};
        const text=validate(value.kind,value.text);
        if(mode==="copy")destination=entry!.folder;
        selected=crypto.randomUUID();
        change={op:"save",item:{id:selected,name,folder:destination,kind:value.kind,
          created:Date.now(),bytes:new TextEncoder().encode(text).length},text};
      }else if(mode==="rename"||mode==="remove"||mode==="move"){
        change={op:mode,name,id:entry!.id};
        destination=mode==="move"?name:folder;
      }else{
        change={op:mode,folder,name};
        destination=mode==="deleteFolder"?"":name;
      }
      const result=await shelf(scope,{revision:catalog.revision,change});
      update(result.catalog);select(selected);navigate(destination);filter("");setEdit(undefined);
    }catch(e){message(e);}
    finally{lock(false);}
  }
  function keys(e:KeyboardEvent<HTMLButtonElement>,t:LocalTemplate){
    if(e.key==="Enter")void useEntry(t);
    else if(e.key==="F2")begin("rename",t);
    else if(e.key==="Delete")begin("remove",t);
    else if(e.key==="ContextMenu"||e.key==="F10"&&e.shiftKey){
      const b=e.currentTarget.getBoundingClientRect();
      select(t.id);show({x:b.left,y:b.bottom,trigger:e.currentTarget});
    }else return;
    e.preventDefault();
  }
  const actions=[
    ["rename",Pencil],["move",FolderInput],["copy",Copy],["download",Download],["info",Info],["remove",Trash2]
  ] as const;
  function commands(asMenu:boolean) {
    return actions.map(([op,Icon])=><button key={op} type="button" role={asMenu?"menuitem":undefined}
      title={action[op]} aria-label={action[op]} disabled={!active||pending}
      onClick={()=>op==="download"?void useEntry(active!,true):begin(op,active)}>
      <Icon size={14}/>{asMenu&&<span>{action[op]}</span>}</button>);
  }
  const folderOptions=<><option value="">{root}</option>{catalog?.folders.map(f=><option key={f}>{f}</option>)}</>;
  const deleting=edit?.mode==="remove"||edit?.mode==="deleteFolder";
  const hint=edit?.entry;
  const saveMode=edit?.mode==="save";
  return createPortal(<dialog ref={dialog} className="template-shelf" aria-label={title}
    onKeyDown={e=>e.stopPropagation()} onCancel={e=>{e.stopPropagation();e.preventDefault();if(!pending)cancel();}}>
    <header><strong>{title}{kind?" · "+label[kind]:""}</strong>
      <button type="button" aria-label={l("Refresh","刷新")} title={l("Refresh","刷新")} disabled={pending}
        onClick={()=>{report("");hide();select("");filter("");navigate(saveMode?"":allFolders);
          if(!saveMode)setEdit(undefined);update(undefined);retry(n=>n+1);}}><RefreshCw size={14}/></button>
      <button type="button" aria-label={l("Close","关闭")} disabled={pending} onClick={close}><X size={15}/></button>
    </header>
    <div className="ts-nav">
      <select value={folder} aria-label={l("Folder","文件夹")} disabled={!!edit&&!saveMode||pending||!catalog}
        onChange={e=>{navigate(e.target.value);select("");}}>
        {!saveMode&&<option value={allFolders}>{l("All folders","全部文件夹")}</option>}{folderOptions}</select>
      {!edit&&<>
        <button type="button" disabled={pending||!catalog} title={action.createFolder} aria-label={action.createFolder}
          onClick={()=>begin("createFolder")}><FolderPlus size={14}/></button>
        {folder&&folder!==allFolders&&<>
          <button type="button" disabled={pending} title={action.renameFolder} aria-label={action.renameFolder}
            onClick={()=>begin("renameFolder")}><Pencil size={14}/></button>
          <button type="button" disabled={pending} title={action.deleteFolder} aria-label={action.deleteFolder}
            onClick={()=>begin("deleteFolder")}><Trash2 size={14}/></button></>}
        <input type="search" value={query} aria-label={l("Find template","搜索模板")} placeholder={l("Find template","搜索模板")}
          onChange={e=>{filter(e.target.value);select("");}}/>
      </>}
    </div>
    <div className="ts-list">
      {rows.map(t=><button type="button" key={t.id} data-kind={t.kind} title={path(t)}
        aria-pressed={active===t} disabled={pending||!!edit} onClick={()=>select(t.id)}
        onDoubleClick={()=>void useEntry(t)} onKeyDown={e=>keys(e,t)}
        onContextMenu={e=>{e.preventDefault();e.stopPropagation();select(t.id);show({x:e.clientX,y:e.clientY,trigger:e.currentTarget});}}>
        <b>{label[t.kind]}</b><span>{t.name}</span><small>{t.folder||root}</small></button>)}
      {!rows.length&&!error&&<div>{catalog?l("No matching templates","没有匹配的模板"):l("Loading…","加载中…")}</div>}
    </div>
    {error&&<div role="alert">{error}</div>}
    <div className="ts-note">{forMatrix?l("This browser profile can access instrument IDs, gains and matrix values.",
      "共用此浏览器配置的人可查看仪器标识、增益和矩阵。"):l("Saved in this browser profile. Other people using it may see names, notes and keywords.",
      "仅存于此浏览器。共用此配置文件的人可能看到样本名、备注和关键字。")}</div>
    {edit?<form onSubmit={e=>{e.preventDefault();void commit();}}>
      {edit.mode==="info"&&hint?<div className="ts-info">
        <strong>{path(hint)}</strong>
        <span>CytoGlint JSON · {label[hint.kind]} · {hint.bytes.toLocaleString(locale)} B · {new Date(hint.created).toLocaleString(locale)}</span>
        <span>{hosted?l("Saved by ","保存账户 ")+JSON.parse(scope)[1]:l("Local browser","本地浏览器")}</span>
        {!canUse(hint)&&<span>{hint.kind==="compensation"?
          l("Use from Spillover matrix → Template.","从「溢出矩阵 → 模板」选用。"):hint.kind==="analysis"?
          l("Use from Analysis template → Local templates.","从「分析模板 → 本地模板库」选用。"):
          l("Use from Tables or Heat maps → Local templates.","从「统计表」或「热图」右键菜单进入本地模板库。")}</span>}
      </div>:deleting?<strong>{l("Delete from this browser?","从此浏览器删除？")} {hint?path(hint):folder}</strong>:
      <label>{action[edit.mode]} {edit.mode==="move"?
        <select value={edit.name} onChange={e=>setEdit({...edit,name:e.target.value})}>{folderOptions}</select>:
        <input ref={input} aria-label={l("Name","名称")} maxLength={96} required value={edit.name}
          onChange={e=>setEdit({...edit,name:e.target.value})}/>}</label>}
      <footer>
        {edit.mode!=="info"&&<button type="button" disabled={pending} onClick={cancel}>{l("Cancel","取消")}</button>}
        <button type="submit" className={deleting?"ts-remove":"ts-primary"} disabled={pending||!catalog}>
          {deleting?l("Delete","删除"):saveMode?l("Save","保存"):l("OK","确定")}</button>
      </footer>
    </form>:<footer>
      {commands(false)}
      {active&&canUse(active)&&<button className="ts-primary" type="button" disabled={pending}
        onClick={()=>void useEntry(active)}><FilePlus2 size={14}/>{useLabel(active)}</button>}
    </footer>}
    {active&&menu&&!edit&&<GateMenu point={menu} close={hide} label={active.name}>
      {canUse(active)&&<button type="button" role="menuitem" onClick={()=>void useEntry(active)}>
        <FilePlus2 size={14}/><span>{useLabel(active)}</span></button>}{commands(true)}</GateMenu>}
  </dialog>,document.body);
}
