import { gateArchiveScope } from "./gate-archive-scope";
import { gateLabelHint } from "./analysis-options";
import { selectedSpecimenAction, specimenAction, specimenScope } from "./ordinary-tree-links";
import { analysisSignature } from "./plot-tree-clipboard";
import type { WindowAction } from "./plot-windows";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type KeyboardEvent,
  type DragEvent,
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronsDownUp, ChevronsUpDown, ClipboardPaste, Copy, Download, FilePlus2, FileText, Printer, Upload, X } from "lucide-react";
import { fileScope, newReportCopy, nextTreeCopy, scopeTargets, type ReportCopy, type ScopeTools } from "./scope-tree";
import {gateCount} from "./home-clipboard";
import NamedGateDialog from "./NamedGateDialog";
import { gatePasteReview, pasteReviewedGate, type GatePasteReview } from "./paste-named-gate";
import {SelectionButtons,type Commands} from "./HomeClipboard";
import { canCopyEvents, canDuplicateSample, type BlankRow, type BlankTree } from "./blank-sample";
import { canDuplicateSpecimen, specimenNodes, type SpecimenClip, type SpecimenTree } from "./specimen-template";
import { ownerKey, validWorkNumber, withWorkNumber } from "./work-list";
import { branchRemovalIssue } from "./branch-removal";
import { hierarchyPath } from "./experiment-hierarchy";
import { specimenGateAction } from "./group-gates";
import { adjacent, branchInsertion, canGroup, commonParent, fitsSpecimen, insertion, labelIssue, labelMessage, newGroup, newSpecimen, treeEdge,
  type Item, type Position as TreePosition } from "./tree-placement";
import { matrixPresence, type MatrixTab } from "./CompensationView";
import { autoRecovery } from "./auto-recovery";
import { moveTreeSamples, planTreeMove, plotNameEdit, plotNameMatches, type PlotNameTarget, plotDeletionIssue, branchSamples, scopedSamples, setTreePlots, type TreeOperationResult } from "./tree-operations";
import * as treeBridge from "./bridge";
import { useI18n } from "./i18n";
import { useGateDeletion } from "./GateManagerDelete";
import { useControlPlotReset } from "./ControlPlotReset";
import { useGatingExport } from "./GatingExport";
import { capturePlot } from "./plot-paint";
import { incompatibleTarget, selectTreeSamples, templateEligible, treeSampleIds } from "./tree-template";
import type { TreeSelection } from "./experiment-hierarchy";
import {
  canCopyMatrix, clipMatches, compensationTargets, controlScope, linkSource,
  aggregateClip, aggregateClipMatches, type AggregateClip, type CompensationClip, type CompensationTree,
} from "./compensation-tree";
import type { ExperimentNode, Gate, PlotState, Sample, Workspace } from "./types";
import { isGeometricGate, isLogicalGate } from "./types";
import { CytometerPaste, type CytometerRequest } from "./CytometerPaste";
import { aliasIdentity, aliasValues, canAlias, cytometerTemplate, type ChannelAliases, type CytometerTemplate } from "./channel-aliases";
import { downloadBlob } from "./fit-report";
import { displayChannels, useChannelAliases } from "./AliasContext";
import { gatePlotKinds as kinds, gatePlotShortcut, type GatePlotKind, gateForRow, gateBlockLabel, signature, type GateCopy } from "./gate-transfer";
import { gatePriority, movePriority } from "./gate-manager";
import { showsEventColor, type GateStyles, type GateStyle } from "./GateStyle";
import { allowsGateLabel, type PlotFormat } from "./plot-format";
import { partitionLabel } from "./partition-gates";
import { resolveLeaves, leafKey, leafKind, type LeafRow, type Leaf, type LeafSelection } from "./tree-leaves";
import "./styles/TreeCommands.css";

const { applyTemplate, duplicatePlot, setGate, setPlot, setPlotVisible } = treeBridge;
export const blankTreeId = (id: string) => "tree-blank:" + id;
type TreeFocus = TreeSelection & { leaves?: LeafSelection; cytometer?: boolean; analysis?: boolean; members?: string[]; anchor?: string; compensation?: boolean; report?: boolean };
type MenuEvent = MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>;
export type SourceSampleMenu = (event: MenuEvent, rename: () => void) => void;
type Target = TreeFocus & { pendingIds?: string[]; logical?: boolean; renameWell?: () => void; blank?: BlankRow; sample?: Sample; plot?: PlotState; gate?: Gate };
type Position = { x: number; y: number; target: Target; trigger: HTMLElement; fromWell?: boolean };
type Action = {
  cytometerAction?: string; gateAction?: string; checked?: boolean | "mixed";
  label: string; run?: () => void; disabled?: boolean; key?: string; title?: string;
  group?: "create" | "export" | "details" | "tree" | "analysis";
  plotAction?: "open-all" | "close-all" | "delete-all"; action?: string; specimenAction?: string; compAction?: string; reportAction?: string; scopeAction?: string; submenu?: Action[];
};
type Approval = { source: Sample; targets: Sample[] };
type TreeCopy = { bundle?: import("./sample-bundle").SampleBundle; source: string; signature: string; plot?: string; events?: boolean; session?: object };
type CytometerCopy = { cytometer: string; identity: string; template: CytometerTemplate; session: object };
const cytometerType = "application/x-flow-cytometer";
type MatrixCopy = { matrix: CompensationClip | AggregateClip; session: object };
type MatrixDrag = string | AggregateClip;
const matrixDragId = (value: MatrixDrag) => typeof value === "string" ? value : "specimen:" + value.specimen;
type SpecimenCopy = { clip: SpecimenClip; session: object };
type SpecimenDrop = { source: ExperimentNode; group?: ExperimentNode };
const eventSignature = (s: Sample) => JSON.stringify([s.id, s.sourceName ?? s.name, s.events, s.original_channels]);
type Rename = { gate?: Gate; plot?: PlotState; node?:ExperimentNode; value: string; failed?: boolean };
function plotNameError(zh:boolean, issue?:"blank"|"long"|"unchanged"|"failed") {
  if (issue === "blank") return zh ? "请输入图名" : "Enter a plot name";
  if (issue === "long") return zh ? "图名最多 120 个字符" : "Maximum 120 characters";
  if (issue === "failed") return zh ? "改名失败，请重试" : "Rename failed. Try again.";
  return "";
}
type MoveDraft={ids:string[]; specimen?:ExperimentNode; destination:string; parent:string|null; name:string};
const orderType="application/x-flow-tree-order";
const sampleType = "application/x-flow-sample";
const templateType = "application/x-flow-template";
const specimenType = "application/x-flow-specimen-template";
const matrixType = "application/x-flow-compensation";
const reportType = "application/x-flow-sample-report";
const scopeType = "application/x-flow-specimen-report";
function scopeKey(target: TreeFocus) {
  if (!target.report) return;
  if (target.kind === "node") return target.id;
  if (target.kind === "root") return fileScope;
}
const isSample = (t: Target) => t.kind === "sample";
const label = (s: Sample) => [s.location?.well, s.name, s.id].filter(Boolean).join(" · ");
const keyFor = (t: Target) => (t.cytometer ? "cytometer:" : t.report ? "report:" : t.compensation ? "comp:" : t.analysis ? "analysis:" : "") + t.kind + ("id" in t ? ":" + t.id : "");
function commandTarget(t: Target): TreeSelection {
  return t.kind === "root" ? { kind: "root" } : { kind: t.kind, id: t.id };
}

export interface TreeGateTools {
  styles: ReadonlyMap<string, GateStyles>;
  patch: (sample: string, ids: string[], patch: GateStyle) => void;
  orders: ReadonlyMap<string, readonly string[]>;
  order: (sample: string, ids: string[]) => void;
  format: (plot: string) => PlotFormat;
  editFormat: (plot: string) => void;
  copy: (item: GateCopy) => void;
  clipboard?: GateCopy;
  paste: (plot: PlotState, item: GateCopy) => void;
}

export type GateTreeAction = "apply" | "format" | "events" | "delete";
interface Props {
  workspace: Workspace;
  enabled: boolean;
  numberLabels: ReadonlyMap<string,string>;
  blank?: BlankTree;
  specimenTemplates?: SpecimenTree;
  compensationTree?: CompensationTree;
  reportTools?: import("./ReportTools").ReportTools;
  scopeTools?: ScopeTools;
  busy: boolean;
  selection: TreeFocus;
  choose: (target: TreeFocus) => void;
  organize: () => void;
  expand: (selection:TreeSelection, ids:string[], open:boolean)=>void;
  onReveal?: (action: WindowAction)=>void;
  onImages?:(scope:import("./export-plots").PlotExportScope)=>void;
  onEventFiles?:(scope:import("./event-export").ExportScope)=>void;
  onAutoSetup?:(id:string)=>void;
  onOrdinarySetup?:(nodeId:string)=>void;
  onControlPlan?:(parentId:string|null)=>void;
  onReviewPlan?:(nodeId:string,setup?:boolean)=>void;
  controlPlanIds?:string[];
  onAggregate?:(id:string, view?:"spillover"|"inverse")=>void;
  onAbsolute?:(id:string)=>void;
  onImport?:(target:import("./ImportFcs").ImportFcsTarget)=>void;
  onApplyAliases?: (value: ChannelAliases) => void;
  onInfo?:(sampleIds:string[],tab?:"aliases" | "notes" | "instrument" | import("./cytometer-record").InstrumentPage)=>void;
  onKeywords?:(sampleIds:string[])=>void;
  onMerge?:(ids:string[])=>void;
  onMergeInfo?:(ids:string[])=>void;
  mergedIds?:ReadonlySet<string>;
  onBatchGates?: (scope:import("./gate-archive-scope").GateArchiveScope)=>void;
  onBatchQc?: (sampleIds:string[])=>void;
  gateTools?: TreeGateTools;
  fitLabel?: (sample: string, plot: string) => string | undefined;
  onGateAction?: (gate:Gate, action:GateTreeAction)=>void;
  onRun: (action: () => Promise<Workspace | void>) => Promise<boolean>;
  onSample: (id: string) => void;
  onDeletePlot?:(plot:PlotState)=>void;
  onDeletePlots?: (sample: Sample) => void;
  sampleBundles?:import("./sample-bundle").SampleBundleTools;
  onTemplate?: (action: import("./template-file").TemplateAction) => void;
  onRenameSample: (sample: Sample) => void;
  onPlot: (plot: PlotState, owner?: string) => Promise<boolean>;
  onGate: (s: Sample, g: Gate) => void;
  onCreate: (sampleId: string, gate?: Gate, kind?: GatePlotKind, sourcePlotId?: string) => void;
  onLogicalGate: (s: Sample, g?: Gate) => void;
  onModel: (s: Sample, kind: "compensation" | "spectral", tab?: MatrixTab) => void;
  onReport?: () => void;
  onBatchReport?: (request: import("./BatchReports").BatchRequest) => void;
}
export function useTreeCommands({
  workspace,
  enabled,
  numberLabels,
  blank,
  specimenTemplates,
  compensationTree,
  reportTools, scopeTools,
  busy,
  selection,
  choose,
  organize,
  expand,
  onReveal,
  onBatchGates,onBatchQc,onEventFiles,onImages,onAutoSetup,onOrdinarySetup,onControlPlan,onReviewPlan,controlPlanIds,onAggregate,onAbsolute,onImport,onInfo,onApplyAliases,onKeywords,onMerge,onMergeInfo,mergedIds,
  onGateAction, gateTools: sharedGates, fitLabel,
  onRun,
  onSample,
  onDeletePlot,onDeletePlots,onTemplate,sampleBundles,
  onRenameSample,
  onPlot,
  onGate,
  onCreate,
  onLogicalGate,
  onModel,
  onReport,onBatchReport,
}: Props) {
  const { locale, t, diagnostic } = useI18n(),
    zh = locale === "zh-CN";
  const aliases = useChannelAliases();
  const active = workspace.samples.find((s) => s.id === workspace.active_id);
  const multi = enabled && workspace.samples.length > 1;
  const transferable = multi || (enabled && !!blank);
  const eligible = multi && !!active && templateEligible(active);
  const [menu, setMenu] = useState<Position>();
  const [review, showGateReview] = useState<GatePasteReview>();
  const [approval, approve] = useState<Approval>();
  const [rename, edit] = useState<Rename>();
  const [plotName, setPlotName] = useState<PlotNameTarget & { opening: boolean }>();
  const [treeCopy, setTreeCopy] = useState<TreeCopy | SpecimenCopy | MatrixCopy | CytometerCopy | ReportCopy>();
  const clipboard = treeCopy && "signature" in treeCopy ? treeCopy : undefined;
  const samplesById = useMemo(() => new Map(workspace.samples.map(s => [s.id, s])), [workspace.samples]);
  const [settingReview, reviewSettings] = useState<CytometerRequest>();
  const draggingSettings = useRef<CytometerCopy | undefined>(undefined);
  const settingsSession = enabled && onApplyAliases ? blank?.session : undefined;
  const settingsCopy = treeCopy && "cytometer" in treeCopy ? treeCopy : undefined;
  const settingsStamp = (sample: Sample) =>
    JSON.stringify([aliasIdentity(sample), [...aliasValues(aliases,sample)], sample.unavailable_channels]);
  function currentSettings(clip: CytometerCopy) {
    const s = samplesById.get(clip.cytometer);
    return !!s && clip.session === settingsSession && settingsStamp(s) === clip.identity;
  }
  const settings = settingsCopy && currentSettings(settingsCopy) ? settingsCopy : undefined;
  useEffect(() => {
    if (!settingsCopy || settings) return;
    setTreeCopy(undefined);
    announce("");
    if (settingsCopy.session === settingsSession)
      fail(zh ? "采集设置已变化，请重新复制。" : "Cytometer settings changed. Copy again.");
  }, [settingsCopy, settings, settingsSession, zh]);
  const matrixCopy = treeCopy && "matrix" in treeCopy ? treeCopy : undefined;
  const matrix = useMemo(() => {
    if (!matrixCopy || matrixCopy.session !== compensationTree?.session) return;
    const value = matrixCopy.matrix;
    if ("aggregate" in value ? aggregateClipMatches(workspace,value) : clipMatches(value,samplesById.get(value.source)))
      return value;
  }, [matrixCopy, compensationTree?.session, samplesById, workspace]);
  const draggingMatrix = useRef<MatrixDrag | undefined>(undefined);
  const draggingReport = useRef<{id:string; type:string} | undefined>(undefined);
  const scopesEnabled = !!scopeTools;
  // Both editors can copy outside the tree. Use the last attempt, even
  // when it failed or copied the same source twice. Do not revive older
  // analysis or compensation requests when a report tool is hidden.
  const copyRequest = useRef(0);
  useLayoutEffect(() => {
    const latest = newReportCopy(copyRequest.current, reportTools?.copyOrder, scopeTools?.copyOrder);
    if (!latest) return;
    copyRequest.current = latest.order;
    setTreeCopy(latest);
    announce("");
  }, [reportTools?.copyOrder, scopeTools?.copyOrder]);
  // The shared gate clipboard also serves the plot canvas. Retire an older
  // gate here only, even after a newer plot or analysis copy becomes invalid.
  const [gateRetired, retireGate] = useState(false);
  const gateTools = gateRetired && sharedGates?.clipboard
    ? { ...sharedGates, clipboard: undefined } : sharedGates;
  // A new gate from the plot or manager wins. A transiently hidden toolbar
  // (preview mode) must not revive a previous copy when it reappears.
  const lastGate = useRef<GateCopy | undefined>(undefined);
  useLayoutEffect(() => {
    const item = sharedGates?.clipboard;
    if (item && item !== lastGate.current) {
      lastGate.current = item;
      retireGate(false);
      copy(undefined);
    }
  }, [sharedGates?.clipboard]);
  useEffect(() => {
    if (review && (review.workspace !== workspace || gateTools?.clipboard !== review.item ||
        !enabled || treeCopy)) showGateReview(undefined);
  }, [review, workspace, gateTools?.clipboard, enabled, treeCopy]);
  const reportCopy = treeCopy && "report" in treeCopy ? treeCopy : undefined;
  const canPasteReport = reportCopy?.report === "sample" &&
    reportCopy.order === reportTools?.copyOrder && reportTools.canPaste;
  const canPasteScope = reportCopy?.report === "specimen" &&
    reportCopy.order === scopeTools?.copyOrder && scopeTools.canPaste;
  const scopeSource = canPasteScope ? scopeTools.source : undefined;
  const reportsEnabled = !!reportTools;
  const plotReset = useControlPlotReset(workspace, busy, onRun);
  const deletePlotsEnabled = !!onDeletePlots;
  const logicalDeletion = useGateDeletion({ samples: workspace.samples, busy, onRun });
  const deleteLogic = (sample: Sample) => {
    if (deletePlotsEnabled && samplesById.get(sample.id) === sample) {
      void logicalDeletion.open(sample.gates.filter(isLogicalGate).map(g => g.id), sample);
    }
  };
  const specimenClip = treeCopy && "clip" in treeCopy && treeCopy.session === specimenTemplates?.session
    ? treeCopy.clip : undefined;
  const [specimenDrop, setSpecimenDrop] = useState<SpecimenDrop>();
  const draggingSpecimen = useRef<ExperimentNode | undefined>(undefined);
  const hierarchy = workspace.experiment_hierarchy;
  const nodes = useMemo(() => new Map(hierarchy?.nodes.map(n => [n.id, n])), [hierarchy]);
  const [numberEdit, editNumber] = useState<{ key: string; name: string; value: string; error?: string }>();
  const numberTitle = zh ? "更改标本编号" : "Change specimen No.";
  const numberValue = numberEdit?.value.trim() ?? "";
  const badNumber = !!numberValue && !validWorkNumber(numberValue);
  useEffect(() => { editNumber(undefined); }, [workspace, busy, blank?.session, blank?.layout, blank?.rows]);
  function numberAction(list: Action[], key: string, name: string) {
    if (!blank?.setPositions || !blank.layout) return;
    list.push({
      label: numberTitle + "…", specimenAction: "number",
      run: () => editNumber({ key, name, value: blank.layout?.numbers.get(key) ?? "" }),
    });
  }
  function changeNumber() {
    if (!numberEdit || !blank?.setPositions || !blank.layout || badNumber || busy) return;
    try {
      blank.setPositions(blank.rows, withWorkNumber(blank.layout, numberEdit.key, numberValue));
      editNumber(undefined);
    } catch (error) {
      editNumber({ ...numberEdit, error: diagnostic(error instanceof Error ? error.message : String(error)) });
    }
  }
  const scopeMap = useMemo(() => scopeTargets(scopesEnabled ? hierarchy : null, samplesById), [scopesEnabled, hierarchy, samplesById]);
  const scopeReady = (key:string) => key === fileScope ? !!samplesById.size : scopeMap.has(key);
  function scopeIds(target: TreeFocus, source?:string) {
    if (target.compensation || (target.report && target.kind === "root")) return [];
    const keys = target.kind === "root" ? scopeMap.get(null) : target.kind === "node" ? scopeMap.get(target.id) : undefined;
    return keys?.filter(k => k !== source) ?? [];
  }
  const controls = useMemo(() => {
    const lookup = new Map<string, ExperimentNode>();
    for (const node of hierarchy?.nodes ?? [])
      if (node.control?.kind === "ordinary") lookup.set(node.control.source_id, node);
    return lookup;
  }, [hierarchy]);
  const [destination, setDestination] = useState<{source:Sample; target:{kind:"node"; id:string}; name:string}>();
  const draggingPlot = useRef<string | undefined>(undefined);
  const [marked, mark] = useState<string[]>([]);
  const [drop, setDrop] = useState("");
  const [notice, announce] = useState("");
  const [failure, fail] = useState("");
  const sorting=useRef<{item:Item;workspace:Workspace;canRelocate:boolean}|undefined>(undefined);
  const [moving, setMoving] = useState<MoveDraft>();
  const movePlan = moving && planTreeMove(workspace,moving.ids);
  const groupMove=moving?.specimen;
  const groups=hierarchy?.nodes.filter(n=>n.kind==="group")??[];
  const canCreate=workspace.can_undo_organization!==undefined;
  const moveBlocked=groupMove?undefined:movePlan?.problem==="empty"&&canCreate?undefined:movePlan?.problem;
  const issue=hierarchy&&moving&&!moving.destination
    ? labelIssue(hierarchy,groupMove?"group":"specimen",moving.parent,moving.name,undefined,blank?.rows) : undefined;
  const destinationParent=groupMove&&moving?.destination?(moving.destination==="root:"?null:moving.destination.slice(3)):moving?.parent??null;
  const tooDeep=hierarchy&&moving&&(!moving.destination||groupMove)&&!fitsSpecimen(hierarchy,destinationParent,!!groupMove&&!moving.destination);
  const sameName=groupMove&&moving?.destination&&hierarchy&&labelIssue(hierarchy,"specimen",destinationParent,groupMove.name,groupMove,blank?.rows);
  const duplicateMove=sameName==="pending"||sameName==="duplicate";
  const renameIssue=hierarchy&&rename?.node&&labelIssue(hierarchy,rename.node.kind,rename.node.parent_id,rename.value,rename.node,blank?.rows);
  const anchor = useRef<string | undefined>(undefined);
  const dragging = useRef<string | undefined>(undefined);
  // Copying is tied to an analysis, not the active window. Invalidate a
  // stale copy if the source plots, gates, channels or factors change.
  const sourceCopy = useMemo(() => {
    if (!transferable || !clipboard || clipboard.session !== blank?.session) return;
    const s = workspace.samples.find(row => row.id === clipboard.source);
    if (!s) return;
    if (clipboard.events) {
      if (blank && canCopyEvents(s, workspace) && clipboard.signature === eventSignature(s)) return s;
    } else if (templateEligible(s) && clipboard.signature === analysisSignature(s, clipboard.plot)) return s;
  }, [transferable, workspace, clipboard, blank?.session]);
  const copied = clipboard?.events ? undefined : sourceCopy;
  const copiedPlot = copied?.plots.find(plot => plot.id === clipboard?.plot);
  const plotPasteHint = [
    copied && copiedPlot ? label(copied) : undefined, copiedPlot?.name,
    zh ? "按图名预览新增或替换，保留其他图" : "Preview by plot name and keep unrelated plots",
  ].filter(Boolean).join(" · ");
  const events = clipboard?.events ? sourceCopy : undefined;
  const selectedBlank = selection.kind === "other"
    ? blank?.rows.find(row => blankTreeId(row.id) === selection.id)
    : undefined;
  const treeSelection = selection.kind === "sample" ? marked : [];
  // A well menu always addresses its displayed tube. The tree multi-selection
  // remains intact on dismissal and must never expand the scope of a plate edit.
  const markedIds = menu?.fromWell ? [] : treeSelection;
  useEffect(() => {
    if (clipboard && !clipboard.events && !clipboard.bundle && !sourceCopy &&
        clipboard.session === blank?.session && transferable)
      announce(zh ? "来源分析已变化，请重新复制。" : "Source analysis changed. Copy the template again.");
    if ((clipboard && !sourceCopy) || (treeCopy && "clip" in treeCopy && !specimenClip)) setTreeCopy(undefined);
  }, [clipboard, sourceCopy, treeCopy, specimenClip, blank?.session, transferable, zh]);
  useEffect(() => {
    if (!matrixCopy || matrix) return;
    setTreeCopy(undefined);
    if (matrixCopy.session === compensationTree?.session)
      fail(zh ? "来源补偿已变化，请重新复制。" : "Compensation changed. Copy the matrix again.");
  }, [matrixCopy, matrix, compensationTree?.session, zh]);
  // Copy may finish while the workspace is busy. Only a newer copy or a
  // session boundary invalidates an outstanding snapshot request.
  useLayoutEffect(() => () => { copyRequest.current = nextTreeCopy(); }, [specimenTemplates?.session, compensationTree?.session]);
  useEffect(() => {
    const cancel = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || (!draggingSettings.current && !sorting.current && !dragging.current && !draggingSpecimen.current && !draggingMatrix.current && !draggingReport.current)) return;
      sorting.current=undefined;
      dragging.current=undefined;
      draggingPlot.current=undefined;
      draggingSettings.current = undefined;
      draggingReport.current = undefined;
      draggingSpecimen.current = undefined;
      draggingMatrix.current = undefined;
      setDrop("");
    };
    document.addEventListener("keydown", cancel, true);
    return () => document.removeEventListener("keydown", cancel, true);
  }, [specimenTemplates?.session, compensationTree?.session, reportsEnabled, scopesEnabled]);
  useEffect(() => {
    mark([]);
    anchor.current = undefined;
    announce("");
    fail("");
  }, [workspace.active_id, enabled, blank?.session, specimenTemplates?.session, compensationTree?.session]);
  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => announce(""), 5000);
    return () => clearTimeout(timeout);
  }, [notice]);
  useEffect(() => {
    setMenu(undefined);
    approve(undefined);
    // Keep the plot dialog on a rejected write, never across a session change.
    edit(current => {
      const plot = current?.plot;
      return plot && (enabled || deletePlotsEnabled) && workspace.samples.some(s => s.plots.includes(plot))
        ? current : undefined;
    });
    setMoving(undefined);
    setDestination(undefined);
    setSpecimenDrop(undefined);
    reviewSettings(undefined);
    draggingSettings.current = undefined;
    sorting.current=undefined;
    draggingMatrix.current = undefined;
    draggingReport.current = undefined;
    draggingSpecimen.current = undefined;
    dragging.current = undefined;
    draggingPlot.current = undefined;
    setDrop("");
  }, [workspace, busy, enabled, blank?.session, specimenTemplates?.session, compensationTree?.session, reportsEnabled, scopesEnabled, deletePlotsEnabled]);
  function sampleDoubleClick(s: Sample) {
    if (enabled && !busy && s.id !== active?.id) onSample(s.id);
  }
  function sampleClick(event: MouseEvent | KeyboardEvent, s: Sample) {
    // Native double-click dispatches two clicks; select only once.
    if ("button" in event && event.detail > 1) return;
    const tree = event.currentTarget.closest(".experiment-tree");
    const order = Array.from(tree?.querySelectorAll<HTMLElement>("[data-tree-sample]") ?? [])
      .filter((n) => n.getClientRects().length)
      .map((n) => n.dataset.treeSample!);
    const list = selectTreeSamples(
      order,
      markedIds,
      s.id,
      anchor.current,
      event.shiftKey,
      event.ctrlKey || event.metaKey,
    );
    mark(list);
    if (!event.shiftKey) anchor.current = s.id;
    choose(
      list.length
        ? { kind: "sample", id: list.includes(s.id) ? s.id : list[list.length - 1] }
        : { kind: "root" },
    );
  }
  const picked = selection.leaves;
  const leaves = useMemo(() => enabled ? resolveLeaves(workspace,picked,blank?.session) : new Map<string,Leaf>(),
    [workspace,enabled,picked,blank?.session]);
  const manyLeaves = leaves.size > 1;
  const markedLeaf = (row: LeafRow) => !!picked && leafKind(row) === picked.kind && leaves.has(leafKey(row));
  const leafLabel = (picked?.kind==="plot" ? zh?"图":"Plots" : zh?"门":"Gates")+" · "+leaves.size;
  useEffect(()=>{
    if (picked && !leaves.size) choose({kind:"root"});
  },[picked,leaves]);
  function leafProps(row: Leaf) {
    if (!enabled) return {};
    const marked = markedLeaf(row);
    const batch = marked && manyLeaves;
    return {
      "data-tree-leaf": leafKind(row),
      "data-tree-marked": marked || undefined,
      "aria-pressed": marked,
      "aria-keyshortcuts": "Control+Space Meta+Space Shift+ArrowDown Shift+ArrowUp Control+A Meta+A Shift+F10"+
        (batch ? " Escape" : " F2 Control+C Meta+C"),
      // A single-item drag payload cannot represent a multi-selection.
      ...(batch ? {draggable:false, onDragStartCapture:(e:DragEvent<HTMLElement>)=>{
        e.preventDefault();
        e.stopPropagation();
      }} : {}),
    };
  }
  function leafFocus(row: LeafRow):TreeFocus | undefined {
    const kind = leafKind(row), id = row.plot?.id ?? row.gate?.id;
    if (!kind || !id || !row.sample || !enabled) return;
    const key=leafKey(row);
    return {kind:"other",id,leaves:{kind,keys:[key],anchor:key,session:blank?.session}};
  }
  function chooseLeaves(e: MenuEvent, row: LeafRow, delta=0, all=false) {
    const kind = leafKind(row);
    if (!kind || !enabled || busy) return;
    const rows = Array.from(e.currentTarget.closest(".experiment-tree")
      ?.querySelectorAll<HTMLElement>('[data-tree-leaf="'+kind+'"]') ?? [])
      .filter(el=>!el.closest("details:not([open])") && el.getClientRects().length && !el.matches(":disabled"));
    const order = rows.map(({dataset:d})=>JSON.stringify([d.sampleId,d.plotId ?? d.gateId]));
    const start = leafKey(row), from = order.indexOf(start), index = from+delta;
    if (from<0 || !rows[index]) return;
    const current = picked?.kind===kind && leaves.size ? picked : undefined;
    const anchor = e.shiftKey && current && order.includes(current.anchor)
      ? current.anchor : delta ? start : order[index];
    const requested = all ? order : selectTreeSamples(order, current?.keys ?? [], order[index], anchor,
      e.shiftKey,e.ctrlKey||e.metaKey);
    const included = new Set(requested);
    const keys = order.filter(key=>included.has(key));
    setPlotName(undefined);
    announce("");
    rows[index].focus({preventScroll:!delta});
    if (!keys.length) return choose({kind:"root"});
    const focus = included.has(order[index]) ? order[index] : keys[keys.length-1];
    const data = rows[order.indexOf(focus)].dataset;
    choose({kind:"other",id:(data.plotId ?? data.gateId)!,
      leaves:{kind,keys,anchor:keys.includes(anchor)?anchor:focus,session:blank?.session}});
  }
  function leafClick(e: MouseEvent<HTMLElement>,row:Leaf) {
    if (enabled && (e.ctrlKey || e.metaKey || e.shiftKey)) {
      chooseLeaves(e,row);
      return true;
    }
    choose(leafFocus(row) ?? {kind:"other",id:(row.plot ?? row.gate).id});
    return false;
  }
  function leafKeyDown(e: KeyboardEvent<HTMLElement>,row:Target) {
    if (!enabled || !leafKind(row)) return false;
    const mod=e.ctrlKey||e.metaKey;
    if (!e.altKey && mod && !e.shiftKey && (e.code==="KeyA" || e.code==="Space")) {
      if (!e.repeat) chooseLeaves(e,row,0,e.code==="KeyA");
    } else if (!e.altKey && e.shiftKey && (e.key==="ArrowUp" || e.key==="ArrowDown")) {
      chooseLeaves(e,row,e.key==="ArrowUp"?-1:1);
    } else if (manyLeaves && markedLeaf(row)) {
      if (e.key==="Escape") choose({kind:"root"});
      else if (!mod && !e.altKey && !e.shiftKey && (e.key==="Enter" || e.key===" ")) context(e,row);
      else if (!["Delete","Backspace","F2"].includes(e.key) &&
        !(mod && (["KeyC","KeyV","KeyD","KeyX"].includes(e.code) || /^Digit[1-6]$/.test(e.code)))) return false;
    } else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  }

  const selectedBranches = useMemo(() => {
    if (!enabled || selection.kind !== "node" || selection.report || selection.compensation) return [];
    const ids = selection.members;
    const kind = nodes.get(selection.id)?.kind;
    if (!ids?.includes(selection.id) || !kind || ids.some(id=>nodes.get(id)?.kind!==kind)) return [selection.id];
    return ids;
  }, [enabled, selection, nodes]);
  const manyBranches = selectedBranches.length > 1;
  const markedBranch = (target: Target) => manyBranches && target.kind === "node" &&
    !target.report && !target.compensation && selectedBranches.includes(target.id);
  const selectedSamples = useMemo(() =>
    manyBranches ? scopedSamples(workspace, branchSamples(workspace,selectedBranches)) : [],
    [workspace, selectedBranches, manyBranches]);
  function branchRows(el: HTMLElement, kind: ExperimentNode["kind"]) {
    return Array.from(el.closest(".experiment-tree")?.querySelectorAll<HTMLElement>("[data-branch-id]") ?? [])
      .filter(row=>row.getClientRects().length && nodes.get(row.dataset.branchId!)?.kind===kind);
  }
  function selectBranch(e: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>, node: ExperimentNode, all=false) {
    if (busy || !enabled) return;
    const id = node.id;
    const order = branchRows(e.currentTarget,node.kind).map(row=>row.dataset.branchId!);
    const same = selection.kind==="node" && nodes.get(selection.id)?.kind===node.kind && selectedBranches.length;
    const base = same && selection.kind==="node" ? selection.anchor ?? selection.id : undefined;
    const anchorId = base && order.includes(base) && e.shiftKey ? base : id;
    const next = all ? order : selectTreeSamples(order, same ? selectedBranches : [], id, anchorId,
      e.shiftKey, e.ctrlKey||e.metaKey);
    if (!next.length) return choose({kind:"root"});
    const focus = next.includes(id) ? id : next[next.length-1];
    choose({kind:"node", id:focus, members:next, anchor:next.includes(anchorId)?anchorId:focus});
  }
  // Menu, keyboard and Organize all request the same checked preview. A
  // protected descendant blocks the entire selection, including an empty control.
  function branchDeletion(target: Target): Action | undefined {
    const node = nodeFor(target);
    if (!enabled || !blank?.removeBranches || !node || target.report || target.compensation) return;
    const roots = markedBranch(target) ? selectedBranches : [node.id];
    const issue = branchRemovalIssue(workspace, roots, zh);
    const label = node.kind === "group"
      ? t(roots.length > 1 ? "tree.deleteGroups" : "tree.deleteGroup")
      : t(roots.length > 1 ? "tree.deleteSpecimens" : "tree.deleteSpecimen");
    return {
      label, action:"removeBranches", title:issue, disabled:!!issue,
      key:roots.length > 1 ? String(roots.length) : "Del",
      run:() => {
        fail(issue ?? "");
        if (!issue) blank.removeBranches?.(roots);
      },
    };
  }
  function branchKey(e: KeyboardEvent<HTMLElement>, node: ExperimentNode) {
    const target = { kind:"node" as const, id:node.id };
    if (busy || !enabled || e.target!==e.currentTarget || e.nativeEvent.isComposing) return;
    const mod=e.ctrlKey||e.metaKey;
    if (e.key==="Escape" && manyBranches) choose(target);
    else if (!mod && !e.altKey && !e.shiftKey && e.key === "Delete") {
      if (!e.repeat && e.keyCode !== 229) branchDeletion(target)?.run?.();
    }
    else if (!e.altKey && mod && e.code==="KeyA") selectBranch(e,node,true);
    else if (!e.altKey && mod && e.code==="Space") selectBranch(e,node);
    else if (!e.altKey && e.shiftKey && (e.key==="ArrowUp"||e.key==="ArrowDown")) {
      const list=branchRows(e.currentTarget,node.kind);
      const el=list[list.indexOf(e.currentTarget)+(e.key==="ArrowUp"?-1:1)];
      const next=el && nodes.get(el.dataset.branchId!);
      if (next) { el.focus();selectBranch(e,next); }
    } else if (manyBranches && markedBranch(target) &&
        (e.key==="F2" || (mod && ["KeyC","KeyD","KeyV"].includes(e.code)) ||
        (e.altKey && ["ArrowUp","ArrowDown"].includes(e.key)))) {
      // Commands for just one item are not valid while a range is selected.
    } else return keyboard(e,target);
    e.preventDefault();
    e.stopPropagation();
  }
  function expandSelected(open: boolean) {
    for (const id of selectedBranches) expandBranch({kind:"node",id},open);
  }
  function targets(target: Target, source = copied ?? active) {
    const selected = treeSampleIds(workspace, target, markedIds);
    return workspace.samples.filter((s) => s.id !== source?.id && selected.includes(s.id));
  }
  function sourceFor(target: Target) {
    if (target.kind !== "sample") return;
    return target.sample ?? workspace.samples.find(row => row.id === target.id);
  }
  function canTransfer(s?: Sample): s is Sample {
    return transferable && !!s && (!!onTemplate || s === active) && templateEligible(s);
  }
  function canCopy(target: Target) {
    return markedIds.length <= 1 && canTransfer(sourceFor(target));
  }
  function copy(value: TreeCopy | MatrixCopy | CytometerCopy | undefined) {
    copyRequest.current = nextTreeCopy();
    setTreeCopy(value);
    return copyRequest.current;
  }
  const nodeFor = (target: TreeSelection) => target.kind === "node" ? nodes.get(target.id) : undefined;
  const canCopySpecimen = (node?: ExperimentNode) =>
    !!node && node.kind === "specimen" && !node.control && !!specimenTemplates?.canCopy(node.id);
  async function copySpecimen(node: ExperimentNode) {
    if (!specimenTemplates || !canCopySpecimen(node) || busy) return;
    const request = copy(undefined);
    announce("");
    fail("");
    try {
      const clip = await specimenTemplates.copy(node.id);
      if (!clip || request !== copyRequest.current) return;
      setTreeCopy({clip, session:specimenTemplates.session});
    } catch (error) {
      if (request === copyRequest.current) fail(diagnostic(error instanceof Error ? error.message : String(error)));
    }
  }
  function pasteSpecimen(target: TreeSelection) {
    if (!specimenTemplates || !specimenClip || busy) return;
    const node = nodeFor(target);
    if (target.kind !== "root" && (!node || node.control || node.id === specimenClip.source)) return;
    return () => specimenTemplates.open({
      kind: node?.kind === "specimen" ? "paste" : "new", node: node?.id, clip:specimenClip,
    });
  }
  function matrixSource(target: TreeSelection) {
    const control = nodeFor(target)?.control;
    if (control?.kind === "ordinary") return control.source_id;
    if (target.kind === "sample" && idsFor(target).length === 1) return target.id;
  }
  function copyAggregate(nodeId: string) {
    if (busy || !compensationTree) return;
    const clip = aggregateClip(workspace,nodeId);
    copy(clip ? {matrix:clip, session:compensationTree.session} : undefined);
    fail(clip ? "" : (zh ? "请先检查对照拟合与汇总矩阵。" : "Review the control fits and aggregate matrix first."));
    announce(clip ? (zh ? "已复制汇总补偿" : "Copied aggregate compensation") + " · " + clip.name : "");
  }
  async function copyMatrix(source: string) {
    if (busy || !compensationTree?.canCopy(source)) return;
    const request = copy(undefined);
    announce("");
    fail("");
    try {
      const result = await compensationTree.copy(source);
      if (request !== copyRequest.current || !result || result.source !== source) return;
      setTreeCopy({matrix:result, session:compensationTree.session});
      announce((zh ? "已复制补偿" : "Copied compensation") + " · " + (samplesById.get(source)?.name ?? source));
    } catch (error) {
      if (request === copyRequest.current) fail(diagnostic(error instanceof Error ? error.message : String(error)));
    }
  }
  function matrixRecipients(target: TreeSelection, source?: string) {
    if (target.kind === "other") return [];
    return compensationTargets(workspace, idsFor(target), source);
  }
  function pasteMatrix(target: TreeSelection) {
    if (!compensationTree || !matrix || busy) return;
    const ids = matrixRecipients(target, matrix.source);
    if (ids.length) return () => compensationTree.open({kind:"paste", ids, clip:matrix});
  }
  const copySettingsName = zh ? "复制采集设置" : "Copy cytometer settings";
  const pasteSettingsName = zh ? "粘贴采集设置…" : "Paste cytometer settings…";
  const canCopySettings = (s?: Sample) => !!s && s.channels.some((_,i)=>canAlias(s,i));
  function readSettings(s: Sample) {
    if (busy || !canCopySettings(s) || samplesById.get(s.id)!==s) return;
    try {
      return cytometerTemplate(s, aliases);
    } catch {
      fail(zh ? "无法核对通道别名。" : "Unable to verify channel aliases.");
    }
  }
  function makeSettingsCopy(s: Sample): CytometerCopy | undefined {
    const template = readSettings(s);
    if (template && settingsSession) return {
      cytometer: s.id, identity: settingsStamp(s), template, session: settingsSession,
    };
  }
  function copySettings(s: Sample) {
    fail("");
    const clip = makeSettingsCopy(s);
    copy(clip);
    announce(clip ? (zh ? "已复制采集设置" : "Copied cytometer settings") + " · " + label(s) : "");
  }
  function pasteSettings(target: TreeFocus, clip = settings) {
    if (!settingsSession || !clip || busy || target.kind==="other" || target.analysis || target.report ||
        target.compensation || !currentSettings(clip)) return;
    const ids = target.kind==="sample" && target.cytometer ? [target.id] : idsFor(target);
    const recipients = ids.filter(id => id !== clip.cytometer);
    if (!recipients.length || recipients.some(id=>!samplesById.has(id))) return;
    return () => reviewSettings({sample:clip.cytometer, template:clip.template, targets:recipients});
  }
  function settingsActions(target: Target, sample: Sample): Action[] {
    const rows: Action[] = [];
    if (!onInfo || samplesById.get(sample.id)!==sample) return rows;
    rows.push({
      cytometerAction:"open", label: zh?"采集与仪器…":"Acquisition & instrument…", key:"Enter",
      run:()=>onInfo([sample.id],"instrument"),
    },{
      cytometerAction:"edit", label:zh?"通道别名…":"Channel aliases…",
      run:()=>onInfo([sample.id],"aliases"),
    });
    const valid = canCopySettings(sample);
    const paste = pasteSettings(target);
    if (settingsSession) rows.push({
      cytometerAction:"copy", label:copySettingsName, disabled:!valid, key:valid?"Ctrl+C":undefined,
      run:()=>copySettings(sample),
    },{
      cytometerAction:"paste", label:pasteSettingsName, disabled:!paste, key:paste?"Ctrl+V":undefined, run:paste,
    });
    if (onApplyAliases) rows.push({
      cytometerAction:"import", label:zh?"导入采集设置…":"Import cytometer settings…",
      run:()=>reviewSettings({targets:[sample.id]}),
    });
    rows.push({
      cytometerAction:"export", label:zh?"导出采集设置…":"Export cytometer settings…", disabled:!valid,
      run:()=>{
        const file = readSettings(sample);
        if (file) downloadBlob(new Blob([JSON.stringify(file)],{type:"application/json"}),"CytoGlint.cytometer.json");
      },
    });
    return rows;
  }
  function copyTemplate(target: Target) {
    const s = sourceFor(target);
    if (!canTransfer(s) || markedIds.length > 1) return;
    if(sampleBundles&&!target.analysis){
      try{
        const bundle=sampleBundles.read(s.id);
        copy({source:s.id,signature:analysisSignature(s),bundle,session:blank?.session});
        announce((zh?"已复制样本模板":"Copied sample template")+" · "+label(s));
      }catch(error){copy(undefined);sampleBundles.fail(error);}
      return;
    }
    retireGate(true);
    copy({source: s.id, signature: analysisSignature(s), session:blank?.session});
    announce((zh ? "已复制分析模板" : "Copied analysis template") + " · " + label(s));
  }
  function copySingle(s: Sample, plot: PlotState) {
    if (!onTemplate || !canTransfer(s) || plot.kind === "spectrum") return;
    if (samplesById.get(s.id) !== s || !s.plots.includes(plot)) return;
    retireGate(true);
    copy({source: s.id, signature: analysisSignature(s, plot.id), plot: plot.id, session:blank?.session});
    announce((zh ? "已复制图模板" : "Copied plot template") + " · " + plot.name);
  }
  function copyEvents(s:Sample, fromWell=false) {
    if (!blank || busy || (!fromWell && markedIds.length > 1) ||
        samplesById.get(s.id)!==s || !canCopyEvents(s, workspace)) return;
    copy({source:s.id, signature:eventSignature(s), events:true, session:blank.session});
    announce((zh ? "已复制事件" : "Copied events") + " · " + (s.display_name ?? s.name));
  }
  function pasteBlank(row: BlankRow) {
    if (!blank || !sourceCopy || busy) return;
    blank.open({
      kind:events ? "pasteEvents" : "pasteAnalysis",
      id:row.id, source:sourceCopy.id, plot:clipboard?.plot,
    });
  }
  function applyBundle(target:Target,source:Sample,bundle?:import("./sample-bundle").SampleBundle){
    if(!sampleBundles||busy)return;
    try{ sampleBundles.paste(bundle??sampleBundles.read(source.id),targets(target,source).map(s=>s.id)); }
    catch(problem){sampleBundles.fail(problem);}
  }
  function newSample(node:string|undefined,source:Sample,whole:boolean){
    const matrix=canCopyMatrix(source);
    const follow=whole?{source:source.id,matrix,report:true,
      skipGroup:!!(matrix&&!source.compensation_source_id&&!source.ordinary_source)}:undefined;
    blank?.open({kind:"new",node,source:source.id,follow});
  }
  function ask(
    target: Target,
    source = copied ?? active,
    plot = copied ? clipboard?.plot : undefined,
    replace = !!copied && !plot,
  ) {
    const list = targets(target, source);
    if (!canTransfer(source) || busy || !list.length) return;
    const differs = list.some((s) =>
      source.channels.some((c) => s.channels.some((d) => c.name === d.name && c.label !== d.label)),
    );
    // A copied Analysis replaces the target, with a preview and explicit
    // confirmation. Plot paste matches the selected window by name.
    if (onTemplate && (plot || differs || replace || source.post_gain || source !== active)) {
      onTemplate({
        source: source.id,
        plot: plot || undefined,
        targets: list.map((s) => s.id),
        mode: plot ? "plot" : replace ? "replace" : "append",
      });
      return;
    }
    approve({ source, targets: list });
  }
  function apply() {
    if (!active || !approval || busy || !eligible || active !== approval.source) return;
    const ids = approval.targets.map((s) => s.id);
    if (!ids.length || approval.targets.some((s) => incompatibleTarget(active, s, zh))) return;
    approve(undefined);
    void onRun(() => applyTemplate(active.id, ids)).then((ok) => {
      if (ok) {
        copy(undefined);
        announce(
          zh
            ? `已追加到 ${ids.length} 个样本 · 可逐个撤销`
            : `Appended to ${ids.length} sample${ids.length === 1 ? "" : "s"} · Undo per sample`,
        );
      }
    });
  }
  const {open:save,dialog:gmlDialog}=useGatingExport(workspace,zh);
  function renameTarget({ gate, plot }: Target) {
    const item = gate ?? plot;
    if (item && item.can_rename !== false) edit({ gate, plot, value: item.name });
  }
  const plotEdit = rename?.plot && plotNameEdit(rename.plot.name, rename.value);
  const plotError = plotNameError(zh, rename?.failed ? "failed" : plotEdit?.issue);
  function renameNow() {
    if (!rename || busy || plotEdit?.issue) return;
    const name = rename.value.trim();
    if (!name || name === (rename.gate ?? rename.plot)?.name) return;
    const { gate, plot, node } = rename;
    if(node){
      if(renameIssue || !enabled)return;
      edit(undefined);
      void singleChange(()=>treeBridge.renameExperimentNode(node.id,name));
      return;
    }
    if (plot) {
      if (plot.can_rename === false || !workspace.samples.some(s => s.plots.includes(plot) && plotAllowed(s, plot))) return;
      void onRun(() => setPlot(plot.id, { name })).then(ok =>
        edit(current => current !== rename ? current : ok ? undefined : { ...rename, failed:true }));
    } else if (gate) {
      edit(undefined);
      void onRun(() => setGate(gate.id, { name }));
    }
  }
  // For NCF, only the loaded well, its Analysis node, gates and its own plots
  // have local commands. Never infer editability from a matching ID alone.
  const plotAllowed = (s: Sample, plot: PlotState) => enabled ||
    (deletePlotsEnabled && active === s && s.plots.includes(plot));
  const menuAllowed = (target: Target) => enabled || (
    deletePlotsEnabled && !!active && target.sample === active && !target.report && !target.compensation &&
    ((target.kind === "sample" && target.id === active.id) ||
      (target.kind === "other" && (target.logical === true || (!!target.plot && plotAllowed(active, target.plot)) ||
        (!!gateTools && !!target.gate && active.gates.includes(target.gate)))))
  );
  function plotTile(s: Sample, plot: PlotState) {
    return Array.from(document.querySelectorAll<HTMLElement>(".plot-tile")).find(
      tile => tile.dataset.plotId === plot.id && tile.dataset.sampleId === s.id,
    );
  }
  async function openPlot(s: Sample, plot: PlotState) {
    if (busy || (!enabled && s !== active) || !s.plots.includes(plot)) return false;
    // Activating the current ID is a no-op. A tree command should still
    // reveal the plot, without leaving zoom or changing the compare layout.
    plotTile(s, plot)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    return onPlot(plot, s.id);
  }
  async function selectPlot(s: Sample, plot: PlotState) {
    if (busy) return;
    if (plot.can_rename === false || !plotAllowed(s, plot)) return openPlot(s, plot);
    // Local plot activation does not set the global busy flag. Keep the
    // real input mounted for the first key, including IME composition.
    const target = {sampleId:s.id, plotId:plot.id, original:plot.name, opening:true};
    setPlotName(target);
    const opened = await openPlot(s, plot);
    setPlotName(current => current !== target ? current : opened ? { ...target, opening:false } : undefined);
  }
  // Accept keystrokes while activation is in flight. Once it settles, a
  // failed activation, undo, or sample change must discard the old target.
  const nameTarget = plotName && (plotName.opening || busy || (
    active && workspace.active_plot_id === plotName.plotId &&
    active.plots.some(plot => plotNameMatches(plotName, active, plot) && plotAllowed(active, plot))
  )) ? plotName : undefined;
  useEffect(() => {
    if (plotName && !nameTarget) setPlotName(undefined);
  }, [plotName, nameTarget]);
  function plotEditor(s:Sample, plot:PlotState) {
    if (!nameTarget || !plotNameMatches(nameTarget, s, plot) || !plotAllowed(s, plot)) return null;
    return <PlotNameInput zh={zh} busy={busy || nameTarget.opening} plot={plot}
      shortcut={event => keyboard(event, {kind:"other", id:plot.id, sample:s, plot})}
      save={name => onRun(() => setPlot(plot.id, { name }))}
      close={() => setPlotName(current => current === plotName ? undefined : current)} />;
  }
  const sourceMenu: SourceSampleMenu | undefined = !enabled && active && deletePlotsEnabled
    ? (event, renameWell) => context(event, {kind:"sample", id:active.id, sample:active, renameWell})
    : undefined;
  function context(e: MenuEvent, target: Target) {
    if (!menuAllowed(target)) return;
    e.preventDefault();
    e.stopPropagation();
    if (busy) return;
    const bounds = e.currentTarget.getBoundingClientRect();
    // Context actions address the clicked sample without changing the selection.
    if (target.cytometer || target.compensation || target.report || target.analysis) focusChild(target);
    else if (!isSample(target) && !markedBranch(target) && !markedLeaf(target)) choose(leafFocus(target) ?? commandTarget(target));
    setMenu({
      x: "clientX" in e ? e.clientX : bounds.left,
      y: "clientY" in e ? e.clientY : bounds.bottom,
      target,
      trigger: e.currentTarget instanceof HTMLInputElement && e.currentTarget.previousElementSibling instanceof HTMLButtonElement
        ? e.currentTarget.previousElementSibling : e.currentTarget,
    });
  }
  const wellMenu = enabled ? (event: MenuEvent, sample: Sample, trigger: HTMLElement) => {
    event.preventDefault();
    event.stopPropagation();
    if (busy || samplesById.get(sample.id) !== sample) return;
    const anchor = trigger.getBoundingClientRect();
    const mouse = "clientX" in event && event.detail > 0;
    setMenu({
      target: { kind: "sample", id: sample.id, sample },
      trigger, fromWell: true,
      x: mouse ? event.clientX : anchor.left,
      y: mouse ? event.clientY : anchor.bottom,
    });
  } : undefined;
  const expandName = zh ? "展开全部子节点" : "Expand all children";
  const collapseName = zh ? "折叠全部子节点" : "Collapse all children";
  const moveName = zh ? "移动到标本" : "Move to specimen";
  const toGroup=zh?"移动到组":"Move to group";
  const renameNode=(node:ExperimentNode)=>{
    choose({kind:"node",id:node.id});
    edit({node,value:node.name});
  };
  const idsFor=(target:TreeSelection)=>treeSampleIds(workspace,target,markedIds);
  const expandBranch=(target:TreeSelection, open:boolean)=>{
    if (!busy && enabled) expand(target,idsFor(target),open);
  };
  const batch=async(action:()=>Promise<TreeOperationResult>)=>{
    fail("");
    announce("");
    let failed=false;
    const ok=await onRun(async()=>{
      const result=await action();
      if(result.error){
        failed=true;
        const message=result.restored
          ? (zh?"操作失败，已还原图或样本位置":"Operation failed. Plot visibility or sample placement restored.")
          : (zh?"操作未完成，请检查当前实验树":"Operation incomplete. Check the experiment tree.");
        fail(message+" · "+diagnostic(result.error));
      }
      return result.workspace;
    });
    return ok&&!failed;
  };
  const visibility=async(ids:string[],open:boolean)=>{
    // A source tree includes wells in other sessions. Only the loaded well
    // may send visibility edits, regardless of any previous tree selection.
    if(busy || (!enabled && (ids.length !== 1 || ids[0] !== active?.id)))return;
    const samples=scopedSamples(workspace,ids);
    const plots=samples.flatMap(s=>s.plots);
    const changed=plots.filter(p=>p.visible!==open).length;
    if(!plots.length)return;
    if(changed && !await batch(()=>setTreePlots(workspace,ids,open,treeBridge)))return;
    if(!changed)fail("");
    onReveal?.(open ? {type:"open",ids,plot:plots[0].id} : {type:"close",ids});
    announce((open?(zh?"已打开图":"Plots opened"):(zh?"已最小化图":"Plots minimized"))+" · "+(open?plots.length:changed));
  };
  const openOwner=async(s:Sample,g:Gate)=>{
    const owner=s.plots?.find(p=>p.id===g.owner_plot_id);
    if(!owner||busy)return;
    if(s.id===workspace.active_id){
      onGate(s,g);
    }else{
      if(!enabled)return;
      // Showing a different sample's plot must not discard the active edit.
      if(!owner.visible&&!await onRun(()=>setPlotVisible(owner.id,true)))return;
    }
    onReveal?.({type:"owner",id:s.id,plot:owner.id});
  };
  const singleChange=(request:()=>Promise<Workspace>)=>batch(async()=>{
    try{return {workspace:await request()};}
    catch(error){
      return {workspace:await treeBridge.initialize(),error:error instanceof Error?error.message:String(error)};
    }
  });
  const reorder=async(position:TreePosition)=>{
    if(!enabled||busy)return;
    const {item,parent,index}=position;
    const ok=await singleChange(()=>item.kind==="node"
      ?treeBridge.moveExperimentNode(item.id,parent,index)
      :treeBridge.moveExperimentSample(item.id,parent!,index));
    if(!ok)return;
    choose(item);
    if(item.kind==="sample"){mark([item.id]);anchor.current=item.id;}
    if(item.kind==="node" && nodes.get(item.id)?.parent_id !== parent){
      if(parent)expand({kind:"node",id:parent},[],true);
      announce(zh?"已移动节点":"Branch moved");
    }else announce(zh?"已调整顺序":"Order updated");
  };
  function moveSamples(ids: string[]) {
    if (!enabled || busy || !hierarchy || !ids.length) return;
    setMoving({
      ids, destination: planTreeMove(workspace, ids).destinations[0]?.id ?? "",
      parent: commonParent(hierarchy, ids), name: "",
    });
  }
  const move=async()=>{
    if(!enabled||busy||!moving||!movePlan||moveBlocked||!hierarchy||issue||tooDeep||duplicateMove)return;
    const {ids,destination,parent}=moving;
    const name=moving.name.trim();
    let placed=destination;
    setMoving(undefined);
    if(groupMove){
      if(destination){
        const group=destination==="root:"?null:destination.slice(3);
        if(group===groupMove.parent_id||group!==null&&!groups.some(g=>g.id===group))return;
        if(!await singleChange(()=>treeBridge.moveExperimentNode(groupMove.id,group)))return;
        if(group)expand({kind:"node",id:group},[],true);
      }else{
        if(!canCreate||!canGroup(workspace,groupMove))return;
        if(!await batch(()=>newGroup(workspace,groupMove.id,parent,name,treeBridge)))return;
        if(parent)expand({kind:"node",id:parent},[],true);
      }
      choose({kind:"node",id:groupMove.id});
      announce(zh?"已移动标本":"Specimen moved");
      return;
    }
    if(destination){
      if(!movePlan.destinations.some(n=>n.id===destination))return;
      if(!await batch(()=>moveTreeSamples(workspace,ids,destination,treeBridge)))return;
    }else{
      if(!canCreate)return;
      if(!await batch(async()=>{
        const next=await newSpecimen(workspace,ids,parent,name,treeBridge);
        placed=next.created??"";
        return next;
      }))return;
      if(parent)expand({kind:"node",id:parent},[],true);
    }
    expand({kind:"node",id:placed},ids,true);
    choose({kind:"sample",id:ids[0]});
    mark(ids);
    anchor.current=ids[0];
    announce((zh?"已移动样本":"Samples moved")+" · "+ids.length);
  };
  const copyName = zh ? "复制分析模板" : "Copy template";
  const bundleName=zh?"复制样本模板":"Copy sample template";
  const pasteBundleName=zh?"粘贴样本模板…":"Paste sample template…";
  const pasteName = clipboard?.plot
    ? (zh ? "粘贴图模板…" : "Paste plot template…")
    : (zh ? "粘贴分析模板…" : "Paste analysis template…");
  const nameAction = zh ? "重命名" : "Rename";
  const copyMatrixName = zh ? "复制补偿" : "Copy compensation";
  const pasteMatrixName = zh ? "粘贴补偿…" : "Paste compensation…";
  const linkHint = zh ? "请选择同一已发布补偿对照范围内的样本。" : "Select samples under the same published compensation control.";
  const copySpecimenName = zh ? "复制标本模板" : "Copy specimen template";
  const pasteSpecimenName = zh ? "粘贴标本模板…" : "Paste specimen template…";
  const pasteNewName = zh ? "粘贴为新标本…" : "Paste as new specimen…";
  const pasteAllName = zh ? "粘贴到所有标本…" : "Paste to all specimens…";
  const newBlankName = zh ? "新建空样本…" : "New blank sample…";
  const eventPasteName = zh ? "粘贴事件…" : "Paste events…";
  const newFromCopyName = zh ? "用复制的模板新建样本…" : "New sample from copied template…";
  const savePDFName = zh ? "保存 PDF" : "Save PDF";
  const copyReportName = zh ? "复制报告模板" : "Copy report template";
  const pasteReportName = zh ? "粘贴报告模板…" : "Paste report template…";
  function copyReport(id: string) {
    if (!reportTools || busy) return;
    fail("");
    try {
      copy(undefined);
      reportTools.copy(id);
    }
    catch (error) { fail(diagnostic(error instanceof Error ? error.message : String(error))); }
  }
  function reportRecipients(target: TreeFocus) {
    if (!canPasteReport || target.kind === "other" || target.analysis || target.compensation || scopeKey(target)) return [];
    const ids = idsFor(target);
    return target.kind === "sample" && ids.length === 1
      ? ids : ids.filter(id => id !== reportTools?.source);
  }
  function reportActions(target: Target) {
    const rows: Action[] = [];
    if (!reportTools || target.kind === "other") return rows;
    const ids = idsFor(target);
    const count = ids.length > 1 ? String(ids.length) : undefined;
    const customized = ids.filter(id => reportTools.has(id)).length;
    const recipients = reportRecipients(target);
    if (target.kind === "sample") {
      const id = target.id;
      rows.push(
        {reportAction:"open", label:zh ? "打开报告…" : "Open report…", run:() => reportTools.open(id),
          key:target.report ? "Enter" : undefined},
        {reportAction:"print", label:zh ? "打印…" : "Print…", run:() => reportTools.open(id, true)},
        {reportAction:"pdf", label:savePDFName, run:() => reportTools.open(id,"pdf")},
        {reportAction:"copy", label:copyReportName, run:() => copyReport(id),
          key:target.report ? "Ctrl+C" : undefined},
      );
      if (reportTools.exportFile) rows.push({
        reportAction:"export", label:zh ? "导出报告模板…" : "Export report template…",
        run:() => reportTools.exportFile?.(id),
      });
    }
    rows.push(
      {reportAction:"paste", label:pasteReportName, run:() => reportTools.paste(recipients),
        disabled:!recipients.length, key:recipients.length > 1 ? String(recipients.length) : recipients.length ? "Ctrl+V" : undefined},
      {reportAction:"import", label:zh ? "导入报告模板…" : "Import report template…",
        run:() => reportTools.importFile(ids), disabled:!ids.length, key:count},
      {reportAction:"reset", label:zh ? "恢复自动报告…" : "Restore automatic report…",
        run:() => reportTools.reset(ids), disabled:!customized, key:count && String(customized)},
      {reportAction:"undo", label:zh ? "撤销报告更改" : "Undo report change", run:() => reportTools.undo(),
        disabled:!reportTools.canUndo, key:target.report ? "Ctrl+Z" : undefined},
      {reportAction:"redo", label:zh ? "重做报告更改" : "Redo report change", run:() => reportTools.redo(),
        disabled:!reportTools.canRedo, key:target.report ? "Ctrl+Shift+Z" : undefined},
    );
    return rows;
  }
  const copyScopeName = zh ? "复制标本报告模板" : "Copy specimen report template";
  const pasteScopeName = zh ? "粘贴标本报告模板…" : "Paste specimen report template…";
  const openScopeName = zh ? "打开报告…" : "Open report…";
  const printScopeName = zh ? "打印…" : "Print…";
  const exportScopeName = zh ? "导出报告模板…" : "Export report template…";
  const importScopeName = zh ? "导入报告模板…" : "Import report template…";
  function copyScope(key: string) {
    if (!scopeTools || busy || key === fileScope || !scopeReady(key)) return;
    fail("");
    try {
      copy(undefined);
      scopeTools.copy(key);
    } catch (error) {
      fail(diagnostic(error instanceof Error ? error.message : String(error)));
    }
  }
  function scopeActions(target: Target) {
    const rows: Action[] = [];
    if (!scopeTools) return rows;
    const node = nodeFor(target);
    const key = scopeKey(target) ?? (node?.kind === "specimen" ? node.id : undefined);
    const ids = key ? (scopeReady(key) ? [key] : []) : scopeIds(target);
    const count = ids.length > 1 ? String(ids.length) : undefined;
    const shortcut = (name:string) => target.report ? name : undefined;
    if (key) {
      rows.push(
        {scopeAction:"open",label:openScopeName,key:shortcut("Enter"),disabled:!ids.length,run:()=>scopeTools.open(key)},
        {scopeAction:"print",label:printScopeName,key:shortcut("Ctrl+P"),disabled:!ids.length,run:()=>scopeTools.open(key,true)},
        {scopeAction:"pdf",label:savePDFName,disabled:!ids.length,run:()=>scopeTools.open(key,"pdf")},
      );
      if (key !== fileScope)
        rows.push({scopeAction:"copy",label:copyScopeName,key:shortcut("Ctrl+C"),disabled:!ids.length,run:()=>copyScope(key)});
    }
    if (key !== fileScope) {
      const recipients = scopeIds(target,scopeSource);
      rows.push({scopeAction:"paste",label:pasteScopeName, run:()=>scopeTools.paste(recipients),
        disabled:!canPasteScope || !recipients.length, key:!canPasteScope || !recipients.length
          ? undefined : recipients.length > 1 ? String(recipients.length) : "Ctrl+V"});
    }
    rows.push({scopeAction:"import",label:importScopeName,key:count,disabled:!ids.length,run:()=>scopeTools.importFile(ids)});
    if (key) rows.push({scopeAction:"export",label:exportScopeName,disabled:!ids.length,run:()=>scopeTools.exportFile(key)});
    rows.push(
      {scopeAction:"reset",label:zh?"恢复自动报告…":"Restore automatic report…",key:count,
        disabled:!ids.some(id=>scopeTools.has(id)),run:()=>scopeTools.reset(ids)},
      {scopeAction:"undo",label:zh?"撤销报告更改":"Undo report change",key:shortcut("Ctrl+Z"),
        disabled:!scopeTools.canUndo,run:scopeTools.undo},
      {scopeAction:"redo",label:zh?"重做报告更改":"Redo report change",key:shortcut("Ctrl+Shift+Z"),
        disabled:!scopeTools.canRedo,run:scopeTools.redo},
    );
    return rows;
  }
  function autoAction(target:Target):Action | undefined {
    const recover = compensationTree?.recover;
    if (!recover || target.kind==="root" || target.kind==="other") return;
    const source = matrixSource(target);
    const plan = autoRecovery(workspace, source ? samplesById.get(source) : undefined, nodeFor(target));
    if (!plan) return;
    const refresh=plan.mode==="refresh";
    return {
      compAction:refresh?"refresh-auto":"resume-auto",
      label:refresh ? (zh?"刷新自动补偿…":"Refresh auto compensation…") : (zh?"恢复自动补偿…":"Restore auto compensation…"),
      disabled:plan.disabled, title:plan.reason??undefined, run:()=>recover(plan),
    };
  }
  function matrixActions(target: Target) {
    const rows: Action[] = [];
    if (!compensationTree || target.kind === "other") return rows;
    const node = nodeFor(target);
    if (node?.control?.kind === "ordinary_specimen") {
      const id = node.control.specimen_id;
      if (target.compensation) {
        if (onAggregate) rows.push({
          compAction:"spillover", label:zh ? "溢出矩阵" : "Spillover matrix",
          run:()=>onAggregate(id,"spillover"),
        }, {
          compAction:"matrix", label:zh ? "补偿矩阵" : "Compensation matrix",
          run:()=>onAggregate(id,"inverse"),
        });
        const auto=autoAction(target);
        if (auto) rows.push(auto);
      }
      const scope = specimenScope(workspace,node.id);
      if (scope) {
        const kind = scope.published ? "unpublish" : "publish";
        const action = specimenAction(workspace,node.id,kind);
        const remaining = scope.published && scope.missing.length ? specimenAction(workspace,node.id,"link") : undefined;
        rows.push({
          compAction:kind, checked:scope.published, disabled:!action,
          key:String(scope.published ? scope.linked.length : scope.ids.length),
          label:scope.published ? (zh?"解除整组链接…":"Unlink group…") : (zh?"链接整组…":"Link group…"),
          title:action?undefined:scope.overlap?linkHint:(zh?"请核对汇总矩阵和样本来源":"Review the aggregate matrix and sample sources"),
          run:()=>{if(action)compensationTree.open(action)},
        });
        if (remaining) rows.push({
          compAction:"link", key:String(remaining.ids.length),
          label:zh?"链接其余样本…":"Link remaining samples…",
          run:()=>compensationTree.open(remaining),
        });
      }
      const valid = !!aggregateClip(workspace,node.id);
      rows.push({
        compAction:"copy", label:copyMatrixName, key:target.compensation ? "Ctrl+C" : undefined,
        disabled:!valid, title:valid ? undefined : zh ? "请先检查对照拟合与汇总矩阵" : "Review the control fits and aggregate matrix first",
        run:()=>copyAggregate(node.id),
      });
      return rows;
    }
    const source = matrixSource(target);
    const sample = source ? samplesById.get(source) : undefined;
    const owner = source ? controls.get(source) : undefined;
    const ids = matrixRecipients(target);
    if (!ids.length && !owner && !sample?.compensation_control && !target.compensation && !canCopyMatrix(sample))
      return rows;
    if (sample && matrixPresence(sample)) {
      rows.push(
        {compAction:"spillover", label:zh ? "溢出矩阵" : "Spillover matrix",
          run:() => onModel(sample, "compensation", "spillover")},
        {compAction:"matrix", label:zh ? "补偿矩阵" : "Compensation matrix",
          run:() => onModel(sample, "compensation", "inverse")},
      );
    }
    if (target.compensation) {
      const auto=autoAction(target);
      if (auto) rows.push(auto);
    }
    if (source) rows.push({
      compAction:"copy", label:copyMatrixName, key:target.compensation ? "Ctrl+C" : undefined,
      disabled:!compensationTree.canCopy(source), run:() => void copyMatrix(source),
    });
    if (source && (owner || sample?.compensation_control)) {
      const scope = controlScope(workspace, source);
      const missing = scope.filter(id => samplesById.get(id)?.compensation_source_id !== source);
      if (!workspace.explicit_experiment_hierarchy) {
        const linked = scope.filter(id => samplesById.get(id)?.compensation_source_id === source);
        rows.push({
          compAction:"link", label:zh ? "链接其余样本…" : "Link remaining samples…", key:String(missing.length),
          disabled:!missing.length || !sample?.compensation_state,
          run:() => compensationTree.open({kind:"link", ids:missing, source}),
        }, {
          compAction:"unlink", label:zh ? "解除整组链接…" : "Unlink group…", key:String(linked.length),
          disabled:!linked.length,
          run:() => compensationTree.open({kind:"unlink", ids:linked}),
        });
        return rows;
      }
      if (!owner) return rows;
      const published = !!owner.scope_enabled;
      if (published && missing.length) rows.push({
        compAction:"link", label:zh ? "链接其余样本…" : "Link remaining samples…", key:String(missing.length),
        disabled:linkSource(workspace, missing) !== source,
        run:() => compensationTree.open({kind:"link", ids:missing, source}),
      });
      const kind = published ? "unpublish" : "publish";
      rows.push({
        compAction:kind, key:String(scope.length), disabled:!published && !sample?.compensation_state,
        label:published ? (zh ? "解除整组链接…" : "Unlink group…") : (zh ? "链接整组…" : "Link group…"),
        run:() => compensationTree.open({kind, ids:scope, source}),
      });
      return rows;
    }
    if (!ids.length) return rows;
    const paste = pasteMatrix(target);
    const link = linkSource(workspace, ids);
    const specimen = !link && idsFor(target).length===ids.length ? selectedSpecimenAction(workspace,ids) : undefined;
    const linked = ids.filter(id => {
      const s = samplesById.get(id);
      return s?.compensation_source_id || s?.ordinary_source;
    });
    rows.push({
      compAction:"paste", label:pasteMatrixName, disabled:!paste, run:paste, key:paste ? "Ctrl+V" : undefined,
    }, {
      compAction:"link", label:zh ? "链接补偿…" : "Link compensation…", key:String(ids.length),
      disabled:!specimen && (!link || ids.every(id => samplesById.get(id)?.compensation_source_id === link)),
      title:specimen || link ? undefined : linkHint,
      run:() => compensationTree.open(specimen ?? {kind:"link", ids, source:link}),
    }, {
      compAction:"unlink", label:zh ? "解除链接…" : "Unlink compensation…",
      key:linked.length ? String(linked.length) : undefined, disabled:!linked.length,
      run:() => compensationTree.open({kind:"unlink", ids:linked}),
    });
    return rows;
  }
  function duplicateSources(target: Target) {
    if (!blank || !target.sample || !isSample(target) || target.report || target.compensation) return;
    const ids = idsFor(target);
    if (!ids.length || ids.some(id => {
      const sample = samplesById.get(id);
      return !sample || !canDuplicateSample(sample, workspace);
    })) return;
    return ids;
  }
  function visibilityActions(ids: string[], plots: PlotState[]): Action[] {
    const visible = plots.filter(p => p.visible).length;
    return [
      {
        plotAction: "open-all", label: zh ? "打开所有图" : "Open plots",
        key: String(plots.length), disabled: !plots.length,
        run: () => void visibility(ids, true),
      },
      {
        plotAction: "close-all", label: zh ? "关闭所有图" : "Close plots",
        title: zh ? "最小化图，保留所有门" : "Minimize plots and keep all gates",
        key: String(visible), disabled: !visible,
        run: () => void visibility(ids, false),
      },
    ];
  }
  function deletePlotsAction(sample: Sample, review: (sample: Sample) => void): Action {
    const issue = plotDeletionIssue(sample, markedIds);
    const reason = issue === "multiple" ? (zh ? "请单选样本" : "Select one sample")
      : issue === "empty" ? (zh ? "没有图" : "No plots")
      : issue === "protected" ? (zh ? "含受保护的对照图" : "Protected control plots")
      : undefined;
    return {
      plotAction: "delete-all",
      label: zh ? "删除所有图…" : "Delete all plots…",
      key: reason ?? String(sample.plots.length),
      title: label(sample) + " · " + (reason ?? (zh ? "包括最小化的图" : "Includes minimized plots")),
      disabled: !!issue,
      run: issue ? undefined : () => review(sample),
    };
  }
  function copyGateAction(s: Sample, g: Gate, tools: TreeGateTools): Action {
    const item = gateForRow(s, g);
    return {
      gateAction:"copy", key:item ? "Ctrl+C" : undefined, disabled:!item,
      label:item?.partition ? (zh ? "复制整组门" : "Copy group") : (zh ? "复制门" : "Copy gate"),
      title:item ? g.name : gateBlockLabel(g.available === false ? "unavailable" : "shape", zh),
      run:() => {
        if (!item || busy || samplesById.get(s.id) !== s) return;
        copy(undefined);
        tools.copy(item);
        announce(item.partition ? (zh ? "已复制整组门" : "Gate group copied") : (zh ? "门已复制" : "Gate copied"));
      },
    };
  }
  function namedPaste(target: TreeFocus, owner?: Sample, plot?: PlotState): Action | undefined {
    const item = gateTools?.clipboard;
    if (!enabled || treeCopy || !item?.source || item.additional?.length ||
        target.report || target.compensation || target.cytometer || manyBranches) return;
    // Keep the original duplicate command available on the source plot.
    if (target.kind === "other" && (!owner || !plot || plot.kind === "spectrum" ||
        plot.id === item.source.plotId)) return;
    const ids = owner && plot ? [owner.id] : idsFor(target);
    if (!ids.length) return;
    return {
      gateAction:"paste-named", key:"Ctrl+V",
      label:item.partition
        ? plot ? (zh ? "粘贴整组门…" : "Paste group…") : (zh ? "按图名粘贴整组门…" : "Paste group by plot name…")
        : plot ? (zh ? "粘贴门…" : "Paste gate…") : (zh ? "按图名粘贴门…" : "Paste gate by plot name…"),
      title:[item.source.plotName, ...(item.partitionMembers?.map(m => m.name) ?? [item.gate.name])].join(" · "),
      run:() => {
        if (!busy) showGateReview(gatePasteReview(workspace, item, ids, plot?.id, zh, fitLabel));
      }
    };
  }
  async function applyGateReview(ids: string[]) {
    if (!review || busy || review.workspace !== workspace || review.item !== gateTools?.clipboard || treeCopy) return;
    const applied = await onRun(() => pasteReviewedGate(review, workspace, ids, treeBridge, zh, fitLabel));
    showGateReview(undefined);
    if (applied) announce((zh ? "已粘贴门 · 样本 " : "Gate pasted · Samples ") + ids.length);
  }
  // Dropping on a plot selects its owning analysis. The copied name, not
  // the plot under the pointer, determines which window will be updated.
  function plotDestination(source: Sample, owner: Sample, plot: PlotState) {
    return !!onTemplate && canTransfer(source) && source.id !== owner.id &&
      samplesById.get(owner.id) === owner && owner.plots.includes(plot) && plot.kind !== "spectrum";
  }
  function pastePlotAction(owner: Sample, plot: PlotState): Action | undefined {
    const id = clipboard?.plot;
    if (!id) return;
    const available = !busy && copied && plotDestination(copied, owner, plot) &&
      copied.plots.some(p => p.id === id && p.kind !== "spectrum");
    return {
      label: pasteName, key: "Ctrl+V", disabled: !available,
      title: plotPasteHint,
      run: () => {
        if (available && copied)
          onTemplate?.({ source: copied.id, plot: id, targets: [owner.id], mode: "plot" });
      },
    };
  }
  function pasteGateAction(s: Sample, plot: PlotState, tools: TreeGateTools): Action {
    const named = namedPaste({kind:"other",id:plot.id}, s, plot);
    if (named) return named;
    const item = tools.clipboard;
    const reason = s !== active ? (zh ? "请先激活此样本" : "Activate this sample first") :
      !item ? (zh ? "请先复制门" : "Copy a gate first") :
      item.axes !== signature(plot, s) ? gateBlockLabel("axes", zh) : undefined;
    return {
      gateAction:"paste", key:reason ? undefined : "Ctrl+V", disabled:!!reason,
      label:item?.additional ? (zh?"粘贴门":"Paste gates")+" ("+gateCount(item)+")" : item?.partition ? (zh ? "粘贴整组门" : "Paste group") : (zh ? "粘贴门" : "Paste gate"),
      title:reason ?? (item?.additional?(zh?"按组逐项粘贴，可逐项撤销":"Paste in order. Undo each edit separately."):(zh ? "使用目标图父群" : "Uses target parent")),
      run:() => {
        if (item && !reason && !busy && s.plots.includes(plot)) tools.paste(plot, item);
      },
    };
  }
  function gateDisplay(s: Sample, g: Gate, tools: TreeGateTools): Action[] {
    const owner = s.plots.find(p => p.id === g.owner_plot_id && p.kind !== "spectrum");
    const style = tools.styles.get(s.id)?.get(g.id);
    const format = tools.format(owner?.id ?? s.active_plot_id ?? "");
    const toggle = (key: "colorMembers" | "name" | "percent", label: string): Action => {
      const allowed = key === "colorMembers" || allowsGateLabel(format, key);
      const checked = key === "colorMembers" ? showsEventColor(format, style) : style?.[key] !== false;
      return {
        gateAction:key, label, checked:allowed && checked, disabled:!allowed,
        title:allowed ? undefined : gateLabelHint(key, zh),
        run:() => tools.patch(s.id, [g.id], { [key]: !checked }),
      };
    };
    const custom = tools.orders.get(s.id);
    const order = gatePriority(s.gates, custom);
    const move = (action:"top" | "up" | "down" | "bottom", label:string):Action => {
      const next = movePriority(order, [g.id], action);
      return { gateAction:action, label, disabled:next.every((id,i) => id === order[i]),
        run:() => tools.order(s.id, next) };
    };
    const result: Action[] = [
      toggle("colorMembers", zh ? "显示门颜色" : "Show color"),
      { gateAction:"priority", label:zh ? "颜色优先级" : "Color precedence", submenu:[
        move("top", zh ? "置顶" : "To top"), move("up", zh ? "上移" : "Up"),
        move("down", zh ? "下移" : "Down"), move("bottom", zh ? "置底" : "To bottom"),
        { gateAction:"reset", label:zh ? "恢复默认颜色优先级" : "Reset to default color precedence",
          disabled:!custom?.length, run:() => tools.order(s.id, []) },
      ] },
    ];
    if (owner) result.push(
      toggle("name", zh ? "显示门名" : "Show name"),
      toggle("percent", zh ? "显示百分比" : "Show percentage"),
      { gateAction:"format", label:zh ? "图形格式…" : "Plot format…", run:() => tools.editFormat(owner.id) },
    );
    return result;
  }
  function selectedLeafActions():Action[] {
    const rows=[...leaves.values()];
    const ids=[...new Set(rows.map(row=>row.sample.id))];
    const clear:Action={action:"clearLeaves",label:zh?"取消多选":"Clear selection",run:()=>choose({kind:"root"})};
    if (picked?.kind==="plot") {
      const items=rows.map(({sample,plot})=>({sampleId:sample.id,plotId:plot!.id}));
      const show = async(open:boolean)=>{
        if (busy || !enabled) return;
        if (rows.some(row=>row.plot!.visible!==open) &&
          !await batch(()=>setTreePlots(workspace,ids,open,treeBridge,items))) return;
        if (open) for (const {sampleId,plotId} of items) onReveal?.({type:"owner",id:sampleId,plot:plotId});
        announce((open?(zh?"已打开图":"Plots opened"):(zh?"已最小化图":"Plots minimized"))+" · "+items.length);
      };
      const actions:Action[]=[
        {action:"openPlots",label:zh?"打开所选图":"Open selected plots",run:()=>show(true)},
        {action:"minimizePlots",label:zh?"最小化所选图":"Minimize selected plots",run:()=>show(false),
          disabled:!rows.some(row=>row.plot!.visible)},
      ];
      if (onImages) actions.push({action:"exportPlots",label:zh?"导出所选图…":"Export selected plots…",
        run:()=>onImages({ids,items})});
      return [...actions,clear];
    }
    if (!gateTools) return [clear];
    const groups=new Map<string,string[]>();
    const gates=rows.map(({sample,gate})=>{
      const g=gate!;
      if (!groups.has(sample.id)) groups.set(sample.id,[]);
      groups.get(sample.id)!.push(g.id);
      const owner=sample.plots.find(p=>p.id===g.owner_plot_id && p.kind!=="spectrum");
      return {owner,style:gateTools.styles.get(sample.id)?.get(g.id),
        format:gateTools.format(owner?.id ?? sample.active_plot_id ?? "")};
    });
    const toggle=(key:"colorMembers"|"name"|"percent",label:string):Action=>{
      const allowed=key==="colorMembers" || gates.every(g=>g.owner && allowsGateLabel(g.format,key));
      const states=gates.map(g=>key==="colorMembers"?showsEventColor(g.format,g.style):g.style?.[key]!==false);
      const all=states.every(Boolean);
      return {label,gateAction:key,disabled:!allowed,checked:allowed && (all || (states.some(Boolean)?"mixed":false)),
        title:allowed?undefined:gateLabelHint(key, zh, true),
        run:()=>{ for (const [id,keys] of groups) gateTools.patch(id,keys,{[key]:!all}); }};
    };
    const actions=[toggle("colorMembers",zh?"显示门颜色":"Show color")];
    if (gates.every(g=>g.owner)) actions.push(toggle("name",zh?"显示门名":"Show name"),
      toggle("percent",zh?"显示百分比":"Show percentage"));
    return [...actions,clear];
  }

  function commands(target: Target) {
    if (manyLeaves && markedLeaf(target)) return selectedLeafActions();
    const { sample: s, gate, plot } = target;
    const rows: Action[] = [];
    // Sample and Analysis nodes share the same first-level commands. Keep
    // single-plot, gate and folder actions in their original menu order.
    const sampleMenu = s && isSample(target) && !target.cytometer && !target.report && !target.compensation;
    const plotRows: Action[] = sampleMenu ? [] : rows;
    const templateShortcuts: Action[] = [];
    const menuGroups = new Map<NonNullable<Action["group"]>, Action>();
    const addTo = (group?: NonNullable<Action["group"]>, label?: string) =>
      (text: string, run: () => void, disabled = false, key?: string, action?: string) => {
        const item = { label: text, run, disabled, key, action };
        if (!sampleMenu || !group || !label) {
          rows.push(item);
          return;
        }
        if (!menuGroups.has(group)) menuGroups.set(group, { group, label, submenu: [] });
        menuGroups.get(group)!.submenu!.push(item);
      };
    const add = addTo();
    if (target.kind==="root" && !target.report && !target.compensation && blank?.copyExperiment)
      add(zh?"从实验新建…":"New from experiment…",blank.copyExperiment,busy,undefined,"experimentCopy");
    const addReport = (label:string, run:()=>void, disabled:boolean, key?:string) => {
      const reports = sampleMenu && rows.find(item => item.reportAction === "more")?.submenu;
      if (reports) reports.push({label,run,disabled,key});
      else add(label,run,disabled,key);
    };
    const addDetail = addTo("details", zh ? "样本信息" : "Sample details");
    const branchMenu = (target.kind === "root" || target.kind === "node") &&
      !target.report && !target.compensation && !target.pendingIds && !target.blank && !!blank?.exportExperiment;
    const exportLabel = zh ? "导出" : "Export";
    const addExport: ReturnType<typeof addTo> = branchMenu ? (label,run,disabled=false,key,action)=>{
      let menu = rows.find(row=>row.group==="export");
      if (!menu) rows.push(menu={group:"export",label:exportLabel,submenu:[]});
      menu.submenu!.push({label,run,disabled,key,action});
    } : addTo("export",exportLabel);
    const addTree = addTo("tree", zh ? "树视图" : "Tree view");
    const addTemplate = addTo("analysis", zh ? "分析模板" : "Analysis template");
    const addPlot = addTo("create", zh ? "新建图" : "New plot");
    const finish = () => {
      if (!sampleMenu) return [...templateShortcuts, ...rows];
      const result = [...templateShortcuts, ...plotRows];
      const append = (key: NonNullable<Action["group"]>) => {
        const group = menuGroups.get(key);
        if (group) result.push(group);
      };
      append("create");
      result.push(...rows);
      append("analysis");
      append("details");
      append("export");
      append("tree");
      return result;
    };
    if (sampleMenu && s && onTemplate && canTransfer(s) && !target.analysis &&
        !(markedIds.length>1 && markedIds.includes(s.id))) {
      const action=specimenGateAction(hierarchy,workspace.samples,s);
      if(action)templateShortcuts.push({
        label:zh?"应用圈门到本标本…":"Apply gates to specimen…",
        key:String(action.targets.length), specimenAction:"gates", run:()=>onTemplate(action),
      });
    }
    if (sampleMenu && s) {
      const owner = s.plots.find(p => p.id === s.active_plot_id);
      if (owner) addPlot(zh ? "沿用当前图类型" : "Current plot type", () => onCreate(s.id));
      kinds.forEach((kind, i) => addPlot(t(`plots.kind.${kind}`), () => onCreate(s.id, undefined, kind),
        false, enabled ? "Ctrl+" + (i + 1) : undefined));
    }
    const sampleFiles = (ids: string[], count: number) => {
      if (onBatchQc && ids.length > 1)
        addDetail(zh?"批量质控…":"Batch QC…",()=>onBatchQc(ids),false,String(ids.length),"batch-qc");
      if (onImages) addExport(zh?"导出图…":"Export plots…",()=>onImages({ids}),!count,String(count));
      if (onKeywords) addDetail(zh?"编辑关键字…":"Edit keywords…",()=>onKeywords(ids),!ids.length,String(ids.length));
      if (onInfo) addDetail(zh?"样本信息…":"Sample information…",()=>onInfo(ids),!ids.length,String(ids.length));
      if (onInfo && sampleMenu) {
        addDetail(zh ? "编辑样本备注…" : "Edit sample notes…", () => onInfo(ids, "notes"), !ids.length);
        if (ids.length === 1) {
          addDetail(zh ? "查看仪器信息…" : "View instrument information…", () => onInfo(ids, "device"));
          addDetail(zh ? "查看仪器状态…" : "View cytometer status…", () => onInfo(ids, "status"));
        }
        addDetail(zh ? "采集与仪器…" : "Acquisition & instrument…", () => onInfo(ids, "instrument"), !ids.length);
      }
      if (onAbsolute && sampleMenu && s)
        addDetail(zh ? "绝对计数设置…" : "Absolute count settings…", () => onAbsolute(s.id), ids.length !== 1);
      if (onInfo && isSample(target) && ids.length === 1)
        addDetail(zh?"通道别名…":"Channel aliases…",()=>onInfo(ids,"aliases"));
    };
    const eventExports = (ids: string[]) => {
      if (!onEventFiles) return;
      const object=target.kind==="root"?null:target.kind==="node"&&!markedBranch(target)?target.id:undefined;
      addExport(zh?"导出 FCS…":"Export FCS…",()=>onEventFiles({ids,object,kind:"fcs31"}),!ids.length,String(ids.length));
      addExport(zh?"导出 CSV…":"Export CSV…",()=>onEventFiles({ids,object,kind:"csv"}),!ids.length,String(ids.length));
    };
    const templateFiles = (ids: string[]) => {
      if (!onTemplate || !active) return;
      if (s) addTemplate(zh ? "保存分析模板…" : "Save analysis template…", () => onTemplate({ source: s.id }));
      if (ids.length > 1)
        addTemplate((zh ? "保存多样本模板…" : "Save sample set…") + " (" + ids.length + ")", () =>
          onTemplate({ source: ids[0], collection: ids }),
        );
      if (ids.length)
        addTemplate(zh ? "导入分析模板…" : "Load analysis template…", () =>
          onTemplate({ source: active.id, load: true, targets: ids }),
        );
    };
    if (!menuAllowed(target)) return rows;
    if (target.cytometer && s) return settingsActions(target,s);
    if (target.pendingIds && specimenTemplates) {
      const pendingIds = target.pendingIds;
      const row = blank?.rows.find(r => r.id === pendingIds[0]);
      if (row?.specimen_name) numberAction(rows, ownerKey(row), row.specimen_name);
      rows.push({ label:zh ? "创建标本副本…" : "Duplicate specimen…", specimenAction:"duplicate",
        key:"Ctrl+D", run:() => specimenTemplates.open({kind:"duplicate",pendingIds}) });
      return rows;
    }
    if (target.kind==="root" && !target.report && !target.compensation && blank?.fromTemplate)
      add(zh?"从模板新建…":"New from template…",blank.fromTemplate,busy,"JSON","experimentLoad");
    if (blank?.exportExperiment && (branchMenu || (sampleMenu && !target.analysis && !target.blank && !target.logical && !gate && !plot))) {
      const scope: import("./experiment-copy").TemplateScope = target.kind==="root" ? {kind:"root"}
        : target.kind==="node" ? {kind:"node",ids:markedBranch(target) ? selectedBranches : [target.id]}
        : {kind:"sample",ids:idsFor(target)};
      const blocked = scope.kind==="node" && scope.ids.some(id=>!!nodes.get(id)?.control);
      addExport(zh?"导出为实验模板…":"Export experiment template…",()=>blank.exportExperiment!(scope),busy||blocked,"JSON","experimentExport");
    }
    const batchGates = (selection: import("./experiment-copy").TemplateScope) => {
      if (!onBatchGates) return;
      const scope = gateArchiveScope(workspace, selection, blank?.rows ?? []);
      const total = scope.ids.length + scope.planned.length;
      addExport(zh ? "批量导出 Gating-ML…" : "Batch export Gating-ML…", () => onBatchGates(scope), !total, String(total));
    };
    const removeBranch = branchDeletion(target);
    if (markedBranch(target)) {
      const ids = selectedSamples.map(member => member.id);
      const plots = selectedSamples.flatMap(member => member.plots);
      const level = nodeFor(target)!.kind;
      rows.push(...visibilityActions(ids, plots));
      sampleFiles(ids, plots.length);
      eventExports(ids);
      batchGates({kind:"node", ids:selectedBranches});
      if (onBatchReport) add(zh ? "批量打印报告…" : "Batch print reports…", () => onBatchReport({level,ids}), !ids.length, String(ids.length));
      templateFiles(ids);
      add(expandName,()=>expandSelected(true));
      add(collapseName,()=>expandSelected(false));
      if (removeBranch) rows.push(removeBranch);
      return rows;
    }
    if (target.logical) {
      if (!s || samplesById.get(s.id) !== s) return rows;
      const count = s.gates.filter(isLogicalGate).length;
      add(zh ? "新建逻辑门…" : "New logical gate…", () => onLogicalGate(s), !s.gates.length, "Ctrl+L");
      add(zh ? "删除全部逻辑门…" : "Delete all logical gates…", () => deleteLogic(s), !count || !deletePlotsEnabled, String(count));
      return rows;
    }
    if (!enabled && !plot && !gate) {
      if (!s || !onDeletePlots) return rows;
      if (target.renameWell) add(zh ? "重命名样本" : "Rename sample", target.renameWell, false, "F2");
      plotRows.push(...visibilityActions([s.id], s.plots), deletePlotsAction(s, onDeletePlots));
      sampleFiles([s.id], s.plots.length);
      eventExports([s.id]);
      templateFiles([s.id]);
      return finish();
    }
    if (blank && target.blank) {
      const row = target.blank;
      const id = row.id;
      add(zh ? "导入 FCS…" : "Import FCS…", () => blank.open({kind:"import", id}), false, "Enter", "import");
      add(zh ? "编辑空样本…" : "Edit blank sample…", () => blank.open({kind:"edit", id}), false, "F2", "edit");
      add(zh ? "复制到新空样本…" : "Duplicate blank sample…", () => blank.open({kind:"new", id}), false, "Ctrl+D", "duplicate");
      add(eventPasteName, () => pasteBlank(row), !events, events ? "Ctrl+V" : undefined, "pasteEvents");
      add(pasteName, () => pasteBlank(row), !copied, copied ? "Ctrl+V" : undefined, "pasteAnalysis");
      add(zh ? "删除空样本…" : "Delete blank sample…", () => blank.open({kind:"remove", id}), false, "Del", "remove");
      return rows;
    }
    const settingPaste = pasteSettings(target);
    if (settingPaste) rows.push({cytometerAction:"paste", label:pasteSettingsName, key:"Ctrl+V", run:settingPaste});
    if (target.report) return scopeKey(target) ? scopeActions(target) : reportActions(target);
    const branchNode=nodeFor(target);
    if (!target.compensation && onControlPlan && (target.kind === "root" || branchNode?.kind === "group")) {
      add(zh ? "新建自动补偿…" : "New auto compensation…",
        () => onControlPlan(branchNode?.id ?? null), false, undefined, "controlPlan");
    }
    if (!target.compensation && branchNode?.kind === "specimen" && onReviewPlan && controlPlanIds?.includes(branchNode.id)) {
      add(zh ? "自动补偿设置…" : "Auto compensation setup…",
        () => onReviewPlan(branchNode.id,true), false, undefined, "editControlPlan");
      add(zh ? "自动补偿对照…" : "Compensation controls…",
        () => onReviewPlan(branchNode.id), false, undefined, "reviewPlan");
    }
    if(branchNode&&!target.compensation){
      add(branchNode.kind==="specimen"?(zh?"重命名标本…":"Rename specimen…"):(zh?"重命名组…":"Rename group…"),
        ()=>renameNode(branchNode),false,"F2");
      if (branchNode.kind === "specimen")
        numberAction(rows, ownerKey({specimen_id: branchNode.id}), branchNode.name);
      if (removeBranch) rows.push(removeBranch);
      if(branchNode.kind==="specimen"){
        const options=groups.filter(g=>g.id!==branchNode.parent_id);
        const destination=branchNode.parent_id?"root:":options.length?"id:"+options[0].id:"";
        const allowed=canGroup(workspace,branchNode);
        add(toGroup+"…",()=>{
          if(!allowed)return organize();
          setMoving({ids:branchNode.sample_ids,specimen:branchNode,destination,name:"",parent:branchNode.parent_id});
        },allowed&&!destination&&!canCreate);
      }
    }
    if (compensationTree && target.kind !== "other") {
      const submenu = matrixActions(target);
      if (target.compensation) return submenu;
      const auto=autoAction(target);
      if (auto) rows.push(auto);
      if (submenu.length) rows.push({label:zh ? "补偿" : "Compensation", compAction:"more", submenu});
    }
    if (reportTools && target.kind !== "other")
      rows.push({label:sampleMenu ? (zh ? "报告" : "Reports") : (zh ? "报告模板" : "Report template"),
        reportAction:"more", submenu:reportActions(target)});
    if (scopeTools && (target.kind === "root" || target.kind === "node"))
      rows.push({label:zh ? "报告模板 · 标本" : "Report templates · specimen",scopeAction:"more",submenu:scopeActions(target)});
    if (specimenTemplates && (target.kind === "root" || target.kind === "node")) {
      const node = nodeFor(target);
      const isSpecimen = node?.kind === "specimen";
      const blocked = !!node?.control;
      const copyable = canCopySpecimen(node);
      const paste = pasteSpecimen(target);
      const item = (specimenAction:string, label:string, run:()=>void, disabled=false, key?:string) =>
        rows.push({label, run, disabled, key, specimenAction});
      if (isSpecimen)
        item("copy", copySpecimenName, () => void copySpecimen(node), !copyable, "Ctrl+C");
      item("paste", isSpecimen ? pasteSpecimenName : pasteNewName, () => paste?.(), !paste, paste ? "Ctrl+V" : undefined);
      if (isSpecimen) {
        item("duplicate", zh ? "创建标本副本…" : "Duplicate specimen…",
          () => specimenTemplates.open({kind:"duplicate", node:node.id}), !canDuplicateSpecimen(workspace,blank?.rows ?? [],node), "Ctrl+D");
      } else {
        const n = specimenClip && specimenNodes(workspace, node?.id, specimenClip.source).length;
        item("pasteAll", pasteAllName, () => specimenTemplates.open({kind:"pasteAll", node:node?.id, clip:specimenClip}),
          blocked || !n, n ? String(n) : undefined);
      }
      item("load", isSpecimen
        ? (zh ? "导入标本模板…" : "Import specimen template…")
        : (zh ? "从模板新建标本…" : "New specimen from template…"),
        () => specimenTemplates.open({kind:"load", node:node?.id}), blocked);
      item("export", isSpecimen
        ? (zh ? "导出标本模板…" : "Export specimen template…")
        : (zh ? "导出标本集合…" : "Export specimen set…"),
        () => specimenTemplates.open({kind:"export", node:node?.id}), blocked || (isSpecimen ? !copyable : !specimenNodes(workspace, node?.id).length));
    }
    if (blank && (target.kind === "root" || target.kind === "node")) {
      const node = target.kind === "node" ? target.id : undefined;
      const blocked = !!workspace.experiment_hierarchy?.nodes.find(n => n.id === node)?.control;
      add(newBlankName, () => blank.open({kind:"new", node}), blocked, undefined, "new");
      add(zh ? "从模板文件新建样本…" : "New sample from template file…",
        () => blank.open({kind:"load", node}), blocked, undefined, "load");
      add(newFromCopyName, () => clipboard?.bundle&&copied
          ? newSample(node,copied,true) : blank.open({kind:"new", node, source:copied?.id, plot:clipboard?.plot}),
        blocked || !copied, clipboard?.bundle&&nodeFor(target)?.kind==="specimen"?"Ctrl+V":undefined, "newFromCopy");
    }
    if (blank && s && isSample(target)) {
      const sources = duplicateSources(target);
      add(zh ? "创建样本副本…" : "Duplicate sample…",
        () => { if (sources) blank.open({kind:"duplicate", sources}); },
        !sources, "Ctrl+D", "duplicateSample");
      add(zh ? "复制事件" : "Copy events", () => copyEvents(s),
        markedIds.length > 1 || !canCopyEvents(s, workspace), undefined, "copyEvents");
    }
    if (s && gate) {
      if (samplesById.get(s.id) !== s || !s.gates.includes(gate)) return [];
      if (gateTools) rows.push({
        gateAction:"create", label:zh ? "新建子图" : "Create plot", disabled:gate.available === false,
        submenu:kinds.map((kind,i) => ({ label:t(`plots.kind.${kind}`), key:"Ctrl+"+(i+1), run:() => onCreate(s.id,gate,kind) })),
      });
      if (gate.owner_plot_id && s.plots?.some(p=>p.id===gate.owner_plot_id)) {
        add(zh?"打开所在图":"Open containing plot",()=>void openOwner(s,gate));
      }
      add(zh ? "定位门" : "Select gate", () => onGate(s, gate), false, "Enter");
      if (gateTools && isGeometricGate(gate)) rows.push(copyGateAction(s, gate, gateTools));
      if(onGateAction&&s.id===workspace.active_id){
        add(zh?"应用门到图…":"Apply gate to plots…",()=>onGateAction(gate,"apply"),
          gate.available===false||!s.plots.some(p=>p.kind!=="spectrum"));
        add(zh?"颜色和格式…":"Color and format…",()=>onGateAction(gate,"format"));
        if(!onEventFiles)add(zh?"导出事件…":"Export events…",()=>onGateAction(gate,"events"),gate.available===false);
        add(zh?"删除门…":"Delete gate…",()=>onGateAction(gate,"delete"),gate.can_delete===false);
      }
      if(onEventFiles)add(zh?"导出事件…":"Export events…",()=>onEventFiles({ids:[s.id],gate:gate.id}),gate.available===false);
      if (isLogicalGate(gate)) add(zh ? "编辑逻辑门" : "Edit logical gate", () => onLogicalGate(s, gate));
      add(nameAction, () => renameTarget(target), gate.can_rename === false, "F2");
      if (gateTools && isGeometricGate(gate)) {
        const captions = displayChannels(aliases, s);
        const marker = partitionLabel(gate.shape, captions[gate.x]?.label, captions[gate.y]?.label);
        if (marker) rows.push({
          gateAction:"marker", label:(zh ? "按 CD 标记命名" : "Name with CD marker")+" · "+marker,
          disabled:gate.can_rename === false, run:() => edit({gate, value:marker}),
        });
      }
      if (gateTools) rows.push(...gateDisplay(s, gate, gateTools));
      add(zh ? "导出门 Gating-ML…" : "Export gate · Gating-ML…", () => save(s, gate), gate.available === false);
    }
    if (s && plot) {
      add(zh ? "打开图" : "Open plot", () => openPlot(s, plot), false, "Enter");
      const pasted = pastePlotAction(s, plot);
      if (pasted) rows.push(pasted);
      else if (gateTools && plot.kind !== "spectrum") {
        const action = pasteGateAction(s, plot, gateTools);
        rows.push(action);
        // Retain the original independent-copy option on compatible active plots.
        const item = gateTools.clipboard;
        if (action.gateAction === "paste-named" && item && s === active &&
            !fitLabel?.(s.id, plot.id) && signature(plot, s) === item.axes)
          rows.push({gateAction:"paste-copy", label:zh ? "粘贴为副本" : "Paste as copy",
            run:() => gateTools.paste(plot, item)});
      }
      add(zh ? "最小化" : "Minimize", () => void onRun(() => setPlotVisible(plot.id, false)), !plot.visible);
      add(
        zh ? "创建副本" : "Duplicate plot",
        () => void onRun(() => duplicatePlot(plot.id)),
        false,
        "Ctrl+D",
      );
      if(onDeletePlot)add(zh?"删除图…":"Delete plot…",()=>onDeletePlot(plot),plot.can_delete===false);
      add(nameAction, () => renameTarget(target), plot.can_rename === false, "F2");
      if (onTemplate && plot.kind !== "spectrum") {
        if (transferable) add(zh ? "复制图模板" : "Copy plot template", () => copySingle(s, plot), !canTransfer(s), "Ctrl+C");
        add(zh ? "另存图模板…" : "Save plot template…", () => onTemplate({ source: s.id, plot: plot.id }));
      }
      if(onImages)add(zh?"另存为图像…":"Save as image…",()=>onImages({ids:[s.id],items:[{sampleId:s.id,plotId:plot.id}]}));
      const tile = plotTile(s, plot);
      add(
        zh ? "另存为 PNG" : "Save as PNG",
        () => {
          const url = capturePlot(tile);
          if (!url) {
            announce(zh ? "请先打开该图" : "Open the plot first");
            return;
          }
          const a = document.createElement("a");
          a.href = url;
          a.download = s.id + "-" + plot.id + ".png";
          a.click();
        },
        !tile || plot.kind === "spectrum",
      );
    }
    if (target.kind!=="other"){
      const named = namedPaste(target);
      if (named) templateShortcuts.push(named);
      const members=scopedSamples(workspace,idsFor(target));
      const ids=members.map(sample=>sample.id);
      const plots=members.flatMap(sample=>sample.plots);
      if(onImport && (target.kind==="root"||target.kind==="node")){
        const node=target.kind==="node"?workspace.experiment_hierarchy?.nodes.find(n=>n.id===target.id):undefined;
        if(target.kind==="root"||node){
          const dest={kind:node?.kind??"root" as const,id:node?.id??null,folder:node?.kind!=="specimen"};
          add(zh?"导入 FCS 文件…":"Import FCS files…",()=>onImport(dest),!!node?.control);
        }
      }
      if(onMerge && ids.length>1)
        add(zh?"合并为新样本…":"Merge as new sample…",()=>onMerge(ids));
      if(onMergeInfo && target.kind==="sample" && ids.length===1 && mergedIds?.has(ids[0]))
        add(zh?"合并来源…":"View merge information…",()=>onMergeInfo(ids));
      if (onBatchReport) {
        const level = target.kind === "root" ? "file" : target.kind === "sample" ? "sample"
          : workspace.experiment_hierarchy?.nodes.find(n => n.id === target.id)?.kind;
        const labels = zh
          ? {file:"实验报告…",group:"组报告…",specimen:"标本报告…",sample:"样本报告…"}
          : {file:"File report…",group:"Group report…",specimen:"Specimen report…",sample:"Sample report…"};
        if (level) addReport(labels[level], () => onBatchReport({level, ids}), !ids.length, String(ids.length));
      }
      sampleFiles(ids, plots.length);
      if (sampleMenu && blank?.remove && s) {
        add(zh ? "删除事件…" : "Delete events…", () => blank.remove?.(ids,"events"),
          !ids.length, ids.length > 1 ? String(ids.length) : undefined, "removeEvents");
        addDetail(zh ? "删除样本…" : "Delete sample…", () => blank.remove?.(ids,"sample"),
          !ids.length, ids.length > 1 ? String(ids.length) : "Del", "removeSample");
      }
      plotRows.push(...visibilityActions(ids, plots));
      if (isSample(target) && s && onDeletePlots)
        plotRows.push(deletePlotsAction(s, onDeletePlots));
      addTree(expandName,()=>expandBranch(target,true));
      addTree(collapseName,()=>expandBranch(target,false));
      eventExports(ids);
      const branch = target.kind==="node"&&!markedBranch(target) ? nodeFor(target) : undefined;
      if(branch?.control?.kind==="ordinary_specimen"){
        const id=branch.control.specimen_id;
        if(onAggregate)add(t("ordinaryAggregate.open"),()=>onAggregate(id),
          !workspace.ordinary_specimens?.some(s=>s.id===id&&s.donors.length));
        if(onOrdinarySetup)add(t("ordinarySpecimen.manage"),()=>onOrdinarySetup(branch.id));
      } else if(onAutoSetup&&(target.kind==="root"||target.kind==="node"||isSample(target))){
        const role=nodeFor(target)?.control;
        const owner=role?.kind==="ordinary" ? samplesById.get(role.source_id) : members.find(v=>v.id===active?.id)??members[0];
        add(zh?"设置自动补偿…":"Set up auto compensation…",()=>{if(owner)onAutoSetup(owner.id)},!owner);
      }
      batchGates(target.kind==="root" ? {kind:"root"} : target.kind==="node"
        ? {kind:"node", ids:[target.id]} : {kind:"sample", ids:idsFor(target)});
      if(target.kind==="sample"&&workspace.experiment_hierarchy) {
        add(moveName+"…",()=>moveSamples(ids),false,String(ids.length));
      }
    }
    if (s && isSample(target)) {
      if (enabled && plotReset.canOpen(s))
        add(zh ? "重置图…" : "Reset plots…", () => plotReset.open(s), markedIds.includes(s.id) && markedIds.length > 1);
      add(zh ? "重命名样本" : "Rename sample", () => onRenameSample(s), false, "F2");
      add(zh ? "激活样本" : "Activate sample", () => onSample(s.id), false, "Enter");
      if (!rows.some(r => r.submenu?.some(item => item.compAction === "spillover")))
        add(zh ? "补偿矩阵" : "Compensation matrix", () => onModel(s, "compensation"));
      add(zh ? "新建逻辑门" : "New logical gate", () => onLogicalGate(s), !s.gates.length);
      addExport(zh ? "导出门 Gating-ML…" : "Export gates · Gating-ML…", () => save(s), !s.gates.length);
    }
    if (s && !plot && !sampleMenu && !(gate && gateTools))
      kinds.forEach((kind, i) =>
        add(
          (zh ? "新建" : "New ") + t(`plots.kind.${kind}`),
          () => onCreate(s.id, gate, kind),
          gate?.available === false,
          "Ctrl+" + (i + 1),
        ),
      );
    if (
      onReport &&
      active &&
      (!s || s.id === active.id) &&
      (!plot || workspace.active_plot_id === plot.id) &&
      !gate
    ) {
      const current = active.plots.find((p) => p.id === workspace.active_plot_id);
      addReport(
        zh ? "当前图与报告" : "Active plot report",
        onReport,
        !current?.visible ||
          current.kind === "spectrum" ||
          !workspace.plot_views?.some(
            (v) => v.id === current.id && v.sample_id === active.id && v.data.available !== false,
          ),
      );
    }
    if (target.kind !== "other") {
      if (s && transferable){
        const whole=sampleBundles&&!target.analysis;
        if(whole)addTemplate(bundleName,()=>copyTemplate(target),!canCopy(target),"Ctrl+C");
        if (target.analysis) {
          templateShortcuts.push({
            label: zh ? "复制分析模板" : "Copy analysis template", key: "Ctrl+C",
            disabled: !canCopy(target), run: () => copyTemplate(target),
          });
        } else addTemplate(copyName,()=>copyTemplate({...target,analysis:true}),!canCopy(target),whole?undefined:"Ctrl+C");
      }
      if (multi) {
        const n = targets(target).length;
        const whole=copied&&clipboard?.bundle&&sampleBundles&&!target.analysis;
        const createHere=whole&&nodeFor(target)?.kind==="specimen"&&blank;
        if(n&&whole)addTemplate(pasteBundleName+" ("+n+")",()=>applyBundle(target,copied,clipboard.bundle),
          false,createHere?undefined:"Ctrl+V");
        if (n && !whole) {
          // Keep file operations grouped. A valid clipboard gets one direct
          // entry, using the same preview and replacement guard as Ctrl+V.
          if (copied && canTransfer(copied)) {
            templateShortcuts.unshift({
              label: pasteName + " (" + n + ")", key: "Ctrl+V",
              title: clipboard?.plot
                ? plotPasteHint
                : (zh ? "预览替换目标样本的全部图和门" : "Preview replacing all target plots and gates"),
              run: () => ask(target),
            });
          } else if (!copied) {
            addTemplate((zh ? "追加当前样本分析" : "Append active analysis") + " (" + n + ")",
              () => ask(target), !canTransfer(active));
          }
        }
      }
      if (onTemplate && active) templateFiles([...new Set(treeSampleIds(workspace, target, markedIds))]);
      if (workspace.experiment_hierarchy)
        addTree(t("tree.organize"), () => {
          choose(commandTarget(target));
          organize();
        });
    }
    return finish();
  }
  // A sample on a specimen creates a new member. Analysis on the same
  // branch replaces analysis on its loaded members.
  function pasteTarget(target: TreeFocus, row?: BlankRow) {
    const named = namedPaste(target);
    if (named) return named.run;
    if (target.cytometer || settings) return pasteSettings(target);
    if (scopeTools && (scopeKey(target) || (scopeSource && !target.report && !target.compensation))) {
      const ids = scopeIds(target,scopeSource);
      if (canPasteScope && ids.length) return () => scopeTools.paste(ids);
      return;
    }
    if (target.report || canPasteReport) {
      const ids = reportRecipients(target);
      if (reportTools && ids.length) return () => reportTools.paste(ids);
      return;
    }
    if (matrix) return pasteMatrix(target);
    if (target.compensation) return;
    if (specimenClip) return pasteSpecimen(target);
    if (!sourceCopy) return;
    if (row) return () => pasteBlank(row);
    if (!copied || target.kind === "other") return;
    if(clipboard?.bundle&&sampleBundles&&!target.analysis){
      const dest=nodeFor(target);
      if(dest?.control)return;
      if(dest?.kind==="specimen"&&blank)return ()=>newSample(dest.id,copied,true);
      if(targets(target).length)return ()=>applyBundle(target,copied,clipboard.bundle);
      return;
    }
    if (targets(target).length) return () => ask(target);
    if (!blank || target.kind === "sample") return;
    const node = target.kind === "node" ? target.id : undefined;
    if (node && workspace.experiment_hierarchy?.nodes.find(n=>n.id===node)?.control) return;
    return () => blank.open({kind:"new", node, source:copied.id, plot:clipboard?.plot});
  }
  function keyboard(e: KeyboardEvent<HTMLElement>, target: Target) {
    if (busy || e.target !== e.currentTarget || e.nativeEvent.isComposing || e.keyCode === 229) return false;
    if (menuAllowed(target) && (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) {
      context(e, target);
      return true;
    }
    if (leafKeyDown(e,target)) return true;
    if (target.cytometer && target.sample && onInfo) {
      const mod = e.ctrlKey || e.metaKey;
      if (e.altKey || e.shiftKey) return false;
      if (!mod && e.key==="Enter") {
        if (!e.repeat) onInfo([target.sample.id],"instrument");
      } else if (mod && e.code==="KeyC" && settingsSession) {
        if (!e.repeat) copySettings(target.sample);
      } else if (mod && e.code==="KeyV") {
        if (!e.repeat) pasteSettings(target)?.();
      } else return false;
      e.preventDefault();
      e.stopPropagation();
      return true;
    }
    if (target.pendingIds && specimenTemplates && enabled) {
      if (!(e.ctrlKey || e.metaKey) || e.code!=="KeyD" || e.altKey || e.shiftKey) return false;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) specimenTemplates.open({kind:"duplicate",pendingIds:target.pendingIds});
      return true;
    }
    if (target.logical && target.sample && menuAllowed(target)) {
      const owner = target.sample;
      const create = (e.ctrlKey || e.metaKey) && e.code === "KeyL";
      const remove = !e.ctrlKey && !e.metaKey && e.key === "Delete";
      if (e.altKey || e.shiftKey || (!create && !remove)) return false;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat && samplesById.get(owner.id) === owner) {
        if (create && owner.gates.length) onLogicalGate(owner);
        if (remove) deleteLogic(owner);
      }
      return true;
    }
    if (!enabled && ((!target.plot && !target.gate) || !menuAllowed(target))) return false;
    const mod = e.ctrlKey || e.metaKey;
    const { sample: s, gate, plot } = target;
    const node = nodeFor(target);
    const scope = scopeKey(target);
    const pastePlot = s && plot && pastePlotAction(s, plot);
    if (pastePlot && mod && !e.altKey && !e.shiftKey && e.code === "KeyV") {
      if (!e.repeat && !pastePlot.disabled) pastePlot.run?.();
    } else if (s && gateTools && mod && !e.altKey && !e.shiftKey &&
        ((e.code === "KeyC" && gate) || (e.code === "KeyV" && plot))) {
      const action = gate ? copyGateAction(s,gate,gateTools) : pasteGateAction(s,plot!,gateTools);
      if (!e.repeat && !action.disabled) action.run?.();
    } else if (gate && s === active && onGateAction && !mod && !e.altKey && !e.shiftKey && e.key === "Delete") {
      if (!e.repeat && gate.can_delete !== false) onGateAction(gate,"delete");
    } else if (scope && scopeTools) {
      if (!scopeReady(scope)) return false;
      if (!mod && !e.altKey && !e.shiftKey && e.key === "Enter") {
        if (!e.repeat) scopeTools.open(scope);
      } else if (mod && !e.altKey && !e.shiftKey && e.code === "KeyP") {
        if (!e.repeat) scopeTools.open(scope,true);
      } else if (mod && !e.altKey && !e.shiftKey && e.code === "KeyC") {
        if (!e.repeat) copyScope(scope);
      } else if (mod && !e.altKey && !e.shiftKey && e.code === "KeyV") {
        if (!e.repeat) pasteTarget(target)?.();
      } else if (mod && !e.altKey && (e.code === "KeyZ" || e.code === "KeyY")) {
        if (e.shiftKey || e.code === "KeyY") {
          if (!e.repeat && scopeTools.canRedo) scopeTools.redo();
        } else if (!e.repeat && scopeTools.canUndo) scopeTools.undo();
      } else return false;
      if (keyFor(selection) !== keyFor(target)) focusChild(target);
    } else if (target.report && target.kind === "sample" && reportTools) {
      // Keep report history and clipboard actions local to the focused report.
      if (!mod && !e.altKey && !e.shiftKey && e.key === "Enter") {
        if (!e.repeat) reportTools.open(target.id);
      } else if (mod && !e.altKey && !e.shiftKey && e.code === "KeyC") {
        if (!e.repeat) copyReport(target.id);
      } else if (mod && !e.altKey && !e.shiftKey && e.code === "KeyV") {
        if (!e.repeat) pasteTarget(target)?.();
      } else if (mod && !e.altKey && (e.code === "KeyZ" || e.code === "KeyY")) {
        if (e.shiftKey || e.code === "KeyY") {
          if (!e.repeat && reportTools.canRedo) reportTools.redo();
        } else if (!e.repeat && reportTools.canUndo) reportTools.undo();
      } else return false;
      if (!selection.report || keyFor(selection) !== keyFor(target)) focusChild(target);
    } else if (target.compensation && mod && !e.altKey && !e.shiftKey && e.code === "KeyC") {
      const source = matrixSource(target);
      if (source && !e.repeat) void copyMatrix(source);
      else if (!e.repeat && node?.control?.kind==="ordinary_specimen") copyAggregate(node.id);
    } else if (target.compensation && !(mod && !e.altKey && !e.shiftKey && e.code === "KeyV")) {
      return false;
    } else if (blank && mod && !e.altKey && !e.shiftKey && e.code === "KeyD" &&
        (target.blank || (s && isSample(target)))) {
      if (!e.repeat) {
        if (target.blank) blank.open({kind:"new", id:target.blank.id});
        else {
          const sources = duplicateSources(target);
          if (sources) blank.open({kind:"duplicate", sources});
          else fail(zh ? "请选择可复制的普通样本。" : "Select samples available for duplication.");
        }
      }
    } else if (mod && !e.altKey && !e.shiftKey && node?.kind === "specimen" && specimenTemplates &&
        (e.code === "KeyC" || e.code === "KeyD")) {
      if (!e.repeat && e.code==="KeyC" && canCopySpecimen(node)) void copySpecimen(node);
      if (!e.repeat && e.code==="KeyD" && canDuplicateSpecimen(workspace,blank?.rows ?? [],node))
        specimenTemplates.open({kind:"duplicate", node:node.id});
    } else if (mod && !e.altKey && !e.shiftKey && e.code === "KeyV") {
      const paste = pasteTarget(target, target.blank);
      if (!paste) return false;
      paste();
    } else if (blank && target.blank && !mod && !e.altKey && ["F2","Enter","Delete"].includes(e.key)) {
      blank.open({kind:e.key === "F2" ? "edit" : e.key === "Enter" ? "import" : "remove", id:target.blank.id});
    } else if (blank?.remove && isSample(target) && s && !target.report && !target.compensation &&
      !mod && !e.altKey && !e.shiftKey && e.key==="Delete") {
      if (!e.repeat) blank.remove(idsFor(target), "sample");
    } else if (e.key==="F2" && node) renameNode(node);
    else if(hierarchy && !mod && !e.shiftKey && e.altKey && (node||s&&isSample(target)) &&
      (e.key==="ArrowUp"||e.key==="ArrowDown") && (target.kind==="node"||target.kind==="sample")){
      const position=adjacent(hierarchy,commandTarget(target) as Item,e.key==="ArrowUp"?-1:1);
      if(position&&!e.repeat)void reorder(position);
    } else if (e.key === "F2" && isSample(target) && s) onRenameSample(s);
    else if (e.key === "F2" && !mod && !e.shiftKey && !e.altKey && (plot || gate)) {
      if (!e.repeat) renameTarget(target);
    } else if (mod && !e.altKey && !e.shiftKey && e.code === "KeyD" && plot) {
      if (!e.repeat) void onRun(() => duplicatePlot(plot.id));
    } else if (
      mod &&
      !e.altKey &&
      !e.shiftKey &&
      /^Digit[1-6]$/.test(e.code) &&
      s
    ) {
      // A focused plot can belong to another sample. Never fall through to
      // the global shortcut, even if its population is no longer available.
      if (!e.repeat && gate?.available !== false && samplesById.get(s.id) === s) {
        const kind = kinds[Number(e.code.at(-1)) - 1];
        onCreate(s.id, gate, kind, plot?.id);
      }
    } else if (mod && !e.altKey && !e.shiftKey && onTemplate && e.code === "KeyC" && plot && canTransfer(s)) copySingle(s, plot);
    else if (mod && transferable && e.code === "KeyC" && canCopy(target)) copyTemplate(target);
    else if (mod && multi && e.code === "KeyA" && isSample(target) && s) {
      mark(workspace.samples.map((s) => s.id));
      choose({ kind: "sample", id: s.id });
    } else if (((target.blank && !e.shiftKey) || (isSample(target) && s)) && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      const visible = Array.from(
        e.currentTarget.closest(".experiment-tree")?.querySelectorAll<HTMLElement>(
          e.shiftKey ? "[data-tree-sample]" : "[data-tree-sample],[data-tree-blank]"
        ) ??
          [],
      ).filter((r) => r.getClientRects().length);
      const row = visible[visible.indexOf(e.currentTarget) + (e.key === "ArrowUp" ? -1 : 1)];
      const sample = workspace.samples.find((r) => r.id === row?.dataset.treeSample);
      if (row && sample) {
        row.focus();
        sampleClick(e, sample);
      } else if (row?.dataset.treeBlank) {
        row.focus();
        choose({kind:"other", id:blankTreeId(row.dataset.treeBlank)});
      }
    } else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  }
  function focusChild(target: Target) {
    if (target.kind === "sample" && !markedIds.includes(target.id)) {
      mark([target.id]);
      anchor.current = target.id;
    }
    choose({...commandTarget(target), cytometer:target.cytometer, analysis:target.analysis, compensation:target.compensation, report:target.report});
  }
  function cytometerProps(sample: Sample) {
    const target: Target = {kind:"sample",id:sample.id,cytometer:true,sample};
    const draggable = !busy && !!settingsSession && canCopySettings(sample);
    return {
      ...props(target), draggable,
      "aria-pressed": keyFor(selection) === keyFor(target),
      "aria-keyshortcuts": ["Enter Shift+F10",draggable && "Control+C Meta+C",
        settings && settings.cytometer!==sample.id && "Control+V Meta+V"].filter(Boolean).join(" "),
      "data-cytometer-copied": settings?.cytometer === sample.id || undefined,
      onFocus: (e: React.FocusEvent<HTMLElement>) => {
        if (e.currentTarget.matches(":focus-visible")) focusChild(target);
      },
      onClick: () => focusChild(target),
      onDoubleClick: () => onInfo?.([sample.id],"instrument"),
      onDragStart: (e: DragEvent<HTMLElement>) => {
        const clip = draggable && makeSettingsCopy(sample);
        if (!clip) { e.preventDefault(); return; }
        draggingSettings.current = clip;
        e.dataTransfer.effectAllowed = "copy";
        e.dataTransfer.setData(cytometerType,sample.id);
      },
      onDragEnd: () => {
        draggingSettings.current = undefined;
        setDrop("");
      },
    };
  }
  function reportProps(id: string, scope = false) {
    const target:Target = !scope ? {kind:"sample", id, report:true}
      : id === fileScope ? {kind:"root",report:true} : {kind:"node", id, report:true};
    const tools = scope ? scopeTools : reportTools;
    const allowed = enabled && !busy && !!tools && (!scope || scopeReady(id));
    const draggable = allowed && (!scope || id !== fileScope);
    const canPaste = scope ? canPasteScope && id !== scopeSource && id !== fileScope : canPasteReport;
    return {
      ...props(target),
      draggable,
      "aria-keyshortcuts": allowed ? [
        "Enter Control+Z Meta+Z", scope && "Control+P Meta+P", draggable && "Control+C Meta+C",
        canPaste && "Control+V Meta+V",
      ].filter(Boolean).join(" ") : undefined,
      "aria-pressed": keyFor(selection) === keyFor(target),
      onFocus: (e: React.FocusEvent<HTMLElement>) => {
        if (e.currentTarget.matches(":focus-visible")) focusChild(target);
      },
      onClick: () => focusChild(target),
      onDoubleClick: () => { if (allowed) tools?.open(id); },
      onDragStart: (e: DragEvent<HTMLElement>) => {
        if (!draggable) {
          e.preventDefault();
          return;
        }
        const type = scope ? scopeType : reportType;
        draggingReport.current = {id,type};
        e.dataTransfer.effectAllowed = "copy";
        e.dataTransfer.setData(type,id);
      },
      onDragEnd: () => {
        draggingReport.current = undefined;
        setDrop("");
      },
    };
  }
  function matrixProps(s: Sample, control?: string) {
    const target:Target = control
      ? {kind:"node", id:control, compensation:true}
      : {kind:"sample", id:s.id, compensation:true};
    return matrixControls(target,canCopyMatrix(s) ? s.id : undefined, matrix?.source === s.id);
  }
  function aggregateProps(nodeId: string) {
    if (!compensationTree) return {};
    const target: Target = {kind:"node", id:nodeId, compensation:true};
    const clip = aggregateClip(workspace,nodeId);
    return matrixControls(target,clip,!!matrix && "aggregate" in matrix && matrix.node === nodeId);
  }
  function matrixControls(target: Target, value: MatrixDrag | undefined, copied: boolean) {
    return {
      ...props(target),
      draggable: !busy && !!value,
      "data-comp-selected": selection.compensation && keyFor(selection) === keyFor(target) || undefined,
      "data-comp-copied": copied || undefined,
      onFocus: (e: React.FocusEvent<HTMLElement>) => {
        // Starting a mouse drag must not clear a preselected set of recipients.
        if (e.currentTarget.matches(":focus-visible")) focusChild(target);
      },
      onClick: () => focusChild(target),
      onDragStart: (e: DragEvent<HTMLElement>) => {
        if (busy || !compensationTree || !value || (typeof value === "string" && !compensationTree.canCopy(value))) {
          e.preventDefault();
          return;
        }
        draggingMatrix.current = value;
        e.dataTransfer.effectAllowed = "copy";
        e.dataTransfer.setData(matrixType,matrixDragId(value));
      },
      onDragEnd: () => {
        draggingMatrix.current = undefined;
        setDrop("");
      },
    };
  }
  function beginOrder(e:DragEvent<HTMLElement>,item:Item){
    // Only eligible FCS branches may change parent by dragging. Other
    // branches keep sibling ordering and the existing reviewed Move dialog.
    const canRelocate = item.kind==="node" && !!blank?.removeBranches &&
      !branchRemovalIssue(workspace, [item.id], zh);
    sorting.current={item,workspace,canRelocate};
    e.dataTransfer.effectAllowed="copyMove";
    e.dataTransfer.setData(orderType,item.id);
  }
  function specimenDrag(node: ExperimentNode) {
    if (!enabled) return {};
    const copyable=canCopySpecimen(node);
    const draggingAllowed=!busy && !(manyBranches && selectedBranches.includes(node.id));
    const tip=zh?"Ctrl / Shift 多选 · 拖至行边缘移动 · Alt+↑/↓ 排序"
      :"Ctrl / Shift to select · Drag to an edge to move · Alt+↑/↓ to reorder";
    return {
      draggable: draggingAllowed,
      "data-specimen-copied": specimenClip?.source === node.id || undefined,
      title:copyable?tip+(zh?" · 拖至行中央套用模板":" · Drop in the center to apply the template"):tip,
      onDragStart:(e:DragEvent<HTMLElement>)=>{
        if(!draggingAllowed){e.preventDefault();return;}
        beginOrder(e,{kind:"node",id:node.id});
        if(copyable){
          draggingSpecimen.current=node;
          e.dataTransfer.setData(specimenType,node.id);
        }
      },
      onDragEnd:()=>{
        sorting.current=undefined;
        draggingSpecimen.current=undefined;
        setDrop("");
      },
    };
  }
  function props(target: Target) {
    const sortingOver=(e:DragEvent<HTMLElement>)=>{
      const entry=sorting.current;
      if(!entry||!hierarchy||!enabled||busy||entry.workspace!==workspace||!e.dataTransfer.types.includes(orderType)||
        target.report||target.compensation||target.kind!==entry.item.kind||
        (target.kind!=="sample"&&target.kind!=="node")||!e.currentTarget.matches("summary"))return;
      const b=e.currentTarget.getBoundingClientRect();
      const edge=treeEdge(e.clientY-b.top,b.height);
      if(!edge)return;
      const to={kind:target.kind,id:target.id};
      const position=insertion(hierarchy,entry.item,to,edge) ??
        (entry.canRelocate && blank?.removeBranches
          ? branchInsertion(hierarchy,entry.item,to,edge,blank.rows) : undefined);
      return {position,edge,entry};
    };
    const reportOver = (e: DragEvent<HTMLElement>) => {
      const drag = draggingReport.current;
      if (target.cytometer || !enabled || busy || !drag || !e.dataTransfer.types.includes(drag.type)) return;
      const {id:source,type} = drag;
      if (type === scopeType) {
        if (!scopeTools || !scopeReady(source) || source === fileScope) return;
        const ids = scopeIds(target,source);
        if (ids.length) return {source,ids,type};
        return;
      }
      if (!reportTools || target.compensation || target.kind === "other" || scopeKey(target)) return;
      // An analysis row shares a sample target but is not a report destination.
      if (target.kind === "sample" && (source === target.id ||
          (!target.report && !e.currentTarget.hasAttribute("data-tree-sample")))) return;
      const ids = idsFor(target).filter(id => id !== source);
      if (ids.length) return {source, ids, type};
    };
    const matrixOver = (e: DragEvent<HTMLElement>) => {
      const source = draggingMatrix.current;
      if (busy || target.cytometer || target.report || !source || !compensationTree || !e.dataTransfer.types.includes(matrixType)) return;
      const ids = matrixRecipients(target, typeof source === "string" ? source : undefined);
      if (ids.length) return {source, ids};
    };
    const specimenOver = (e: DragEvent<HTMLElement>) => {
      const source = draggingSpecimen.current;
      if (busy || target.report || !specimenTemplates || !source || !e.dataTransfer.types.includes(specimenType)) return;
      const node = nodeFor(target);
      if (target.kind === "root" || (node && !node.control && node.id !== source.id)) return {source, node};
    };
    const over = (e: DragEvent<HTMLElement>) => {
      const types = e.dataTransfer.types;
      if (busy || target.cytometer || target.report || target.compensation || !dragging.current || !types.includes(templateType)) return;
      const source = workspace.samples.find(s => s.id === dragging.current);
      if (!canTransfer(source)) return;
      const single = !types.includes("application/x-flow-samples");
      if (target.kind === "other") {
        if (single && target.sample && target.plot && draggingPlot.current &&
            source.plots.some(p => p.id === draggingPlot.current && p.kind !== "spectrum") &&
            plotDestination(source, target.sample, target.plot)) return {source};
        if (blank && target.blank && single) return {source, row:target.blank};
        return;
      }
      if (single && !draggingPlot.current && types.includes(sampleType) && target.kind === "node") {
        const node = nodeFor(target);
        if (onTemplate && node?.kind === "specimen" && source.gates.length && node.sample_ids.includes(source.id)) {
          const gates = specimenGateAction(hierarchy,workspace.samples,source,node.id);
          if (gates) return {source, gates};
          if (node.sample_ids.length > 1 || node.control) return;
        }
        if (blank && node?.kind === "specimen" && !node.control && canCopyEvents(source, workspace))
          return {source, node};
      }
      if (targets(target, source).length) return {source};
    };
    return {
      onContextMenu: (e: MouseEvent<HTMLElement>) => context(e, target),
      onKeyDown: (e: KeyboardEvent<HTMLElement>) => keyboard(e, target),
      "data-tree-drop": drop === keyFor(target) || undefined,
      "data-tree-order": drop === "before:"+keyFor(target)?"before":drop === "after:"+keyFor(target)?"after":undefined,
      onDragOver: (e: DragEvent<HTMLElement>) => {
        const order=sortingOver(e);
        if(order){
          e.stopPropagation();
          e.preventDefault();
          e.dataTransfer.dropEffect=order.position?"move":"none";
          setDrop(order.position?order.edge+":"+keyFor(target):"");
          return;
        }
        const settingsOver = draggingSettings.current && e.dataTransfer.types.includes(cytometerType) &&
          pasteSettings(target,draggingSettings.current);
        if (!settingsOver && !reportOver(e) && !matrixOver(e) && !specimenOver(e) && !over(e)) {setDrop(""); return;}
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "copy";
        setDrop(keyFor(target));
      },
      onDragLeave: (e: DragEvent<HTMLElement>) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDrop("");
      },
      onDrop: (e: DragEvent<HTMLElement>) => {
        const order=sortingOver(e);
        if(order){
          e.stopPropagation();
          e.preventDefault();
          sorting.current=undefined;
          dragging.current=undefined;
          draggingSpecimen.current=undefined;
          setDrop("");
          if(order.position && e.dataTransfer.getData(orderType)===order.entry.item.id)
            void reorder(order.position);
          return;
        }
        const clip = draggingSettings.current;
        if (clip && e.dataTransfer.types.includes(cytometerType)) {
          e.stopPropagation();
          e.preventDefault();
          draggingSettings.current = undefined;
          setDrop("");
          if (e.dataTransfer.getData(cytometerType)===clip.cytometer) pasteSettings(target,clip)?.();
          return;
        }
        const report = reportOver(e);
        if (report) {
          e.preventDefault();
          e.stopPropagation();
          draggingReport.current = undefined;
          setDrop("");
          if (e.dataTransfer.getData(report.type) !== report.source) return;
          if (report.type === scopeType) scopeTools?.paste(report.ids, report.source);
          else reportTools?.paste(report.ids, report.source);
          return;
        }
        const compensation = matrixOver(e);
        if (compensation) {
          e.preventDefault();
          e.stopPropagation();
          draggingMatrix.current = undefined;
          setDrop("");
          const {source, ids} = compensation;
          if (!compensationTree || e.dataTransfer.getData(matrixType) !== matrixDragId(source)) return;
          if (typeof source === "string") {
            if (compensationTree.canCopy(source)) compensationTree.open({kind:"paste", ids, source});
          } else if (aggregateClipMatches(workspace,source)) {
            compensationTree.open({kind:"paste", ids, clip:source});
          }
          return;
        }
        const specimen = specimenOver(e);
        if (specimen) {
          e.preventDefault();
          e.stopPropagation();
          draggingSpecimen.current = undefined;
          setDrop("");
          const {source, node} = specimen;
          if (e.dataTransfer.getData(specimenType) !== source.id || !canCopySpecimen(source)) return;
          if (node?.kind === "specimen")
            specimenTemplates?.open({kind:"paste", node:node.id, source:source.id});
          else setSpecimenDrop({source, group:node});
          return;
        }
        const action = over(e);
        if (!action || e.dataTransfer.getData(templateType) !== action.source.id) return;
        const {source, node, row} = action;
        e.preventDefault();
        e.stopPropagation();
        dragging.current = undefined;
        setDrop("");
        if (action.gates) {
          if (e.dataTransfer.getData(sampleType) === source.id) onTemplate?.(action.gates);
        } else if (target.sample && target.plot && draggingPlot.current && onTemplate) {
          onTemplate({source:source.id, plot:draggingPlot.current, targets:[target.sample.id], mode:"plot"});
        } else if (node) setDestination({source, target:{kind:"node", id:node.id}, name:node.name});
        else if (row) blank?.open({kind:"pasteAnalysis", id:row.id, source:source.id, plot:draggingPlot.current});
        else if(onTemplate && !draggingPlot.current && target.kind==="node" &&
          nodeFor(target)?.kind==="group" && source.gates.length &&
          !e.dataTransfer.types.includes("application/x-flow-samples") && e.dataTransfer.getData(sampleType)===source.id){
          onTemplate({
            source:source.id,group:nodeFor(target)!.name,targets:targets(target,source).map(s=>s.id),
            sampleTemplate:sampleBundles&&!target.analysis?()=>applyBundle(target,source):undefined,
          });
        } else if(sampleBundles&&!target.analysis&&e.dataTransfer.types.includes(sampleType))
          applyBundle(target,source);
        else ask(target, source, draggingPlot.current ?? "", !draggingPlot.current);
        draggingPlot.current = undefined;
      },
    };
  }
  function plotDrag(s: Sample, p: PlotState) {
    if (!onTemplate || !canTransfer(s) || busy || p.kind === "spectrum") return {};
    return {
      draggable: true,
      onDragStart: (e: DragEvent<HTMLElement>) => {
        e.stopPropagation();
        dragging.current = s.id;
        draggingPlot.current = p.id;
        e.dataTransfer.effectAllowed = "copy";
        e.dataTransfer.setData(templateType, s.id);
      },
      onDragEnd: () => {
        dragging.current = undefined;
        draggingPlot.current = undefined;
        setDrop("");
      },
    };
  }
  function dragProps(s: Sample,analysis=false) {
    return {
      draggable: enabled && !busy,
      title:enabled?(analysis?(zh?"拖动以替换分析":"Drag to replace analysis"):
        (zh?"拖至同级行边缘排序 · Alt+↑/↓":"Drag to a sibling edge to reorder · Alt+↑/↓")+
        (canTransfer(s)&&s.gates.length?(zh?" · 拖到所属标本或组名应用圈门":" · Drag onto its specimen or a group to apply gates"):"")+
        (canTransfer(s)?(zh?" · 拖至行中央套用模板":" · Drop in the center to apply template"):"")):undefined,
      onDragStart: (e: DragEvent<HTMLElement>) => {
        if (busy || !enabled) {
          e.preventDefault();
          return;
        }
        const multiDrag=markedIds.length>1&&markedIds.includes(s.id);
        if(!analysis&&!multiDrag)beginOrder(e,{kind:"sample",id:s.id});
        else e.dataTransfer.effectAllowed="copy";
        draggingPlot.current = undefined;
        if(!analysis)e.dataTransfer.setData(sampleType, s.id);
        if(!analysis&&markedIds.length>1&&markedIds.includes(s.id))e.dataTransfer.setData("application/x-flow-samples",JSON.stringify(markedIds));
        if (canTransfer(s)) {
          dragging.current = s.id;
          e.dataTransfer.setData(templateType, s.id);
        }
      },
      onDragEnd: () => {
        sorting.current=undefined;
        dragging.current = undefined;
        setDrop("");
      },
    };
  }
  const owner = selection.kind==="other"
    ? workspace.samples.find(s=>s.plots.some(p=>p.id===selection.id)||s.gates.some(g=>g.id===selection.id))
    : undefined;
  const branch:TreeSelection = owner?{kind:"sample",id:owner.id}:selection;
  const parent = branch.kind === "node" ? branch.id : branch.kind === "sample"
    ? workspace.experiment_hierarchy?.nodes.find(n => n.sample_ids.includes(branch.id))?.id
    : selectedBlank?.specimen_id ?? selectedBlank?.parent_id;
  const parentNode = workspace.experiment_hierarchy?.nodes.find(n => n.id === parent);
  const selectedPlot = selection.kind === "other" ? owner?.plots.find(p => p.id === selection.id) : undefined;
  const selectedPaste = owner && selectedPlot && pastePlotAction(owner, selectedPlot);
  const pasteSelection = selectedPaste
    ? selectedPaste.disabled ? undefined : selectedPaste.run
    : pasteTarget(selection, selectedBlank);
  const selectedNode = nodeFor(selection);
  const reportId = reportTools && selection.report && selection.kind === "sample" ? selection.id : undefined;
  const reportPaste = !!reportId || (canPasteReport && !selection.cytometer && !selection.analysis && !selection.compensation && selection.kind !== "other" && !scopeKey(selection));
  const scopeId = scopeTools && scopeKey(selection);
  const scopePaste = !!scopeSource && !selection.compensation && (selection.kind==="root" || selection.kind==="node");
  const matrixSelected = !!compensationTree && selection.compensation;
  const matrixId = matrixSelected ? matrixSource(selection) : undefined;
  const aggregateNode = matrixSelected && selectedNode?.control?.kind === "ordinary_specimen"
    ? selectedNode.id : undefined;
  const specimenSelected = !matrixSelected && !!specimenTemplates && selectedNode?.kind === "specimen";
  const settingsSource = selection.cytometer && selection.kind==="sample" ? samplesById.get(selection.id) : undefined;
  const settingsPaste = selection.cytometer || (!!settings && !!pasteSelection);
  const copyTitle = selectedPlot ? (zh ? "复制图模板" : "Copy plot template") : settingsSource ? copySettingsName : reportId ? copyReportName : matrixSelected ? copyMatrixName : specimenSelected ? copySpecimenName :
    sampleBundles&&selection.kind==="sample"&&!selection.analysis?bundleName:copyName;
  const pasteTitle = namedPaste(selection)?.label ?? (settingsPaste ? pasteSettingsName : scopePaste ? pasteScopeName : reportPaste ? pasteReportName : matrix || matrixSelected ? pasteMatrixName : specimenClip
    ? (selection.kind === "root" || selectedNode?.kind === "group" ? pasteNewName : pasteSpecimenName)
    : events ? eventPasteName : clipboard?.bundle&&!selection.analysis&&!selectedBlank
      ? selectedNode?.kind==="specimen"?newFromCopyName:pasteBundleName : pasteName);
  const branchLabel = manyBranches
    ? [selectedBranches.length, nodeFor(selection)?.kind==="group" ? (zh?"组":"groups") : (zh?"标本":"specimens")].join(" ") +
      " · " + selectedSamples.length + " " + (zh?"样本":selectedSamples.length===1?"sample":"samples")
    : "";
  // The Home clipboard follows the focused tree item, including a node
  // that belongs to a different sample from the plot under the pointer.
  const copyEnabled = selectedPlot ? !!onTemplate && canTransfer(owner) && selectedPlot.kind !== "spectrum" :
    settingsSource ? !!settingsSession && canCopySettings(settingsSource) : reportId ? samplesById.has(reportId) : aggregateNode ? !!aggregateClip(workspace,aggregateNode)
    : matrixSelected ? !!matrixId && !!compensationTree?.canCopy(matrixId)
    : specimenSelected ? canCopySpecimen(selectedNode) : canCopy(selection);
  function copyCurrent() {
    if(!copyEnabled||busy||manyBranches||manyLeaves)return;
    if (selectedPlot && owner) copySingle(owner, selectedPlot);
    else if (settingsSource) copySettings(settingsSource);
    else if (reportId) copyReport(reportId);
    else if (aggregateNode) copyAggregate(aggregateNode);
    else if (matrixId) void copyMatrix(matrixId);
    else if (specimenSelected && selectedNode) void copySpecimen(selectedNode);
    else copyTemplate(selection);
  }
  function homeActions():Commands {
    const off:Commands={copy:{label:zh?"复制":"Copy"},paste:{label:zh?"粘贴":"Paste"}};
    if(busy||manyBranches||manyLeaves)return off;
    const plot = selection.kind==="other" ? owner?.plots.find(p=>p.id===selection.id):undefined;
    const gate = selection.kind==="other" ? owner?.gates.find(g=>g.id===selection.id):undefined;
    if(gate && owner && gateTools){
      const row=copyGateAction(owner,gate,gateTools);
      return {...off,copy:{label:row.label,hint:row.title,invoke:row.disabled?undefined:row.run}};
    }
    if(plot && owner) {
      const row=selectedPaste ?? (gateTools && pasteGateAction(owner,plot,gateTools));
      return {
        copy:{label:zh?"复制图模板":"Copy plot template",
          invoke:copyEnabled?copyCurrent:undefined},
        paste:row?{label:row.label,hint:row.title,invoke:row.disabled?undefined:row.run}:off.paste,
        duplicate:{label:zh?"创建图副本":"Duplicate plot",
          invoke:()=>void onRun(()=>duplicatePlot(plot.id))}
      };
    }
    if(scopeId&&scopeTools) {
      if(scopeId===fileScope)return off;
      return {
        copy:{label:copyScopeName,invoke:scopeReady(scopeId)?()=>copyScope(scopeId):undefined},
        paste:{label:pasteScopeName,invoke:pasteSelection}
      };
    }
    const commands:Commands={
      copy:{label:copyTitle,invoke:copyEnabled?copyCurrent:undefined},
      paste:{label:pasteTitle,invoke:pasteSelection}
    };
    if(settingsSource||reportId||matrixSelected)return commands;
    if(specimenSelected&&specimenTemplates&&selectedNode){
      commands.duplicate={label:zh?"创建标本副本…":"Duplicate specimen…",
        invoke:canDuplicateSpecimen(workspace,blank?.rows??[],selectedNode)
          ?()=>specimenTemplates.open({kind:"duplicate",node:selectedNode.id}):undefined};
    } else if(blank&&selectedBlank){
      commands.duplicate={label:zh?"复制到新空样本…":"Duplicate blank sample…",
        invoke:()=>blank.open({kind:"new",id:selectedBlank.id})};
    } else if(blank&&selection.kind==="sample"){
      const sources=duplicateSources({...selection,sample:sourceFor(selection)});
      commands.duplicate={label:zh?"创建样本副本…":"Duplicate sample…",
        invoke:sources?()=>blank.open({kind:"duplicate",sources}):undefined};
    }
    return commands;
  }
  const toolbar = enabled && (manyLeaves ? <>
    <strong className="tree-branch-total" role="status" data-tree-leaves={picked?.kind}>{leafLabel}</strong>
    <button type="button" title={zh?"取消多选":"Clear selection"} aria-label={zh?"取消多选":"Clear selection"} disabled={busy}
      onClick={()=>choose({kind:"root"})}><X size={13}/></button>
  </> : manyBranches ? <>
    <strong className="tree-branch-total" role="status" title={branchLabel}>{branchLabel}</strong>
    <button title={expandName} aria-label={expandName} disabled={busy} onClick={()=>expandSelected(true)}><ChevronsUpDown size={13}/></button>
    <button title={collapseName} aria-label={collapseName} disabled={busy} onClick={()=>expandSelected(false)}><ChevronsDownUp size={13}/></button>
    <button title={zh?"取消多选":"Clear selection"} aria-label={zh?"取消多选":"Clear selection"} disabled={busy}
      onClick={()=>choose({kind:"root"})}><X size={13}/></button>
  </> : scopeId && scopeTools ? <>
    <button type="button" data-scope-action="open" title={openScopeName + " · Enter"} aria-label={openScopeName}
      disabled={busy || !scopeReady(scopeId)} onClick={()=>scopeTools.open(scopeId)}><FileText size={13}/></button>
    <button type="button" data-scope-action="print" title={printScopeName + " · Ctrl+P"} aria-label={printScopeName}
      disabled={busy || !scopeReady(scopeId)} onClick={()=>scopeTools.open(scopeId,true)}><Printer size={13}/></button>
    {scopeId===fileScope ? <>
      <button type="button" data-scope-action="import" title={importScopeName} aria-label={importScopeName}
        disabled={busy || !scopeReady(scopeId)} onClick={()=>scopeTools.importFile([scopeId])}><Upload size={13}/></button>
      <button type="button" data-scope-action="export" title={exportScopeName} aria-label={exportScopeName}
        disabled={busy || !scopeReady(scopeId)} onClick={()=>scopeTools.exportFile(scopeId)}><Download size={13}/></button>
    </> : <>
      <button type="button" data-scope-action="copy" title={copyScopeName + " · Ctrl+C"} aria-label={copyScopeName}
        disabled={busy || !scopeReady(scopeId)} onClick={()=>copyScope(scopeId)}><Copy size={13}/></button>
      <button type="button" data-scope-action="paste" title={pasteSelection ? pasteScopeName + " · Ctrl+V" : pasteScopeName} aria-label={pasteScopeName}
        disabled={busy || !pasteSelection} onClick={pasteSelection}><ClipboardPaste size={13}/></button>
    </>}
  </> : (
    <>
      <button title={expandName} aria-label={expandName} disabled={busy||branch.kind==="other"} onClick={()=>expandBranch(branch,true)}>
        <ChevronsUpDown size={13}/>
      </button>
      <button title={collapseName} aria-label={collapseName} disabled={busy||branch.kind==="other"} onClick={()=>expandBranch(branch,false)}>
        <ChevronsDownUp size={13}/>
      </button>
      {blank && <button type="button" data-blank-action="new" aria-label={newBlankName}
        title={newBlankName + (parentNode ? " · " + parentNode.name : "")}
        disabled={busy || !!parentNode?.control} onClick={() => blank.open({kind:"new", node:parentNode?.id})}>
        <FilePlus2 size={13} />
      </button>}
      {(transferable || specimenTemplates || compensationTree || reportPaste || scopePaste) && <>
      <button
        aria-label={copyTitle}
        aria-keyshortcuts={copyEnabled ? "Control+C Meta+C" : undefined}
        data-cytometer-action={settingsSource ? "copy" : undefined}
        data-report-action={reportId ? "copy" : undefined}
        data-specimen-action={specimenSelected ? "copy" : undefined}
        title={copyEnabled ? copyTitle + " · Ctrl+C" : copyTitle}
        data-comp-action={matrixSelected ? "copy" : undefined}
        disabled={busy || !copyEnabled}
        onClick={copyCurrent}
      >
        <Copy size={13} />
      </button>
      <button
        aria-label={pasteTitle}
        aria-keyshortcuts={pasteSelection ? "Control+V Meta+V" : undefined}
        data-cytometer-action={settingsPaste ? "paste" : undefined}
        data-scope-action={scopePaste ? "paste" : undefined}
        data-report-action={reportPaste ? "paste" : undefined}
        data-specimen-action={!settingsSource && !reportId && !matrixSelected && specimenClip ? "paste" : undefined}
        data-comp-action={!settingsSource && !reportId && (matrix || matrixSelected) ? "paste" : undefined}
        title={[pasteTitle, reportPaste ? undefined : matrix ? ("aggregate" in matrix ? matrix.name : samplesById.get(matrix.source)?.name) : specimenClip?.name, pasteSelection && "Ctrl+V"].filter(Boolean).join(" · ")}
        disabled={busy || !pasteSelection}
        onClick={pasteSelection}
      >
        <ClipboardPaste size={13} />
      </button>
      </>}
    </>
  ));
  const popup = menu && menuAllowed(menu.target) && !busy && (
    <TreePopup pos={menu} selectionTitle={manyLeaves && markedLeaf(menu.target)?leafLabel:undefined} rows={commands(menu.target)} close={() => setMenu(undefined)} />
  );
  const bad = approval?.targets.some((s) => incompatibleTarget(approval.source, s, zh));
  const title = rename ? nameAction : zh ? "追加分析模板" : "Append analysis template";
  const moveProblems={
    bound: zh?"所选样本含对照或补偿关联。请在实验组织中单独复核。":"Selection includes controls or compensation links. Review each in Organize.",
    unavailable: zh?"样本所在的标本已变化，请重新选择。":"Sample placement changed. Select the samples again.",
    empty: zh?"没有其他可用的普通标本。请先在实验组织中新建标本。":"No other ordinary specimen is available. Create one in Organize first.",
    limit: zh?"一次最多移动 50 个样本，确保失败时可逐项还原。":"Move up to 50 samples at a time to allow rollback.",
  };
  const batchCount = destination && targets(destination.target, destination.source).length;
  const specimenCount = specimenDrop && specimenNodes(workspace, specimenDrop.group?.id, specimenDrop.source.id).length;
  const dialog = settingReview && onApplyAliases ? (
    <CytometerPaste request={settingReview} workspace={workspace} commit={onApplyAliases}
      close={()=>reviewSettings(undefined)}/>
  ) : numberEdit && blank?.setPositions && blank.layout ? (
    <TreeDialog title={numberTitle} zh={zh} onClose={() => editNumber(undefined)} onSubmit={changeNumber}
      disabled={busy || badNumber || numberValue === (blank.layout.numbers.get(numberEdit.key) ?? "")}>
      <label className="tree-new-name">{numberEdit.name}
        <input data-tree-number="" aria-label={zh ? "项目标本号" : "Project specimen No."}
          value={numberEdit.value} aria-invalid={badNumber} autoComplete="off" spellCheck={false}
          placeholder={blank.layout.numbers.has(numberEdit.key)
            ? (zh ? "默认编号" : "Default number") : numberLabels.get(numberEdit.key)}
          onChange={e => editNumber({ ...numberEdit, value: e.target.value, error: undefined })}/>
      </label>
      {badNumber || numberEdit.error
        ? <p role="alert">{numberEdit.error || (zh ? "最多 32 个字符，不能含控制字符。" : "Use up to 32 characters without control characters.")}</p>
        : <small>{zh ? "同步更新工作清单。清空可恢复默认编号。" : "Updates the work list. Clear to restore default numbering."}</small>}
    </TreeDialog>
  ) : specimenDrop && specimenTemplates ? (
    <TreeDialog title={zh ? "套用标本模板" : "Apply specimen template"} zh={zh}
      disabled={true} onClose={() => setSpecimenDrop(undefined)} onSubmit={() => {}}
      actions={<>
        <button type="button" data-specimen-action="dropBatch" disabled={!specimenCount || busy} onClick={() => {
          setSpecimenDrop(undefined);
          specimenTemplates.open({kind:"pasteAll", node:specimenDrop.group?.id, source:specimenDrop.source.id});
        }}>
          {zh ? "套用到已有标本" : "Apply to loaded specimens"} ({specimenCount})
        </button>
        <button type="button" data-specimen-action="dropNew" disabled={busy} onClick={() => {
          setSpecimenDrop(undefined);
          specimenTemplates.open({kind:"new", node:specimenDrop.group?.id, source:specimenDrop.source.id});
        }}>{zh ? "新建标本…" : "New specimen…"}</button>
      </>}>
      <strong>{specimenDrop.source.name} → {specimenDrop.group?.name ?? hierarchy?.name}</strong>
    </TreeDialog>
  ) : destination && blank ? (
    <TreeDialog title={sampleBundles ? (zh?"套用样本模板":"Apply sample template") : (zh ? "套用分析模板" : "Apply analysis template")} zh={zh}
      disabled={true} onClose={() => setDestination(undefined)} onSubmit={() => {}}
      actions={<>
        <button type="button" data-blank-action="dropBatch" disabled={!batchCount || busy} onClick={() => {
          setDestination(undefined);
          if(sampleBundles)applyBundle(destination.target,destination.source);
          else ask(destination.target,destination.source,"",true);
        }}>
          {zh ? "套用到已有样本" : "Apply to loaded samples"} ({batchCount})
        </button>
        <button type="button" data-blank-action="dropNew" disabled={busy} onClick={() => {
          setDestination(undefined);
          newSample(destination.target.id,destination.source,!!sampleBundles);
        }}>{newBlankName}</button>
      </>}>
      <strong>{destination.source.name} → {destination.name}</strong>
    </TreeDialog>
  ) : moving && movePlan && workspace.experiment_hierarchy ? (
    <TreeDialog title={groupMove?toGroup:moveName} zh={zh} onClose={()=>setMoving(undefined)} onSubmit={()=>void move()}
      disabled={busy||!!moveBlocked||!!issue||!!tooDeep||duplicateMove||(!moving.destination&&!canCreate)}>
      {groupMove?<strong>{hierarchyPath(workspace.experiment_hierarchy,groupMove)}</strong>:<>
        <strong>{zh?"选中样本":"Selected samples"} · {moving.ids.length}</strong>
        <ul>{movePlan.samples.map(s=><li key={s.id}>{label(s)}</li>)}</ul>
      </>}
      {moveBlocked?<p role="alert">{moveProblems[moveBlocked]}</p>:<>
        <label>{groupMove?(zh?"目标组":"Destination group"):(zh?"目标标本":"Destination specimen")}
          <select data-tree-destination="" value={moving.destination} onChange={e=>setMoving({...moving,destination:e.target.value})}>
            {groupMove?<>
              {groupMove.parent_id&&<option value="root:">{workspace.experiment_hierarchy.name}</option>}
              {groups.filter(g=>g.id!==groupMove.parent_id).map(n=><option key={n.id} value={"id:"+n.id}>{hierarchyPath(workspace.experiment_hierarchy!,n)}</option>)}
            </>:movePlan.destinations.map(n=><option key={n.id} value={n.id}>{hierarchyPath(workspace.experiment_hierarchy!,n)}</option>)}
            {canCreate&&<option value="">{groupMove?(zh?"新建组…":"New group…"):(zh?"新建标本…":"New specimen…")}</option>}
          </select>
        </label>
        {!moving.destination&&canCreate&&<>
          <label>{zh?"父组":"Parent group"}
            <select data-tree-parent="" value={moving.parent??""} onChange={e=>setMoving({...moving,parent:e.target.value||null})}>
              <option value="">{workspace.experiment_hierarchy.name}</option>
              {groups.map(n=><option key={n.id} value={n.id}>{hierarchyPath(workspace.experiment_hierarchy!,n)}</option>)}
            </select>
          </label>
          <label className="tree-new-name">{groupMove?(zh?"新组名称":"New group name"):(zh?"新标本名称":"New specimen name")}
            <input data-tree-name="" value={moving.name} onChange={e=>setMoving({...moving,name:e.target.value})}/>
          </label>
          {labelMessage(issue,zh)&&<p role="alert">{labelMessage(issue,zh)}</p>}
        </>}
        {tooDeep&&<p role="alert">{zh?"层级最多 10 层，请选择上级组。":"Choose a higher group. Maximum depth is 10."}</p>}
        {duplicateMove&&<p role="alert">{labelMessage(sameName,zh)}</p>}
        {(groupMove || commonParent(workspace.experiment_hierarchy,moving.ids)!==(moving.destination?nodes.get(moving.destination)?.parent_id:moving.parent))&&
          <small>{zh?"跨组移动会同步更新样本的补偿分组。":"Moving across groups updates the samples’ compensation group."}</small>}
        {groupMove?(!moving.destination&&<p>{zh?"新建和移动各占一步撤销记录。":"Undo twice to reverse the move and group creation."}</p>):
          <p>{canCreate?(zh?"按选中顺序追加，可整批撤销。":"Append in selection order. Undo the batch in one step.")
          :(zh?"按选中顺序追加，可逐个撤销。":"Append in selection order. Undo one sample at a time.")}</p>}
      </>}
    </TreeDialog>
  ) : (approval || rename) && (
    <TreeDialog
      title={title}
      onClose={() => {
        approve(undefined);
        edit(undefined);
      }}
      onSubmit={rename ? renameNow : apply}
      pending={!!rename?.plot && busy}
      disabled={
        busy ||
        !!bad || !!renameIssue || !!plotEdit?.issue ||
        !!(rename && (!rename.value.trim() || rename.value.trim() === (rename.gate ?? rename.plot)?.name))
      }
      zh={zh}
    >
      {rename && (
        <input
          data-tree-rename="" aria-label={nameAction}
          value={rename.value}
          maxLength={rename.gate ? 120 : undefined}
          readOnly={!!rename.plot && busy}
          aria-invalid={!!plotError}
          onChange={(e) => edit({ ...rename, value: e.target.value, failed:false })}
        />
      )}
      {plotError && <p role="alert">{plotError}</p>}
      {labelMessage(renameIssue,zh)&&<p role="alert">{labelMessage(renameIssue,zh)}</p>}
      {approval && (
        <>
          <strong>{label(approval.source)}</strong>
          <p>
            {zh
              ? `按通道名向以下样本追加 ${approval.source.plots.length} 张图和 ${approval.source.gates.length} 个门。保留原图、门与补偿，可逐个样本撤销。`
              : `Append ${approval.source.plots.length} plot${approval.source.plots.length === 1 ? "" : "s"} and ${approval.source.gates.length} gate${approval.source.gates.length === 1 ? "" : "s"} by channel name. Existing plots, gates and compensation stay intact. Undo per sample.`}
          </p>
          {approval.source.post_gain && (
            <p>{zh ? "目标样本的同名通道将套用后增益。" : "Post gain applies to matching channels."}</p>
          )}
          <ul>
            {approval.targets.map((s) => (
              <li key={s.id}>
                {label(s)} <em>{incompatibleTarget(approval.source, s, zh)}</em>
              </li>
            ))}
          </ul>
        </>
      )}
    </TreeDialog>
  );
  return {
    props,
    matrixProps, aggregateProps, cytometerProps,
    sourceMenu, wellMenu,
    moveSamples: enabled && blank && hierarchy ? moveSamples : undefined,
    wellEvents: enabled && blank ? {
      source:events, copy:(s:Sample)=>copyEvents(s,true),
      clear:()=>setTreeCopy(current=>current && "events" in current && current.events ? undefined : current),
      paste:(id:string)=>{
        const row=blank.rows.find(r=>r.id===id);
        if(events && row) pasteBlank(row);
      },
    } : undefined,
    reportProps, scopeReady,
    specimenDrag,
    dragProps,
    plotDrag,
    copiedPlot,
    selectPlot,
    plotEditor,
    keyboard,
    sampleClick,
    sampleDoubleClick,
    toolbar:enabled&&<><SelectionButtons commands={homeActions()}/>{toolbar}</>,
    markedIds: treeSelection,
    selectedBranches, manyBranches, selectBranch, branchKey, leafClick, leafProps, manyLeaves,
    openOwner,
    failure: failure && <div className="tree-operation-error" role="alert">{failure}
      <button type="button" aria-label={zh?"关闭":"Close"} onClick={()=>fail("")}><X size={13}/></button>
    </div>,
    popup,
    dialog:<>{dialog}{gmlDialog}{plotReset.dialog}{logicalDeletion.dialog}
      {review && review.workspace === workspace && gateTools?.clipboard === review.item &&
        <NamedGateDialog item={review.item} rows={review.rows} zh={zh} busy={busy}
          onClose={()=>showGateReview(undefined)} onApply={ids=>void applyGateReview(ids)}/>}
    </>,
    notice,
  };
}

// Keep a real input focused from the click. Starting from keydown loses
// the first IME composition and some mobile/assistive text input.
function PlotNameInput({ plot, zh, busy, shortcut, save, close }: {
  plot: PlotState;
  zh: boolean;
  busy: boolean;
  shortcut: (e: KeyboardEvent<HTMLInputElement>) => boolean;
  save: (name:string) => Promise<boolean>;
  close: () => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const [typing, start] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useLayoutEffect(() => { field.current?.focus({preventScroll:true}); }, []);
  function finish() {
    const button = field.current?.previousElementSibling;
    close();
    requestAnimationFrame(() => {
      if (button instanceof HTMLButtonElement && document.activeElement === document.body)
        button.focus({preventScroll:true});
    });
  }
  async function submit(value:string) {
    const result = plotNameEdit(plot.name, value);
    if (result.issue === "unchanged") return finish();
    if (result.issue) return setError(plotNameError(zh, result.issue));
    if (busy) return setError(zh ? "请待加载完成后按回车" : "Press Enter after loading");
    setPending(true);
    const ok = await save(result.name);
    if (ok) finish();
    else {
      setPending(false);
      setError(plotNameError(zh, "failed"));
    }
  }
  return <>
    <input ref={field} data-tree-plot-name={plot.id} data-tree-plot-armed={typing ? undefined : ""}
      type="text" autoComplete="off" spellCheck={false} tabIndex={-1} readOnly={pending}
      aria-label={(zh ? "重命名图" : "Rename plot") + " · " + plot.name}
      aria-invalid={!!error}
      onBlur={close}
      onChange={() => { start(true); setError(""); }}
      onCompositionStart={() => { composing.current = true; start(true); }}
      onCompositionEnd={() => { composing.current = false; }}
      onKeyDown={e => {
        if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) {
          e.stopPropagation();
          return;
        }
        if (!typing && shortcut(e)) return;
        if (typing) e.stopPropagation();
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || (e.key !== "Escape" && e.key !== "Enter")) return;
        e.preventDefault();
        e.stopPropagation();
        if (pending || e.repeat) return;
        if (!typing || e.key === "Escape") finish();
        else void submit(e.currentTarget.value);
      }}
    />
    {error && <div role="alert" className="tree-plot-name-error">{error}</div>}
  </>;
}

function TreePopup({ pos, rows, close, selectionTitle }: { selectionTitle?:string; pos: Position; rows: Action[]; close: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [nested, setNested] = useState<string>();
  const previousGroup = useRef<string | undefined>(undefined);
  const anchor = useRef({x:pos.x, y:pos.y});
  const group = rows.find(r => r.label === nested);
  const visible = nested && group?.submenu ? group.submenu : rows;
  const well = pos.fromWell && pos.target.sample;
  const wellTitle = well ? [well.location?.well, well.display_name ?? well.name, well.id].filter(Boolean).join(" · ") : selectionTitle;
  useLayoutEffect(() => {
    const el = box.current!;
    const exit = () => close();
    const outside = (e: Event) => {
      if (!el.contains(e.target as Node)) exit();
    };
    // A shorter submenu should not jump away from the first menu's position.
    const at = nested ? anchor.current : pos;
    const x = Math.max(6, Math.min(at.x, window.innerWidth - el.offsetWidth - 6));
    const y = Math.max(6, Math.min(at.y, window.innerHeight - el.offsetHeight - 6));
    if (!nested) anchor.current = {x,y};
    el.style.left = x + "px";
    el.style.top = y + "px";
    el.scrollTop = 0;
    const parent = !nested && previousGroup.current
      ? Array.from(el.querySelectorAll<HTMLButtonElement>("[data-submenu]"))
          .find(item => item.dataset.submenu === previousGroup.current)
      : undefined;
    previousGroup.current = nested;
    const first = parent ?? el.querySelector<HTMLButtonElement>("button:enabled:not([data-tree-back])")
      ?? el.querySelector<HTMLButtonElement>("button:enabled");
    first?.focus({ preventScroll: true });
    if (first && first.offsetTop + first.offsetHeight > el.clientHeight)
      el.scrollTop = first.offsetTop + first.offsetHeight - el.clientHeight;
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", exit);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", exit);
    };
  }, [pos, visible.length, nested]);
  return createPortal(
    <div
      className="tree-context"
      ref={box}
      role="menu"
      aria-label={[wellTitle,group?.label].filter(Boolean).join(" · ") || undefined}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        // This portal sits outside the tree. Never let a key in a sample's
        // menu reach the active worksheet, which may belong to another sample.
        if ((e.ctrlKey || e.altKey) && /^Digit[1-6]$/.test(e.code)) {
          e.stopPropagation();
          const kind = gatePlotShortcut(e.nativeEvent);
          if (!kind || e.defaultPrevented) return;
          e.preventDefault();
          if (e.repeat) return;
          const create = nested ? group : rows.find(r => r.group === "create" || r.gateAction === "create");
          const options = create?.submenu ?? visible;
          const item = options.find(r => r.key === "Ctrl+" + (kinds.indexOf(kind) + 1));
          if (!create?.disabled && !item?.disabled && item?.run) {
            close();
            pos.trigger.focus({ preventScroll: true });
            item.run();
          }
          return;
        }
        if (e.key === "Escape" || e.key === "Tab") {
          e.preventDefault();
          e.stopPropagation();
          close();
          pos.trigger.focus();
          return;
        }
        if (e.key === "ArrowLeft" && nested) {
          e.preventDefault();
          e.stopPropagation();
          setNested(undefined);
          return;
        }
        const submenu = (e.target as HTMLElement).closest<HTMLElement>('[data-submenu]')?.dataset.submenu;
        if (e.key === "ArrowRight" && submenu) {
          e.preventDefault();
          e.stopPropagation();
          setNested(submenu);
          return;
        }
        if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
        const buttons = Array.from(box.current!.querySelectorAll<HTMLButtonElement>("button:enabled"));
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        e.preventDefault();
        e.stopPropagation();
        buttons[
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? buttons.length - 1
              : (index + (e.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length
        ]?.focus();
      }}
    >
      {wellTitle && <div className="tree-context-title" title={wellTitle}>{wellTitle}</div>}
      {nested && group && <button key="return" data-tree-back="" data-comp-action={group.compAction && "back"}
        data-scope-action={group.scopeAction && "back"} data-report-action={group.reportAction && "back"} role="menuitem" onClick={() => setNested(undefined)}>
        ‹ {group.label}
      </button>}
      {visible.map((row) => (
        <button
          key={row.label}
          title={row.title}
          aria-description={row.title}
          aria-haspopup={row.submenu ? "menu" : undefined}
          aria-expanded={row.submenu ? false : undefined}
          data-submenu={row.submenu && row.label}
          data-tree-group-menu={row.group}
          data-cytometer-action={row.cytometerAction}
          data-scope-action={row.scopeAction}
          data-report-action={row.reportAction}
          data-comp-action={row.compAction}
          data-plot-action={row.plotAction}
          data-tree-gate={row.gateAction}
          aria-label={row.plotAction ? row.label : undefined}
          className={row.action === "experimentCopy" ? "experiment-copy-trigger" : undefined}
          data-blank-action={row.action}
          data-specimen-action={row.specimenAction}
          role={row.checked === undefined ? "menuitem" : "menuitemcheckbox"}
          aria-checked={row.checked}
          disabled={row.disabled}
          onClick={() => {
            if (row.submenu) {
              setNested(row.label);
              return;
            }
            close();
            pos.trigger.focus({ preventScroll: true });
            row.run?.();
          }}
        >
          {row.label}
          {row.checked==="mixed" ? <span aria-hidden="true">−</span> : row.checked && <Check size={14} aria-hidden="true" />}
          {row.submenu && <span aria-hidden>›</span>}
          {row.key && <kbd>{row.key}</kbd>}
        </button>
      ))}
    </div>,
    document.body,
  );
}

export function TreeDialog({
  title,
  children,
  disabled,
  pending = false,
  actions,
  onSubmit,
  onClose,
  zh,
}: {
  title: string;
  children: React.ReactNode;
  disabled: boolean;
  pending?: boolean;
  actions?: React.ReactNode;
  onSubmit: () => void;
  onClose: () => void;
  zh: boolean;
}) {
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = box.current!;
    d.showModal();
    d.querySelector("input")?.select();
    return () => d.close();
  }, []);
  return createPortal(
    <dialog
      className="tree-command-dialog"
      ref={box}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onClose();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!disabled) onSubmit();
        }}
      >
        <header>
          <strong>{title}</strong>
          <button type="button" disabled={pending} aria-label={zh ? "关闭" : "Close"} onClick={onClose}>
            <X size={14} />
          </button>
        </header>
        <div>{children}</div>
        <footer>
          <button type="button" disabled={pending} onClick={onClose}>
            {zh ? "取消" : "Cancel"}
          </button>
          {actions ?? <button type="submit" disabled={disabled}>
            {title}
          </button>}
        </footer>
      </form>
    </dialog>,
    document.body,
  );
}
