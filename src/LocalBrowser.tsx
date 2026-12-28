import { AuditLogButton } from "./AuditLog";
import { localStamp, logSheet } from "./audit-log";
import {useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent} from "react";
import {createPortal} from "react-dom";
import {
  ArrowUp, Check, ChevronRight, ExternalLink, FileChartColumn, FilePlus2, Folder, FolderInput,
  FolderOpen, History, House, List, Pencil, RefreshCw, RotateCcw, Search, Trash2, X,
} from "lucide-react";
import {GateMenu,type GateMenuPoint} from "./GateManagerMenu";
import {targetUrl,usable} from "./file-explorer-model";
import {useI18n} from "./i18n";
import type {Entry,Library} from "./library";
import {
  listLocal, listTrash, changeLocal, localError, localFilesSupported, localPath,
  pickLocalFolder, readLocal, trashName, type LocalFile, type LocalAction,
} from "./local-files";
import {localMatches,localHistory,localRecord,sendLocal,type LocalRecord,type OpenLocal} from "./local-file-session";
import {copySource} from "./experiment-source";
import {maxTemplateBytes,parseTemplateFile} from "./template-file";
import "./styles/LocalBrowser.css";

type Props = {
  lib?:Library;busy:boolean;open?:OpenLocal;applyTemplate?:boolean;
  onManage?:(value:boolean)=>void; compact?:boolean;
};
type View="files"|"trash"|"history";
type Action=LocalAction["kind"]|"open"|"copy"|"template"|"new";
type Item={name:string;file?:LocalFile};
type Edit={kind:LocalAction["kind"];file:LocalFile};
const labelPath=(file:LocalFile)=>[...file.folder,file.name].join("/");
const idFor=(item:Item)=>item.file?localPath(item.file):item.name+"/";
const sizes=(n:number)=>n>=2**30?(n/2**30).toFixed(2)+" GB":n>=2**20?(n/2**20).toFixed(1)+" MB":
  n>=1024?(n/1024).toFixed(1)+" KB":n+" B";

export default function LocalFolderButton(props:Props) {
  const {locale}=useI18n(), zh=locale==="zh-CN";
  const [visible,set]=useState(false);
  const {onManage}=props;
  useEffect(()=>{
    if(!visible)return;
    onManage?.(true);
    return ()=>onManage?.(false);
  },[visible,onManage]);
  const title=zh?"本机文件夹":"Local folder";
  if(!localFilesSupported())return null;
  return <>
    <button className="local-folder-launch" type="button" aria-haspopup="dialog"
      aria-label={title} disabled={props.busy} title={title} onClick={()=>set(true)}>
      <FolderOpen size={14}/>{!props.compact&&title}
    </button>
    {visible&&<LocalBrowser {...props} close={()=>set(false)}/>}
  </>;
}

function LocalBrowser({lib,open,applyTemplate,close,busy}:Props&{close:()=>void}) {
  const {locale}=useI18n(), zh=locale==="zh-CN",l=(en:string,cn:string)=>zh?cn:en;
  const dialog=useRef<HTMLDialogElement>(null);
  const [root,bind]=useState<FileSystemDirectoryHandle>();
  const [folder,go]=useState<string[]>([]);
  const [mode,switchTo]=useState<View>("files");
  const [rows,fill]=useState<Item[]>([]), [query,filter]=useState("");
  const [selected,select]=useState<Item>();
  const [log,entries]=useState<LocalRecord[]>([]);
  const [menu,show]=useState<GateMenuPoint>();
  const [edit,setEdit]=useState<Edit>(),[name,rename]=useState("");
  const [destination,moveTo]=useState<string[]>([]),[folders,setFolders]=useState<string[]>([]);
  const donorReader=useRef<AbortController|null>(null);
  const [donor,setDonor]=useState<{file:File;source:Awaited<ReturnType<typeof copySource>>}>();
  const [matches,offer]=useState<Entry[]>();
  const [error,fail]=useState(""),[note,notify]=useState("");
  const [pending,lock]=useState(false),[progress,percent]=useState<number>();
  const abort=useRef<AbortController|null>(null);
  const [epoch,reload]=useState(0);
  const [reading,scan]=useState(false);
  const [browsing,listTargets]=useState(false);
  const hide=useCallback(()=>show(undefined),[]);
  const journal=useRef(new Map<string,LocalRecord>());
  const owner=lib?.owner||"";
  const disabled=pending||busy||reading;
  const title=l("Local folder","本机文件夹");
  const date=new Intl.DateTimeFormat(locale,{dateStyle:"short",timeStyle:"short"});
  const action={
    rename:l("Rename…","重命名…"),move:l("Move to…","移动到…"),trash:l("Move to trash…","移入回收站…"),
    restore:l("Restore…","还原…"),new:l("Open in new window","在新窗口打开"),
    copy:l("New experiment from…","从此实验新建…"),template:l("Apply to current sample…","应用到当前样本…"),
    open:l("Open","打开")
  };
  const status={done:l("Done","完成"),failed:l("Failed","失败"),cancelled:l("Cancelled","取消"),pending:l("Unconfirmed","未确认")};
  const suffix=edit?.file.name.slice(edit.file.name.lastIndexOf("."))??"";
  const current=rows.filter(item=>(item.file?labelPath(item.file):item.name).toLowerCase().includes(query.trim().toLowerCase()));
  const records=log.filter(row=>(row.from+" "+row.to).toLowerCase().includes(query.trim().toLowerCase()));
  const focus=selected&&current.includes(selected)?selected:current[0];
  function reset() {select(undefined);hide();offer(undefined);fail("");notify("");filter("");setEdit(undefined)}
  function navigate(path:string[],next:View="files") {
    if(pending)return;
    reset();fill([]);go(path);switchTo(next);reload(v=>v+1);
  }
  function cancel(){
    if(pending||abort.current)return;
    if(donor){donorReader.current?.abort();setDonor(undefined);fail("");return}
    if(edit||matches){setEdit(undefined);offer(undefined);fail("");return}
    close();
  }
  useLayoutEffect(()=>{
    const d=dialog.current!;
    d.showModal();
    return ()=>{abort.current?.abort();donorReader.current?.abort();d.close()};
  },[]);
  useEffect(()=>{
    if(!pending)return;
    const leave=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=true;};
    window.addEventListener("beforeunload",leave);
    return ()=>window.removeEventListener("beforeunload",leave);
  },[pending]);
  useEffect(()=>{
    if(!root)return;
    let active=true;
    scan(true);
    void (async()=>{
      if(mode==="history") {
        const stored=await localHistory(root,owner).catch(()=>{
          if(active)fail(l("History limited to this window.","仅显示此窗口内的操作。"));return [];
        });
        const unique=new Map(stored.map(row=>[row.id,row]));
        for(const [id,row] of journal.current)unique.set(id,row);
        if(active)entries(Array.from(unique.values()).sort((a,b)=>b.at-a.at));
        return;
      }
      const {folders,files}=mode==="trash"?{folders:[],files:await listTrash(root)}:await listLocal(root,folder);
      if(active)fill([...folders.map(name=>({name})),...files.map(file=>({name:file.name,file}))]);
    })().catch(e=>{if(active)fail(localError(e,zh))}).finally(()=>{if(active)scan(false)});
    return ()=>{active=false};
  },[root,folder,mode,epoch,owner,zh]);
  useEffect(()=>{
    if(!root||edit?.kind!=="move")return;
    let active=true;
    listTargets(true);setFolders([]);
    void listLocal(root,destination).then(v=>{if(active)setFolders(v.folders)})
      .catch(e=>{if(active)fail(localError(e,zh))}).finally(()=>{if(active)listTargets(false)});
    return ()=>{active=false};
  },[edit,destination,root,zh]);
  function update(done:number,total:number) {percent(total?Math.min(100,Math.round(done*100/total)):0)}
  async function work(fn:(signal:AbortSignal)=>Promise<void>) {
    if(disabled||abort.current)return;
    const token=new AbortController();
    abort.current=token;
    lock(true);fail("");notify("");hide();
    try{await fn(token.signal)}catch(e){
      const message=e instanceof Error?e.message:"";
      if(!(e instanceof Error&&e.name==="AbortError"))
        fail(message==="popup"?l("Allow pop-ups for this site.","请允许该网站弹出窗口。"):
          message==="transfer"?l("Cannot send file. Check the new tab.","文件传送失败，请检查新标签页。"):localError(e,zh));
    }finally{lock(false);abort.current=null;percent(undefined)}
  }
  function pick() {
    void work(async()=>{
      const next=await pickLocalFolder();
      journal.current.clear();entries([]);bind(next);fill([]);go([]);switchTo("files");reset();
    });
  }
  const options=(item:Item)=>{
    const f=item.file;
    const actions:Action[]=[];
    if(!f)return ["open"] as Action[];
    if(f.trashId)return ["restore"] as Action[];
    if(/\.(json|fcs|ffpack)$/i.test(f.name)) {
      if(open)actions.push("open");
      actions.push("new");
      if(open&&/\.json$/i.test(f.name)) {
        actions.push("copy");
        if(applyTemplate)actions.push("template");
      }
    } else if(/\.ncf$/i.test(f.name))actions.push("open");
    actions.push("rename","move","trash");
    return actions;
  };
  function start(item:Item,kind:Action) {
    if(!root||disabled)return;
    hide();notify("");fail("");select(item);
    const f=item.file;
    if(!f){navigate([...folder,item.name]);return}
    if(kind==="rename"||kind==="move"||kind==="trash"||kind==="restore"){
      setEdit({kind,file:f});rename(f.name.slice(0,f.name.lastIndexOf(".")));moveTo(folder);return;
    }
    if(!options(item).includes(kind)) {
      notify(l("This format can only be managed here.","此格式仅支持文件管理。"));return;
    }
    void work(async signal=>{
      if(kind==="new")return sendLocal(readLocal(root,f),signal);
      const input=await readLocal(root,f);
      signal.throwIfAborted();
      if(/\.ncf$/i.test(f.name)){
        const found=lib&&await localMatches(input,lib,signal,update);
        if(!found?.some(file=>file.samples.some(t=>usable(file,t)))) {
          fail(l("No matching indexed NCF. Load this version in Library first.","未匹配到已读取的 NCF。请先在实验库中读取同一版本。"));return;
        }
        offer(found);return;
      }
      if(open&&/\.json$/i.test(input.name)&&(kind==="template"||kind==="open")){
        let template=false;
        if(input.size<=maxTemplateBytes){
          try{parseTemplateFile(await input.text());template=true}catch{/* Try the project reader. */}
        }
        if(template){
          if(!applyTemplate){fail(l("Open a sample before applying a template.","请先打开要应用模板的样本。"));return}
          open(input,"template");close();return;
        }
        if(kind==="template"){
          const reader=new AbortController();
          donorReader.current=reader;
          try{
            const source=await copySource({kind:"file",file:input},reader.signal,zh);
            if(!source.workspace.samples.length)throw Error("empty");
            setDonor({source,file:input});
          }catch{
            reader.abort();
            fail(l("Select an analysis template or a project with samples.","请选择分析模板或包含样本的项目。"));
          }
          return;
        }
      }
      if(open){open(input,kind);close()}
    });
  }
  function chooseDonor(id:string) {
    if(!open||!donor||!applyTemplate)return;
    void work(async signal=>{
      try {
        const data=await donor.source.read(id);
        const text=JSON.stringify(data);
        parseTemplateFile(text);
        const sample=donor.source.workspace.samples.find(s=>s.id===id)!;
        signal.throwIfAborted();
        open(new File([text],donor.file.name+" · "+sample.name+".json",{type:"application/json"}),"template");
        close();
      }catch{
        fail(l("This sample cannot supply an analysis template.","此样本无法用作分析模板。"));
      }
    });
  }
  function defaultAction(item:Item){
    if(item.file?.trashId)return start(item,"restore");
    start(item,!open&&item.file&&/\.(fcs|json|ffpack)$/i.test(item.name)?"new":"open");
  }
  async function record(row:LocalRecord){
    journal.current.set(row.id,row);
    try{await localRecord(root!,owner,row);return true}
    catch{return false}
  }
  function commit(){
    if(!root||!edit)return;
    const {file,kind}=edit;
    const request:LocalAction=kind==="rename"?{kind,name:name+suffix}:kind==="move"?{kind,folder:destination}:{kind};
    void work(async signal=>{
      const handle=root as FileSystemDirectoryHandle & {requestPermission?:(v:{mode:"readwrite"})=>Promise<PermissionState>};
      if(handle.requestPermission&&await handle.requestPermission({mode:"readwrite"})!=="granted")
        throw new DOMException("Permission","NotAllowedError");
      const to=request.kind==="rename"?[...file.folder,request.name].join("/"):request.kind==="move"?
        [...destination,file.name].join("/"):request.kind==="restore"?labelPath(file):trashName+"/"+labelPath(file);
      const row:LocalRecord={id:crypto.randomUUID(),at:Date.now(),action:kind,from:localPath(file),to,status:"pending"};
      await record(row);
      let result:LocalFile;
      try{
        result=await changeLocal(root,file,request,update,signal);
      }catch(error){
        await record({...row,status:error instanceof Error&&error.name==="AbortError"?"cancelled":"failed"});
        throw error;
      }
      const saved=await record({...row,to:localPath(result),status:"done"});
      reset();fill([]);go(result.trashId?file.folder:result.folder);switchTo("files");reload(v=>v+1);
      notify((saved?l("Done","完成"):l("Done · History in this window only","完成 · 记录仅在本窗口保留"))+" · "+result.name);
    });
  }
  function key(e:KeyboardEvent<HTMLButtonElement>,item:Item,i:number){
    const f=item.file;
    if(e.key==="F2"&&f&&!f.trashId)start(item,"rename");
    else if(e.key==="Delete"&&f&&!f.trashId)start(item,"trash");
    else if(e.key==="F10"&&e.shiftKey||e.key==="ContextMenu"){
      const trigger=e.currentTarget,b=trigger.getBoundingClientRect();
      select(item);show({x:b.left+12,y:b.bottom,trigger});
    }else{
      const index={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:current.length-1}[e.key];
      if(index===undefined)return;
      const next=dialog.current?.querySelectorAll<HTMLButtonElement>(".lf-row")[index];
      next?.focus();
    }
    e.preventDefault();
  }
  const icons={open:FolderOpen,new:ExternalLink,copy:FilePlus2,template:Check,rename:Pencil,move:FolderInput,trash:Trash2,restore:RotateCcw};
  const caption={files:l("Files","文件"),trash:l("Trash","回收站"),history:l("History","操作记录")};
  const views={files:List,trash:Trash2,history:History};
  const tabs=(Object.keys(views) as View[]).map(view=>{
    const Icon=views[view];
    return <button key={view} className={"lf-"+view} aria-pressed={view===mode} disabled={disabled}
      onClick={()=>navigate(folder,view)}><Icon size={13}/>{caption[view]}</button>;
  });
  const atHome=folder.length===0;
  const choose=l("Choose folder…","选择文件夹…");
  const target=(parts:string[])=>[root?.name||"/",...parts].join(" / ");
  const path=(parts:string[],onPick:(path:string[])=>void)=>
    <select aria-label={l("Folder path","文件夹路径")} disabled={disabled} value={parts.length}
      onChange={e=>onPick(parts.slice(0,Number(e.target.value)))}>
      {Array.from({length:parts.length+1},(_,i)=><option key={i} value={i}>{target(parts.slice(0,i))}</option>)}
    </select>;
  const mutationBlocked=disabled||!owner;
  function button(item:Item,k:Action,context=false){
    const Icon=icons[k];
    return <button key={k} type="button" data-lf-action={k} role={context?"menuitem":undefined}
      disabled={["trash","rename","move","restore"].includes(k)?mutationBlocked:disabled}
      onClick={()=>start(item,k)}><Icon size={14}/><span>{action[k]}</span></button>
  }
  const cancelButton=<button className="lf-cancel" type="button" disabled={pending} onClick={cancel}>{l("Cancel","取消")}</button>;
  return createPortal(<dialog ref={dialog} className="lf-dialog" aria-label={title}
    onCancel={e=>{e.preventDefault();e.stopPropagation();cancel()}}
    onKeyDown={e=>e.stopPropagation()}>
    <header><FolderOpen size={15}/><strong>{title}</strong>
      <button disabled={pending} aria-label={l("Close","关闭")} className="lf-close" onClick={close}><X size={15}/></button>
    </header>
    {donor?<><div className="lf-matches">
      <strong>{l("Choose a template source","选择模板来源")} · {donor.file.name}</strong>
      {donor.source.workspace.samples.map(s=><button key={s.id} className="lf-donor" disabled={disabled}
        onClick={()=>chooseDonor(s.id)}>{s.name} · {s.id} · {s.plots.length} {l("plots","张图")} · {s.gates.length} {l("gates","个门")}</button>)}
      <small>{l("Review the analysis before applying. Events stay in the original project.","应用前预览分析内容，原项目事件不随模板导入。")}</small>
    </div><footer>{cancelButton}</footer></>:edit?<form onSubmit={e=>{e.preventDefault();commit()}}>
      <div className="lf-edit">
        <strong>{action[edit.kind]}</strong>
        <div className="lf-source" title={localPath(edit.file)}>{labelPath(edit.file)} · {sizes(edit.file.size)}</div>
        {edit.kind==="rename"&&<label><input autoFocus className="lf-name" required aria-label={l("File name","文件名")}
          disabled={pending} value={name} onFocus={e=>e.target.select()} onChange={e=>{fail("");rename(e.target.value)}}/>
          <span>{suffix}</span></label>}
        {edit.kind==="move"&&<>
          <div className="lf-path">
            <button type="button" aria-label={l("Up one folder","上级目录")} disabled={pending||!destination.length}
              onClick={()=>{fail("");moveTo(destination.slice(0,-1))}}><ArrowUp size={14}/></button>
            {path(destination,p=>{fail("");moveTo(p)})}
          </div>
          <div className="lf-folders" aria-busy={browsing}>
            {folders.map(d=><button type="button" data-name={d} key={d} disabled={pending} onClick={()=>{fail("");moveTo([...destination,d])}}>
              <Folder size={14}/><span>{d}</span><ChevronRight size={13}/></button>)}
            {!browsing&&!folders.length&&<small>{l("No subfolders","无子文件夹")}</small>}
          </div>
        </>}
        {edit.kind==="restore"&&<div>{l("Restore to","还原到")} · {target(edit.file.folder)}</div>}
        {edit.kind==="trash"&&<div>{l("Recoverable in","可在此处还原")} · {trashName}</div>}
        <small>{l("Changes the local file. Leave it closed during verification. Space for a copy is required.",
          "将更改本机文件。核对期间请勿编辑文件，需留出一份副本的空间。")}</small>
        <small>{l("This browser records the action and relative paths.","此浏览器会记录操作和相对路径。")}</small>
      </div>
      <footer>{cancelButton}
        <button type="submit" className="lf-confirm" disabled={mutationBlocked||
          (edit.kind==="move"&&(browsing||JSON.stringify(destination)===JSON.stringify(edit.file.folder)))||
          (edit.kind==="rename"&&(!name.trim()||name+suffix===edit.file.name))}>
          {action[edit.kind].replace(/…$/,"")}</button>
      </footer>
    </form>:matches?<><div className="lf-matches">
      <strong>{l("Verified library copies","内容一致的实验库文件")}</strong>
      {lib&&matches.map(file=><section key={file.id}>
        <b>{file.path}</b>
        {file.samples.filter(t=>usable(file,t)).map(tube=><a key={tube.id} data-sd={tube.id}
          href={targetUrl({file,tube},lib)} target="_blank" rel="noopener noreferrer">
          <ExternalLink size={13}/> SD {tube.id} · {tube.name}
        </a>)}
      </section>)}
    </div><footer>{cancelButton}</footer></>:<>
      <div className="lf-tabs">
        <button disabled={disabled} aria-label={choose} title={choose} className="lf-pick" onClick={pick}><FolderOpen size={14}/>{choose}</button>
        {root&&tabs}
      </div>
      {root?<>
        <div className="lf-path">
          {mode==="files"?<>
            <button className="lf-home" aria-label={l("Home folder","主页目录")} disabled={atHome||disabled}
              onClick={()=>navigate([])}><House size={14}/></button>
            <button className="lf-up" aria-label={l("Up one folder","上级目录")} disabled={atHome||disabled}
              onClick={()=>navigate(folder.slice(0,-1))}><ArrowUp size={14}/></button>
            {path(folder,p=>navigate(p))}
          </>:<strong>{root.name||"/"}</strong>}
          <label><Search size={13}/><input type="search" value={query} disabled={disabled} placeholder={l("Find","搜索")}
            aria-label={l("Find local files","搜索本机文件")} onChange={e=>{filter(e.target.value);select(undefined);hide()}}/></label>
          <button className="lf-refresh" aria-label={l("Refresh","刷新")} disabled={disabled}
            onClick={()=>navigate(folder,mode)}><RefreshCw size={14}/></button>
        </div>
        <div className="lf-list" aria-busy={reading}>
          {mode==="history"?records.map(row=><div key={row.id} className="lf-log-row" data-action={row.action} data-status={row.status}>
            <time>{date.format(row.at)}</time><strong>{action[row.action].replace(/…$/,"")}</strong>
            <span>{status[row.status]}</span>
            <div>{row.from} → {row.to}</div>
          </div>):current.map((r,i)=>{
            const f=r.file,Icon=f?FileChartColumn:Folder;
            return <button type="button" className="lf-row" key={idFor(r)} data-name={r.name} tabIndex={r===focus?0:-1}
              disabled={disabled} title={f?labelPath(f):r.name}
              aria-pressed={selected===r} onClick={e=>{select(r);hide();if(e.detail===0)defaultAction(r)}}
              onFocus={()=>select(r)} onDoubleClick={()=>defaultAction(r)} onKeyDown={e=>key(e,r,i)}
              onContextMenu={e=>{
                e.preventDefault();e.stopPropagation();
                if(!disabled){select(r);show({x:e.clientX,y:e.clientY,trigger:e.currentTarget})}
              }}>
              <Icon size={14}/><span>{mode==="trash"&&f?labelPath(f):r.name}</span>
              {f?<><time>{date.format(f.modified)}</time><small>{sizes(f.size)}</small></>:<ChevronRight size={13}/>}
            </button>
          })}
          {!(mode==="history"?records:current).length&&<div className="lf-empty">{reading?l("Reading…","读取中…"):
            query?l("No matches","无匹配项"):l("Empty","暂无内容")}</div>}
        </div>
        <footer>
          <small>{mode==="history"?l("Browser history","浏览器记录"):(mode==="files"?current.length:current.length+" · "+trashName)}</small>
          {mode==="history"&&<AuditLogButton disabled={disabled||!records.length} local={()=>({
            name:root.name,table:logSheet("local",
              [l("Time","时间"),l("Action","操作"),l("Status","状态"),l("From","来源"),l("To","目标"),"ID"],
              records.map(r=>[localStamp(r.at),action[r.action].replace(/…$/,""),status[r.status],r.from,r.to,r.id]))
          })}/>}
          {selected&&mode!=="history"&&options(selected).filter(k=>!["copy","new","template"].includes(k)).map(k=>button(selected,k))}
          {selected&&!options(selected).includes("open")&&mode==="files"&&<small>{l("Manage only","仅文件管理")}</small>}
        </footer>
        {selected&&menu&&<GateMenu label={selected.name} point={menu} close={hide}>
          <strong title={selected.name}>{selected.name}</strong>
          {options(selected).map(k=>button(selected,k,true))}
        </GateMenu>}
      </>:<div className="lf-intro">
        <strong>{l("Browse files on this device","浏览本机文件")}</strong>
        <div>{l("Open FCS, JSON and .ffpack. Match NCF to the library by content.","打开 FCS、JSON 和 .ffpack，按文件内容匹配实验库中的 NCF。")}</div>
        <small>{l("Local edits require confirmation. Library sources stay read-only.","更改本机文件前需确认。实验库源文件保持只读。")}</small>
      </div>}
    </>}
    {error&&<div role="alert">{error}</div>}
    {note&&<div role="status">{note}</div>}
    {pending&&progress!==undefined&&<div className="lf-progress"><progress value={progress} max={100}/>{progress}%
      <button onClick={()=>abort.current?.abort()}>{l("Cancel","取消")}</button></div>}
  </dialog>,document.body);
}
