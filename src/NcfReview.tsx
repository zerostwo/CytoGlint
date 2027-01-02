import { StudioManagerHeading } from "./StudioPanels";
import {TreeFold, treeArrows} from "./TreeOutline";
import ActiveSample from "./ActiveSample";
import {useI18n} from "./i18n";
import {formatNumber,formatFieldValue} from "./display-number";
import {analysisOptions} from "./analysis-options";
import { useEffect, useRef, useState, useImperativeHandle } from "react";
import PlateOverview, { PlateViewButton } from "./PlateOverview";
import { sourceOverview } from "./plate-overview";
import { Tags, Info, Check, FolderOpen, Search, ChevronLeft, ChevronRight, FileChartColumn, Folder, TestTube, TestTubes, X } from "lucide-react";
import type { Acquisition, Snapshot } from "./ncf-data";
import type { Sample } from "./types";
import NcfMatrix from "./NcfMatrix";
import { groupTargets } from "./group-gates";
import { cachedWells,wellGateCount,hasGroupGates,usingServerWell } from "./bridge";
import type { SourceSampleMenu } from "./TreeCommands";
import { sampleRowActions } from "./SampleNames";
import "./styles/NcfReview.css";

export let ncf = typeof window !== "undefined" ? window.__ncf : undefined;
const keys = new Map<string, string | undefined>();
export function installSnapshot(value: Snapshot) {
  ncf = window.__ncf = value;
  keys.clear();
  for (const t of value.samples)
    for (const g of t.gates) keys.set(`ncf-${t.id}-g${g.id}`, g.ink);
}
if (ncf) installSnapshot(ncf);
export const sourceInk = (id: string) => keys.get(id);
const numberFormat = new Intl.NumberFormat("en-US");
const fmt = (num: number | null | undefined) =>
  num == null ? "—" : numberFormat.format(num);
export function compareGates(tube: Acquisition, s: Sample) {
  return tube.gates.map((g) => {
    const current = s.gates.find(
      (item) => item.id === `ncf-${tube.id}-g${g.id}`,
    );
    return {
      ...g,
      current,
      delta: current?.count == null ? null : current.count - g.stat.inGate,
    };
  });
}

export function NcfNavigator({
  sample, plateControl, studio = false, tube, busy, groupDrop, linked, open, link, children, sampleName, rename, info, keywords, onActiveMenu, views,
}: {
  sample?: Sample;
  studio?: boolean;
  tube: Acquisition;
  groupDrop?:(drop:import("./GroupGates").GroupDrop)=>void;
  plateControl?: import("./view-scale").PlateControl;
  busy: boolean;
  linked: boolean;
  sampleName: (s: Acquisition) => string;
  rename: (s: Acquisition) => void;
  onActiveMenu?: SourceSampleMenu;
  info?: () => void;
  keywords?: () => void;
  open: (t: Acquisition) => void;
  link: () => void;
  children: React.ReactNode;
  views?: React.ReactNode;
}) {
  const {t, locale} = useI18n();
  const zh = locale === "zh-CN";
  const [query, setQuery] = useState("");
  const [localOpen, setLocalOpen] = useState(true);
  const [overview, showOverview] = useState(false);
  useImperativeHandle(plateControl?.commands, () => ({
    view: () => { if (!busy) showOverview(true); },
  }));
  const plate=plateControl?.open ?? localOpen, setPlate=plateControl?.change ?? setLocalOpen;
  const [expandedTube, setExpandedTube] = useState<string>();
  const expanded = expandedTube === tube.id;
  const [fileOpen,setFileOpen] = useState(true);
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const current = useRef<HTMLButtonElement>(null);
  const rowActions = sampleRowActions<Acquisition>(busy,
    s => { if (s.id !== tube.id) open(s); }, rename);
  const wells = ncf!.samples;
  const index = wells.indexOf(tube);
  const plateId = tube.spec?.plate ?? "";
  const onPlate = studio ? wells.filter(w => (w.spec?.plate ?? "") === plateId) : wells;
  const status = ncf!.library && [
    usingServerWell() ? (zh ? "服务器计算" : "Server analysis") : (zh ? "浏览器计算" : "Browser analysis"),
    zh ? "原文件只读，保存仅含当前孔" : "Read-only NCF · Save applies to this well",
  ].join(" · ");
  const hot = cachedWells();
  const drag=useRef<Acquisition|null>(null);
  const [over,highlight]=useState<string>();
  const dragType="application/x-flow-well-gates";
  function canDrop(group:string,transfer:DataTransfer){
    return !busy && groupDrop && drag.current && wellGateCount(drag.current) &&
      transfer.types.includes(dragType) && groupTargets(wells,group,drag.current.id).length>0;
  }
  const needle = query.trim().toLowerCase();
  const results = wells.filter(s => !needle ||
      [sampleName(s), s.name, s.group, s.well, "SD " + s.id, ...s.labels, ...s.channels]
        .join(" ").toLowerCase().includes(needle));
  const groups = [...new Set(wells.map(s => s.group))];
  const title = (s:Acquisition) =>
    [s.well, s.group, sampleName(s), "SD " + s.id, fmt(s.events) + (zh?" 事件":" events")].join(" · ");
  useEffect(() => {
    setQuery("");
    setExpandedTube(undefined);
    setFileOpen(true);
    setFolded(old => {
      if (!old.has(tube.group)) return old;
      const next = new Set(old);
      next.delete(tube.group);
      return next;
    });
    const frame = requestAnimationFrame(() => current.current?.scrollIntoView({block:"nearest"}));
    return () => cancelAnimationFrame(frame);
  }, [tube.id]);
  const label = zh ? "样本、孔位或标记" : "Sample, well or marker";
  const plateLabel = zh ? "孔板管理" : "Plate Manager";
  return <>
    {overview && <PlateOverview data={sourceOverview(ncf!, tube.id, sampleName)} close={()=>showOverview(false)}/>}
    <section className="ncf-browser" aria-label={plateLabel}>
      <header className="dock-heading">
        <button type="button" aria-expanded={plate} onClick={() => setPlate(!plate)}>
          <ChevronRight size={13}/>{plateLabel}
        </button>
        <PlateViewButton disabled={busy} open={()=>showOverview(true)}/>
        <small>{zh ? "96 孔" : "96 wells"}</small>
      </header>
      {plate && <div className="ncf-summary">
        {studio ? <div className="studio-plate-sub">
          <b title={plateId || ncf!.name}>{plateId || ncf!.name}</b>
          <span>{onPlate.length}{zh ? " 个样本" : onPlate.length === 1 ? " sample" : " samples"}</span>
        </div> : <b title={ncf!.name}>{ncf!.name}</b>}
        <div className="ncf-map" aria-label={zh?"原始板孔分配":"Original well assignments"}>
          <span/>
          {Array.from({length:12}, (_, i) => <span key={i}>{i+1}</span>)}
          {[..."ABCDEFGH"].flatMap(row => [
            <span key={row}>{row}</span>,
            ...Array.from({length:12}, (_, i) => {
              const well = row + (i+1), s = onPlate.find(t => t.well === well);
              return s ? <button key={well} type="button" disabled={busy}
                aria-current={tube.id === s.id} data-well={well}
                data-group={groups.indexOf(s.group) % 4}
                aria-label={well + " " + sampleName(s)} title={title(s)} onClick={() => open(s)}/>
                : <i key={well}/>;
            })
          ])}
        </div>
        {studio && <div className="studio-legend">
          {groups.map((g, i) => onPlate.some(w => w.group === g) &&
            <span key={g} title={g} data-group={i%4}>{g || (zh ? "未分组" : "Ungrouped")}</span>)}
        </div>}
        {ncf?.library ? !studio && <small>{status}</small>
          : <>
            <button className="ncf-link" onClick={link} disabled={busy}>
              <FolderOpen size={14}/>
              {linked ? (zh?"更换本地 NCF":"Change local NCF") : (zh?"关联原始 NCF":"Link original NCF")}
            </button>
            <small>{linked ? (zh?"本地文件 · 逐孔校验":"Local file · checked per well")
              : (zh?"已内置 B2，其他孔请关联原文件":"B2 included · Link the file for other wells")}</small>
          </>}
      </div>}
    </section>
    {studio && <StudioManagerHeading label={zh ? t("plots.experimentManager") : "Experiment Manager"} zh={zh}
      filtering={!!query} clear={() => setQuery("")}/>}
    <div className={studio ? "studio-sample-tools" : "dock-heading"}>
      {!studio && <><Folder size={14}/><strong>{t("plots.experimentManager")}</strong>
        <small>{wells.length}</small></>}
      {keywords&&<button disabled={busy} aria-label={zh?"编辑关键字":"Edit keywords"} title={(zh?"编辑关键字":"Edit keywords")+" · "+sampleName(tube)} onClick={keywords}><Tags size={14}/></button>}
      {info&&<button disabled={busy} aria-label={zh?"样本信息":"Sample information"} title={(zh?"样本信息":"Sample information")+" · "+sampleName(tube)} onClick={info}><Info size={14}/></button>}
      {[-1,1].map(step => {
        const text = step === -1 ? (zh?"上一个样本":"Previous sample") : (zh?"下一个样本":"Next sample");
        return <button key={step} aria-label={text} title={text + (step===-1?" · Ctrl+[":" · Ctrl+]")}
          disabled={busy||!wells[index+step]} onClick={()=>open(wells[index+step])}>
          {step===-1?<ChevronLeft size={15}/>:<ChevronRight size={15}/>}
        </button>;
      })}
    </div>
    {sample && <ActiveSample sample={sample} session={tube} name={sampleName(tube)}
      busy={busy} specimen={tube.group} details={info}/>}
    <label className="manager-search">
      <Search size={13}/>
      <input type="search" placeholder={label} aria-label={label} value={query}
        onChange={e=>setQuery(e.target.value)}
        onKeyDown={e=>{
          if(e.key==="Escape")setQuery("");
          if(e.key==="Enter"&&results.length===1&&!busy)open(results[0]);
        }}/>
    </label>
    <div className="experiment-tree ncf-tree tree-outline" onKeyDown={treeArrows}>
      <div className="tree-file">
      <button className="experiment-root" title={status || ncf!.name} aria-expanded={fileOpen||!!needle}
        onClick={()=>{if(needle)setQuery("");setFileOpen(!(fileOpen||needle));}}>
        <TreeFold open={fileOpen||!!needle}/><FileChartColumn size={14}/><span>{ncf!.name}</span>
        {status && <small aria-label={status}>{ncf!.library?.onDemand ? (zh ? "按孔加载" : "On demand") : (zh ? "只读" : "Read only")}</small>}
      </button>
      </div>
      <div className="tree-children file-children" hidden={!fileOpen&&!needle}>
      {ncf!.library?.onDemand && <div className="ncf-scope">
        <span>{zh ? "逐孔载入，保存当前孔。" : "Load and save one well at a time."}</span>
        {ncf!.library.canCombine && <a target="_blank" rel="noopener"
          href={"/?"+new URLSearchParams({ncf:ncf!.library.key,sha:ncf!.sha,sd:tube.id,scope:"all"})}>
          {zh ? "在新标签页合并打开全部原始孔" : "Open all original wells in a new tab"}</a>}
      </div>}
      {views}
      {!results.length && <p>{zh?"无匹配样本":"No matching samples"}</p>}
      {groups.map(group => {
        const list = results.filter(s=>s.group===group);
        if(!list.length)return null;
        const visible = needle !== "" || !folded.has(group);
        return <div key={group} className="ncf-group">
          <button className="ncf-group-label" aria-expanded={visible} data-well-drop={over===group||undefined}
            onDragOver={e=>{
              if(!canDrop(group,e.dataTransfer))return;
              e.preventDefault();e.stopPropagation();
              e.dataTransfer.dropEffect="copy";
              highlight(group);
            }}
            onDragLeave={e=>{if(!(e.relatedTarget instanceof Node)||!e.currentTarget.contains(e.relatedTarget))highlight(undefined);}}
            onDrop={e=>{
              highlight(undefined);
              if(!canDrop(group,e.dataTransfer)||!drag.current||e.dataTransfer.getData(dragType)!==drag.current.id)return;
              e.preventDefault();e.stopPropagation();
              groupDrop?.({source:drag.current,group});
              drag.current=null;
            }}
            onClick={()=>{
              if(needle)setQuery("");
              const next = new Set(folded);
              if(visible)next.add(group);else next.delete(group);
              setFolded(next);
            }}>
            <TreeFold open={visible}/><TestTubes size={14}/><b>{group || (zh?"未分组":"Ungrouped")}</b>
            <small className="tree-count" title={zh?"样本数":"Samples"}>{list.length}</small>
          </button>
          {visible && <div className="tree-children">{list.map(s=>{
            const active = s.id===tube.id;
            const actions = rowActions(s);
            const draggable=!!groupDrop&&!busy&&wellGateCount(s)>0;
            const menu = active && onActiveMenu;
            return <div key={s.id} className={active?"ncf-current":undefined}>
              {active&&<button type="button" className="sample-expander" disabled={busy}
                aria-label={t(expanded?"plots.collapseSample":"plots.expandSample",{sample:sampleName(s)})}
                aria-expanded={expanded} onClick={()=>setExpandedTube(expanded?undefined:s.id)}>
                <TreeFold open={expanded}/>
              </button>}
              <button className="ncf-tube" disabled={busy}
                draggable={draggable} data-group-gates={hasGroupGates(s.id)||undefined}
                onDragStart={e=>{
                  if(!draggable){e.preventDefault();return;}
                  drag.current=s;
                  e.dataTransfer.effectAllowed="copy";
                  e.dataTransfer.setData(dragType,s.id);
                }}
                onDragEnd={()=>{drag.current=null;highlight(undefined);}}
                ref={active?current:undefined}
                aria-label={title(s)}
                aria-current={active}
                aria-haspopup={menu ? "menu" : undefined}
                onClick={actions.onClick}
                onContextMenu={menu ? event => menu(event, () => rename(s)) : actions.onContextMenu}
                onKeyDown={event => {
                  if (menu && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")))
                    menu(event, () => rename(s));
                  else actions.onKeyDown(event);
                }}
                title={title(s)+(draggable?(zh?" · 拖到组名应用圈门":" · Drag onto a group to apply gates"):"")+
                  (menu ? (zh?" · F2 重命名 · 右键菜单":" · F2 to rename · Right-click for menu")
                    : (zh?" · F2 或右键重命名":" · F2 or right-click to rename"))}>
                <i className="tree-fold" aria-hidden/>
                <TestTube size={14}/>
                <b>{sampleName(s)}</b>
                <span className="tree-location">{s.well || "SD "+s.id}</span>
                {hot.includes(s.id)&&<Check size={12}/>}
              </button>
              {active&&expanded&&<div className="ncf-analysis">{children}</div>}
            </div>;
          })}</div>}
        </div>;
      })}
      </div>
    </div>
  </>;
}

export function SourceDetails({
  tube: current,
  sample,
  close,
}: {
  tube: Acquisition;
  sample: Sample;
  close: () => void;
}) {
  const zh=useI18n().locale==="zh-CN";
  const decimals = analysisOptions().decimals;
  const [tube, select] = useState(current);
  const live = tube.id === current.id;
  const dialog = useRef<HTMLDialogElement>(null);
  const [tab, show] = useState("Gate counts");
  useEffect(() => {
    const d = dialog.current!;
    if (!d.open) d.showModal();
  }, []);
  const rows = compareGates(tube, sample);
  return (
    <dialog
      ref={dialog}
      className="ncf-detail"
      onClose={close}
      aria-label={zh?"NCF 原始数据":"NCF source"}
    >
      <header>
        <select
          aria-label={zh?"查看原始孔位":"Browse saved well"}
          value={tube.id}
          onChange={(e) =>
            select(ncf!.samples.find((t) => t.id === e.target.value)!)
          }
        >
          {ncf!.samples.map((t) => (
            <option key={t.id} value={t.id}>
              {t.well} · {t.name} · {t.group}
              {t.id === current.id ? (zh?"（当前）":" (active)") : ""}
            </option>
          ))}
        </select>
        <span>
          SD {tube.id} / SC {tube.sc}
        </span>
        <button aria-label={zh?"关闭":"Close"} onClick={close}>
          <X size={16} />
        </button>
      </header>
      <div className="ncf-info">
        {ncf!.name} · NovoExpress {tube.version} · {tube.time} ·{" "}
        {fmt(tube.events)} {zh?"记录事件":"recorded events"} · {fmt(tube.filtered)} {zh?"已排除过滤事件":"filtered events excluded"}
      </div>
      <nav>
        {["Gate counts", "Plots", "Compensation", "Channels", "Controls"].map(
          (name, i) => (
            <button
              key={name}
              aria-pressed={tab === name}
              onClick={() => show(name)}
            >
              {zh?["门计数","图表","补偿","通道","操作说明"][i]:name}
            </button>
          ),
        )}
      </nav>
      <section className="ncf-scroll" tabIndex={0}
        aria-label={zh ? "原始孔位详情" : "Saved well details"}>
        {!live && (
          <p>
            {zh?"仅查看原始信息，当前分析孔位仍为":"Viewing saved metadata only. The analysis remains on"} {current.well}.
          </p>
        )}
        {tab === "Gate counts" && (
          <>
            <p>
              {zh?<>CytoGlint 根据全部记录事件重算并导出。{tube.spec.gates.some(g => g.polygon_rule === "ncf_grid_v1")&&"导入的多边形采用推断的 NovoExpress 网格。可在群体统计中选择 NCF 1.5.6 或 CytoGlint，比较均值舍入和分位数算法。CSV 包含两套结果。"}计数一致不能证明逐事件归属完全相同。</>:<>CytoGlint recalculates live counts and exports from all recorded events.
              {" "}{tube.spec.gates.some(g => g.polygon_rule === "ncf_grid_v1") &&
                "Imported polygons use an inferred NovoExpress grid. In Population statistics, choose NCF 1.5.6 or CytoGlint to compare mean rounding and percentile methods. The CSV includes both. "}
              Matching counts alone cannot confirm identical event membership.</>}
            </p>
            <table>
              <thead>
                <tr>
                  <th>{zh?"门":"Gate"}</th>
                  <th>{zh?"父群":"Parent"}</th>
                  <th>{zh?"图表":"Plot"}</th>
                  <th>{zh?"原计数":"Saved"}</th>
                  <th>{zh?"当前":"Live"}</th>
                  <th>{zh?"当前 − 原计数":"Live − saved"}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((g) => (
                  <tr key={g.id}>
                    <th>
                      <i style={{ background: g.ink }} />
                      {g.name}
                      {g.current && g.name !== g.current.name
                        ? " → " + g.current.name
                        : ""}
                    </th>
                    <td>
                      {tube.gates.find((p) => p.id === g.parentId)?.name ??
                        (zh?"全部事件":"All events")}
                    </td>
                    <td>
                      {tube.plots.find((p) => p.plotId === g.plotId)?.name}
                    </td>
                    <td>{fmt(g.stat.inGate)}</td>
                    <td>
                      {g.current
                        ? fmt(g.current.count)
                        : live
                          ? (zh?"已删除":"Removed")
                          : "—"}
                    </td>
                    <td className={g.delta ? "ncf-diff" : ""}>
                      {g.delta && g.delta > 0 ? "+" : ""}
                      {fmt(g.delta)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {live && (
              <button
                className="ncf-export"
                onClick={() => {
                  const csv = [
                    "SD,Well,Gate ID,Saved,Live,Difference",
                    ...rows.map((g) =>
                      [
                        tube.id,
                        tube.well,
                        g.id,
                        g.stat.inGate,
                        g.current?.count,
                        g.delta,
                      ].join(","),
                    ),
                  ].join("\r\n");
                  const a = document.createElement("a");
                  a.href = URL.createObjectURL(
                    new Blob([csv], { type: "text/csv" }),
                  );
                  a.download = tube.well + "-gate-comparison.csv";
                  a.click();
                  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
                }}
              >
                {zh?"导出比较 CSV":"Export comparison CSV"}
              </button>
            )}
            <button
              className="ncf-export"
              onClick={() => {
                const a = document.createElement("a");
                const metadata = ncf!.samples.map(
                  ({
                    id,
                    sc,
                    name,
                    group,
                    time,
                    events,
                    filtered,
                    well,
                    channels,
                    labels,
                    plots,
                    gates,
                    compensation,
                    digest,
                  }) => ({
                    id,
                    sc,
                    name,
                    group,
                    time,
                    events,
                    filtered,
                    well,
                    channels,
                    labels,
                    plots,
                    gates,
                    compensation,
                    digest,
                  }),
                );
                a.href = URL.createObjectURL(
                  new Blob(
                    [
                      JSON.stringify(
                        {
                          source: ncf!.name,
                          sha256: ncf!.sha,
                          saved: metadata,
                        },
                        null,
                        2,
                      ),
                    ],
                    { type: "application/json" },
                  ),
                );
                a.download = "NCF-saved-metadata.json";
                a.click();
                setTimeout(() => URL.revokeObjectURL(a.href), 5000);
              }}
            >
              {zh?"全部孔位原始信息 (JSON)":"Saved metadata · all wells (JSON)"}
            </button>
          </>
        )}
        {tab === "Plots" && (
          <>
            <p>
              {zh?"使用原图顺序、父群和坐标轴，按散点图平铺。原始窗口位置与样式代码未经核实。Logicle 使用原 T、M、W，A 设为 0。":<>Original plot order, parent populations and axes. CytoGlint tiles
              these definitions as scatter plots. Exact window positions and
              plot style codes are unverified. Logicle uses the saved T, M, W
              with A set to 0.</>}
            </p>
            <table>
              <thead>
                <tr>
                  <th>{zh?"图表":"Plot"}</th>
                  <th>{zh?"来源":"Source"}</th>
                  <th>X</th>
                  <th>Y</th>
                  <th>{zh?"样式代码":"Style code"}</th>
                  <th>{zh?"原计数":"Saved count"}</th>
                </tr>
              </thead>
              <tbody>
                {tube.plots.map((p) => (
                  <tr key={p.plotId}>
                    <th>{p.name}</th>
                    <td>{p.gateName}</td>
                    <td>{p.x.name}</td>
                    <td>{p.y.name}</td>
                    <td>{p.plotType}</td>
                    <td>{fmt(p.inGate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        {tab === "Plots" && (
          <>
            <h3>{zh?"各图原始统计":"Saved statistics by plot"}</h3>
            <table>
              <thead>
                <tr>
                  <th>{zh?"图表":"Plot"}</th>
                  <th>{zh?"参数":"Parameter"}</th>
                  <th>{zh?"尺度":"Scale"}</th>
                  <th>{zh?"范围":"Range"}</th>
                  <th>{zh?"均值":"Mean"}</th>
                  <th>{zh?"中位数":"Median"}</th>
                  <th>SD</th>
                </tr>
              </thead>
              <tbody>
                {tube.plots.flatMap((p) =>
                  (["x", "y"] as const).map((axis) => (
                    <tr key={p.plotId + axis}>
                      <th>
                        {p.name} · {axis.toUpperCase()}
                      </th>
                      <td>{p[axis].name}</td>
                      <td>{p[axis].transform.type}</td>
                      <td title={p[axis].range.join(" … ")}>
                        {p[axis].range.map((value,i,range)=>value == null ? "—" : formatFieldValue(String(value),String(range[1-i]))).join(" … ")}
                      </td>
                      {["mean", "median", "std"].map((key) => (
                        <td key={key} title={String(p.savedStats[key + "_" + axis] ?? "—")}>
                          {formatNumber(p.savedStats[key + "_" + axis],key === "std" ? 2 : decimals)}
                        </td>
                      ))}
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </>
        )}
        {tab === "Compensation" && <NcfMatrix tube={tube} />}
        {tab === "Channels" && (
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>{zh?"参数":"Parameter"}</th>
                <th>{zh?"原始标记":"Saved label"}</th>
              </tr>
            </thead>
            <tbody>
              {tube.channels.map((c, i) => (
                <tr key={c}>
                  <td>{i + 1}</td>
                  <th>{c}</th>
                  <td>{tube.labels[i] || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {tab === "Controls" && (
          <div className="ncf-tips">
            {zh?<><p><b>切换孔位</b> 点击板孔或实验树中的样本。内存保留最近两孔，浏览器内存充足时可多缓存一至两个未修改的孔。请逐孔保存或下载修改。</p>
              <p><b>图表</b> 拖动标题前的点阵排序。双击标题或背景放大或恢复，右键图内可打开菜单。</p>
              <p><b>坐标轴</b> 右键参数或刻度切换通道和尺度。拖动轴端小箭头调整显示范围。换通道可能更改门所用参数。</p>
              <p><b>圈门</b> 拖动边界或控制点，松手重算。双击门创建子图。</p>
              <p><b>补偿</b> 选择荧光通道对，开启补偿条。拖动后松手应用，按 Esc 取消。</p>
              <p><b>原文件只读</b> 下载内容包含私有数据。{ncf?.library?"保存当前孔会创建独立分析，可在实验库打开。":"修改仅在当前页有效，关联本地文件时会逐孔校验。"}</p>
            </>:<><p>
              <b>Switch wells</b> Click an occupied well or sample. The two most recent
              wells stay in memory. The browser may also cache up to two unedited wells
              if space permits. Save or download each edited well before closing.
            </p>
            <p>
              <b>Plots</b> Drag the dotted grip to reorder. Double-click the
              plot background or title to maximize and restore. Right-click
              inside a plot for actions.
            </p>
            <p>
              <b>Axes</b> Right-click the parameter name or tick marks. Drag an
              axis arrowhead to adjust the display range. Switching parameters can
              retarget gates.
            </p>
            <p>
              <b>Gates</b> Drag a boundary or handle. Double-click a gate to
              create a child plot. Live counts update on release.
            </p>
            <p>
              <b>Compensation</b> Enable Compensation bars on a fluorescence
              pair. Drag the slider, release to apply or press Escape to cancel.
            </p>
            <p>
              <b>Read-only source</b> Downloads contain private data.{" "}
              {ncf?.library
                ? "Save well creates a separate analysis of the active well. Open it from the library."
                : "Edits stay in this tab. Each linked tube is checked against its decoded event digest."}
            </p>
            </>}
            <code>NCF SHA-256 · {ncf!.sha}</code>
          </div>
        )}
      </section>
    </dialog>
  );
}
