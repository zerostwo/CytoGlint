import { fileShortcut, shortcutAria } from "./studio-shortcuts";
import { moveMenu, runMenuShortcut } from "./studio-menu-keys";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { documentName, recentName, type RecentDocument } from "./recent-documents";
import { FileInformation, type FileDetails } from "./FileInformation";
import { Info, Printer, History, ListX, FileText, ChevronLeft, ChevronRight, ChevronDown, FileDown, FilePlus2, FileSignature, Files, FolderOpen, Save, X } from "lucide-react";
import { GateMenu, type GateMenuPoint } from "./GateManagerMenu";
import { BrandMark } from "./WorkspaceSettings";
import "./styles/FileMenu.css";

// Starting a blank tab must not carry an NCF, saved revision or transfer ticket.
export function blankAddress() {
  const next = new URL(location.href);
  next.search = "?blank=1";
  next.hash = "";
  return next.href;
}

type Command = () => void;
type Props = {
  studio?: boolean;
  library?: Command;
  audit?: Command;
  zh: boolean;
  blocked: boolean;
  start: Command;
  open?: Command;
  recent?: {
    items: readonly RecentDocument[];
    reopen: (item:RecentDocument)=>void;
    clear: Command;
  };
  folder?: Command;
  fromCurrent?: Command;
  save?: Command;
  saveWell?: boolean;
  download?: Command;
  pack?: Command;
  sign?: Command;
  print?: Command;
  batchPrint?: Command;
  info?: FileDetails;
  canClose: boolean;
};

export function FileMenu(p: Props) {
  const { zh, blocked } = p;
  const [point, show] = useState<GateMenuPoint>();
  const [closing, confirmClose] = useState(false);
  const [details,showDetails]=useState(false);
  const [browsing,browse]=useState(false);
  const recentTitle=zh?"最近文档":"Recent documents";
  const recentButton=useRef<HTMLButtonElement>(null);
  const wasBrowsing=useRef(false);
  const close = useCallback(() => { browse(false);show(undefined); }, []);
  useLayoutEffect(()=>{
    if(point && browsing!==wasBrowsing.current){
      const target=browsing ? document.querySelector<HTMLButtonElement>(".ff-document-list [data-recent]") : recentButton.current;
      target?.focus({preventScroll:true});
    }
    wasBrowsing.current=browsing;
  },[point,browsing]);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDialogElement>(null);
  const title = zh ? "文件" : "File";
  const newName = zh ? "新建空白实验" : "New blank experiment";
  const closeName = zh ? "关闭实验" : "Close experiment";
  const download = zh ? "下载 JSON" : "Download JSON";
  const ask = p.canClose ? () => confirmClose(true) : undefined;
  useLayoutEffect(() => {
    if (!closing) return;
    const node = panel.current!;
    node.showModal();
    return () => node.close();
  }, [closing]);
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      const chord = fileShortcut(e);
      if (!chord || point || closing || blocked || document.querySelector("[data-moving-gate]")) return;
      const target = e.target;
      if ((target instanceof Element && target.closest(
        'input,textarea,select,[contenteditable=true],[role=textbox],[role=menu],#file-explorer'
      )) || document.querySelector('dialog[open],[role=dialog],[role=menu],.modal-backdrop,.plot-axis-menu,.plot-menu')) return;
      // Some browsers reserve these chords. The menu always provides a path.
      const action = chord === "Ctrl N" ? p.start : chord === "Ctrl G" ? p.sign : chord === "Ctrl W" ? ask : undefined;
      if (!action) return;
      e.preventDefault();
      if (!e.repeat) action();
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  });
  const open = (button: HTMLButtonElement) => {
    const rect = button.getBoundingClientRect();
    show({ trigger: button, x: rect.left, y: rect.bottom + 3 });
  };
  const item = (name: string, Icon: typeof Files, action?: Command, key?: string) =>
    action && <button role="menuitem" type="button" disabled={blocked} aria-label={name}
      data-menu-shortcut={key} aria-keyshortcuts={shortcutAria(key)}
      onClick={() => { close(); trigger.current?.focus({preventScroll:true}); action(); }}>
      <Icon size={14}/><span>{name}</span>{key && <kbd>{key}</kbd>}
    </button>;
  return <>
    <button type="button" ref={trigger} className="ff-file-menu" title={title}
      aria-label={title} aria-expanded={!!point} aria-haspopup="menu" disabled={blocked}
      onClick={e => point ? close() : open(e.currentTarget)}
      onKeyDown={e => {
        if (e.key !== "ArrowDown") return moveMenu(e,e.currentTarget,point?close:undefined);
        e.preventDefault(); e.stopPropagation(); open(e.currentTarget);
      }}>
      {p.studio ? (p.zh?"文件":"File") : <><BrandMark/><span>CytoGlint</span><ChevronDown size={12}/></>}
    </button>
    {point && <GateMenu label={browsing?recentTitle:title} point={point} close={close}>
      {browsing && p.recent ? (
        <div className="ff-file-items ff-document-list" onKeyDown={e=>{
          if(e.key==="Escape" || e.key==="ArrowLeft"){
            e.preventDefault();e.stopPropagation();browse(false);
          }
        }}>
          <button type="button" role="menuitem" onClick={()=>browse(false)}
            aria-label={zh?"返回文件菜单":"Back to File"}>
            <ChevronLeft size={14}/><span>{recentTitle}</span><kbd>{zh?"本页":"This tab"}</kbd>
          </button>
          <hr/>
          {p.recent.items.map((doc,i,all)=>{
            const name=documentName(doc);
            const kind=doc.kind==="revision" ? (zh?"版本":"Version") :
              doc.kind==="library" ? (zh?"实验库":"Library") : /\.ffpack$/i.test(doc.file.name) ? "FFPACK" : doc.kind.toUpperCase();
            const duplicate=all.some(other=>other!==doc && recentName(other,0)===recentName(doc,0));
            const label=recentName(doc,duplicate?i+1:0);
            const details=doc.kind==="revision" ? doc.version.id :
              doc.kind==="library" ? doc.entry.digest.slice(0,10) :
              doc.file.size.toLocaleString()+" B · "+new Date(doc.file.lastModified).toLocaleString();
            return <button key={i} role="menuitem" type="button" disabled={blocked}
              data-recent={doc.kind} title={name+" · "+kind+" · "+details}
              aria-label={kind+" · "+name+(duplicate?" · "+(i+1):"")}
              onClick={()=>{
                close();trigger.current?.focus({preventScroll:true});p.recent?.reopen(doc);
              }}>
              <FileText size={14}/><span dir="auto">{label}</span><kbd>{kind}</kbd>
            </button>
          })}
          <hr/>
          <button type="button" role="menuitem" disabled={blocked}
            title={zh?"只清空本页列表，保留文件和实验":"Keep files and workspace, clear this list only"}
            onClick={()=>{close();trigger.current?.focus({preventScroll:true});p.recent?.clear()}}>
            <ListX size={14}/><span>{zh?"清空列表":"Clear list"}</span>
          </button>
        </div>
      ) : (
      <div className="ff-file-items" onKeyDown={e=>{
        if (!runMenuShortcut(e, fileShortcut(e.nativeEvent))) moveMenu(e,point.trigger,close);
      }}>
        {item(zh?"实验库":"Library", FolderOpen, p.library)}
        {item(newName, FilePlus2, p.start, "Ctrl N")}
        {item(zh?"从当前实验新建…":"New from current…", Files, p.fromCurrent)}
        {item(zh?"打开项目 / FCS…":"Open project / FCS…", Files, p.open, "Ctrl O")}
        {item(zh?"导入文件夹…":"Import folder…", FolderOpen, p.folder)}
        {p.recent && <button type="button" role="menuitem" ref={recentButton}
          className="ff-recent-button" aria-label={recentTitle} aria-haspopup="menu"
          disabled={blocked || !p.recent.items.length}
          onKeyDown={e=>{
            if(e.key==="ArrowRight"){e.preventDefault();e.stopPropagation();browse(true)}
          }}
          onClick={()=>browse(true)}>
          <History size={14}/><span>{recentTitle}</span><ChevronRight size={13}/>
        </button>}
        {(p.save || p.download || p.sign) && <hr/>}
        {item(p.saveWell ? (zh?"保存当前孔":"Save well") : (zh?"保存版本":"Save version"), Save, p.save, "Ctrl S")}
        {item(zh?"保存项目包…":"Save package…", FileDown, p.pack)}
        {item(download, FileDown, p.download)}
        {item(zh?"项目签名与日志…":"Signatures and log…", FileSignature, p.sign, "Ctrl G")}
        {(p.print || p.batchPrint) && <hr/>}
        {item(zh?"打印当前样本报告…":"Print sample report…", Printer, p.print)}
        {item(zh?"批量打印报告…":"Batch print reports…", Printer, p.batchPrint)}
        {item(zh?"文件审计轨迹…":"File audit trail…", History, p.audit)}
        {p.info && item(zh?"文件信息…":"File information…", Info, ()=>showDetails(true))}
        {ask && <hr/>}
        {item(closeName+"…", X, ask)}
      </div>)}
    </GateMenu>}
    {details && p.info && <FileInformation zh={zh} info={p.info} close={()=>showDetails(false)}/>}
    {closing && createPortal(
      <dialog ref={panel} className="ff-file-close" aria-label={closeName} onCancel={() => confirmClose(false)}
        onKeyDown={e=>e.stopPropagation()}>
        <header>{closeName}</header>
        <p>{zh ? "关闭后此标签页将打开空白实验，未保存的改动会丢失。" :
          "This tab will open a blank experiment. Unsaved changes will be lost."}</p>
        <footer>
          <button type="button" autoFocus className="button compact" onClick={()=>confirmClose(false)}>
            {zh?"取消":"Cancel"}</button>
          {p.download && <button type="button" disabled={blocked} className="button compact"
            onClick={p.download}>{download}</button>}
          <button type="button" className="button compact" disabled={!ask || blocked}
            onClick={()=>location.replace(blankAddress())}>{zh?"放弃更改并关闭":"Discard and close"}</button>
        </footer>
      </dialog>, document.body)}
  </>;
}
