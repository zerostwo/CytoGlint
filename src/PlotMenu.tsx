import { studioShortcut } from "./studio-shortcuts";
import { gateLabelHint } from "./analysis-options";
import { plotNameEdit } from "./tree-operations";
import { gateTargets } from "./gate-targets";
import { gatePriority, movePriority } from "./gate-manager";
import { ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, Trash2 } from "lucide-react";
import {pasteSelection,gateCount,copySelection} from "./home-clipboard";
import GatePalette from "./GatePalette";
import { copyPlotFromMenu } from "./plot-output-key";
import PlotOutputMenu from "./PlotOutputMenu";
import { useDisplayChannels } from "./AliasContext";
import { GainIcon } from "./PeakGain";
import { allowsGateLabel, type PlotFormat } from "./plot-format";
import { gateColor, showsEventColor, type GateStyle, type GateStyles } from "./GateStyle";
import { fullRange, type RangeCommand, type ViewTool } from "./range-actions";
import { RangeTools } from "./RangeTools";
import type { CopyMode } from "./plot-clipboard";
import {
  ChevronRight, ChevronLeft, Check, X, Grid3X3, Palette, Layers, SlidersHorizontal, Activity, WandSparkles, SlidersVertical,
  ClipboardPaste, Copy, TableProperties, Paintbrush, PanelRight, ChartScatter, Filter, Hash,
  GitMerge,
  History,
  CopyPlus,
  PanelsTopLeft,
  Maximize,
  Minimize,
  Table2,
  FileOutput,
  Grid2X2,
  Columns2,
  MousePointer2,
  Square,
  Triangle,
  Circle,
  Pencil,
  Minus,
  Tag,
  Percent,
} from "lucide-react";
import { useEffect, useId, useRef, useLayoutEffect, useState } from "react";
import { placePlotSubmenu, useSubmenuHover } from "./plot-submenu";
import { useI18n } from "./i18n";
import type {
  PlotState,
  Gate,
  Sample,
  PlotKind,
  GeometricGate,
  Workspace,
} from "./types";
import { isGeometricGate } from "./types";
import type { DrawingTool } from "./Plot";
import * as bridge from "./bridge";
import { formatAvailableNumber } from "./availability";
import { dependentGates } from "./population-table";
import { partitionNaming } from "./partition-rename";
import { resetQuadrant } from "./quadrant-gates";

import {
  gateForCopy,
  copiedGateInput,
  duplicateTarget,
  signature,
  gatePlotKinds,
  gatePlotKeys,
  gatePlotShortcut,
  type GatePlotKind,
  type GateCopy,
} from "./gate-transfer";
import PlotDisplayControls, { type PlotDisplayOptions } from "./PlotDisplayControls";
import { populationChoices } from "./plot-populations";
import "./styles/PlotMenu.css";
export { gateForCopy, signature, type GateCopy } from "./gate-transfer";

export function pasteGate(p: PlotState, clipboard: GateCopy) {
  return pasteSelection(clipboard,item=>{
    if (item.partition) {
      const {kind,point,rays}=item.partition;
      return bridge.addPartition(p.id, kind, point, rays);
    }
    return bridge.addGate(copiedGateInput(p,item));
  });
}
function MenuPlotName({ plot, sample, rename, draft, write }: {
  draft?: string;
  write: (draft?: string) => void;
  plot: PlotState;
  sample: string;
  rename: (name: string) => void;
}) {
  const { locale, t } = useI18n();
  const zh = locale === "zh-CN";
  const trigger = useRef<HTMLButtonElement>(null);
  const caption = plot.name + " · " + sample;
  const label = zh ? "重命名图" : "Rename plot";
  if (plot.can_rename === false) return <span title={caption}>{caption}</span>;
  if (draft === undefined) return (
    <button ref={trigger} type="button" data-rename-plot="" title={label + " · " + caption}
      aria-label={label} onClick={() => write(plot.name)}>
      <span>{caption}</span><Pencil size={12}/>
    </button>
  );
  const edit = plotNameEdit(plot.name, draft);
  const error = edit.issue === "blank" ? (zh ? "请输入图名" : "Enter a plot name")
    : edit.issue === "long" ? (zh ? "图名最多 120 个字符" : "Up to 120 characters") : "";
  const cancel = () => {
    write(undefined);
    requestAnimationFrame(() => trigger.current?.focus({preventScroll:true}));
  };
  const apply = () => {
    if (edit.name) rename(edit.name);
    else if (!error) cancel();
  };
  const ok = zh ? "确定图名 (Enter)" : "Apply plot name (Enter)";
  const reset = zh ? "取消 (Esc)" : "Cancel (Esc)";
  return (
    <span className="plot-menu-name" onKeyDown={e => {
      if (e.nativeEvent.isComposing) { e.stopPropagation(); return; }
      if (e.key === "Escape") { e.preventDefault(); cancel(); }
      if (e.key === "Enter" && e.target instanceof HTMLInputElement) { e.preventDefault(); apply(); }
    }}>
      <input autoFocus type="text" value={draft} aria-label={t("plots.name")} aria-invalid={!!error}
        title={error || plot.name} onFocus={e => e.target.select()} onChange={e => write(e.target.value)} />
      <button type="button" disabled={!edit.name} title={ok} aria-label={ok} onClick={apply}><Check size={14}/></button>
      <button type="button" title={reset} aria-label={reset} onClick={cancel}><X size={14}/></button>
    </span>
  );
}

type Page = "plot" | "gate" | "child" | "draw" | "display" | "type" | "analysis" | "options" | "style" | "parent";

export default function PlotMenu({
  point,
  newLogic,
  logicDisabled,
  plot: p,
  sample: s,
  close,
  kind,
  tool,
  compensate,
  smart,
  quick,
  canToggleQuick, barsHint,
  toggle,
  styleGate,
  gateStyles,
  gateFormat,
  patchGateStyle, picked, plotGateIds, reviewSelection, priority, onPriority,
  format,
  display,
  properties,
  overlay,
  range,
  viewTool,
  postGain,
  fitControls,
  onFit,
  onCreate,
  onApplyMany,
  onRenameGate,
  onDeleteGate,
  showTable,
  toggleTable,
  exportTemplate,
  exportImage,
  gates,
  share,
  allowImage,
  allowStats,
  allowChannels,
  copy,
  clipboard,
  run,
  zoomed,
  zoom,
}: {
  point: { x: number; y: number; gateId?: string; header?: boolean; keyboard?: boolean };
  newLogic: () => void;
  logicDisabled: boolean;
  onCreate?: (gate: Gate, kind: GatePlotKind) => void;
  onApplyMany?: (gate: Gate) => void;
  onRenameGate: (gate: Gate) => void;
  onDeleteGate: (gate: Gate) => void;
  showTable?: boolean;
  toggleTable?: () => void;
  exportTemplate?: () => void;
  exportImage?: () => void;
  plot: PlotState;
  sample: Sample;
  close: () => void;
  kind: (k: PlotKind) => void;
  tool: (k: DrawingTool, repeat?: boolean) => void;
  compensate: () => void;
  smart?: (kind:"smart-qc"|"smart-comp"|"auto-preview")=>void;
  quick: boolean;
  canToggleQuick: boolean;
  barsHint: string;
  toggle: () => void;
  styleGate: (g: GeometricGate) => void;
  gateStyles?: GateStyles;
  gateFormat: (g: Gate) => PlotFormat;
  patchGateStyle: (ids: string[], patch: GateStyle) => void;
  picked?: string[];
  plotGateIds: string[];
  reviewSelection: () => void;
  priority?: string[];
  onPriority: (ids: string[]) => void;
  format: () => void;
  display: PlotDisplayOptions;
  properties: () => void;
  overlay: () => void;
  gates: (gate?: Gate | Gate[]) => void;
  postGain: () => void;
  fitControls?: React.ReactNode;
  onFit?: (kind: "djf" | "proliferation") => void;
  range: (mode: RangeCommand) => void;
  viewTool?: ViewTool;
  share: (mode: CopyMode, invertHeader?: boolean) => void;
  allowImage: boolean;
  allowStats: boolean;
  allowChannels?: boolean;
  copy: (g: GateCopy) => void;
  clipboard?: GateCopy;
  zoomed: boolean;
  zoom: () => void;
  run: (action: () => Promise<Workspace>) => Promise<boolean>;
}) {
  const { t, locale } = useI18n(),
    zh = locale === "zh-CN";
  const stack = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const hover = useSubmenuHover();
  const preview = useRef(false);
  const [populationQuery, filterPopulations] = useState("");
  const populationList = useRef<HTMLDivElement>(null);
  const populationSearch = useRef<HTMLInputElement>(null);
  const [picking, setPicking] = useState(false);
  const returnToColor = useRef(false);
  // A hit belongs to the gate. A selection on its own must never turn a
  // right click on the background into a gate edit.
  const root: Page = point.header ? "parent" : point.gateId ? "gate" : "plot";
  const [draft, write] = useState<string>();
  const [path, setPath] = useState<Page[]>([]);
  const returning = useRef<Page | undefined>(undefined);
  const enter = (depth: number, next?: Page, fromHover = false) => {
    hover.cancel();
    cancelTool();
    preview.current = fromHover;
    setPicking(false);
    if (next !== "parent") filterPopulations("");
    setPath(previous => [...previous.slice(0, depth), ...(next ? [next] : [])]);
  };
  const back = (depth = path.length) => {
    if (!depth) { dismiss(); return; }
    returning.current = path[depth - 1];
    enter(depth - 1);
  };
  const track = (event: React.PointerEvent<HTMLDivElement>) => {
    hover.cancel();
    if (event.pointerType !== "mouse" || event.buttons || picking || draft !== undefined) return;
    const button = (event.target as HTMLElement).closest("button");
    const panel = button?.closest<HTMLElement>("[data-depth]");
    if (!panel || !button || button.disabled || button.closest(".plot-output-menu")) return;
    const depth = Number(panel.dataset.depth);
    const next = button.dataset.open as Page | undefined;
    if (next !== path[depth]) hover.schedule(() => enter(depth, next, true));
  };
  const dismiss = () => {
    close();
    document.querySelector<HTMLButtonElement>(".plot-tile.active .plot-focus")?.focus({preventScroll:true});
  };
  // Keep the original button under the pointer until it leaves or a second
  // click arrives. A double-click must not place a gate on the plot below.
  const pendingTool = useRef<{key:DrawingTool;timer:number}|undefined>(undefined);
  const cancelTool = () => {
    if (pendingTool.current) window.clearTimeout(pendingTool.current.timer);
    pendingTool.current = undefined;
  };
  useLayoutEffect(()=>cancelTool,[point]);
  const choose = (k:DrawingTool, repeat=false) => {
    cancelTool();
    dismiss();
    tool(k,repeat);
  };
  const isGatePage = (current?: string) => current === "gate" || current === "style" || current === "child";
  const keys = (event:React.KeyboardEvent<HTMLDivElement>) => {
    if(event.defaultPrevented || event.nativeEvent.isComposing)return;
    const target=event.target as HTMLElement;
    if(target.closest(".plot-output-menu"))return;
    if(event.key==="Escape"){event.preventDefault();event.stopPropagation();back();return;}
    const gatePage = isGatePage(event.currentTarget.dataset.context);
    const editing = target.matches("input,textarea,select,[contenteditable=true]");
    const chord = studioShortcut(event.nativeEvent);
    if(!fitControls && !editing && !window.getSelection()?.toString()){
      if (chord === "Ctrl C" && gatePage) {
        event.preventDefault();event.stopPropagation();
        if(item && !event.repeat) act(()=>copy(item));
        return;
      }
      if (chord === "Ctrl V" && clipboard) {
        event.preventDefault();event.stopPropagation();
        if(compatible && !event.repeat) act(()=>run(()=>pasteGate(p,clipboard)));
        return;
      }
      if (chord === "Ctrl D") {
        event.preventDefault();event.stopPropagation();
        if (!event.repeat) {
          if (!gatePage) act(()=>run(()=>bridge.duplicatePlot(p.id)));
          else if (duplicate.kind==="gate" || duplicate.kind==="group") act(()=>run(()=>pasteGate(p,duplicate.item)));
        }
        return;
      }
      if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        if(event.key==="ArrowLeft" && path.length){event.preventDefault();back();return;}
        if(event.key==="ArrowRight" && target.dataset.open){event.preventDefault();target.click();return;}
      }
    }
    if (!gatePage && copyPlotFromMenu(event)) return;
    if (!gatePage && !editing && chord==="Ctrl C" && !window.getSelection()?.toString()) {
      event.preventDefault();event.stopPropagation();
      if(!event.repeat && allowImage) act(()=>share("image"));
      return;
    }
    const child = gatePlotShortcut(event.nativeEvent);
    if (child && !fitControls && onCreate && selected &&
        !target.closest("input,textarea,[contenteditable=true],select:not(.plot-child-kind)")) {
      event.preventDefault();
      event.stopPropagation();
      cancelTool();
      if (!event.repeat && selected.available !== false) act(() => onCreate(selected, child));
      return;
    }
    const tab=event.key==="Tab";
    if(!tab&&target.matches("select,input:not([type=checkbox])"))return;
    if(event.ctrlKey||event.metaKey||event.altKey||!["Tab","ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Home","End"].includes(event.key))return;
    cancelTool();
    const controls=Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:enabled,select:enabled,input:enabled"))
      .filter(el=>!el.closest(".plot-output-menu") && el.offsetWidth);
    if(!controls.length)return;
    const index=controls.indexOf(target);
    if (tab && index >= 0 && (event.shiftKey ? index === 0 : index === controls.length-1)) {
      // Continue from the plot title using native sequential focus navigation.
      event.stopPropagation();
      dismiss();
      return;
    }
    event.preventDefault();
    const step=(tab&&event.shiftKey)||event.key==="ArrowLeft"||event.key==="ArrowUp"?-1:1;
    const next=event.key==="Home"?0:event.key==="End"?controls.length-1:
      index<0?(step>0?0:controls.length-1):(index+step+controls.length)%controls.length;
    const depth = Number(event.currentTarget.dataset.depth);
    if (depth < path.length) enter(depth, undefined, true);
    controls[next].focus();
  };
  useLayoutEffect(() => {
    const panels = Array.from(stack.current!.children) as HTMLElement[];
    const el = panels.at(-1)!;
    const parentPage = el.dataset.context === "parent";
    const place = () => {
      const first = panels[0];
      first.style.left = Math.max(6, Math.min(point.x, window.innerWidth - first.offsetWidth - 8)) + "px";
      first.style.top = Math.max(6, Math.min(point.y, window.innerHeight - first.offsetHeight - 8)) + "px";
      for (let i = 1; i < panels.length; i++) {
        const parent = panels[i-1];
        const button = parent.querySelector<HTMLButtonElement>('[data-open="' + path[i-1] + '"]');
        if (!button || !placePlotSubmenu(parent, button, panels[i], panels[i-2])) {
          enter(i - 1, undefined, true);
          break;
        }
      }
    };
    place();
    window.addEventListener("resize", place);
    const previous = returning.current;
    returning.current = undefined;
    const origin = previous ? el.querySelector<HTMLButtonElement>('[data-open="' + previous + '"]') : null;
    const initial = parentPage
      ? (el.querySelector<HTMLButtonElement>(
          "button[aria-checked=true]:enabled",
        ) ?? el.querySelector<HTMLButtonElement>("button:enabled"))
      : picking ? el.querySelector<HTMLInputElement>("[data-gate-hex]")
      : returnToColor.current ? el.querySelector<HTMLButtonElement>("[data-gate-color]") : undefined;
    returnToColor.current = picking;
    const start = !parentPage && !picking && (point.keyboard || path.length)
      ? el.querySelector<HTMLButtonElement>("[data-plot-quick=image]:enabled") ??
        el.querySelector<HTMLButtonElement>("button:enabled:not([data-context-back])") : null;
    const focus = initial ?? origin ?? start ?? el;
    if (!preview.current) {
      if (!origin) el.scrollTop = 0;
      focus.focus({preventScroll:true});
      if (focus !== el) focus.scrollIntoView({block:"nearest"});
    } else if (!stack.current!.contains(document.activeElement) || document.activeElement?.closest(".plot-output-menu")) {
      // Hovering a sibling removes the previous panel, including a pinned
      // copy/save popup. Keep Escape and arrow keys within the cascade.
      el.focus({preventScroll:true});
    }
    preview.current = false;
    const observer = new ResizeObserver(place);
    for (const panel of panels) {
      observer.observe(panel);
      if (panel !== el) panel.addEventListener("scroll", place);
    }
    return () => {
      hover.cancel();
      observer.disconnect();
      window.removeEventListener("resize", place);
      for (const panel of panels) panel.removeEventListener("scroll", place);
    };
  }, [point, picking, path]);
  useLayoutEffect(() => {
    filterPopulations("");
    write(undefined);
  }, [point]);
  useLayoutEffect(() => {
    const list = populationList.current;
    if (!list || document.activeElement !== populationSearch.current) return;
    list.scrollTop = 0;
    if (!populationQuery) list.querySelector("[aria-checked=true]")?.scrollIntoView({ block: "nearest" });
  }, [populationQuery]);
  useEffect(() => {
    const outside = (e: Event) => {
      if (!stack.current?.contains(e.target as Node)) close();
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [close]);
  const resizeLabel = zoomed ? (zh ? "还原" : "Restore") : (zh ? "最大化" : "Maximize");
  const blocked = dependentGates(s.gates, p.id);
  const targets = gateTargets(s.gates, p.selected_gate_id, picked, point.gateId);
  const ids = targets.map(g => g.id);
  const multi = targets.length > 1;
  // Cross-plot selections are valid for sample export, but never edit or copy
  // just the visible fragment. A direct hit outside the selection stands alone.
  const local = !picked || (point.gateId && !picked.includes(point.gateId)) ||
    (ids.length === plotGateIds.length && ids.every((id,i) => id === plotGateIds[i]));
  const selected = local && targets.length === 1 ? targets[0] : undefined;
  const geometry = selected && isGeometricGate(selected) ? selected : undefined;
  const {appearance, recent, limited} = display;
  const swatches = targets.map(g => gateColor(g.id, gateFormat(g), gateStyles?.get(g.id)));
  const color = swatches[0];
  const mixed = swatches.some(ink => ink !== color);
  const names = targets.map(g => g.name || g.id).join(", ");
  const groupTitle = zh ? "已选 " + targets.length + " 个门" : targets.length + " gates selected";
  const order = local && targets.length ? gatePriority(s.gates, priority) : [];
  const precedence = zh ? "颜色优先级" : "Color precedence";
  const rank = selected ? order.indexOf(selected.id) + 1 : 0;
  const colors = targets.map(g => showsEventColor(gateFormat(g), gateStyles?.get(g.id)));
  const allColored = colors.every(Boolean);
  const changeColor = zh ? "更改颜色…" : "Change color…";
  const captions = useDisplayChannels(s);
  const renameGateLabel = zh ? "重命名门…" : "Rename gate…";
  const deleteGateLabel = zh ? "删除门…" : "Delete gate…";
  const marker = geometry && partitionNaming(s, geometry, captions, zh);
  const group = marker?.group;
  const quadrant = geometry?.shape.type === "quadrant" ? geometry.shape : null;
  const duplicate = duplicateTarget(p, s, selected?.id ?? null);
  const item = !local ? undefined : multi ? copySelection(p, s, ids)
    : duplicate.kind === "gate" || duplicate.kind === "group" ? duplicate.item
    : selected && !point.gateId ? gateForCopy({ ...p, selected_gate_id: selected.id }, s) : undefined;
  const duplicateGateLabel = zh ? "创建门副本" : "Duplicate gate";
  const compatible = clipboard && clipboard.axes === signature(p, s);
  const histogram = p.kind === "histogram";
  const tools: DrawingTool[] = histogram
    ? ["select", "range", "bi-range", "gain"]
    : [
        "select",
        "rectangle",
        "polygon",
        "ellipse",
        "freehand",
        "range",
        "quadrant",
        "bi-range",
      ];
  const act = (fn: () => unknown) => {
    dismiss();
    fn();
  };
  const parent = (id: string | null) =>
    act(() => run(() => bridge.setPlotPopulation(p.id, id)));
  // Render the path as fixed-position siblings so controls remain mounted
  // and each panel can scroll independently of its parent.
  const renderPanel = (page: Page, depth: number) => {
    const id = panelId + "-" + depth;
    const gatePage = isGatePage(page);
    const output = <PlotOutputMenu siblingOpen={!!path[depth]} zh={zh} image={allowImage} stats={allowStats}
      channels={allowChannels && (!point.gateId || point.gateId === p.selected_gate_id)}
      fit={!!fitControls} share={share} saveAs={exportImage} close={dismiss}/>;

  if (fitControls) return (
    <div className="plot-menu fit-view-menu plot-commands" key="fit" role="menu" tabIndex={-1}
      aria-label={p.name} onKeyDown={keys}
      onContextMenu={e=>e.preventDefault()} onClick={e=>{if((e.target as Element).closest("button"))close()}}>
      <strong className="plot-menu-title"><span>{p.name} · {s.name}</span></strong>
      {fitControls}
      <div>
        <button type="button" onClick={format}>{zh ? "格式" : "Format"}</button>
        <button type="button" aria-pressed={appearance.grid}
          onClick={() => display.changeAppearance({grid: !appearance.grid})}>{zh ? "显示网格" : "Grid"}</button>
      </div>
      {output}
      {onFit&&<div>
        <button onClick={()=>onFit("djf")}>{zh?"细胞周期":"Cell cycle"}</button>
        <button onClick={()=>onFit("proliferation")}>{zh?"细胞增殖":"Proliferation"}</button>
      </div>}
    </div>
  );
  if (page === "parent") {
    const ungated = zh ? "不设门" : "Ungated";
    const rows = populationChoices(s.gates, blocked, s.events, t("app.allEvents"), ungated, populationQuery);
    const searchable = s.gates.length > 8;
    const searchLabel = zh ? "搜索门或路径" : "Find gate or path";
    return (
      <div
        key={page} id={id} data-context={page} data-depth={depth}
        className="plot-menu plot-menu-populations"
        role="menu"
        tabIndex={-1}
        aria-label={zh ? "指定群体" : "Gating"}
        onContextMenu={e => e.preventDefault()}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          e.stopPropagation();
          const typing = e.target === populationSearch.current;
          const options = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-population]:enabled")];
          if (e.key === "Escape") {
            e.preventDefault();
            if (populationQuery) {
              populationSearch.current?.focus();
              filterPopulations("");
            } else back();
            return;
          }
          if (!typing && e.key==="ArrowLeft" && path.length) {e.preventDefault();back();return;}
          if (e.key === "Tab") { dismiss(); return; }
          if (typing && e.key === "Enter") {
            e.preventDefault();
            if (options.length === 1) options[0].click();
            else options[0]?.focus();
            return;
          }
          if (!typing && searchable && (e.key === "/" || (e.key === "f" && (e.ctrlKey || e.metaKey)))) {
            e.preventDefault();
            populationSearch.current?.select();
            return;
          }
          if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key) ||
              (typing && ["Home","End"].includes(e.key))) return;
          e.preventDefault();
          const i = options.indexOf(document.activeElement as HTMLButtonElement);
          const step = e.key === "ArrowUp" ? -1 : 1;
          const target = e.key === "Home" ? 0 : e.key === "End" ? options.length - 1 :
            i === -1 ? (step < 0 ? options.length - 1 : 0) : (i + step + options.length) % options.length;
          options[target]?.focus();
        }}
      >
        <strong title={p.name}>{!point.header && <button data-context-back="" type="button" role="menuitem" aria-label={zh?"返回":"Back"} onClick={() => back(depth)}><ChevronLeft size={13}/></button>}{p.name} · {zh ? "指定群体" : "Gating"}</strong>
        {searchable && <input type="search" ref={populationSearch} className="plot-parent-search"
          aria-label={searchLabel} placeholder={searchLabel + "  /"} value={populationQuery}
          onChange={e => filterPopulations(e.target.value)}/>}
        <div className="plot-parent-list" ref={populationList} role="group">
          {rows.map(({ id, label, detail, depth, count, reason }) => {
            const checked = p.population_gate_id === id;
            const hint = reason === "cycle" ? (zh ? "门依赖此图" : "Gate depends on this plot")
              : reason ? (zh ? "此门不可用" : "Gate unavailable") : id ? "" : ungated;
            return (
              <button
                role="menuitemradio"
                key={id ?? ""}
                data-population={id ?? ""}
                aria-checked={checked}
                title={detail + (hint ? " · " + hint : "")}
                disabled={!!reason}
                onClick={() => (checked ? dismiss() : parent(id))}
              >
                <span>{checked && <Check size={13} />}</span>
                <span style={{ paddingInlineStart: populationQuery.trim() ? 0 : Math.min(depth, 5) * 9 }}>
                  {populationQuery.trim() ? detail : label}
                </span>
                <small>{formatAvailableNumber(count, reason !== "unavailable", 0)}</small>
              </button>
            );
          })}
          {!rows.length && <small role="status">{zh ? "没有匹配的门" : "No matching gates"}</small>}
        </div>
      </div>
    );
  }
  if (page === "style" && picking && local && color) {
    return (
      <div key="color" id={id} className="plot-menu plot-menu-palette" role="dialog" aria-label={changeColor} tabIndex={-1}
        onContextMenu={e => e.preventDefault()}
        onKeyDown={e => {
          e.stopPropagation();
          if (e.key === "Tab") {
            const fields = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("button:enabled, input:enabled")).filter(el=>el.offsetWidth);
            if (e.target === (e.shiftKey ? fields[0] : fields.at(-1))) dismiss();
          }
          if (e.key === "Escape") {
            e.preventDefault();
            setPicking(false);
          }
        }}>
        <strong title={names}>{multi ? groupTitle : names} · {changeColor}</strong>
        <GatePalette color={color} mixed={mixed} back={() => setPicking(false)}
          apply={hex => act(() => patchGateStyle(ids, { color: hex }))} />
      </div>
    );
  }
  const label = (en: string, cn: string) => zh ? cn : en;
  const gateTitle = multi ? groupTitle : names || label("Gate", "门");
  const pages: Record<Page,string> = {
    plot: label("Plot", "图形"), gate: label("Gate", "门"),
    child: label("Create plot", "新建子图"), draw: label("Gate tools", "圈门工具"),
    display: label("Display & range", "显示与范围"), type: label("Plot type", "图形类型"),
    analysis: label("Compensation & QC", "补偿与质控"), options: label("Plot options", "图形选项"),
    style: label("Color & labels", "颜色与标签"), parent: label("Parent population", "父群体"),
  };
  const targetName = gatePage ? gateTitle : p.name;
  const heading = pages[page] + " · " + targetName;
  const link = (dest: Page, detail?: string, disabled = false) =>
    <button type="button" data-open={dest} disabled={disabled} title={detail ? pages[dest]+" · "+detail : pages[dest]}
      aria-haspopup={dest === "parent" ? "menu" : "dialog"} aria-expanded={path[depth] === dest}
      aria-controls={path[depth] === dest ? panelId + "-" + (depth + 1) : undefined}
      aria-keyshortcuts={dest === "child" ? gatePlotKeys : undefined} onClick={()=>enter(depth, dest)}>
      {dest === "gate" ? label("Selected gate" + (multi ? "s" : ""), "已选门") : pages[dest]}{detail && <small>{detail}</small>}<ChevronRight size={14}/>
    </button>;
  const gateCopy = (
        <button data-copy-gate="" aria-keyshortcuts="Control+C Meta+C"
          disabled={!item}
          title={
            multi ? (item ? names : (zh ? "选区含不可复制的门" : "Selection contains a gate that cannot be copied"))
              : item?.partition
              ? zh ? "复制整组边界，粘贴时自动编号" : "Copy linked boundaries. Pasted gates get new numbers."
              : item?.gate.polygon_rule
                ? (zh ? "保留 NCF 栅格边界判定" : "Keep the NCF grid boundary rule")
                : item?.gate.name ?? (zh ? "请选择与图联动的几何门或完整门组" : "Choose an available plot-linked gate or a complete group")
          }
          onClick={() => item && act(() => copy(item))}
        >
          <Copy size={13}/>{multi ? (zh ? "复制门" : "Copy gates") + " (" + (item ? gateCount(item) : ids.length) + ")" : item?.partition ? (zh ? "复制整组门" : "Copy group") : (zh ? "复制门" : "Copy gate")}
        </button>
  );
  const paste = (
        <button data-paste-gate="" aria-keyshortcuts="Control+V Meta+V"
          disabled={!compatible}
          title={
            zh
              ? "通道与尺度须一致，使用目标图父群"
              : "Matching axes only. Uses target parent."
          }
          onClick={() =>
            clipboard && act(() => run(() => pasteGate(p, clipboard)))
          }
        >
          <ClipboardPaste size={13}/>{clipboard?.additional ? (zh?"粘贴门":"Paste gates")+" ("+gateCount(clipboard)+")" : clipboard?.partition ? (zh ? "粘贴整组门" : "Paste group") : (zh ? "粘贴门" : "Paste gate")}
        </button>
  );
  return (
    <div className="plot-menu plot-commands context-panel" role="dialog" data-context={page} data-hit={point.gateId}
      key={page} id={id} data-depth={depth} aria-label={heading} tabIndex={-1} onKeyDown={keys} onContextMenu={e=>e.preventDefault()}>
      <strong className="plot-menu-title">
        {depth>0 && <button type="button" data-context-back="" aria-label={label("Back","返回")} onClick={() => back(depth)}><ChevronLeft size={15}/></button>}
        {page === "plot" ? <>
          <MenuPlotName key={JSON.stringify([s.id,p.id,p.name,point])} plot={p} sample={s.name} draft={draft} write={write}
            rename={name=>act(()=>run(()=>bridge.setPlot(p.id,{name})))}/>
          <button title={resizeLabel} aria-label={resizeLabel} onClick={()=>act(zoom)}>
            {zoomed?<Minimize size={14}/>:<Maximize size={14}/>}
          </button>
        </> : <span title={gatePage ? names : p.name}>{heading}</span>}
      </strong>
      {page === "plot" && <>
        {link("type",t(`plots.kind.${p.kind}`))}
        {link("parent",s.gates.find(g=>g.id===p.population_gate_id)?.name || p.population_gate_id || t("app.allEvents"))}
        {link("display")}
        {link("draw")}
        {link("analysis")}
        {link("options")}
        {!!targets.length && root==="plot" && link("gate",gateTitle)}
        {!!clipboard && paste}
        {output}
      </>}
      {page === "type" && <>
        {(["scatter","density","histogram","contour","spectrum"] as const).map(k=>
          <button key={k} data-kind={k} aria-pressed={k===p.kind}
            disabled={!!p.allowed_kinds && !p.allowed_kinds.includes(k)} onClick={()=>act(()=>kind(k))}>
            {t(`plots.kind.${k}`)}{k===p.kind && <Check size={14}/>}
          </button>)}
        {onFit && <>
          <button data-kind="djf" onClick={()=>act(()=>onFit("djf"))}>{label("Cell cycle…","细胞周期…")}</button>
          <button data-kind="proliferation" onClick={()=>act(()=>onFit("proliferation"))}>{label("Proliferation…","细胞增殖…")}</button>
        </>}
      </>}
      {page === "draw" && <>
      <div role="group" className="context-tools" aria-label={zh?"圈门工具":"Gate tools"}>
        {tools.map((k) => {
          const Icon = {
            select: MousePointer2,
            rectangle: Square,
            polygon: Triangle,
            ellipse: Circle,
            freehand: Pencil,
            range: Minus,
            quadrant: Grid2X2,
            "bi-range": Columns2,
            gain: GainIcon,
          }[k];
          const label = k === "gain" ? (zh ? "拖峰调整后增益" : "Adjust post gain") :
            k === "quadrant"
              ? zh
                ? "象限门"
                : "Quadrant gate"
              : k === "bi-range"
                ? zh
                  ? "双区间门"
                  : "Bi-range gate"
                : k === "freehand"
                  ? zh
                    ? "手绘门"
                    : "Freehand"
                  : t(k === "range" ? "plots.range" : `app.${k}`);
          const repeatable=k!=="select"&&k!=="gain";
          return (
            <button
              key={k}
              data-menu-tool={k}
              title={repeatable?label+(zh?" · 双击或 Shift+单击连续圈门，Esc 退出":" · Double-click or Shift+click to repeat, Esc to exit"):label}
              aria-label={label}
              onPointerLeave={()=>{if(pendingTool.current?.key===k)choose(k);}}
              onKeyDown={event=>{
                if(repeatable && event.shiftKey && event.key==="Enter"){
                  event.preventDefault();
                  choose(k,true);
                }
              }}
              onClick={event=>{
                if(!repeatable)return choose(k);
                if(event.shiftKey||pendingTool.current?.key===k)return choose(k,true);
                if(!event.detail||(event.nativeEvent as PointerEvent).pointerType==="touch")return choose(k);
                cancelTool();
                pendingTool.current={key:k,timer:window.setTimeout(()=>choose(k),400)};
              }}
            >
              <Icon size={14} />{label}
            </button>
          );
        })}
        <button type="button" data-new-logic disabled={logicDisabled || !s.gates.length}
          title={t("logic.createTitle")+" · Ctrl + L"} aria-label={t("logic.createTitle")}
          aria-haspopup="dialog" onClick={()=>act(newLogic)}>
          <GitMerge size={14}/>{t("logic.createTitle")}
        </button>
      </div>
      </>}
      {page === "display" && <>
      <div className="plot-menu-range">
        <button title="Ctrl+A" onClick={() => act(() => range("auto"))}>
          {zh ? "自动范围" : "Auto range"}
        </button>
        <button
          title="Ctrl+F" disabled={!fullRange(s, p)}
          onClick={() => act(() => range("full"))}
        >
          {zh ? "完整范围" : "Full range"}
        </button>
        <RangeTools menu current={viewTool} onSelect={mode => act(() => range(mode))} />
        <button data-plot-grid="" title={zh?"显示网格":"Grid"} aria-label={zh?"显示网格":"Grid"}
          aria-pressed={appearance.grid} onClick={()=>act(()=>display.changeAppearance({grid:!appearance.grid}))}>
          <Grid3X3 size={14}/>
        </button>
      </div>
        <div className="plot-menu-fields">
      {p.kind !== "contour" && !histogram && (
        <label title={zh?"预览点数上限":"Preview point limit"}>
          <Hash size={13}/>{zh?"预览点数上限":"Preview point limit"}
          <select aria-label={zh?"预览点数上限":"Preview point limit"}
            value={p.settings.max_points}
            onChange={(e) => {
              const max_points = Number(e.target.value);
              act(() =>
                run(() =>
                  bridge.setPlot(p.id, {
                    settings: { ...p.settings, max_points },
                  }),
                ),
              );
            }}
          >
            {[...new Set([1000, 5000, 10000, 20000, p.settings.max_points])]
              .sort((a, b) => a - b)
              .map((n) => (
                <option key={n} value={n}>
                  {n.toLocaleString(locale)}
                </option>
              ))}
          </select>
        </label>
      )}
        </div>
        <PlotDisplayControls plot={p} options={display} close={dismiss}/>
        {recent && <button className="recent-button" aria-pressed={limited} onClick={()=>act(recent)}>
          <History size={14}/>{label("Recent events…","最近事件…")}
        </button>}
      </>}
      {page === "analysis" && <>
      {smart && <div className="plot-analysis-shortcuts">
        <button aria-keyshortcuts="Alt+J" title="Alt + J" onClick={()=>act(()=>smart("smart-qc"))}>
          <Activity size={13}/>{zh ? "样本质控" : "Sample QC"}
        </button>
        <button aria-keyshortcuts="Alt+K" title="Alt + K" disabled={!!s.fcs_only_unmixed}
          onClick={()=>act(()=>smart("smart-comp"))}><SlidersVertical size={13}/>{zh ? "微调系数" : "Adjust"}</button>
        <button aria-keyshortcuts="Alt+M" title="Alt + M" disabled={!!s.fcs_only_unmixed}
          onClick={()=>act(()=>smart("auto-preview"))}><WandSparkles size={13}/>{zh ? "自动补偿" : "Auto comp."}</button>
      </div>}
      <div className="plot-menu-signal">
        <button
          disabled={!canToggleQuick}
          title={barsHint}
          aria-pressed={quick}
          onClick={() => act(toggle)}
        >
          <SlidersHorizontal size={13}/>{t("app.quick")}
        </button>
        <button onClick={() => act(postGain)}>
          <GainIcon size={13}/>{zh ? "后增益" : "Post gain"}
        </button>
        <button onClick={() => act(compensate)}>
          <TableProperties size={13}/>{zh ? "补偿矩阵" : "Matrix"}
        </button>
      </div>
      </>}
      {page === "options" && <>
      <div className="plot-menu-style">
        <button onClick={() => act(properties)}>
          <PanelRight size={13}/>{zh ? "属性" : "Properties"}
        </button>
        <button onClick={() => act(format)}><Palette size={13}/>{zh ? "格式" : "Format"}</button>
        <button
          disabled={!allowImage || !(histogram || p.kind === "scatter")}
          onClick={() => act(overlay)}
        >
          <Layers size={13}/>{zh ? "叠加" : "Overlay"}
        </button>
      </div>
        {toggleTable && <button aria-pressed={!!showTable} onClick={()=>act(toggleTable)}>
          <Table2 size={14}/>{label("Plot statistics","图下统计表")}
        </button>}
        <button data-duplicate="plot" aria-keyshortcuts="Control+D" onClick={()=>act(()=>run(()=>bridge.duplicatePlot(p.id)))}>
          <PanelsTopLeft size={14}/>{t("plots.duplicate")}
        </button>
        {exportTemplate && <button onClick={()=>act(exportTemplate)}>
          <FileOutput size={14}/>{label("Export template","导出单图模板")}
        </button>}
        {!!s.gates.length && <button title={label("Use with full current-layer FCS","搭配当前层全事件 FCS 使用")}
          onClick={()=>act(()=>gates())}>{label("Gating-ML · All gates","Gating-ML 全部门")}</button>}
      </>}
      {page === "gate" && <>
        {selected && onCreate && link("child",undefined,selected.available===false)}
        {selected && onApplyMany && <button className="apply-to-plots" disabled={selected.available===false}
          onClick={()=>act(()=>onApplyMany(selected))}>{label("Apply gate to plots…","应用门到图…")}</button>}
        {local && !!targets.length && link("style")}
        {geometry && <button type="button" data-rename-gate="" aria-haspopup="dialog" disabled={geometry.can_rename===false}
          onClick={()=>act(()=>onRenameGate(geometry))}><Pencil size={13}/>{renameGateLabel}</button>}
        {geometry && <button onClick={()=>act(()=>styleGate(geometry))}><Paintbrush size={13}/>{label("Gate format","门格式")}</button>}
        {local && gateCopy}
        {(duplicate.kind==="gate" || duplicate.kind==="blocked") && <button data-duplicate={duplicate.kind}
          aria-keyshortcuts="Control+D" disabled={duplicate.kind==="blocked"}
          title={duplicate.kind==="blocked"?label("Cannot duplicate this gate independently","此门不能独立复制"):duplicateGateLabel}
          onClick={()=>duplicate.kind==="gate" && act(()=>run(()=>pasteGate(p,duplicate.item)))}>
          <CopyPlus size={14}/>{duplicateGateLabel}
        </button>}
        {!!clipboard && paste}
      {!multi && item?.partition && (
        <div className="plot-menu-partition">
          <span>{item.partition.kind === "quadrant"
            ? (zh ? "联动象限 · 4 个门" : "Quadrant · 4 gates")
            : (zh ? "双区间 · 2 个门" : "Bi-range · 2 gates")}</span>
          <button
            data-duplicate="group"
            aria-keyshortcuts="Control+D"
            title={zh ? "在当前图原位置复制整组边界并自动编号" : "Duplicate all boundaries in place with new gate numbers"}
            onClick={() => act(() => run(() => pasteGate(p, item)))}
          >
            {zh ? "创建整组副本" : "Duplicate group"} <kbd>Ctrl+D</kbd>
          </button>
        </div>
      )}
      {geometry && quadrant && (
        <div>
          <button
            className="reset-quadrant"
            disabled={geometry.available === false}
            title={zh ? "保留中心，恢复水平和垂直分界" : "Keep the center and restore all four axes"}
            onClick={() => act(() => run(() => bridge.setGate(geometry.id, {shape: resetQuadrant(quadrant)})))}
          >
            {zh ? "复位象限倾角" : "Reset quadrant angles"}
          </button>
        </div>
      )}
      {geometry && marker && (
        <div>
          <button
            className="name-with-cd"
            title={marker.issue ?? marker.name}
            disabled={!!marker.issue}
            onClick={() => act(() => run(() => bridge.setGate(geometry.id, {name: marker.name})))}
          >
            {zh ? "按 CD 标记命名" : "Name with CD marker"}
          </button>
          {group && (
            <button
              className="name-group-with-cd"
              title={group.title}
              disabled={group.disabled}
              onClick={() => act(() => run(() => bridge.setGate(geometry.id, {partition: group.payload})))}
            >
              {group.label}
            </button>
          )}
        </div>
      )}
        {!!ids.length && <button data-gml-selected={ids.length} title={names} onClick={()=>act(()=>gates(targets))}>
          {label("Gating-ML · Selected + dependencies","Gating-ML 所选门及依赖")}{multi && " ("+ids.length+")"}
        </button>}
        {!local && <small>{label("Edit across plots in Gate manager","跨图选区 · 在门管理中编辑")}</small>}
        {multi && local && <button type="button" data-review-gates="" aria-haspopup="dialog"
          onClick={()=>act(reviewSelection)}><Trash2 size={14}/>{label("Delete selected gates…","删除所选门…")}</button>}
        {geometry && <button type="button" data-review-gate="" aria-haspopup="dialog" disabled={geometry.can_delete===false}
          onClick={()=>act(()=>onDeleteGate(geometry))}><Trash2 size={13}/>{deleteGateLabel}</button>}
        {root==="gate" && link("plot",p.name)}
      </>}
      {page === "style" && <>
      {local && targets.length > 0 && (
        <div className="plot-gate-display" data-gate-display={selected?.id ?? "multiple"}>
          <label title={zh ? "事件着色" : "Show event color"}>
            <input type="checkbox" data-gate-members="" checked={allColored}
              ref={node => { if (node) node.indeterminate = !allColored && colors.some(Boolean) }}
              onChange={() => act(() => patchGateStyle(ids, { colorMembers: !allColored }))} />
            {zh ? "显示门颜色" : "Show color"}
          </label>
          <button data-gate-color="" aria-haspopup="dialog" onClick={() => setPicking(true)}>
            <i className={mixed ? "gm-mixed" : undefined} style={{ background: mixed ? undefined : color }} /> {changeColor}
          </button>
          {(geometry || multi) && (["name", "percent"] as const).map(key => {
            const editable = targets.filter(g => allowsGateLabel(gateFormat(g), key));
            const enabled = editable.filter(g => gateStyles?.get(g.id)?.[key] !== false).length;
            const all = enabled > 0 && enabled === editable.length;
            const label = key === "name" ? (zh ? "显示门名" : "Show gate name")
              : (zh ? "显示父群体百分比" : "Show percent of parent");
            return (
              <button key={key} data-gate-label={key} aria-label={label} disabled={!editable.length}
                title={editable.length ? label : gateLabelHint(key, zh)}
                aria-pressed={all || (enabled ? "mixed" : false)}
                onClick={() => act(() => patchGateStyle(editable.map(g => g.id), { [key]: !all }))}>
                {key === "name" ? <Tag size={14}/> : <Percent size={14}/>}
              </button>
            );
          })}
        </div>
      )}
      {(multi || (rank > 0 && order.length > 1)) && (
        <div className="plot-gate-batch" data-selected-count={targets.length}>
          <strong title={names}>{multi ? groupTitle : <>{precedence} <b data-color-rank={rank}>{rank}/{order.length}</b></>}</strong>
          {local ? <>
            {([
              ["top", zh ? "置顶" : "To top", ArrowUpToLine],
              ["up", zh ? "上移" : "Up", ArrowUp],
              ["down", zh ? "下移" : "Down", ArrowDown],
              ["bottom", zh ? "置底" : "To bottom", ArrowDownToLine],
            ] as const).map(([move, label, Icon]) => {
              const next = movePriority(order, ids, move);
              const hint = precedence + " · " + label;
              return <button key={move} data-priority={move} aria-label={hint} title={hint}
                disabled={next.every((id,i) => order[i] === id)}
                onClick={() => act(() => onPriority(next))}><Icon size={14}/></button>;
            })}

          </> : <small>{zh ? "跨图选区 · 在门管理中编辑" : "Edit across plots in Gate manager"}</small>}
        </div>
      )}
      </>}
      {page === "child" && selected && onCreate && gatePlotKinds.map((k,i)=>
        <button key={k} type="button" data-child-kind={k} disabled={selected.available===false}
          aria-keyshortcuts={"Control+"+(i+1)} onClick={()=>act(()=>onCreate(selected,k))}>
          {t(`plots.kind.${k}`)}<kbd>Ctrl+{i+1}</kbd>
        </button>)}
    </div>
  );
  };
  return (
    <div className="plot-menu-stack" ref={stack} onPointerMove={track}
      onPointerLeave={hover.cancel} onPointerDownCapture={hover.cancel} onKeyDownCapture={hover.cancel}
      onFocusCapture={e => {
        const panel = (e.target as HTMLElement).closest(".plot-output")?.closest<HTMLElement>("[data-depth]");
        if (panel && Number(panel.dataset.depth) < path.length) enter(Number(panel.dataset.depth), undefined, true);
      }}>
      {[root, ...path].map(renderPanel)}
    </div>
  );
}
