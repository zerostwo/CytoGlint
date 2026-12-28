import { askConfirmation } from "./ask-confirmation";
import { gainStar, gainTitle } from "./gain-indicator";
import { analysisOptions } from "./analysis-options";
import { requestOptions, extraRank } from "./batch-extras";
import BatchPercentile from "./BatchPercentile";
import { isFitMode, type BatchFit } from "./batch-fits";
import { heatFitSeries, heatFitHint } from "./heat-fits";
import { fitMetricDigits, fitMetricLabel } from "./batch-fit-metrics";
import BatchFormulaEditor from "./BatchFormulaEditor";
import { formulaTitle } from "./batch-formula";
import BatchSettingsFile from "./BatchSettingsFile";
import { useStatisticsRequest, type StatisticsRequest } from "./BatchStatistics";
import { parameterNames, channelMetrics, needsChannel } from "./batch-statistics";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import {
  ChevronDown,
  Clipboard,
  Copy,
  Download,
  ImageDown,
  ListFilter,
  Maximize2,
  CopyPlus,
  Shapes,
  SlidersHorizontal,
} from "lucide-react";
import {
  delimited,
  gateNames,
  parameterName,
  plateNames,
  type BatchSource,
  type Label,
  type Metric,
} from "./batch-data";
import {
  heatCells,
  heatInputs,
  defaults,
  heatSeries,
  heatModeChange,
  heatSwatch,
  mapPlate,
  palettes,
  type HeatOptions,
  type HeatTubes,
} from "./heat-map";
import {
  droppedHeatGate,
  heatCountChange,
  heatGateMime,
  heatGateTypes,
  heatDefault,
  heatOutsideLayout,
  heatFilePrefix,
  heatRows,
} from "./batch-heat";
import { dimensions, plateTypes, typeLabel, type PlateType } from "./plate-view";
import { useHeatGateTarget } from "./gate-drop";
import type { HeatSettings } from "./batch-settings";
import { heatCaptionLines, heatDisplayDigits, heatLimitPrecision, heatSampleLabels, heatThresholdPrecision, heatValue } from "./heat-plate";
import HeatPlate, { heatControl, heatPlateSize } from "./HeatPlate";
import HeatScale from "./HeatScale";
import type { HeatPlateChoice, heatAssignments } from "./heat-assignments";
import { defaultFormat, readFormat } from "./plot-format";
import "./styles/BatchHeatMap.css";
import NumberField from "./NumberField";
import "./styles/BatchAnalysis.css";

import { downloadBatchFile, saveBatchFile } from "./batch-file-output";
import { heatPicture, heatFormats, heatExtension, type HeatFormat } from "./heat-output";
import { heatStatisticsText, heatStep } from "./heat-interaction";
import HeatMapMenu, { type HeatAction } from "./HeatMapMenu";

interface Props {
  start?: HeatSettings;
  name: string;
  blocked?: boolean;
  activate: () => void;
  duplicate: (settings: HeatSettings) => void;
  onShowFits?: () => void;
  source: BatchSource;
  assignments: ReturnType<typeof heatAssignments>;
  plots?: ReadonlyMap<BatchFit, string>;
  request?: StatisticsRequest;
  l: Label;
  experimentName?: string;
  initialPlate?: string;
  initialMetric?: Metric;
  initialGate?: string;
}

export default function BatchHeatMap({
  start,
  name: exportName,
  activate,
  duplicate,
  blocked,
  onShowFits,
  source,
  assignments,
  plots,
  request,
  l,
  experimentName,
  initialPlate,
  initialMetric,
  initialGate,
}: Props) {
  const { samples } = source;
  const plates = plateNames(samples);
  const [chosen, setPlate] = useState(start?.plate ?? initialPlate ?? "");
  const plate = plates.includes(chosen) ? chosen : (plates[0] ?? "");
  const [perPlate, setPerPlate] = useState(() =>
    new Map<string, HeatPlateChoice>(
      start ? [[start.plate, assignments.remember(start.plate, start.layout, start.tubes ?? [])]] : [],
    ),
  );
  const { layout, tubes, moved } = assignments.resolve(plate, perPlate.get(plate)) ?? {
    layout: heatDefault(samples, plate),
    tubes: [] as HeatTubes,
    moved: [],
  };
  const remember = (key: string, layout: PlateType, tubes: HeatTubes) => {
    const choice = assignments.remember(key, layout, tubes);
    setPerPlate((prev) => new Map(prev).set(key, choice));
  };
  const [focus, focusWell] = useState("");
  const [imageType, setImageType] = useState<HeatFormat>("png");
  const filename = heatFilePrefix(source, exportName, plate, experimentName);
  const [stats, setStats] = useState<HeatOptions[]>(
    start?.stats ?? [{ ...defaults, metric: initialMetric ?? "events", gate: initialGate ?? "" }],
  );
  const [index, setIndex] = useState(start?.index ?? 0);
  const [splitWells, setSplitWells] = useState(start ? !!start.splitWells : true);
  const [before, checkpoint] = useState<Pick<HeatSettings, "stats" | "index">>();
  const [values, showValues] = useState(start?.values ?? false);
  const [labels, showLabels] = useState(start?.labels ?? false);
  const [status, setStatus] = useState("");
  const [editing, edit] = useState(false);
  const [dragGates, listGates] = useState(false);
  const [saving, setSaving] = useState(false);
  const [actual, setActual] = useState(start?.actual ?? false);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    panel?: number;
    well?: string;
    copyTrigger?: HTMLButtonElement;
  }>();
  const [dropTarget, setDropTarget] = useState<number>();
  const surface = useRef<HTMLElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const layoutField = useRef<HTMLSelectElement>(null);
  const returnLegend = useRef<number | undefined>(undefined);
  const returnTo = useRef<HTMLElement | SVGElement | null>(null);
  const closeMenu = useCallback(() => {
    const origin = returnTo.current;
    // Restoring focus fires the document-level focusin dismissal synchronously.
    if (!origin) return;
    returnTo.current = null;
    setMenu(undefined);
    (origin?.isConnected ? origin : surface.current)?.focus({ preventScroll: true });
  }, []);
  const svg = useRef<SVGSVGElement>(null);
  const [draft, setDraft] = useState<string>();
  const live = useRef({ stats, index, plate, perPlate, source, blocked });
  useLayoutEffect(() => { live.current = { stats, index, plate, perPlate, source, blocked }; }, [stats, index, plate, perPlate, source, blocked]);
  const current = () => surface.current?.isConnected && live.current.stats === stats &&
    live.current.index === index && live.current.plate === plate && live.current.perPlate === perPlate && !live.current.blocked && live.current.source === source;
  const zh = l("en", "zh") === "zh";
  const required = stats.flatMap((c) => [
    ...(needsChannel(c.metric) ? [c.metric] : []),
    ...(c.fields ?? []).map((f) => f.metric),
  ]);
  const pending = useStatisticsRequest(request, required);
  const copyAttempt = useRef<AbortController | undefined>(undefined);
  const [manual, showManual] = useState<{ text: string; origin: HTMLElement | SVGElement }>();
  useLayoutEffect(() => {
    showManual(undefined);
    return () => copyAttempt.current?.abort();
  }, [source, plate, perPlate, stats, index, focus, splitWells, labels, values, draft, pending, blocked]);
  const decimals = analysisOptions().decimals;
  useHeatGateTarget(surface, source, index, stats.length, (gate, append, target) => {
    activate();
    if (gate) setCount(gate, append, target);
    else setStatus(l("This gate is unavailable in the current data.", "当前数据中找不到唯一匹配的门。"));
  });
  if (!plate)
    return (
      <p className="bt-note">
        {l(
          "No mapped wells. Assign a plate and well in Plate Manager.",
          "没有已映射的孔位。请在孔板管理中指定孔板和孔位。",
        )}
      </p>
    );
  const cfg = stats[index] ?? defaults;
  const update = (patch: Partial<HeatOptions>, target = index) => {
    setStats(stats.map((v, i) => (i === target ? { ...v, ...patch } : v)));
    setStatus("");
  };
  const grid = mapPlate(samples, plate, dimensions(layout), tubes);
  const shared = grid.wells.filter((w) => w.samples.length > 1);
  const targeted = shared.find((w) => w.id === focus) ?? shared[0];
  const currentTubes = tubes.filter(([id]) => shared.some((w) => w.id === id));
  const ambiguous = shared.some((w) => !w.selected);
  const settings: HeatSettings = {
    type: "heat",
    plate,
    stats,
    layout,
    index,
    labels,
    values,
    actual,
    tubes: currentTubes,
    splitWells,
  };
  const gates = gateNames(samples);
  const hitPanel = (target: EventTarget) => {
    const hit =
      target instanceof Element ? target.closest("[data-heat-panel]")?.getAttribute("data-heat-panel") : null;
    return hit != null && stats[Number(hit)] ? Number(hit) : undefined;
  };
  const openHeatMenu = (target: EventTarget, x: number, y: number) => {
    const cell = target instanceof Element ? target.closest("[data-heat-cell], [data-well]") : null;
    const well = cell?.getAttribute("data-heat-cell") ?? cell?.getAttribute("data-well") ?? undefined;
    returnTo.current = (target instanceof SVGElement
      ? target.closest<SVGElement>("[data-well], [data-heat-legend]")
      : null) ?? surface.current;
    setMenu({ x, y, panel: hitPanel(target) ?? (indices.length === 1 ? indices[0] : undefined), well });
  };
  const openCopy = (trigger: HTMLButtonElement) => {
    const rect = trigger.getBoundingClientRect();
    returnTo.current = trigger;
    setMenu({ x: rect.left, y: rect.bottom, copyTrigger: trigger });
  };
  const panelAt = (target: EventTarget) => hitPanel(target) ?? index;
  const focusEditor = () => {
    requestAnimationFrame(() => {
      const panel = editor.current;
      if (!panel || panel.closest("[hidden]")) return;
      panel.scrollIntoView({ block: "nearest" });
      panel.querySelector<HTMLElement>("select:enabled,button:enabled")?.focus({ preventScroll: true });
    });
  };
  const finishEditing = (cancel: boolean) => {
    if (cancel && before) {
      setStats(before.stats);
      setIndex(before.index);
      setDraft(undefined);
      edit(false);
      setStatus("");
    }
    checkpoint(undefined);
    const legend = returnLegend.current;
    returnLegend.current = undefined;
    requestAnimationFrame(() => {
      const target = legend === undefined ? null : svg.current?.querySelector<SVGElement>(
        '[data-heat-legend="' + legend + '"][role="button"]',
      );
      (target ?? editButton.current)?.focus();
    });
  };
  const selectStat = (i: number) => {
    // Never discard an unfinished percentile or formula by clicking a well.
    if (editing || draft !== undefined) return;
    if (!before) checkpoint({ stats, index });
    setIndex(i);
    setStatus("");
    returnLegend.current = i;
    focusEditor();
  };
  const setCount = async (gate: string, append: boolean, target = index) => {
    if (!gates.includes(gate)) return;
    const result = heatCountChange(stats, target, gate, append);
    if (!result) {
      setStatus(l("Four statistics maximum.", "最多显示四个指标。"));
      return;
    }
    if (
      !append &&
      (stats[target]?.fit || stats[target]?.formula) &&
      (!await askConfirmation(
        l("Replace this fit or formula with gate count?", "将此拟合或公式替换为门内事件数？"),
        { zh, owner: surface.current, title: l("Replace statistic", "替换指标"), action: l("Replace", "替换"), danger: true },
      ) || !current())
    )
      return;
    setStats(result.stats);
    setIndex(result.index);
    edit(false);
    setDraft(undefined);
    setStatus("");
  };
  const channels = parameterNames(source);
  const chooseMetric = (m: Metric) => {
    setDraft(undefined);
    let gate = cfg.gate;
    let parameter = cfg.parameter;
    if (needsChannel(m)) {
      const available = samples.flatMap((s) => s.populations).filter((g) => g.measurements.length);
      const preferred = available.find((g) => g.name === gate) ?? available[0];
      if (preferred) {
        gate = preferred.name;
        const options = preferred.measurements.map(parameterName);
        if (!options.includes(parameter)) parameter = options[0];
      }
    } else if (m !== "events" && !gate) gate = gates[0] ?? "";
    update({ metric: m, gate, parameter });
  };
  const metrics = {
    events: l("Total events", "总事件"),
    count: l("Gate count", "门内事件"),
    parent: l("Parent %", "占父群 %"),
    grandparent: l("Grandparent %", "占上两级 %"),
    total: l("Total %", "占总群 %"),
    ...Object.fromEntries(
      channelMetrics(source.saved, l, requestOptions(stats.map((c) => c.metric)).percentiles).map((m) => [
        m.id,
        m.name,
      ]),
    ),
  } as Record<Metric, string>;
  const plateSource = {
    ...source,
    samples: grid.wells.flatMap((w) => (w.selected ? [w.selected] : [])),
  };
  const options = {
    cycle: heatFitSeries(plateSource, "cycle", l, plots),
    proliferation: heatFitSeries(plateSource, "proliferation", l, plots),
  };
  const active = cfg.fit;
  const selectedFit = active && options[active.mode].find(o => o.id === active.series);
  const fitMetrics = selectedFit?.metrics ?? [];
  const fitLabel = (key: string, mode: string) => fitMetricLabel(key, l("en", "zh") === "zh", mode);
  const basisTitle = (c: HeatOptions) =>
    c.fit
      ? [
          !c.formula || c.formula.expression.includes("[value]") ? fitLabel(c.fit.key, c.fit.mode) : null,
          options[c.fit.mode].find((o) => o.id === c.fit?.series)?.label ??
            l("Unavailable fit", "拟合不可用"),
        ]
          .filter(Boolean)
          .join(" · ")
      : [
          metrics[c.metric],
          c.metric !== "events" && (c.gate || l("All events", "全部事件")),
          needsChannel(c.metric) && c.parameter,
        ]
          .filter(Boolean)
          .join(" · ");
  const title = (c: HeatOptions) =>
    c.formula
      ? formulaTitle(c.formula) +
        (c.fit || c.formula.expression.includes("[value]") ? " · " + basisTitle(c) : "")
      : basisTitle(c);
  // Preserve the plot number in narrow legends. Tooltips and tabular exports
  // keep the full analysis, model, parameter, and population.
  const caption = (c: HeatOptions) => {
    const fit = c.fit;
    if (!fit || c.formula) return title(c);
    const plot = options[fit.mode].find(o => o.id === fit.series)?.plot;
    return plot ? plot + " · " + fitLabel(fit.key, fit.mode) : title(c);
  };
  // A docked window can outlive a gate deletion or rename. A missing
  // dependency must not turn a formula or an unmatched gate into all events.
  const unavailable = new Set<number>();
  const data = stats.map((c, i) => {
    const lost = (g?: string) => !!g && !gates.includes(g);
    if (
      !(c.metric !== "events" && lost(c.gate)) &&
      !c.fields?.some((f) => lost(f.gate) || lost(f.otherGate))
    ) {
      try {
        return heatSeries(grid, c);
      } catch (error) {
        if (!c.formula) throw error;
      }
    }
    unavailable.add(i);
    return heatSeries({ ...grid, wells: grid.wells.map((w) => ({ ...w, selected: undefined })) }, defaults);
  });
  const example = grid.wells.find(
    (w, i) => w.selected && (!active || data[index].matches[i]?.status === "ok"),
  )?.selected;
  const indices = stats.flatMap((c, i) => (c.hidden ? [] : [i]));
  const shown = indices.map((i) => stats[i]);
  const series = indices.map((i) => data[i]);
  const invalid = unavailable.size > 0 || data.some((s) => s.invalid);
  const noExport = blocked || draft !== undefined || pending || invalid || series.every((s) => !s.valid);
  const disabled = noExport || saving;
  const duplicateWindow =
    blocked || invalid || draft !== undefined || editing || before
      ? undefined
      : () => {
          if (menu) closeMenu();
          duplicate(settings);
        };
  const paletteNames = {
    teal: l("Teal", "青绿"),
    blue: l("Blue", "蓝色"),
    warm: l("Orange", "橙红"),
    split: l("Blue–red", "蓝红"),
    blueYellow: l("Blue–yellow", "蓝黄"),
    redBlue: l("Red–blue", "红蓝"),
  };
  const digits = (c: HeatOptions) => {
    if (c.fit) return fitMetricDigits(c.fit.key);
    if (["mean", "median", "geomean"].includes(c.metric)) return decimals;
    if (["count", "events", "valid_count"].includes(c.metric)) return 0;
    if (c.metric === "hpcv") return 3;
    return c.metric.endsWith("cv") ? 4 : 2;
  };
  const precision = new Map(
    indices.map(i => [stats[i], heatDisplayDigits(stats[i], digits(stats[i]), data[i])]),
  );
  const fmt = (n: number | null, c: HeatOptions, range?: ReturnType<typeof heatSeries>) =>
    heatValue(n, c, precision.get(c) ?? digits(c), range);
  const selected = menu?.panel;
  const target = selected !== undefined && indices.includes(selected) ? selected : undefined;
  const wellIndex = menu?.well ? grid.wells.findIndex((w) => w.id === menu.well) : -1;
  const raw = target !== undefined && wellIndex >= 0 ? data[target].values[wellIndex] : null;
  const gridLabel = (i: number) =>
    (i + 1) + " · " + title(stats[i]) + gainStar(data[i].gains.some(Boolean) || undefined);
  async function copyText(text: string) {
    const paper = surface.current;
    if (!paper) return;
    // When a well's numeric label is clicked, the focusable shape is its
    // sibling. Resolve the well before the context menu goes away.
    const well = target !== undefined && menu?.well
      ? paper.querySelector<SVGElement>('[data-heat-panel="' + target + '"] [data-well="' + menu.well + '"]')
      : null;
    const activeElement = document.activeElement;
    const origin = well ?? menu?.copyTrigger ??
      ((activeElement instanceof HTMLElement || activeElement instanceof SVGElement) &&
       paper.closest(".hm-window")?.contains(activeElement) ? activeElement : paper);
    copyAttempt.current?.abort();
    const attempt = new AbortController();
    copyAttempt.current = attempt;
    // Clipboard promises cannot be cancelled. Ignore late outcomes after the
    // next interaction, including navigation away and back to the same cell.
    const cancel = () => attempt.abort();
    const current = () => !attempt.signal.aborted && paper === surface.current && paper.isConnected &&
      !paper.closest("[hidden], dialog:not([open]), .hm-window[data-active=false]");
    for (const type of ["pointerdown", "keydown", "focusin", "input"]) {
      document.addEventListener(type, cancel, { capture: true, signal: attempt.signal });
    }
    try {
      await navigator.clipboard.writeText(text);
      if (current()) setStatus(l("Copied", "已复制"));
    } catch {
      if (current()) showManual({ text, origin });
    } finally {
      attempt.abort();
      if (copyAttempt.current === attempt) copyAttempt.current = undefined;
    }
  }
  const closeManual = (dialog: HTMLDialogElement) => {
    dialog.close();
    showManual(undefined);
    (manual?.origin.isConnected ? manual.origin : surface.current)?.focus({ preventScroll: true });
  };
  const save = async (action: HeatAction | "matrix" | "value", panels?: number[]) => {
    if (disabled || !svg.current) return;
    const saveFile = async (extension: string, render: () => Blob | Promise<Blob>) => {
      const result = await saveBatchFile(filename + "." + extension, render);
      if (result === "busy") setStatus(l("Another export is in progress.", "其他文件正在导出。"));
    };
    const textAction = action === "matrix" || action === "value" || action === "copy";
    if (!textAction) setSaving(true);
    setStatus("");
    try {
      if (action === "matrix") {
        if (!panels?.length || panels.some(i => !indices.includes(i))) return;
        const blocks = panels.map(i => ({ heading: plate + " · " + gridLabel(i), series: data[i] }));
        await copyText(heatStatisticsText(grid, blocks));
      } else if (action === "value") {
        if (raw == null || !Number.isFinite(raw)) return;
        await copyText(String(raw));
      } else if (action === "csv" || action === "copy") {
        const rows = () => heatRows(source, plate, layout, grid, shown, series, title, indices, plots);
        if (action === "csv")
          await saveFile("csv", () => new Blob([delimited(rows(), ",")], { type: "text/csv;charset=utf-8" }));
        else await copyText(delimited(rows(), "\t"));
      } else if (action === "image") {
        // Start the write before decoding the SVG to preserve user activation.
        const png = heatPicture(svg.current).bitmap("png");
        try {
          await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
        } catch {
          downloadBatchFile(await png, filename + ".png");
          setStatus(l("Clipboard unavailable. PNG downloaded.", "剪贴板不可用，已下载 PNG。"));
          return;
        }
      } else if (action === "vector") {
        const snapshot = heatPicture(svg.current);
        const message = await snapshot.copyVector(l("en", "zh") === "zh");
        if (message) {
          setStatus(message);
        } else {
          downloadBatchFile(snapshot.svg, filename + ".svg");
          setStatus(l("Vector clipboard unavailable. Downloaded SVG.", "无法复制矢量图，已下载 SVG。"));
        }
      } else {
        const snapshot = heatPicture(svg.current);
        await saveFile(heatExtension(action), () => snapshot.file(action, filename));
      }
      if (action === "image") setStatus(l("Copied", "已复制"));
    } catch {
      setStatus(textAction || action === "image" || action === "vector"
        ? l("Export unavailable. Try CSV.", "无法完成导出，请尝试 CSV。")
        : l("Could not save file. Try again.", "文件保存失败，请重试。"));
    } finally {
      if (!textAction) setSaving(false);
    }
  };
  const colWidth = 78,
    rowHeight = 32 + (labels ? 13 : 0) + (shared.length ? 13 : 0);
  const panelWidth = grid.columns * colWidth + 24;
  const panelHeight = grid.rows * rowHeight + 84;
  const across = shown.length === 1 ? 1 : 2;
  const divided = !shown.length || splitWells;
  const { width, height } = divided
    ? heatPlateSize(grid, shown.length, labels, values)
    : {
        width: Math.max(600, Math.max(370, panelWidth) * across),
        height: panelHeight * Math.ceil(shown.length / across) + 68,
      };
  // The 8 pt viewBox scales as one unit with the saved plot font. This keeps
  // labels inside their wells at any size, including in copied images.
  const format = readFormat();
  const scale = format.size / defaultFormat.size;
  const sampleLabels = labels && !divided ? heatSampleLabels(grid.wells) : [];
  const sharedNote = l(
    "* Tube / total · first in source order by default · no pooling",
    "* 管号 / 总管数 · 默认来源顺序首管 · 不合并",
  );
  const outsideNote = l("Outside layout ", "超出布局 ") + grid.outside;
  const outside = grid.outside ? heatOutsideLayout(samples, plate, layout) : undefined;
  const fit = outside?.fit;
  const outsideHint = outside && [
    outsideNote,
    outside.wells.slice(0, 8).join(", ") + (outside.wells.length > 8 ? "…" : ""),
    fit ? l("Show all wells", "显示所有孔位") + " → " + typeLabel(fit, l)
      : l("Check well assignments", "请检查孔位分配"),
  ].filter(Boolean).join(" · ");
  function changeLayout(next: PlateType) {
    remember(plate, next, tubes);
    focusWell("");
    setStatus("");
  }
  const short = (text: string, len: number) => (text.length > len ? text.slice(0, len - 1) + "…" : text);
  const note = l("Gray = missing or ambiguous", "灰色表示缺失或不唯一");
  const basis = source.saved ? l("NCF file", "NCF 文件") : l("Workspace", "工作区");
  return (
    <>
      <div className="bt-tools bt-heat-toolbar">
        <label>
          {l("Plate", "孔板")}{" "}
          <select
            value={plate}
            onChange={(e) => {
              setPlate(e.target.value);
              focusWell("");
              setStatus("");
            }}
          >
            {plates.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
        <select
          ref={layoutField}
          aria-label={l("Plate type", "孔板类型")}
          value={layout}
          onChange={(e) => changeLayout(plateTypes.find(t => String(t) === e.target.value)!)}
        >
          {plateTypes.map((n) => (
            <option key={n} value={n}>
              {typeLabel(n, l)}
            </option>
          ))}
        </select>
        {outside && (
          <button
            type="button"
            data-heat-outside={grid.outside}
            title={outsideHint}
            aria-label={outsideHint}
            disabled={!fit}
            onClick={() => {
              if (!fit) return;
              changeLayout(fit);
              layoutField.current?.focus({ preventScroll: true });
            }}
          >
            * {outside.wells[0] ?? grid.outside}{outside.wells.length > 1 && "…"}{fit && " → " + fit}
          </button>
        )}
        <button
          ref={editButton}
          aria-expanded={!!before}
          aria-pressed={!!before}
          onClick={() => {
            returnLegend.current = undefined;
            if (!before) {
              checkpoint({ stats, index });
              focusEditor();
            } else if (!invalid && draft === undefined && !editing) finishEditing(false);
          }}
        >
          <SlidersHorizontal size={13} />
          {l("Edit statistics", "编辑统计")}
        </button>
        {stats.length > 1 && (
          <select
            aria-label={l("Heat map layout", "热图排布")}
            value={splitWells ? "split" : "panels"}
            onChange={(e) => setSplitWells(e.target.value === "split")}
          >
            <option value="split">{l("Split wells", "同孔分区")}</option>
            <option value="panels">{l("Separate plates", "分图")}</option>
          </select>
        )}
        <label>
          <input type="checkbox" checked={labels} onChange={(e) => showLabels(e.target.checked)} />
          {l("Sample names", "样本名")}
        </label>
        <label>
          <input type="checkbox" checked={values} onChange={(e) => showValues(e.target.checked)} />
          {l("Values", "数值")}
        </label>
        <button
          aria-pressed={actual}
          onClick={() => setActual(!actual)}
          aria-label={l("Actual size", "原始大小")}
          title={l("Actual size", "原始大小")}
        >
          <Maximize2 size={13} />
        </button>
        {gates.length > 0 && (
          <button
            title={l("Gates", "门列表")}
            aria-label={l("Gates", "门列表")}
            aria-expanded={dragGates}
            aria-pressed={dragGates}
            onClick={() => listGates(!dragGates)}
          >
            <ListFilter size={13} />
          </button>
        )}
        <span className="bt-gap" />
        <button
          title={l("Duplicate heat map", "复制热图窗口")}
          aria-label={l("Duplicate heat map", "复制热图窗口")}
          disabled={!duplicateWindow}
          onClick={duplicateWindow}
        >
          <CopyPlus size={14} />
        </button>
        <div className="bt-heat-actions" role="group" aria-label={l("Copy", "复制")}>
          <button
            disabled={disabled}
            aria-label={l("Copy table", "复制表格")}
            title={l("Copy table", "复制表格") + " · Ctrl/⌘ + Shift + C"}
            onClick={() => void save("copy")}
          >
            <Clipboard size={13} />
          </button>
          <button type="button" className="bt-heat-copy-options" disabled={noExport}
            aria-label={l("Copy options", "复制选项")} title={l("Copy statistics", "复制统计量")}
            aria-haspopup="menu" aria-expanded={!!menu?.copyTrigger}
            onClick={e => menu?.copyTrigger ? closeMenu() : openCopy(e.currentTarget)}
            onKeyDown={e => {
              if (e.key !== "ArrowDown") return;
              e.preventDefault();
              e.stopPropagation();
              openCopy(e.currentTarget);
            }}>
            <ChevronDown size={12} />
          </button>
          <button
            disabled={disabled}
            aria-label={l("Copy image", "复制图片")}
            title={l("Copy image", "复制图片") + " · Ctrl/⌘ + C"}
            onClick={() => void save("image")}
          >
            <Copy size={13} />
          </button>
          <button
            disabled={disabled}
            aria-label={l("Copy vector plot", "复制矢量图")}
            title={l("Copy vector plot", "复制矢量图") + " · SVG + PNG"}
            onClick={() => void save("vector")}
          >
            <Shapes size={13} />
          </button>
        </div>
        <div className="bt-heat-actions" role="group" aria-label={l("Save as", "另存为")}>
          <button disabled={disabled} onClick={() => void save("csv")}>
            <Download size={13} />
            CSV
          </button>
          <select
            aria-label={l("Image format", "图片格式")}
            value={imageType}
            onChange={(e) => setImageType(e.target.value as HeatFormat)}
          >
            {heatFormats.map((f) => (
              <option key={f} value={f}>
                {f.toUpperCase()}
              </option>
            ))}
          </select>
          <button
            disabled={disabled}
            onClick={() => void save(imageType)}
            aria-label={imageType.toUpperCase()}
            aria-description={l("Save heat map and legends", "保存热图和图例")}
            title={
              l("Save heat map and legends", "保存热图和图例") +
              " · " +
              filename +
              "." +
              heatExtension(imageType)
            }
          >
            <ImageDown size={14} />
          </button>
        </div>
      </div>
      {before && (
        <div ref={editor} className="bt-tools bt-heat-controls" data-editing="true"
          onKeyDown={e => {
            if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.repeat) return;
            if (draft !== undefined) {
              setDraft(undefined);
              focusEditor();
            } else finishEditing(true);
          }}
        >
          <span className="hm-stat-picks">
            <select
              aria-label={l("Statistics list", "统计列表")}
              value={index}
              disabled={!stats.length}
              onChange={(e) => {
                setIndex(Number(e.target.value));
                edit(false);
                setDraft(undefined);
              }}
            >
              {stats.map((c, i) => (
                <option key={i} value={i}>
                  {i + 1} · {title(c)}
                </option>
              ))}
            </select>
            {stats.map((_, i) => (
              <button
                key={i}
                title={title(stats[i])}
                data-hidden={!!stats[i].hidden}
                aria-label={l("Edit statistic ", "编辑统计 ") + (i + 1)}
                aria-pressed={index === i}
                onClick={() => {
                  edit(false);
                  setDraft(undefined);
                  setIndex(i);
                }}
              >
                {i + 1}
              </button>
            ))}
          </span>
          <button
            disabled={stats.length >= 4}
            onClick={() => {
              edit(false);
              setDraft(undefined);
              setIndex(stats.length);
              setStats([
                ...stats,
                { ...defaults, palette: (Object.keys(palettes) as HeatOptions["palette"][])[stats.length] },
              ]);
            }}
          >
            + {l("Statistic", "统计量")}
          </button>
          {stats.length > 0 && (
            <>
              <button
                onClick={() => {
                  edit(false);
                  setDraft(undefined);
                  setStats(stats.filter((_, i) => i !== index));
                  setIndex(Math.max(0, index - 1));
                }}
              >
                {l("Remove", "移除")}
              </button>
              <label>
                <input
                  type="checkbox"
                  checked={!cfg.hidden}
                  onChange={(e) => update({ hidden: !e.target.checked })}
                />
                {l("Visible", "可见")}
              </label>
              {!source.saved && (
                <>
                  <select
                    aria-label={l("Heat type", "热图类型")}
                    value={active?.mode ?? "basic"}
                    onChange={async (e) => {
                      const mode = e.target.value;
                      const choices = isFitMode(mode) ? options[mode] : [];
                      const first = choices.find(f => f.ready && f.plot) ?? choices.find(f => f.ready);
                      if (isFitMode(mode) && !first) return;
                      const incompatible = cfg.formula?.expression.includes("[fit:");
                      if (
                        incompatible &&
                        (!await askConfirmation(
                          l(
                            "Switch heat type and remove this fit formula?",
                            "切换热图类型并移除此拟合公式？",
                          ),
                          { zh, owner: e.currentTarget, title: l("Switch heat type", "切换热图类型"),
                            action: l("Switch and remove", "切换并移除"), danger: true },
                        ) || !current())
                      )
                        return;
                      edit(false);
                      setDraft(undefined);
                      update({
                        metric: "events",
                        gate: "",
                        parameter: "",
                        fit:
                          isFitMode(mode) && first
                            ? { mode, series: first.id, key: first.metrics[0] }
                            : undefined,
                        ...(incompatible ? { formula: undefined, fields: [] } : {}),
                      });
                    }}
                  >
                    <option value="basic">{l("Basic", "常规")}</option>
                    <option value="cycle" disabled={!options.cycle.some((o) => o.ready)}>
                      {l("Cell cycle", "细胞周期")}
                    </option>
                    <option value="proliferation" disabled={!options.proliferation.some((o) => o.ready)}>
                      {l("Proliferation", "增殖")}
                    </option>
                  </select>
                  {onShowFits && <button onClick={onShowFits}>{l("Manage fits", "管理拟合")}</button>}
                </>
              )}
              {active ? (
                <>
                  <select
                    className="bt-fit-select"
                    data-heat-plot={selectedFit?.plot}
                    aria-label={l("Heat fit", "热图拟合")}
                    value={active.series}
                    title={basisTitle(cfg)}
                    onChange={(e) => update({ fit: { ...active, series: e.target.value } })}
                  >
                    {!selectedFit && (
                      <option value={active.series} disabled>
                        {l("Unavailable fit", "拟合不可用")}
                      </option>
                    )}
                    {options[active.mode].map((o) => (
                      <option value={o.id} key={o.id} disabled={!o.ready}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label={l("Heat metric", "热图指标")}
                    value={active.key}
                    onChange={(e) => update({ fit: { ...active, key: e.target.value } })}
                  >
                    {!fitMetrics.includes(active.key) && (
                      <option value={active.key} disabled>
                        {fitLabel(active.key, active.mode)} · {l("Unavailable", "不可用")}
                      </option>
                    )}
                    {fitMetrics.map((k) => (
                      <option value={k} key={k}>
                        {fitLabel(k, active.mode)}
                      </option>
                    ))}
                  </select>
                </>
              ) : (
                <>
                  <select
                    aria-label={l("Heat metric", "热图指标")}
                    value={draft !== undefined ? "percentile" : cfg.metric}
                    onChange={(e) => {
                      const m = e.target.value as Metric;
                      if (e.target.value === "percentile") {
                        setDraft(String(extraRank(cfg.metric) ?? 90));
                        return;
                      }
                      chooseMetric(m);
                    }}
                  >
                    {unavailable.has(index) &&
                      !gates.length &&
                      cfg.metric !== "events" &&
                      !needsChannel(cfg.metric) && (
                        <option disabled value={cfg.metric}>
                          {metrics[cfg.metric]} · —
                        </option>
                      )}
                    {(Object.keys(metrics) as Metric[])
                      .filter((m) => m === "events" || (needsChannel(m) ? channels.length : gates.length))
                      .map((m) => (
                        <option key={m} value={m}>
                          {metrics[m]}
                        </option>
                      ))}
                    {!source.saved && !!channels.length && (
                      <option value="percentile">{l("Percentile…", "百分位…")}</option>
                    )}
                  </select>
                  {draft !== undefined && (
                    <BatchPercentile
                      l={l}
                      text={draft}
                      set={setDraft}
                      apply={chooseMetric}
                      cancel={() => setDraft(undefined)}
                      used={stats.flatMap((c, i) => [
                        ...(i === index ? [] : [c.metric]),
                        ...(c.fields ?? []).map((f) => f.metric),
                      ])}
                    />
                  )}
                  {cfg.metric !== "events" && (
                    <select
                      aria-label={l("Heat gate", "热图门")}
                      value={cfg.gate}
                      onChange={(e) => {
                        const gate = e.target.value;
                        const options = samples.flatMap((s) =>
                          s.populations
                            .filter((g) => g.name === gate)
                            .flatMap((g) => g.measurements.map(parameterName)),
                        );
                        update({
                          gate,
                          parameter: options.includes(cfg.parameter) ? cfg.parameter : options[0] || "",
                        });
                      }}
                    >
                      {cfg.gate && !gates.includes(cfg.gate) && (
                        <option disabled value={cfg.gate}>
                          {cfg.gate} · —
                        </option>
                      )}
                      {needsChannel(cfg.metric) && parameterNames(source, "").length > 0 && (
                        <option value="">{l("All events", "全部事件")}</option>
                      )}
                      {gates
                        .filter((g) => !needsChannel(cfg.metric) || parameterNames(source, g).length)
                        .map((n) => (
                          <option key={n}>{n}</option>
                        ))}
                    </select>
                  )}
                  {needsChannel(cfg.metric) && (
                    <select
                      aria-label={l("Heat parameter", "热图参数")}
                      value={cfg.parameter}
                      onChange={(e) => update({ parameter: e.target.value })}
                    >
                      {parameterNames(source, cfg.gate).map((n) => (
                        <option key={n} value={n}>
                          {n}
                          {plateSource.samples.some((s) => s.gains?.named.has(n)) && "*"}
                        </option>
                      ))}
                    </select>
                  )}
                </>
              )}
              <button
                className="bt-heat-formula"
                aria-expanded={editing}
                aria-pressed={!!cfg.formula}
                title={cfg.formula?.expression}
                onClick={() => {
                  setDraft(undefined);
                  edit(!editing);
                }}
              >
                ƒx {cfg.formula?.name ?? l("Formula", "公式")}
              </button>
              <label>
                <i
                  aria-hidden="true"
                  className="bt-heat-swatch"
                  style={{ backgroundImage: heatSwatch(cfg.palette, cfg.mode) }}
                />
                <select
                  aria-label={l("Palette", "配色")}
                  value={cfg.palette}
                  onChange={(e) => update({ palette: e.target.value as HeatOptions["palette"] })}
                >
                  {Object.entries(paletteNames).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <select
                aria-label={l("Color scale", "色阶")}
                value={cfg.mode}
                onChange={(e) => update(heatModeChange(cfg, e.target.value as HeatOptions["mode"], data[index]))}
              >
                <option value="auto">{l("Gradient · Auto", "渐变 · 自动")}</option>
                <option value="manual">{l("Gradient · Manual", "渐变 · 自定义")}</option>
                <option value="threshold">{l("Threshold", "阈值")}</option>
              </select>
              {cfg.mode === "manual" && (
                <>
                  <label>
                    {l("Min", "下限")}{" "}
                    <NumberField
                      aria-label={l("Min", "下限")}
                      step="any"
                      aria-description={cfg.formula?.format === "percent" ? "%" : undefined}
                      value={cfg.low}
                      precision={heatLimitPrecision(cfg.low)}
                      peer={cfg.high}
                      onChange={(e) => update({ low: e.target.value })}
                    />
                    {cfg.formula?.format === "percent" && "%"}
                  </label>
                  <label>
                    {l("Max", "上限")}{" "}
                    <NumberField
                      aria-label={l("Max", "上限")}
                      step="any"
                      aria-description={cfg.formula?.format === "percent" ? "%" : undefined}
                      value={cfg.high}
                      precision={heatLimitPrecision(cfg.high)}
                      peer={cfg.low}
                      onChange={(e) => update({ high: e.target.value })}
                    />
                    {cfg.formula?.format === "percent" && "%"}
                  </label>
                </>
              )}
              {cfg.mode === "threshold" && (
                <label>
                  ≥{" "}
                  <NumberField
                    aria-label={l("Threshold", "阈值")}
                    step="any"
                    aria-description={cfg.formula?.format === "percent" ? "%" : undefined}
                    value={cfg.threshold}
                    precision={heatThresholdPrecision(cfg.threshold)}
                    onChange={(e) => update({ threshold: e.target.value })}
                  />
                  {cfg.formula?.format === "percent" && "%"}
                </label>
              )}
            </>
          )}
          <span className="hm-edit-actions">
            <button
              disabled={invalid || draft !== undefined || editing}
              onClick={() => checkpoint({ stats, index })}
            >
              {l("Apply", "应用")}
            </button>
            <button
              disabled={invalid || draft !== undefined || editing}
              onClick={() => finishEditing(false)}
            >
              {l("OK", "确定")}
            </button>
            <button onClick={() => finishEditing(true)}>
              {l("Cancel", "取消")}
            </button>
          </span>
        </div>
      )}
      {dragGates && (
        <div className="bt-tools bt-heat-gate-list">
          <small>
            {l("Drop on a statistic to replace · Ctrl/⌘ to add", "拖到指标上替换 · 按 Ctrl/⌘ 追加")}
          </small>
          {gates.map((g) => (
            <button
              key={g}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = "copy";
                e.dataTransfer.setData(heatGateMime, g);
              }}
              onDragEnd={() => setDropTarget(undefined)}
              onClick={(e) => setCount(g, e.ctrlKey || e.metaKey)}
            >
              {g}
            </button>
          ))}
        </div>
      )}
      {editing && (
        <BatchFormulaEditor
          key={index}
          heat
          otherMetrics={required}
          l={l}
          source={source}
          exampleSample={example}
          fields={cfg.fields}
          inputs={heatInputs(gates, l, [], source.saved, active)}
          formulas={cfg.formula ? [cfg.formula] : []}
          example={example ? heatCells(example, cfg, gates) : undefined}
          onClose={() => edit(false)}
          onChange={(next, fields) => {
            update({ formula: next[0], fields });
            edit(false);
            setDraft(undefined);
          }}
        />
      )}
      {unavailable.size > 0 && (
        <p role="alert">
          {l("Missing gate or formula input. Edit statistic ", "门或公式输入已缺失，请编辑统计 ")}
          {Array.from(unavailable, (i) => i + 1).join(", ")}
        </p>
      )}
      {data.some((s) => s.invalid) && (
        <p role="alert">
          {l(
            "Check the threshold or scale range. Minimum must be below maximum.",
            "请检查阈值或色阶范围，下限必须小于上限。",
          )}
        </p>
      )}
      {active && (
        <small className="bt-heat-status" data-heat-metrics={fitMetrics.length}
          title={l("Current, unique fits only. Point to a well for details.", "仅使用当前有效且唯一的拟合。悬停孔位查看详情。")}>
          {selectedFit?.plot && <>{selectedFit.plot} · </>}
          {fitMetrics.length} {l("metrics", "项指标")} · {data[index].valid}/{plateSource.samples.length} {l("wells with values", "孔有值")}
          {!data[index].valid && " · " + l("Check fit and metric", "请核对拟合和指标")}
        </small>
      )}
      {!shown.length && (
        <p className="bt-note">
          {stats.length
            ? l("No visible statistics", "未显示统计量")
            : l("Add a statistic or drop a gate", "添加统计量或拖入门")}
        </p>
      )}
      {!pending && !active && shown.length > 0 && !cfg.hidden && !data[index].valid && (
        <p className="bt-note">
          {l("No unique values. Check plate, gate and channel.", "没有可用的唯一值，请核对孔板、门和通道。")}
        </p>
      )}
      {moved.length > 0 && (
        <p className="bt-note" role="status" data-heat-moved={moved.join(" ")}>
          {moved.join(", ")} · {l("Selected tube moved. Showing first if available.", "所选管已移出，有样本时显示首管。")}
        </p>
      )}
      {targeted && (
        <div className="bt-tools bt-heat-sources">
          <label>
            {l("Shared well", "同孔多管")}
            <select value={targeted.id} onChange={(e) => focusWell(e.target.value)}>
              {shared.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.id} · {w.tube ?? "—"}/{w.samples.length}
                </option>
              ))}
            </select>
          </label>
          <select
            aria-label={l("Source tube", "来源管")}
            disabled={!targeted.selected}
            value={targeted.tube ?? ""}
            onChange={(e) => {
              const n = Number(e.target.value);
              const next = tubes.filter(([id]) => id !== targeted.id);
              if (n > 1) next.push([targeted.id, n]);
              remember(plate, layout, next);
              setStatus("");
            }}
          >
            {!targeted.selected && <option value="">{l("Duplicate ID", "编号重复")}</option>}
            {targeted.samples.map((sample, n) => (
              <option key={n} value={n + 1}>
                {n + 1} · {sample.name} · {sample.id}
              </option>
            ))}
          </select>
          <button
            disabled={!currentTubes.length}
            onClick={() =>
              remember(
                plate,
                layout,
                tubes.filter(([id]) => !shared.some((w) => w.id === id)),
              )
            }
          >
            {l("Reset to first", "全部恢复首管")}
          </button>
          <small>{l("Click a starred well to change its source.", "点击带星孔位可切换来源管。")}</small>
          {ambiguous && <small role="alert">{l("Repeated IDs left blank.", "重复编号已留空。")}</small>}
        </div>
      )}
      <article
        ref={surface}
        className="bt-scroll bt-heat"
        data-actual={actual}
        tabIndex={0}
        aria-label={l("Heat map", "热图")}
        aria-haspopup="menu"
        aria-keyshortcuts="Control+C Meta+C Control+Shift+C Meta+Shift+C Shift+F10"
        aria-description={l(
          "Arrow keys for wells · Page Up/Down for statistics · Shift+F10 for menu",
          "方向键切换孔位 · Page Up/Down 切换指标 · Shift+F10 菜单",
        )}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          openHeatMenu(e.target, e.clientX, e.clientY);
        }}
        onDoubleClick={(e) => {
          const panel = hitPanel(e.target);
          if (panel !== undefined) selectStat(panel);
        }}
        onKeyDown={(e) => {
          if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.target instanceof Element) {
            const cell = e.target.closest<SVGElement>("[data-well]");
            if (cell && e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              surface.current?.focus({ preventScroll: true });
              return;
            }
            const next = heatStep(
              e.key, grid.rows, grid.columns, indices, hitPanel(e.target),
              cell ? grid.wells.findIndex(w => w.id === cell.dataset.well) : -1,
            );
            if (next) {
              const row = svg.current?.querySelector<SVGElement>(
                '[data-heat-panel="' + next.panel + '"] [data-well="' + grid.wells[next.well].id + '"]',
              );
              if (row) {
                e.preventDefault();
                e.stopPropagation();
                row.focus();
              }
              return;
            }
          }
          if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat) {
              const target = e.target instanceof Element ? e.target : e.currentTarget;
              const rect = target.getBoundingClientRect();
              openHeatMenu(target, rect.left + rect.width / 2, rect.top + rect.height / 2);
            }
            return;
          }
          if (
            (e.ctrlKey || e.metaKey) &&
            !e.altKey &&
            e.key.toLowerCase() === "c" &&
            !window.getSelection()?.toString()
          ) {
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat) void save(e.shiftKey ? "copy" : "image");
          }
        }}
        onDragOver={(e) => {
          if (heatGateTypes.some((m) => e.dataTransfer.types.includes(m))) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            setDropTarget(panelAt(e.target));
          }
        }}
        onDragLeave={(e) => {
          if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)))
            setDropTarget(undefined);
        }}
        onDrop={(e) => {
          setDropTarget(undefined);
          if (heatGateTypes.some((m) => e.dataTransfer.types.includes(m))) {
            e.preventDefault();
            activate();
            const gate = droppedHeatGate(source, (mime) => e.dataTransfer.getData(mime));
            if (gate) setCount(gate, e.ctrlKey || e.metaKey, panelAt(e.target));
            else
              setStatus(l("This gate is unavailable in the current data.", "当前数据中找不到唯一匹配的门。"));
          }
        }}
      >
        <svg
          ref={svg}
          width={Math.round(width * scale)}
          height={Math.round(height * scale)}
          viewBox={"0 0 " + width + " " + height}
          fontFamily={format.font + ", sans-serif"}
          fontSize={defaultFormat.size + "pt"}
          fontStyle={format.italic ? "italic" : "normal"}
          fontWeight={format.bold ? "bold" : "normal"}
          fill={format.text}
          role="group"
          aria-label={l("Plate heat map", "孔板热图")}
        >
          <rect width={width} height={height} fill={format.background} />
          {divided ? (
            <HeatPlate
              {...{
                grid,
                plate,
                layout,
                basis,
                l,
                labels,
                values,
                fmt,
                title,
                caption,
                dropTarget,
                focusWell,
                indices,
                plots,
              }}
              stats={shown}
              data={series}
              sourceId={source.id}
              targeted={targeted?.id}
              onSelect={editing || draft !== undefined ? undefined : selectStat}
            />
          ) : (
            <>
              <text x="8" y="17" fontWeight="bold">
                {grid.outside > 0 && <tspan fill="#9a4d02">* </tspan>}
                {basis} · {l("Plate", "板号")} {short(plate, 18)} · {typeLabel(layout, l)}
              </text>
              <text x={width - 8} y="17" textAnchor="end">
                {note}
              </text>
              <text x="8" y="35">
                {shared.length > 0 ? sharedNote : ""}
              </text>
              {grid.outside > 0 && (
                <text x={width - 8} y="35" textAnchor="end" fill="#9a4d02">
                  * {outsideNote}
                </text>
              )}
              {series.map((s, pos) => {
                const i = indices[pos];
                const c = stats[i];
                const startX = (pos % across) * (width / across) + (width / across - panelWidth) / 2;
                const startY = 41 + Math.floor(pos / across) * panelHeight;
                const statName = i + 1 + " · " + title(c) + gainStar(s.gains.some(Boolean) || undefined);
                const legendLeft = 12 - (width / across - panelWidth) / 2;
                return (
                  <g
                    key={i}
                    data-heat-panel={i}
                    data-dropping={dropTarget === i}
                    transform={"translate(" + startX + " " + startY + ")"}
                  >
                    <rect
                      className="bt-heat-drop"
                      x={2 - (width / across - panelWidth) / 2}
                      y="0"
                      width={width / across - 4}
                      height={panelHeight - 1}
                      fill="transparent"
                    />
                    {heatCaptionLines(i + 1 + " · " + caption(c) + gainStar(s.gains.some(Boolean) || undefined),
                      width / across - 24).map((line, j, lines) => (
                      <text key={j} x={legendLeft - 4} y={lines.length === 1 ? 15 : 10 + j * 12}
                        fontWeight="bold">{line}</text>
                    ))}
                    {Array.from({ length: grid.columns }, (_, n) => (
                      <text key={n} x={22 + (n + 0.5) * colWidth} y="34" textAnchor="middle">
                        {n + 1}
                      </text>
                    ))}
                    {Array.from({ length: grid.rows }, (_, n) => (
                      <text key={n} x="10" y={44 + (n + 0.5) * rowHeight} textAnchor="middle">
                        {String.fromCharCode(65 + n)}
                      </text>
                    ))}
                    {grid.wells.map((w, j) => {
                      const match = s.matches[j];
                      const v = s.values[j],
                        color = s.paint(v);
                      const x = 22 + (j % grid.columns) * colWidth,
                        y = 40 + Math.floor(j / grid.columns) * rowHeight;
                      const gain = s.gains[j];
                      const text = v == null ? (w.samples.length ? "—" : "") : fmt(v, c, s) + gainStar(gain);
                      const name = w.selected?.name ?? "";
                      const multi = w.samples.length > 1;
                      const activate = () => {
                        if (multi) focusWell(w.id);
                      };
                      return (
                        <g
                          key={w.id}
                          data-well={w.id}
                          data-sample={w.selected?.id}
                          data-tube={w.tube ?? undefined}
                          data-shared={multi || undefined}
                          data-current={(multi && targeted?.id === w.id) || undefined}
                          onClick={activate}
                          role={multi ? "button" : "img"}
                          tabIndex={multi ? 0 : -1}
                          aria-label={
                            multi
                              ? gainTitle(
                                  gain,
                                  l("en", "zh") === "zh",
                                  w.id + " · " + name + " · " + (w.tube ?? "—") + "/" + w.samples.length,
                                )
                              : [w.id, statName, name, text || "—"].filter(Boolean).join(" / ")
                          }
                          onKeyDown={(e) => {
                            if (multi && (e.key === "Enter" || e.key === " ")) {
                              e.preventDefault();
                              activate();
                            }
                          }}
                          data-value={v ?? ""}
                          data-fit-status={match?.status}
                          transform={"translate(" + x + " " + y + ")"}
                        >
                          <title>
                            {[
                              w.id,
                              ...w.samples.map(
                                (t, k) =>
                                  (w.selected === t ? "✓ " : "") + (k + 1) + " · " + t.name + " · " + t.id,
                              ),
                              title(c),
                              ...(match
                                ? [match.record && plots?.get(match.record), match.record?.id, heatFitHint(match, v, !!c.formula, l)].filter(Boolean)
                                : []),
                              gainTitle(gain, l("en", "zh") === "zh", String(v ?? "—")),
                            ].join(" / ")}
                          </title>
                          <rect width={colWidth - 3} height={rowHeight - 3} fill={color.fill} rx="2" />
                          {multi && (
                            <text
                              x="37"
                              y={rowHeight - 8}
                              textAnchor="middle"
                              fill={color.text}

                              fontWeight="bold"
                            >
                              *{w.tube ?? "—"}/{w.samples.length} {short(w.selected?.id ?? "", 6)}
                            </text>
                          )}
                          {labels && name && (
                            <text x="37" y="14" textAnchor="middle" fill={color.text}>
                              {sampleLabels[j]}
                            </text>
                          )}
                          {values && (
                            <text
                              x="37"
                              y={labels ? 31 : 19}
                              textAnchor="middle"
                              textLength={text.length > 9 ? colWidth - 7 : undefined}
                              lengthAdjust="spacingAndGlyphs"
                              fill={color.text}
                            >
                              {text}
                            </text>
                          )}
                        </g>
                      );
                    })}
                    <g
                      data-heat-legend={i}
                      transform={"translate(0 " + (grid.rows * rowHeight + 44) + ")"}
                      {...(!editing && draft === undefined ? heatControl(statName, () => selectStat(i)) : {})}
                    >
                      <title>{statName}</title>
                      <path
                        d={"M" + legendLeft + " 0h" + (width / across - 24) + "v34H" + legendLeft + "z"}
                        fill="transparent"
                      />
                      <HeatScale
                        x={legendLeft}
                        span={width / across - 24}
                        cfg={c}
                        series={s}
                        fmt={fmt}
                        l={l}
                      />
                    </g>
                  </g>
                );
              })}
              <text x="8" y={height - 8}>
                {short(source.id, Math.floor(width / 8))}
              </text>
            </>
          )}
        </svg>
      </article>
      {menu && (
        <HeatMapMenu
          {...menu}
          l={l}
          close={closeMenu}
          statistics={menu.copyTrigger ? {
            trigger: menu.copyTrigger,
            items: indices.map(i => ({ index: i, name: gridLabel(i), available: !!data[i].valid })),
            copy: (i) => {
              closeMenu();
              void save("matrix", i === undefined ? indices : [i]);
            },
          } : undefined}
          duplicate={duplicateWindow}
          disabled={disabled}
          gates={dragGates}
          stat={
            target === undefined
              ? undefined
              : {
                  label: target + 1 + " · " + title(stats[target]),
                  cfg: stats[target],
                  names: paletteNames,
                  edit:
                    editing || draft !== undefined
                      ? undefined
                      : () => {
                          closeMenu();
                          selectStat(target);
                        },
                  change: (palette) => {
                    closeMenu();
                    update({ palette }, target);
                    if (!editing && draft === undefined) setIndex(target);
                  },
                  grid: data[target].valid
                    ? () => {
                        closeMenu();
                        void save("matrix", [target]);
                      }
                    : undefined,
                  well: menu.well,
                  value:
                    raw != null && Number.isFinite(raw)
                      ? () => {
                          closeMenu();
                          void save("value");
                        }
                      : undefined,
                }
          }
          showGates={
            gates.length
              ? () => {
                  closeMenu();
                  listGates(!dragGates);
                }
              : undefined
          }
          run={(action) => {
            closeMenu();
            if (action !== "copy" && action !== "image" && action !== "vector" && action !== "csv") setImageType(action);
            void save(action);
          }}
        />
      )}
      <div className="bt-tools">
        <small title={l("Exact gate names only. Verify gate definitions.", "按门名精确匹配，请核对门定义。")}>
          {l("Valid wells", "有效孔")} {data[index]?.valid ?? 0} / {grid.wells.length} ·{" "}
          {l("Shared", "多管孔")} {shared.length} · {outsideNote}
        </small>
        <span className="bt-gap" />
        {manual && (
          <dialog className="gm-copy bt-manual bt-heat-manual" aria-label={l("Copy heat map", "复制热图")}
            ref={node => {
              if (!node || node.open) return;
              node.showModal();
              const field = node.querySelector("textarea");
              field?.focus({ preventScroll: true });
              field?.select();
            }}
            onCancel={e => {
              e.preventDefault();
              e.stopPropagation();
              closeManual(e.currentTarget);
            }}
            onKeyDown={e => {
              e.stopPropagation();
              if (e.key === "Escape") {
                e.preventDefault();
                closeManual(e.currentTarget);
              }
            }}>
            <label>
              {l("Press Ctrl/⌘+C to copy the selection", "按 Ctrl/⌘+C 复制所选内容")}
              <textarea readOnly value={manual.text} />
            </label>
            <button type="button" onClick={e => closeManual(e.currentTarget.closest("dialog")!)}>
              {l("Close", "关闭")}
            </button>
          </dialog>
        )}
        <span role="status">{status}</span>
        <BatchSettingsFile
          source={source}
          l={l}
          disabled={invalid || draft !== undefined || editing || !!before}
          settings={settings}
          restore={(s) => {
            if (s.type !== "heat") return;
            checkpoint(undefined);
            setSplitWells(!!s.splitWells);
            edit(false);
            setDraft(undefined);
            setPlate(s.plate);
            remember(s.plate, s.layout, s.tubes ?? []);
            focusWell("");
            setStats(s.stats);
            setIndex(s.index);
            showLabels(s.labels);
            showValues(s.values);
            setActual(s.actual);
            setStatus("");
          }}
        />
      </div>
    </>
  );
}
