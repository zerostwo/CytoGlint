import { gateLabelHint } from "./analysis-options";
import { useState } from "react";
import {
  Activity, Check, ChartColumn, ChartScatter, ChevronDown, Download, Eye, GitMerge,
  Grid2X2, Minus, PaintBucket, Palette, PanelsTopLeft, Percent, Plus, Ratio,
  RotateCcw, SlidersHorizontal, Tag, Workflow,
} from "lucide-react";
import { useI18n } from "./i18n";
import { isGeometricGate, isLogicalGate, type Gate } from "./types";
import { gateColor, showsEventColor, type GateStyle } from "./GateStyle";
import { allowsGateLabel, type PlotFormat } from "./plot-format";
import { gatePlotKinds, type GatePlotKind } from "./gate-transfer";
import type { PlotScale } from "./PlotSize";
import { zoomChoices, zoomPixels } from "./view-scale";
import "./styles/AnalysisRibbon.css";

type GateProps = {
  batch?: import("./gate-plot-targets").GateBatch;
  targets: ReturnType<typeof import("./gate-plot-targets").gatePlotTargets>;
  applyTo: (gate: Gate, id: string) => void;
  gates: Gate[];
  gate?: Gate;
  style?: GateStyle;
  format: PlotFormat;
  disabled: boolean;
  select: (gate?: Gate) => void;
  editLogic: (gate?: Gate) => void;
  rename: (g: Gate, name: string) => void;
  patch: (g: Gate, style: GateStyle) => void;
  showStyle: (g: Gate) => void;
  apply: (g: Gate) => void;
  create: (gate: Gate, kind?: GatePlotKind) => void;
  exportEvents: (g: Gate) => void;
};

function GateName({ gate, disabled, rename }: Pick<GateProps, "gate" | "disabled" | "rename">) {
  const zh = useI18n().locale === "zh-CN";
  const [draft, write] = useState(gate?.name ?? "");
  const label = zh ? "门名称" : "Gate name";
  const dirty = gate && draft !== gate.name;
  const locked = disabled || !gate || gate.can_rename === false;
  const name = draft.trim();
  const valid = name ? new TextEncoder().encode(name).length <= 4096 : !!gate && isGeometricGate(gate);
  const apply = zh ? "确定门名 (Enter)" : "Apply gate name (Enter)";
  return <form className="gr-rename" onSubmit={e => {
    e.preventDefault();
    if (locked || !valid) return;
    if (name !== gate.name) rename(gate, name);
    write(name);
  }}>
    <input className="gr-name" type="text" aria-label={label} value={draft}
      aria-invalid={!!dirty && !valid} disabled={locked} placeholder={label}
      title={draft || label}
      onChange={e => write(e.target.value)} onFocus={e => e.target.select()}
      onKeyDown={e => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          write(gate?.name ?? "");
          e.currentTarget.blur();
        }
      }}/>
    {dirty && <button className="button compact" type="submit" disabled={locked || !valid} title={apply} aria-label={apply}>
      <Check size={14}/>
    </button>}
  </form>;
}

export function GateRibbon({ gates, gate: g, style, format, disabled, select, editLogic, rename,
  patch, showStyle, apply, batch, targets, applyTo, create, exportEvents }: GateProps) {
  const { t, locale } = useI18n();
  const l = (en:string, cn:string) => locale === "zh-CN" ? cn : en;
  const label = l("Current gate", "当前门");
  const color = l("Gate color","门颜色");
  const createLabel = l("Create plot from gate", "从门建图");
  const blocked = disabled || !g;
  const unavailable = blocked || g.available === false;
  const geometry = !!g && isGeometricGate(g);
  const button = (name:string, icon:React.ReactNode, action:()=>void, off:boolean, pressed?:boolean, short?:string, tip?:string) => (
    <button className="button compact" type="button" disabled={off} onClick={action} aria-label={name}
      title={tip ?? name} aria-pressed={pressed}>{icon}{short && <span>{short}</span>}</button>
  );
  function labelButton(key: "name" | "percent") {
    const text = key === "name" ? l("Show gate name", "显示门名") : l("Show percent of parent", "显示父群体百分比");
    const allowed = allowsGateLabel(format, key);
    return button(text, key === "name" ? <Tag size={14}/> : <Percent size={14}/>,
      () => g && patch(g, { [key]: style?.[key] === false }),
      blocked || !geometry || !allowed, geometry && allowed && style?.[key] !== false,
      key === "name" ? l("Name", "门名") : l("Parent", "占比"),
      allowed ? text : gateLabelHint(key,locale==="zh-CN"));
  }
  return <div className="command-strip gate-strip" role="group" aria-label={l("Gate commands","门操作")}>
    <div className="cr-unit">
      <div className="gr-picker">
      <select className="gr-choose" aria-label={label} title={g?.name || label} value={g?.id ?? ""}
        disabled={disabled || !gates.length} onChange={e => select(gates.find(item => item.id === e.target.value))}>
        <option value="">{l("Select gate", "选择门")}</option>
        {gates.map(item => <option value={item.id} key={item.id}>
          {item.name || item.id}{item.available === false ? " ⚠" : ""}
        </option>)}
      </select>
      {g && <GateName key={JSON.stringify([g?.id,g?.name])} gate={g} disabled={disabled} rename={rename}/>}
      </div>
      {button(l("Edit logic gate", "编辑逻辑门"), <Workflow size={15}/>, () => editLogic(g),
        blocked || !isLogicalGate(g), undefined, l("Edit", "编辑"))}
      {button(l("New logic gate", "新建逻辑门"), <GitMerge size={14}/>, () => editLogic(),
        disabled || !gates.length, undefined, l("Logic", "逻辑门"))}
    </div>
    <div className="cr-unit">
      <input className="gr-color" type="color" aria-label={color} title={color}
        value={g ? gateColor(g.id, format, style) : format.gateColor} disabled={blocked}
        onChange={e => g && patch(g,{color:e.target.value})}/>
      {button(l("Show event color","事件着色"), <PaintBucket size={14}/>,
        () => g && patch(g,{colorMembers:!showsEventColor(format, style)}),
        blocked, !!g && showsEventColor(format,style), l("Color","着色"))}
      {labelButton("name")}{labelButton("percent")}
      {button(l("Gate format","门格式"), <Palette size={14}/>, () => g && showStyle(g), blocked)}
    </div>
    <div className="cr-unit">
      <span className="gr-create">
        {button(l("Apply to plots…","应用到多张图…"), <PanelsTopLeft size={14}/>, () => g && apply(g),
          unavailable, undefined, l("Gating","应用门"))}
        <span className="gr-kinds">
          <ChevronDown size={13} aria-hidden/>
          <select title={l("Gating","应用门")} aria-label={l("Gating","应用门")}
            disabled={unavailable} value="" onChange={e => {
              const value = e.target.value;
              if (!g || !value) return;
              if (value === "following") return batch?.apply();
              const target = targets.find(row => "plot:" + row.plot.id === value);
              if (target && !target.blocked) applyTo(g,target.plot.id);
            }}>
            <option disabled value="">{l("Gating","应用门")}</option>
            {batch && <option disabled={!batch.following.length} value="following">{batch.label} · {batch.following.length}</option>}
            {targets.map(({plot, label, note, blocked}) =>
              <option key={plot.id} value={"plot:" + plot.id} disabled={!!blocked}>
                {[label, note].filter(Boolean).join(" · ")}
              </option>)}
          </select>
        </span>
      </span>
      <span className="gr-create">
        {button(createLabel,<ChartScatter size={14}/>, () => g && create(g), unavailable, undefined, l("Create plot","建图"))}
        <span className="gr-kinds">
          <ChevronDown size={13} aria-hidden/>
          <select title={l("Plot type","图类型")} aria-label={l("Create gated plot by type","按类型从门建图")}
            disabled={unavailable} value="" onChange={e => {
              const kind = gatePlotKinds.find(k => k === e.target.value);
              if (g && kind) create(g,kind);
            }}>
            <option disabled value="">{createLabel}</option>
            {gatePlotKinds.map(k => <option key={k} value={k}>{t(`plots.create.${k}`)}</option>)}
          </select>
        </span>
      </span>
      {button(l("Export gated events…","导出门内事件…"), <Download size={14}/>, () => g && exportEvents(g),
        unavailable, undefined, l("Export events","导出事件"))}
    </div>
  </div>;
}

type ViewProps = {
  explorer?:React.ReactNode;
  active: boolean;
  tree: boolean;
  plate: boolean;
  dock?: "gates" | "stats";
  settings: boolean;
  zoomed: boolean;
  scale: PlotScale;
  resize: (n: number) => void;
  status: boolean;
  toggleStatus?: () => void;
  showPlate?: () => void;
  showDock: (panel: "gates" | "stats") => void;
  inspector: () => void;
  reset: () => void;
};

export function ViewRibbon(props: ViewProps) {
  const zh = useI18n().locale === "zh-CN";
  const l = (en:string, cn:string) => zh ? cn : en;
  const { active, tree, plate, dock, zoomed, scale: zoom, resize } = props;
  const toggle = (label: string, short:string, icon:React.ReactNode, pressed:boolean, run:()=>void, disabled = false) =>
    <button type="button" className="button compact" title={label} aria-label={label} disabled={disabled}
      onClick={run} aria-pressed={pressed}>{icon}<span>{short}</span></button>;
  const percent = zoom.manual ? zoom.percent : 0;
  const minus=l("Zoom out 1%","图窗缩小 1%"), plus=l("Zoom in 1%","图窗放大 1%");
  const scale=l("Plot zoom","图窗缩放");
  const fixed=l("Actual size (100%)","原始大小 (100%)");
  const reset=l("Reset layout", "恢复默认布局");
  return <div className="command-strip view-strip" role="group" aria-label={l("View controls","视图操作")}>
    <div className="cr-unit">
      {props.explorer}
      {toggle(l("Plate Manager","孔板管理"),l("Plate","孔板"), <Grid2X2 size={14}/>, tree && plate, () => props.showPlate?.(), !props.showPlate)}
      {toggle(l("Cytometer status","仪器状态"),l("Cytometer","仪器状态"), <Activity size={14}/>,
        props.status, () => props.toggleStatus?.(), !props.toggleStatus)}
      {toggle(l("Gate Manager panel","门管理面板"), l("Gates","门管理"), <Eye size={14}/>, dock === "gates", () => props.showDock("gates"))}
      {toggle(l("Population statistics panel","群体统计面板"),l("Statistics","群体统计"),<ChartColumn size={14}/>,
        dock === "stats", () => props.showDock("stats"))}
      {toggle(l("Plot inspector","图表设置面板"),l("Properties","图属性"),<SlidersHorizontal size={14}/>,
        props.settings, props.inspector, !active)}
      <button type="button" className="button compact" title={reset} aria-label={reset} onClick={props.reset}>
        <RotateCcw size={14}/><span>{l("Reset layout","恢复布局")}</span>
      </button>
    </div>
    <div className="cr-unit">
      <button type="button" className="button compact" title={minus} aria-label={minus}
        disabled={zoomed || zoom.smaller === undefined} onClick={()=>zoom.smaller !== undefined && resize(zoom.smaller)}><Minus size={14}/></button>
      <select className="vr-zoom" title={scale} aria-label={scale} value={percent} disabled={zoomed}
        onChange={e=>resize(zoomPixels(Number(e.target.value)))}>
        <option value="0">{l("Auto", "自动")}</option>
        {zoomChoices(percent).map(n=><option key={n} value={n}>{n}%</option>)}
      </select>
      <button type="button" className="button compact" title={plus} aria-label={plus}
        disabled={zoomed || zoom.larger === undefined} onClick={()=>zoom.larger !== undefined && resize(zoom.larger)}><Plus size={14}/></button>
      <button type="button" className="button compact vr-actual" aria-label={fixed} title={fixed}
        disabled={zoomed} onClick={()=>resize(zoomPixels(100))}><Ratio size={14}/>100%</button>
    </div>
  </div>;
}
