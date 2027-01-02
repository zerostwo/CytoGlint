import LocalFolderButton from "./LocalBrowser";
import { TemplateShelf } from "./TemplateShelf";
import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent} from "react";
import {
  Archive, ArrowUp, Files, ChevronLeft, ChevronRight, Database, ExternalLink, FileChartColumn,
  FilePlus2, Folder, FolderOpen, FolderTree, History, House, RefreshCw, Search, X,
} from "lucide-react";
import {GateMenu, type GateMenuPoint} from "./GateManagerMenu";
import type {CopySource} from "./experiment-source";
import {useI18n} from "./i18n";
import {linkedSources, type Entry, type Revision, type Source, type Tube} from "./library";
import {libraryLabel} from "./library-labels";
import {preparationStatus} from "./library-preparation";
import {useDirectory} from "./file-explorer";
import {acquisitionPage, acquisitionPageSize} from "./acquisition-selection";
import {directory, rowsFor, targetFor, targetUrl, type Row} from "./file-explorer-model";
import "./styles/FileExplorer.css";

type Props = {
  busy: boolean; onClose: () => void;
  session: object; deferOpen: boolean;
  onLocal?: import("./local-file-session").OpenLocal;
  origins: Source[]; revisionId?: string;
  onAdd?: (file: Entry,tube: Tube) => void;
  onRestore?: (revision: Revision) => void;
  onTemplate?: (file: File) => void;
  onManage?: (open: boolean) => void;
  onCopy?: (source: CopySource) => void;
};

const tab = (url: string) => window.open(url,"_blank","noopener,noreferrer");

export default function FileExplorer(props: Props) {
  const {locale} = useI18n();
  const zh = locale==="zh-CN";
  const title = zh ? "文件浏览器" : "File Explorer";
  const [shelf,openShelf]=useState(false);
  const {onManage}=props;
  useEffect(()=>{
    if(!shelf)return;
    onManage?.(true);
    return ()=>onManage?.(false);
  },[shelf,onManage]);
  useEffect(()=>{if(props.busy)openShelf(false);},[props.busy]);
  const templates=zh?"本地模板库":"Local templates";
  const {lib,loading,error,refresh,jobs,prepare:load,cancel} = useDirectory(props.session,props.busy || props.deferOpen,props.onAdd);
  const [path,go] = useState("");
  const [query,search] = useState("");
  const [selected,select] = useState("");
  const [menu,showMenu] = useState<GateMenuPoint>();
  const close = useCallback(()=>showMenu(undefined),[]);
  const [opened,setOpened] = useState<Set<string>>();
  const tree = useRef<HTMLDivElement>(null);
  // In an NCF workspace the parent supplies a fresh one-element source list
  // while redrawing. Index the library only when the source identity changes.
  const identity = JSON.stringify(props.origins.map(({id,sample,sha})=>({id,sample,sha})));
  const model = useMemo(()=>lib && directory(lib,JSON.parse(identity),props.revisionId,zh),
    [lib,identity,props.revisionId,zh]);
  const folder = model?.folders.get(path) ?? model?.root;
  const expanded = opened ?? model?.visible;
  const rows = useMemo(()=>folder && expanded ? rowsFor(folder,expanded,query) : [],[folder,expanded,query]);
  const [requested,setPage] = useState(0);
  const {visible,page,pages,offset} = acquisitionPage(rows, requested);
  const active = visible.find(r=>r.key===selected);
  const focused = active ?? visible.find(r=>r.node.kind!=="folder" && r.node.current) ?? visible[0];
  const pendingFocus = useRef<number | null>(null);
  const focusRow = (index:number) =>
    tree.current?.querySelectorAll<HTMLButtonElement>('[role="treeitem"]')[index]?.focus();
  useLayoutEffect(()=>{
    if(page!==requested) setPage(page);
    if(pendingFocus.current===null) return;
    const index = pendingFocus.current-offset;
    pendingFocus.current=null;
    if(tree.current) tree.current.scrollTop=0;
    focusRow(index);
  },[page,requested,offset]);
  function moveTo(index: number) {
    if(index<0 || index>=rows.length) return;
    if(index>=offset && index<offset+visible.length) return focusRow(index-offset);
    pendingFocus.current=index;
    setPage(Math.floor(index/acquisitionPageSize));
  }
  useEffect(()=>{if(!active) close();},[active,close]);
  function navigate(next: string) {
    go(next); search(""); setPage(0); select(""); close();
    if(tree.current) tree.current.scrollTop=0;
  }
  function disclose(row: Row) {
    if(row.expanded===undefined || (query.trim() && row.node.kind==="folder")) return;
    const next = new Set(expanded);
    if(row.expanded) next.delete(row.key); else next.add(row.key);
    setOpened(next);
  }
  const preparable = (row: Row) => {
    const n = row.node;
    return n.kind==="file" && /\.(?:fcs|ncf)$/i.test(n.file.path) && (!n.file.cached || !n.file.samples.length || n.file.job?.state==="error") &&
      !!n.file.online && /^[a-f0-9]{64}$/.test(n.file.id);
  };
  function open(row: Row, separate=false) {
    close();
    const n = row.node;
    if(n.kind==="folder") return navigate(n.key);
    if(!lib || props.busy) return;
    if(n.kind==="file" && jobs.waiting(n.file.id)) return;
    if(n.kind==="file" && preparable(row)) {
      void load(n.file);
      return;
    }
    const target = targetFor(row,props.origins);
    if(!target) return;
    if(!separate && "file" in target && target.tube.id==="fcs" && props.onAdd)
      return props.onAdd(target.file,target.tube);
    const url = targetUrl(target,lib);
    if(!separate && "revision" in target && props.onRestore && url.startsWith("/?explorer=")) {
      const r = target.revision;
      return props.onRestore({...r,sources:linkedSources(r,lib)});
    }
    // A hosted NCF or a replacement project needs its own analysis instance.
    tab(url);
  }
  function keyboard(event: KeyboardEvent<HTMLButtonElement>,index: number) {
    const row = rows[index];
    let next = index;
    switch(event.key) {
      case "ArrowUp": next--; break;
      case "ArrowDown": next++; break;
      case "PageUp": next=Math.max(0,index-acquisitionPageSize); break;
      case "PageDown": next=Math.min(rows.length-1,index+acquisitionPageSize); break;
      case "Home": next=0; break;
      case "End": next=rows.length-1; break;
      case "ArrowRight":
        if(row.expanded) next++; else disclose(row);
        break;
      case "ArrowLeft":
        if(row.expanded) disclose(row);
        else if(row.depth>0) while(next>0 && rows[next].depth>=row.depth) next--;
        break;
      case "Enter": if(!event.repeat) open(row); break;
      case "F10":
      case "ContextMenu": {
        if(event.key==="F10" && !event.shiftKey) return;
        const trigger = event.currentTarget;
        const rect = trigger.getBoundingClientRect();
        select(row.key);
        showMenu({trigger,x:rect.left+14,y:rect.bottom});
        break;
      }
      default: return;
    }
    event.stopPropagation();
    event.preventDefault();
    if(next!==index) moveTo(next);
  }
  const item = active?.node;
  const file = item?.kind==="file" ? item.file : undefined;
  const revision = item?.kind==="revision" ? item.revision : undefined;
  const target = active && targetFor(active,props.origins);
  const sd = target && "file" in target && target.tube.id!=="fcs" ? " · SD "+target.tube.id : "";
  const prepare = active && preparable(active);
  const waiting = file && jobs.waiting(file.id);
  const stopped = file && jobs.stopped.has(file.id) && file.job?.state==="loading";
  const issue = file?.job?.state==="error" && !waiting ? preparationStatus(file,zh) : "";
  const status = stopped ? (zh?"已取消载入，服务器可能仍在准备文件。":"Load cancelled. The server may still prepare the file.") :
    waiting && file.job?.state==="loading" ? preparationStatus(file,zh) : "";
  const feedback = error || issue || status;
  const canOpen = item?.kind==="folder" || (!props.busy && !waiting && (!!target || prepare));
  const openLabel = prepare ? (zh?"读取样本列表":"Load samples") :
    item?.kind==="folder" ? (zh?"打开文件夹":"Open folder") : (zh?"打开":"Open")+sd;
  const manage = (key?: string) => {
    close();
    tab(key && /^[a-f0-9]{20}$/.test(key) ? "/?folder="+key : "/");
  };
  const dates = useMemo(()=>({
    full: new Intl.DateTimeFormat(locale,{dateStyle:"short",timeStyle:"medium"}),
    short: new Intl.DateTimeFormat(locale,{month:"numeric",day:"numeric"}),
  }),[locale]);
  const info = (row: Row) => {
    const node = row.node;
    if(node.kind==="folder") return node.path;
    if(node.kind==="revision") return node.label+" · "+dates.full.format(node.revision.stamp*1000);
    const f = node.file;
    const timestamp = /^\d+$/.test(f.modified) ? Number(f.modified)*1000 : Date.parse(f.modified);
    if (f.job?.state==="error") return preparationStatus(f,zh);
    const status = row.tube?.error;
    const modified = Number.isFinite(timestamp) ? dates.full.format(timestamp) : "";
    return [f.path, row.tube ? row.label : modified, status && libraryLabel(status)].filter(Boolean).join("\n");
  };
  const home = zh?"主页目录":"Home folder", up = zh?"上级目录":"Up one folder";
  const reload = zh?"刷新":"Refresh", library = zh?"在实验库中管理":"Manage in Library";
  const find = zh?"搜索文件或样本":"Find file or sample", hide = zh?"隐藏文件浏览器":"Hide File Explorer";
  return <section className="ff-explorer" aria-label={title}>
    <div className="dock-heading"><FolderTree size={14}/><strong>{title}</strong>
      <LocalFolderButton lib={lib} busy={props.busy} open={props.onLocal} applyTemplate={!!props.onTemplate} compact onManage={onManage}/>
      <button type="button" title={templates} aria-label={templates} disabled={props.busy}
        onClick={()=>openShelf(true)}><Files size={14}/></button>
      {shelf&&!props.busy&&<TemplateShelf close={()=>openShelf(false)} pick={props.onTemplate}/>}
      <button title={library} aria-label={library} onClick={()=>manage()}><Database size={14}/></button>
      <button title={hide} aria-label={hide} onClick={props.onClose}><X size={14}/></button>
    </div>
    <div className="fe-tools">
      <button title={home} aria-label={home} onClick={()=>{setOpened(undefined);navigate("");}}><House size={14}/></button>
      <button title={up} aria-label={up} disabled={!folder?.parent} onClick={()=>navigate(folder?.parent?.key??"")}><ArrowUp size={14}/></button>
      <select aria-label={zh?"当前路径":"Current path"} title={folder?.path} value={folder?.key??""}
        onChange={e=>navigate(e.target.value)} disabled={!model}>
        {model?.paths.map(f=><option key={f.key} value={f.key}>{f.path}</option>)}
      </select>
      <button title={reload} aria-label={reload} disabled={loading} onClick={()=>void refresh()}><RefreshCw size={13}/></button>
    </div>
    <label className="manager-search"><Search size={13}/><input type="search" placeholder={find} aria-label={find}
      value={query} onChange={e=>{search(e.target.value);setPage(0);select("");close();if(tree.current)tree.current.scrollTop=0;}}/></label>
    <div ref={tree} className="fe-tree" data-feedback={!!feedback} role="tree" aria-label={title} aria-busy={loading}>
      {visible.map((row,index)=>{
        const {node,tube} = row;
        const current = node.kind!=="folder" && node.current &&
          (!tube || (node.kind==="file" && props.origins.some(o=>o.id===node.file.id && o.sample===tube.id)));
        const archive = node.kind==="folder" && node.key==="archive";
        const Icon = node.kind==="revision" || node.key==="saved" ? History :
          archive ? Archive : node.kind==="folder" ? (row.expanded?FolderOpen:Folder) : FileChartColumn;
        const f = node.kind==="file" && !tube ? node.file : undefined;
        const extra = f && (f.job?.state==="loading" || jobs.waiting(f.id)) ?
          jobs.stopped.has(f.id) ? (zh?"已取消":"Cancelled") :
          !f.job?.bytes || f.job.bytes >= f.size ? "…" : preparationStatus(f,zh) :
          f?.job?.state==="error" ? (zh?"读取失败":"Failed") :
          f && !f.cached && !f.online ? (zh?"离线":"Offline") : tube?.error ? "!" :
          node.kind==="revision" ? dates.short.format(node.revision.stamp*1000) :
          f && row.matches ? row.matches.length.toLocaleString(locale)+" / "+f.samples.length.toLocaleString(locale) :
          f && row.expanded!==undefined ? f.samples.length.toLocaleString(locale) : undefined;
        return <button role="treeitem" type="button" key={row.key} tabIndex={focused===row?0:-1}
          title={info(row)} aria-label={row.label} aria-expanded={row.expanded} aria-selected={active===row}
          aria-level={row.depth+1} aria-current={current||undefined} data-kind={node.kind}
          style={{paddingLeft:Math.min(5,row.depth)*12+2}}
          onMouseDown={e=>{if(e.button===2) e.preventDefault();}}
          onFocus={()=>select(row.key)}
          onClick={e=>{close();select(row.key);if((e.target as Element).closest(".fe-chevron")) disclose(row);}}
          onDoubleClick={e=>{if(!(e.target as Element).closest(".fe-chevron")) open(row);}}
          onKeyDown={e=>keyboard(e,offset+index)}
          onContextMenu={e=>{
            e.preventDefault();e.stopPropagation();select(row.key);
            showMenu({x:e.clientX,y:e.clientY,trigger:e.currentTarget});
          }}>
          <span className="fe-chevron">{row.expanded!==undefined && <ChevronRight size={13}/>}</span>
          <Icon size={14}/><span className="fe-label">{row.label}</span>{extra!=null && <small>{extra}</small>}
        </button>;
      })}
    </div>
    {pages>1 && <div className="fe-pager">
      <button type="button" aria-label={zh?"上一页":"Previous page"} disabled={!page}
        onClick={()=>moveTo(offset-acquisitionPageSize)}><ChevronLeft size={14}/></button>
      <span aria-live="polite">{offset+1}–{offset+visible.length} / {rows.length}</span>
      <button type="button" aria-label={zh?"下一页":"Next page"} disabled={page+1>=pages}
        onClick={()=>moveTo(offset+visible.length)}><ChevronRight size={14}/></button>
    </div>}
    {!rows.length && !error && <div className="fe-empty" role="status">{loading ? (zh?"加载中…":"Loading…") :
      query.trim() ? (zh?"无匹配项":"No matches") : (zh?"目录为空":"Empty folder")}</div>}
    {feedback && <div className="fe-feedback" role={error || issue ? "alert" : "status"}>{feedback}</div>}
    <div className="fe-selection" aria-hidden={!active}>
      <span title={active && info(active)}>{revision?new Date(revision.stamp*1000).toLocaleString(locale,{dateStyle:"short",timeStyle:"short"}):active?.label}</span>
      {file && waiting ?
        <button onClick={()=>cancel(file.id)}>{zh?"取消载入":"Cancel load"}</button> :
        <button disabled={!canOpen} onClick={()=>active && open(active)}>{openLabel}</button>}
    </div>
    {active && menu && <GateMenu label={active.label} point={menu} close={close}>
      <strong title={info(active)}>{active.label}</strong>
      <button role="menuitem" onClick={()=>open(active)} disabled={!canOpen}><FolderOpen size={14}/><span>{openLabel}</span></button>
      {target && <button role="menuitem" disabled={props.busy} onClick={()=>open(active,true)}>
        <ExternalLink size={14}/><span>{zh?"在新窗口打开":"Open in New Window"}</span></button>}
      {revision && props.onCopy && revision.sources.every(s=>s.sample==="fcs") &&
        <button role="menuitem" disabled={props.busy} onClick={()=>{close();props.onCopy?.({kind:"version",revision});}}>
          <FilePlus2 size={14}/><span>{zh?"从此版本新建实验":"New Experiment from…"}</span></button>}
      {file && <button role="menuitem" onClick={()=>manage(file.folder)}><Database size={14}/><span>{library}</span></button>}
    </GateMenu>}
  </section>;
}
