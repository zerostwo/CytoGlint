import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Calculator, ChevronDown, ChevronLeft, ChevronRight, Eraser, FileDown,
  BookOpen, FileInput, FileStack, FlaskConical, FolderOpen, GitMerge, Images, Info,
  ListFilter, RotateCcw, Search, SlidersVertical, Table2, Tags, type LucideIcon,
} from "lucide-react";
import type { Workspace } from "./types";
import type { RawInventory } from "./raw-inventory";
import type { ImportFcsTarget } from "./import-fcs";
import { filterSamples, sampleCommands, sampleNavigationLabels, type PlateIndex, type PlateSource, type SampleOption } from "./sample-commands";
import "./styles/SampleRibbon.css";

type Props = {
  workspace: Workspace;
  zh: boolean;
  plate?: PlateSource;
  plateInfo?: PlateIndex;
  rawRecords?: RawInventory;
  previous: (() => void) | undefined;
  next: (() => void) | undefined;
  busy: boolean;
  select: (id: string) => void;
  details: () => void;
  keywords: () => void;
  aliases: () => void;
  importFiles?: (dest: ImportFcsTarget) => void;
  copyExperiment?: () => void;
  merge?: () => void;
  demo?: () => void;
  events: (type:"csv"|"fcs31") => void;
  images: () => void;
  absolute: () => void;
  gain: () => void;
  reset?: () => void;
  remove?: () => void;
  advance?: (inherit:boolean) => void;
};

type PickerProps = Pick<Props, "busy" | "select" | "zh" | "advance" | "plate" | "rawRecords"> & { rows: SampleOption[]; index: number };

type ListProps = PickerProps & {
  close: () => void;
  inline?: boolean;
  pending?: boolean;
  listId?: string;
};

// The top menu and the ribbon share ordering, search and ID-based activation.
// In a child page Esc belongs to StudioMenu so it restores the parent row.
export function SampleChoices({
  rows, index, busy, select, zh, advance, plate, rawRecords, close, inline, pending, listId,
}: ListProps) {
  const generated = useId(), id = listId ?? generated;
  const [query, setQuery] = useState("");
  const [cursor, highlight] = useState(Math.max(0,index));
  const active = rows[index];
  const matches = filterSamples(rows, query);
  const current = Math.min(matches.length - 1, cursor);
  const labels = sampleNavigationLabels(zh, !!plate, !!rawRecords);
  const title = pending
    ? (zh ? "选择待填样本" : "Choose a blank sample")
    : labels.picker;
  const open = (row: SampleOption) => {
    if (busy || !row) return;
    close();
    if (pending || row.id !== active?.id) select(row.id);
  };
  useLayoutEffect(() => {
    // Only scroll the results. Scrolling the document would move the active plot.
    const option = document.getElementById(id + "-" + current);
    const list = option?.parentElement;
    if (!list || !option) return;
    const edge = list.getBoundingClientRect(), item = option.getBoundingClientRect();
    if (item.top < edge.top) list.scrollTop -= edge.top - item.top;
    if (item.bottom > edge.bottom) list.scrollTop += item.bottom - edge.bottom;
  }, [id, current, query]);
  return <div className="sample-choice-list" data-inline={inline || undefined} onKeyDown={e=>{
    if (inline && e.key==="Escape" && !e.nativeEvent.isComposing) return;
    e.stopPropagation();
    if (e.nativeEvent.isComposing || busy) return;
    if (e.key==="Tab" || e.key==="Escape") {e.preventDefault();close();return;}
    if (e.key==="Enter") {e.preventDefault();if(current>=0)open(matches[current]);return;}
    if (advance && (e.key==="F3" || e.key==="F4") && !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
      e.preventDefault();close();advance(e.key==="F4");return;
    }
    const step:Record<string,number>={ArrowUp:-1,ArrowDown:1,PageDown:7,PageUp:-7};
    if (Object.hasOwn(step,e.key)) {
      e.preventDefault();
      highlight(Math.max(0,Math.min(matches.length-1,current+step[e.key])));
    }
  }}>
    <label><Search size={14}/><input role="combobox" aria-controls={id}
      aria-expanded="true" aria-autocomplete="list" aria-label={title} disabled={busy}
      aria-activedescendant={current>=0 ? id+"-"+current : undefined}
      placeholder={plate ? (zh?"样本、孔位、SD 或标记":"Sample, well, SD or marker")
        : rawRecords ? (zh?"样本、SD 或标记":"Sample, SD or marker")
        : (zh?"样本、标本、分组或孔位":"Sample, specimen, group or well")}
      value={query} onChange={e=>{highlight(0);setQuery(e.target.value)}}/>
      <small aria-live="polite">{labels.countPrefix}{matches.length}/{rows.length}</small></label>
    <div role="listbox" id={id} aria-label={title}>
      {!matches.length && <p>{zh?"无匹配样本":"No matching samples"}</p>}
      {matches.map((r,i)=><button type="button" key={r.id} id={id+"-"+i} role="option"
        disabled={busy} data-choice-id={r.id} tabIndex={-1} aria-selected={r.id===active?.id} data-current={i===current}
        title={[r.title || r.label,r.title ? "" : r.group,r.original!==r.label ? r.original : ""].filter(Boolean).join(" · ")}
        onPointerDown={e=>{if(e.pointerType==="mouse")e.preventDefault()}} onClick={()=>open(r)}>
        <b>{r.label}</b><span>{pending ? (zh?"待填":"Blank") : r.count.toLocaleString("en-US")}</span>
        {r.group&&<small>{r.group}</small>}</button>)}
    </div>
    {advance&&<footer>
      {[true,false].map(inherit=><button type="button" key={String(inherit)}
        onClick={()=>{if(!busy){close();advance(inherit)}}} disabled={busy}
        onPointerDown={e=>{if(e.pointerType==="mouse")e.preventDefault()}}>
        {inherit ? (zh?"下一样本":"Next sample") : (zh?"不带模板":"Without template")}
        <kbd>{inherit?"F4":"F3"}</kbd>
      </button>)}
    </footer>}
  </div>;
}

function SamplePicker(props: PickerProps) {
  const {rows, index, busy, zh} = props;
  const id = useId();
  const [shown, show] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const expanded = shown && !busy;
  const active = rows[index];
  const close = (focus = false) => {
    show(false);
    if (focus) anchor.current?.focus();
  };
  useLayoutEffect(() => { show(false); }, [active?.id, busy]);
  useLayoutEffect(() => {
    if (!expanded) return;
    const panel = menu.current!, button = anchor.current!;
    function position() {
      const box = button.getBoundingClientRect();
      const left = Math.max(4, Math.min(box.left, window.innerWidth - panel.offsetWidth - 4));
      const below = window.innerHeight - box.bottom;
      const above = below < 160 && box.top > below;
      Object.assign(panel.style, {
        left: left + "px", top: above ? "auto" : box.bottom + 2 + "px",
        bottom: above ? window.innerHeight - box.top + 2 + "px" : "auto",
        maxHeight: Math.max(72, Math.min(344, (above ? box.top : below) - 6)) + "px",
      });
    }
    function leave(e: Event) {
      if (e.target instanceof Node && !panel.contains(e.target) && !button.contains(e.target)) show(false);
    }
    position();
    panel.querySelector("input")?.focus();
    document.addEventListener("pointerdown",leave,true);
    document.addEventListener("focusin",leave,true);
    window.addEventListener("resize",position);
    window.addEventListener("scroll",position,true);
    return () => {
      document.removeEventListener("pointerdown",leave,true);
      document.removeEventListener("focusin",leave,true);
      window.removeEventListener("resize",position);
      window.removeEventListener("scroll",position,true);
    };
  }, [expanded]);
  const labels = sampleNavigationLabels(zh, !!props.plate, !!props.rawRecords);
  const position = labels.countPrefix + (active ? index+1 : "—") + "/" + rows.length;
  const title = active?.title || [active?.label, active?.group].filter(Boolean).join(" · ") || labels.picker;
  return <>
    <button ref={anchor} className="button compact sample-picker" disabled={busy || !rows.length}
      aria-label={labels.picker} aria-description={title+" · "+position} title={title+" · "+position}
      data-command="select" aria-expanded={expanded} aria-controls={expanded ? id : undefined}
      aria-haspopup="listbox" onClick={() => {
        if (expanded) return close();
        show(true);
      }}>
      <b>{active?.label ?? labels.picker}</b><small>{position}</small><ChevronDown size={12}/>
    </button>
    {expanded && createPortal(
      <div ref={menu} className="sample-ribbon-choices">
        <SampleChoices {...props} listId={id} close={()=>close(true)}/>
      </div>,document.body)}
  </>;
}

export default function SampleRibbon(p:Props) {
  const {rows,index,specimen}=sampleCommands(p.workspace,p.plate,p.plateInfo,p.rawRecords);
  const labels=sampleNavigationLabels(p.zh,!!p.plate,!!p.rawRecords);
  const l=(en:string,cn:string)=>p.zh?cn:en;
  const action=(key:string,Icon:LucideIcon,title:string,click?:(()=>void),text?:string,shortcut?:string)=>
    <button type="button" data-command={key}
      className={"button compact"+(key==="copy"?" experiment-copy-trigger":"")}
      aria-label={title} title={title+(shortcut?" · "+shortcut:"")} aria-keyshortcuts={shortcut}
      disabled={p.busy||!click} onClick={click}><Icon size={14}/>{text && <span>{text}</span>}</button>;
  return <div className="command-strip sample-strip group-files" role="group"
    aria-label={l("Sample commands","样本操作")}>
    <div className="cr-unit sample-switch">
      {action("prev",ChevronLeft,labels.previous,p.previous,undefined,"Control+[")}
      <SamplePicker {...p} rows={rows} index={index}/>
      {action("next",ChevronRight,labels.next,p.next,undefined,"Control+]")}
    </div>
    {p.importFiles && <div className="cr-unit">
      {action("import",FileInput,l("Import FCS files","导入 FCS 文件"),
        ()=>p.importFiles!({kind:"root",id:null,ordinary:true}),l("Import","导入"))}
      {action("folder",FolderOpen,l("Import FCS folder","按目录导入 FCS"),
        ()=>p.importFiles!({kind:"root",id:null,folder:true}))}
      {specimen && action("here",FlaskConical,l("Add FCS to this specimen","向当前标本添加 FCS"),
        ()=>p.importFiles!({kind:"specimen",id:specimen}))}
      {p.copyExperiment && action("copy",FileStack,l("New from experiment…","从实验新建…"),p.copyExperiment)}
      {p.merge && action("merge",GitMerge,l("Merge samples","合并样本"),
        rows.length>1?p.merge:undefined,l("Merge","合并"))}
      {p.demo && action("demo",BookOpen,l("Open demo data","打开示例数据"),p.demo)}
    </div>}
    <div className="cr-unit sample-output">
      {action("fcs",FileDown,l("Export FCS file","导出 FCS 文件"),()=>p.events("fcs31"),"FCS")}
      {action("csv",Table2,l("Export CSV file","导出 CSV 文件"),()=>p.events("csv"),"CSV")}
      {action("images",Images,l("Export plots","导出图"),p.images,l("Plots","导出图"))}
    </div>
    <div className="cr-unit">
      {action("details",Info,l("Sample information","样本信息"),p.details,l("Info","信息"))}
      {action("keywords",Tags,l("Edit sample keywords","编辑样本关键字"),p.keywords)}
      {action("aliases",ListFilter,l("Channel names","通道名称"),p.aliases)}
    </div>
    <div className="cr-unit">
      {action("absolute",Calculator,l("Absolute count settings","绝对计数设置"),p.absolute,l("Count","绝对计数"))}
      {action("gain",SlidersVertical,l("Post gain","后增益"),p.gain,l("Post gain","后增益"))}
      {action("reset",RotateCcw,l("Remove all post gain","清除全部后增益"),p.reset)}
      {p.remove&&action("remove",Eraser,l("Delete events…","删除事件…"),p.remove)}
    </div>
  </div>;
}
