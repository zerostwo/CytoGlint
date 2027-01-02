import {PendingAcquisitions, RawTools, type RawPanel} from "./RawSamples";
import {acquisitionTree} from "./raw-inventory";
import { StudioManagerHeading } from "./StudioPanels";
import {TreeFold, treeArrows} from "./TreeOutline";
import type { WindowAction } from "./plot-windows";
import { startHeatGateDrag, endHeatGateDrag } from "./batch-heat";
import { markFitPlot } from "./batch-fit-plot-drag";
import { ownerKey, workNumbers, type WorkLayout } from "./work-list";
import { specimenNumbers } from "./plate-view";
import { pendingBranches } from "./sample-sequence";
import PlateManager, {locationName} from './PlateManager';
import {hosted} from './library';
import { platePosition, type PlateIndex } from "./sample-commands";
import SampleNavigator from './SampleNavigator';
import {nativeLibraryEntry,nativeLibrarySampleTarget,nativeLibraryEntryText,nativeLibraryEntryReason} from './native-library-entry';
import type {LiveNativeLibraryTarget} from './native-library-types';
import {nativeControlSourceEligible} from './native-source-scope';
import {spectralOutputsInactive} from "./quick-compensation";
import ExperimentOrganization from './ExperimentOrganization';
import {specimenScope} from "./ordinary-tree-links";
import {compensationTargets, controlScope, linkState, type CompensationTree} from "./compensation-tree";
import {sampleIsSpectral,type TreeSelection} from './experiment-hierarchy';
import {matrixPresence,type MatrixTab} from './CompensationView';
import {manualRows} from './auto-recovery';
import {formatAvailableNumber} from './availability';
import NativeReferencePendingStatus from './NativeReferencePendingStatus';
import type { BlankRow, BlankTree } from "./blank-sample";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ChartSpline, Ellipsis, FileInput, FileClock, Link2, Link2Off, CircleDashed,
  FileChartColumn, FileText, Grid2X2, SlidersHorizontal,
  Folder, FolderPlus, TestTube, TestTubes,
  Layers3, Combine,
  Square,
  Eye,
  EyeOff,
  Copy,
  Plus,
  GitMerge,
} from "lucide-react";
import { useI18n } from "./i18n";
import type { Gate, PlotState, Sample, Workspace } from "./types";
import {isLogicalGate} from './types';
import {blankTreeId,useTreeCommands,type SourceSampleMenu} from './TreeCommands';
import {treeExpansion} from './tree-operations';
import {fileScope, type ScopeTools} from './scope-tree';

type LinkCounts = {linked:number; total:number};
const sampleIcon = <TestTube size={14} aria-hidden/>;
const plotBranch = (sample:string, plot:string) => "plot:"+JSON.stringify([sample,plot]);
// Compute eligibility once and roll up counts to each ancestor. A control
// specimen reports its own published links in the enclosing scope.
function compensationCounts(workspace:Workspace) {
  const all = workspace.samples.map(s => s.id);
  const eligible = new Set(compensationTargets(workspace, all));
  const byId = new Map(workspace.samples.map(s => [s.id,s]));
  const nodes = new Map(workspace.experiment_hierarchy?.nodes.map(n => [n.id,n]));
  const scopes = new Map<string,LinkCounts>();
  const counts = new Map<string,LinkCounts>();
  for (const node of nodes.values()) {
    if (node.kind === "group" && !counts.has(node.id)) counts.set(node.id,{total:0,linked:0});
    if (node.control?.kind === "ordinary") {
      const id = node.control.source_id;
      const state = linkState(workspace, controlScope(workspace,id), id);
      scopes.set(id,state);
      counts.set(node.id,state);
    } else if (node.control?.kind === "ordinary_specimen") {
      const scope = specimenScope(workspace,node.id);
      if(scope) counts.set(node.id,{total:scope.ids.length,linked:scope.linked.length});
    } else if (!node.control && node.kind === "specimen") {
      const ids = node.sample_ids.filter(id => eligible.has(id));
      const linked = ids.filter(id => {
        const s = byId.get(id);
        return s?.compensation_source_id || s?.ordinary_source;
      }).length;
      const seen = new Set<string>();
      for (let n = nodes.get(node.id); n && !seen.has(n.id); n = n.parent_id ? nodes.get(n.parent_id) : undefined) {
        seen.add(n.id);
        const tally = counts.get(n.id) ?? {total:0,linked:0};
        tally.total += ids.length;
        tally.linked += linked;
        counts.set(n.id,tally);
      }
    }
  }
  if (!workspace.explicit_experiment_hierarchy) {
    for (const s of workspace.samples)
      if (s.compensation_control && !scopes.has(s.id))
        scopes.set(s.id,linkState(workspace,controlScope(workspace,s.id),s.id));
  }
  return {byId,scopes,counts,eligible,root:linkState(workspace,all)};
}

function linkBadge(counts:LinkCounts, zh:boolean) {
  const {linked,total} = counts;
  const status = !linked ? "none" : linked === total ? "all" : "partial";
  const Icon = status === "all" ? Link2 : status === "partial" ? CircleDashed : Link2Off;
  const captions = zh
    ? {all:"补偿全部链接",partial:"补偿部分链接",none:"补偿未链接"}
    : {all:"All compensation linked",partial:"Compensation partially linked",none:"Compensation unlinked"};
  const label = total ? captions[status] + " · " + linked + "/" + total
    : zh ? "无可链接样本" : "No eligible samples";
  const icon = <span data-comp-status={status} role="img" aria-label={label} title={label}>
    <Icon size={13} aria-hidden="true" />
  </span>;
  return {label, icon};
}

// Pending rows remain separate from loaded samples. In particular, they never
// enter multi-select, batch reports, sample statistics or template targets.
const pendingKey = (parent:string | null, name:string | null) => "planned:" + JSON.stringify([parent, name]);


export default function ExperimentTree({
  workspace, previewGates, plateControl, workLayout, studio = false,
  source, raw,
  additions, fits=[],onFit,fitLabel,fitView,views,
  busy: workspaceBusy,
  onSample: selectSample,
  onDeletePlot,onDeletePlots,onTemplate,onReplaceAnalysis,sampleBundles,onRenameSample,
  onPlot,
  onReveal,
  onBatchGates,onBatchQc,onEventFiles,onImages,onAutoSetup,onAbsolute,onImport,onInfo,onApplyAliases,onKeywords,onMerge,onMergeInfo,mergedIds,templateSession,plans,plateInfo,blank,specimenTemplates,compensationTree,
  onGateAction,gateTools,
  onCreate,
  onReport,onBatchReport,reportTools,scopeTools,
  onGate,
  onFromGate,
  onLogicalGate,
  onModel,
  onSpecimen,
  onNativeControlSources,
  onNativeAddToLibrary,
  onNativeReferences,
  onOrdinarySpecimen,
  onOrdinarySetup, onAggregate, onControlPlan, onReviewPlan, controlPlanIds,
  onOrdinaryDonor,
  onRun,
  error,
}: {
  studio?: boolean;
  plateControl?:import("./view-scale").PlateControl;
  onDeletePlot?:(plot:PlotState)=>void;
  onDeletePlots?:(sample:Sample)=>void;
  sampleBundles?:import("./sample-bundle").SampleBundleTools;
  onReplaceAnalysis?: (source: string, targets: string[]) => void;
  onTemplate?:(action:import("./template-file").TemplateAction)=>void;
  views?:React.ReactNode;
  fits?:import('./fit-record').FitRecord[];
  onFit?:(id:string)=>void;
  fitLabel?:(sample:string,plot:string)=>string|undefined;
  fitView?:(sample:string,plot:string)=>import("./fit-views").FitView|undefined;
  source?: (analysis: React.ReactNode, onActiveMenu?: SourceSampleMenu, views?:React.ReactNode) => React.ReactNode;
  raw?:RawPanel;
  additions?: React.ReactNode;
  onAggregate?:(id:string, view?:"spillover"|"inverse")=>void;
  onOrdinarySetup?:(nodeId:string)=>void;
  onControlPlan?:(parentId:string|null)=>void;
  onReviewPlan?:(nodeId:string,setup?:boolean)=>void;
  controlPlanIds?:string[];
  onOrdinaryDonor?:(sampleId:string)=>void;
  onOrdinarySpecimen?:(nodeId:string,sourceId:string)=>void;
  onSpecimen?:(id:string)=>void;
  onNativeControlSources?:(sampleId:string)=>void;
  onNativeAddToLibrary?:(target:LiveNativeLibraryTarget)=>void;
  onNativeReferences?:(target:LiveNativeLibraryTarget)=>void;
  onModel:(sample:Sample,kind:'compensation'|'spectral',tab?:MatrixTab)=>void;
  onRun:(action:()=>Promise<Workspace | void>)=>Promise<boolean>;
  error:string;
  workspace: Workspace;
  previewGates?: ReadonlyMap<string, Gate>;
  busy: boolean;
  onSample: (id: string) => void;
  onRenameSample: (sample: Sample) => void;
  onPlot: (plot: PlotState, owner?: string) => Promise<boolean>;
  onReveal?: (action: WindowAction)=>void;
  onImages?:(scope:import("./export-plots").PlotExportScope)=>void;
  onEventFiles?:(scope:import("./event-export").ExportScope)=>void;
  onAutoSetup?:(id:string)=>void;
  onAbsolute?:(id:string)=>void;
  onImport?:(target:import("./ImportFcs").ImportFcsTarget)=>void;
  onApplyAliases?:(value:import('./channel-aliases').ChannelAliases)=>void;
  onInfo?:(sampleIds:string[],tab?:"aliases" | "notes" | "instrument" | import("./cytometer-record").InstrumentPage)=>void;
  onKeywords?:(sampleIds:string[])=>void;
  templateSession?:object;
  plans?:import("./plate-plans").PlatePlans;
  plateInfo?: PlateIndex;
  blank?:BlankTree;
  workLayout?:WorkLayout;
  specimenTemplates?:import("./specimen-template").SpecimenTree;
  compensationTree?:CompensationTree;
  reportTools?:import('./ReportTools').ReportTools;
  scopeTools?:ScopeTools;
  onMerge?:(ids:string[])=>void;
  onMergeInfo?:(ids:string[])=>void;
  mergedIds?:ReadonlySet<string>;
  onBatchGates?: (scope:import("./gate-archive-scope").GateArchiveScope)=>void;
  onBatchQc?: (sampleIds:string[])=>void;
  gateTools?: import('./TreeCommands').TreeGateTools;
  onGateAction?: (gate:Gate, action:import('./TreeCommands').GateTreeAction)=>void;
  onCreate: (id: string, gate?:Gate, kind?:import('./gate-transfer').GatePlotKind, sourcePlotId?: string) => void;
  onReport?:()=>void;
  onBatchReport?:(request:import('./BatchReports').BatchRequest)=>void;
  onGate: (sample: Sample, gate: Gate) => void;
  onFromGate: (sample: Sample, gate: Gate) => void;
  onLogicalGate: (sample:Sample,gate?:Gate) => void;
}) {
  const { t,diagnostic,locale } = useI18n();
  const busy=workspaceBusy || !!raw?.disabled;
  const libraryText=nativeLibraryEntryText(locale);
  const addEntry=(target:LiveNativeLibraryTarget|null,name:string)=>{const entry=target&&nativeLibraryEntry(workspace,target);return onNativeAddToLibrary&&entry?.visible?<button data-native-library-entry={target!.sample_id?`sample:${target!.sample_id}`:`specimen:${target!.specimen_id}`} disabled={busy||!entry.enabled} title={entry.reason?diagnostic(nativeLibraryEntryReason(entry.reason,locale)):undefined} aria-label={libraryText.named(name)} onClick={()=>{if(target&&nativeLibraryEntry(workspace,target)?.enabled)onNativeAddToLibrary(target);}}>{libraryText.tree}</button>:null;};
  const [nativeMenu,setNativeMenu]=useState<{target:LiveNativeLibraryTarget;name:string;x:number;y:number}|null>(null);
  const menuRef=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const menu=menuRef.current;
    if(!nativeMenu||!menu)return;
    const place=()=>{
      menu.style.left=Math.max(6,Math.min(nativeMenu.x,innerWidth-menu.offsetWidth-6))+"px";
      menu.style.top=Math.max(6,Math.min(nativeMenu.y,innerHeight-menu.offsetHeight-6))+"px";
    };
    place();
    menu.querySelector<HTMLButtonElement>('button')?.focus({preventScroll:true});
    window.addEventListener('resize',place);
    const outside=(event:MouseEvent)=>{if(!menuRef.current?.contains(event.target as Node))setNativeMenu(null);};
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();setNativeMenu(null);}};
    document.addEventListener('mousedown',outside);document.addEventListener('keydown',escape);
    return()=>{window.removeEventListener('resize',place);document.removeEventListener('mousedown',outside);document.removeEventListener('keydown',escape);};
  },[nativeMenu]);
  const nativeContext=(event:React.MouseEvent|React.KeyboardEvent,target:LiveNativeLibraryTarget|null,name:string)=>{
    if(!onNativeAddToLibrary||!target||!nativeLibraryEntry(workspace,target)?.visible)return;
    if('key' in event&&event.key!=='ContextMenu'&&!(event.shiftKey&&event.key==='F10'))return;
    event.preventDefault();event.stopPropagation();const bounds=event.currentTarget.getBoundingClientRect();
    setNativeMenu({target:{...target},name,x:'clientX' in event?event.clientX:bounds.left,y:'clientY' in event?event.clientY:bounds.bottom});
  };
  const [selection, setSelection] = useState<TreeSelection & {report?:boolean;analysis?:boolean}>({kind:'root'});
  const [organizing,setOrganizing]=useState(false);
  const hierarchy=workspace.experiment_hierarchy;
  const largeTree=workspace.samples.length>=5;
  const [expanded,setExpanded]=useState<Record<string,boolean>>(()=>{
    const initial:Record<string,boolean>={};
    // For large imports, show the active path and keep sibling specimens
    // within reach. Never re-fold a branch the user subsequently opened.
    if (studio && raw && workspace.active_id && largeTree) {
      for (const node of hierarchy?.nodes ?? []) {
        if (node.kind==="specimen" && node.sample_ids.length && !node.sample_ids.includes(workspace.active_id))
          initial["node:"+node.id]=false;
      }
    }
    return initial;
  });
  const pending = useMemo(() => pendingBranches(blank?.rows ?? [], hierarchy), [blank?.rows, hierarchy]);
  const expand=(target:TreeSelection,ids:string[],open:boolean)=>{
    const patch=treeExpansion(workspace,target,ids,open);
    if(open)patch.file=true;
    for(const id of ids) {
      patch["analysis:"+id]=open;
      for (const plot of sampleById.get(id)?.plots ?? []) patch[plotBranch(id,plot.id)]=open;
    }
    for (const [parent, groups] of pending.virtual) {
      if (target.kind === "root" || (parent && ("node:" + parent) in patch))
        for (const name of groups.keys()) patch[pendingKey(parent, name)] = open;
    }
    // A move may put the selection under a previously closed parent.
    if(open&&target.kind==='node'){
      const nodes=workspace.experiment_hierarchy?.nodes;
      let parent=nodes?.find(n=>n.id===target.id)?.parent_id;
      while(parent&&!patch['node:'+parent]){
        patch['node:'+parent]=true;
        parent=nodes?.find(n=>n.id===parent)?.parent_id;
      }
    }
    setExpanded(current=>({...current,...patch}));
  };
  const toggle=(event:React.MouseEvent,key:string,initial=true)=>{
    if(event.defaultPrevented)return;
    event.preventDefault();
    setExpanded(current=>({...current,[key]:!(current[key]??initial)}));
  };
  const [filter,search]=useState("");
  const inventory=raw?.inventory;
  const onSample=(id:string)=>{
    // Raw navigation also advances the clean baseline and the source URL.
    const record=inventory?.rows.find(row=>row.sampleId===id);
    if(raw && record){
      if(!busy && id!==workspace.active_id)raw.open(record.tube);
    }else selectSample(id);
  };
  useEffect(()=>search(""),[inventory?.file.id,inventory?.file.digest]);
  const acquisitions=useMemo(()=>inventory && acquisitionTree(inventory,workspace,filter),[inventory,workspace,filter]);
  const sampleById=useMemo(()=>new Map(workspace.samples.map(s=>[s.id,s])),[workspace.samples]);
  const unassigned=useMemo(()=>{
    if(!hierarchy)return workspace.samples;
    const assigned=new Set(hierarchy.nodes.flatMap(n=>n.sample_ids));
    return workspace.samples.filter(s=>!assigned.has(s.id));
  },[hierarchy,workspace.samples]);
  const treeRef=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(!hosted)return;
    const activeId=workspace.active_id;
    if(inventory && activeId)setSelection(previous=>
      previous.kind==="sample" && previous.id!==activeId ? {kind:"sample",id:activeId} : previous);
    const row=treeRef.current?.querySelector<HTMLElement>('.active-sample>summary');
    const path:Record<string,boolean>=row?{file:true}:{};
    for(let node=row?.parentElement?.parentElement;node&&node!==treeRef.current;node=node.parentElement){
      if(node.dataset.treeGroup)path['node:'+node.dataset.treeGroup]=true;
    }
    // The file and specimen folders default to open. Most sample switches
    // need only scroll, without rendering a second copy of the entire tree.
    if(row)setExpanded(current=>Object.keys(path).some(key=>current[key]===false)
      ? {...current,...path} : current);
    const frame=requestAnimationFrame(()=>row?.scrollIntoView({block:'nearest'}));
    return()=>cancelAnimationFrame(frame);
  },[workspace.active_id]);
  useEffect(()=>{
    if((selection.kind==='node'&&!hierarchy?.nodes.some(n=>n.id===selection.id))||(selection.kind==='sample'&&!workspace.samples.some(s=>s.id===selection.id))){setSelection({kind:'root'});setOrganizing(false);}
  },[hierarchy,workspace.samples,selection]);
  useEffect(() => {
    if (selection.kind === "other" && selection.id.startsWith("tree-blank:") &&
        !blank?.rows.some(row => blankTreeId(row.id) === selection.id)) setSelection({kind:"root"});
  }, [blank?.rows, selection]);
  const selected=(kind:TreeSelection['kind'],id?:string)=>!(selection.report && kind!=='sample')&&selection.kind===kind&&(!('id' in selection)||selection.id===id);
  const choose=(next:TreeSelection & {analysis?:boolean;report?:boolean})=>{setSelection(next);};
  // During a compensation preview the editing tools are temporarily absent.
  // Keep the same numbers on the tree, plate and sample search.
  const layout = workLayout ?? blank?.layout;
  const numberLabels = useMemo(() => workNumbers(specimenNumbers(hierarchy?.nodes ?? []), layout), [hierarchy, layout]);
  const commands=useTreeCommands({workspace,numberLabels,fitLabel,enabled:!source,blank:source ? undefined : blank,busy,selection,choose,organize:()=>setOrganizing(true),
    specimenTemplates:source ? undefined : specimenTemplates,
    compensationTree:source ? undefined : compensationTree,
    reportTools:source ? undefined : reportTools, onReplaceAnalysis,
    scopeTools:source ? undefined : scopeTools,
    onOrdinarySetup, onAggregate, onControlPlan, onReviewPlan, controlPlanIds, expand,onReveal,onBatchGates,onBatchQc,onEventFiles,onImages,onAutoSetup,onAbsolute,onImport,onInfo,onApplyAliases,onKeywords,onMerge,onMergeInfo,mergedIds,onGateAction,gateTools,onDeletePlot,onDeletePlots,onTemplate,sampleBundles,onReport,onBatchReport,onRun,onSample,onRenameSample,onPlot,onCreate,onGate,onLogicalGate,onModel});
  const clickTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  useEffect(() => () => clearTimeout(clickTimer.current), [workspace.active_id,busy]);
  useEffect(()=>{if(commands.manyLeaves)clearTimeout(clickTimer.current)},[commands.manyLeaves]);
  const gateRow = (s: Sample, g: Gate, reading = previewGates?.get(g.id) ?? g) => (
    <button
      className={`experiment-gate ${selected('other',g.id) ? "tree-selected" : ""}`}
      key={g.id}
      {...commands.props({kind:"other",id:g.id,sample:s,gate:g})}
      data-sample-id={s.id} data-gate-id={g.id}
      aria-haspopup={gateTools ? "menu" : undefined}
      aria-keyshortcuts={gateTools ? "Control+C Meta+C Shift+F10 F2" : undefined}
      onContextMenuCapture={()=>clearTimeout(clickTimer.current)}
      draggable={(hosted || (!!reportTools && !source)) && !busy && g.available!==false}
      onDragStart={event=>{
        clearTimeout(clickTimer.current);
        event.stopPropagation();
        event.dataTransfer.effectAllowed="copy";
        startHeatGateDrag(event.dataTransfer,s.id,g);
      }}
      onDragEnd={endHeatGateDrag}
      disabled={busy}
      title={g.owner_plot_id?(locale==='zh-CN'?'双击打开所在图':'Double-click to open the containing plot'):t(isLogicalGate(g)?"logic.openEdit":"plots.gateDoubleClick")}
      onClick={event => {
        clearTimeout(clickTimer.current);
        if(commands.leafClick(event,{sample:s,gate:g}))return;
        if(!event.detail)onGate(s,g);
        else if(!g.owner_plot_id||s.id===workspace.active_id)clickTimer.current = setTimeout(() => onGate(s, g), 220);
      }}
      {...commands.leafProps({sample:s,gate:g})}
      onDoubleClick={event => {
        clearTimeout(clickTimer.current);
        if(event.ctrlKey||event.metaKey||event.shiftKey)return;
        if(isLogicalGate(g))onLogicalGate(s,g);
        else if(g.owner_plot_id)void commands.openOwner(s,g);
        else onFromGate(s, g);
      }}
    >
      {isLogicalGate(g)?<GitMerge size={11}/>:<Square size={11} />}
      <span>{g.name || g.id}</span>
      <small>{formatAvailableNumber(reading.percent_parent,reading.available,1,'%')}</small>
    </button>
  );
  const showLinks = !!compensationTree && !source;
  const links = useMemo(() => showLinks ? compensationCounts(workspace) : undefined, [showLinks, workspace]);
  const zh = locale === "zh-CN";
  const matrixLabel = (s:Sample) => {
    const presence = matrixPresence(s);
    const description = presence === "filled" ? (zh ? "已有补偿矩阵" : "Matrix present")
      : presence === "empty" ? (zh ? "尚未应用补偿矩阵" : "No matrix applied")
      : presence === "legacy" ? (zh ? "未保存原矩阵" : "Original matrix unavailable") : undefined;
    return {"data-matrix-state": presence, "aria-description": description, title: description};
  };
  const matrixHandle = (s:Sample, control?:string) => {
    if (!links) return null;
    const counts = links.scopes.get(s.id) ?? (links.eligible.has(s.id)
      ? {total:1, linked:s.compensation_source_id || s.ordinary_source ? 1 : 0} : undefined);
    if (!counts) return null;
    const label = (zh ? "选择补偿" : "Select compensation") + " · " + (s.display_name ?? s.name);
    const badge = linkBadge(counts,zh);
    return <button type="button" className="tree-comp-handle"
      disabled={busy} aria-label={label} aria-description={badge.label}
      aria-keyshortcuts="Control+C Meta+C Control+V Meta+V Shift+F10"
      data-tree-compensation={control ? undefined : s.id}
      data-tree-compensation-control={control}
      title={label + (zh ? " · 右键操作，双击打开" : " · Right-click for actions, double-click to open")}
      {...commands.matrixProps(s,control)}
      onDoubleClick={() => onModel(s,"compensation")}>
      {badge.icon}
    </button>;
  };
  const nativeActions = (s:Sample) => {
    const target = nativeLibrarySampleTarget(workspace,s.id);
    if (!onNativeAddToLibrary || !target || !nativeLibraryEntry(workspace,target)?.visible) return {};
    return {
      onContextMenu: (e:React.MouseEvent) => nativeContext(e,target,s.name),
      onKeyDown: (e:React.KeyboardEvent<HTMLElement>) => {
        nativeContext(e,target,s.name);
        if (!e.defaultPrevented) commands.keyboard(e,{kind:"sample",id:s.id,compensation:true});
      },
    };
  };
  const scopeRow = (key:string, name:string) => {
    if (source || !scopeTools) return null;
    const file=key===fileScope, ready=commands.scopeReady(key);
    const caption=file ? (zh?"文件报告":"File report") : (zh?"标本报告":"Specimen report");
    const saved=scopeTools.has(key);
    const status=!ready ? (zh?"无数据":"No data") : saved ? (zh?"手动":"Manual") : (zh?"自动":"Automatic");
    const title=!ready ? status : file ? (zh?"双击打开文件报告":"Double-click to open the file report")
      : (zh?"双击打开，拖到标本、组或实验套用标本报告模板":"Double-click to open. Drag to a specimen, group or experiment to apply a specimen report template");
    return <button type="button" disabled={busy || !ready} data-tree-scope={key} data-scope-saved={saved}
      aria-label={[caption,name,status].join(" · ")} title={title}
      {...commands.reportProps(key,true)}>
      <FileText size={13} aria-hidden/>
      {zh?"报告":"Report"}
      {(saved || !ready) && <small>{status}</small>}
    </button>;
  };
  const reportRow = (s:Sample) => {
    if (source && onReport) return <button type="button" disabled={busy} data-tree-report={s.id}
      aria-label={[zh?"样本报告":"Sample report",s.name].join(" · ")} onClick={onReport}>
      <FileText size={13} aria-hidden/>{zh?"报告":"Report"}
    </button>;
    if (!reportTools) return null;
    const saved = reportTools.has(s.id);
    const name = s.display_name || s.name;
    const status = saved ? (zh ? "自定义" : "Custom") : (zh ? "自动" : "Automatic");
    return <button type="button" disabled={busy} data-tree-report={s.id} data-report-saved={saved}
      aria-label={[zh ? "样本报告" : "Sample report", name, status].join(" · ")}
      title={zh ? "双击打开报告，拖到样本、标本、组或实验套用模板" :
        "Double-click to open. Drag to a sample, specimen, group or experiment to apply this report template"}
      {...commands.reportProps(s.id)}>
      <FileText size={12} aria-hidden/>
      {zh ? "报告" : "Report"}
      {saved && <small>{status}</small>}
    </button>;
  };
  const sampleAnalysis=(s:Sample)=>{
    const analysisOpen=expanded['analysis:'+s.id]??!studio;
    const logical = analysisOpen ? s.gates.filter(isLogicalGate) : [];
    const logicalKey = 'logical:'+s.id;
    const logicalProps = commands.props({kind:"other",id:logicalKey,sample:s,logical:true});
    const addLogical = t('logic.createFor',{name:s.name});
    return <div className="tree-children sample-children">
                  <div className="sample-processing" data-advanced={!s.ordinary_control && !s.ordinary_source &&
                    !s.compensation_control && !s.compensation_source_id && !spectralOutputsInactive(s.compensation_state) || undefined}>
                    {s.ordinary_control?t('ordinarySpecimen.controlRole'):s.ordinary_source?t('ordinarySpecimen.recipientRole'):spectralOutputsInactive(s.compensation_state)?t("signal.rawWithInactiveSpectral"):s.compensation_control
                      ? t("plots.control")
                      : s.compensation_source_id
                        ? t("plots.linked")
                        : s.compensated
                          ? t("app.compensated")
                          : t("app.raw")}
                  </div>
                  {hierarchy?.nodes.some(n=>n.control?.kind==='spectral'&&n.sample_ids.includes(s.id))&&<div className="sample-processing">{t('organization.declared')}</div>}
                  {s.spectral_control&&(()=>{const configuration=workspace.spectral_specimens?.find(item=>item.id===s.spectral_control?.specimen_id);const owned=configuration?.config.members.find(member=>member.sample_id===s.id)?.own_sources??[];return <><div className="sample-processing">{t('specimen.memberBadge',{name:configuration?.config.name??s.spectral_control.specimen_id})}</div><div className="sample-processing">{owned.length?t('organization.owner',{sources:owned.join(', ')}):t('organization.recipient')}</div><NativeReferencePendingStatus control={s.spectral_control} className="sample-processing"/></>;})()}
                  {s.ordinary_control&&<div className="sample-processing">{t('ordinarySpecimen.owned',{parameters:s.ordinary_control.owned_parameters.join(', ')})}{s.ordinary_control.error&&<span role="alert"> · {diagnostic(s.ordinary_control.error)}</span>}</div>}
                  {onInfo && <button type="button" disabled={busy}
                    data-tree-cytometer={s.id} aria-label={(zh?"采集设置":"Cytometer settings")+" · "+(s.display_name||s.name)}
                    title={zh?"双击查看采集信息，右键管理通道别名":"Double-click to inspect acquisition, right-click for channel aliases"}
                    {...commands.cytometerProps(s)}>
                    <SlidersHorizontal size={12} aria-hidden/>{zh?"采集设置":"Cytometer settings"}
                  </button>}
                  <div className="experiment-models">
                    {addEntry(nativeLibrarySampleTarget(workspace,s.id),s.name)}
                    {s.ordinary_control&&onOrdinaryDonor&&<button disabled={busy} aria-label={t('ordinarySpecimen.editDonorNamed',{name:s.name})} onClick={()=>onOrdinaryDonor(s.id)}>{t('ordinarySpecimen.editDonor')}</button>}
                    <button data-advanced={!sampleIsSpectral(s)||undefined} disabled={busy||s.fcs_only_unmixed===true} title={s.fcs_only_unmixed?t('fcsImport.unmixedHelp'):undefined} aria-label={t('tree.openModel',{model:t('tree.reference'),name:s.name})} onContextMenu={event=>nativeContext(event,nativeLibrarySampleTarget(workspace,s.id),s.name)} onKeyDown={event=>nativeContext(event,nativeLibrarySampleTarget(workspace,s.id),s.name)} onClick={()=>{choose({kind:'sample',id:s.id});const target=nativeLibrarySampleTarget(workspace,s.id);if(onNativeReferences&&target?.specimen_id)onNativeReferences(target);else onModel(s,'spectral');}}><ChartSpline size={13} aria-hidden/>{t('tree.reference')}</button>
                    {links && (links.eligible.has(s.id) || links.scopes.has(s.id))
                      ? <div className="tree-matrix">
                          {matrixHandle(s)}
                          <button type="button" disabled={busy}
                            aria-label={t('tree.openModel',{model:t('tree.compensation'),name:s.name})}
                            {...commands.matrixProps(s)}
                            {...matrixLabel(s)}
                            {...nativeActions(s)}
                            onClick={()=>{choose({kind:'sample',id:s.id});onModel(s,'compensation');}}>
                            <Grid2X2 size={13} aria-hidden/>{t("tree.compensation")}
                          </button>
                        </div>
                      : <button disabled={busy} aria-label={t('tree.openModel',{model:t(sampleIsSpectral(s)?'tree.residual':'tree.compensation'),name:s.name})}
                          onContextMenu={event=>nativeContext(event,nativeLibrarySampleTarget(workspace,s.id),s.name)}
                          onKeyDown={event=>nativeContext(event,nativeLibrarySampleTarget(workspace,s.id),s.name)}
                          onClick={()=>{choose({kind:'sample',id:s.id});onModel(s,'compensation');}}>
                          <Grid2X2 size={13} aria-hidden/>{t(sampleIsSpectral(s)?'tree.residual':'tree.compensation')}
                        </button>}
                    {onNativeControlSources&&workspace.spectral_specimens?.some(specimen=>specimen.id===s.spectral_control?.specimen_id&&nativeControlSourceEligible(specimen.config,s))&&<button disabled={busy} aria-label={t('nativeSources.controlEntry',{sample:s.name})} onClick={()=>onNativeControlSources(s.id)}>{t('nativeSources.controlButton')}</button>}
                  </div>
                  {reportRow(s)}
                  <details className="analysis-branch" open={analysisOpen}>
                  <summary className="analysis-node" data-tree-analysis={s.id}
                    aria-label={t("plots.analysis")+" · "+s.name}
                    aria-haspopup={!source || commands.sourceMenu ? "menu" : undefined}
                    onClick={event=>toggle(event,"analysis:"+s.id,!studio)}
                    onFocus={event=>{
                      if (!source && event.currentTarget===event.target)
                        choose({kind:"sample",id:s.id,analysis:true});
                    }}
                    {...commands.props({kind:"sample",id:s.id,sample:s,analysis:true})} {...commands.dragProps(s,true)}>
                    <TreeFold open={analysisOpen}/><Layers3 size={13} />
                    <span>{t("plots.analysis")}</span>
                    <button
                      className="icon-button"
                      disabled={busy}
                      title={t("plots.createForSample", { name: s.name })}
                      aria-label={t("plots.createForSample", { name: s.name })}
                      onClick={event => {event.stopPropagation();event.preventDefault();onCreate(s.id);}}
                    >
                      <Plus size={12} />
                    </button>
                  </summary>
                  {analysisOpen && <div className="tree-children">
                  {s.plots?.map((plot) => {
                    const gates = s.gates?.filter(g => g.owner_plot_id === plot.id);
                    const key = plotBranch(s.id,plot.id);
                    const showGates = expanded[key] ?? true;
                    return <div className="experiment-plot-node" key={plot.id}>
                      {!!gates?.length && <button type="button" className="tree-plot-fold"
                        aria-expanded={showGates}
                        aria-label={(showGates ? (zh?"收起门":"Collapse gates") : (zh?"展开门":"Expand gates"))+" · "+plot.name}
                        onClick={event=>toggle(event,key)}>
                        <TreeFold open={showGates}/>
                      </button>}
                      <button
                        disabled={busy}
                        title={
                          plot.visible ? t("plots.activate") : t("plots.reopen")
                        }
                        {...commands.props({kind:"other",id:plot.id,sample:s,plot})}
                        data-plot-id={plot.id} data-sample-id={s.id}
                        data-tree-plot-copied={commands.copiedPlot === plot || undefined}
                        aria-description={commands.copiedPlot === plot
                          ? (locale === "zh-CN" ? "已复制图模板" : "Copied plot template") : undefined}
                        draggable={!!reportTools && !source && !busy && plot.visible && plot.kind!=="spectrum"}
                        {...commands.plotDrag(s,plot)}
                        className={`experiment-plot ${workspace.active_plot_id === plot.id ? "active" : ""}`}
                        {...commands.leafProps({sample:s,plot})}
                        onDragStartCapture={event=>markFitPlot(event.dataTransfer,fitView?.(s.id,plot.id))}
                        onClick={event => {
                          clearTimeout(clickTimer.current);
                          if(!commands.leafClick(event,{sample:s,plot}))commands.selectPlot(s,plot);
                        }}
                      >
                        {plot.visible ? (
                          <Eye size={12} />
                        ) : (
                          <EyeOff size={12} />
                        )}
                        <span>{plot.name}</span>
                        {commands.copiedPlot === plot && <Copy size={12} aria-hidden="true" />}
                        <small>{fitLabel?.(s.id,plot.id)??t(`plots.kind.${plot.kind}`)}</small>
                      </button>
                      {commands.plotEditor(s,plot)}
                      {!!gates?.length && showGates &&
                        <div className="tree-children">{gates.map(g=>gateRow(s,g))}</div>}
                    </div>;
                  })}
                  {fits.some(r=>r.input.sample_id===s.id)&&<details className="legacy-gates fit-nodes" open={expanded['fits:'+s.id]??true}>
                    <summary onClick={event=>toggle(event,'fits:'+s.id)}>
                      <TreeFold open={expanded['fits:'+s.id]??true}/>{locale==="zh-CN"?"拟合结果":"Fit results"}
                    </summary>
                    <div className="tree-children">
                    {fits.filter(r=>r.input.sample_id===s.id).map(r=><button key={r.id} disabled={busy}
                      draggable={!busy} onDragStart={e=>{
                        e.stopPropagation();
                        e.dataTransfer.setData("application/x-flow-fit",JSON.stringify([s.id,r.id,r.linkId??null]));
                        e.dataTransfer.effectAllowed="copy";
                      }}
                      data-issue={r.status!=="ok"} title={[r.name,r.channel,r.population].join(" · ")} onClick={()=>onFit?.(r.id)}>
                      <ChartSpline size={13}/>{r.name} · {r.channel}{r.status==="ok"?"":" ⚠"}</button>)}
                    </div>
                  </details>}
                  {logical.length ? <details className="legacy-gates logical-gates" open={expanded[logicalKey]??true}>
                    <summary {...logicalProps}
                      data-logical-group={s.id} aria-haspopup="menu"
                      onClick={event=>toggle(event,logicalKey)}>
                      <TreeFold open={expanded[logicalKey]??true}/><Combine size={14}/>{t('logic.folder')}
                      <button className="icon-button" disabled={busy} aria-label={addLogical}
                        onClick={event=>{event.preventDefault();onLogicalGate(s);}}><Plus size={12}/></button>
                    </summary>
                    <div className="tree-children">{logical.map(g=>gateRow(s,g))}</div>
                  </details> : <button type="button" {...logicalProps} className="tree-create-logic"
                      data-logical-group={s.id} disabled={busy||!s.gates.length}
                      title={addLogical} aria-label={addLogical} onClick={()=>onLogicalGate(s)}>
                    <Combine size={14}/>{t('logic.folder')}<Plus size={12}/>
                  </button>}
                  {s.gates?.some((g) => !g.owner_plot_id&&!isLogicalGate(g)) && (
                    <details className="legacy-gates" open={expanded['legacy:'+s.id]??true}>
                      <summary onClick={event=>toggle(event,'legacy:'+s.id)}>
                        <TreeFold open={expanded['legacy:'+s.id]??true}/>{t("plots.legacyGates")}
                      </summary>
                      <div className="tree-children">{s.gates
                        .filter((g) => !g.owner_plot_id&&!isLogicalGate(g))
                        .map((g) => gateRow(s, g))}</div>
                    </details>
                  )}
                  </div>}
                  </details>
    </div>;
  };
  const sampleRow=(s:Sample)=>{
    const record=acquisitions?.samples.get(s.id);
    if(acquisitions && !record)return null;
    const name=record?.name ?? s.name;
    // Activation (including raw acquisition loading) never changes disclosure.
    const open=expanded['sample:'+s.id]??false;
    const position = platePosition(s.location,plateInfo);
    const location = (hosted || position) && s.location
      ? (record?.sd ? s.location.well : position?.short ?? locationName(s)) : undefined;
    const manual = manualRows(s);
    const drag=commands.dragProps(s);
    const title = [record?.sd && "SD "+record.sd, position?.full ?? (s.location && locationName(s)), name,
      s.events.toLocaleString(locale)+(zh?" 事件":" events"),manual.length ? (zh?"手动补偿 ":"Manual compensation ")+manual.join(", ") : ""].filter(Boolean).join(" · ");
    return (
                <details
                  key={s.id}
                  open={open}
                  className={`experiment-sample ${workspace.active_id === s.id ? "active-sample" : ""}`}
                >
                  <summary
                    data-tree-sample={s.id} data-sd={record?.sd}
                    aria-label={title}
                    aria-current={s.id === workspace.active_id || undefined}
                    {...commands.props({kind:'sample',id:s.id,sample:s})}
                    {...drag}
                    title={[title,drag.title].filter(Boolean).join(" · ")}
                    onClick={event=>{
                      event.preventDefault();
                      if(busy)return;
                      commands.sampleClick(event,s);
                      if(!event.ctrlKey && !event.metaKey && !event.shiftKey &&
                         s.id!==workspace.active_id && event.detail<2)onSample(s.id);
                    }}
                    onKeyDown={event=>{
                      if(event.target!==event.currentTarget || commands.keyboard(event,{kind:'sample',id:s.id,sample:s}))return;
                      if(event.key==='Enter'){event.preventDefault();if(!busy)onSample(s.id);}
                    }}
                    className={selected('sample',s.id)||commands.markedIds.includes(s.id)?'tree-selected':''}
                  >
                    <button type="button" className="sample-expander" aria-label={t(open?'plots.collapseSample':'plots.expandSample',{sample:name})} aria-expanded={open} onClick={event=>{event.stopPropagation();toggle(event,'sample:'+s.id,false);}}><TreeFold open={open}/></button>
                    {mergedIds?.has(s.id)
                      ? <GitMerge size={13} role="img" aria-label={locale==="zh-CN"?"合并样本":"Merged sample"} data-merged-sample={s.id} />
                      : sampleIcon}
                    <span data-manual-compensation={manual.length>0||undefined} title={title}>{name}</span>
                    {(location || record?.sd) && <span className="tree-location">{location || "SD "+record?.sd}</span>}
                  </summary>
                  {/* Keep sample rows for keyboard navigation and range selection.
                      Only small standalone trees pre-render their local controls. */}
                  {(open || (!studio && !inventory && !largeTree)) && sampleAnalysis(s)}
                </details>
    );
  };
  const blankRow = (row: BlankRow) => {
    const id = blankTreeId(row.id);
    const target = { kind: "other" as const, id, blank: row };
    const selectBlank = () => choose({kind:"other", id});
    const isSelected = selected("other", id);
    const hint = zh ? "双击导入 FCS" : "Double-click to import FCS";
    const badge = row.template ? (zh ? "模板" : "Template") : (zh ? "空" : "Blank");
    const position = platePosition(row.location,plateInfo);
    const well = position?.full ?? (row.location && (row.location.plate + " · " + row.location.well));
    const controls = commands.props(target);
    return (
      <div className={"tree-blank-row" + (isSelected ? " tree-selected" : "")} key={id}>
        <button type="button" disabled={busy} data-tree-blank={row.id}
          aria-pressed={isSelected} title={[row.name, well, badge, hint].filter(Boolean).join(" · ")}
          {...controls}
          onClick={selectBlank}
          onDoubleClick={() => blank?.open({kind:"import", id:row.id})}>
          <FileClock size={13} />
          <span>{row.location && <b>{position?.short ?? row.location.well} · </b>}{row.name}</span>
          <small>{badge}</small>
        </button>
        <button type="button" className="tree-blank-import" disabled={busy}
          title={zh ? "导入 FCS…" : "Import FCS…"}
          aria-label={(zh ? "导入 FCS 到 " : "Import FCS into ") + row.name}
          onClick={() => { selectBlank(); blank?.open({kind:"import", id:row.id}); }}>
          <FileInput size={13} />
        </button>
        <button type="button" className="tree-blank-menu" disabled={busy}
          aria-haspopup="menu" aria-label={(zh ? "样本菜单 " : "Sample menu ") + row.name}
          onClick={controls.onContextMenu} onContextMenu={controls.onContextMenu}>
          <Ellipsis size={14} />
        </button>
      </div>
    );
  };
  const numberPrefix = (value?: string) => value && <b data-tree-specimen-no={value}
    title={(zh ? "项目标本号" : "Project specimen No.") + " · " + value}>{value}: </b>;
  const pendingSpecimens = (parent: string | null) => Array.from(pending.virtual.get(parent) ?? [], ([name, rows]) => {
    const key = pendingKey(parent, name);
    const caption = name ?? (zh ? "未分配" : "Unassigned");
    return (
      <details key={key} className="experiment-group experiment-specimen tree-pending"
        data-blank-specimen={name ?? ""} open={expanded[key] ?? true}>
        <summary onClick={event => toggle(event, key)}
          {...(name && !source && specimenTemplates && blank
            ? commands.props({kind:"other",id:key,pendingIds:rows.map(row => row.id)}) : {})}>
          <TreeFold open={expanded[key]??true}/><TestTubes size={14}/><span title={caption}>{name && numberPrefix(numberLabels.get(ownerKey(rows[0])))}{caption}</span>
          <small>{zh ? "待导入" : "Pending"} · {rows.length}</small>
        </summary>
        <div className="tree-children">{rows.map(blankRow)}</div>
      </details>
    );
  });
  const branch=(parentId:string|null,ancestors=new Set<string>()):React.ReactNode=>hierarchy?.nodes.filter(n=>n.parent_id===parentId).map(node=>{
    if(ancestors.has(node.id) || (acquisitions?.filtering && !acquisitions.branches.has(node.id)))return null;
    const next=new Set(ancestors);next.add(node.id);
    const status = links?.counts.get(node.id);
    const number = node.kind === "specimen" ? numberLabels.get(ownerKey({specimen_id: node.id})) : undefined;
    const nameNumber = /^(?:specimen|标本)\s*(\d+)$/i.exec(node.name)?.[1];
    const planned = node.kind === "specimen" && controlPlanIds?.includes(node.id);
    const control = node.control?.kind === "ordinary" && links?.byId.get(node.control.source_id);
    const aggregate = node.control?.kind==="ordinary_specimen"?node.control.specimen_id:undefined;
    const aggregateState = aggregate ? workspace.ordinary_specimens?.find(g=>g.id===aggregate) : undefined;
    const aggregateBadge=aggregate && status ? linkBadge(status,zh) : undefined;
    const manual = control ? manualRows(control).length>0 : aggregateState?.donors.some(d=>d.manual);
    const count = node.sample_ids.filter(id=>acquisitions ? acquisitions.samples.has(id) : sampleById.has(id)).length;
    const open=acquisitions?.filtering || (expanded['node:'+node.id]??true);
    return <details key={node.id} data-tree-group={node.id} open={open} className={`experiment-group experiment-${node.kind}`}>
      <summary {...commands.props({kind:"node",id:node.id})} {...commands.specimenDrag(node)}
        data-branch-id={node.id}
        data-control-plan={planned ? node.id : undefined}
        data-branch-marked={commands.manyBranches && commands.selectedBranches.includes(node.id) || undefined}
        className={commands.selectedBranches.includes(node.id) || selected('node',node.id) ? 'tree-selected' : ''}
        onKeyDown={event=>commands.branchKey(event,node)}
        onClick={event=>{
          if (busy) {event.preventDefault();return;}
          commands.selectBranch(event,node);
          if (event.ctrlKey || event.metaKey || event.shiftKey) event.preventDefault();
          else if (acquisitions?.filtering) {
            event.preventDefault();search("");
            setExpanded(current=>({...current,['node:'+node.id]:false}));
          } else toggle(event,'node:'+node.id);
        }}>
       <TreeFold open={open}/>{node.kind==="specimen"?<TestTubes size={14}/>:<Folder size={14}/>}
       <span data-manual-compensation={manual||undefined} title={node.name+(manual?(zh?" · 手动补偿":" · Manual compensation"):"")}>
         {number!==nameNumber && numberPrefix(number)}{node.name}
       </span>
       {status && linkBadge(status,zh).icon}{planned && <small>{zh ? "自动补偿" : "Auto comp."}</small>}
       {node.kind==="specimen" && !node.control && onImport && <button className="tree-add" type="button"
         aria-label={(zh?"导入 FCS 文件至 ":"Import FCS files into ")+node.name}
         title={zh?"导入 FCS 文件…":"Import FCS files…"} disabled={busy} onClick={event=>{
           event.stopPropagation();event.preventDefault();
           onImport({kind:"specimen",id:node.id,folder:false});
         }}><FileInput size={13}/></button>}
       {node.kind==="specimen" && <small className="tree-count" title={zh?"样本数":"Samples"}>{count}</small>}
      </summary>
      <div className="tree-children">
      {node.kind==="specimen"&&scopeRow(node.id,node.name)}
      {node.control&&<div className="sample-processing">{t(node.control.kind==='spectral'?'tree.controlSpectral':'tree.controlOrdinary')}</div>}
      {planned && onReviewPlan && !source
        ? <div className="experiment-models">
            <button type="button" data-review-plan={node.id} disabled={busy} onClick={()=>onReviewPlan(node.id)}>
              <Grid2X2 size={12} aria-hidden="true"/> {zh ? "自动补偿对照…" : "Compensation controls…"}
            </button>
          </div>
        : node.kind==='specimen'&&(!node.control||node.control.kind==='ordinary_specimen')&&onOrdinarySetup&&<div className="experiment-models" data-advanced={!node.control||undefined}><button disabled={busy} aria-label={t('ordinarySpecimen.openNamed',{name:node.name})} onClick={()=>onOrdinarySetup(node.id)}>{t(node.control?'ordinarySpecimen.manage':'ordinarySpecimen.setup')}</button></div>}
      {aggregate&&onAggregate&&<div className="experiment-models tree-matrix">
        <button type="button" {...commands.aggregateProps(node.id)}
          aria-keyshortcuts="Control+C Meta+C Shift+F10"
          data-ordinary-aggregate={aggregate} data-manual-compensation={manual||undefined}
          data-matrix-state={aggregateState?.donors.length?"filled":"empty"}
          disabled={busy||!aggregateState?.donors.length}
          title={[t('ordinaryAggregate.open'),aggregateBadge?.label].filter(Boolean).join(" · ")}
          aria-description={aggregateBadge?.label}
          aria-label={t('tree.openModel',{model:t('tree.compensation'),name:node.name})}
          onClick={()=>onAggregate(aggregate)}>
          {aggregateBadge?.icon??<Grid2X2 size={12} aria-hidden="true"/>} {t('tree.compensation')}
        </button>
      </div>}
      {control && <div className="experiment-models tree-matrix">
        {matrixHandle(control,node.id)}
        <button type="button" disabled={busy} {...commands.matrixProps(control,node.id)} {...matrixLabel(control)}
          onClick={() => onModel(control,"compensation")}>{t("tree.compensation")}</button>
      </div>}
      {node.control?.kind==='ordinary'&&onOrdinarySpecimen&&<div className="experiment-models"><button disabled={busy||!workspace.samples.some(sample=>sample.id===(node.control?.kind==='ordinary'?node.control.source_id:''))} aria-label={t('signal.mainSpecimenOpen',{name:node.name})} onClick={()=>{if(node.control?.kind==='ordinary')onOrdinarySpecimen(node.id,node.control.source_id);}}>{t('signal.mainSpecimenEdit')}</button></div>}
      {node.control?.kind==='spectral'&&onSpecimen&&<div className="experiment-models"><button disabled={busy} aria-label={t('organization.open',{name:workspace.spectral_specimens?.find(s=>s.id===(node.control?.kind==='spectral'?node.control.specimen_id:''))?.config.name??node.name})} onClick={()=>{if(node.control?.kind==='spectral')onSpecimen(node.control.specimen_id);}}>{t('specimen.manage')}</button><button disabled={busy} aria-label={t('tree.openModel',{model:t('tree.reference'),name:node.name})} onContextMenu={event=>{if(node.control?.kind==='spectral')nativeContext(event,{specimen_id:node.control.specimen_id},node.name);}} onKeyDown={event=>{if(node.control?.kind==='spectral')nativeContext(event,{specimen_id:node.control.specimen_id},node.name);}} onClick={()=>{if(node.control?.kind==='spectral'){if(onNativeReferences)onNativeReferences({specimen_id:node.control.specimen_id});else onSpecimen(node.control.specimen_id);}}}>{t('tree.reference')}</button></div>}
      {node.control?.kind==='spectral'&&<div className="experiment-models">{addEntry({specimen_id:node.control.specimen_id},node.name)}</div>}
      {node.sample_ids.map(id=>sampleById.get(id)).filter((s):s is Sample=>!!s).map(sampleRow)}
      {pending.existing.get(node.id)?.map(blankRow)}
      {branch(node.id,next)}
      {pendingSpecimens(node.id)}
      </div>
    </details>;
  });
  const active=workspace.samples.find(s=>s.id===workspace.active_id);
  const title=hierarchy?.name && hierarchy.name!=="Experiment" ? hierarchy.name :
    inventory?.file.path.split("/").at(-1) || hierarchy?.name || t("plots.experiment");
  const createSpecimen=zh?"新建标本…":"New specimen…";
  const fileOpen=acquisitions?.filtering || (expanded.file??true);
  return <aside className="experiment-panel" id="experiment-manager" data-inventory={!!inventory||undefined} aria-label={t("plots.experimentManager")}>
   {source&&active?source(<>
      {sampleAnalysis(active)}
      {hierarchy&&<button className="button compact tree-organize" disabled={busy} data-advanced
        onClick={()=>{choose({kind:'sample',id:active.id});setOrganizing(true)}}>{t("tree.organize")}</button>}
    </>, commands.sourceMenu, views):<>
   {hosted&&<PlateManager studio={studio} plateInfo={plateInfo} numberLabels={numberLabels} plateControl={plateControl} plans={plans} onRenameSample={onRenameSample}
     onSampleMenu={commands.wellMenu} wellEvents={commands.wellEvents} onMoveSamples={commands.moveSamples}
     workTemplates={blank && specimenTemplates ? {blank, specimens:specimenTemplates} : undefined} templateSession={templateSession} onMerge={onMerge} onMergeInfo={onMergeInfo} mergedIds={mergedIds} onImages={onImages} onKeywords={onKeywords} onInfo={onInfo} onPlot={onPlot} onGate={onGate} workspace={workspace} busy={busy} select={id=>{choose({kind:'sample',id});onSample(id);}} run={onRun}/>}
   {studio ? <StudioManagerHeading label={zh ? t("plots.experimentManager") : "Experiment Manager"} zh={zh} filtering={!!inventory && !!filter} clear={()=>search("")}/> :
   <div className="dock-heading"><Folder size={15}/><strong>{t('plots.experimentManager')}</strong><small>{workspace.samples.length}</small></div>}
   {raw ? <RawTools panel={raw} zh={zh} filter={filter} search={search}/> :
   <SampleNavigator plateInfo={plateInfo} blank={blank} numberLabels={numberLabels} workspace={workspace} busy={busy} onRenameSample={onRenameSample} onSample={id=>{choose({kind:'sample',id});onSample(id);}}/>}
   <div className={studio && commands.manyLeaves ? "studio-columns tree-leaf-tools" : "tree-tools"}>
     {!commands.manyBranches && !commands.manyLeaves && <button className="button compact tree-organize" title={t('tree.organize')} aria-label={t('tree.organize')}
       disabled={busy||!hierarchy||selection.kind==='other'} onClick={()=>setOrganizing(true)}>
       {blank ? (zh ? "管理节点" : "Organize") : t('tree.organize')}
     </button>}
     {commands.toolbar}
   </div>
   {commands.failure}
   {commands.notice && <div className="tree-status" role="status">{commands.notice}</div>}
   <div className="experiment-tree tree-outline" ref={treeRef} onKeyDown={treeArrows}>
    <div className="tree-file">
      <button className={`experiment-root ${selected('root')?'tree-selected':''}`} aria-expanded={fileOpen}
        onClick={()=>{
          choose({kind:'root'});
          if(acquisitions?.filtering)search("");
          setExpanded(previous=>({...previous,file:!fileOpen}));
        }} {...commands.props({kind:"root"})}>
        <TreeFold open={fileOpen}/><FileChartColumn size={14}/><span title={title}>{title}</span>{links && linkBadge(links.root,zh).icon}
      </button>
      {hierarchy && <button type="button" className="tree-add" title={createSpecimen} aria-label={createSpecimen}
        disabled={busy} onClick={()=>{choose({kind:"root"});setOrganizing(true)}}><FolderPlus size={14}/></button>}
    </div>
    <div className="tree-children file-children" hidden={!fileOpen}>
    {scopeRow(fileScope,title)}
    {views}
    {hierarchy?branch(null):<p>{t('tree.unavailable')}</p>}
    {unassigned.map(sampleRow)}
    {pendingSpecimens(null)}
    {raw && acquisitions && <PendingAcquisitions key={filter} panel={raw} zh={zh} rows={acquisitions.pending}/>}
    {acquisitions?.filtering && !acquisitions.pending.length && !acquisitions.samples.size &&
      <p className="studio-empty">{zh?"未找到记录":"No matching acquisitions"}</p>}
    </div>
   </div>
   {additions}
   </>}
   {source && commands.failure}
   {source && commands.notice && <div className="tree-status" role="status">{commands.notice}</div>}
   {commands.popup}{commands.dialog}
   {nativeMenu&&(()=>{const entry=nativeLibraryEntry(workspace,nativeMenu.target);return entry?.visible?<div ref={menuRef} role="menu" aria-label={libraryText.named(nativeMenu.name)} className="native-library-context-menu"><button type="button" role="menuitem" disabled={busy||!entry.enabled} title={entry.reason?diagnostic(nativeLibraryEntryReason(entry.reason,locale)):undefined} onClick={()=>{if(onNativeAddToLibrary&&nativeLibraryEntry(workspace,nativeMenu.target)?.enabled){onNativeAddToLibrary(nativeMenu.target);setNativeMenu(null);}}}>{libraryText.tree}</button></div>:null;})()}
   {!source&&<div className="tree-hint">{t('tree.selectionHelp')}</div>}
   {organizing&&hierarchy&&selection.kind!=='other'&&<ExperimentOrganization key={selection.kind+('id' in selection?selection.id:'')} workspace={workspace} selection={selection} busy={busy} error={error}
     onRemoveBranches={source ? null : blank?.removeBranches ?? (hosted ? null : undefined)}
     onRun={onRun} onClose={()=>setOrganizing(false)} onOrdinarySetup={onOrdinarySetup?id=>{setOrganizing(false);onOrdinarySetup(id);}:undefined}/>}
  </aside>;
}
