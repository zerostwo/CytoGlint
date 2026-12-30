import { createContext, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { createPortal } from "react-dom";
import {
  Circle,
  ExternalLink,
  Grid2X2,
  Hand,
  Maximize2,
  Minimize2,
  Minus,
  MousePointer2,
  Pencil,
  Redo2,
  RotateCcw,
  Square,
  Triangle,
  Undo2,
  ZoomIn,
  ZoomOut,
  Columns2,
} from "lucide-react";
import Plot, { type DrawingTool } from "./Plot";
import type { AxisActions } from "./PlotAxes";
import { plotChannelLabel } from "./axis-channel";
import { isGeometricGate, type PlotState, type PlotView, type Sample, type Workspace } from "./types";
import { useDisplayChannels } from "./AliasContext";
import { postGainFactor } from "./gain-indicator";
import { fullRange, rangeShortcut, zoomBounds, type ViewTool } from "./range-actions";
import { dependentGates } from "./population-table";
import { populationChoices } from "./plot-populations";
import { useI18n } from "./i18n";
import * as bridge from "./bridge";
import ReportContext, { type ReportPoint } from "./ReportContext";
import "./styles/PaperPlot.css";

type Action = () => Promise<Workspace>;
type Source = Pick<ComponentProps<typeof Plot>, "format" | "gateStyles" | "eventColors" | "titleText"> & {
  sampleId: string;
  plotId: string;
  sample: Sample;
  plot: PlotState;
  view: PlotView;
};
export type PaperPosition = { sampleId: string; plotId: string; anchor: HTMLElement };
type Tools = {
  workspace: Workspace;
  busy: boolean;
  run: (action: Action) => Promise<boolean>;
  activated: (w: Workspace) => void;
  createdGates?: (w: Workspace) => Workspace;
  changeAxes: (sample: Sample, plot: PlotState, commit: (apply: Action) => void) => AxisActions["apply"];
  resolve: (sampleId: string, plotId: string) => Source | undefined;
  refresh: () => void;
};
export const PaperPlotContext = createContext<Tools | null>(null);

type Props = { position: PaperPosition; tools: Tools; editSource: () => boolean; close: () => void };
type Tool = DrawingTool | ViewTool;
type Step = "undo" | "redo";
type Section = "tools" | "gating" | "kind" | "interval";
type Menu = ReportPoint & { section: Section; trigger?: HTMLButtonElement };
type Groups = ComponentProps<typeof ReportContext>["groups"];
const kinds = ["scatter", "density", "contour", "histogram"] as const;
const gateKeys = {
  rectangle: "R", ellipse: "E", polygon: "P", freehand: "J", quadrant: "Q", range: "H", "bi-range": "B",
};
const shortcuts: Partial<Record<Tool, string>> = { ...gateKeys, in: "+", out: "-", pan: "M" };
type EditOptions = { step?: Step; draw?: boolean; preflight?: () => Promise<string | undefined> };
const editingKey = (s: Sample) => JSON.stringify([s.plots, s.gates]);

// Keep the document mounted while editing. The active canvas sits on the paper
// but outside CSS zoom: axis gestures, pointer coordinates and menus use CSS px.
export default function PaperPlot(props: Props) {
  const {
    tools,
    position: { sampleId, plotId, anchor },
    close,
  } = props;
  const { locale } = useI18n();
  const zh = locale === "zh-CN";
  const dialog = useRef<HTMLDialogElement>(null);
  const [enlarged, enlarge] = useState(false);
  const source = tools.resolve(sampleId, plotId);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useLayoutEffect(() => {
    const node = dialog.current!;
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const w = window.innerWidth,
        h = window.innerHeight;
      const length = Math.min(
        w - 16,
        h - 144,
        enlarged ? 900 : Math.max(322, Math.min(rect.width, rect.height)),
      );
      const width = Math.min(w - 16, Math.max(length, 354));
      const left = enlarged ? (w - width) / 2 : rect.left + (rect.width - width) / 2;
      const top = enlarged ? (h - length - 64) / 2 : rect.top + (rect.height - length) / 2 - 60;
      node.style.width = width + "px";
      node.style.setProperty("--paper-side", Math.max(150, length) + "px");
      node.style.left = Math.max(8, Math.min(left, w - width - 8)) + "px";
      node.style.top = Math.max(8, Math.min(top, h - node.offsetHeight - 8)) + "px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(node);
    observer.observe(anchor);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [anchor, enlarged]);
  const done = () => {
    if (!tools.busy) close();
  };
  const title = zh ? "在报告内编辑图" : "Edit plot in report";
  return createPortal(
    <dialog
      className="paper-plot-editor"
      aria-label={title}
      ref={dialog}
      data-owner={sampleId}
      data-plot={plotId}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        done();
      }}
    >
      {source ? (
        <LivePlot
          {...props}
          source={source}
          dialog={() => dialog.current}
          enlarged={enlarged}
          toggle={() => enlarge(!enlarged)}
        />
      ) : (
        <div role="status">
          {tools.busy ? (zh ? "正在更新…" : "Updating…") : zh ? "原图不可用" : "Source plot unavailable"}
          <button onClick={done} disabled={tools.busy}>
            {zh ? "关闭" : "Close"}
          </button>
        </div>
      )}
    </dialog>,
    document.body,
  );
}

function LivePlot({
  tools,
  source,
  close,
  editSource,
  dialog,
  enlarged,
  toggle,
}: Props & {
  source: Source;
  dialog: () => HTMLDialogElement | null;
  enlarged: boolean;
  toggle: () => void;
}) {
  const { sample, plot, view, format, gateStyles, eventColors, titleText } = source;
  const { locale, t } = useI18n();
  const zh = locale === "zh-CN",
    l = (en: string, cn: string) => (zh ? cn : en);
  const channels = useDisplayChannels(sample);
  const title = (axis: "x" | "y") => {
    const i = plot.settings[axis];
    return plotChannelLabel(channels, i, postGainFactor(sample, i));
  };
  const [{ mode, repeat }, setTool] = useState<{ mode: Tool; repeat: boolean }>({ mode: "select", repeat: false });
  const [problem, warn] = useState("");
  const finishPolygon = l("Finish the polygon or press Esc to cancel it.", "请先完成多边形或按 Esc 取消。");
  const polygonDraft = useRef(false);
  const canvasArea = useRef<HTMLDivElement>(null);
  const choose = (mode: Tool, repeat = false) => {
    if (mode !== "polygon") {
      polygonDraft.current = false;
      if (problem === finishPolygon) warn("");
    }
    setTool({ mode, repeat });
  };
  const [selected, select] = useState(plot.selected_gate_id);
  const [menu, open] = useState<Menu>();
  const [pending, wait] = useState(false);
  const running = useRef(false);
  // Block input between a successful engine write and React installing that workspace.
  const submitted = useRef(false);
  useLayoutEffect(() => { submitted.current = false; }, [tools.workspace]);
  const pressed = useRef(false);
  const busy = tools.busy || pending;
  const history = tools.workspace.edit_history;
  // Engine history is global. Only allow traversing successful changes from
  // this editor, never the previous user's edit, or a no-op on the same axes.
  const [changes, record] = useState({ undo: 0, redo: 0, key: "" });
  const signature = useMemo(() => editingKey(sample), [sample]);
  const possible = (step: Step) =>
    !!changes[step] &&
    !!history?.[`can_${step}`] &&
    history[`${step}_sample_id`] === sample.id &&
    tools.workspace.active_id === sample.id &&
    tools.workspace.active_plot_id === plot.id &&
    changes.key === signature;
  async function execute(action: Action, { step, draw, preflight }: EditOptions = {}) {
    if (busy || running.current || submitted.current || !dialog()?.open || (step && !possible(step))) return false;
    running.current = true;
    wait(true);
    warn("");
    open(undefined);
    let detail = "";
    try {
      const ok = await tools.run(async () => {
        let previous = tools.workspace;
        try {
          if (preflight) {
            detail = (await preflight()) ?? "";
            if (detail) return previous;
          }
          if (previous.active_id !== sample.id || previous.active_plot_id !== plot.id)
            previous = await bridge.activatePlot(plot.id);
          const before = previous.samples.find((s) => s.id === sample.id);
          if (previous.active_id !== sample.id || previous.active_plot_id !== plot.id ||
              !before || editingKey(before) !== signature)
            throw Error(l("The source plot changed.", "原图已变化。"));
          const next = await action();
          const owner = next.samples.find((s) => s.id === sample.id);
          if (owner) {
            const key = editingKey(owner);
            if (key !== signature) {
              submitted.current = true;
              record((old) =>
                step === "undo"
                  ? { undo: old.undo - 1, redo: old.redo + 1, key }
                  : step === "redo"
                    ? { undo: old.undo + 1, redo: old.redo - 1, key }
                    : { undo: old.undo + 1, redo: 0, key },
              );
            }
            select(owner.plots.find((p) => p.id === plot.id)?.selected_gate_id ?? null);
          }
          return next;
        } catch (e) {
          // Activation can succeed even when the subsequent mutation fails.
          if (previous !== tools.workspace) tools.activated(previous);
          detail = e instanceof Error ? e.message : String(e);
          throw e;
        }
      });
      if (!ok || detail) warn(detail || l("Plot edit unavailable.", "暂时无法编辑。"));
      else if (!draw || !repeat) choose("select");
      return ok && !detail;
    } finally {
      running.current = false;
      wait(false);
    }
  }
  const travel = (step: Step) => void execute(step === "undo" ? bridge.undoEdit : bridge.redoEdit, { step });
  const apply = tools.changeAxes(sample, plot, (action) => void execute(action));
  const hist = plot.kind === "histogram";
  const drawTools: { id: Tool; label: string; Icon: typeof Square }[] = [
    { id: "select", label: t("app.select"), Icon: MousePointer2 },
    ...(!hist
      ? [
          { id: "rectangle" as const, label: t("app.rectangle"), Icon: Square },
          { id: "polygon" as const, label: t("app.polygon"), Icon: Triangle },
          { id: "ellipse" as const, label: t("app.ellipse"), Icon: Circle },
          { id: "freehand" as const, label: l("Freehand", "手绘门"), Icon: Pencil },
          { id: "quadrant" as const, label: l("Quadrant gate", "象限门"), Icon: Grid2X2 },
        ]
      : []),
    { id: "range", label: t("plots.range"), Icon: Minus },
    { id: "bi-range", label: l("Bi-range gate", "双区间门"), Icon: Columns2 },
    { id: "pan", label: l("Pan", "平移"), Icon: Hand },
    { id: "in", label: l("Zoom in", "放大"), Icon: ZoomIn },
    { id: "out", label: l("Zoom out", "缩小"), Icon: ZoomOut },
  ];
  const auto = l("Auto range", "自动范围");
  const restore = () => apply(plot.settings, { x: null, y: null });
  const move = (tool: Tool) => choose(mode === tool ? "select" : tool);
  const pan = mode === "pan",
    zoom = mode === "in" || mode === "out" ? mode : undefined;
  const gate = sample.gates.find((g) => g.id === selected);
  const limits = fullRange(sample, plot);
  const full = () => limits && apply(plot.settings, limits);
  const gating = l("Gating", "指定群体");
  const population = sample.gates.find((g) => g.id === plot.population_gate_id);
  const count = (n: number | null | undefined) => n?.toLocaleString(locale) ?? "—";
  const current = (population?.name ?? t("app.allEvents")) + " · " + count(population ? population.count : sample.events);
  const kindName = (kind: PlotState["kind"]) => {
    switch (kind) {
      case "scatter": return t("plots.kind.scatter");
      case "density": return t("plots.kind.density");
      case "contour": return t("plots.kind.contour");
      case "histogram": return t("plots.kind.histogram");
      case "spectrum": return t("plots.kind.spectrum");
    }
  };
  const currentKind = kindName(plot.kind);

  function context(x: number, y: number, section: Section = "tools", trigger?: HTMLButtonElement) {
    if (busy || running.current || submitted.current) return;
    open({ left: x, top: y, x, y, section, trigger });
  }
  function shortcut(section: Section, trigger: HTMLButtonElement) {
    if (menu?.trigger === trigger) return open(undefined);
    const { left, bottom } = trigger.getBoundingClientRect();
    context(left, bottom, section, trigger);
  }
  function changeKind(kind: (typeof kinds)[number]) {
    if (kind === plot.kind || (plot.allowed_kinds && !plot.allowed_kinds.includes(kind))) return;
    // Preflight under the workspace lock, before even activating the source.
    // Only the worksheet's impact dialog may authorize removal of incompatible gates.
    void execute(() => bridge.setPlot(plot.id, { kind }), { preflight: async () => {
      const impact = await bridge.plotKindImpact(plot.id, kind);
      if (impact.sample_id !== sample.id || impact.plot_id !== plot.id ||
          impact.from_kind !== plot.kind || impact.to_kind !== kind)
        return l("The source plot changed.", "原图已变化。");
      if (impact.requires_confirmation || impact.dependent_plot_ids.length)
        return l("This would remove gates. Use Edit source plot to review the impact.",
          "转换会删除门。请在「编辑原图」中核对影响。");
    } });
  }
  const sourceLabel = l("Edit source plot", "编辑原图");
  const axisDraft = () => dialog()?.querySelector(".plot-axis-menu .axis-apply:enabled, .plot-axis-menu .axis-limit-error");
  const finishAxis = l("Apply or cancel the axis changes first.", "请先应用或取消坐标轴修改。");
  // The axis popover normally dismisses on an outside pointerdown. Keep an
  // unsubmitted bounds edit intact if this particular command was requested.
  useLayoutEffect(() => {
    const hold = (e: PointerEvent) => {
      const button = (e.target as Element)?.closest?.("button.paper-source");
      if (!button || !dialog()?.contains(button) || !axisDraft()) {
        if (problem === finishAxis) warn("");
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      warn(finishAxis);
    };
    window.addEventListener("pointerdown", hold, true);
    return () => window.removeEventListener("pointerdown", hold, true);
  }, [finishAxis, problem]);
  function openSource() {
    if (busy || running.current || submitted.current || !dialog()?.open) return;
    if (axisDraft()) return warn(finishAxis);
    if (polygonDraft.current) return warn(finishPolygon);
    if (!editSource()) warn(l("The source plot changed.", "原图已变化。"));
  }
  function entries(point: Menu): Groups {
    const back = [{ name: l("‹ Back", "‹ 返回"), action: () => open({ ...point, section: "tools" }) }];
    const option = (name: string, checked: boolean, action: () => void, disabled = false, id?: string) => ({
      name, checked, initial: checked, disabled, id,
      action: () => {
        open(undefined);
        if (!checked && !disabled) action();
      },
    });
    function options(section: Exclude<Section, "tools">) {
      if (section === "gating") {
        const ungated = l("Ungated", "不设门");
        const choices = populationChoices(sample.gates, dependentGates(sample.gates, plot.id),
          sample.events, t("app.allEvents"), ungated, "");
        return choices.map(({ id, detail, reason, count: n }) => {
          const why = reason === "cycle" ? l("Depends on this plot", "依赖本图")
            : reason ? l("Unavailable", "不可用") : "";
          const label = id ? detail : detail + " (" + ungated + ")";
          return option(label + " · " + (why || count(n)), plot.population_gate_id === id,
            () => void execute(() => bridge.setPlotPopulation(plot.id, id)), !!reason, id ?? "");
        });
      }
      if (section === "kind")
        return kinds.map(kind => option(kindName(kind), plot.kind === kind,
          () => changeKind(kind), !!plot.allowed_kinds && !plot.allowed_kinds.includes(kind)));
      return ([10, 5, 2] as const).map(value => option(value + "%", (plot.contour_percent ?? 10) === value,
          () => void execute(() => bridge.setPlot(plot.id, { contour_percent: value }))));
    }
    if (point.section !== "tools") return [back, options(point.section)];
    return [
      [
        { name: gating, submenu: () => options("gating") },
        { name: t("plots.kind"), submenu: () => options("kind") },
        { name: sourceLabel, action: openSource },
      ],
      ...(plot.kind === "contour" ? [[
        { name: t("plots.contourPercent"), submenu: () => options("interval") },
        { name: t("plots.showOutliers"), checked: plot.show_outliers ?? true,
          action: () => void execute(() => bridge.setPlot(plot.id, { show_outliers: !(plot.show_outliers ?? true) })) },
      ]] : []),
      drawTools.map(({ id, label }) => ({ name: label, action: () => choose(id) })),
      [
        { name: auto, action: restore },
        { name: l("Full range", "全范围"), disabled: !limits, action: full },
        { name: l("Zoom in at center", "中心放大"),
          action: () => apply(plot.settings, undefined, undefined, zoomBounds(view.data, 0.5)) },
        { name: l("Zoom out at center", "中心缩小"),
          action: () => apply(plot.settings, undefined, undefined, zoomBounds(view.data, 2)) },
      ],
      [
        { name: undo, disabled: !possible("undo"), action: () => travel("undo") },
        { name: redo, disabled: !possible("redo"), action: () => travel("redo") },
      ],
    ];
  }
  // The canvas is not focusable. Native modal dialogs can send keys to
  // document.body after a pointer interaction or disabling a toolbar button.
  useLayoutEffect(() => {
    document.addEventListener("keydown", keys);
    return () => document.removeEventListener("keydown", keys);
  });
  function keys(e: KeyboardEvent) {
    if (
      !dialog()?.open ||
      e.defaultPrevented ||
      e.isComposing ||
      (e.target as Element)?.closest?.(".plot-axis-menu,input,textarea,select,[contenteditable=true]")
    )
      return;
    if (!e.altKey && !e.ctrlKey && !e.metaKey &&
        (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) {
      e.preventDefault();
      if (menu || e.repeat || pressed.current) return;
      const box = canvasArea.current?.getBoundingClientRect();
      if (box) context(box.left + 8, box.top + 8);
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (menu) open(undefined);
      else if (mode !== "select" || pressed.current) choose("select");
      else if (!busy && !running.current) close();
    } else if (e.ctrlKey || e.metaKey) {
      const command = rangeShortcut(e);
      const gateKey = e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey
        ? Object.entries(gateKeys).find(([, key]) => "Key" + key === e.code)?.[0] : undefined;
      if (command || gateKey) {
        e.preventDefault();
        if (busy || running.current || submitted.current || e.repeat || pressed.current) return;
        open(undefined);
        // A 2D drawing command on a histogram must not reload the browser (Ctrl+R).
        const draw = drawTools.find(({ id }) => id === gateKey);
        if (draw) choose(draw.id);
        else if (command === "auto") restore();
        else if (command === "full") full();
        else if (command === "in" || command === "out" || command === "pan") move(command);
      } else if (e.code === "KeyZ" || e.code === "KeyY") {
        e.preventDefault();
        travel(e.shiftKey || e.code === "KeyY" ? "redo" : "undo");
      } else if (e.code === "KeyP") e.preventDefault();
    }
  }
  const undo = l("Undo plot edit", "撤销改图"),
    redo = l("Redo plot edit", "重做改图");
  const expand = enlarged ? l("Return to page size", "恢复页内尺寸") : l("Enlarge editor", "放大编辑区");
  const info = l("Edits update the source plot", "修改同步到原图");
  const identity = sample.id + " / " + plot.id;
  const caption = identity + " · " + sample.name + " · " + plot.name;
  return (
    <div
      aria-busy={busy}
      data-menu={menu?.section}
      data-kind={plot.kind}
      className="paper-live"
      onKeyDownCapture={() => {
        if (problem === finishAxis) warn("");
      }}
      onPointerDownCapture={() => {
        pressed.current = true;
      }}
      onPointerUpCapture={() => {
        pressed.current = false;
      }}
      onPointerCancelCapture={() => {
        pressed.current = false;
      }}
    >
      <header>
        <span className="paper-identity" title={caption}>{identity}</span>
        <strong title={caption}
          onContextMenu={e => { e.preventDefault(); context(e.clientX, e.clientY, "gating"); }}>
          {sample.name} · {plot.name}
        </strong>
        <button
          type="button"
          aria-label={undo}
          title={undo}
          disabled={busy || !possible("undo")}
          onClick={() => travel("undo")}
        >
          <Undo2 />
        </button>
        <button
          type="button"
          aria-label={redo}
          title={redo}
          disabled={busy || !possible("redo")}
          onClick={() => travel("redo")}
        >
          <Redo2 />
        </button>
        <button type="button" className="paper-source" aria-label={sourceLabel} title={sourceLabel + " · " + caption}
          onClick={openSource} disabled={busy}>
          <ExternalLink aria-hidden />
        </button>
        <button type="button" aria-label={expand} title={expand} disabled={busy} onClick={toggle}>
          {enlarged ? <Minimize2 /> : <Maximize2 />}
        </button>
        <button
          type="button"
          className="paper-done"
          onClick={() => !running.current && close()}
          disabled={busy}
        >
          {l("Done", "完成")}
        </button>
      </header>
      <div role="toolbar" aria-label={l("Plot tools", "图工具")}>
        {drawTools.map(({ id, label, Icon }) => (
          <button
            type="button"
            key={id}
            data-tool={id}
            aria-label={label}
            data-repeat={repeat && id === mode}
            title={label + (shortcuts[id] ? " · Ctrl+" + shortcuts[id] : "") +
              (id in gateKeys ? l(" · Double-click to repeat", " · 双击连续画门") : "")}
            onDoubleClick={() => { if (id in gateKeys) choose(id, true); }}
            disabled={busy}
            aria-pressed={id === mode}
            onClick={() => move(id)}
          >
            <Icon />
          </button>
        ))}
        <button type="button" aria-label={auto} title={auto + " · Ctrl+A"} disabled={busy} onClick={restore}>
          <RotateCcw />
        </button>
      </div>
      <div className="paper-settings">
        <button type="button" aria-label={gating} title={gating + " · " + current}
          aria-haspopup="menu" aria-expanded={menu?.section === "gating"} disabled={busy}
          onClick={e => shortcut("gating", e.currentTarget)}>
          <span>{current}</span> ▾
        </button>
        <button type="button" aria-label={t("plots.kind")} title={t("plots.kind") + " · " + currentKind}
          aria-haspopup="menu" aria-expanded={menu?.section === "kind"} disabled={busy}
          onClick={e => shortcut("kind", e.currentTarget)}>
          <span>{currentKind}</span> ▾
        </button>
      </div>
      <div
        className="paper-live-view"
        role="group"
        ref={canvasArea}
        tabIndex={0}
        aria-label={caption}
        aria-keyshortcuts="Shift+F10"
        aria-haspopup="menu"
        onClickCapture={e => {
          if (mode === "polygon" && !busy && e.target instanceof HTMLCanvasElement &&
              e.button === 0 && e.detail === 1) polygonDraft.current = true;
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          context(e.clientX, e.clientY);
        }}
      >
        <Plot
          data={view.data}
          settings={plot.settings}
          gates={view.gates.filter(isGeometricGate)}
          selected={selected}
          tool={mode === "pan" || mode === "in" || mode === "out" ? "select" : mode}
          density={plot.kind === "density"}
          showOutliers={plot.show_outliers ?? true}
          titleText={titleText}
          format={format}
          gateStyles={gateStyles}
          eventColors={eventColors}
          disabled={busy}
          xLabel={title("x")}
          yLabel={hist ? t("plots.eventCount") : title("y")}
          axes={{
            sample,
            plot,
            busy,
            compact: true,
            pan,
            zoomTool: zoom,
            onExitTool: () => choose("select"),
            apply,
            popupRoot: dialog,
          }}
          onSelect={select}
          onGateContext={(id, pt) => { select(id); context(pt.x, pt.y); }}
          onTitleContext={pt => context(pt.x, pt.y, "gating")}
          onGateMove={(id, shape) => execute(() => bridge.setGate(id, { shape }))}
          onPartition={(kind, pt) => void execute(() => bridge.addPartition(plot.id, kind, pt).then(tools.createdGates), { draw: true })}
          onDraw={(shape) => {
            polygonDraft.current = false;
            let n = sample.gates.length + 1;
            while (sample.gates.some((g) => g.name === "P" + n)) n++;
            void execute(() =>
              bridge.addGate({
                plot_id: plot.id,
                parent_id: plot.population_gate_id,
                name: "P" + n,
                shape,
              }).then(tools.createdGates),
              { draw: true },
            );
          }}
        />
      </div>
      <footer role="status">
        <span>{busy ? l("Updating…", "正在更新…") : repeat ? l("Repeat gates · Esc to exit", "连续画门 · Esc 退出") : info}</span>
        {gate && (
          <strong>
            {gate.name} · {gate.count?.toLocaleString(locale) ?? "—"}
          </strong>
        )}
      </footer>
      {problem && <div role="alert">{problem}</div>}
      {menu && (
        <ReportContext
          key={menu.section}
          viewport
          point={menu}
          trigger={menu.trigger}
          close={() => {
            open(undefined);
            (menu.trigger ?? canvasArea.current)?.focus({ preventScroll: true });
          }}
          back={menu.section === "tools" ? undefined : () => open({ ...menu, section: "tools" })}
          groups={entries(menu)}
        />
      )}
    </div>
  );
}
