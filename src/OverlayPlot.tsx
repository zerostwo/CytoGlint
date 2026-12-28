import { initialHistogramFormat } from "./histogram-format";
import { useDisplayChannels } from "./AliasContext";
import { gainStar, plotGain, postGainFactor } from "./gain-indicator";
import {createPortal} from "react-dom";
import { analysisOptions } from "./analysis-options.ts";
import PlotStatistics, { type PlotStatisticsState } from "./PlotStatistics";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Copy, Download, Eye, EyeOff, Layers, Plus, X } from "lucide-react";
import { useI18n } from "./i18n";
import { plotChannelLabel } from "./axis-channel";
import { channelTitle } from "./PlotAxes";
import type { PlotState, Sample, Workspace } from "./types";
import {
  addLayers,
  maxOverlayLayers,
  overlayProjections,
  overlayAxisOptions,
  type OverlayHistogramFormat,
  type OverlayLayer,
} from "./overlay-data";
import { chartHeight, chartWidth, drawOverlay, type LegendBox, type LegendPoint } from "./overlay-paint";
import {
  configuration,
  overlayChoices,
  overlayAxisIssues,
  matchedPopulation,
  projectionKey,
  requestedLayers,
  type ProjectionChoice,
  type OverlayGate,
  type OverlayPresentation,
} from "./overlay-query";
import { useLayerData } from "./overlay-layers";
import { useOverlayGates } from "./overlay-gates";
import { frame, type OverlayTool } from "./overlay-geometry";
import { copyBorderPadding, drawCopyBorder, readFormat, type PlotFormat } from "./plot-format";
import { compactSource, overlayPresentation, plainOverlay, switchOverlayLayer, type AppliedOverlay } from "./overlay-workspace";
import { PlotOutputItems, ToolbarDropdown } from "./PlotShare";
import { plotPng, writePlotTable, writePlotImage, type CopyMode } from "./plot-clipboard";
import type { PlotScene } from "./plot-paint";
import OverlayPicker, { OmittedOverlays } from "./OverlayPicker";
import { OverlayLayerChoices, OverlayPreviewChoices } from "./OverlayMenu";
import OverlayGateTable from "./OverlayGateTable";
import OverlayHistogramControls from "./OverlayHistogramControls";
import { useLegendMenu } from "./WorkspaceLayers";
import "./styles/OverlayPlot.css";

type Props = {
  workspace: Workspace;
  plotStats?: PlotStatisticsState;
  sample: Sample;
  plot: PlotState;
  overlays?: boolean;
  overlaySamples?: string[];
  overlayScope?: string;
  workspaceLayer?: (key: string) => AppliedOverlay | undefined;
  formatFor?: (id: string) => PlotFormat;
  copyBorder?: boolean;
  onApplyOverlay?: (settings: AppliedOverlay) => void;
  onBlocked?: (value: boolean) => void;
};

export default function OverlayPlot({
  workspace,
  plotStats,
  sample,
  plot: initial,
  overlays,
  overlaySamples,
  overlayScope,
  workspaceLayer,
  formatFor,
  copyBorder,
  onBlocked,
  onApplyOverlay,
  closeDialog,
}: Props & { closeDialog?: () => void }) {
  const { locale, t } = useI18n();
  const zh = locale === "zh-CN";
  const projections = useMemo(
    () => overlayProjections(workspace, sample, initial),
    [workspace, sample, initial],
  );
  const storage = useMemo(
    () => configuration(workspace, overlayScope, sample, initial),
    [workspace, overlayScope, sample, initial],
  );
  const [defaultFormat] = useState(readFormat);
  const [prior] = useState(() => {
    // A standalone editor starts at the committed plot (or one validated
    // drop). Closing it must never attach a cancelled draft to the next drag.
    if (!workspaceLayer) return storage.read();
    const layers = new Map<string, OverlayLayer[]>();
    const gates = new Map<string, OverlayGate[]>();
    const presentations = new Map<string, OverlayPresentation>();
    for (const other of [initial, ...projections]) {
      const key = projectionKey(sample, other);
      const committed = workspaceLayer(key);
      if (committed) {
        layers.set(key, committed.layers);
        gates.set(key, committed.gates);
        presentations.set(key, overlayPresentation(committed));
      }
    }
    return { axisPair: initial.id, layers, gates, presentations };
  });
  const [axisPair, choosePair] = useState(() =>
    overlaySamples?.length ? initial.id : (prior?.axisPair ?? initial.id),
  );
  const plot = projections.find((p) => p.id === axisPair) ?? initial;
  const histogram = plot.kind === "histogram";
  const scope = projectionKey(sample, plot);
  const sources = useMemo(() => overlayChoices(workspace, sample, plot), [workspace, sample, plot]);
  const base = sources[0];
  const requested = requestedLayers(sources, overlaySamples ?? []);
  const launch = !!overlays || !!overlaySamples?.length;
  const [byProjection, updateLayers] = useState<Map<string, OverlayLayer[]>>(() => {
    const map = new Map(prior?.layers);
    if (base) map.set(scope, addLayers(map.get(scope) ?? addLayers([], [base.id]), requested));
    return map;
  });
  const initialLayers = () => addLayers([], base ? [base.id, ...requested] : []);
  const layers = byProjection.get(scope) ?? initialLayers();
  const setLayers = (next: OverlayLayer[] | ((current: OverlayLayer[]) => OverlayLayer[])) => {
    updateLayers((map) =>
      new Map(map).set(scope, typeof next === "function" ? next(map.get(scope) ?? initialLayers()) : next),
    );
  };
  const [gateSets, setGateSets] = useState(() => new Map(prior?.gates));
  const gates = gateSets.get(scope) ?? [];
  const setGates = (next: OverlayGate[]) => setGateSets((old) => new Map(old).set(scope, next));
  const [open, setOpen] = useState(launch);
  const [hasSelection, setHasSelection] = useState(false);
  const [editing, edit] = useState<{ scope: string; id: string }>();
  const activeLayer = (editing?.scope === scope && layers.find(l => l.id === editing.id)) || layers[0];
  const [adding, setAdding] = useState(launch && !requested.length && layers.length === 1);
  const [sampleMode, setSampleMode] = useState(() => sources.some(c => c.sample.id !== sample.id));
  const format = formatFor?.(plot.id) ?? defaultFormat;
  const [copyStatus, setCopyStatus] = useState("");
  useEffect(() => {
    if (!copyStatus) return;
    const timer = window.setTimeout(() => setCopyStatus(""), 3500);
    return () => window.clearTimeout(timer);
  }, [copyStatus]);
  // A channel switch selects another plot. Use the same projection key for
  // its appearance as for its layers and gates, including unsaved edits.
  const [presentations, setPresentations] = useState(() => {
    const saved = new Map(prior?.presentations);
    if (prior && "legend" in prior && prior.axisPair === plot.id && !saved.has(scope))
      saved.set(scope, overlayPresentation(prior));
    return saved;
  });
  const defaults = useMemo<OverlayPresentation>(() => {
    const options = analysisOptions();
    return { ...initialHistogramFormat(options.normalize, histogram ? format : undefined), legend: options.legend };
  }, [scope, histogram, format]);
  const current = presentations.get(scope) ?? defaults;
  const { normalize, smooth, style, fill, legend, position } = current;
  const histogramFormat = { normalize, smooth, style, fill };
  const changePresentation = (patch: Partial<OverlayPresentation>) =>
    setPresentations(previous => new Map(previous).set(scope, { ...(previous.get(scope) ?? defaults), ...patch }));
  const setHistogramFormat = (value: OverlayHistogramFormat) => changePresentation(value);
  const setLegend = (legend: boolean) => changePresentation({ legend });
  const move = (position?: LegendPoint) => changePresentation({ position });
  useLayoutEffect(() => {
    if (!workspaceLayer && open && base)
      storage.save({
        axisPair: plot.id,
        layers: byProjection,
        gates: gateSets,
        presentations,
        ...current,
      });
  }, [
    open,
    base,
    workspaceLayer,
    storage,
    plot.id,
    byProjection,
    gateSets,
    presentations,
    current,
  ]);
  const {
    source: resolve,
    results,
    errors,
    pending,
    retry,
  } = useLayerData(workspace, sample, plot, sources, layers, gates, open && !!base);
  const failed = !!errors.length;
  const layerPanel = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  function openPicker(sampleList: boolean, search = false) {
    setOpen(true);
    setSampleMode(sampleList);
    setAdding(true);
    requestAnimationFrame(() => {
      const list = layerPanel.current;
      if (!list) return;
      list.scrollTop = 0;
      list.querySelector<HTMLElement>(search ? 'input[type="search"]' : "select[multiple]")?.focus();
    });
  }
  const closePicker = () => {
    setAdding(false);
    addButton.current?.focus({preventScroll: true});
  };
  function selectLayer(id: string, focus = false) {
    edit({ scope, id });
    if (!focus) return;
    requestAnimationFrame(() => {
      const button = layerPanel.current?.querySelector<HTMLButtonElement>(".overlay-index[aria-pressed=true]");
      button?.focus({preventScroll:true});
      button?.closest(".overlay-layer")?.scrollIntoView({block:"nearest"});
    });
  }
  function removeLayer(index: number) {
    const next = layers.filter((_, i) => i !== index);
    setLayers(next);
    if (next.length && layers[index] === activeLayer) selectLayer(next[Math.min(index, next.length-1)].id, true);
  }
  const section = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const output = useRef<PlotScene | undefined>(undefined);
  const box = useRef<LegendBox | undefined>(undefined);
  const drag = useRef<(LegendPoint & { id: number }) | undefined>(undefined);
  const available = sources.filter((s) => !layers.some((l) => l.id === s.id));
  const capacity = maxOverlayLayers - layers.length;
  const sampleLabel = useMemo(() => {
    const key = (s: Sample) => JSON.stringify([s.location?.well, s.name]);
    const labels = new Map<string, number>();
    for (const s of workspace.samples) {
      const id = key(s);
      labels.set(id, (labels.get(id) ?? 0) + 1);
    }
    return (s: Sample) => [s.location?.well, s.name, (labels.get(key(s)) ?? 0) > 1 && s.id]
      .filter(Boolean).join(" · ");
  }, [workspace.samples]);
  const parentLabel = (c: ProjectionChoice) =>
    [
      c.gate ?? t("app.allEvents"),
      c.variant,
      c.gateId && c.sample.gates.some((g) => g.id !== c.gateId && g.name === c.gate) && c.gateId,
    ]
      .filter(Boolean)
      .join(" · ");
  const title = (s: ProjectionChoice) =>
    [sampleLabel(s.sample), parentLabel(s)].join(" · ") + gainStar(plotGain(s, "x.") ?? plotGain(s, "y."));
  const active = layers.flatMap((layer) => {
    const choice = sources.find((c) => layer.id === c.id);
    return layer.visible && choice ? [{ choice, color: layer.color }] : [];
  });
  const visible = layers.flatMap((layer) => {
    const choice = sources.find((c) => c.id === layer.id);
    const source = choice && resolve(choice);
    return layer.visible && source ? [{ ...layer, source, title: title(choice!) }] : [];
  });
  const complete = !!visible.length && visible.length === layers.filter((l) => l.visible).length;
  const ready = open && complete && !pending && !failed;
  const drawingKey = JSON.stringify([scope, active.map((row) => row.choice.id)]);
  const interaction = useOverlayGates(
    drawingKey,
    gates,
    setGates,
    frame(visible.map((l) => l.source.data)),
    ready,
  );
  const drawing = interaction.tool !== "select";
  const canAdd = available.length > 0 && capacity > 0;
  const pendingAdd = adding && canAdd && hasSelection;
  const tableLayers = visible.map(({ source, color }, i) => ({
    sample: source.sample,
    plot: source.plot,
    selected: source.selected,
    layer: i + 1,
    color,
    view: workspace.plot_views.find(v => v.id === source.plot.id && v.sample_id === source.sample.id),
  }));
  const canRead = !!plotStats && ready && !drawing && tableLayers.length === active.length;
  // Closing a popup re-renders the editor. Only changes to the captured plot,
  // its data or the table invalidate an in-flight read.
  const epoch = useRef(0);
  const snapshot = JSON.stringify([
    scope, plot.id, layers, gates, histogramFormat, format, legend, position, copyBorder, canRead, zh,
    plotStats?.fields(sample, plot, true), plotStats?.preferNcf,
  ]);
  useLayoutEffect(() => () => { epoch.current++; }, [snapshot, workspace, plotStats?.revision]);
  function shareTable(mode: "text" | "with-stats" | "pptx-stats", invert = false) {
    const scene = output.current, source = canvas.current;
    if (!canRead || !scene || !source?.isConnected || !plotStats) return;
    const grid = source.parentElement?.querySelector(".ps-grid.expanded .ps-scroll");
    if (grid?.matches('[aria-busy="true"]') ||
        grid?.querySelector('[data-status="failed"],[data-status="stale"],[data-status="missing"]')) {
      setCopyStatus(zh ? "请等待图下统计更新或重试" : "Wait for plot statistics to finish or retry");
      return;
    }
    const token = ++epoch.current;
    const current = () => token === epoch.current && source.isConnected && source === canvas.current;
    const fail = zh ? "无法复制，请检查统计和剪贴板" : "Check statistics and clipboard access";
    const label = zh ? "叠加图" : "Overlay";
    const name = plot.name + " - " + label + (zh ? "及统计" : " with stats");
    setCopyStatus("");
    const task = mode === "text"
      ? plotStats.copy(sample, plot, tableLayers, invert !== plotStats.withHeader, gates, current)
          .then(ok => ok ? (zh ? "已复制图下统计" : "Plot statistics copied") : fail)
      : writePlotTable(scene, mode, name, [label, plot.name], zh, format, !!copyBorder,
          () => plotStats.tableImage(sample, plot, tableLayers, gates, current), current);
    void task.then(message => { if (current()) setCopyStatus(message); },
      error => { if (current()) setCopyStatus(error instanceof Error ? error.message : fail); });
  }
  const choices = (close: () => void) => {
    const actions = {
      zh, imageOnly: !plotStats, image: ready && !drawing, stats: canRead,
      share(mode: CopyMode, invert?: boolean) {
        close();
        if (mode === "with-stats" || mode === "pptx-stats" || mode === "text") return shareTable(mode, invert);
        const token = ++epoch.current;
        if (mode === "image") return void copy();
        if (mode === "png") return save();
        if (mode === "channels" ||
            !output.current || !ready || drawing || !canvas.current?.isConnected) return;
        setCopyStatus("");
        const source = canvas.current;
        const valid = () => epoch.current === token && source.isConnected && canvas.current === source;
        void writePlotImage(output.current, mode, sample.name + " - " + plot.name + " - overlay",
          zh, copyBorder ? format : undefined, valid).then(
            message => { if (valid()) setCopyStatus(message); },
            () => { if (valid()) setCopyStatus(zh ? "无法导出，请重试" : "Could not export. Retry."); });
      },
    };
    return <div className="overlay-outputs" role="group" aria-label={zh ? "叠加图输出" : "Overlay output"}>
      <PlotOutputItems group="copy" {...actions}/>
      <PlotOutputItems group="save" {...actions}/>
    </div>;
  };
  const legendMenu = useLegendMenu(zh, () => setLegend(!legend), (close, onChart) => onChart ? (
    <OverlayPreviewChoices zh={zh} format={histogram ? histogramFormat : undefined}
      change={next => { close(); setHistogramFormat(next); }}
      add={canAdd ? () => {
        close();
        openPicker(true, true);
      } : undefined}
      output={choices(close)}/>
  ) : (
    <OverlayLayerChoices zh={zh} layers={layers} label={id => {
      const source = sources.find(s => s.id === id);
      return source && title(source);
    }} toggle={id => { close(); setLayers(current => switchOverlayLayer(current, id)); }}/>
  ), legend, position ? () => move(undefined) : undefined);
  useLayoutEffect(() => {
    onBlocked?.(open && (!ready || drawing));
    return () => onBlocked?.(false);
  }, [open, ready, drawing, onBlocked]);
  const differentBins =
    histogram &&
    visible.length > 1 &&
    visible.slice(1).some((l) => {
      const bins = l.source.data.histogram!.bins,
        first = visible[0].source.data.histogram!.bins;
      return (
        bins.length !== first.length || bins.some((b, i) => b.x0 !== first[i].x0 || b.x1 !== first[i].x1)
      );
    });
  const caption = histogram
    ? [
        zh ? "直方图" : "Histograms",
        normalize ? (zh ? "峰值 = 100%" : "Peak = 100%") : "",
        smooth ? (zh ? "平滑预览" : "Smoothed preview") : "",
        differentBins ? (zh ? "各图保留原始分箱，箱界不同" : "Original bins differ across layers") : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : visible.some(({ source: { data } }) => data.bounds_is_preview || data.population_total !== data.shown)
      ? zh
        ? "散点预览 · 含抽样数据"
        : "Scatter preview · Includes sampled events"
      : zh
        ? "散点预览"
        : "Scatter preview";
  const captions = useDisplayChannels(sample);
  const axisTitle = (a: "x" | "y", p = plot) => {
    const scale = p.settings[`${a}_transform`].type;
    return (
      channelTitle(captions[p.settings[a]], postGainFactor(sample, p.settings[a])) +
      " · " +
      (scale === "logicle" ? (zh ? "双指数" : "Bi") : t(`app.${scale}`))
    );
  };
  useLayoutEffect(() => {
    output.current = undefined;
    if (!canvas.current) return;
    if (!complete) {
      canvas.current.getContext("2d")?.clearRect(0, 0, canvas.current.width, canvas.current.height);
      box.current = undefined;
      return;
    }
    const options: Parameters<typeof drawOverlay>[2] = {
      format,
      legend,
      position,
      normalize,
      smooth,
      style,
      fill,
      caption,
      gates,
      draft: interaction.draft,
      trail: interaction.trail,
      xTitle: plotChannelLabel(captions, plot.settings.x, postGainFactor(sample, plot.settings.x)),
      yTitle: histogram
        ? normalize
          ? zh
            ? "峰值百分比 (%)"
            : "% of peak"
          : zh
            ? "每箱事件数"
            : "Count per bin"
        : plotChannelLabel(captions, plot.settings.y, postGainFactor(sample, plot.settings.y)),
    };
    const ctx = canvas.current.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.scale(canvas.current.width / chartWidth, canvas.current.height / chartHeight);
    const layout = drawOverlay(ctx, visible, options);
    box.current = layout;
    ctx.restore();
    // Replay only this editor's current layers, colours and legend. A workspace
    // plot with the same ID can still have a different, previously applied set.
    if (ready && !drawing && !options.draft && !options.trail?.length)
      output.current = {
        width: chartWidth, height: chartHeight,
        list: [{ paint: target => drawOverlay(target, visible, options, layout) }],
      };
  });
  useEffect(() => {
    if (!launch) return;
    const frame = requestAnimationFrame(() => section.current?.scrollIntoView({ block: "center" }));
    return () => cancelAnimationFrame(frame);
  }, [launch]);
  const update = (id: string, patch: Partial<OverlayLayer>, field?: "sample" | "gate") => {
    if (patch.id || patch.color) selectLayer(patch.id ?? id);
    if (field) requestAnimationFrame(() => {
      const target = layerPanel.current?.querySelector<HTMLElement>(".overlay-layer[data-selected=true]");
      const fields = target?.querySelectorAll<HTMLSelectElement>(".overlay-source select");
      if (fields && patch.id && fields[1]?.value === patch.id) fields[field === "sample" ? 0 : 1].focus({preventScroll:true});
    });
    setLayers((rows) => rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  };
  const swap = (i: number, j: number) =>
    setLayers((rows) => {
      const next = rows.slice();
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  async function copy() {
    const source = canvas.current;
    if (!source || !ready || drawing) return;
    const token = ++epoch.current;
    const valid = () => epoch.current === token && source.isConnected && canvas.current === source;
    setCopyStatus("");
    let image = source;
    if (copyBorder) {
      image = document.createElement("canvas");
      const scale = source.width / chartWidth;
      const margin = copyBorderPadding;
      image.width = source.width + 2 * margin * scale;
      image.height = source.height + 2 * margin * scale;
      const ctx = image.getContext("2d");
      if (!ctx) return;
      ctx.scale(scale, scale);
      drawCopyBorder(ctx, image.width / scale, image.height / scale, format);
      ctx.drawImage(source, margin, margin, chartWidth, chartHeight);
    }
    // Snapshot on activation, before the user can edit the next layer.
    const png = plotPng(image, true).then(blob => {
      if (!valid()) throw Error("Overlay changed");
      return blob;
    });
    void png.catch(() => undefined);
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
      if (valid()) setCopyStatus(zh ? "已复制图像" : "Image copied");
    } catch {
      await png.catch(() => undefined);
      if (valid()) setCopyStatus(zh ? "无法复制，请下载 PNG" : "Cannot copy. Download PNG");
    }
  }
  function save() {
    canvas.current?.toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement("a");
      a.download = sample.id + "-" + plot.id + "-overlay.png";
      a.href = URL.createObjectURL(blob);
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    }, "image/png");
  }
  function point(e: React.MouseEvent<HTMLCanvasElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) * chartWidth) / r.width,
      y: ((e.clientY - r.top) * chartHeight) / r.height,
    };
  }
  function hit(p: LegendPoint) {
    const b = box.current;
    return b && p.x >= b.x && p.x < b.x + b.w && p.y >= b.y && p.y < b.y + b.h ? b : undefined;
  }
  const gateLabel = (tool: OverlayTool) =>
    ({
      select: zh ? "选择" : "Select",
      rectangle: zh ? "矩形门" : "Rectangle",
      ellipse: zh ? "椭圆门" : "Ellipse",
      polygon: zh ? "多边形门" : "Polygon",
      range: zh ? "区间门" : "Range",
    })[tool];
  const name = zh ? "叠加图" : "Overlays";
  const addName = zh ? "添加图层" : "Add layers";
  const legendName = zh ? "图例" : "Legend";
  const noMatch = zh
    ? "无更多已加载且通道匹配的样本或群体。"
    : "No more loaded samples or populations with matching channels.";
  const skipped =
    (overlaySamples?.length ?? 0) - requested.filter((id) => layers.some((l) => l.id === id)).length;
  const omitted = useMemo(()=>{
    const shown=new Set(sources.map(c=>c.sample.id));
    return workspace.samples.flatMap(candidate=>{
      if(shown.has(candidate.id))return [];
      const issues=overlayAxisIssues(sample,plot,candidate,zh);
      return [{sample:candidate, reason:issues.join(" / ") || (zh?"数据不可用":"Unavailable data")}];
    });
  },[sources,workspace.samples,sample,plot,zh]);
  if (!base && !launch) return null;
  return (<>
    {closeDialog && <header className="report-actions">
      <Layers size={15}/><strong title={sample.name + " / " + plot.name}>{zh ? "编辑叠加图" : "Edit overlays"} · {sample.name} / {plot.name}</strong>
      <button type="button" aria-label={zh ? "关闭" : "Close"} onClick={closeDialog}><X size={14}/></button>
    </header>}
    <section className="ff-overlay" aria-label={name} ref={section} data-open={open}>
      <div className="overlay-tools report-actions">
        <button
          className="overlay-toggle"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
            if (!open && layers.length === 1) setAdding(true);
          }}
        >
          <Layers size={14} />
          {name}
        </button>
        <span>
          {layers.length} / {maxOverlayLayers}
        </span>
        <button
          className="overlay-add"
          ref={addButton}
          aria-label={addName}
          disabled={!canAdd}
          aria-expanded={open && adding}
          title={addName}
          onClick={() => {
            if (open && adding) closePicker();
            else openPicker(available.some(c => c.sample.id !== sample.id));
          }}
        >
          <Plus size={13} />
          {addName}
        </button>
        {!canAdd && sources.length <= 1 && (omitted.length ?
          <OmittedOverlays omitted={omitted} zh={zh} sampleLabel={sampleLabel}/> : <small>{noMatch}</small>)}
        {open && base && (
          <>
            <button
              aria-pressed={legend}
              onClick={() => {
                setLegend(!legend);
                legendMenu.close();
              }}
            >
              {legendName}
            </button>
            {histogram && (
              <OverlayHistogramControls zh={zh} value={histogramFormat} onChange={setHistogramFormat} />
            )}
            <button
              disabled={drawing}
              onClick={() => {
                setLayers(addLayers([], [base.id]));
                setAdding(false);
                setLegend(analysisOptions().legend);
                move(undefined);
              }}
            >
              {zh ? "重置图层" : "Reset layers"}
            </button>
            {onApplyOverlay && [false,true].map(close=>(
              <button key={String(close)} className={close?"overlay-ok":"overlay-apply"} disabled={!ready || drawing || pendingAdd}
                title={pendingAdd ? (zh ? "请先添加所选样本或关闭选择面板" : "Add selected layers or close the picker first")
                  : (zh?"应用到绘图区 · ":"Apply to workspace · ")+plot.name}
                onClick={()=>onApplyOverlay({key:scope, layers, gates, normalize, smooth, style, fill, legend, position, close,
                  remove:!gates.length && plainOverlay(layers,base.id,histogram)})}>
                {close?(zh?"确定":"OK"):(zh?"应用到图":"Apply to plot")}
              </button>
            ))}
            {closeDialog && <button type="button" className="overlay-cancel" onClick={closeDialog}>
              {zh ? "取消" : "Cancel"}
            </button>}
            <button className="overlay-copy" disabled={!ready || drawing} onClick={() => void copy()}
              aria-label={zh ? "复制图像" : "Copy image"}
              title={zh ? "复制图像 · Ctrl+C" : "Copy image · Ctrl+C"}>
              <Copy size={13}/>
            </button>
            <ToolbarDropdown label={zh?"复制或保存叠加图":"Copy or save overlay"} disabled={!ready || drawing}
              triggerClass="overlay-more" menuClass="plot-share-menu overlay-image-menu">
              {choices}
            </ToolbarDropdown>
            <button className="overlay-save" disabled={!ready || drawing} onClick={save}
              aria-label={zh ? "叠加图 PNG" : "Overlay PNG"} title={zh ? "叠加图 PNG" : "Overlay PNG"}>
              <Download size={13} /> PNG
            </button>
          </>
        )}
      </div>
      {open && base && projections.length > 0 && (
        <div className="overlay-axes report-actions" title={histogram
          ? zh ? "已打开的通道分别保留图层" : "Separate layers per open channel"
          : zh ? "已打开的通道组合分别保留图层" : "Separate layers per open channel pair"}>
          {(["x", "y"] as const).map((axis) => {
            const options = overlayAxisOptions(projections, plot, axis);
            if (!options.length) return null;
            const a = axis.toUpperCase();
            return (
              <label key={axis}>
                {a}
                <select
                  aria-label={zh ? `叠加图 ${a} 通道` : `Overlay ${a} channel`}
                  value={plot.id}
                  disabled={options.length === 1}
                  title={axisTitle(axis) + " · " + plot.name}
                  onChange={(e) => {
                    choosePair(e.target.value);
                    legendMenu.close();
                    drag.current = undefined;
                  }}
                >
                  {options.map((p) => {
                    const label = axisTitle(axis, p);
                    const duplicate = options.some((q) => q !== p && axisTitle(axis, q) === label);
                    return (
                      <option key={p.id} value={p.id}>
                        {label}
                        {duplicate ? " · " + p.name : ""}
                      </option>
                    );
                  })}
                </select>
              </label>
            );
          })}
        </div>
      )}
      {open && base && (
        <div className="report-actions overlay-gates">
          <b>{zh ? "跨层圈门" : "Gate all layers"}</b>
          {(histogram
            ? (["select", "range"] as const)
            : (["select", "rectangle", "ellipse", "polygon"] as const)
          ).map((tool) => (
            <button
              key={tool}
              data-overlay-tool={tool}
              aria-pressed={interaction.tool === tool}
              disabled={tool !== "select" && (!ready || gates.length >= 8)}
              onClick={() => {
                interaction.cancel(tool);
                canvas.current?.focus({ preventScroll: true });
              }}
            >
              {gateLabel(tool)}
            </button>
          ))}
          {interaction.tool === "polygon" && (
            <button onClick={interaction.finish}>{zh ? "完成" : "Finish"}</button>
          )}
          {gates.map((gate, i) => (
            <button
              key={gate.name}
              className="overlay-remove-gate"
              title={zh ? "删除叠加门" : "Delete overlay gate"}
              disabled={drawing}
              onClick={() => setGates(gates.filter((_, j) => j !== i))}
            >
              {gate.name}
              <X size={11} />
            </button>
          ))}
          {pending ? (
            <small role="status">{zh ? "正在读取图层…" : "Computing layers…"}</small>
          ) : failed ? (
            <>
              <small role="alert">
                {zh
                  ? "图层不可用，请检查样本、通道和父群"
                  : "Layer unavailable. Check sample, axes and parent"}{" "}
                · {errors.join(", ")}
              </small>
              <button onClick={retry}>{zh ? "重试" : "Retry"}</button>
            </>
          ) : interaction.invalid ? (
            <small role="alert">{zh ? "门无效，请重新绘制" : "Invalid gate. Draw again."}</small>
          ) : drawing ? (
            <small>{interaction.tool === "polygon"
              ? zh ? "双击完成 · Esc 取消" : "Double-click to close · Esc to cancel"
              : zh ? "拖动圈门 · Esc 取消" : "Drag to gate · Esc to cancel"}</small>
          ) : copyStatus ? <small role="status">{copyStatus}</small> : null}
        </div>
      )}
      {open && skipped > 0 && (
        <small role="status" className="report-actions">
          {zh
            ? `未添加 ${skipped} 个样本，请检查图层上限和兼容性。`
            : `${skipped} samples skipped. Check compatibility and layer limit.`}
        </small>
      )}
      {open && base && (
        <div className="overlay-content">
          <div className="overlay-preview">
            <canvas
              ref={canvas}
              width={chartWidth * 3}
              height={chartHeight * 3}
              role="img"
              tabIndex={0}
              data-drawing={drawing}
              onDoubleClick={interaction.finish}
              onPointerCancel={() => {
                interaction.cancel();
                drag.current = undefined;
              }}
              onPointerUp={(e) => interaction.up(e.pointerId, point(e))}
              aria-label={caption}
              title={legend && !drawing ? legendMenu.hint : ""}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "c") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (!e.repeat) void copy();
                  return;
                }
                if (drawing && ["Enter", "Escape"].includes(e.key)) {
                  e.preventDefault();
                  e.stopPropagation();
                  if (e.key === "Enter") interaction.finish();
                  else interaction.cancel();
                  return;
                }
                const b = box.current;
                if (drawing) return;
                if (!b) { legendMenu.keyboard(e); return; }
                const r = e.currentTarget.getBoundingClientRect();
                if (legendMenu.keyboard(e, {
                  x: (b.x / chartWidth) * r.width,
                  y: ((b.y + b.h) / chartHeight) * r.height,
                })) return;
                if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
                e.preventDefault();
                e.stopPropagation();
                move({
                  x: b.x + (e.key === "ArrowLeft" ? -5 : e.key === "ArrowRight" ? 5 : 0),
                  y: b.y + (e.key === "ArrowUp" ? -5 : e.key === "ArrowDown" ? 5 : 0),
                });
              }}
              onPointerDown={(e) => {
                legendMenu.close();
                const p = point(e),
                  b = hit(p);
                if (e.button !== 0) return;
                if (drawing) {
                  if (interaction.down(e.pointerId, p)) e.currentTarget.setPointerCapture(e.pointerId);
                  return;
                }
                if (!b) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = { x: p.x - b.x, y: p.y - b.y, id: e.pointerId };
              }}
              onPointerMove={(e) => {
                const p = point(e),
                  d = drag.current;
                if (interaction.move(e.pointerId, p)) {
                  e.currentTarget.style.cursor = "crosshair";
                  return;
                }
                e.currentTarget.style.cursor = d || hit(p) ? "move" : "default";
                if (d && d.id === e.pointerId) move({ x: p.x - d.x, y: p.y - d.y });
              }}
              onLostPointerCapture={() => {
                interaction.lost();
                drag.current = undefined;
              }}
              onContextMenu={(e) => {
                if (drawing) {
                  e.preventDefault();
                  interaction.cancel();
                  return;
                }
                legendMenu.context(e, !hit(point(e)));
              }}
            />
            {legendMenu.content}
            {ready && results && gates.length > 0 && (
              <OverlayGateTable rows={active} gates={gates} results={results} zh={zh} histogram={histogram} />
            )}
            {plotStats && ready && (
              <PlotStatistics guides={gates}
                state={plotStats}
                sample={sample}
                plot={plot}
                layers={tableLayers}
              />
            )}
          </div>
          <div className="overlay-layers" ref={layerPanel}>
            {adding && canAdd && (
              <OverlayPicker key={scope} zh={zh} name={addName} title={title} sampleLabel={sampleLabel} sources={sources}
                layers={layers} capacity={capacity} omitted={omitted}
                samples={sampleMode} changeMode={setSampleMode} cancel={closePicker} pending={setHasSelection}
                add={(ids, close) => {
                  const next = addLayers(layers, ids);
                  setLayers(next);
                  setLegend(true);
                  const done = close || next.length === maxOverlayLayers || next.length === sources.length;
                  if (done) setAdding(false);
                  selectLayer(ids[0], done);
                }}/>
            )}
            {layers.map((row, i) => {
              const source = sources.find((s) => s.id === row.id);
              if (!source)
                return (
                  <div key={row.id} className="overlay-missing">
                    <small role="alert">{zh ? "样本或父群不可用" : "Source unavailable"}</small>
                    <button onClick={() => setLayers(layers.filter((l) => l !== row))}>
                      {zh ? "移除" : "Remove"}
                    </button>
                  </div>
                );
              const label = title(source);
              const preview = resolve(source);
              const options = [source, ...available];
              const bySample = new Map<string, ProjectionChoice[]>();
              for (const option of options) {
                const group = bySample.get(option.sample.id);
                if (group) group.push(option);
                else bySample.set(option.sample.id, [option]);
              }
              const samples = [...bySample.values()].flatMap(group => {
                const target = group[0] === source ? source : matchedPopulation(group, source.gate);
                return target ? [target] : [];
              });
              const short = samples.map(c => compactSource(sampleLabel(c.sample), 12));
              const numbered = new Set(short).size !== short.length;
              const action = (name: string) => name + " · " + label;
              const toggle = action(row.visible ? (zh ? "隐藏" : "Hide") : zh ? "显示" : "Show");
              return (
                <div key={row.id} className="overlay-layer" data-visible={row.visible} title={label}
                  data-selected={row === activeLayer}
                  onClick={e => { if (e.currentTarget === e.target) selectLayer(row.id); }}>
                  <button type="button" className="overlay-index" aria-pressed={row === activeLayer}
                    aria-label={action((zh ? "编辑图层 " : "Edit layer ") + (i+1))}
                    title={zh ? "选择图层以设置样式" : "Select layer to edit style"}
                    onClick={() => selectLayer(row.id)}
                    onKeyDown={e => {
                      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.nativeEvent.isComposing) return;
                      const index = e.key === "ArrowDown" ? i+1 : e.key === "ArrowUp" ? i-1 :
                        e.key === "Home" ? 0 : e.key === "End" ? layers.length-1 : undefined;
                      if (index === undefined) return;
                      e.preventDefault();
                      e.stopPropagation();
                      if (layers[index]) selectLayer(layers[index].id, true);
                    }}>{i+1}</button>
                  <button
                    aria-label={toggle}
                    title={toggle}
                    disabled={row.visible && active.length === 1}
                    onClick={() => setLayers(current => switchOverlayLayer(current, row.id))}
                  >
                    {row.visible ? <Eye size={14} /> : <EyeOff size={14} />}
                  </button>
                  <input
                    type="color"
                    aria-label={action(zh ? "颜色" : "Color")}
                    value={row.color}
                    onChange={(e) => update(row.id, { color: e.target.value })}
                  />
                  <div className="overlay-source">
                    <select
                      aria-label={action(zh ? "样本" : "Sample")}
                      value={source.sample.id}
                      onChange={(e) => {
                        const target = samples.find(c => c.sample.id === e.target.value);
                        if (target) update(row.id, { id: target.id }, "sample");
                      }}
                    >
                      {samples.map(({sample: s}, index) => (
                        <option key={s.id} value={s.id} title={sampleLabel(s)}>
                          {numbered ? "#" + (workspace.samples.indexOf(s)+1) + " " : ""}{short[index]}
                          {source.gate!==null && samples[index].gate===null && (zh?" → 全部事件":" → All events")}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label={action(zh ? "父群" : "Parent")}
                      value={row.id}
                      onChange={(e) => update(row.id, { id: e.target.value }, "gate")}
                    >
                      {options
                        .filter((c) => c.sample.id === source.sample.id)
                        .map((c) => (
                          <option key={c.id} value={c.id}>
                            {parentLabel(c)}
                          </option>
                        ))}
                    </select>
                  </div>
                  <button
                    aria-label={action(zh ? "删除" : "Remove")}
                    disabled={layers.length === 1 || (row.visible && active.length === 1)}
                    onClick={() => removeLayer(i)}
                  >
                    <X size={13} />
                  </button>
                  {row === activeLayer && <>
                    <small
                      title={
                        preview
                          ? (histogram ? (zh ? "已分箱" : "Binned") : zh ? "预览点" : "Preview points") +
                            " " +
                            preview.count.toLocaleString(locale)
                          : undefined
                      }
                    >
                      {source.parentCount.toLocaleString(locale)} {zh ? "事件" : "events"}
                    </small>
                    <input
                      type="range"
                      aria-label={action(zh ? "不透明度" : "Opacity")}
                      value={row.opacity}
                      min={5}
                      max={100}
                      step={5}
                      onChange={(e) => update(row.id, { opacity: e.target.valueAsNumber })}
                    />
                    <output>{row.opacity}%</output>
                    <button
                      aria-label={action(zh ? "上移" : "Move up")}
                      disabled={!i}
                      onClick={() => swap(i, i - 1)}
                    >
                      <ArrowUp size={13} />
                    </button>
                    <button
                      aria-label={action(zh ? "下移" : "Move down")}
                      disabled={i === layers.length - 1}
                      onClick={() => swap(i, i + 1)}
                    >
                      <ArrowDown size={13} />
                    </button>
                    <div className="overlay-stroke">
                      {!histogram && (
                        <select
                          aria-label={action(zh ? "点形" : "Point shape")}
                          value={row.marker ?? "square"}
                          onChange={(e) => update(row.id, { marker: e.target.value as OverlayLayer["marker"] })}
                        >
                          <option value="square">{zh ? "方形" : "Square"}</option>
                          <option value="circle">{zh ? "圆形" : "Circle"}</option>
                          <option value="cross">{zh ? "十字" : "Cross"}</option>
                        </select>
                      )}
                      <label>
                        {histogram ? (zh ? "线宽" : "Line weight") : zh ? "点径" : "Size"}
                        <select
                          aria-label={action(
                            histogram ? (zh ? "线宽" : "Line weight") : zh ? "点径" : "Point size",
                          )}
                          value={row.weight ?? (histogram ? 1.45 : 1.7)}
                          onChange={(e) => update(row.id, { weight: Number(e.target.value) })}
                        >
                          {[1, histogram ? 1.45 : 1.7, 2.5, 4].map((weight) => (
                            <option key={weight} value={weight}>
                              {weight} px
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  </>}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  </>);
}

export function OverlayDialog({close,...props}:Props&{close:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  const zh=useI18n().locale==="zh-CN";
  useLayoutEffect(()=>{
    const d=dialog.current!;
    d.showModal();
    return ()=>d.close();
  },[]);
  return createPortal(<dialog className="ff-report workspace-overlay-dialog" aria-label={zh?"编辑叠加图":"Edit overlays"}
    ref={dialog} onCancel={close}>
    <OverlayPlot {...props} overlays closeDialog={close}/>
  </dialog>,document.body);
}
