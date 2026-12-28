import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronRight, Ellipsis, FileChartColumn, FolderOpen } from "lucide-react";
import { aliasValues, applyAliases, canAlias, MAX_ALIAS_LENGTH, planAliases, type ChannelAliases } from "./channel-aliases";
import { sampleDetails } from "./bridge";
import { gainRecord, studioGain } from "./studio-gains";
import { studioParameter, studioParameterTable } from "./studio-parameters";
import type { Sample, Workspace } from "./types";
import "./styles/v8-panels.css";

// Reset panel visibility without remounting the library, tree or plate editors.
export const StudioLayoutReset = createContext(0);

export function usePanelToggle(initial: boolean) {
  const reset = useContext(StudioLayoutReset);
  const [value, set] = useState(initial);
  useLayoutEffect(() => set(initial), [reset, initial]);
  return [value, set] as const;
}

type Props = {
  sample?: Sample | null;
  session: object;
  sourceWell?: boolean;
  workspace?: Workspace | null;
  aliases: ChannelAliases;
  commitAliases: (aliases: ChannelAliases) => void;
  editAlias: (index: number) => void;
  libraryName?: string | null;
  canExplore: boolean;
  explorerOpen: boolean;
  toggleExplorer: () => void;
  disabled: boolean;
  zh: boolean;
  children: ReactNode;
};

function Divider({label}: {label: string}) {
  const track = useRef<HTMLDivElement>(null);
  const [value, set] = useState(50);
  useEffect(() => {
    const top = track.current?.previousElementSibling;
    if (!top) return;
    const observer = new ResizeObserver(() => {
      const total = top.parentElement?.clientHeight;
      if (total) set(Math.round(100 * top.clientHeight / total));
    });
    observer.observe(top);
    return () => observer.disconnect();
  }, []);
  function resize(percent?: number) {
    const dock = track.current!.parentElement!;
    if (percent == null) dock.style.removeProperty("--studio-split");
    else dock.style.setProperty("--studio-split", Math.min(90, Math.max(10, percent)) + "%");
  }
  return <div ref={track} className="studio-row-divider" role="separator" aria-orientation="horizontal"
    aria-label={label} aria-valuenow={value} aria-valuemin={0} aria-valuemax={100} tabIndex={0}
    onPointerDown={e => { if (!e.button) e.currentTarget.setPointerCapture(e.pointerId); }}
    onPointerMove={e => {
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
      const box = e.currentTarget.parentElement!.getBoundingClientRect();
      resize(100 * (e.clientY - box.top) / box.height);
    }}
    onKeyDown={e => {
      if (e.key === "Home") resize();
      else if (e.key === "ArrowUp" || e.key === "ArrowDown") resize(value + (e.key === "ArrowUp" ? -4 : 4));
      else return;
      e.preventDefault();
    }}
    onDoubleClick={() => resize()}/>;
}

// Resize the lower dock from its top edge, including directly from collapsed.
export function GateDivider({zh, expand}: {zh:boolean; expand:(open:boolean)=>void}) {
  const ref = useRef<HTMLDivElement>(null);
  const [percent, setPercent] = useState(0);
  useLayoutEffect(() => {
    const dock = ref.current!.nextElementSibling as HTMLElement;
    const area = dock.parentElement!;
    const observer = new ResizeObserver(() => {
      if (area.clientHeight) setPercent(Math.round(100 * dock.offsetHeight / area.clientHeight));
    });
    observer.observe(dock);
    observer.observe(area);
    return () => observer.disconnect();
  }, []);
  function resize(height?: number) {
    const area = ref.current!.parentElement!;
    if (height == null) area.style.removeProperty("--cg-dock");
    else if (height < 56) { expand(false); return; }
    else area.style.setProperty("--cg-dock", Math.min(height, area.clientHeight) + "px");
    expand(true);
  }
  const label = zh ? "调整门管理与统计面板高度" : "Resize Gate Manager and statistics";
  return <div ref={ref} role="separator" aria-orientation="horizontal" aria-controls="gate-manager"
    aria-label={label} aria-valuenow={percent} title={label} tabIndex={0} className="studio-row-divider gate-divider"
    onDoubleClick={()=>resize()}
    onPointerDown={e=>{if(!e.button) e.currentTarget.setPointerCapture(e.pointerId)}}
    onPointerMove={e=>{
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
      const area = e.currentTarget.parentElement!;
      resize(area.getBoundingClientRect().bottom - e.clientY);
    }}
    onKeyDown={e=>{
      const dock = e.currentTarget.nextElementSibling as HTMLElement;
      if (e.key === "Home") resize();
      else if (e.key === "End") expand(false);
      else if (e.key === "ArrowUp") resize(dock.offsetHeight + 40);
      else if (e.key === "ArrowDown") resize(dock.offsetHeight <= 132 ? 0 : dock.offsetHeight - 40);
      else return;
      e.preventDefault();
      e.stopPropagation();
    }}/>;
}

function Fold({label, open, toggle}: {label: string; open: boolean; toggle: () => void}) {
  return <button type="button" className="studio-fold" aria-expanded={open} onClick={toggle}>
    <ChevronRight size={13} aria-hidden/>{label}
  </button>;
}

export function StudioManagerHeading({label, zh, filtering, clear}: {
  label: string; zh: boolean; filtering?: boolean; clear?: () => void;
}) {
  const [expanded, expand] = usePanelToggle(true);
  const [options, toggle] = usePanelToggle(false);
  const tools = zh ? "样本工具" : "Sample tools";
  return <>
    <Divider label={zh ? "孔板高度" : "Plate height"}/>
    <header className="studio-head studio-manager-head" data-tools={options || !!filtering}>
      <Fold label={label} open={expanded} toggle={() => expand(!expanded)}/>
      {expanded && <button type="button" title={tools} aria-label={tools} aria-expanded={options || !!filtering}
        onClick={() => {
          if (filtering) clear?.();
          toggle(!options && !filtering);
        }}><Ellipsis size={14}/></button>}
    </header>
  </>;
}

export function SampleColumns({zh}: {zh: boolean}) {
  return <div className="studio-columns"><span>{zh ? "样本" : "Sample"}</span>
    <span>{zh ? "事件" : "Events"}</span></div>;
}

function useGainRecord(sample: Props["sample"], session: object, disabled: boolean) {
  type Reading = {session: object; key: string; detail: ReturnType<typeof gainRecord> | null};
  const [reading, setReading] = useState<Reading>();
  const id = sample?.id;
  const key = sample && JSON.stringify([id, sample.sourceName ?? sample.name, sample.events,
    (sample.source_original_channels ?? sample.original_channels).map(c => c.name)]);
  const detail = reading?.session === session && reading.key === key ? reading.detail : undefined;
  useEffect(() => {
    if (!id || !key || disabled || detail !== undefined) return;
    let live = true;
    sampleDetails([id]).then(records => gainRecord(id, records)).catch(() => null)
      .then(detail => { if (live) setReading({key, session, detail}); });
    return () => { live = false; };
  }, [id, key, session, disabled, detail]);
  return detail;
}

function Parameters({sample, session, sourceWell: linkedWell, workspace, aliases, commitAliases, editAlias, zh, disabled}: Props) {
  // The carrier for a source well may be generated FCS. Its keywords do
  // not establish acquisition settings, and a pending read blocks well switches.
  const provenance = sample?.native_acquisition?.provenance as {recipe?: string} | undefined;
  const sourceWell = linkedWell || provenance?.recipe === "ncf-native-acquisition-v1";
  const record = useGainRecord(sourceWell ? undefined : sample, session, disabled);
  const [edit, editing] = useState<{index: number; value: string; invalid?: boolean}>();
  useEffect(() => editing(undefined), [sample, aliases, disabled]);
  if (!sample) return <p className="studio-empty">{zh ? "尚未选择样本" : "No sample selected"}</p>;
  const values = aliasValues(aliases, sample);
  const gain = studioGain(sample, record, zh, sourceWell);
  const {rows, pulses} = studioParameterTable(sample, values);
  function save() {
    if (disabled || !edit || !sample || !workspace) return;
    if (edit.value === (values.get(edit.index) ?? "")) return editing(undefined);
    const plan = planAliases(workspace, aliases, sample.id, new Map([[edit.index, edit.value]]));
    if (plan.errors.length) {
      editing({...edit, invalid: true});
      return;
    }
    try {
      commitAliases(applyAliases(workspace, aliases, plan));
      editing(undefined);
    } catch {
      editing(undefined);
      editAlias(edit.index);
    }
  }
  return <div className="studio-table" data-width={pulses.length === 3}>
    <div className="studio-parameter studio-columns">
      <span>{zh ? "参数" : "Parameter"}</span><span>{zh ? "别名" : "Alias"}</span>
      <span title={sourceWell ? (zh ? "记录的检测器增益" : "Recorded detector gain") :
        zh ? "检测器增益 · G 表示放大器增益 $PnG · 悬停查看各通道"
        : "Detector gain · G indicates amplifier gain $PnG · Hover for each channel"}>{zh ? "增益" : "Gain"}</span>
      {pulses.map((p,i) => <span key={p} title={(zh ? ["面积","高度","宽度"] : ["Area","Height","Width"])[i]}>{p}</span>)}
    </div>
    {rows.map(row => {
      const {channels, valid} = row;
      const editable = valid.filter(c => canAlias(sample, c.index));
      const {index} = editable.find(c => c.measure === "A") ?? editable[0] ?? valid[0] ?? channels[0];
      const primary = sample.channels[index];
      const { name, alias, tone } = row;
      const info = channels.map(({index: i}) => {
        const {name, label} = sample.channels[i];
        return [name, label, values.get(i), sample.unavailable_channels?.[i]].filter(Boolean).join(" · ");
      }).join("\n");
      const reading = gain(valid);
      const title = (zh ? "编辑别名" : "Edit alias") + " · " + primary.name;
      return <div key={index} className="studio-parameter" title={info} data-unavailable={!valid.length}>
        <span><i style={{background: tone ?? "var(--ff-hair)"}}/>{name}</span>
        {edit?.index === index ? <input autoFocus aria-label={title} value={edit.value}
          placeholder={studioParameter(sample, index).alias}
          onFocus={e => e.currentTarget.select()} maxLength={MAX_ALIAS_LENGTH} aria-invalid={edit.invalid}
          onChange={e => editing({index, value:e.currentTarget.value})} onBlur={() => editing(undefined)}
          onKeyDown={e => {
            e.stopPropagation();
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") { e.preventDefault(); save(); }
            if (e.key === "Escape") editing(undefined);
          }}/> : editable.length ? <button type="button" title={title + "\n" + info} aria-label={title}
          disabled={disabled} onClick={() => editable.length > 1 || !workspace
            ? editAlias(index) : editing({index, value: values.get(index) ?? ""})}>{alias || "—"}</button> : <span>{alias || "—"}</span>}
        <span title={reading.title} aria-label={reading.title}>{reading.value}</span>
        {pulses.map(p => {
          const pulse = valid.find(c => c.measure === p);
          return <span key={p}>{pulse && <Check aria-label={sample.channels[pulse.index].name} size={12}/>}</span>;
        })}
        {edit?.index === index && edit.invalid && <small role="alert">{zh ? "别名无效或已占用" : "Invalid or duplicate alias"}</small>}
      </div>;
    })}
  </div>;
}

export function StudioPanels(props: Props) {
  const {sample, zh, disabled, editAlias, libraryName, explorerOpen, canExplore, toggleExplorer} = props;
  const [top, expand] = usePanelToggle(true);
  const [library, show] = usePanelToggle(true);
  const [tools, more] = usePanelToggle(false);
  useEffect(() => { if (explorerOpen) show(true); }, [explorerOpen]);
  const parameters = zh ? "参数" : "Parameters";
  const aliases = zh ? "通道别名" : "Channel aliases";
  const heading = zh ? "文件库" : "Library";
  const folders = zh ? "浏览文件库" : "Browse library";
  const controls = zh ? "文件库工具" : "Library tools";
  const name = libraryName || sample?.sourceName || sample?.name;
  const first = sample?.channels.findIndex((_, i) => canAlias(sample, i)) ?? -1;
  return <aside className="studio-left" aria-label={parameters + " · " + heading}>
    <section className="studio-parameters" data-open={top}>
      <header className="studio-head">
        <Fold label={parameters} open={top} toggle={() => expand(!top)}/>
        {first >= 0 && <button type="button" title={aliases} aria-label={aliases} disabled={disabled}
          onClick={() => editAlias(first)}><Ellipsis size={14}/></button>}
      </header>
      {top && <Parameters key={sample?.id} {...props}/>}
    </section>
    <Divider label={zh ? "参数面板高度" : "Parameters height"}/>
    <section className="studio-library" data-open={library} data-tools={tools}>
      <header className="studio-head">
        <Fold label={heading} open={library} toggle={() => show(!library)}/>
        {canExplore && <button type="button" title={explorerOpen ? controls : folders}
          aria-label={explorerOpen ? controls : folders} aria-expanded={library && explorerOpen && tools}
          onClick={() => { show(true); if (!explorerOpen) toggleExplorer(); else more(!library || !tools); }}>
          <FolderOpen size={14}/>
        </button>}
      </header>
      {props.children}
      {library && !explorerOpen && (name
        ? <div className="studio-current" title={name}><FileChartColumn size={13}/>{name.split(/[\\/]/).pop()}</div>
        : canExplore && <button type="button" className="studio-browse" onClick={toggleExplorer}>{folders}</button>)}
    </section>
  </aside>;
}
