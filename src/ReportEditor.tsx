import { askConfirmation } from "./ask-confirmation";
import { exportScopeObjects, objectPlan, isScopeObjects, type ObjectPlan } from "./scope-objects";
import { ScopeObjectDialog, type ObjectTarget } from "./ScopeObjectDialog";
import { ReportLinkDialog, localReportLinks } from "./ReportLinkDialog";
import type { LinkTarget, LinkSlot } from "./report-link";
import ReportFont, { reportFont } from "./ReportFont";
import {
  insertBinding, insertMime, insertReportField, placePlotPair, placeSampleTable, reportInsertSources,
  sampleTableSources, type InsertOwner, type ReportInsert, type SampleTableKind,
} from "./report-insert";
import { reportParagraph, type ParagraphCommand } from "./report-paragraph";
import PaperPlot, { PaperPlotContext, type PaperPosition } from "./PaperPlot";
import ReportSources from "./ReportSources";
import ReportPageNumber from "./ReportPageNumber";
import { editReportPage, historyDestination, type PageMove, type ReportHistory } from "./report-navigation";
import { useReportViewport } from "./ReportViewport";
import type { DragEvent } from "react";
import { AuditColumns, AuditTable } from "./AuditTable";
import { editAuditPages } from "./audit-table";
import { defaultAuditColumns, readAuditColumns, type AuditColumn, type AuditRow } from "./file-audit";
import { FileTableItem } from "./FileReportTable";
import type { PreparedTable } from "./file-table";
import { missingAutoSource } from "./single-report";
import ReportOptions from "./ReportOptions";
import ReportMode from "./ReportMode";
import { sampleOptionKey, sampleRules, carryAppearance } from "./report-preferences";
import type { ScopeOptions } from "./scope-layout";
import { exportReportObjects, importReportObjects, reportObjectSlots, sampleReportLayout, sampleTemplate, saveSampleTemplate } from "./report-transfer";
import type { ReportPlotOptions } from "./report-plot-options";
import ReportPlotExport from "./ReportPlotExport";
import { layoutPlots, type ReportPlotExport as ExportPlots } from "./report-plot-list";
import { useContext, useMemo, useRef, useState, useLayoutEffect, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import {
  AlignStartVertical,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignEndHorizontal,
  Scaling,
  MoveHorizontal,
  MoveVertical,
  Settings2,
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  Bold,
  ChartColumn,
  ChartSpline,
  Check,
  ChevronDown,
  Copy,
  CopyPlus,
  ClipboardCopy,
  ClipboardPaste,
  Eye,
  FileDown,
  FileUp,
  FileMinus2,
  ImagePlus,
  LayoutGrid,
  LayoutTemplate,
  ListPlus,
  List,
  IndentDecrease,
  IndentIncrease,
  Grid3X3,
  SlidersVertical,
  TableProperties,
  Lock,
  LockOpen,
  Magnet,
  Maximize,
  PanelLeft,
  PanelBottomOpen,
  PencilLine,
  RectangleHorizontal,
  RectangleVertical,
  Redo2,
  RefreshCw,
  Table2,
  Trash2,
  Type,
  Undo2,
} from "lucide-react";
import { useI18n } from "./i18n";
import {
  constrain,
  continueTable,
  parseReportTemplate,
  reportItem,
  rotateLayout,
  sheetSize,
  type Alignment,
  type ItemKind,
  type ReportItem,
  type ReportLayout,
} from "./report-layout";
import { captureReports, reportTable, type ReportSource } from "./report-assets";
import type { Sample, Workspace } from "./types";
import { boundSpillover, spilloverLinks, spilloverItems, spilloverSources, spilloverLabel } from "./report-spillover";
import { reportFitSource } from "./report-fit-source";
import { FitReportStyle, plotColumns, ReportFitChart, ReportGrid, ReportMissing, ReportPlotStats } from "./ReportAnalysis";
import {
  alignmentGuides,
  enclosed,
  gateRowOrder,
  gateFields,
  gateKeys,
  reportColumnChoices,
  reportAxisChoices,
  reportPlotColumnsFor,
  toggleReportHierarchy,
  reportFits,
  type ReportFit,
  type Box,
} from "./report-analysis";
import { copySelection, reportClipboard, resolveSelection } from "./report-clipboard";
import { copyForOffice } from "./report-copy";
import type { StoredFit } from "./fit-record";
import { retainReportIdentity } from "./project-views";
import type { PlotStatisticsState } from "./PlotStatistics";
import { populations, requests, type HiddenStatistics } from "./PlotStatisticsData";
import { formatNumber } from "./display-number";
import { reportCells } from "./fit-report";
import { gateColumnNames } from "./report-selection";
import ReportGateFilter from "./ReportGateFilter";
import { reportGateHints } from "./report-gate-filter";
import ReportShape, { StrokeControls } from "./ReportShape";
import ReportContext, { reportPoint, type ReportPoint } from "./ReportContext";
import { bindReport, reportEditTarget, sameReportPlot } from "./report-bindings";
import {
  useReportTables,
  TableChooser,
  resolveTable,
  ReportTableItem,
  ReportTableEdit,
  type ReportTablesOptions,
  type TableDraft,
} from "./ReportTables";
import { reportFields, type TableBinding } from "./report-tables";
import { annotationFields } from "./annotation-fields";
import { needsOriginal, reportPlate, originalFields, resolveText, scopeFields, type TextFields } from "./report-fields";
import { useReportTextMenu } from "./ReportTextMenu";
import { textRange, type TextHistory, type TextRange, type TextUpdate } from "./report-text-edit";
import { ReportText, useOriginalFields } from "./ReportFields";
import { ReportBand, useReportBands } from "./ReportBands";
import "./styles/ReportEditor.css";
import "./styles/ReportObjects.css";
import { alignObjects, moveObjects, reportSnapOffset, pictureFrame, resizeObjects, editObjects, orderObjects, pasteObjects, pastePreview, nextPastePoint, pickedObjects, reportMenuAnchor, selectObjects, type ReportSelection } from "./report-objects";

type EditorHistory = ReportHistory & { text?: TextHistory };
type ToolbarMenu = "insert-page" | "selection" | SampleTableKind;
const tableActions = [
  ["gates", "Insert sample statistics", "插入样本门统计", TableProperties],
  ["matrix", "Insert compensation", "插入补偿矩阵", Grid3X3],
  ["gains", "Insert detector gains", "插入检测器增益", SlidersVertical],
] as const;
const paragraphActions = [
  ["bullets", "Toggle bullets", "项目符号", List],
  ["outdent", "Decrease indent", "减少缩进", IndentDecrease],
  ["indent", "Increase indent", "增加缩进", IndentIncrease],
] as const;
type Drag = {
  id: number;
  startX: number;
  startY: number;
  scale: number;
  resize?: string;
  selected: string[];
  initial: ReportLayout;
  latest?: ReportLayout;
};
const alignments = [
  ["left", "Left", "Align left", "左对齐", AlignStartVertical],
  ["right", "Right", "Align right", "右对齐", AlignEndVertical],
  ["top", "Top", "Align top", "顶端对齐", AlignStartHorizontal],
  ["bottom", "Bottom", "Align bottom", "底端对齐", AlignEndHorizontal],
  ["size", "Same size", "Make same size", "相同大小", Scaling],
  ["width", "Same width", "Make same width", "等宽", MoveHorizontal],
  ["height", "Same height", "Make same height", "等高", MoveVertical],
] as const;

// View only. Keep zero as the existing automatic width mode.
const fitPage = -1;
export type ReportView = {page: number; zoom: number};
export interface ReportEditorScope {
  key: string;
  name: string;
  initial: ReportLayout;
  startView?: ReportView;
  rememberView?: (view: ReportView) => void;
  readOnly?: boolean;
  draft?: boolean;
  preparedTable?: PreparedTable;
  auditRows?: readonly AuditRow[];
  auditDefaults?: AuditColumn[];
  save: (doc: ReportLayout) => boolean;
  register: (get: () => ReportLayout) => () => void;
}

const needsOwner = (kind: ItemKind) => !["audit", "picture", "box", "line", "vertical"].includes(kind);
const sourceLabel = (s: Sample) => [s.project_plate && reportPlate(s), s.location?.well, s.name, s.id].filter(Boolean).join(" · ");

export default function ReportEditor({
  scope,
  appearance,
  batchLayout,
  optionLibrary,
  reportTools,
  onExportPlots,
  tables,
  workspace,
  sample,
  enabled,
  paused,
  onEditPlot,
  pendingInsert,
  onInsertHandled,
  plotStats,
  fitRecords,
  onBlocked,
}: {
  scope?: ReportEditorScope;
  appearance?: ReportPlotOptions;
  batchLayout?: ReportLayout;
  optionLibrary?: ReturnType<typeof import("./ScopeTools").useScopeTools>;
  reportTools?: import("./ReportTools").ReportTools;
  onExportPlots?: ExportPlots;
  tables?: ReportTablesOptions;
  plotStats?: PlotStatisticsState;
  fitRecords?: readonly StoredFit[];
  onBlocked: (value: boolean) => void;
  workspace: Workspace;
  sample: Sample;
  enabled: boolean;
  paused: boolean;
  onEditPlot?: (sampleId: string, plotId: string) => void;
  pendingInsert?: ReportInsert;
  onInsertHandled?: () => void;
}) {
  const { t, locale } = useI18n(),
    zh = locale === "zh-CN";
  const paperTools = useContext(PaperPlotContext);
  const fitViews = useContext(FitReportStyle)?.views;
  const [paperPlot, setPaperPlot] = useState<PaperPosition & { itemId: string }>();
  const [refresh, bump] = useState(0);
  const [configuring, configure] = useState(false);
  const optionKey = sampleOptionKey(sample.id);
  const [initial] = useState(() => batchLayout ?? (scope ? scope.initial : reportTools?.read(sample.id)));
  const [editing, setLayout] = useState<ReportLayout>();
  const savedOptions = optionLibrary?.read(optionKey).options ?? sampleRules;
  const transferred = (editing ?? initial)?.appearance;
  const options = transferred === undefined ? savedOptions : { ...savedOptions, appearance: transferred ?? undefined };
  const plotAppearance = batchLayout || scope ? appearance : options.appearance;
  // A specimen's workspace may contain only a subset of the tubes in the source file.
  const registry = useReportTables(workspace, scope && tables ? { ...tables, snapshot: undefined } : tables,
    fitRecords, zh, enabled && !scope?.preparedTable, refresh, scope?.key);
  const [editingTable, editTable] = useState<TableDraft>();
  // Always replay the canvases after a visit to the plot, even if only
  // presentation options changed and the workspace object is unchanged.
  const [paintRevision, repaint] = useState(0);
  const { sources, pendingOverlays } = useMemo(() => {
    const pendingOverlays: HTMLElement[] = [];
    const sources = paused
      ? workspace.samples.map((sample) => ({ sample, plots: [] as ReportSource["plots"] }))
      : captureReports(batchLayout && !scope ? { ...workspace, samples: [sample] } : workspace,
          t("app.allEvents"), zh, plotAppearance, pendingOverlays);
    return { sources, pendingOverlays };
  }, [workspace, refresh, zh, paused, plotAppearance, batchLayout, !!scope, sample, paintRevision]);

  // An overlay query can outlive the grid's resize on return from a different
  // tube. Recapture from the live canvases when a pending tile actually paints.
  useLayoutEffect(() => {
    if (!enabled || paused || !pendingOverlays.length) return;
    let frame = 0;
    const ready = () => pendingOverlays.some(tile => tile.isConnected &&
      !!tile.dataset.overlayLayers && tile.dataset.reportUnavailable !== "true");
    function check() {
      if (frame || !ready()) return;
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          frame = 0;
          if (ready()) repaint(n => n + 1);
        });
      });
    }
    const observer = new MutationObserver(check);
    for (const tile of pendingOverlays) observer.observe(tile, {
      attributes: true, attributeFilter: ["data-report-unavailable", "data-overlay-layers"],
    });
    check();
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [enabled, paused, pendingOverlays]);
  const fits = useMemo(
    () => new Map(sources.map((s) => [s.sample.id, reportFits(s.sample, fitRecords ?? [], zh)])),
    [sources, fitRecords, zh],
  );
  // An ordinary editor opens on an editable draft. The Auto switch pins the
  // generated report and protects it until Manual is chosen explicitly.
  const [sampleAuto, setSampleAuto] = useState(false);
  const readOnly = !!scope?.readOnly || !!batchLayout || sampleAuto;
  const [insertId, chooseSource] = useState(sample.id);
  const summaries = useMemo(() => scope?.key === "@file" ? spilloverSources(workspace).sources : [],
    [scope?.key,workspace]);
  const byId = useMemo(() => {
    const map = new Map<string, ReportSource | undefined>();
    for (const s of sources) {
      if (scope && s.sample.id.startsWith("@unavailable:")) continue;
      map.set(s.sample.id, map.has(s.sample.id) ? undefined : s);
    }
    return map;
  }, [sources, !!scope]);
  // The insertion selector must never retarget an existing object, or a heading.
  const inserting = byId.get(scope ? insertId : sample.id);
  const fitList = inserting ? fits.get(inserting.sample.id) ?? [] : [];
  const ownerFor = (item: ReportItem, fallback: ReportSource) =>
    scope && needsOwner(item.kind) ? byId.get(item.ownerId ?? "") : fallback;
  const [includeStats, withStats] = useState(options.stats),
    [includeFits, withFits] = useState(false);
  const [blocked, setBlocked] = useState("");
  const [menu, setMenu] = useState<ReportPoint & {
    panel?: "columns" | "ordering" | "from-ordering" | "objects-file" | "from-file" | ToolbarMenu;
    trigger?: HTMLButtonElement;
  }>();
  const [shape, editShape] = useState<string>();
  const [fieldMenu, openFields] = useState<ReportPoint>();
  const [picker, setPicker] = useState("");
  // Use the immutable column list as the local history key. Undo and redo
  // recover the matching axis choices without storing them in a project.
  const [axisMemory] = useState(() => new WeakMap<string[], { id: string; hidden: HiddenStatistics }>());
  const auditRows = scope?.key === "@file" ? scope.auditRows : undefined;
  const [auditFilter, setAuditFilter] = useState<{ target?: string; columns: AuditColumn[] }>();
  const filterAudit = zh ? "筛选列…" : "Filter columns…";
  const insertAudit = zh ? "插入文件审计轨迹" : "Insert file audit trail";
  const [gateFilter, setGateFilter] = useState<string>();
  const replacing = useRef(false);
  const [guides, setGuides] = useState<{ x: number[]; y: number[] }>();
  const [box, drawBox] = useState<Box>();
  const [pasteAt, setPasteAt] = useState<ReportPoint>();
  const repeatPaste = useRef<{ x: number; y: number } | undefined>(undefined);
  const marquee = useRef<{ x: number; y: number; id: number; existing: string[]; hit?: string[]; at?: ReportPoint } | null>(
    null,
  );
  const source = sources.find((s) => s.sample.id === sample.id)!;
  const [columns, setColumns] = useState(options.perRow);
  const [includeGates, withGates] = useState(options.gates);
  const make = (
    s: ReportSource,
    n = columns,
    gates = includeGates,
    landscape = options.landscape,
    stats = includeStats,
    results = includeFits,
    rules: ScopeOptions = options,
  ): ReportLayout => {
    return sampleReportLayout(workspace, s.sample,
      { ...rules, perRow: n, gates, landscape, stats },
      s.plots, results ? fits.get(s.sample.id)?.map(f => f.key) : undefined,
      !!plotStats,
    );
  };
  const [firstLayout] = useState(() => initial ?? make(source));
  const layout = scope?.readOnly ? scope.initial : editing ?? firstLayout;
  const latest = useRef(layout);
  useLayoutEffect(() => { latest.current = layout; }, [layout]);
  useLayoutEffect(() => scope?.register(() => latest.current), [scope?.key, scope?.register]);
  const original = useRef<ReportLayout | undefined>(initial ? undefined : layout);
  const sampleManual = original.current !== layout;
  async function updateSampleOptions(rules: ScopeOptions, rebuild = false) {
    if (!optionLibrary || scope) return;
    // A transferred appearance travels with this document and its history.
    // Editing it must not change the destination's original automatic settings.
    if (sampleManual && !rebuild && transferred !== undefined) {
      commit({ ...layout, appearance: rules.appearance ?? null });
      return;
    }
    if (rebuild) rules = savedOptions;
    // Auto options regenerate an automatic document only. A manual page
    // keeps the exact same item identities and positions, including undo.
    const next = !sampleManual || rebuild ? make(source, rules.perRow, rules.gates, rules.landscape, rules.stats, rebuild ? false : includeFits, rules) : undefined;
    if (next && next.pages.length > 200) {
      optionLibrary.say(zh ? "超过 200 页，请减少内容" : "Over 200 pages. Reduce content.");
      return;
    }
    if (rebuild) {
      if (sampleManual && (!await askConfirmation(
        zh ? "将当前单管手动版式换成自动编排？" : "Replace the manual sample layout with an automatic layout?",
        { zh, owner: stage.current, title: zh ? "自动编排" : "Automatic layout", action: zh ? "替换" : "Replace", danger: true },
      ) || !currentReport())) return;
      try { if (sampleManual) reportTools?.record(sample.id, undefined); }
      catch(e) { optionLibrary.say(e instanceof Error ? e.message : String(e)); return; }
    } else if (!optionLibrary.change(optionKey, { options:rules, pinned:true })) return;
    if (next) {
      if (rebuild) {
        if (sampleManual) remember(layout);
        cancelInsert();
        showHeadings(false);
        setPreview(false);
        withFits(false);
        setSampleAuto(true);
      }
      original.current = next;
      setLayout(next); setColumns(rules.perRow); withGates(rules.gates); withStats(rules.stats);
      switchPage(0);
    }
  }
  function restoreOptions() {
    if (!optionLibrary) return;
    const defaults = optionLibrary.readDefault(optionKey);
    updateSampleOptions(sampleManual ? carryAppearance(defaults, options) : defaults);
  }
  const [pageIndex, go] = useState(scope?.startView?.page ?? 0);
  // Only the on-screen paper scales. Manual zoom remains fixed as the
  // insertion pane opens or the window resizes. PDF pages stay at 100%.
  const [fixedZoom, setZoom] = useState(batchLayout ? 100 : scope?.startView?.zoom ?? 0);
  const fit = fixedZoom === fitPage;
  const priorZoom = useRef(0);
  function changeZoom(value: number) {
    if (value === fitPage && !fit) priorZoom.current = fixedZoom;
    setZoom(value);
  }
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const paperZoom = ({ w, h }: { w: number; h: number }) => {
    if (fixedZoom > 0) return fixedZoom;
    const { width, height } = stageSize;
    if (!width || !height) return 70;
    const across = Math.floor(100 * (width - 2) / w);
    // Account for the page outline and the gap after the sheet.
    return fit ? Math.max(1, Math.min(100, across, Math.floor(100 * (height - 12) / h)))
      : Math.max(10, Math.min(70, across));
  };
  const zoom = paperZoom(sheetSize(layout.landscape));
  const [previewing, setPreview] = useState(false);
  const [previewPage, viewPreview] = useState(0);
  const preview = readOnly || previewing;
  const [panel, showPanel] = useState(!!pendingInsert);
  const [armed, arm] = useState<{ request:ReportInsert; workspace:Workspace }>();
  // Drop invalidated local placements if the report has been refreshed or the
  // project changed. An external transfer is scoped by its parent controller.
  const pending = armed?.workspace === workspace ? armed.request : pendingInsert;
  const showingSources = enabled && !paused && !preview && (panel || !!pending);
  const canInsert = enabled && !paused && !preview;
  const insertOwner = scope ? (showingSources ? undefined : insertId) : sample.id;
  const insertSources = useMemo(
    () => canInsert ? reportInsertSources(workspace, byId, insertOwner) : new Map<string,InsertOwner>(),
    [canInsert, workspace, byId, insertOwner],
  );
  // Make equal names unambiguous on the paper as well as in the picker.
  const repeatedNames = useMemo(() => {
    const seen = new Set<string>(), duplicate = new Set<string>();
    for (const {sample} of sources) {
      if (seen.has(sample.name)) duplicate.add(sample.name);
      seen.add(sample.name);
    }
    return duplicate;
  }, [sources]);
  const reportOnly = scope ? undefined : sample.id;
  const tableSources = useMemo(() => sampleTableSources(canInsert ? byId : new Map<string, ReportSource>(), reportOnly),
    [byId, canInsert, reportOnly]);
  const tableNames = useMemo(() => (["gates", "matrix", "gains"] as const).flatMap(kind => {
    if (!inserting || !tableSources[kind].includes(inserting)) return [];
    const table = reportTable(inserting.sample, kind, zh);
    return table?.rows.length ? [{kind, name: table.name}] : [];
  }), [inserting, tableSources, zh]);
  const pairedPlots = inserting && plotStats ? insertSources.get(inserting.sample.id)?.plots : undefined;
  const plotLabel = (entry: ReportSource["plots"][number]) => {
    const { plot } = entry.source;
    return inserting?.plots.some(p => p !== entry && p.source.plot.name === plot.name)
      ? plot.id + " · " + entry.label : entry.label;
  };
  // Sync the toolbar only after validating the source. Placement below always
  // resolves its own request again, independently of the dropdown value.
  useLayoutEffect(() => {
    if (scope && pending && insertBinding(insertSources, pending, !!plotStats))
      chooseSource(pending.sampleId);
  }, [scope?.key, pending, insertSources, !!plotStats]);
  const fromPanel = useRef<{request:ReportInsert; nonce:string; w:Workspace; doc:ReportLayout; page:number} | undefined>(undefined);
  const [accept, highlight] = useState(false);
  function cancelInsert() {
    arm(undefined);
    if(pendingInsert) onInsertHandled?.();
    fromPanel.current = undefined;
    highlight(false);
  }
  const [selected, setSelected] = useState<string[]>([]);
  const [editObject, markEditing] = useState("");
  function select(ids:string[]) {
    setPasteAt(undefined);
    repeatPaste.current = undefined;
    setSelected(ids);
    markEditing("");
    setPicker("");
  }
  const [past, setPast] = useState<EditorHistory[]>([]),
    [future, setFuture] = useState<EditorHistory[]>([]);
  const [locked, lock] = useState(false);
  const [snap, snapToGuides] = useState(true);
  const [headings, showHeadings] = useState(false);
  const fieldNames = [
    ...(scope ? scopeFields : []),
    ["sample", "Sample", "样本"],
    ["events", "Events", "事件数"],
    ["location", "Location", "位置"],
    ["page", "Page", "页码"],
    ["pages", "Pages", "总页数"],
    ["sampleId", "Sample ID", "样本 ID"],
    ["source", "Source name", "原始名称"],
    ["plate", "Plate", "孔板"],
    ["well", "Well", "孔位"],
    ["software", "Software", "软件"],
    ...originalFields,
    ...annotationFields(workspace.samples),
  ];
  const headingFields = useRef<Partial<Record<"header" | "footer", HTMLInputElement>>>({});
  const [appendOpen, showAppend] = useState(false);
  const [appendFilter, filterAppend] = useState("");
  const [included, include] = useState<string[]>([]);
  const [message, notify] = useState("");
  const bands = useReportBands(layout, commit, zh, () => showHeadings(false), notify, () => select([]), fieldNames, history);
  const localSession = useRef({});
  const clipContext = tables ?? { session: localSession.current };
  const transfer = reportClipboard(clipContext);
  const [, refreshClip] = useState(0);
  const drag = useRef<Drag | undefined>(undefined);
  const template = useRef<HTMLInputElement>(null),
    picture = useRef<HTMLInputElement>(null);
  const stage = useRef<HTMLDivElement>(null),
    textField = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const root = stage.current;
    if (fixedZoom > 0 || !root) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) setStageSize({ width, height });
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [fixedZoom]);
  useLayoutEffect(() => {
    if (!pending || !showingSources) return;
    const dialog = stage.current?.closest("dialog");
    if (!dialog) return;
    const cancel = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || !(e.target instanceof Element) || e.target.closest("dialog") !== dialog ||
          e.target.closest(".report-context")) return;
      e.preventDefault();
      e.stopPropagation();
      cancelInsert();
    };
    dialog.addEventListener("keydown", cancel, true);
    return () => dialog.removeEventListener("keydown", cancel, true);
  }, [pending, showingSources, onInsertHandled]);
  // Restore the caret at commit time. A deferred focus can redirect the next
  // keystroke into the previous field when switching from header to footer.
  const beforeTyping = useRef<TextRange>({ position: 0 });
  const insertedField = useRef<(TextUpdate & {
    element: HTMLInputElement | HTMLTextAreaElement;
  }) | null>(null);
  useLayoutEffect(() => {
    const pending = insertedField.current;
    insertedField.current = null;
    if (!pending) return;
    const { element, position, value } = pending;
    if (!element.isConnected || element.value !== value) return;
    element.focus({ preventScroll: true });
    element.setSelectionRange(position, pending.selectionEnd ?? position, pending.direction);
  });
  const resumeScroll = useRef<[number, number] | undefined>(undefined);
  useLayoutEffect(() => {
    if (paused || !enabled || !resumeScroll.current) return;
    const [x, y] = resumeScroll.current;
    resumeScroll.current = undefined;
    const frame = requestAnimationFrame(() => {
      stage.current?.scrollTo(x, y);
      stage.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [paused, enabled]);
  useLayoutEffect(() => {
    const root = stage.current;
    if (!root) return;
    const check = () => {
      const reason = root.querySelector<HTMLElement>("[data-report-blocked]")?.dataset.reportBlocked ?? "";
      setBlocked(reason);
      onBlocked(!!reason);
    };
    check();
    const observer = new MutationObserver(check);
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-report-blocked"],
    });
    return () => observer.disconnect();
  }, [onBlocked, paused, enabled]);
  const page = Math.min(pageIndex, layout.pages.length - 1),
    items = layout.pages[page];
  useLayoutEffect(() => {
    if (scope?.readOnly) scope.rememberView?.({page, zoom: fixedZoom});
  }, [scope?.readOnly, scope?.rememberView, page, fixedZoom]);
  useLayoutEffect(() => {
    setPasteAt(undefined);
    repeatPaste.current = undefined;
  }, [transfer, page, sample, workspace, preview, paused, enabled, pending, headings, layout.landscape, scope?.key]);
  const pasteFrames = useMemo(() =>
    pasteAt && transfer && !headings && !pending && !preview
      ? pastePreview(transfer.selection, pasteAt, layout.landscape) : [],
    [pasteAt, transfer, layout.landscape, headings, pending, preview]);
  const pickedIds = useMemo(()=>new Set(selected),[selected]);
  const firstPage = layout.pages.findIndex(rows => rows.some(r=>r.id===selected[0]));
  const active = layout.pages[firstPage]?.find(r => r.id === selected[0]);
  const liveReport = useRef({ workspace, sample, page, active, enabled, paused });
  useLayoutEffect(() => { liveReport.current = { workspace, sample, page, active, enabled, paused }; },
    [workspace, sample, page, active, enabled, paused]);
  const currentReport = () => !!stage.current?.isConnected && latest.current === layout &&
    liveReport.current.workspace === workspace && liveReport.current.sample === sample &&
    liveReport.current.page === page && liveReport.current.active === active &&
    liveReport.current.enabled && !liveReport.current.paused;
  const pickedPages = layout.pages.filter(rows=>rows.some(r=>pickedIds.has(r.id))).length;
  // Ordering works within each sheet. A selected block can move only if it
  // borders an unselected object in that direction on at least one sheet.
  const canMove = (step: 1 | -1) => !locked && !!active && layout.pages.some(rows =>
    rows.some((item, i) => pickedIds.has(item.id) && rows[i + step] && !pickedIds.has(rows[i + step].id))
  );
  const canRaise = canMove(1), canLower = canMove(-1);
  const orderDisabled = (dir: "front" | "forward" | "backward" | "back") =>
    dir === "front" || dir === "forward" ? !canRaise : !canLower;
  // Object shortcuts belong to the paper. Return focus after a toolbar
  // operation, without intercepting text, header or footer editing keys.
  function selectOnPaper(ids: string[]) {
    select(ids);
    stage.current?.focus({ preventScroll: true });
  }
  function selectAcross(similar = false) {
    selectOnPaper(selectObjects(layout, active, similar));
  }
  function arrange(next: ReportLayout) {
    if (next === layout || commit(next)) stage.current?.focus({ preventScroll: true });
  }
  const activeOwner = active && ownerFor(active, source);
  const activeSample = activeOwner?.sample;
  const size = sheetSize(layout.landscape);
  const multi = selected.length > 1 || firstPage !== page;
  const choices = useMemo(
    () =>
      scope ? [] : sources.filter(
        (s) =>
          s.sample.id !== sample.id &&
          (reportTools?.has(s.sample.id) || s.plots.length || s.sample.gates.length || fits.get(s.sample.id)?.length),
      ),
    [sources, fits, sample.id, reportTools, !!scope],
  );
  const remember = (before: ReportLayout, move?: PageMove, text?: TextHistory) => {
    setPast((rows) => [...rows.slice(-39), {layout: before, move, text}]);
    setFuture([]);
    notify("");
  };
  function persist(next: ReportLayout) {
    // The scope shell saves the registered layout on navigation or explicit save.
    if (readOnly) return false;
    // Never save a layout the project reader would have to discard.
    if (next.pages.length > 200 || next.pages.some(rows => rows.length > 120)) {
      notify(zh ? "每份报告最多 200 页，每页最多 120 项" : "Limit of 200 pages and 120 objects per page.");
      return false;
    }
    if (scope) return true;
    try {
      reportTools?.record(sample.id, original.current === next ? undefined : next);
      return true;
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e));
      return false;
    }
  }
  function commit(next: ReportLayout, move?: PageMove, text?: TextHistory) {
    if (!persist(next)) return false;
    remember(layout, move, text);
    setLayout(next);
    return true;
  }
  const updated = (rows: ReportItem[]) => ({
    ...layout,
    pages: layout.pages.map((p, i) => (i === page ? rows : p)),
  });
  function history(redo: boolean, fromText = false) {
    const step = (redo ? future : past).at(-1);
    if (!step) return;
    const input = textField.current;
    const targetText = fromText && step.text && step.text.item === active?.id && !multi
      ? step.layout.pages[page]?.find(r => r.id === active.id && r.kind === "text") : undefined;
    // Text shortcuts must not undo an unrelated edit on another item or page.
    if (fromText && (!targetText || !input)) return;
    if (!persist(step.layout)) return;
    const reverse = { layout, move: step.move, text: step.text };
    if (redo) {
      setFuture(future.slice(0, -1));
      setPast([...past, reverse]);
    } else {
      setPast(past.slice(0, -1));
      setFuture([...future, reverse]);
    }
    const target = historyDestination(step, redo, page);
    if (targetText && input && step.text) {
      insertedField.current = { element: input, value: targetText.text, ...(redo ? step.text.after : step.text.before) };
    } else if (step.move) switchPage(target);
    else { select([]); go(target); }
    setLayout(step.layout);
  }
  function paperHistory(redo: boolean) {
    history(redo);
    stage.current?.focus({ preventScroll: true });
  }
  function switchPage(index: number, retain = false) {
    go(index);
    if (retain && !readOnly) selectOnPaper(selected);
    else select([]);
    if (readOnly) {
      stage.current?.querySelector(`[data-page="${index}"]`)?.scrollIntoView({ block: "start" });
    } else stage.current?.scrollTo(0, 0);
  }
  function locateIssue() {
    const node = stage.current?.querySelector<HTMLElement>("[data-report-blocked]");
    const item = node?.closest<HTMLElement>(".paper-item");
    const sheet = node?.closest<HTMLElement>(".report-paper");
    if (!sheet || !node) return;
    const owner = Number(sheet.dataset.owner);
    if (owner === 0) {
      setPreview(false);
      switchPage(Number(sheet.dataset.page));
      if (item?.dataset.item) select([item.dataset.item]);
      else showHeadings(true);
    } else setPreview(true);
    requestAnimationFrame(() => (item ?? node).scrollIntoView({ block: "center", inline: "nearest" }));
  }
  function editPage(action: "before" | "after" | "delete") {
    const result = editReportPage(layout, page, action);
    if (!result || !commit(result.layout, result.move)) return;
    switchPage(result.move.to);
    stage.current?.focus({ preventScroll: true });
  }
  function patch(values: Partial<ReportItem>) {
    commit(editObjects(layout,selected,()=>values));
  }
  function bindTable(ref: TableBinding, target?: string) {
    const row = target ? items.find(r => r.id === target) : undefined;
    if (target && row?.kind !== "table") return;
    if (ref.uid && row?.table?.uid === ref.uid && ref.scope === row.table.scope) {
      registry.reload();
      return;
    }
    const catalog = editingTable?.catalog;
    const rollback = !scope && tables && !tables.snapshot && !tables.scope && !ref.saved && ref.settings &&
      catalog && !catalog.scope && catalog.independent === ref.scope
      ? retainReportIdentity(tables.session, catalog.source, catalog.linked) : undefined;
    if (!row) {
      if (!insert("table", "", ref)) rollback?.();
      return;
    }
    const next = { ...row, table: ref, ...(!editingTable?.initial ? { start: 0, columns: undefined } : {}) };
    if (!commit(updated(items.map(r => r === row ? next : r)))) rollback?.();
  }
  const tableMenu = (target?: string) => (
    <TableChooser
      registry={registry}
      currentReport={currentReport}
      sampleId={scope ? (target ? activeSample : inserting?.sample)?.id : undefined}
      replace={target}
      edit={editTable}
      bind={(ref) => bindTable(ref, target)}
      error={notify}
    />
  );
  function applyAudit(columns: AuditColumn[]) {
    if (!auditFilter || !auditRows || readOnly) return;
    const result = editAuditPages(layout, page, auditRows, columns, auditFilter.target);
    if (result === "missing") return notify(zh ? "文件审计记录不可用。" : "File audit records unavailable.");
    if (result === "pages") return notify(zh
      ? "审计表超出 200 页上限，请筛选列后重试。"
      : "Audit table exceeds the 200-page limit. Filter columns and retry.");
    if (result.doc === layout || !commit(result.doc)) return;
    switchPage(result.page);
    select([result.id]);
    requestAnimationFrame(() => stage.current?.focus({preventScroll:true}));
  }
  function insertSummary(index: number, calculated: boolean) {
    const summary = summaries[index];
    if (!summary || readOnly || !byId.has(summary.ownerId)) return;
    const additions = spilloverItems(summary,calculated,layout.landscape);
    if (!additions.length) return;
    const pages = layout.pages.slice();
    const top = items.reduce((end, item) => Math.max(end,item.y + item.h + 8),50);
    const fits = top + additions[0].h <= size.h - 46 && items.length < 120;
    const first = page + (fits ? 0 : 1);
    if (fits) pages[page] = [...items, {...additions[0],y:top}];
    if (pages.length + additions.length - Number(fits) > 200) {
      notify(zh ? "最多 200 页" : "Maximum 200 pages.");
      return;
    }
    pages.splice(page+1,0,...additions.slice(Number(fits)).map(item => [item]));
    if (!commit({ ...layout,pages })) return;
    if (pending) cancelInsert();
    switchPage(first);
    selectOnPaper([additions[0].id]);
  }
  function updateText(update: TextUpdate | undefined, typing = false) {
    const input = textField.current;
    if (!canInsert || !input || active?.kind !== "text" || multi || !activeOwner) return;
    if (!update) return notify(zh ? "最多 5000 个字符。" : "Limit of 5,000 characters.");
    const { value, ...after } = update;
    const before = typing ? beforeTyping.current : textRange(input);
    if (value !== active.text && !commit(editObjects(layout, selected, () => ({ text: value })),
        undefined, { item: active.id, before, after })) return;
    if (typing) beforeTyping.current = after;
    else if (value === active.text) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(after.position, after.selectionEnd ?? after.position, after.direction);
    } else insertedField.current = { element: input, ...update };
  }
  function insertField(name: string) {
    const input = textField.current;
    if (input) updateText(insertReportField(input.value, name, input.selectionStart, input.selectionEnd));
  }
  function formatParagraph(action: ParagraphCommand) {
    const input = textField.current;
    if (input) updateText(reportParagraph(input.value, input.selectionStart, input.selectionEnd, action));
  }
  const textMenu = useReportTextMenu({
    input: textField, layout, workspace, fields: fieldNames, zh, notify, insertField,
    item: canInsert && !multi && activeOwner && active?.kind === "text" ? active.id : undefined,
    update: updateText, history: redo => history(redo, true),
  });
  // Re-resolve the owner on every action. Changing the insertion source later
  // affects future actions only, never tables already placed on the page.
  function insertSampleTable(kind: SampleTableKind, owner?: ReportSource, point?: ReportPoint) {
    if (!canInsert || !owner || !tableSources[kind].includes(owner)) return;
    const { sample } = owner;
    const gains = sample.native_acquisition?.channel_gains;
    const count = kind === "gates" ? sample.gates.length
      : kind === "matrix" ? sample.compensation_state?.channels.length
      : gains?.status === "decoded" ? Object.keys(gains.value).length : 0;
    if (!count) return;
    const next = placeSampleTable(layout, page, kind, scope ? owner.sample.id : undefined, count, point);
    if (!next) return notify(zh ? "表格超出 200 页上限。" : "Table exceeds the 200-page limit.");
    if (!commit(next.layout)) return;
    if (pending) cancelInsert();
    setMenu(undefined);
    if (scope) chooseSource(owner.sample.id);
    if (next.page !== page) switchPage(next.page);
    selectOnPaper([next.id]);
    requestAnimationFrame(() =>
      stage.current?.querySelector('[data-first="true"]')?.scrollIntoView({ block: "nearest" }));
  }
  function insertPair(origin: ReportSource, text: string, point?: ReportPoint) {
    const match = insertSources.get(origin.sample.id)?.plots.find(p => p.key === text);
    if (!match || !plotStats || readOnly || locked) return;
    const next = placePlotPair(layout, page, text, scope ? origin.sample.id : undefined,
      populations([match.source]).length, plotColumns(match, plotStats).length, point);
    if (!next) return notify(zh ? "无法插入，请检查统计、页面空间及页数。" :
      "Cannot insert. Check statistics, page space and page count.");
    if (!commit(next.layout)) return;
    if (next.page !== page) switchPage(next.page);
    selectOnPaper([next.id]);
    requestAnimationFrame(() =>
      stage.current?.querySelector('[data-first="true"]')?.scrollIntoView({ block: "nearest" }));
    return true;
  }
  function insert(
    kind: ItemKind, text = "", binding?: TableBinding,
    placement?: {source: ReportSource; gateRows?:string[]; point?:ReportPoint},
    imageFrame?: { w: number; h: number },
  ) {
    const origin = placement?.source ?? inserting;
    if (readOnly || (needsOwner(kind) && !origin)) return;
    const table = origin && reportTable(origin.sample, kind, zh);
    const plotted = kind === "plotStats" ? origin?.plots.find((p) => p.key === text) : undefined;
    const rowCount = placement?.gateRows?.length ?? table?.rows.length ?? 0;
    const dims = imageFrame ?? (
      kind === "table"
        ? { w: size.w - 56, h: 248, size: 12, limit: 12 }
        : plotted
          ? {
              w: size.w - 56,
              h: Math.min(size.h - 104, Math.max(96, 48 + 20 * populations([plotted.source]).length)),
              limit: 1000,
              size: 11,
            }
          : kind === "fit"
            ? { w: size.w - 56, h: 368, size: 12 }
            : table
              ? {
                  w: size.w - 56,
                  h: Math.min(size.h - 104, 52 + 20 * rowCount),
                  limit: Math.min(1000, rowCount),
                  followGates: kind === "gates" ? true : undefined,
                  size: 11,
                }
              : kind === "box"
                ? { w: 240, h: 130 }
                : kind === "line"
                  ? { w: 280, h: 16 }
                  : kind === "vertical"
                    ? { w: 16, h: 220 }
                    : kind === "text"
                      ? text === "{signatureInfo}" || text === "{plateInfo}" || text === "{templateInfo}"
                        ? { w: size.w - 56, h: 56, size: 12 }
                        : { w: 320, h: 54, size: 16 }
                      : { w: placement && kind === "plot" ? 320 : 280, h: 290 });
    const next = reportItem(kind, { ...dims, text, ...(binding ? { table: binding } : {}),
      ...(scope && needsOwner(kind) ? { ownerId: origin?.sample.id } : {}),
      ...(placement?.gateRows ? {gateRows:placement.gateRows, followGates:false} : {}) });
    if (placement?.point) {
      const {x,y}=placement.point;
      const placed = constrain({...next,x,y},layout.landscape);
      if (!commit(updated([...items, placed]))) return;
      selectOnPaper([next.id]);
      return true;
    }
    // Start in an available space. When the sheet is full, keep the new
    // object selected and visible near the current scroll position.
    next.y = 56 + Math.round((stage.current?.scrollTop ?? 0) / (zoom / 100));
    const full = items.length >= 120;
    let placed = false;
    for (let y = 56; !full && y + next.h <= size.h - 46 && !placed; y += 16) {
      for (let x = 24; x + next.w <= size.w - 12; x += 16) {
        if (
          items.some(
            (i) => x < i.x + i.w + 4 && x + next.w + 4 > i.x && y < i.y + i.h + 4 && y + next.h + 4 > i.y,
          )
        )
          continue;
        next.x = x;
        next.y = y;
        placed = true;
        break;
      }
    }
    // Shapes may intentionally frame other objects. Without an explicit drop
    // point, a plot, table, picture or text must not cover previously placed data.
    const decoration = kind === "line" || kind === "vertical" || kind === "box";
    if (full || (!placed && items.length && !decoration)) {
      if (layout.pages.length >= 200) {
        notify(zh ? "最多 200 页" : "Maximum 200 pages.");
        return;
      }
      const pages = layout.pages.slice();
      pages.splice(page + 1, 0, [constrain({ ...next, x: 24, y: 54 }, layout.landscape)]);
      if (!commit({ ...layout, pages })) return;
      switchPage(page + 1);
      selectOnPaper([next.id]);
      return true;
    }
    const bounded = constrain(next, layout.landscape);
    if (!commit(updated([...items, bounded]))) return;
    selectOnPaper([next.id]);
    requestAnimationFrame(() =>
      stage.current?.querySelector('[data-first="true"]')?.scrollIntoView({ block: "nearest" }),
    );
    return true;
  }
  function place(request:ReportInsert,point?:ReportPoint) {
    if(!showingSources || locked || drag.current || marquee.current) return;
    const bound = insertBinding(insertSources,request,!!plotStats);
    if (!bound) return notify(zh ? "来源已不可用，请重新选择" : "Source unavailable. Choose another item.");
    if (point && items.length >= 120) return notify(zh ? "本页已满，请先插页" : "Page full. Insert a new page first.");
    if (request.kind === "matrix" || request.kind === "gains" || (request.kind === "gates" && !bound.gateRows))
      return insertSampleTable(request.kind, bound.source, point);
    if (request.kind === "plotWithStats" ? insertPair(bound.source, bound.text, point)
      : insert(request.kind,bound.text,undefined,{...bound,point})) {
      if (scope) chooseSource(bound.source.sample.id);
      cancelInsert();
      setMenu(undefined);
    }
  }
  function startInsert(e:DragEvent<HTMLButtonElement>,request:ReportInsert) {
    e.stopPropagation();
    if (!showingSources || locked || !insertBinding(insertSources,request,!!plotStats)) return e.preventDefault();
    const nonce = crypto.getRandomValues(new Uint32Array(4)).join("-");
    fromPanel.current = {request,nonce,w:workspace,doc:layout,page};
    e.dataTransfer.effectAllowed = "copy";
    e.dataTransfer.setData(insertMime,nonce);
  }
  function endInsert() {
    fromPanel.current = undefined;
    highlight(false);
  }
  function validDrag(e:DragEvent) {
    const d=fromPanel.current;
    return d && showingSources && !locked && d.w===workspace && d.doc===layout && d.page===page &&
      e.dataTransfer.types.includes(insertMime) ? d : undefined;
  }
  const copying = zh ? "正在复制…" : "Copying…";
  const officeRequest = useRef<{ layout: ReportLayout; selected: string[] } | undefined>(undefined);
  useLayoutEffect(() => {
    const request = officeRequest.current;
    if (request && (request.layout !== layout || request.selected !== selected)) {
      officeRequest.current = undefined;
      notify(value => value === copying ? "" : value);
    }
  }, [layout, selected, copying]);
  useLayoutEffect(() => {
    notify(value => value === copying ? "" : value);
    return () => { officeRequest.current = undefined; };
  }, [workspace, sample, page, preview, paused, enabled, headings, pending, copying]);
  const remove = () => {
    if (!active) return;
    const next = editObjects(layout, selected, () => null);
    if (!commit(next)) return;
    const empty: string[] = [];
    selectOnPaper(empty);
    return { layout: next, selected: empty };
  };
  function paste(clip?: ReportSelection, at?: { x: number; y: number }, duplicate=false, append=false) {
    if (!clip?.rows.length) return;
    const start = append ? layout.pages.length : duplicate ? clip.page : page;
    const rows = append && clip.rows.flat();
    const origin = rows ? { x:Math.min(...rows.map(r=>r.x)), y:Math.min(...rows.map(r=>r.y)) } : at;
    const added = pasteObjects(layout, clip, start, origin);
    if (!added) return notify(zh ? "无法粘贴 · 最多 200 页、每页 120 项" : "Cannot paste · 200 pages, 120 objects per page maximum");
    if (commit(added.layout)) {
      if (append) switchPage(start);
      selectOnPaper(added.selected);
      return added;
    }
  }
  async function pasteSelection(at = pasteAt) {
    const clip = reportClipboard(clipContext);
    if (!clip) return notify(zh ? "本项目还没有复制的报告对象" : "Copy a report object in this project first.");
    try {
      // Keep the original sources where possible. If they are outside
      // this report the user must explicitly review all new destinations.
      if (clip.portable && clip.selection.rows.some(page=>page.some(r=>{
        const id = r.ownerId ?? (needsOwner(r.kind) ? clip.sampleId : undefined);
        return id && (scope ? !byId.get(id) : !clip.sampleId && id !== sample.id);
      }))) {
        matchObjects(clip.portable,++readRequest.current,at);
        return;
      }
      // Resolve a private copy first. Only paste after the user approves the exact destination.
      let question: string | undefined;
      const data = resolveSelection(clip, sample, scope?.key, id => byId.get(id)?.sample, zh,
        (from, to) => {
          question = zh
            ? "将 " + from + " 的报告对象改为使用 " + sourceLabel(to) + " 的数据？"
            : "Use data from " + sourceLabel(to) + " for objects copied from " + from + "?";
          return true;
        });
      if (question) {
        const request = ++readRequest.current;
        if (!await askConfirmation(question, {
          zh, owner: stage.current, title: zh ? "粘贴报告对象" : "Paste report objects",
          action: zh ? "粘贴" : "Paste",
        }) || request !== readRequest.current || !currentReport() || reportClipboard(clipContext) !== clip) return;
      }
      if (data) {
        const added = paste(data, at ?? repeatPaste.current);
        if (added) repeatPaste.current = nextPastePoint(added.layout, added.selected);
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    }
  }
  // A newly revealed selection toolbar can move the paper between the two
  // clicks. Keep only a first click that lost its hit area to this reflow.
  const shiftedItem = useRef<ReportItem | undefined>(undefined);
  function pointerStart(e: PointerEvent<HTMLElement>, r: ReportItem) {
    if (e.button !== 0) return;
    if (readOnly) {
      if (e.currentTarget.parentElement?.dataset.owner !== "0") return;
      const index = Number(e.currentTarget.parentElement?.dataset.page);
      if (!Number.isInteger(index) || !layout.pages[index]) return;
      go(index);
      select(index === page && (e.ctrlKey || e.metaKey || e.shiftKey)
        ? selected.includes(r.id) ? selected.filter(id => id !== r.id) : [...selected,r.id]
        : [r.id]);
      stage.current?.focus({ preventScroll: true });
      return;
    }
    if (preview) return;
    e.preventDefault();
    e.stopPropagation();
    stage.current?.focus({ preventScroll: true });
    const toggle = e.ctrlKey || e.shiftKey || e.metaKey;
    const ids = toggle
      ? selected.includes(r.id)
        ? selected.filter((id) => id !== r.id)
        : [...selected, r.id]
      : selected.includes(r.id)
        ? selected
        : [r.id];
    select(ids);
    if (locked || toggle) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const scale = e.currentTarget.parentElement!.getBoundingClientRect().width / size.w;
    drag.current = {
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      scale,
      selected: ids,
      initial: layout,
      resize: (e.target as HTMLElement).closest<HTMLElement>("[data-edge]")?.dataset.edge,
    };
  }
  function startMarquee(e: PointerEvent<HTMLElement>) {
    if (preview || e.button !== 0 || marquee.current || drag.current) return;
    stage.current?.focus({ preventScroll: true });
    const bounds = e.currentTarget.getBoundingClientRect();
    const scale = size.w / bounds.width;
    const extend = e.ctrlKey || e.metaKey || e.shiftKey;
    const existing = extend ? selected : [];
    const at = transfer && !extend && !e.altKey && !pending && !headings && e.target === e.currentTarget
      ? reportPoint(e, size.w) : undefined;
    setPasteAt(undefined);
    marquee.current = {
      at,
      x: (e.clientX - bounds.left) * scale,
      y: (e.clientY - bounds.top) * scale,
      id: e.pointerId,
      existing,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function pointerMove(e: PointerEvent) {
    const current = marquee.current;
    if (current && current.id === e.pointerId) {
      const bounds = e.currentTarget.getBoundingClientRect();
      const scale = size.w / bounds.width;
      const { x, y } = current;
      const next = {
        x,
        y,
        w: (e.clientX - bounds.left) * scale - x,
        h: (e.clientY - bounds.top) * scale - y,
      };
      // Allow slight touch/stylus jitter without turning a tap into a marquee.
      if (current.at && !current.hit && Math.max(Math.abs(next.w), Math.abs(next.h)) < 2 * scale) return;
      drawBox(next);
      current.hit = [...new Set([...current.existing, ...enclosed(items, next)])];
      return;
    }
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const x = (e.clientX - d.startX) / d.scale, y = (e.clientY - d.startY) / d.scale;
    const edge = d.resize;
    const { dx, dy } = snap && !e.altKey
      ? reportSnapOffset(d.initial.pages[page], d.selected, edge, x, y, d.scale)
      : { dx: x, dy: y };
    const next = edge
      ? resizeObjects(d.initial, d.selected, edge, dx, dy)
      : moveObjects(d.initial, d.selected, dx, dy);
    d.latest = next;
    setGuides(alignmentGuides(next.pages[page], d.selected));
    setLayout(next);
  }
  function pointerEnd(cancel: boolean) {
    if (marquee.current) {
      if (!cancel) {
        const { hit, existing, at } = marquee.current;
        select(hit ?? existing);
        if (!hit && at) setPasteAt(at);
      }
      marquee.current = null;
      drawBox(undefined);
    }
    const start = drag.current?.initial, end = drag.current?.latest;
    drag.current = undefined;
    setGuides(undefined);
    if (!start) return;
    if (cancel) setLayout(start);
    else if (end && start !== end) { if (persist(end)) remember(start); else setLayout(start); }
  }
  function copy() {
    const node = stage.current;
    if (!node || !active) return;
    node.focus({ preventScroll: true });
    const request = officeRequest.current = { layout, selected };
    const current = () => officeRequest.current === request && stage.current === node && node.isConnected;
    let reason: string | undefined;
    try {
      const pick = pickedObjects(layout, selected);
      let portable: string | undefined;
      if (pick.rows.some(page => page.some(r => needsOwner(r.kind)))) {
        try { portable = objectFile(pick); }
        catch { /* A same-project selection can still use the original bindings. */ }
      }
      if (!copySelection(clipContext, pick, layout.landscape,
          scope?.name ?? sourceLabel(sample), scope ? undefined : sample, zh, portable)) return false;
    } catch (error) {
      // A missing binding must never turn a failed copy into a deletion.
      reason = error instanceof Error ? error.message : String(error);
    } finally {
      refreshClip(n => n + 1);
    }
    notify(copying);
    copyForOffice(node, current).then(
      format => {
        if (!current()) return;
        if (reason !== undefined) return notify((zh ? "仅复制到 Office · " : "Copied to Office only · ") + reason);
        if (format === "text") return notify(zh ? "已复制为文本" : "Copied as text");
        if (format === "image") return notify(zh ? "已复制为图片" : "Copied as image");
        notify(zh ? "已复制到剪贴板" : "Copied to clipboard");
      },
      () => {
        if (current()) notify(reason ?? (zh
          ? "无法写入系统剪贴板，仍可在报告内粘贴"
          : "Clipboard unavailable. Paste within this report."));
      },
    );
    return reason === undefined;
  }
  function cut() {
    if (!copy()) return;
    const next = remove();
    const request = officeRequest.current;
    if (!next || !request) {
      officeRequest.current = undefined;
      return;
    }
    // The cut itself changes the document and selection. Keep this action
    // current, but invalidate it on any subsequent selection or undo.
    Object.assign(request, next);
    notify(copying);
  }
  function fitSource(r: ReportItem) {
    const owner = ownerFor(r, source);
    const records = owner && fits.get(owner.sample.id)?.filter(f => f.key === r.text);
    return reportFitSource(fitViews, records?.length === 1 ? records[0].record : undefined,
      paperTools?.workspace, scope ? r.ownerId : workspace.active_id ?? undefined);
  }
  function fitIssue(reason: "missing" | "ambiguous") {
    return reason === "ambiguous" ? (zh ? "关联多张原图" : "Multiple source plots")
      : (zh ? "原图不可用" : "No available source plot");
  }
  function plotOwner(r: ReportItem) {
    const target = ownerFor(r, source);
    const p = target?.plots.find((p) => p.key === r.text);
    const id = target && p && reportEditTarget(
      target.sample, p.source.plot, p.source.sample.id, workspace.active_id, scope && !readOnly ? r.ownerId : undefined,
    );
    if (target && id) return { sampleId: target.sample.id, plotId: id };
  }
  function onPage(r: ReportItem) {
    if (readOnly || paused || !enabled || !onEditPlot || r.kind !== "plot") return;
    const target = plotOwner(r);
    return target && paperTools?.resolve(target.sampleId, target.plotId);
  }
  function editHere(r: ReportItem) {
    if (paperTools?.busy) return notify(zh ? "正在更新图…" : "Updating plots…");
    const target = onPage(r);
    if (!target) return editPlot(r);
    const anchor = Array.from(stage.current!.querySelectorAll<HTMLElement>(".paper-item"))
      .find((node) => node.dataset.item === r.id)?.querySelector("img");
    if (!anchor) return;
    setMenu(undefined);
    notify("");
    select([r.id]);
    setPaperPlot({ itemId: r.id, sampleId: target.sampleId, plotId: target.plotId, anchor });
  }
  const editSource = zh ? "编辑原图" : "Edit source plot";
  function editPlot(r: ReportItem) {
    if (!onEditPlot || paused || !enabled) return;
    if (paperTools?.busy) return notify(zh ? "正在更新图…" : "Updating plots…");
    const target = r.kind === "fit" ? fitSource(r) : plotOwner(r);
    if (target && !("sampleId" in target)) return notify(fitIssue(target.reason));
    if (!target) return notify(zh ? "请先选择当前样本的可用图" : "Choose an available plot from this sample.");
    const node = stage.current!;
    resumeScroll.current = [node.scrollLeft, node.scrollTop];
    select([r.id]);
    setMenu(undefined);
    notify("");
    onEditPlot(target.sampleId, target.plotId);
  }
  function openLiveSource() {
    if (!paperPlot || !active || multi || !sameReportPlot(active, paperPlot) || paperTools?.busy) return false;
    const target = onPage(active);
    if (!target || target.sampleId !== paperPlot.sampleId || target.plotId !== paperPlot.plotId) return false;
    // Use the normal source route so the manual draft, page and undo history
    // stay mounted. This does not replay a blocked edit in the worksheet.
    setPaperPlot(undefined);
    editPlot(active);
    return true;
  }
  function editItem(r: ReportItem) {
    select([r.id]);
    if (!ownerFor(r, source)) return;
    if (r.kind === "text") markEditing(r.id);
    if (r.kind === "audit") {
      setMenu(undefined);
      const columns = readAuditColumns(r.columns);
      if (columns && auditRows?.length) setAuditFilter({ target: r.id, columns });
      else notify(zh ? "文件审计记录不可用。" : "File audit records unavailable.");
      return;
    }
    if (r.kind === "table") {
      const draft = resolveTable(registry, r.table);
      setMenu(undefined);
      if (draft) editTable({ ...draft, target: r.id });
      else notify(zh ? "来源失效，请替换统计表。" : "Source unavailable. Replace the table.");
      return;
    }
    if (r.kind === "plot") return editHere(r);
    if (r.kind === "picture") {
      replacing.current = true;
      picture.current?.click();
    }
    if (["plotStats", "fit", "gates"].includes(r.kind)) setPicker(r.id);
    if (r.kind === "text") {
      requestAnimationFrame(() => {
        textField.current?.focus();
        textField.current?.select();
      });
    }
    if (["box", "line", "vertical"].includes(r.kind)) editShape(r.id);
  }
  function key(e: KeyboardEvent) {
    if (e.defaultPrevented || e.nativeEvent.isComposing ||
        (e.target as Element).closest("input,textarea,select,[contenteditable],.report-band-tools,.report-band-item,.report-band,.report-headings")) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    const pageTurn = k === "pagedown" || k === "pageup";
    const plain = !mod && !e.altKey && !e.shiftKey;
    if (preview && ((pageTurn && (readOnly || plain)) || (plain && (k === "home" || k === "end")))) {
      const target = k === "home" ? 0 : k === "end" ? sheetCount - 1 : sheet + (k === "pagedown" ? 1 : -1);
      if (target === sheet || target < 0 || target >= sheetCount) return;
      previewTo(target);
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.repeat && ((mod && ["x","c","v"].includes(k)) || k === "delete" || k === "backspace")) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (readOnly) {
      if (mod && k === "c" && active) copy();
      else if (mod && k === "a") select(items.map((r) => r.id));
      else return;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (preview) return;
    if ((drag.current || marquee.current) && k !== "escape") {
      e.preventDefault();
      return;
    }
    const directEdit = active && ["text", "gates", "plotStats", "table", "plot", "fit"].includes(active.kind);
    if (!mod && !e.altKey && (k === "contextmenu" || (e.shiftKey && k === "f10"))) {
      const anchor = reportMenuAnchor(items, selected);
      if (anchor) {
        const node = stage.current?.querySelector(
          '.report-paper[data-current=true] .paper-item[data-picked=true][data-item="' + CSS.escape(anchor.id) + '"]',
        );
        if (!node) return;
        const { left, bottom } = node.getBoundingClientRect();
        if (anchor.kind === "text" && !multi && editObject === anchor.id) textMenu.open(left, bottom);
        else setMenu({ item: anchor.id, x: anchor.x, y: anchor.y, left, top: bottom, panel: statsPanel(anchor.id) });
      } else if (!active && pasteAt && !pending && !headings) setMenu(pasteAt);
      else return;
    }
    else if (active && !multi && onEditPlot && !mod && !e.altKey && e.shiftKey && k === "enter" &&
             (active.kind === "plot" || active.kind === "fit")) editPlot(active);
    else if (active && !multi && ((!mod && k === "enter") || (plain && k === "f2" && directEdit))) editItem(active);
    else if (mod && (k === "z" || k === "y")) history(k === "y" || e.shiftKey);
    else if (mod && k === "a") selectAcross();
    else if (plain && k === "home" && page > 0) switchPage(0, true);
    else if (plain && k === "end" && page < layout.pages.length - 1) switchPage(layout.pages.length - 1, true);
    else if (k === "pagedown" && page + 1 < layout.pages.length) switchPage(page + 1,true);
    else if (k === "pageup" && page > 0) switchPage(page - 1,true);
    else if (mod && active && (k === "c" || k === "x")) {
      if (k === "x") cut(); else copy();
    } else if (mod && k === "v") pasteSelection();
    else if (k === "delete" || k === "backspace") remove();
    else if (k === "escape" && (drag.current || active || marquee.current || pasteAt)) {
      pointerEnd(true);
      select([]);
    } else if (!locked && active && ["arrowleft", "arrowright", "arrowup", "arrowdown"].includes(k)) {
      const step = e.shiftKey ? 10 : 1;
      const next = moveObjects(layout, selected,
        k === "arrowleft" ? -step : k === "arrowright" ? step : 0,
        k === "arrowup" ? -step : k === "arrowdown" ? step : 0,
      );
      if (next !== layout) commit(next);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }
  const reset = async (n = columns, gates = includeGates, stats = includeStats, results = includeFits) => {
    if (sampleManual && (!await askConfirmation(
      zh ? "按当前选项重排并替换手动版式？" : "Rebuild and replace the manual layout?",
      { zh, owner: stage.current, title: zh ? "重新编排" : "Rebuild layout", action: zh ? "替换" : "Replace", danger: true },
    ) || !currentReport())) return;
    if (!commit({
      ...make(source, n, gates, layout.landscape, stats, results),
      header: layout.header,
      footer: layout.footer,
      bands: layout.bands,
    })) return;
    setColumns(n);
    withGates(gates);
    withStats(stats);
    withFits(results);
    switchPage(0);
  };
  const invalid = zh ? "模板格式无效或文件过大" : "Invalid or oversized layout template";
  function saveTemplate() {
    try {
      saveSampleTemplate(sampleTemplate(layout, options), sample, zh, notify);
    } catch {
      notify(invalid);
    }
  }
  // Both file operations are asynchronous. A stale picker or read must not
  // write over a newer edit, another page, or a different sample.
  const readRequest = useRef(0);
  useLayoutEffect(() => () => { readRequest.current++; },
    [workspace, sample, layout, page, selected, preview, paused, enabled, locked, headings, pending]);
  async function readTemplate(file: File) {
    const request = ++readRequest.current;
    try {
      if (file.size > 16_000_000) throw Error();
      const next = parseReportTemplate(await file.text());
      if (request === readRequest.current && commit(bindReport(next, sample, "import"))) switchPage(0);
    } catch {
      if (request === readRequest.current) notify(invalid);
    }
  }
  const [linkRequest, showLinks] = useState<{
    id:number; raw:string; at:ReportPoint; slots:LinkSlot[]; targets:LinkTarget[];
  }>();
  function currentLinks(s:Sample=sample, selected?:ReportItem[]) {
    const tables=selected?.flatMap(i=>i.table?.settings && (!scope || i.ownerId===s.id) ? [i.table] : []);
    return [...localReportLinks(s,fits.get(s.id) ?? [],registry,tables), ...spilloverLinks(summaries,s.id,zh)];
  }
  const [objectRequest, matchSources] = useState<{
    id:number; at?:ReportPoint; plan:ObjectPlan; targets:ObjectTarget[];
  }>();
  function objectFile(pick: ReportSelection) {
    const items=pick.rows.flat();
    if (scope) return exportScopeObjects(pick,layout.landscape,workspace.samples,zh,s=>currentLinks(s,items),scope.key==="@file");
    const needed = pick.rows.some(page => page.some(item => item.kind === "fit" || item.kind === "table"));
    return exportReportObjects(pick,layout.landscape,sample,zh,needed ? currentLinks(sample,items) : []);
  }
  function matchObjects(raw:string, id:number, at?:ReportPoint) {
    const plan = objectPlan(raw,zh);
    if (plan.fileOnly && scope?.key!=="@file")
      throw Error(zh ? "请在文件报告中插入自动补偿矩阵。" : "Insert auto compensation in a file report.");
    const members = scope ? workspace.samples : [sample];
    if (plan.parts.length > members.length)
      throw Error(zh ? "目标报告的样本数不足，请选择更大的范围。" : "Too few target samples. Choose a broader report scope.");
    const needed = plan.parts.some(p => p.slots.length);
    const targets = members.filter(s=>byId.get(s.id)).map(s => ({
      sample:s, label:sourceLabel(s), links:needed ? currentLinks(s) : [],
    }));
    matchSources({id,at,plan,targets});
  }
  useLayoutEffect(() => () => { readRequest.current++; }, [registry.catalogs,fitRecords]);
  useLayoutEffect(() => {
    if (objectRequest && readRequest.current !== objectRequest.id) {
      matchSources(undefined);
      notify(zh ? "报告或数据已更新，请重新指定样本。" : "Report or sources changed. Match samples again.");
    }
    if (linkRequest && readRequest.current !== linkRequest.id) {
      showLinks(undefined);
      notify(zh ? "报告或数据已更新，请重新选择模板。" : "Report or sources changed. Choose the template again.");
    }
  });
  function finishLinks(selected: LinkTarget[]) {
    if (!linkRequest || readRequest.current !== linkRequest.id) return;
    try {
      const data = importReportObjects(linkRequest.raw, sample, zh, selected);
      showLinks(undefined);
      paste(data,linkRequest.at);
    } catch (error) {
      showLinks(undefined);
      notify(error instanceof Error ? error.message : invalid);
    }
  }
  function saveObjects() {
    try {
      const pick = pickedObjects(layout, selected);
      const raw = objectFile(pick);
      const a = document.createElement("a");
      a.download = "CytoGlint-objects.json";
      a.href = URL.createObjectURL(new Blob([raw], { type: "application/json" }));
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    } catch (error) {
      notify(error instanceof Error ? error.message : invalid);
    }
  }
  function loadObjects(at: ReportPoint) {
    const request = ++readRequest.current;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/json,.json";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file || request !== readRequest.current) return;
      try {
        if (file.size > 16_000_000) throw Error(invalid);
        const raw = await file.text();
        if (request !== readRequest.current) return;
        if (scope || isScopeObjects(raw)) {
          matchObjects(raw,request,at);
          return;
        }
        const slots = reportObjectSlots(raw,zh);
        if (slots.length) {
          showLinks({id:request, raw, at, slots, targets:currentLinks()});
          return;
        }
        const data = importReportObjects(raw, sample, zh);
        const n = data.rows.flat().length;
        const target = sourceLabel(sample);
        if (await askConfirmation(zh
          ? "插入 " + n + " 个对象并使用「" + target + "」的数据？文字和图片原样保留。"
          : "Insert " + n + " objects using data from " + target + "? Text and pictures stay as saved.", {
            zh, owner: stage.current, title: zh ? "插入报告对象" : "Insert report objects",
            action: zh ? "插入" : "Insert",
          }) && request === readRequest.current && currentReport()) paste(data, at);
      } catch (error) {
        if (request === readRequest.current) notify(error instanceof Error ? error.message : invalid);
      }
    };
    input.click();
  }
  // Decoding may finish after an edit, navigation or a second import. An old
  // request must not restore a previous layout or replace a different picture.
  const pictureRequest = useRef(0);
  useLayoutEffect(() => () => { pictureRequest.current++; }, [layout, page, selected, preview, paused, enabled]);
  function addPicture(file: File) {
    const request = ++pictureRequest.current;
    const replace = replacing.current;
    const fail = () => notify(zh ? "请选择不超过 3 MB 的 PNG 或 JPEG" : "Choose a PNG or JPEG up to 3 MB");
    if (!["image/png", "image/jpeg"].includes(file.type) || file.size > 3_000_000) return fail();
    const reader = new FileReader();
    reader.onerror = fail;
    reader.onload = async () => {
      const image = new Image();
      image.src = String(reader.result);
      try {
        await image.decode();
        if (request !== pictureRequest.current) return;
        if (replace) {
          if (active?.kind === "picture" && !multi) patch({ text: image.src });
        } else {
          insert("picture", image.src, undefined, undefined, pictureFrame(image.naturalWidth, image.naturalHeight));
        }
      } catch {
        fail();
      }
    };
    reader.readAsDataURL(file);
  }
  const printable = (s: ReportSource) =>
    reportTools?.has(s.sample.id) || !!s.plots.length ||
    !!(s.sample.gates.length && includeGates) ||
    !!(includeFits && fits.get(s.sample.id)?.length);
  const append = useMemo(
    () =>
      choices
        .filter((s) => included.includes(s.sample.id) && printable(s))
        .map((owner) => ({ owner, doc: reportTools?.read(owner.sample.id) ?? {
          ...make(owner, columns, includeGates, layout.landscape),
          header: layout.header,
          footer: layout.footer,
          bands: layout.bands,
        } })),
    [choices, included, columns, includeGates, includeStats, includeFits, layout.landscape, layout.header, layout.footer, layout.bands, reportTools],
  );
  const query = appendFilter.trim().toLocaleLowerCase();
  const matches = query
    ? choices.filter(({sample:s}) => [s.name, s.id, s.location?.well, reportPlate(s)].some(v => v?.toLocaleLowerCase().includes(query)))
    : choices;
  const selectedPlot = activeOwner?.plots.find((p) => p.key === active?.text);
  const activeFits = (activeSample && fits.get(activeSample.id)) ?? [];
  const selectedFit = activeFits.find((p) => p.key === active?.text);
  const fitTarget = !multi && onEditPlot && active?.kind === "fit" ? fitSource(active) : undefined;
  const sourceAction = fitTarget && fitTarget.reason !== "ready" ? fitIssue(fitTarget.reason) : editSource;
  const sourceDisabled = paperTools?.busy || (fitTarget ? fitTarget.reason !== "ready" : !selectedPlot);
  const sourceShortcut = active?.kind === "plot" || fitTarget?.reason === "ready" ? "Shift+Enter" : undefined;
  function objectTitle(r: ReportItem, bound?: ReportSource) {
    if (preview) return;
    if (r.kind === "audit") return zh ? "双击筛选列" : "Double-click to filter columns";
    if (r.kind === "table") return zh ? "双击编辑统计表" : "Double-click to edit table";
    if (!onEditPlot) return;
    const shortcut = zh ? "Shift+双击编辑原图" : "Shift+double-click for the source plot";
    if (r.kind === "fit") {
      const fields = zh ? "双击选择显示项" : "Double-click for fields";
      if (r.id !== active?.id || !fitTarget) return fields;
      const info = fitTarget.reason === "ready" ? shortcut : fitIssue(fitTarget.reason);
      return [fields, info].join(" · ");
    }
    if (r.kind !== "plot") return;
    if (fitViews?.has(r.text) || bound?.plots.find(p => p.key === r.text)?.overlayLayers)
      return zh ? "双击编辑原图" : "Double-click to edit the source plot";
    return [zh ? "双击编辑" : "Double-click to edit", shortcut].join(" · ");
  }
  const tableFields = useMemo(() => {
    if (!active?.table) return [];
    const draft = resolveTable(registry, active.table);
    return draft?.initial ? reportFields(draft.catalog.source, draft.initial, registry.l) : [];
  }, [registry.catalogs, active?.table]);
  const storedAxes = active?.columns && axisMemory.get(active.columns);
  const hiddenAxes = storedAxes && storedAxes.id === active?.id ? storedAxes.hidden : {};
  const fields =
    active?.kind === "table"
      ? tableFields
      : active?.kind === "gates" && activeSample
        ? Object.entries(gateColumnNames).map(([id, names]) => ({ id, title: names[zh ? 1 : 0] }))
        : active?.kind === "plotStats" && plotStats && selectedPlot
          ? plotColumns(selectedPlot, plotStats, active.columns, true, hiddenAxes)
          : active?.kind === "fit" && selectedFit
            ? reportCells(selectedFit.result, zh).map((c) => ({ id: c.key, title: c.label }))
            : [];
  const statsBox = active?.kind === "gates" || active?.kind === "plotStats";
  const currentColumns = active?.columns ?? (active?.kind === "plotStats" && selectedPlot && plotStats
    ? plotColumns(selectedPlot, plotStats) : fields).map(f => f.id);
  const choosing = active && !multi && (picker === active.id || (menu && statsBox));
  function selectColumns(columns: string[], hidden: HiddenStatistics = hiddenAxes) {
    if (active?.kind === "plotStats") {
      if (requests(columns).percentiles.length > 16)
        return notify(zh ? "最多可选 16 个额外百分位。" : "At most 16 additional percentiles.");
      const saved = { ...hidden };
      for (const axis of ["x", "y"] as const)
        if (columns.some(id => id.startsWith(axis + "."))) delete saved[axis];
      if (saved.x || saved.y) axisMemory.set(columns, { id: active.id, hidden: saved });
    }
    patch({ columns });
  }
  const axisChoices = choosing && active.kind === "plotStats" && selectedPlot && plotStats
    ? reportAxisChoices(currentColumns, hiddenAxes, selectedPlot.source.plot.kind === "histogram")
      .map(({ axis, checked, next, hidden }) => ({
        id: "axis-" + axis, checked, disabled: !next,
        title: axis.toUpperCase() + (zh ? " 轴统计" : " axis statistics"),
        action: () => { if (next) selectColumns(next, hidden); },
      })) : [];
  const columnChoices = choosing ? [
    ...axisChoices,
    ...reportColumnChoices(fields, currentColumns).map(({ id, title, checked, next }) => ({
      id, title, checked, disabled: !next.length, action: () => selectColumns(next),
    })),
  ] : [];
  function statsPanel(id?: string) {
    return id && id === picker && statsBox && columnChoices.length ? "columns" : undefined;
  }
  const hierarchyChange = menu && active?.kind === "gates" && activeSample
    ? toggleReportHierarchy(activeSample, active) : undefined;
  const filterRows = activeSample && active?.kind === "gates"
    ? [{ name: zh ? "筛选行…" : "Filter rows…", action: () => setGateFilter(active.id) }]
    : [];
  function closeMenu() {
    setMenu(undefined);
    (menu?.trigger ?? stage.current)?.focus({ preventScroll: true });
  }
  function applyPlotColumns() {
    if (!active || active.kind !== "plotStats" || !plotStats || !selectedPlot) return;
    // Bind each statistics box to its own owner, even when plot titles coincide.
    // A histogram has no Y statistics. Leave boxes with no usable columns alone.
    let changed = 0;
    let skipped = 0;
    const pages = layout.pages.map(rows => rows.map(item => {
      if (item.kind !== "plotStats" || item.id === active.id) return item;
      const plot = ownerFor(item, source)?.plots.find(p => p.key === item.text);
      const columns = plot && reportPlotColumnsFor(currentColumns, plot.source.plot.kind === "histogram");
      if (!columns || plotColumns(plot, plotStats, columns).length !== columns.length) {
        skipped++;
        return item;
      }
      if (item.columns?.length === columns.length && item.columns.every((id, i) => id === columns[i])) return item;
      changed++;
      return { ...item, columns };
    }));
    if (!changed || commit({ ...layout, pages })) notify(zh
      ? `已更新 ${changed} 个图下统计框，跳过 ${skipped} 个`
      : `Plot statistics updated ${changed}, skipped ${skipped}`);
  }
  const reports = [{ owner: source, doc: layout }, ...(sampleAuto ? [] : append)];
  let sheetCount = 0;
  const sheetOffsets = reports.map(({doc}) => {
    const start = sheetCount;
    sheetCount += doc.pages.length;
    return start;
  });
  const sheet = preview && !readOnly ? Math.min(previewPage, sheetCount - 1) : page;
  function viewSheet(index: number) {
    if (!readOnly) viewPreview(index);
    else if (index !== page) {
      go(index);
      // Automatic reports select/copy only objects on the current sheet.
      select([]);
    }
  }
  const viewport = useReportViewport(stage, enabled && !paused && !batchLayout, preview, sheet, zoom, viewSheet, fit);
  function previewTo(index: number) {
    viewSheet(index);
    viewport.show(index);
    stage.current?.focus({preventScroll:true});
  }
  function togglePreview() {
    if (pending) cancelInsert();
    if (!preview) viewPreview(page);
    else if (sheet < layout.pages.length && sheet !== page) {
      go(sheet);
      select([]);
    }
    setPreview(!preview);
  }
  const draftNotice=scope && (scope.draft || layout!==scope.initial) ? (zh?"未签署报告草稿":"Unsigned report draft") : undefined;
  const originalFor = useOriginalFields(workspace, reports, tables?.snapshot, enabled && !paused, refresh, scope?.name,draftNotice);
  // Scoped selections are not sample report overrides. Only expose plots whose
  // display key matches their recorded owner and current captured plot.
  const exported = useMemo(() => {
    if (!scope) return;
    const grouped = new Map<ReportSource, ReportItem[]>();
    for (const rows of layout.pages) for (const item of rows) {
      if (item.kind !== "plot") continue;
      const owner = byId.get(item.ownerId ?? "");
      if (!owner) continue;
      const plots = grouped.get(owner);
      if (plots) plots.push(item);
      else grouped.set(owner, [item]);
    }
    return [...grouped].map(([owner, plots]) => ({ owner, doc: { pages: [plots] } }));
  }, [layout.pages, byId, !!scope]) ?? reports;
  const button = (name: string, icon: React.ReactNode, click: () => void, disabled = false) => (
    <button title={name} aria-label={name} onClick={click} disabled={disabled}>
      {icon}
    </button>
  );
  const pageLimit = layout.pages.length >= 200;
  const emptyReport = !layout.pages.some(rows => rows.length);
  const beforeLabel = zh ? "在前面插页" : "Insert page before";
  const afterLabel = zh ? "在后面插页" : "Insert page after";
  const allLabel = zh ? "全选" : "Select all";
  const objectActions = menu ? [
    ...(active ? [
      { name: zh ? "剪切" : "Cut", shortcut: "Ctrl+X", action: cut },
      { name: zh ? "复制" : "Copy", shortcut: "Ctrl+C", action: copy },
    ] : []),
    { name: zh ? "粘贴" : "Paste", shortcut: "Ctrl+V", action: () => pasteSelection(menu), disabled: !transfer },
    ...(!headings ? [{
      name: zh ? "对象模板" : "Object template", expand: true,
      initial: menu.panel === "from-file", action: () => setMenu({ ...menu, panel: "objects-file" }),
    }] : []),
    ...(active ? [{ name: zh ? "删除" : "Delete", shortcut: "Delete", action: remove }] : []),
  ] : [];
  const quickTable = menu?.panel === "gates" || menu?.panel === "matrix" || menu?.panel === "gains"
    ? menu.panel : undefined;
  function tableButton([kind, en, cn, Icon]: typeof tableActions[number]) {
    const action = zh ? cn : en;
    const disabled = !tableSources[kind].length && !(kind === "matrix" && summaries.length);
    const label = disabled ? action + (zh ? " · 无可用数据" : " · No available data") : action;
    const open = (trigger: HTMLButtonElement) => {
      const { left, bottom } = trigger.getBoundingClientRect();
      setMenu({ panel: kind, trigger, left, top: bottom, x: 0, y: 0 });
    };
    return <button key={kind} type="button" disabled={disabled} data-insert-table={kind}
      title={label} aria-label={action} aria-haspopup={scope ? "menu" : undefined}
      aria-expanded={scope ? quickTable === kind : undefined}
      onClick={e => !scope ? insertSampleTable(kind, inserting)
        : quickTable === kind ? closeMenu() : open(e.currentTarget)}
      onKeyDown={e => {
        if (!scope || e.key !== "ArrowDown") return;
        e.preventDefault();
        e.stopPropagation();
        open(e.currentTarget);
      }}>
      <Icon size={14} aria-hidden />{scope && <ChevronDown size={10} aria-hidden />}
    </button>;
  }
  function menuArrow(panel: ToolbarMenu, title: string, disabled: boolean) {
    const expanded = menu?.panel === panel;
    function open(trigger: HTMLButtonElement) {
      const { left, bottom } = trigger.parentElement!.getBoundingClientRect();
      setMenu({ panel, trigger, left, top: bottom, x: 0, y: 0 });
    }
    return <button type="button" disabled={disabled} aria-label={title} title={title}
      data-report-menu={panel} aria-haspopup="menu" aria-expanded={expanded}
      onClick={e => expanded ? closeMenu() : open(e.currentTarget)}
      onKeyDown={e => {
        if (e.key !== "ArrowDown") return;
        e.preventDefault();
        e.stopPropagation();
        open(e.currentTarget);
      }}><ChevronDown aria-hidden size={13} /></button>;
  }
  return (
    <section className="report-editor" data-pdf-missing={!scope && !batchLayout && !sampleManual &&
      missingAutoSource(workspace, sample, options, source.plots.map(p=>p.key)) || undefined} data-owner={sample.id} data-scope={scope?.key} data-readonly={readOnly}>
      {enabled && !preview && !paused && objectRequest &&
        <ScopeObjectDialog plan={objectRequest.plan} targets={objectRequest.targets} zh={zh}
          scoped={!!scope} file={scope?.key==="@file"} page={page} layout={layout} cancel={()=>matchSources(undefined)} insert={(data,append)=>{
            if (objectRequest.id !== readRequest.current) return;
            matchSources(undefined);
            paste(data,objectRequest.at,false,append);
          }}/>}
      {enabled && !preview && !paused && linkRequest &&
        <ReportLinkDialog slots={linkRequest.slots} targets={linkRequest.targets}
          owner={sourceLabel(sample)} zh={zh} cancel={()=>showLinks(undefined)} insert={finishLinks}/>}
      {enabled && !readOnly && editingTable && (
        <ReportTableEdit
          registry={registry}
          draft={editingTable}
          close={() => editTable(undefined)}
          accept={(ref) => bindTable(ref, editingTable.target)}
        />
      )}

      {enabled && !batchLayout && (
        <style>{`@media print {
          @page { size:A4 ${layout.landscape ? "landscape" : "portrait"}; margin:4mm; }
          @page ffPortrait { size:A4 portrait; margin:4mm; }
          @page ffLandscape { size:A4 landscape; margin:4mm; }
          .report-paper[data-direction="portrait"] { page: ffPortrait; }
          .report-paper[data-direction="landscape"] { page: ffLandscape; }
        }`}</style>
      )}
      {configuring && !scope && optionLibrary && <>
        <ReportOptions w={workspace} samples={[sample]} kind="sample" manual={sampleManual}
          zh={zh} value={options} change={updateSampleOptions}
          onSaveDefault={() => optionLibrary.saveDefault(optionKey, options, sampleManual)}
          onRestoreDefault={restoreOptions}
          onFactory={async () => {
            if (await optionLibrary.saveDefault(optionKey, options, sampleManual, true, currentReport) && currentReport())
              restoreOptions();
          }}
          onApplyAll={() => optionLibrary.applyAll(optionKey, {options}, sampleManual, currentReport)} />
        {optionLibrary.feedback && <aside className="sr-status report-actions" role="status">{optionLibrary.feedback}</aside>}
      </>}
      <div className="report-actions editor-tools report-layout-tools" role="group" aria-label={zh ? "报告工具" : "Report tools"}>
        <div className="report-toolset">
          {!scope && !batchLayout && optionLibrary && reportTools && (
            <ReportMode zh={zh} auto={sampleAuto} rebuildSample={sampleManual}
              onAuto={() => updateSampleOptions(options, true)}
              onManual={() => {
                select([]);
                setSampleAuto(false);
              }}/>
          )}
          {!scope && optionLibrary && <button className="sr-options" aria-pressed={configuring}
            title={zh?"报告选项":"Report options"} aria-label={zh?"报告选项":"Report options"}
            onClick={()=>{optionLibrary.say(""); configure(v=>!v);}}><Settings2 size={14}/></button>}
          {!readOnly && <button className="report-preview" title={preview ? (zh ? "编辑" : "Edit") : zh ? "打印预览" : "Print preview"} aria-pressed={preview} onClick={togglePreview}>
            {preview ? <PencilLine size={14} aria-hidden/> : <Eye size={14} aria-hidden/>}
            {preview ? (zh ? "编辑" : "Edit") : zh ? "打印预览" : "Print preview"}
          </button>}
          {preview && <>
            <ReportPageNumber page={sheet} count={sheetCount} zh={zh} jump={previewTo}/>
            {readOnly && button(zh ? "复制到 Office" : "Copy to Office", <ClipboardCopy size={14} />, copy, !active || !!blocked)}
          </>}
          {!preview && <button type="button" className="report-insert-panel" aria-expanded={showingSources}
            title={zh?"插入面板":"Insert panel"} onClick={()=>{if(showingSources)cancelInsert();showPanel(!showingSources);}}>
            <PanelLeft size={14} />{zh?"插入面板":"Insert panel"}</button>}
          <ReportPlotExport workspace={workspace} session={scope ? undefined : tables?.session} zh={zh}
            origin="layout" ownerIds={exported.map(({owner})=>owner.sample.id)} enabled={enabled && !paused}
            items={layoutPlots(exported)} onExportPlots={onExportPlots} />
        </div>
        {!preview && (
          <>
            {scope ? (
              <div className="report-toolset">
                <label className="report-insert-owner">
                  {zh ? "样本" : "Sample"}
                  <select
                    aria-label={zh ? "来源样本" : "Source sample"}
                    title={inserting && sourceLabel(inserting.sample)}
                    value={inserting?.sample.id ?? ""}
                    onChange={e => {
                      if (pending) cancelInsert();
                      chooseSource(e.target.value);
                    }}
                  >
                    {!inserting && <option value="" disabled>{zh ? "请选择样本" : "Choose a sample"}</option>}
                    {sources.map(s => byId.get(s.sample.id) === s &&
                      <option key={s.sample.id} value={s.sample.id}>{sourceLabel(s.sample)}</option>)}
                  </select>
                </label>
                {button(zh ? "刷新图" : "Refresh plots", <RefreshCw size={14} />, () => bump(n => n + 1))}
              </div>
            ) : <div className="report-toolset" role="group" aria-label={zh ? "自动编排" : "Auto layout"}>
              <button onClick={() => reset()} aria-label={zh ? "重新编排" : "Rebuild layout"}
                title={zh ? "按当前选项重新编排" : "Rebuild with the selected options"}>
                <LayoutGrid size={14} aria-hidden/>
              </button>
              <select
                className="report-columns"
                aria-label={zh ? "每行图数" : "Plots per row"}
                value={columns}
                onChange={(e) => reset(Number(e.target.value))}
              >
                {[1, 2, 3, 4].map((i) => (
                  <option key={i} value={i}>
                    {i} {zh ? "图 / 行" : "per row"}
                  </option>
                ))}
              </select>
              <button
                aria-label={zh ? "附门统计" : "Include gates"}
                title={zh ? "自动编排时附门统计" : "Include gate statistics in auto layout"}
                aria-pressed={includeGates}
                disabled={!sample.gates.length}
                onClick={() => reset(columns, !includeGates)}
              >
                <Table2 size={14} aria-hidden/><span className="report-detail">{zh ? "门统计" : "Gates"}</span>
              </button>
              <button
                aria-label={zh ? "附图下统计" : "Include plot stats"}
                title={zh ? "自动编排时附图下统计" : "Include plot statistics in auto layout"}
                disabled={!source.plots.length || !plotStats}
                aria-pressed={includeStats}
                onClick={() => reset(columns, includeGates, !includeStats)}
              >
                <ChartColumn size={14} aria-hidden/><span className="report-detail">{zh ? "图下统计" : "Plot stats"}</span>
              </button>
              <button
                aria-label={zh ? "附拟合" : "Include fits"}
                title={zh ? "自动编排时附拟合结果" : "Include fits in auto layout"}
                disabled={!sources.some((s) => fits.get(s.sample.id)?.length)}
                aria-pressed={includeFits}
                onClick={() => reset(columns, includeGates, includeStats, !includeFits)}
              >
                <ChartSpline size={14} aria-hidden/><span className="report-detail">{zh ? "拟合" : "Fits"}</span>
              </button>
              {button(zh ? "刷新图" : "Refresh plots", <RefreshCw size={14} />, () => bump((n) => n + 1))}
            </div>}
            <div className="report-toolset">
              <button type="button" className="report-object-paste" aria-label={zh ? "粘贴报告对象" : "Paste report objects"}
                title={(zh ? "粘贴报告对象" : "Paste report objects") + " · Ctrl+V" +
                  (transfer ? " · " + transfer.name + " (" + transfer.count + ")" +
                    (zh ? " · 单击纸面空白处指定位置，Esc 取消" : " · Click blank paper to position, Esc to cancel") : "")}
                disabled={!transfer || !!pending || headings} onClick={() => pasteSelection()}>
                <ClipboardPaste size={14} aria-hidden />
              </button>
              <button className="report-orientation" onClick={() => commit(rotateLayout(layout))}
                title={zh ? "切换页面方向" : "Change page orientation"}>
                {layout.landscape ? <RectangleHorizontal size={14} aria-hidden/> : <RectangleVertical size={14} aria-hidden/>}
                {layout.landscape ? (zh ? "横向" : "Landscape") : zh ? "纵向" : "Portrait"}
              </button>
              <button className="report-headings-toggle" title={zh ? "页眉页脚" : "Header & footer"} aria-pressed={headings} onClick={() => {
                if (!headings) { cancelInsert(); select([]); }
                showHeadings(!headings);
              }}>
                <LayoutTemplate size={14} aria-hidden/>{zh ? "页眉页脚" : "Header & footer"}
              </button>
            </div>
            {!scope && <div className="report-toolset" role="group" aria-label={zh ? "报告模板" : "Report template"}>
              <span className="report-tool-caption">{zh ? "模板" : "Template"}</span>
              {reportTools && <>
                <button className="rt-copy" title={zh ? "复制报告模板" : "Copy report template"}
                  aria-label={zh ? "复制报告模板" : "Copy report template"} onClick={() => {
                    try {
                      reportTools.copy(sample.id,layout);
                      notify(zh ? "已复制报告模板" : "Report template copied");
                    } catch(e) { notify(e instanceof Error ? e.message : String(e)); }
                  }}><CopyPlus size={14}/></button>
                <button className="rt-paste" title={zh ? "粘贴报告模板" : "Paste report template"}
                  aria-label={zh ? "粘贴报告模板" : "Paste report template"} disabled={!reportTools.canPaste}
                  onClick={() => reportTools.paste([sample.id],undefined,next => {
                    commit(next);
                    switchPage(0);
                  })}><ClipboardPaste size={14}/></button>
              </>}
              <button
                className="report-save-template"
                aria-label={zh ? "导出模板" : "Save template"}
                title={zh ? "导出模板 · 拟合需同时保存项目，重开后重新计算" : "Save template · Keep the project to recalculate fits on reopen"}
                onClick={saveTemplate}
              >
                <FileDown size={14} />
              </button>
              {button(zh ? "导入模板" : "Load template", <FileUp size={14} />, () => template.current?.click())}
              <input
                type="file"
                hidden
                ref={template}
                accept="application/json,.json"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void readTemplate(file);
                }}
              />
            </div>}
          </>
        )}
        <div className="report-toolset report-view-options">
          {!sampleAuto && choices.length > 0 && (
            <button className="report-append" aria-expanded={appendOpen}
              aria-label={(zh ? "批量打印" : "Batch print") + " (" + reports.length + ") · " + (zh ? "附加报告" : "Append reports")}
              title={zh ? "选择其他样本报告，随当前报告一起打印" : "Choose other sample reports to print with this one"}
              onClick={() => { showAppend(!appendOpen); filterAppend(""); }}>
              <ListPlus size={15} aria-hidden/>{zh ? "附加报告" : "Append reports"}
              {!!append.length && <b>+{formatNumber(append.length, 0)}</b>}
            </button>
          )}
          <button type="button" className="report-fit-page" aria-pressed={fit}
            aria-label={zh ? "显示整页" : "Fit page"}
            title={fit ? (zh ? "恢复缩放" : "Restore zoom") : (zh ? "显示整页" : "Fit page")}
            onClick={() => {
              changeZoom(fit ? priorZoom.current : fitPage);
              stage.current?.focus({ preventScroll: true });
            }}>
            <Maximize size={14} aria-hidden />
          </button>
          <select
            aria-label={zh ? "页面缩放" : "Page zoom"}
            title={(fit ? (zh ? "整页 · " : "Fit page · ") : fixedZoom ? "" : (zh ? "自动缩放 · " : "Auto zoom · ")) + zoom + "%"}
            value={fixedZoom}
            onChange={(e) => changeZoom(Number(e.target.value))}
          >
            <option value={0}>{zh ? "自动" : "Auto"}</option>
            <option value={fitPage}>{zh ? "整页" : "Fit"}</option>
            {[40, 55, 70, 85, 100, 125, 150].map((i) => (
              <option key={i} value={i}>
                {i}%
              </option>
            ))}
          </select>
        </div>
      </div>
      {!sampleAuto && appendOpen && (
        <div className="report-actions editor-tools report-additions" role="group" aria-label={zh ? "附加报告" : "Append reports"}>
          <div className="report-append-options">
            <b>{zh ? "随当前报告打印" : "Print with this report"}</b>
            <span aria-live="polite">{formatNumber(append.length,0)} / {formatNumber(choices.length,0)}</span>
            {choices.length > 6 && <input type="search" value={appendFilter}
              aria-label={zh ? "查找样本" : "Find sample"} placeholder={zh ? "样本或孔位" : "Sample or well"}
              onChange={e => filterAppend(e.target.value)} />}
            <button disabled={!included.length} onClick={() => include([])}>{zh ? "清空" : "Clear"}</button>
            {choices.some(s => !s.plots.length && s.sample.plots.some(p => p.visible)) &&
              <small>{zh ? "需附图时，请在主界面开启“跨样本”。" : "Enable Compare in the workspace to include plots."}</small>}
          </div>
          <div className="report-append-list">
            {!matches.length && <small>{zh ? "无匹配样本" : "No matching samples"}</small>}
            {matches.map(s => {
              const checked = included.includes(s.sample.id) && printable(s);
              const name = s.sample.name + " · " + s.sample.id;
              const details = [
                reportTools?.has(s.sample.id) && (zh ? "自定义" : "Custom"),
                formatNumber(s.plots.length,0) + (zh ? " 图" : " plots"),
                includeGates && formatNumber(s.sample.gates.length,0) + (zh ? " 门" : " gates"),
                includeFits && formatNumber(fits.get(s.sample.id)?.length ?? 0,0) + (zh ? " 拟合" : " fits"),
              ].filter(Boolean).join(" · ");
              return (
                <button key={s.sample.id} title={name + " · " + details}
                  aria-label={name + " · " + details} disabled={!printable(s)} aria-pressed={checked}
                  onClick={() => include(checked ? included.filter(i => i !== s.sample.id) : [...included,s.sample.id])}>
                  {checked && <Check size={13} aria-hidden/>}
                  <span>{s.sample.name}</span><small>{details}</small>
                </button>
              );
            })}
          </div>
        </div>
      )}
      {headings && !preview && (
        <div className="report-actions editor-tools report-headings">
          {(["header", "footer"] as const).map((key, i) => (
            <div key={key} className="report-heading-field" onFocus={()=>bands.select(key)}>
              <label>
                {i ? (zh ? "页脚" : "Footer") : zh ? "页眉" : "Header"}
                <input
                  ref={(node) => {
                    if (node) headingFields.current[key] = node;
                    else delete headingFields.current[key];
                  }}
                  value={layout[key]}
                  maxLength={300}
                  onChange={(e) => commit({ ...layout, [key]: e.target.value })}
                />
              </label>
              <select
                aria-label={
                  i
                    ? zh
                      ? "页脚插入字段"
                      : "Insert footer field"
                    : zh
                      ? "页眉插入字段"
                      : "Insert header field"
                }
                value=""
                onChange={(e) => {
                  const input = headingFields.current[key];
                  if (!input) return;
                  const text = layout[key],
                    token = e.target.value;
                  const start = input.selectionStart ?? text.length,
                    end = input.selectionEnd ?? start;
                  const value = text.slice(0, start) + token + text.slice(end);
                  if (value.length > 300) return;
                  insertedField.current = { element: input, position: start + token.length, value };
                  commit({ ...layout, [key]: value });
                }}
              >
                <option value="" disabled>
                  {zh ? "插入字段" : "Insert field"}
                </option>
                {fieldNames.map(([name, en, cn]) => (
                  <option value={"{" + name + "}"} key={name}>
                    {zh ? cn : en}
                  </option>
                ))}
                <option value="{page} / {pages}">{zh ? "页码 / 总页数" : "Page / Pages"}</option>
              </select>
            </div>
          ))}
        </div>
      )}
      {headings && !preview && !locked && bands.tools}
      {!preview && (
        <div className="report-actions editor-tools report-insert-tools" role="group" aria-label={zh ? "页面与对象" : "Pages and objects"}>
          <div className="report-toolset" role="group" aria-label={zh ? "页面" : "Pages"}>
            <ReportPageNumber page={page} count={layout.pages.length} zh={zh} jump={index => {
              switchPage(index, true);
              stage.current?.focus({preventScroll:true});
            }}/>
            <span className="report-split">
              {button(afterLabel, <PanelBottomOpen size={14} />, () => editPage("after"), pageLimit)}
              {menuArrow("insert-page", zh ? "插页选项" : "Insert page options", pageLimit)}
            </span>
            {button(
              zh ? "删除页面" : "Delete page",
              <FileMinus2 size={14} />,
              () => editPage("delete"),
              layout.pages.length === 1,
            )}
          </div>
          <div className="report-toolset report-insert" role="group" aria-label={zh ? "插入" : "Insert"}>
            <span className="report-tool-caption">{zh ? "插入" : "Insert"}</span>
            <select
              className="report-add-plot"
              disabled={!inserting?.plots.length && !fitList.length}
              value=""
              aria-label={zh ? "插图" : "Insert plot"}
              onChange={(e) => {
                const key = e.target.value;
                if (!inserting) return;
                if (key.startsWith("pair:")) return insertPair(inserting, key.slice(5));
                if (key.startsWith("fit:")) return insert("fit", key.slice(4));
                insert("plot", key);
              }}
            >
              <option disabled value="">
                {zh ? "图" : "Plot"}
              </option>
              {!!pairedPlots?.length && (
                <optgroup label={zh ? "图及统计" : "Plot and statistics"} disabled={locked}>
                  {pairedPlots.map(p =>
                    <option key={p.key} value={"pair:" + p.key}>{plotLabel(p)}</option>)}
                </optgroup>
              )}
              {!!inserting?.plots.length && <optgroup label={zh ? "仅图" : "Plot only"}>
                {inserting.plots.map(p => <option key={p.key} value={p.key}>{plotLabel(p)}</option>)}
              </optgroup>}
              {!!fitList.length && <optgroup label={zh ? "拟合图及结果" : "Fit chart and results"}>
                {fitList.map(f => <option key={f.key} value={"fit:" + f.key}>{f.label}</option>)}
              </optgroup>}
            </select>
            <select
              className="report-add-stats"
              aria-label={zh ? "插入图下统计" : "Insert plot statistics"}
              value=""
              disabled={!plotStats || !inserting?.plots.length}
              onChange={(e) => insert("plotStats", e.target.value)}
            >
              <option value="" disabled>
                {zh ? "图下统计" : "Plot stats"}
              </option>
              {inserting?.plots.map(p => <option key={p.key} value={p.key}>{plotLabel(p)}</option>)}
            </select>
            <select
              className="report-add-fit"
              aria-label={zh ? "插入拟合结果" : "Insert fit result"}
              title={zh ? "仅当前样本已收敛的有效结果" : "Current converged results for this sample only"}
              value=""
              disabled={!fitList.length}
              onChange={(e) => insert("fit", e.target.value)}
            >
              <option value="" disabled>
                {zh ? "拟合结果" : "Fit result"}
              </option>
              {fitList.map((f) => (
                <option key={f.key} value={f.key}>
                  {f.label}
                </option>
              ))}
            </select>
            <span className="report-sample-tables" role="group" aria-label={zh ? "样本表格" : "Sample tables"}>
              {tableActions.map(tableButton)}
            </span>
            {inserting && tableMenu()}
            {auditRows && <button type="button" className="report-insert-audit"
              aria-label={insertAudit} title={insertAudit} disabled={!auditRows.length}
              onClick={() => setAuditFilter({ columns: scope?.auditDefaults ?? defaultAuditColumns })}>
              <Table2 size={14} aria-hidden/>{zh ? "审计轨迹" : "Audit trail"}
            </button>}
            <span className="report-text-tools">
              <button disabled={!inserting} onClick={() => insert("text", zh ? "文字" : "Text")}><Type size={14} aria-hidden/>{zh ? "文字" : "Text"}</button>
              <button type="button" disabled={!inserting} className="report-new-field"
                aria-label={zh ? "插入动态文字" : "Insert dynamic text"}
                title={zh ? "插入动态文字" : "Insert dynamic text"} aria-haspopup="menu"
                aria-expanded={!!fieldMenu && !fieldMenu.item}
                onClick={e => {
                  const { left, bottom } = e.currentTarget.getBoundingClientRect();
                  openFields({left,top:bottom,x:0,y:0});
                }}><ChevronDown size={13} aria-hidden/></button>
            </span>
            <select
              className="report-add-object"
              aria-label={zh ? "插入对象" : "Insert object"}
              value=""
              onChange={(e) => {
                const key = e.target.value;
                if (key === "gates" || key === "matrix" || key === "gains") return insertSampleTable(key, inserting);
                if (key === "signatureInfo" || key === "plateInfo" || key === "templateInfo") return insert("text", "{" + key + "}");
                if (!key.startsWith("spill:")) return insert(key as ItemKind);
                const [,index,basis] = key.split(":");
                insertSummary(Number(index), basis === "calculated");
              }}
            >
              <option value="" disabled>
                {zh ? "表格与形状" : "Tables & shapes"}
              </option>
              {tableNames.map(({kind, name}) => (
                <option key={kind} value={kind}>{name}</option>
              ))}
              {!!summaries.length && <optgroup label={zh ? "自动补偿" : "Auto compensation"}>
                {summaries.flatMap((source,index) =>
                  [false,true].map(calculated => {
                    const key = "spill:" + index + (calculated ? ":calculated" : ":current");
                    return <option key={key} value={key}>{spilloverLabel(source,calculated,zh)}</option>;
                  }))}
              </optgroup>}
              {inserting && <option value="plateInfo">{zh ? "孔板信息" : "Plate information"}</option>}
              {inserting && <option value="signatureInfo">{zh ? "签名信息" : "Signature information"}</option>}
              {inserting && <option value="templateInfo">{zh ? "实验模板" : "Experiment template"}</option>}
              <option value="box">{zh ? "矩形" : "Rectangle"}</option>
              <option value="line">{zh ? "横线" : "Horizontal line"}</option>
              <option value="vertical">{zh ? "竖线" : "Vertical line"}</option>
            </select>
            {button(zh ? "插入图片" : "Insert picture", <ImagePlus size={14} />, () => {
              replacing.current = false;
              picture.current?.click();
            })}
            <input
              type="file"
              ref={picture}
              hidden
              accept="image/png,image/jpeg"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) addPicture(file);
              }}
            />
          </div>
          <div className="report-toolset report-edit-tools" role="group" aria-label={zh ? "编辑" : "Edit"}>
            <span className="report-split">
              <button type="button" className="report-select-all" disabled={emptyReport}
                onClick={() => selectAcross()}>{allLabel}</button>
              {menuArrow("selection", zh ? "选择选项" : "Selection options", emptyReport)}
            </span>
            {button(zh ? "撤销" : "Undo", <Undo2 size={14} />, () => paperHistory(false), !past.length)}
            {button(zh ? "重做" : "Redo", <Redo2 size={14} />, () => paperHistory(true), !future.length)}
            {button(
              zh ? "复制对象" : "Duplicate objects",
              <Copy size={14} />,
              () => paste(pickedObjects(layout,selected), undefined, true),
              !active,
            )}
            <button onClick={copy} disabled={!active}
              aria-label={zh ? "复制到 Office" : "Copy to Office"} title={zh ? "复制到 Office" : "Copy to Office"}>
              <ClipboardCopy size={14} aria-hidden/>Office
            </button>
            {button(zh ? "删除对象" : "Delete objects", <Trash2 size={14} />, remove, !active)}
            <button type="button" className="report-snap" disabled={locked} aria-pressed={snap}
              aria-label={zh ? "吸附到参考线" : "Snap to guides"}
              title={zh ? "吸附到参考线 · 按住 Alt 自由拖动" : "Snap to guides · Hold Alt to drag freely"}
              onClick={() => { snapToGuides(!snap); stage.current?.focus({ preventScroll: true }); }}>
              <Magnet size={14} aria-hidden />
            </button>
            <button type="button" className="report-lock" aria-pressed={locked}
              title={locked ? (zh ? "解除锁定" : "Unlock position") : zh ? "锁定位置" : "Lock position"}
              aria-label={locked ? (zh ? "解除锁定" : "Unlock position") : zh ? "锁定位置" : "Lock position"}
              onClick={() => {
                if (pending) cancelInsert();
                lock(!locked);
                stage.current?.focus({ preventScroll: true });
              }}>
              {locked ? <Lock size={14} /> : <LockOpen size={14} />}
            </button>
          </div>
        </div>
      )}
      {!preview && active && (
        <div className="report-actions editor-tools edit-selection">
          {scope && !multi && needsOwner(active.kind) && (
            <span className="report-item-owner" title={activeSample && sourceLabel(activeSample)}>
              {activeSample ? sourceLabel(activeSample) : zh ? "来源缺失" : "Missing sample"}
            </span>
          )}
          {!multi && active.kind === "audit" && (
            <button type="button" className="report-audit-filter" disabled={!auditRows?.length}
              onClick={() => editItem(active)}>{filterAudit}</button>
          )}
          {!multi && active.kind === "text" && (
            <>
              <textarea
                onFocus={()=>markEditing(active.id)}
                key={active.id}
                ref={textField}
                onSelect={e => { beforeTyping.current = textRange(e.currentTarget); }}
                onKeyDown={e => {
                  beforeTyping.current = textRange(e.currentTarget);
                  textMenu.key(e);
                }}
                onContextMenu={e => {
                  e.preventDefault();
                  textMenu.open(e.clientX, e.clientY);
                }}
                aria-label={zh ? "编辑文字" : "Edit text"}
                aria-keyshortcuts="Shift+F10"
                rows={Math.min(3, active.text.split("\n", 3).length)}
                maxLength={5000}
                value={active.text}
                onChange={e => updateText({ value: e.target.value, ...textRange(e.target) }, true)}
              />
              <select
                aria-label={zh ? "插入字段" : "Insert field"}
                value=""
                onChange={(e) => insertField(e.target.value)}
              >
                <option value="" disabled>
                  {zh ? "插入字段" : "Insert field"}
                </option>
                {fieldNames.map(([name, en, cn]) => (
                  <option value={name} key={name}>
                    {zh ? cn : en}
                  </option>
                ))}
              </select>
              <button aria-pressed={active.bold} title={zh ? "粗体" : "Bold"} aria-label={zh ? "粗体" : "Bold"}
                onClick={() => patch({ bold: !active.bold })}>
                <Bold size={14} />
              </button>
              <ReportFont item={active} zh={zh} patch={patch}/>
              <span className="report-paragraph" role="group" aria-label={zh ? "段落" : "Paragraph"}>
                {paragraphActions.map(([action, en, cn, Icon]) => (
                  <button key={action} type="button" title={zh ? cn : en} aria-label={zh ? cn : en}
                    data-paragraph={action} disabled={!activeOwner} onClick={() => formatParagraph(action)}>
                    <Icon size={14} aria-hidden />
                  </button>
                ))}
              </span>
              <select
                aria-label={zh ? "字号" : "Font size"}
                value={active.size}
                onChange={(e) => patch({ size: Number(e.target.value) })}
              >
                {[10, 12, 14, 16, 20, 24, 32, 40, 48, 64].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </>
          )}
          {!multi && active.kind === "plot" && activeOwner && (
            <select
              value={active.text}
              aria-label={zh ? "替换图" : "Replace plot"}
              onChange={(e) => patch({ text: e.target.value })}
            >
              {!activeOwner.plots.some((p) => p.key === active.text) && (
                <option value="" disabled>
                  {zh ? "选择图" : "Select plot"}
                </option>
              )}
              {activeOwner.plots.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.label}
                </option>
              ))}
            </select>
          )}
          {!multi && onPage(active) && (
            <button className="report-edit-here" disabled={paperTools?.busy} onClick={()=>editHere(active)}>
              {zh?"图内编辑":"Edit in report"}
            </button>
          )}
          {!multi && onEditPlot && (fitTarget || (selectedPlot && ["plot", "plotStats"].includes(active.kind))) && (
            <button className="report-edit-plot" data-fit-source={fitTarget?.reason} onClick={() => editPlot(active)}
              disabled={sourceDisabled} aria-keyshortcuts={sourceShortcut}
              title={fitTarget?.reason === "ready"
                ? [editSource, fitTarget.sampleId, fitTarget.plotId, sourceShortcut].join(" · ") : sourceShortcut ?? sourceAction}>
              {sourceAction}
            </button>
          )}
          {!multi && active.kind === "picture" && (
            <button
              onClick={() => {
                replacing.current = true;
                picture.current?.click();
              }}
            >
              {zh ? "替换图片" : "Replace picture"}
            </button>
          )}
          {!multi && activeOwner && ["fit", "plotStats"].includes(active.kind) && (
            <select
              aria-label={zh ? "替换数据源" : "Replace data source"}
              value={active.text}
              onChange={(e) => patch({ text: e.target.value, columns: undefined, start: 0 })}
            >
              <option value="" disabled>
                {zh ? "选择数据源" : "Select data source"}
              </option>
              {(active.kind === "fit" ? activeFits : activeOwner.plots).map((item) => (
                <option value={item.key} key={item.key}>
                  {item.label}
                </option>
              ))}
            </select>
          )}
          {!multi && activeOwner && fields.length > 0 && (
            <button
              aria-pressed={picker === active.id}
              onClick={() => setPicker(picker === active.id ? "" : active.id)}
            >
              {zh ? "显示项" : "Fields"}
            </button>
          )}
          {!multi && ["line", "box", "vertical"].includes(active.kind) &&
            <StrokeControls item={active} zh={zh} apply={patch}/>}
          {!multi && activeSample && active.kind === "table" && (
            <>
              <button onClick={() => editItem(active)}>
                {active.table?.uid
                  ? zh
                    ? "编辑来源表"
                    : "Edit source table"
                  : zh
                    ? "编辑统计表"
                    : "Edit report table"}
              </button>
              {tableMenu(active.id)}
              <button
                title={
                  zh
                    ? "按当前行数将剩余行插入新页"
                    : "Insert remaining rows on new pages at the current row count"
                }
                onClick={async () => {
                  const total = Number(
                    stage.current?.querySelector<HTMLElement>(
                      '[data-item="' + active.id + '"] [data-rt-total]',
                    )?.dataset.rtTotal,
                  );
                  const next = continueTable(layout, page, active, total);
                  if (!next)
                    return notify(
                      zh ? "没有可续排的行或超过 200 页。" : "No remaining rows or over 200 pages.",
                    );
                  const count = next.pages.length - layout.pages.length;
                  if (await askConfirmation(
                    zh ? "在后面插入 " + count + " 页续表？" : "Insert " + count + " more table pages?",
                    { zh, owner: stage.current, title: zh ? "续排表格" : "Continue table", action: zh ? "插入" : "Insert" },
                  ) && currentReport() && commit(next)) switchPage(page + 1);
                }}
              >
                {zh ? "续排" : "Continue table"}
              </button>
            </>
          )}
          {!multi && ["gates", "matrix", "gains", "plotStats", "table"].includes(active.kind) && (
            <>
              <label>
                {zh ? "起始行" : "First row"}
                <input
                  type="number"
                  min={1}
                  value={active.start + 1}
                  onChange={(e) => patch({ start: Math.max(0, Math.floor(+e.target.value) - 1) })}
                />
              </label>
              <label>
                {zh ? "行数" : "Rows"}
                <input
                  type="number"
                  min={1}
                  max={1000}
                  value={
                    active.followGates
                      ? Math.max(0, (active.gateRows?.length ?? activeSample?.gates.length ?? 0) - active.start)
                      : active.limit === 1000 && active.kind === "plotStats" && selectedPlot
                        ? populations([selectedPlot.source]).length
                        : active.limit
                  }
                  onChange={(e) =>
                    patch({
                      limit: Math.min(1000, Math.max(1, Math.floor(+e.target.value))),
                      followGates: undefined,
                    })
                  }
                />
              </label>
            </>
          )}
          {["text", "box", "line", "vertical"].includes(active.kind) &&
            layout.pages.every(rows=>rows.every(r=>!pickedIds.has(r.id)||r.kind===active.kind)) && (
            <input
              type="color"
              aria-label={zh ? "颜色" : "Color"}
              value={active.color}
              onChange={(e) => patch({ color: e.target.value })}
            />
          )}
          {multi && <button type="button" aria-live="polite" className="report-picked-count" title={zh?"定位首选对象":"Locate first selection"}
            onClick={()=>{
              switchPage(firstPage,true);
              requestAnimationFrame(()=>{
                stage.current?.focus({preventScroll:true});
                stage.current?.querySelector('[data-first="true"]')?.scrollIntoView({block:"nearest"});
              });
            }}>
            {zh ? `${selected.length} 项 · ${pickedPages} 页` : `${selected.length} selected · ${pickedPages} ${pickedPages===1?"page":"pages"}`}
          </button>}
          <select className="report-align-menu"
            aria-label={zh ? "对齐" : "Align"}
            value=""
            disabled={selected.length < 2 || locked}
            onChange={(e) =>
              arrange(alignObjects(layout, selected, e.target.value as Alignment))
            }
          >
            <option value="" disabled>
              {zh ? "对齐" : "Align"}
            </option>
            {alignments.map(([action, short, , cn]) => (
              <option value={action} key={action}>{zh ? cn : short}</option>
            ))}
          </select>
          <span className="report-arrange-tools">
            {selected.length > 1 && (
              <span className="report-align-tools" role="group" aria-label={zh ? "对齐与尺寸" : "Alignment and size"}>
                {alignments.map(([action, , en, cn, Icon]) => {
                  const label = zh ? cn : en;
                  return (
                    <button key={action} type="button" data-align={action}
                      title={label} aria-label={label} disabled={locked}
                      onClick={() => arrange(alignObjects(layout, selected, action))}>
                      <Icon size={14} />
                    </button>
                  );
                })}
              </span>
            )}
            {(["back", "backward", "forward", "front"] as const).map((dir, i) => {
              const label = (zh ? ["置底", "下移一层", "上移一层", "置顶"] : ["Back", "Backward", "Forward", "Front"])[i];
              const Icon = [ArrowDownToLine, ArrowDown, ArrowUp, ArrowUpToLine][i];
              return (
                <button key={dir} title={label} aria-label={label}
                  disabled={orderDisabled(dir)} onClick={() => arrange(orderObjects(layout, selected, dir))}>
                  <Icon size={14} />
                </button>
              );
            })}
          </span>
        </div>
      )}
      {!preview && !multi && active && fields.length > 0 && picker === active.id && (
        <div className="report-actions editor-tools report-settings">
          <button
            onClick={() =>
              patch({
                columns: undefined,
                gateRows: undefined,
                flatGates: undefined,
                start: 0,
                followGates: active.kind === "gates" ? true : undefined,
              })
            }
          >
            {zh ? "重置" : "Reset"}
          </button>
          <b>{zh ? "显示项" : "Fields"}</b>
          {columnChoices.map(({ id, title, checked, disabled, action }) => (
            <label key={id}>
              <input type="checkbox" checked={checked} disabled={disabled} onChange={action} />
              {title}
            </label>
          ))}
          {active.kind === "gates" && activeSample && (
            <button onClick={() => setGateFilter(active.id)}>
              {zh ? "筛选行…" : "Filter rows…"} {active.gateRows?.length ?? activeSample.gates.length}
            </button>
          )}
        </div>
      )}
      {(message || blocked) && (
        <small
          role="status"
          className={
            "report-actions " + (blocked || message === invalid ? "report-warning" : "report-message")
          }
        >
          {blocked === "pending" ? (
            zh ? (
              "正在计算，完成后可打印。"
            ) : (
              "Computing statistics before printing…"
            )
          ) : blocked ? (
            <>
              <button onClick={locateIssue}>{zh ? "定位项目" : "Show item"}</button>
              {blocked === "text"
                ? zh ? "文字超出范围，请扩大文本框或缩短文字。" : "Text clipped. Resize the box or shorten the text."
                : blocked === "overflow"
                ? zh
                  ? "表格高度不足，请增高或减少行数。"
                  : "Increase table height or reduce the row count."
                : zh
                  ? "有项目缺少数据，请刷新或更换数据源后打印。"
                  : "Missing data. Refresh or replace the source before printing."}
            </>
          ) : (
            message
          )}
        </small>
      )}
      {paperPlot && paperTools && !paused && enabled && (
        <PaperPlot position={paperPlot} tools={paperTools} editSource={openLiveSource} close={()=>{
          paperTools.refresh();
          bump(n=>n+1);
          setPaperPlot(undefined);
          requestAnimationFrame(()=>stage.current?.focus({preventScroll:true}));
        }}/>
      )}
      {!preview && !paused && auditRows && auditFilter && (
        <AuditColumns value={auditFilter.columns} onChange={applyAudit}
          close={() => setAuditFilter(undefined)} />
      )}
      {!preview && !paused && !multi && active?.kind === "gates" && active.id === gateFilter && activeSample && (
        <ReportGateFilter key={active.id} item={active} sample={activeSample} zh={zh}
          apply={patch} close={() => setGateFilter(undefined)} />
      )}
      {!preview && !paused && !multi && active && shape === active.id && (
        <ReportShape key={active.id} item={active} zh={zh} apply={patch}
          close={() => { editShape(undefined); stage.current?.focus({ preventScroll: true }); }}/>
      )}
      {textMenu.menu}
      {fieldMenu && !preview && !paused && <ReportContext
        point={fieldMenu}
        close={() => {
          openFields(undefined);
          (fieldMenu.item ? textField.current : stage.current)?.focus({preventScroll:true});
        }}
        groups={[fieldNames.map(([name,en,cn]) => ({
          name: zh ? cn : en,
          action: () => {
            if (!fieldMenu.item) insert("text", "{" + name + "}");
            else if (active?.id === fieldMenu.item) insertField(name);
          },
        }))]}
      />}
      {menu && !preview && !paused && (quickTable ? (
        <ReportContext key={quickTable} point={menu} trigger={menu.trigger} close={closeMenu}
          groups={[
            tableSources[quickTable].map(owner => ({
              id: owner.sample.id, name: sourceLabel(owner.sample), initial: owner === inserting,
              action: () => insertSampleTable(quickTable, owner),
            })),
            quickTable !== "matrix" ? [] : summaries.flatMap((source, index) =>
              [false, true].map(calculated => ({
                id: source.type + ":" + source.id + ":" + calculated,
                name: spilloverLabel(source, calculated, zh) + " · " + source.id,
                action: () => insertSummary(index, calculated),
              }))),
          ]} />
      ) : menu.trigger ? (
        <ReportContext key={menu.panel} point={menu} trigger={menu.trigger} close={closeMenu}
          groups={[menu.panel === "insert-page" ? [
            { name: beforeLabel, action: () => editPage("before"), disabled: pageLimit },
            { name: afterLabel, action: () => editPage("after"), disabled: pageLimit },
          ] : [
            { name: allLabel, action: () => selectAcross(), disabled: emptyReport },
            { name: zh ? "选择同类对象" : "Select similar objects", action: () => selectAcross(true), disabled: !active },
          ]]} />
      ) : menu.panel === "objects-file" ? (
        <ReportContext key="objects-file" point={menu} close={closeMenu} parentShortcuts={objectActions}
          back={() => setMenu({ ...menu, panel: "from-file" })}
          groups={[
            [{ name: zh ? "‹  返回" : "‹  Back", action: () => setMenu({ ...menu, panel: "from-file" }) }],
            [
              { name: zh ? "导出选中对象" : "Export selected objects", initial: !!active, disabled: !active, action: saveObjects },
              { name: zh ? "在此插入对象…" : "Insert objects here…", initial: !active, disabled: locked || !!pending,
                action: () => loadObjects(menu) },
            ],
          ]}/>
      ) : menu.panel === "ordering" && active ? (
        <ReportContext key="ordering" point={menu} close={closeMenu} parentShortcuts={objectActions}
          back={() => setMenu({ ...menu, panel: "from-ordering" })}
          groups={[
            [{ name: zh ? "‹  返回" : "‹  Back", action: () => setMenu({ ...menu, panel: "from-ordering" }) }],
            (["front", "forward", "backward", "back"] as const).map((dir, i) => ({
              name: (zh
                ? ["置顶", "上移一层", "下移一层", "置底"]
                : ["Bring to front", "Bring forward", "Send backward", "Send to back"])[i],
              disabled: orderDisabled(dir),
              initial: true,
              action: () => arrange(orderObjects(layout, selected, dir)),
            })),
          ]}/>
      ) : menu.panel === "columns" && active && statsBox && !multi ? (
        <ReportContext key="columns" point={menu} close={closeMenu} back={() => setMenu({ ...menu, panel: undefined })}
          paired={active.kind === "plotStats" && columnChoices.some(c => c.id.startsWith("y."))}
          groups={[
            [{ name: zh ? "‹  返回" : "‹  Back", action: () => setMenu({ ...menu, panel: undefined }) }],
            ...["", "x.", "y."].map(prefix => columnChoices
              .filter(c => prefix ? c.id.startsWith(prefix) : !/^[xy]\./.test(c.id))
              .map(({ title, ...choice }) => ({ ...choice, name: title }))),
            active.kind === "plotStats" ? [{
              name: zh ? "应用到全部图下统计" : "Apply to all plot statistics",
              disabled: !layout.pages.some(rows => rows.some(r => r.kind === "plotStats" && r.id !== active.id)),
              action: applyPlotColumns,
            }] : filterRows,
          ]}/>
      ) : (
        <ReportContext key="objects" point={menu} close={closeMenu}
          groups={[
            active && !multi
              ? [
                  ...(activeOwner && active.kind === "text"
                    ? [{name: zh ? "插入" : "Insert", expand: true, action: () => openFields(menu)}]
                    : []),
                  ...(onPage(active)
                    ? [{name: zh ? "编辑" : "Edit", shortcut: "F2", disabled:paperTools?.busy, action:()=>editHere(active)}]
                    : []),
                  ...(onEditPlot && ["plot", "plotStats", "fit"].includes(active.kind)
                    ? [{ name: sourceAction, shortcut: sourceShortcut, disabled: sourceDisabled, action: () => editPlot(active) }]
                    : []),
                  ...(activeOwner && statsBox && fields.length
                    ? [
                        { name: zh ? "编辑" : "Edit", shortcut: "F2",
                          action: () => editItem(active) },
                        ...(active.kind === "gates" ? [{
                          name: zh ? "显示门层级" : "Show gate hierarchy", checked: !active.flatGates,
                          disabled: !hierarchyChange, action: () => { if (hierarchyChange) patch(hierarchyChange); },
                        }] : []),
                        { name: zh ? "显示列" : "Show columns", expand: true,
                          action: () => setMenu({ ...menu, panel: "columns" }) },
                      ] : []),
                  ...filterRows,
                  ...(activeOwner && active.kind === "table" && fields.length
                    ? [{ name: zh ? "显示项" : "Fields", action: () => setPicker(active.id) }]
                    : []),
                  ...(active.kind === "audit"
                    ? [{name: filterAudit, disabled: !auditRows?.length, action: () => editItem(active)}]
                    : []),
                  ...(activeOwner && !["plot", "matrix", "gains", "audit", "gates"].includes(active.kind)
                    ? [
                        {
                          name: ["plotStats", "fit"].includes(active.kind)
                            ? zh
                              ? "显示项"
                              : "Fields"
                            : zh
                              ? "编辑"
                              : "Edit",
                          shortcut: active.kind === "text" || active.kind === "table" ? "F2" : undefined,
                          action: () => editItem(active),
                        },
                      ]
                    : []),
                ]
              : [],
            objectActions,
            active
              ? [{
                  name: zh ? "排列顺序" : "Ordering", expand: true,
                  disabled: !canRaise && !canLower, initial: menu.panel === "from-ordering",
                  action: () => setMenu({ ...menu, panel: "ordering" }),
                }]
              : [
                  {
                    name: zh ? "全选" : "Select all",
                    action: () => selectAcross(),
                    disabled: !layout.pages.some(p=>p.length),
                  },
                ],
          ]}
        />
      ))}
      <div className="report-desk" data-expanded={showingSources} data-placing={showingSources && !!pending && !locked}>
      {showingSources && <ReportSources workspace={workspace} owners={insertSources} zh={zh} stats={!!plotStats} locked={locked}
        pending={pending} arm={request=>{arm({request,workspace});showPanel(true);}} apply={request=>place(request)}
        cancel={cancelInsert} close={()=>{cancelInsert();showPanel(false)}} start={startInsert} end={endInsert}/>}
      <div ref={stage} className="report-stage" tabIndex={0} onScroll={viewport.onScroll} onKeyDown={key} data-preview={preview} data-locked={locked}>
        {!paused &&
          reports.flatMap(({ owner, doc }, index) => {
            const { state, fields } = originalFor(owner.sample.id);
            const paper = sheetSize(doc.landscape);
            return doc.pages.map((rows, i) => (
              <div
                key={index + "-" + i}
                className="report-paper"
                data-owner={index}
                data-page={i}
                data-current={sheetOffsets[index] + i === sheet}
                data-direction={doc.landscape ? "landscape" : "portrait"}
                style={{ width: paper.w, height: paper.h, zoom: paperZoom(paper) / 100 }}
                onContextMenu={(e) => {
                  if (preview || index !== 0) return;
                  e.preventDefault();
                  if ((e.target as Element).closest(".paper-header,.paper-footer")) return;
                  const node = (e.target as Element).closest<HTMLElement>(".paper-item");
                  const id = node?.dataset.item;
                  if (id && editObject === id && active?.id === id && active.kind === "text" && !multi) {
                    textMenu.open(e.clientX, e.clientY);
                    return;
                  }
                  if (id && !selected.includes(id)) select([id]);
                  if (!id) select([]);
                  setMenu({ ...reportPoint(e, size.w, id), panel: statsPanel(id) });
                }}
                data-accept={index===0 && page===i && accept || undefined}
                onDragOver={e=>{
                  if(index!==0 || page!==i || !validDrag(e))return;
                  e.stopPropagation();
                  e.preventDefault();
                  e.dataTransfer.dropEffect="copy";
                  highlight(true);
                }}
                onDragLeave={e=>{if(!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))highlight(false);}}
                onDrop={e=>{
                  if(!e.dataTransfer.types.includes(insertMime))return;
                  e.preventDefault();
                  e.stopPropagation();
                  const d=validDrag(e);
                  endInsert();
                  if(index!==0 || page!==i || !d || d.nonce!==e.dataTransfer.getData(insertMime))return;
                  place(d.request,reportPoint(e,size.w));
                }}
                onPointerDownCapture={e=>{
                  if (!pending || !showingSources || locked || index!==0 || page!==i || e.button!==0) return;
                  e.stopPropagation();
                }}
                onClickCapture={e=>{
                  if (!pending || !showingSources || locked || index!==0 || page!==i || e.button!==0) return;
                  e.stopPropagation();
                  e.preventDefault();
                  place(pending,reportPoint(e,size.w));
                }}
                onClick={e => {
                  if (e.detail !== 1) return;
                  shiftedItem.current = undefined;
                  if (preview || index || pending || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
                  const box = (e.target as Element).closest<HTMLElement>('.paper-item:is([data-kind=text],[data-kind=plotStats],[data-kind=gates],[data-kind=table])');
                  if (!box) return;
                  const rect = box.getBoundingClientRect();
                  if (e.clientY < rect.top || e.clientY > rect.bottom)
                    shiftedItem.current = rows.find(r => r.id === box.dataset.item);
                }}
                onDoubleClick={e => {
                  const item = shiftedItem.current;
                  shiftedItem.current = undefined;
                  if (e.target !== e.currentTarget || !item || preview || index || pending ||
                      e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || !rows.includes(item)) return;
                  setPasteAt(undefined);
                  editItem(item);
                }}
                onPointerDown={startMarquee}
                onPointerMove={pointerMove}
                onPointerUp={() => pointerEnd(false)}
                onPointerCancel={() => pointerEnd(true)}
                onLostPointerCapture={() => pointerEnd(false)}
              >
                <ReportBand zh={zh} side="header" doc={doc} sample={owner.sample} fields={fields} state={state} page={i}
                  edit={headings && !preview && !locked && index===0 ? bands : undefined}/>
                {rows.map((r) => {
                  const picked = (readOnly || !preview) && index === 0 && pickedIds.has(r.id);
                  const editingItem = picked && selected.length===1 && (editObject===r.id || shape===r.id || picker===r.id || editingTable?.target===r.id || auditFilter?.target===r.id || !!paperPlot);
                  const bound = ownerFor(r, owner);
                  const original = bound && r.kind === "text" ? originalFor(bound.sample.id) : undefined;
                  return (
                    <div
                      className="paper-item"
                      key={r.id}
                      data-item={r.id}
                      data-kind={r.kind}
                      data-owner-id={r.ownerId}
                      data-pdf-plot={r.kind==="plot" || r.kind==="plotStats" ? r.text : undefined}
                      data-picked={picked}
                      data-first={picked && selected[0] === r.id}
                      data-editing={editingItem || undefined}
                      style={{
                        left: r.x,
                        top: r.y,
                        width: r.w,
                        height: r.h,
                        ...reportFont(r),
                        fontSize: r.size,
                        fontWeight: r.bold ? 700 : 400,
                        color: r.color,
                      }}
                      onPointerDown={(e) => pointerStart(e, r)}
                      title={objectTitle(r, bound)}
                      onDoubleClick={(e) => {
                        if (!preview && index === 0) {
                          if(e.shiftKey&&(r.kind==="plot"||r.kind==="fit"))editPlot(r);
                          else editItem(r);
                        }
                      }}
                    >
                      {r.kind === "audit" ? (
                        <AuditTable item={r} rows={auditRows} zh={zh} />
                      ) : !bound ? <ReportMissing zh={zh} /> : r.matrixRef ? (() => {
                        const table = boundSpillover(summaries,r,zh);
                        return table ? <ReportGrid item={r} table={table} zh={zh}/> : <ReportMissing zh={zh}/>;
                      })() : r.kind === "table" ? (
                        scope?.readOnly && scope.preparedTable
                          ? <FileTableItem item={r} prepared={scope.preparedTable} zh={zh}/>
                          : <ReportTableItem registry={registry} item={r} />
                      ) : (
                        <ReportContent
                          plotStats={plotStats}
                          fitList={fits.get(bound.sample.id) ?? []}
                          item={r}
                          source={bound}
                          distinguish={!!scope && repeatedNames.has(bound.sample.name)}
                          original={original?.fields}
                          state={original?.state}
                          page={i}
                          pages={doc.pages.length}
                          zh={zh}
                        />
                      )}
                      {picked && !preview && !locked && <span className="report-grip" data-edge="se"
                        style={{ "--grip-size": Math.max(10, Math.floor(Math.min(20, r.w / 3, r.h / 3, 700 / zoom))) + "px" } as CSSProperties}>
                        {(["nw","n","ne","w","e","sw","s"] as const).map(edge=>(
                          <i key={edge} data-edge={edge} style={{
                            left: edge.includes("w") ? -r.w : edge.includes("e") ? 0 : -r.w/2,
                            top: edge.includes("n") ? -r.h : edge.includes("s") ? 0 : -r.h/2,
                            cursor:edge+"-resize"
                          }}/>
                        ))}
                      </span>}
                    </div>
                  );
                })}
                {index === 0 && page === i && pasteFrames.map(({ id, x, y, w, h }) => (
                  <i key={"paste-" + id} className="report-guide report-paste-target" aria-hidden
                    style={{ left: x, top: y, width: w, height: h }} />
                ))}
                {guides && index === 0 && page === i && (
                  <>
                    {guides.x.map((x) => (
                      <i key={x} className="report-guide report-guide-x" style={{ left: x }} />
                    ))}
                    {guides.y.map((y) => (
                      <i key={y} className="report-guide report-guide-y" style={{ top: y }} />
                    ))}
                  </>
                )}
                {box && index === 0 && page === i && (
                  <div
                    className="report-marquee"
                    style={{
                      left: Math.min(box.x, box.x + box.w),
                      top: Math.min(box.y, box.y + box.h),
                      width: Math.abs(box.w),
                      height: Math.abs(box.h),
                    }}
                  />
                )}
                <ReportBand zh={zh} side="footer" doc={doc} sample={owner.sample} fields={fields} state={state} page={i}
                  edit={headings && !preview && !locked && index===0 ? bands : undefined}/>
              </div>
            ));
          })}
      </div>
      </div>
    </section>
  );
}

function ReportContent({
  plotStats,
  fitList,
  item: r,
  source,
  distinguish,
  original,
  state,
  page,
  pages,
  zh,
}: {
  item: ReportItem;
  plotStats?: PlotStatisticsState;
  fitList: ReportFit[];
  source: ReportSource;
  distinguish: boolean;
  original?: TextFields;
  state?: "pending" | "failed";
  page: number;
  pages: number;
  zh: boolean;
}) {
  const missing = <ReportMissing zh={zh} />;
  if (r.kind === "fit") {
    const fit = fitList.find((f) => f.key === r.text);
    return fit ? <ReportFitChart fit={fit} item={r} zh={zh} /> : missing;
  }
  if (r.kind === "plotStats") {
    const p = source.plots.find((p) => p.key === r.text);
    return p && plotStats ? <ReportPlotStats plot={p} state={plotStats} item={r} zh={zh} /> : missing;
  }
  if (r.kind === "plot") {
    const p = source.plots.find((p) => p.key === r.text);
    const caption = p?.reportCaption ?? (r.ownerId && p ? source.sample.name + " · " + p.label : p?.label);
    return p ? (
      <>
        <img src={p.url} draggable={false} alt={caption || p.source.plot.name} style={caption ? undefined : {height:"100%"}} />
        {caption && <div className="report-caption" title={caption}>{caption}</div>}
      </>
    ) : (
      missing
    );
  }
  if (r.kind === "picture") return <img src={r.text} draggable={false} alt="" />;
  if (r.kind === "text")
    return <ReportText className="report-text" state={needsOriginal(r.text) ? state : undefined}
      text={resolveText(r.text, source.sample, page, pages, original, zh)} />;
  if (["line", "vertical", "box"].includes(r.kind)) {
    const edge = r.kind === "box" ? "border" : r.kind === "line" ? "borderTop" : "borderLeft";
    return (
      <div
        className={"report-shape " + r.kind}
        style={{ [edge]: (r.stroke ?? 2) + "px " + (r.lineStyle ?? "solid") + " currentColor" }}
      />
    );
  }
  const table = reportTable(source.sample, r.kind, zh);
  if (!table) return missing;
  table.name += " · " + (distinguish ? source.sample.id + " · " : "") + source.sample.name;
  if (r.kind === "gates") {
    const keys = gateKeys(source.sample);
    const indices = gateFields
      .map((id, i) => ({ id, i }))
      .filter((c) => !r.columns || r.columns.includes(c.id));
    const allowed = r.gateRows && new Set(r.gateRows);
    const hints = reportGateHints(source.sample);
    const raw: string[][] = [];
    const rows = gateRowOrder(source.sample, r.flatGates).flatMap(({ index, depth }) => {
      if (allowed && !allowed.has(keys[index])) return [];
      const row = table.rows[index], hint = hints[index];
      raw.push(indices.map(({ i }) => i === 0 && hint
        ? [hint.path, row[0], hint.id].filter(Boolean).join(" › ") : row[i]));
      return [depth ? ["\u2002".repeat(Math.min(8, depth)) + "└ " + row[0], ...row.slice(1)] : row];
    });
    if (
      (r.gateRows && r.gateRows.length !== rows.length) ||
      (r.columns && r.columns.length !== indices.length)
    )
      return missing;
    table.raw = raw;
    table.columns = indices.map((c) => table.columns[c.i]);
    table.rows = rows.map((row) => indices.map((c) => row[c.i]));
  }
  return <ReportGrid item={r.followGates ? { ...r, limit: table.rows.length } : r} table={table} zh={zh} />;
}
