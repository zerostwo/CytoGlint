import { projectViews, restoreProjectViews } from "./project-views";
import { liveSource as projectViewSource } from "./batch-data";
import { SinglePlotDeletion } from "./SinglePlotDeletion";
import { singlePlotReview, type SinglePlotReview } from "./single-plot-deletion";
import { SaveVersionDialog } from "./SaveVersionDialog";
import {GateDivider, StudioLayoutReset, StudioPanels} from "./StudioPanels";
import { linkedGainTube } from "./studio-gains";
import {StudioMenu, BarsGlyph, QcGlyph, SamplePath, PanelDivider} from "./StudioCommands";
import {useStudioTheme,useStudioPalette} from "./studio-theme";
import { bindSpecimenBundle, readSpecimenBundle, specimenAssignments, specimenPresentation, type Pairing, type SpecimenReview } from "./specimen-bundle";
import { SampleTemplatePaste } from "./SampleTemplatePaste";
import { captureBundle, bundlePresentation, checkBundleTargets, type SampleBundle, type SampleBundleTools } from "./sample-bundle";
import { sampleOptionKey } from "./report-preferences";
import { FitReportStyle } from "./ReportAnalysis";
import {ProjectSignatureFields,useProjectSignatures} from "./ProjectSignatures";
import { plateRemoval, type PlateRemoval, type PlateRemovalRequest } from "./plate-removal";
import { RemoveWellsDialog, RemoveBranchDialog, RemoveSampleDialog, type BranchPreview, type RemovalChoice } from "./RemoveSampleDialog";
import { planBranchRemoval } from "./branch-removal";
import { branchBlanks, branchImpact, removalPresentation } from "./removal-presentation";
import { removalIssue } from "./sample-removal";
import { eventSubsetIssue } from "./event-subset";
type RemovalView = {session:object;presentation?:import("./project-presentation").Presentation;loaded:Map<string,string>};
type RemovalAction = "sample" | "events";
import type { PlotDisplayOptions } from "./PlotDisplayControls";
import StudioAxisRanges from "./StudioAxisRanges";
import PlotRibbon, { PlotName } from "./PlotRibbon";
import { displayOptions } from "./FitSettings";
import { plotDisplayChoices } from "./studio-plot-options";
import { RibbonNavigation } from "./RibbonNavigation";
import { ClipboardButtons,ClipboardHost } from "./HomeClipboard";
import { copySelection,gateCount,IncompletePaste } from "./home-clipboard";
import {hasMappedWells,newAnalysisView} from "./home-analysis";
import LisExport from "./LisExport";
import { SquareDashedMousePointer, Trash2 as TrashGates } from "lucide-react";
import { WellGroupDialog,type GroupDrop } from "./GroupGates";
import { scopeSummary } from "./scope-summary";
import { askConfirmation } from "./ask-confirmation";
import { useWellConfirmation } from "./WellDialog";
import { useGatePreview } from "./use-gate-preview";
import { followPlot } from "./plot-drag";
import FileExplorer from "./FileExplorer";
import {fileTicket,receiveLocal,type OpenLocal} from "./local-file-session";
import {useExplorerLaunch} from "./file-explorer";
import {useFilePanel, ExplorerToggle, ExplorerDivider} from "./FilePanel";
import {reconcileLayout,emptyLayout,restoreLayout,workLayoutFor,withSpecimenNumbers,type WorkLayout} from "./work-list";
import { gatesForScaleEdit, syncScaleLabel, syncScaleHint } from "./plot-scale-sync";
import { GateRibbon, ViewRibbon } from "./AnalysisRibbon";
import { includesWindow, updateWindows, type PlotWindows } from "./plot-windows";
import MaximizedPlotNav from "./MaximizedPlotNav";
import { menuGates, menuPopulationChoices, sizeChoices } from "./studio-options";
import { gateBatchTargets, gatePlotTargets as studioDestinations } from "./gate-plot-targets";
import { allowsGateLabel } from "./plot-format";
import {preferences as tilePreferences} from "./space-context";
import { compactTile, plotScale, defaultTile, initialTile } from "./view-scale";
import { PlotSize, usePlotWidth } from "./PlotSize";
import { usePlotProgress } from "./usePlotProgress";
import {useReportDrop} from "./useReportDrop";
import type {ReportInsert} from "./report-insert";
import {useScopeTools,type RequestReport} from "./ScopeTools";
import ScopeReport from "./ScopeReport";
import NcfAudit from "./NcfAudit";
import {scopeMembers} from "./scope-transfer";
import {scopeEditTarget} from "./report-bindings";
import type {ScopeArchive} from "./scope-book";
import { useReportTools } from "./ReportTools";
import type { ArchivedReports } from "./report-library";
import InheritanceSummary from "./InheritanceSummary";
import { importReceipt, type Receipt } from "./compensation-inheritance";
import TransferDialog from "./TransferDialog";
import { matrixClip,canCopyMatrix,type CompensationAction } from "./compensation-tree";
import {afterAutoLink,type AutoRecovery} from "./auto-recovery";
import AutoRecoveryDialog from "./AutoRecoveryDialog";
import SpecimenDialog from "./SpecimenDialog";
import {readSpecimens, type SpecimenAction,type SpecimenClip} from "./specimen-template";
import {templateEligible} from "./tree-template";
import {afterFilling,archivePlatePlans,workListOrder,restoreWorkList,mergeWorkList,readPlatePlans,readUnplaced,type BlankRow} from "./plate-plans";
import {sampleSequence} from "./sample-sequence";
import type {NextSettings} from "./plate-plans";
import {splitRows} from "./blank-planning";
import type {BlankAction} from "./blank-sample";
import BlankDialog from "./BlankDialog";
import ControlPlanDialog from "./ControlPlanDialog";
import ControlPlanReview from "./ControlPlanReview";
import {activePlans,filledPlans,makePlan,planIssue,readControlPlans,reviseControlPlan,saveControlPlans,type ControlPlan,type ControlPlanInput} from "./control-plan";
import {withReportPlates, reconcilePlateTypes, projectPlates} from "./plate-display";
import {serializePresentation} from "./project-presentation";
import {readPlateInfos, type PlateInfo} from "./plate-identity";
import MergeWorkspace,{useMergedIds} from "./MergeWorkspace";
import {boundPresentation,presentationFor,type OpenedProject} from "./project-presentation";
import {archivePlots,restorePlots,replaceWell,overlayKey,labelKey,overlayAfterBi} from "./plot-archive";
import {OverlayDialog} from "./OverlayPlot";
import WorkspaceLayers from "./WorkspaceLayers";
import {configuration,overlayChoices,projectionKey} from "./overlay-query";
import {appendSamples,editorConfig,overlayDropHint,type AppliedOverlay} from "./overlay-workspace";
import {translateShape,gateMatches} from "./plot-math";
import {analysisOptions,caption,gateLabelHint,saveOptions} from "./analysis-options";
import ScaleWarning from "./ScaleWarning";
import PlotStatistics,{plotTableAction,usePlotStatistics} from "./PlotStatistics";
import ApplyGateDialog from "./ApplyGateDialog";
import AbsoluteSettings,{useAbsolute} from "./AbsoluteSettings";
import AnalysisTemplates from "./AnalysisTemplates";
import type {TemplateAction} from "./template-file";
import {checkReplacement, sampleDragType, sampleDrop, sampleListType} from "./template-drop";
import {analysisIds, copyLabelOffsets, takePresentationCopy, type AnalysisCopy} from "./replacement-presentation";
import {gatePlotKinds,gatePlotShortcut,canSetPlotPopulations,type GatePlotKind,duplicateTarget,gateDrop,allPopulationTargets,populationSummary} from "./gate-transfer";
import {gateChildPlot, suggestedGatePlot} from "./new-plot-scale";
import {useRecentEvents} from "./RecentEvents";
import GateQuickActions from "./GateQuickActions";
import GateManager from './GateManager';
import { gateTargets } from "./gate-targets";
import { usePlotGateSelection } from "./PlotGateSelection";
import {useEventColors} from './use-event-colors';
import {GateStyleDialog,useGateStyles,showsEventColor} from "./GateStyle";
import {fullRange,rangeShortcut,zoomBounds,plotViewTool,type RangeCommand,type ViewTool} from "./range-actions";
import {RangeTools} from "./RangeTools";
import PostGain from "./PostGain";
import {GainButton,GainIcon} from "./PeakGain";
import ThresholdPreview, { ThresholdIcon } from "./ThresholdPreview";
import { previewable } from "./threshold-preview";
import {postGainFactor} from "./gain-indicator";
import EventExport from "./EventExport";
import SampleRibbon, {SampleChoices} from "./SampleRibbon";
import {appliedGainExport, confirmFcsExchange, fcsExchangeHint, type ExportScope} from "./event-export";
import GateArchive from "./GateArchive";
import {gateArchiveScope, type GateArchiveScope} from "./gate-archive-scope";
import {useGatingExport} from "./GatingExport";
import PlotOutputMenu from "./PlotOutputMenu";
import PlotShare, { PlotOutputItems } from "./PlotShare";
import SpectrumPlotType from "./SpectrumPlotType";
import { GateMenu as ImageMenu, GateChoice as ImageChoice, type GateMenuPoint } from "./GateManagerMenu";
import { QcActions, CompensationActions } from "./AnalysisActions";
import PlotExport from "./PlotExport";
import type {PlotExportScope,PlotRef} from "./export-plots";
import {copyPlot,copyPlotText,type CopyMode} from "./plot-clipboard";
import {fitClipboard} from "./fit-report";
import { useAppearance } from "./PlotFormat";
import { Link2, Expand, Grid2X2, Columns2 as SplitRange, Grid3X3, TableProperties } from "lucide-react";
import { quickPairAvailable, type QuickCell, type QuickConfirmation } from "./quick-compensation";
const review = !!document.querySelector('meta[name="flow-review"]');
import BatchReports,{type BatchRequest} from './BatchReports';
import { PaperPlotContext } from "./PaperPlot";
import PlotReport,{capturePlot} from "./PlotReport";
import {NcfNavigator,SourceDetails,ncf,compareGates} from "./NcfReview";
import type {Acquisition} from "./ncf-data";
import {SampleBrowser} from "./SampleBrowser";
import {displaySampleNames, useSampleNames} from "./SampleNames";
import type {Entry,Tube,Progress} from "./library";
import {restoreProgress} from "./analysis-progress";
import {useAnalysisProgress} from "./use-analysis-progress";
import {spaceId} from "./space-context";
import "./styles/Autosave.css";
import {experimentPlan,rawDestinations,type NcfExperiment} from "./ncf-experiment";
import {deviceMemory,rawCapacity} from "./ncf-opening";
import {SpaceImport} from "./SpaceImport";
import {rawInventory,adjacentRecord,recordName} from "./raw-inventory";

import {OpeningScreen,SampleTransfer,type Transfer} from "./SampleTransfer";
import {openingLayout} from "./sample-load";
import {QuickMotion} from "./quick-motion";
import {useQuickPreview} from "./use-quick-preview";
import PlotMenu, {gateForCopy,pasteGate,signature,type GateCopy} from './PlotMenu';
import BatchTree,{type ViewLink} from './BatchTree';
import BatchAnalysis from './BatchAnalysis';
import {locationName} from './PlateManager';
import {StudioStrip} from "./StudioCommands";
import {fileShortcut,gateToolForCode,gateToolKeys} from "./studio-shortcuts";
import {PanelLeft as LeftDockGlyph, PanelRight as RightDockGlyph} from "lucide-react";
import {hasPlateTarget} from './plate-view';
import {blankChoices,platePosition,sampleCommands,sampleNavigationLabels} from './sample-commands';
import {dependentGates,populationCsv} from './population-table';
import { Download, SlidersHorizontal, ChevronUp, ChevronDown, Maximize } from 'lucide-react';
import {plotChannelLabel} from './axis-channel';
import {channelTitle,type OpenPlotAxis} from './PlotAxes';
import { StatisticsCopyHeader } from './statistics-copy';
import {AliasContext, displayChannels, useAliasSessions} from './AliasContext';
import {saveAliases, type ChannelAliases} from './channel-aliases';
import ChannelAliasesDialog from './ChannelAliasesDialog';
import { TableDefaultsContext, UpdateTableDefaultsContext } from "./TablePreferences";
import { PrefixContext } from "./name-prefixes";
import type { OpenedSource } from "./FileInformation";
import { prependDocuments, type RecentDocument } from "./recent-documents";
import {ProjectPackage, type PackageRequest, type PackageSource} from "./ProjectPackage";
import {fileDigest, originalReferences, sourceSlices, type Original} from "./project-pack";
import {packJob} from "./pack-client";
import { FileMenu, blankAddress } from "./FileMenu";
import { BrandMark, PlotGlyph, useDisplay, WorkspaceSettings } from './WorkspaceSettings';
import { Columns3, Copy, FileDown, SquareSigma, Table2 } from 'lucide-react';
import DataLibrary from './DataLibrary';
import { hosted,withLinkedLabels,openTube,readTube,saveVersion,restoreVersion,type Source,type Revision } from './library';
import { Save, GitMerge } from 'lucide-react';
import NativeAddToLibrary from './NativeAddToLibrary';
import {nativeLibraryEntryAllowed,nativeLibraryEntryText} from './native-library-entry';
import type {LiveNativeLibraryTarget} from './native-library-types';
import NativeSourceDialog from './NativeSourceDialog';
import {nativeControlSourceEligible} from './native-source-scope';
import FcsCompensationImportStatus from './FcsCompensationImportStatus';
import OrdinaryAggregate from './OrdinaryAggregate';
import OrdinarySpecimen from './OrdinarySpecimen';
import type {OrdinarySpecimenOpening} from './ordinary-specimen-types';
import type {MainCompensationPreview,MainSpecimenOwner} from './main-compensation-draft';
import PlotAxisRanges from "./PlotAxisRanges";
import AxisSyncPreference from "./AxisSyncPreference";
import {loadNewPlotFamily,rememberNewPlotFamily,type NewPlotFamily} from './new-plot-preferences';
import SpectrumPlot from './SpectrumPlot';
import SpectrumControls from './SpectrumControls';
import packageInfo from "../package.json";
import {useStatisticsLayout} from './StatisticsRows';
import PopulationGrid from './PopulationGrid';
import {formatAvailableNumber,referenceStatusKey,controlStatusKey,exportUnavailableReason} from './availability';
import NativeReferencePendingStatus from './NativeReferencePendingStatus';
import DeleteSamplePlots from "./DeleteSamplePlots";
import AfDeletionNotice from './AfDeletionNotice';
import PlotKindReview from './PlotKindReview';
import UserLibrary from "./UserLibrary";
import PopulationReview from "./PopulationReview";
import ImmuneBatch from "./ImmuneBatch";
import {immuneSettings,type ImmuneStart,type ImmuneTarget} from "./immune-batch";
import SmartAnalysis from "./SmartAnalysis";
import QcReports from "./QcReports";
import { InstrumentQcReports } from "./InstrumentQcReports";
import QcBatch from "./QcBatch";
import { useQcReports } from "./useQcReports";
import { saveQcHistory, qcMatches, type QcEntry } from "./qc-history";
import type { CompTarget, QcOptions } from "./smart-preview";
import SpectralLibrary from './SpectralLibrary';
import SpectralSpecimen from './SpectralSpecimen';
import { useCallback, useLayoutEffect, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Plus,
  Minus,
  X,
  Square,
  Triangle,
  Circle,
  MousePointer2,
  ArrowLeft,
  ArrowRight,
  ChartNoAxesColumn,
  Layers3,
  Pencil,
  Undo2,
  Redo2,
} from "lucide-react";
import * as bridge from "./bridge";
import type {
  Gate,
  PlotData,
  PlotState,
  SamplePlotsImpact,
  PlotKind,
  PlotKindImpact,
  GateDeleteImpact,
  LogicalGate,
  Sample,
  Shape,
  Workspace,
} from "./types";
import {isGeometricGate,isLogicalGate} from './types';
import LogicalGateEditor from './LogicalGateEditor';
import { useI18n } from "./i18n";
import Axis from "./AxisControls";
import FitManager from "./FitManager";
import {useFits} from "./useFits";
import type {FitInput,FitKind,StoredFit} from "./fit-record";
import { resetInput, reviewable, type Display as FitDisplay } from "./fit-panel";
import { fitLabel, fitHost, hasFit, fitReportWorkspace, type FitPlacement } from "./fit-views";
import { FitCanvas, FitGlyph, FitCommands } from "./FitView";
import { useFitViews } from "./useFitViews";
import { markFitPlot } from "./batch-fit-plot-drag";
import { useFitTileEdits } from "./useFitTileEdits";
import { droppedWorkspaceGate, workspaceGateMime } from "./batch-heat";
import AdvancedAnalysis from "./AdvancedAnalysis";
import Compensation from "./Compensation";
import BiVariateCompensation from './BiVariateCompensation';
import { rememberGridProject } from './bivariate-profile';
import AutoCompensation from './AutoCompensation';
import SpectralSettings from "./SpectralSettings";
import SharingSettings from "./SharingSettings";
import { CompensationDelta } from "./QuickComparison";
import QuickCompensation from "./QuickCompensation";
import ExperimentTree from "./ExperimentTree";
import ExperimentCopy from "./ExperimentCopy";
import type { CopySource } from "./experiment-source";
import { copyTicket, receiveCopy } from "./experiment-window";
import { FileStack } from "lucide-react";
import ImportFcs, {type ImportFcsTarget} from "./ImportFcs";
import SampleDetails from "./SampleDetails";
import { CytometerPanel } from "./CytometerPanel";
import type { InstrumentView } from "./cytometer-record";
import {useStatisticKeywords} from "./StatisticKeywords";
import Plot, { formatNumber, type DrawingTool } from "./Plot";
import type { LabelOffsets } from "./gate-labels";
import { LatestPreviewQueue, type QuickInput } from "./quick-compensation";

export default function App({experimentSession:initialSession}: {experimentSession?: NcfExperiment} = {}) {
  const [recovered,setRecovered]=useState<NcfExperiment>();
  const experimentSession=initialSession??recovered;
  const [tube,chooseTube]=useState(()=>ncf?.library?ncf.samples.find(t=>t.id===ncf?.library?.sd):ncf?.samples[0]);
  const [sourceDetails,inspectSource]=useState(false);
  const [localNcf,linkFile]=useState<File>();
  const picker=useRef<HTMLInputElement>(null);
  const pendingTube=useRef<Acquisition|null>(null);
  const copyRef=useRef<()=>void>(()=>{});
  const [report,showReport]=useState<string>();
  const [pendingReportReturn,queueReportReturn]=useState(false);
  const overlaySession=useRef<string>("");
  if(!overlaySession.current)overlaySession.current=crypto.randomUUID();
  const [appliedLayers,updateOverlays]=useState(new Map<string,AppliedOverlay>());
  const [scopeRequest,requestScope]=useState<RequestReport>();
  const [batchReport,setBatchReport]=useState<BatchRequest>()
  const [reportEdit,setReportEdit]=useState<{sampleId:string;plotId:string;sample:Sample;plot:Sample["plots"][number];scopeKey?:string}>();
  const editingScope=!!reportEdit?.scopeKey && reportEdit.scopeKey===scopeRequest?.key;
  const renderingScope=editingScope&&!pendingReportReturn?undefined:scopeRequest;
  const [overlayEditor,setOverlayEditor]=useState<{sample:Sample;plot:Sample["plots"][number];draft?:AppliedOverlay}>();
  const [analysisKind,setAnalysisKind]=useState<FitKind>("histogram");
  const [fitTarget,setFitTarget]=useState<{mode:FitPlacement; sample:string; plot?:string; initial?:FitInput; display?:FitDisplay}>();
  const [toast,setToast]=useState("");
  useEffect(()=>{if(toast){const end=setTimeout(()=>setToast(""),2700);return()=>clearTimeout(end)}},[toast]);

  const [showProperties,showInspector]=useState(false);
  const [documents,setDocuments]=useState<RecentDocument[]>([]);
  const remember=(opened:RecentDocument[])=>{
    if(!hosted || ncf || experimentSession || !opened.length)return;
    setDocuments(items=>prependDocuments(items,opened));
  };
  const [importTarget,showImport]=useState<ImportFcsTarget>();
  const [aliasEditor,showAliases]=useState<{id:string,focus?:number}>();
  const [instrumentView,viewInstrument]=useState<InstrumentView>();
  const [details,showDetails]=useState<{ids:string[], keywords?:boolean,merge?:boolean,tab?:"notes"|"instrument"}>();
  const editKeywords=(ids:string[])=>showDetails({ids,keywords:true});
  const [layout,replaceLayout]=useState(emptyLayout);
  const [blanks,replaceBlanks]=useState<BlankRow[]>([]);
  const [plateIdentities,setPlateIdentities]=useState<PlateInfo[]>([]);
  const [receipt,recordImport]=useState<Receipt>();
  const [matrixAction,showTransfer]=useState<CompensationAction>();
  const [autoRecovery,showAutoRecovery]=useState<AutoRecovery>();
  const [specimenAction,showSpecimen]=useState<SpecimenAction>();
  const [removal,showRemoval]=useState<{
    owner:Workspace; targets:Sample[]; action:RemovalAction; branch?:BranchPreview;
    wells?:{request:PlateRemovalRequest; preview:PlateRemoval; signature:string};
  }>();
  // A reservation-only edit needs no engine clone, even for large experiments.
  const [reservationHistory, rememberReservations] = useState<{
    owner:Workspace; session:object; redo:boolean; rows:BlankRow[]; work:WorkLayout; signature:string;
  }>();
  const [pendingBundle,reviewBundle]=useState<{
    owner:Workspace;bundle:SampleBundle;targets:string[];token:string;undo:RemovalView;
    presentation:NonNullable<RemovalView["presentation"]>;after:Workspace;matrix:boolean;
  }>();
  const [removalHistory,setRemovalHistory]=useState<{
    token:string;redo:boolean;other:RemovalView;action:RemovalAction | "bundle" | "specimenBundle" | BranchPreview["plan"]["kind"];signature?:string;
  }>();
  const [emptyTarget,setEmptyTarget]=useState<string>();
  const pendingTarget=emptyTarget===""?undefined:blanks.find(row=>row.id===emptyTarget)??blanks[0];
  const [controlPlans,setControlPlans]=useState<ControlPlan[]>([]);
  const [newControls,createControls]=useState<{parent:string|null}>();
  const [reviewNode,reviewControls]=useState<{id:string; setup?:boolean}>();
  const [startAuto,startControls]=useState<{input:import("./auto-compensation-types").AutoCompensationInput;link:boolean}>();
  const [blankAction,showBlank]=useState<BlankAction>();
  const [followUp, reviewNext]=useState<{target:string; settings:NextSettings}>();
  const advanceRef=useRef<(inherit:boolean)=>void>(()=>{});
  const {plate:plannedWells,tree:unplaced}=useMemo(()=>splitRows(blanks),[blanks]);
  const [mergeIds,showMerge]=useState<string[]>();
  const [lisOpen,showLis]=useState(false);
  const [imageFiles,setImageFiles]=useState<PlotExportScope>();
  const reportImages=(items:PlotRef[])=>setImageFiles({items,ids:[...new Set(items.map(r=>r.sampleId))]});
  const [eventFiles,setEventFiles]=useState<ExportScope>();
  const [archive,setArchive]=useState<GateArchiveScope>();
  const [showExports,setShowExports]=useState(false);
  const [postExport, setPostExport]=useState(false);
  useEffect(()=>{ if(!showExports) setPostExport(false); },[showExports]);
  const exportPanel=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(!showExports)return;
    const outside=(e:PointerEvent)=>{if(!exportPanel.current?.contains(e.target as Node))setShowExports(false);};
    const close=(e:KeyboardEvent)=>{if(e.key==="Escape")setShowExports(false);};
    document.addEventListener("pointerdown",outside);
    document.addEventListener("keydown",close);
    return ()=>{document.removeEventListener("pointerdown",outside);document.removeEventListener("keydown",close);};
  },[showExports]);
  const [viewTool,setViewTool]=useState<ViewTool>();
  const pan=viewTool==="pan";
  const zoomTool=viewTool==="pan"?undefined:viewTool;
  const [analysisPrefs,changePrefs]=useState(analysisOptions);
  const exitViewTool=()=>setViewTool(undefined);
  const studioTheme=useStudioTheme(hosted);
  const studioPalette=useStudioPalette(hosted);
  const [hideLeft,setHideLeft]=useState(()=>hosted && window.innerWidth<=700);
  const [showStatus,setShowStatus]=useState(false);
  const [auditOpen,setAuditOpen]=useState(false);
  const [toolPanel,setToolPanel]=useState(false);
  const [studioColumns,setStudioColumns]=useState(3);
  const closeCommands=()=>{setToolPanel(false);setRibbon("plots")};
  const moreCommands=(tab:string)=>{
    toggleFocus(false);setRibbon(tab);setToolPanel(true);
  };
  useEffect(()=>{
    if (!toolPanel) return;
    const escape=(event:KeyboardEvent)=>{
      if (event.key==="Escape" && !event.defaultPrevented && !document.querySelector('dialog[open], [aria-modal="true"], .gm-menu, .plot-menu, .plot-axis-menu')) {
        event.preventDefault();
        closeCommands();
      }
    };
    const outside=(event:PointerEvent)=>{
      if ((event.target as Element).closest(".workbench-body,.workbench-titlebar,.studio-quick")) closeCommands();
    };
    document.addEventListener("keydown",escape);
    window.addEventListener("pointerdown",outside,true);
    return ()=>{document.removeEventListener("keydown",escape);window.removeEventListener("pointerdown",outside,true)};
  },[toolPanel]);
  const [expandedDock,expandDock]=useState(false);
  const tileKey = "flowforge.web.plot-size.v1";
  const [tileSize,setTileSize] = useState(() => {
    if (!hosted) return 0;
    if (!review) try { return initialTile(tilePreferences.getItem(tileKey)); } catch { /* Session only. */ }
    return defaultTile;
  });
  const sizeTiles = (pixels:number) => {
    setTileSize(pixels);
    if (hosted && !review) try { tilePreferences.setItem(tileKey, String(pixels)); } catch { /* Session only. */ }
  };
  const [layoutReset,resetPanels] = useState(0);
  const [plateOverride,showPlate] = useState<boolean>();
  const plateCommands = useRef<import("./view-scale").PlateCommands | null>(null);
  const repeated=useRef<DrawingTool|null>(null);
  const [repeatTool,repeat]=useState<DrawingTool|null>(null);
  const pin=(id:DrawingTool|null)=>{repeated.current=id;repeat(id);};
  const [sourceFile,setSourceFile]=useState<Entry>();
  const experimentBaseline=useRef<Workspace|null>(null);
  const rawGroups=useRef<ReturnType<typeof rawDestinations>>(undefined);
  const [loaded,setLoaded]=useState(new Map<string,string>());
  const [ticket] = useState(()=>hosted && !review && !ncf ? copyTicket(location.hash) : undefined);
  const [localTicket]=useState(()=>hosted&&!review&&!ncf?fileTicket(location.hash):undefined);
  const [copyLoading,waitForCopy] = useState(!!ticket||!!localTicket);
  const [copyFrom,showCopy] = useState<CopySource>();
  const templateInput = useRef<HTMLInputElement>(null);
  const [blankStart]=useState(()=>hosted && !ncf && !experimentSession && !ticket && !localTicket &&
    new URLSearchParams(location.search).get("blank")==="1");
  const [library,setLibrary]=useState(hosted && !review && !ncf && !experimentSession && !blankStart);
  const [transfer,setTransfer]=useState<Transfer|null>(null);
  const [hideCommands, collapseCommands] = useState(false);
  const [ribbon,setRibbon]=useState('plots');
  const [focusPlot,toggleFocus]=useState(false);
  const [hideTree,setHideTree]=useState(()=>hosted && window.innerWidth<1000);
  const toggleTree=useCallback((hide:boolean)=>{
    if(hosted&&!hide&&window.innerWidth<=700)setHideLeft(true);
    setHideTree(hide);
  },[]);
  const toggleParameters=()=>{
    const hide=!focusPlot&&!hideLeft;
    if(!hide&&window.innerWidth<=700){toggleTree(true);showInspector(false)}
    setHideLeft(hide);toggleFocus(false);
  };
  const [spectrumTree,setSpectrumTree] = useState(false);
  const toggleManager=()=>{
    setSpectrumTree(active?.kind==="spectrum" && treeHidden);
    showInspector(false);toggleTree(!treeHidden);toggleFocus(false);
  };
  useEffect(()=>{
    if(!hosted)return;
    const small=window.matchMedia("(max-width: 999px)");
    const narrow=window.matchMedia("(max-width: 700px)");
    const adapt=()=>toggleTree(small.matches);
    const adjustLeft=()=>{setHideLeft(narrow.matches);if(narrow.matches)toggleTree(true)};
    small.addEventListener("change",adapt);
    narrow.addEventListener("change",adjustLeft);
    return ()=>{
      small.removeEventListener("change",adapt);
      narrow.removeEventListener("change",adjustLeft);
    };
  },[toggleTree]);
  const [batch,showBatch]=useState<boolean|"heat"|"cycle"|"proliferation"|ViewLink>(false);
  const batchCommands=useRef<import("./BatchAnalysis").BatchCommands>(null);
  const [dockedHeat,setDockedHeat]=useState(false);
  const openBatch=(link:true|"heat"|ViewLink)=>{
    if(dockedHeat&&batchCommands.current)batchCommands.current.open(link);
    else showBatch(link);
  };
  const viewSession=useRef<object>({});
  // Source labels belong to the original project, not to the last imported
  // sample. The session token also survives undo of sample removal.
  const packages=useRef(new WeakMap<object,PackageSource>());
  const [packageRequest, showPackage]=useState<PackageRequest>();
  const fileOrigins=useRef(new WeakMap<object,OpenedSource>());
  const recordSource=(file:File,digest:string,opened:Workspace)=>{
    rememberGridProject(viewSession.current,file,opened.samples);
    packages.current.set(viewSession.current,{originals:[{kind:"JSON",bytes:file.size,sha256:digest}]});
    fileOrigins.current.set(viewSession.current,{type:"JSON",name:file.name,bytes:file.size,time:file.lastModified,digest});
  };
  const proofHistory=useRef(new WeakMap<object,import("./project-signatures").CheckedProof[]>());
  const [windows,setWindows]=useState<PlotWindows>("current");
  const compare=windows!=="current";
  const showAll=(all:boolean)=>setWindows(all?"all":"current");
  const [menu,setMenu]=useState<{id:string;x:number;y:number;gateId?:string;header?:boolean;keyboard?:boolean;spectrum?:GateMenuPoint & {detector:number|null}}>();
  const [applyMany,setApplyMany]=useState<{sampleId:string;gateId:string}>();
  const [template,openTemplate]=useState<TemplateAction>();
  const treeDrag=useRef<{workspace:Workspace;id:string;list?:string}|undefined>(undefined);
  const [clipboard,copyGate]=useState<GateCopy>();
  const [editMenu,setEditMenu]=useState<import("./HomeClipboard").MenuTarget|null>(null);
  const [clipboardSlot,setClipboardSlot]=useState<HTMLDivElement|null>(null);
  const [clipboardTarget,targetClipboard]=useState<Element|"tree"|null>(null);
  const treeFocus=useRef<HTMLElement|null>(null);
  const wasInspecting=useRef(false);
  useLayoutEffect(()=>{
    if(!hosted)return;
    if(showProperties&&window.innerWidth<=700)setHideLeft(true);
    if(!showProperties&&wasInspecting.current&&!hideTree&&!focusPlot){
      const previous=treeFocus.current;
      if(previous?.isConnected && previous.getClientRects().length)
        previous.focus({preventScroll:true});
    }
    wasInspecting.current=showProperties;
  },[showProperties,hideTree,focusPlot]);
  function captureClipboard({target}:{target:EventTarget|null}) {
    if(!(target instanceof Element) || !hosted)return;
    if(!target.closest(".plot-inspector,.gm-menu")){
      treeFocus.current=target.closest("#experiment-manager")?target.closest<HTMLElement>("button,summary,[tabindex],input,select"):null;
    }
    if(!ncf&&target.closest(".experiment-tree,.tree-tools,.sample-navigator"))targetClipboard("tree");
    else if(target.closest(".analysis-workspace,.pm-panel,.ncf-browser,.plot-inspector,.studio-left")){
      targetClipboard(target.closest(".population-grid")??target.closest(".ps-grid")?.querySelector(".ps-scroll")??null);
    }
  }
  const [zoomed,zoom]=useState(false);
  const openPlotAxis=useRef<OpenPlotAxis>(null);
  const gridRef=useRef<HTMLDivElement>(null);
  const [loading,loadingSample]=usePlotProgress(gridRef);
  const [replacingAnalysis,markReplacement]=usePlotProgress(gridRef);
  const keepSampleView=!!loading||!!replacingAnalysis;
  const scroll=useRef<{left:number;top:number}|null>(null);
  useLayoutEffect(()=>{
    if(zoomed||!scroll.current)return;
    gridRef.current?.scrollTo(scroll.current);
    scroll.current=null;
  },[zoomed,tube?.id]);
  const toggleZoom=()=>{
    const grid=gridRef.current;
    if(focusPlot){toggleFocus(false);zoom(false);return;}
    if(!zoomed&&grid)scroll.current={left:grid.scrollLeft,top:grid.scrollTop};
    zoom(!zoomed);
  };
  const [origins,setOrigins]=useState<Source[]>([]);
  const [snapshot,setSnapshot]=useState('');
  const [versionName, askVersionName] = useState<string>();
  const [explorerRevision, setExplorerRevision]=useState<string>();
  const filePanel=useFilePanel(!!ticket||blankStart, !!ncf?.library || !!experimentSession, hosted);
  const saveShortcut=useRef<()=>void>(()=>{});
  const revisions=useRef(new Map<string,string>(ncf?.library?.revision?[[ncf.library.sd,ncf.library.revision]]:[]));
  const setWellUrl=(sd:string,sha:string)=>{
    const address=new URL(location.href);
    address.searchParams.set("sd",sd);
    address.searchParams.set("sha",sha);
    const revision=revisions.current.get(sd);
    if(revision)address.searchParams.set("revision",revision);
    else address.searchParams.delete("revision");
    history.replaceState(null,"",address);
  };
  const [exportAll,setExportAll]=useState(false),[exportRaw,setExportRaw]=useState(false);
  const { t, diagnostic,locale } = useI18n();
  const [acceptedWorkspace, setWorkspace] = useState<Workspace | null>(null),
    [busy, setBusy] = useState(!!ncf?.library || !!experimentSession),
    [gatePlot, setGatePlot] = usePlotProgress(gridRef),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const lock = useRef(false);
  // Saving temporarily disables the trigger. Restore it only if the browser
  // dropped focus and the user hasn't moved on to another control.
  const versionOpener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (busy || versionName !== undefined) return;
    const trigger = versionOpener.current;
    versionOpener.current = null;
    if (trigger?.isConnected && document.activeElement === document.body)
      trigger.focus({ preventScroll: true });
  }, [busy, versionName]);
  const names = useSampleNames(ncf, lock, setWorkspace, plateCommands);
  const tubeName = tube && names.nameFor(tube);
  const [tool, setTool] = useState<DrawingTool>("select"),
    [gateName, setGateName] = useState(""),
    [quickEnabled, setQuickEnabled] = useState(false),
    [preview, setPreview] = useState<PlotData | null>(null),
    [previewOwner, setPreviewOwner] = usePlotProgress(gridRef),
    [epoch, setEpoch] = useState(0);
  const previewActive = !!previewOwner;
  const quickMotion = useMemo(() => new QuickMotion(), []);
  useLayoutEffect(() => {
    if (!previewActive) quickMotion.clear();
  }, [previewActive, epoch, quickMotion]);
  useLayoutEffect(() => quickMotion.clear, [quickMotion]);
  const [spectrumEditor,setSpectrumEditor]=useState<{sampleId:string;plotId:string}|null>(null);
  const [newPlotFamily,setNewPlotFamily]=useState<NewPlotFamily>(loadNewPlotFamily);
  const [initialSpecimenId,setInitialSpecimenId]=useState<string|undefined>();
  const [modal, setModal] = useState<
      "post-gain" | "threshold-preview" | "native-add-library" | "native-control-sources" | "ordinary-aggregate" | "ordinary-specimen" | "bivariate" | "bivariate-plots" | "user-library" | "populations" | "smart-qc" | "smart-comp" | "advanced" | "compensation" | "auto-compensation" | "auto-preview" | "auto-match" | "spectral" | "spectral-specimen" | "spectral-library" | "sharing" | null
    >(null),
    [sampleDeletion, setSampleDeletion] = useState<SamplePlotsImpact | null>(null),
    [impact, setImpact] = useState<{
      review:SinglePlotReview; owner:Workspace; target:PlotState; tree:boolean;
    } | null>(null),
    [kindImpact, setKindImpact] = useState<(PlotKindImpact & {targetSettings?:import("./types").PlotSettings}) | null>(null),
    [gateToRename, setGateToRename] = useState<Gate | null>(null),
    [renameDraft, setRenameDraft] = useState(""),
    [gateToDelete, setGateToDelete] = useState<Gate | null>(null),
    [gateImpact,setGateImpact]=useState<GateDeleteImpact|null>(null),
    [logicalEditor,setLogicalEditor]=useState<{sampleId:string;gate?:LogicalGate}|null>(null),
    [bottomTab, setBottomTab] = useState<"gates" | "stats">(review&&!ncf?"stats":"gates");
  const [nativeAddTarget,setNativeAddTarget]=useState<LiveNativeLibraryTarget|null>(null);
  // View layout belongs to this open analysis, separate from gate geometry
  // and worker history. Keep it across tile unmounts and well switches.
  const [labelOffsets, setLabelOffsets] = useState(() => new Map<string, LabelOffsets>());
  const renameBusy = busy || !!gatePlot;
  const [nativeControlSource,setNativeControlSource]=useState<{sampleId?:string;specimenId:string}|null>(null);
  const [aggregateTab,setAggregateTab]=useState<import('./CompensationView').MatrixTab>('spillover');
  const [aggregateSpecimenId,setAggregateSpecimenId]=useState<string|null>(null);
  const [ordinaryEditor,setOrdinaryEditor]=useState<{node_id:string;opened:OrdinarySpecimenOpening}|null>(null);
  const [mainSpecimenOwner,setMainSpecimenOwner]=useState<MainSpecimenOwner|undefined>();
  const [inverseSample,setInverseSample]=useState<string>();
  const [quickConfirmation, setQuickConfirmation] = useState<QuickConfirmation>();
  const [quickCell, setQuickCell] = useState<QuickCell>();
  const [mainCompensationPreview,setMainCompensationPreview]=useState<MainCompensationPreview|null>(null);
  const linkedWorkspace=useMemo(()=>withLinkedLabels(acceptedWorkspace,origins),[acceptedWorkspace,origins]);
  const viewScope=origins.length?JSON.stringify(origins.map(o=>[o.id,o.sample,o.sha])):undefined;
  const batchSnapshot=useMemo(()=>ncf?.library&&tube?{...ncf,library:{...ncf.library,sd:tube.id}}:ncf,[tube]);
  const fitWorkspace=useMemo(()=>displaySampleNames(linkedWorkspace,tubeName!==tube?.name?tubeName:undefined),[linkedWorkspace,tubeName,tube]);
  const qcReports=useQcReports(tube?.id);
  const [batchQc,setBatchQc] = useState<{base:Workspace; samples:Sample[]; plate?:import("./ncf-data").Snapshot}>();
  const qcPlate=batchSnapshot?.library?.compute && batchSnapshot.samples.length>1 ? batchSnapshot : undefined;
  const openBatchQc = (ids:string[]) => {
    if (!acceptedWorkspace || !fitWorkspace || busy || lock.current || previewActive) return;
    if (ncf) {
      if(qcPlate) setBatchQc({base:acceptedWorkspace, samples:[], plate:qcPlate});
      return;
    }
    const scope = new Set(ids);
    const samples = fitWorkspace.samples.filter(s=>scope.has(s.id));
    if (samples.length) setBatchQc({base:acceptedWorkspace,samples});
  };
  const canBatchQc=!!fitWorkspace && (!!qcPlate || (!ncf && fitWorkspace.samples.length>1));
  const [compTarget, setCompTarget]=useState<CompTarget>();
  const [qcInput, setQcInput]=useState<{options:QcOptions; batch:string; run:string}>();
  const aliases=useAliasSessions(fitWorkspace,tube?.id);
  const aliasSource=aliasEditor&&fitWorkspace?.samples.find(s=>s.id===aliasEditor.id);
  const fits=useFits(fitWorkspace,ncf?tube?.id:undefined);
  const fitViews=useFitViews(fitWorkspace,fits.records,ncf?tube?.id:undefined);
  const {projection:candidate,request:requestDraft,moving:moveDraft,updating:draftPending,readout,cancel:cancelDraft,freeze:freezeDraft,percent:draftPercent,channels:draftChannels}=useQuickPreview(acceptedWorkspace,setError);
  const view=(modal==='compensation'||modal==='ordinary-aggregate')&&mainCompensationPreview?mainCompensationPreview.workspace:linkedWorkspace;
  const workspace=useMemo(()=>displaySampleNames(view,tubeName!==tube?.name?tubeName:undefined),[view,tubeName,tube]);
  const inventory=useMemo(()=>{
    if(!experimentSession || !workspace || !sourceFile)return;
    const {file}=experimentSession;
    if(sourceFile.id!==file.id && !origins.some(o=>o.id===file.id && o.sha===file.digest))return;
    return rawInventory(file,loaded,origins,workspace);
  },[experimentSession,workspace,sourceFile,loaded,origins]);
  const activeRecord=inventory?.active?.tube;
  const capacity=useMemo(()=>inventory && rawCapacity(inventory,deviceMemory()),[inventory]);
  useEffect(()=>{
    if(!activeRecord || !experimentSession)return;
    const url=new URL(location.href), params=url.searchParams;
    if(params.get("ncf")!==experimentSession.file.id || params.get("sha")!==experimentSession.file.digest ||
       params.has("revision") || params.get("sd")===activeRecord.id)return;
    params.set("sd",activeRecord.id);
    history.replaceState(history.state,"",url);
  },[activeRecord,experimentSession]);
  const showingStatistics=expandedDock && !focusPlot && bottomTab==="stats";
  const dragPreview=useGatePreview(workspace, hosted && !!ncf && !showingStatistics);
  // A selection response changes the active aliases, not the data behind
  // open plot tables, event windows or gate colors. Only reuse a basis on
  // explicit activation with engine-confirmed identical drawings.
  const activationBases=useRef(new WeakMap<Workspace,Workspace>());
  const dataBasis=(view===linkedWorkspace && acceptedWorkspace &&
    activationBases.current.get(acceptedWorkspace)) || view;
  const canMerge=hosted&&!ncf&&origins.every(s=>s.sample==="fcs")&&!("__TAURI_INTERNALS__" in window);
  const plateIndex=useMemo(()=>workspace && canMerge && !workspace.ncf_ordinary_restoration && !workspace.ncf_spectral_restoration
    ? projectPlates(workspace.samples,plannedWells,plateIdentities) : undefined,
    [workspace,canMerge,plannedWells,plateIdentities]);
  const plateLabels=plateIndex?.labels;
  const mergedIds=useMergedIds(canMerge&&!library?fitWorkspace:null,viewSession.current);
  const availablePlans=useMemo(()=>workspace&&canMerge?activePlans(controlPlans,workspace):[],[controlPlans,workspace,canMerge]);
  const plannedControlChannels=useMemo(()=>{
    const channels=new Map<string,string[]>();
    for(const plan of availablePlans){
      const names=plan.slots.flatMap(s=>s.parameter?[s.parameter]:[]);
      for(const slot of plan.slots)if(!slot.sample_id)channels.set(slot.id,names);
    }
    return channels;
  },[availablePlans]);
  const reviewPlan=availablePlans.find(p=>p.node_id===reviewNode?.id);
  const newPlan=(parent:string|null)=>{ setError(""); createControls({parent}); };
  const showPlan=(id:string,setup=false)=>{setError("");reviewControls({id,setup});};
  const mergeFrom=canMerge&&!previewActive?showMerge:undefined;
  const hasProject = !!(workspace?.samples.length || blanks.length || removalHistory || reservationHistory ||
    (workspace?.explicit_experiment_hierarchy && workspace.experiment_hierarchy?.nodes.length));
  // Only populations carrying the NCF polygon rule get a compatible summary, including saved projects.
  const [preferNcf, setPreferNcf] = useState(true);
  const hasNcfStats = !!workspace?.statistics.some((s) => s.ncf_156);
  const useNcfStats = preferNcf && hasNcfStats;
  const stats=useStatisticsLayout(useNcfStats);
  const absolute=useAbsolute(tube?.id);
  const plotStats=usePlotStatistics(workspace,tube?.id,preferNcf,absolute.get,absolute.edit,dataBasis);
  const acceptedSample=acceptedWorkspace?.samples.find(item=>item.id===(mainSpecimenOwner?.source_id??acceptedWorkspace.active_id));
  useEffect(()=>{
    if(modal!=='compensation'){setInverseSample(undefined);setQuickCell(undefined);}
    if(modal!=='compensation'&&modal!=='ordinary-aggregate')setMainCompensationPreview(null);
  },[modal]);
  const queue = useRef<LatestPreviewQueue<
      QuickInput & { plot_id: string },
      PlotData
    > | null>(null),
    initialized = useRef(false);
  if (!queue.current)
    queue.current = new LatestPreviewQueue<
      QuickInput & { plot_id: string },
      PlotData
    >(
      bridge.previewCompensation,
      (value) => setPreview(value),
      (failure) => {
        setError(failure instanceof Error ? failure.message : String(failure));
        setPreview(null);
        cancelDraft();
        setPreviewOwner(undefined);
        setEpoch((e) => e + 1);
      },
    );
  useEffect(() => {
    let frame = 0;
    const reveal = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const tile=gridRef.current?.querySelector<HTMLElement>(".plot-tile.active");
        if(!tile||!gridRef.current)return;
        const area=gridRef.current.getBoundingClientRect(),r=tile.getBoundingClientRect();
        // A visible plot may be partially clipped. A click must not scroll its row.
        if(r.bottom<=area.top||r.top>=area.bottom||r.right<=area.left||r.left>=area.right)
          tile.scrollIntoView({block:"nearest",inline:"nearest"});
      });
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    const grid = document.querySelector(".plots-grid");
    if (grid) observer.observe(grid);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [workspace?.active_plot_id,library,tileSize]);
  // An incomplete numeric edit must withdraw both preview streams without
  // remounting the focused input. Explicit cancellation also resets gestures.
  const clearQuickPreview = useCallback(() => {
    cancelDraft();
    queue.current?.cancel();
    setPreview(null);
    setPreviewOwner(undefined);
  }, [cancelDraft]);
  const cancelPreview = useCallback(() => {
    clearQuickPreview();
    setEpoch((e) => e + 1);
  }, [clearQuickPreview]);
  const acceptView = useCallback((next:Workspace) => {
    setWorkspace(next);
    recordImport(previous=>importReceipt(next, previous));
  }, []);
  const run = useCallback(
    async (
      action: () => Promise<Workspace | void>,
      message = "",
      gateEdit?: { plotId: string } | "local" | "quick",
    ): Promise<boolean> => {
      if (lock.current) return false;
      // Local gate edits already require an idle preview. Resetting its epoch here
      // would remount the quick-compensation controls mid-gesture.
      if (!gateEdit) {
        cancelPreview();
        setBusy(true);
      } else if (gateEdit === "quick") {
        // Keep the final frame and controls mounted through the atomic commit.
        // Block competing writes, without switching the sheet to global busy.
        queue.current?.cancel();
        freezeDraft();
      } else if (gateEdit !== "local") setGatePlot(gateEdit.plotId);
      setMenu(undefined);
      lock.current = true;
      setError("");
      setNotice("");
      try {
        const next = await action();
        if (next) acceptView(next);
        if (message) setNotice(message);
        return true;
      } catch (e) {
        if(e instanceof IncompletePaste){
          setWorkspace(e.current);
          const count=e.completed+"/"+e.total;
          setError((locale==="zh-CN"?"粘贴已停止，已应用 "+count+" 项，可逐项撤销。":"Paste stopped. Applied "+count+" edits. Undo each separately. ")+e.message);
        } else setError(e instanceof Error ? e.message : String(e));
        return false;
      } finally {
        lock.current = false;
        if (!gateEdit) setBusy(false);
        else if (gateEdit === "quick") cancelPreview();
        else if (gateEdit !== "local") setGatePlot(undefined);
      }
    },
    [acceptView,cancelPreview,freezeDraft,locale,setGatePlot],
  );
  const [immuneList,startImmune]=useState<ImmuneStart>();
  const [immuneVisible,showImmune]=useState(false);
  const [immuneKey,nextImmune]=useState(0);
  const [wellDrop,dropOnGroup]=useState<GroupDrop>();
  const wellConfirmation=useWellConfirmation(locale==="zh-CN",!!ncf?.library);
  const autosavedWells=useRef(new Set<string>());
  const bindWellSource=(dest:Acquisition,id:string,source:NonNullable<typeof ncf>)=>{
    setOrigins([{id,sample:dest.id,name:dest.name,path:source.name,sha:source.sha}]);
    setSnapshot("");
    setWellUrl(dest.id,source.sha);
  };
  const loadAcquisition=async (dest:Acquisition,file?:File) => {
    const warm=bridge.cachedWells().includes(dest.id);
    const source=ncf;
    if(!source?.library){
      const next=await bridge.reviewAcquisition(dest,wellConfirmation.confirmClose,file);
      if(next&&!warm)await restoreView(next,dest.id);
      return next;
    }
    const id=source.library.key;
    const job:Transfer={name:dest.well+" · "+dest.name,axes:dest.channels.slice(0,2),events:dest.events,
      cancel:new AbortController(),state:{received:0,size:0}};
    try{
      if(source.library.compute && !bridge.cachedWells().includes(dest.id)){
        job.server=true;
        setTransfer(job);
      }
      const next=await bridge.reviewAcquisition(dest,wellConfirmation.confirmClose,undefined,()=>{
        const download=job.server ? {...job,server:false} : job;
        setTransfer(download);
        return readTube({id,size:source.size},dest,download,source.sha);
      },source.library.compute?{key:id,sd:dest.id,sha:source.sha,revision:revisions.current.get(dest.id),
        allowBrowser:source.library.allowBrowser}:undefined,job.cancel.signal);
      if(next){
        if(!warm){
          await restoreView(next,dest.id);
          if(autosavedWells.current.has(dest.id))setToast(locale==="zh-CN"
            ? `已重新打开 ${dest.well}。此前的编辑可从「已保存版本」的自动保存中恢复。`
            : `Reopened ${dest.well}. Recover earlier edits from Saved versions → Autosaves.`);
          else if(job.server&&!bridge.usingServerWell())setToast(locale==="zh-CN"
            ? `服务器繁忙，已在浏览器中载入 ${dest.well} 的全部事件。`
            : `Server busy. Loaded all events for ${dest.well} in this browser.`);
        }
        bindWellSource(dest,id,source);
      }
      return next;
    }catch(err){
      if(!job.cancel.signal.aborted)throw err;
    }finally{setTransfer(null);}
  };
  useEffect(()=>{
    if(!ncf)return;
    const timer=ncf.library?.compute?setInterval(()=>void bridge.keepWellsOpen().catch(e=>setError(String(e))),300000):undefined;
    const warn=(e:BeforeUnloadEvent)=>{if(bridge.hasWellEdits()){e.preventDefault();e.returnValue=true;}};
    window.addEventListener("beforeunload",warn);
    return ()=>{clearInterval(timer);window.removeEventListener("beforeunload",warn);};
  },[]);
  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    if (experimentSession) {
      openExperiment(experimentSession);
      return;
    }
    // Entering the hosted library needs no engine. A transient busy state
    // here would cancel the initial file or saved-version link.
    if(hosted&&!review&&!blankStart&&!ncf&&!ticket&&!localTicket)return;
    void run(async () => {
      if(ncf&&tube)return loadAcquisition(tube);
      if(localTicket) {
        try {
          const file=await receiveLocal(localTicket,locale==="zh-CN");
          if(/\.fcs$/i.test(file.name)){
            showImport({kind:"root",id:null,ordinary:true,initialFile:file});
            return;
          }
          if(/\.ffpack$/i.test(file.name)) {
            showPackage({kind:"open",file});
            return;
          }
          const digest=await fileDigest(file);
          const next=await bridge.readProject(await file.text(),true);
          await restoreView(next);
          recordSource(file,digest,next);
          remember([{kind:"json",file}]);
          setLibrary(false);
          return next;
        } finally {waitForCopy(false)}
      }
      if (ticket) {
        let opened: OpenedProject | undefined;
        try {
          await receiveCopy(ticket,async text=>{
            const next=await bridge.readProject(text);
            if(next.samples.length || next.active_id) throw Error("Expected an empty experiment.");
            await restoreView(next);
            opened=next;
            setLibrary(false);
          },locale==="zh-CN");
          return opened;
        } finally { waitForCopy(false); }
      }
      const initializing = bridge.initializeEmissionAxisPreferences();
      if(review&&!blankStart){
        const [,response]=await Promise.all([initializing,fetch('/review.json')]);
        if(!response.ok)throw Error("Review data unavailable");
        const initial=await bridge.readProject(await response.text());
        await restoreView(initial);
        return initial;
      }
      const current = await initializing;
      return hosted || current.samples.length ? current : bridge.loadDemo(50000);
    });
  }, [run]);
  const sample = workspace?.samples.find((s) => s.id === workspace.active_id),
    active = sample?.plots?.find((p) => p.id === workspace?.active_plot_id),
    selected = sample?.gates?.find((g) => g.id === (active?.selected_gate_id??workspace?.selected_gate)),
    population = sample?.gates?.find(
      (g) => g.id === active?.population_gate_id,
    ),
    scope = selected ?? population;
  const currentPosition=platePosition(sample?.location,plateIndex?.byKey);
  // Switching tubes normally restores the grid. Only an explicit step in
  // the maximized window strip should carry zoom across sample boundaries.
  const thresholdReady=useRef(false);
  const windowJump=useRef<string | undefined>(undefined);
  useLayoutEffect(()=>{
    if(!windowJump.current || windowJump.current!==active?.id)zoom(false);
    windowJump.current=undefined;
    setMenu(undefined);setShowExports(false);
  },[sample?.id]);
  const activeFit=sample&&active?fitViews.get(sample.id,active.id):undefined;
  const plotSelection=usePlotGateSelection({
    sample, active, workspace, onRun:run, fitted:!!activeFit,
    busy:busy||!!gatePlot||previewActive,
    begin:()=>{pin(null);exitViewTool();setTool("select");},
    selectSingle:g=>{if(sample)chooseGate(sample,g);},
    deleteSingle:g=>confirmGateDelete(g),
    deselect:()=>void run(()=>bridge.selectGate(null,active?.id,sample?.id), "", plotEdit(sample?.id)),
  });
  const gateClip = useMemo(()=>sample&&active&&!activeFit&&plotSelection.ids.length
    ? copySelection(active,sample,plotSelection.ids):undefined,[active,sample,activeFit,plotSelection.ids]);
  const explicitGate = plotSelection.picked ? plotSelection.ids[0]??null : active?.selected_gate_id;
  const hasGateTarget=!activeFit&&!!(explicitGate||plotSelection.picked?.length);
  const duplicate = useMemo(() => {
    if(!active||!sample)return;
    // Never reduce an explicit multi-selection to its first member. The same
    // validated clipboard deduplicates linked siblings and rejects mixed owners.
    if(plotSelection.multi&&!activeFit){
      if(!gateClip)return {kind:"blocked"} as const;
      return {kind:gateClip.additional?.length?"gates":"group",item:gateClip} as const;
    }
    return duplicateTarget(active,sample,activeFit?null:explicitGate);
  },[active,sample,activeFit,explicitGate,plotSelection.multi,gateClip]);
  // The spectrum inspector opens by default, but shares its dock with
  // the tree. A manual switch belongs only to the current plot.
  useLayoutEffect(()=>setSpectrumTree(false),[sample?.id,active?.id,active?.kind]);
  const inspectorShown=showProperties||(active?.kind==="spectrum"&&!spectrumTree);
  const treeHidden=hideTree||focusPlot||inspectorShown;
  const outsidePlot=clipboardTarget==="tree"?!treeHidden:!!clipboardTarget?.isConnected;
  const staleSelection=!!plotSelection.picked?.length&&!plotSelection.ids.length;
  const duplicateSelection = () => {
    if (!active || !duplicate || staleSelection) return;
    if (activeFit) { placeFit(activeFit.record,activeFit.display,"create");return; }
    if (duplicate.kind === "plot") void run(() => bridge.duplicatePlot(active.id));
    else if (duplicate.kind === "blocked") setToast(duplicateReason);
    else void run(() => pasteGate(active,duplicate.item));
  };
  const multiGate=applyMany&&sample?.id===applyMany.sampleId?sample.gates.find(g=>g.id===applyMany.gateId):undefined;
  const applyPopulationToAll=async(id:string|null)=>{
    if(!sample||!active||activeFit||lock.current||busy||previewActive||gatePlot)return false;
    const plan=allPopulationTargets(sample,id,plot=>!!fitViews.get(sample.id,plot),
      plot=>appliedLayers.has(layerId(projectionKey(sample,plot))));
    if(!plan) {
      setToast(zh?"无法批量应用，请核对门和对照关联。":"Check the population and linked controls before applying to all plots.");
      return false;
    }
    if(plan.ids.length&&!await run(()=>bridge.setPlotPopulations(sample.id,plan.ids,id)))return false;
    setToast(populationSummary(plan,zh));
    return true;
  };
  const gateBatch=(g:Gate)=>{
    const current=sample?.gates.find(item=>item.id===g.id);
    if(!sample||!current||current.available===false)return;
    const plan=gateBatchTargets(sample,current,id=>!!fitViews.get(sample.id,id),
      plot=>appliedLayers.has(layerId(projectionKey(sample,plot))),zh);
    return {...plan,apply:()=>{
      if(!hosted||busy||lock.current||previewActive||gatePlot||!plan.following.length)return;
      void run(()=>bridge.setPlotPopulations(sample.id,plan.following,current.id));
    }};
  };
  const chooseTargets=(g:Gate)=>{if(sample&&!busy&&!previewActive)setApplyMany({sampleId:sample.id,gateId:g.id})};
  const pickNcf=(destination:Acquisition|null=null)=>{
    pendingTube.current=destination;
    picker.current?.click();
  };
  const showWell=(dest:Acquisition,file?:File)=>{
    if(hosted && window.innerWidth<1000)toggleTree(true);
    if(file)linkFile(file);
    fits.forgetClosed();
    chooseTube(dest);zoom(false);toggleFocus(false);setQuickEnabled(false);copyGate(undefined);
    setTool("select");exitViewTool();
    // Reset the incoming grid after the plots measure, in the same layout pass.
    scroll.current={left:0,top:0};
  };
  const visitWell=async(dest:Acquisition,file=localNcf)=>{
    if(file&&file.size!==ncf!.size)throw Error("File size differs from "+ncf!.name);
    const next=await loadAcquisition(dest,dest.id==="1"?undefined:file);
    if(next)showWell(dest,file);
    return next;
  };
  // Keep the current sample and all of its readouts together until the worker
  // accepts the next one. Preserve the native disabled state under the lock.
  const changeSample=(name:string, load:()=>Promise<Workspace|void>)=>{
    if(lock.current)return;
    loadingSample(name);
    void run(load).finally(()=>loadingSample());
  };
  const moveWell=(dest:Acquisition,file=localNcf)=>{
    if(busy||!ncf||previewActive||lock.current)return;
    if(!ncf.library&&!file&&dest.id!=="1"){pickNcf(dest);return;}
    if(dest===tube&&sample)return;
    // Capture any queued edit while the source worker is still current.
    if(ncf.library && autosave.status?.state==="saving")autosave.retry();
    const source=ncf, id=source.library?.key;
    const cached=id && !file && bridge.cachedWellActivation(dest.id);
    if(cached){
      // No pending export, displacement prompt or import. Update the worker,
      // source binding and accepted view in one turn under the action lock.
      // A render between these updates could autosave a mixed pair.
      void run(async()=>{
        const next=cached();
        cancelPreview();
        bindWellSource(dest,id,source);
        showWell(dest);
        acceptView(next);
      },"","local");
      return;
    }
    changeSample(dest.well+" · "+names.nameFor(dest),()=>visitWell(dest,file));
  };
  const immuneTargets:ImmuneTarget[]=ncf?ncf.samples.map(t=>({
    id:t.id,name:names.nameFor(t),well:t.well,events:t.events,group:t.group,tube:t
  })):(workspace?.samples??[]).map(s=>({
    id:s.id,name:s.name,well:s.location?.well??"",events:s.events,group:s.location?.plate||s.compensation_group||""
  }));
  const currentImmune=immuneList?.session===viewSession.current?immuneList:undefined;
  const launchImmune=(settings:ImmuneStart["settings"],ids:string[])=>{
    startImmune({settings,ids,session:viewSession.current});nextImmune(k=>k+1);
    setModal(null);showImmune(true);
  };
  const navigateImmune=async(t:ImmuneTarget)=>{
    if(t.tube){
      if(t.tube.id===tube?.id)return acceptedWorkspace??undefined;
      return visitWell(t.tube);
    }
    return acceptedWorkspace?.active_id===t.id?acceptedWorkspace:bridge.selectSample(t.id);
  };
  const switchSample=(id:string)=>{
    if(!workspace||id===workspace.active_id||lock.current)return;
    const next=workspace.samples.find(s=>s.id===id);
    if(!next)return;
    changeSample([locationName(next,plateLabels),next.name,id].filter(Boolean).join(" · "),()=>bridge.selectSample(id));
  };
  const blocked=useMemo(()=>dependentGates(sample?.gates??[],active?.id??''),[sample,active]);
  const exportUnavailable=exportUnavailableReason(sample,scope,exportAll,exportRaw);
  const gainOption=hosted && showExports ? appliedGainExport(sample,exportAll?undefined:scope) : undefined;
  const adjustedExport=postExport && !exportRaw ? gainOption : undefined;
  useEffect(() => {
    if(!repeated.current || (active?.kind==="histogram" && repeated.current!=="range" && repeated.current!=="bi-range") || active?.kind==="spectrum"){
      pin(null);
      setTool("select");
    }
    setGateName("");
  }, [workspace?.active_plot_id, active?.kind]);
  // Activating the plot under a zoom/pan drag must not end the tool.
  // Keep it across ordinary plots of this sample, until Esc or tool change.
  useEffect(() => { exitViewTool(); },
    [sample?.id, tube?.id, !!activeFit, active?.kind === "spectrum", active?.visible]);
  // Bars opened on another plot must always be closable from the toolbar.
  const canShowBars=(s:Sample,p:Sample["plots"][number],available?:boolean) =>
    available!==false && p.kind!=="histogram" && p.kind!=="spectrum" && !fitViews.get(s.id,p.id) &&
    s.id===sample?.id && (hosted || p.id===active?.id) && quickPairAvailable(s,p.settings.x,p.settings.y);
  const toggleBarsAvailable=quickEnabled || !!(sample && workspace?.plot_views.some(v=>{
    if (v.sample_id!==sample.id || ((zoomed||focusPlot) && v.id!==active?.id)) return false;
    const plot=sample.plots.find(p=>p.id===v.id);
    return plot && canShowBars(sample,plot,v.data.available);
  }));
  const zh=locale==='zh-CN';
  const fitLocked = !hosted || busy || !!gatePlot || previewActive || !!modal || library;
  const fitEdits = useFitTileEdits({ workspace:acceptedWorkspace, fits, views:fitViews, run, disabled:fitLocked, zh });
  const barsHint = toggleBarsAvailable ? t("app.quick")+" · Alt + Q"
    : (zh?"请选择两个可用的荧光通道":"Select two available fluorescence channels");
  const populationLabel = zh?"自动识别细胞群":"Identify populations";
  const qcLabel = zh?"样本质控":"Sample QC";
  const autoLabel = zh?"自动补偿":"Auto compensation";
  const adjustLabel = zh?"微调系数":"Adjust coefficient";
  const copySelectedGates=()=>{
    copyGate(gateClip);
    setToast(gateClip?(zh?"已复制 "+gateCount(gateClip)+" 个门":"Copied gates · "+gateCount(gateClip))
      :(zh?"选区含不可复制的门":"Selection contains a gate that cannot be copied"));
  };
  // Consume a quick gate shortcut only when the exact selection response is
  // committed. A different sample, plot or later workspace invalidates it.
  const gateShortcut=useRef<{view:Workspace;plot:string;gate:string|null;key:KeyboardEvent}|undefined>(undefined);
  useEffect(() => {
    const pending=gateShortcut.current;
    gateShortcut.current=undefined;
    const handle = (e: KeyboardEvent) => {
      // Native popovers can keep focus on the opener. In that case Escape
      // belongs to the warning, not to the plot or the compensation preview.
      if (document.getElementById("workbench-warnings")?.matches(":popover-open")) return;
      // Plot owns Esc and pointer capture for the entire gate gesture.
      if(dragPreview.gesture.current||document.querySelector("[data-moving-gate]"))return;
      if((e.target as Element)?.closest?.(".ps-grid,.ps-menu")&&!plotTableAction(e))return;
      if(e.isComposing||(e.target instanceof HTMLElement&&e.target.isContentEditable))return;
      if((e.defaultPrevented&&e!==pending?.key)||library||batch||document.querySelector("dialog[open],.plot-axis-menu,.plot-menu"))return;
      if(e.key==="Escape"&&!modal&&hosted&&window.innerWidth<=700&&!showProperties&&(!hideLeft||!hideTree)){
        if((e.target as Element)?.closest?.('input,textarea,[contenteditable],select'))return;
        e.preventDefault();setHideLeft(true);toggleTree(true);return;
      }
      if(e.key==="Escape"&&viewTool&&!modal){exitViewTool();return;}
      if (e.key === "Escape" && !busy && !gatePlot && !lock.current) {
        if((e.target as Element)?.closest?.("#file-explorer"))return;
        if (gateToRename) { setGateToRename(null); return; }
        if (plotSelection.multi && !modal && !menu && !logicalEditor && !gateToDelete && !impact && !kindImpact && !spectrumEditor) {
          plotSelection.clear();return;
        }
        setModal(null);
        setSpectrumEditor(null);
        setImpact(null);
        setKindImpact(null);
        setGateToDelete(null);
        setGateImpact(null);
        if(zoomed&&!modal&&!showProperties&&!previewActive&&tool==="select"&&!pan)zoom(false);
        pin(null);
        setLogicalEditor(null);
        setTool("select");
        exitViewTool();
        showInspector(false);
        cancelPreview();
      }
      if (
        modal ||
        spectrumEditor ||
        impact ||
        kindImpact ||
        gateToRename ||
        gateToDelete ||
        logicalEditor ||
        (e.target as HTMLElement)?.closest(
          "input:not([data-tree-plot-armed]),textarea,select,[contenteditable=true]",
        )
      )
        return;
      if(hosted && !busy && !gatePlot && workspace && sample && !previewActive && !e.repeat){
        if((plotSelection.picked||plotSelection.multi) && (e.target===document.body ||
          (e.target as Element)?.closest(".analysis-workspace,.group-edit,.group-plots"))){
          if(!e.altKey&&!e.ctrlKey&&!e.metaKey&&e.code==="Delete"){
            e.preventDefault();if(!outsidePlot)plotSelection.remove();return;
          }
          if((plotSelection.multi || plotSelection.ids[0]!==selected?.id) && (e.code==="F2" ||
            ["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.code)))return;
        }
        // Closing a tool menu restores its trigger. The compact toolbar and
        // these triggers still control the current plot, unlike the tree and
        // the statistics panel which own their own copy and select commands.
        const fromPlotTools=e.target instanceof HTMLButtonElement &&
          e.target.matches('.studio-tools button, .plot-editing-toolbar button, button[data-plot-tools][aria-expanded="false"]');
        if(active?.kind==="spectrum" && !e.altKey && !e.shiftKey && (e.ctrlKey||e.metaKey) &&
          e.code==="KeyC" && !window.getSelection()?.toString() && (fromPlotTools || e.target===document.body ||
          (e.target as Element)?.closest(".analysis-workspace,.home-default"))) {
          e.preventDefault();
          copyRef.current();
          return;
        }
        if(active&&active.kind!=="spectrum"&&!e.altKey&&(e.ctrlKey||e.metaKey)&&
          (fromPlotTools||e.target===document.body||(e.target as Element)?.closest('.analysis-workspace,.group-edit [data-home-action="select-all"],.home-default'))&&!window.getSelection()?.toString()){
          if(outsidePlot&&["KeyC","KeyV","KeyD"].includes(e.code))return;
          if(activeFit && !e.shiftKey){
            if(e.code==="KeyC"){e.preventDefault();copyRef.current();return;}
            if(e.code==="KeyD"){e.preventDefault();duplicateSelection();return;}
            if(rangeShortcut(e)||["KeyH","KeyB","KeyQ","KeyE","KeyJ","KeyP","KeyR","KeyV","KeyL"].includes(e.code)){
              e.preventDefault();return;
            }
          }
          const command=rangeShortcut(e);
          if(command){e.preventDefault();rangeAction(command);return;}
          if(!e.shiftKey&&e.code==="KeyC"&&tool==="select"){
            e.preventDefault();
            if(hasGateTarget)copySelectedGates();
            else {copyGate(undefined);copyRef.current();}
            return;
          }
          if(!e.shiftKey&&e.code==="KeyV"&&tool==="select"&&clipboard){
            e.preventDefault();
            if(clipboard.axes===signature(active,sample))void run(()=>pasteGate(active,clipboard));
            else setToast(locale==="zh-CN"?"请先匹配通道与坐标尺度":"Match the axes and scales before pasting a gate");
            return;
          }
          if(!e.shiftKey&&e.ctrlKey&&!e.metaKey){
            const mode=gateToolForCode(e.code,active.kind==="histogram");
            if(mode){e.preventDefault();chooseDrawingTool(mode);return;}
            if(e.code==="KeyD"){
              e.preventDefault();
              duplicateSelection();
              return;
            }
            if(e.code==="KeyL"&&sample.gates.length){e.preventDefault();openLogicalEditor(sample);return;}
          }
        }
        if(active&&!activeFit&&selected&&active.selected_gate_id===selected.id&&tool==="select"&&!e.altKey&&!e.metaKey&&!e.ctrlKey&&
            (e.target===document.body||(e.target as Element)?.closest(".analysis-workspace"))){
          if(!zoomTool&&!pan&&isGeometricGate(selected)&&selected.available!==false&&selected.owner_plot_id===active.id&&
             gateMatches(selected,active.settings)&&["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.code)&&
             !(e.target as Element)?.closest("button,[role=slider],[role=menuitem]")){
            const data=workspace.plot_views.find(v=>v.id===active.id&&v.sample_id===sample.id)?.data;
            const root=document.querySelector(".plot-tile.active");
            const w=root?.querySelector(".plot-axis-x")?.getBoundingClientRect().width;
            const h=root?.querySelector(".plot-axis-y")?.getBoundingClientRect().height;
            if(data&&data.available!==false&&h&&w){
              const k=e.shiftKey?10:1;
              const dx=(e.code==="ArrowRight"?1:e.code==="ArrowLeft"?-1:0)*k*(data.bounds[1]-data.bounds[0])/w;
              const dy=(e.code==="ArrowUp"?1:e.code==="ArrowDown"?-1:0)*k*(data.bounds[3]-data.bounds[2])/h;
              if(selected.shape.type==="range"&&!dx)return;
              e.preventDefault();void commitGate(active.id,()=>bridge.setGate(selected.id,{shape:translateShape(selected.shape,dx,dy)}));return;
            }
          }
          if(e.code==="Delete"&&!outsidePlot&&plotSelection.ids[0]===selected.id&&selected.can_delete!==false){e.preventDefault();confirmGateDelete(selected);return;}
          if(e.code==="F2"&&selected.can_rename!==false){e.preventDefault();
            if(isLogicalGate(selected))openLogicalEditor(sample,selected);
            else renameGate(selected);
            return;
          }
        }
        if(e.altKey && !e.ctrlKey && !e.metaKey && (e.code==="KeyJ"||e.code==="KeyK"||e.code==="KeyM")){
          e.preventDefault();
          if(e.shiftKey && e.code==="KeyJ"){
            if(canBatchQc && fitWorkspace)openBatchQc(fitWorkspace.samples.map(s=>s.id));
          }else if(e.shiftKey && e.code==="KeyM" && !sample.fcs_only_unmixed && !sample.auto_compensation){
            openModal("auto-match");
          }else if(!e.shiftKey && e.code==="KeyJ")openModal("smart-qc");
          else if(!e.shiftKey && !sample.fcs_only_unmixed)openModal(e.code==="KeyM"?"auto-preview":"smart-comp");
          return;
        }
        if(!e.ctrlKey&&!e.altKey&&!e.metaKey&&!e.shiftKey&&(e.key==="F3"||e.key==="F4")){
          e.preventDefault();
          advanceRef.current(e.key==="F4");
          return;
        }
        // In the experiment manager +/− walks samples. On a plot the same
        // shortcut belongs to zoom. Never override the browser in a text field.
        const onTree = (e.target as Element)?.closest?.("#experiment-manager");
        let sampleStep = e.shiftKey ? 0 : e.code==="BracketLeft" ? -1 : e.code==="BracketRight" ? 1 : 0;
        if (onTree && !sampleStep) {
          if (["Equal","NumpadAdd"].includes(e.code) || e.key==="+") sampleStep=1;
          if (["Minus","NumpadSubtract"].includes(e.code) || e.key==="-") sampleStep=-1;
        }
        if(e.ctrlKey && !e.altKey && !e.metaKey && sampleStep){
          e.preventDefault();
          if(!copyLoading)stepSample(sampleStep)?.();
          return;
        }
        if(e.ctrlKey!==e.altKey&&!e.metaKey&&!e.shiftKey&&e.code==="KeyT"&&thresholdReady.current){
          e.preventDefault();openModal("threshold-preview");return;
        }
        // Tree rows handle creation locally. Disabled or unrelated rows must
        // never create or convert a plot in the previously active sample.
        if ((e.ctrlKey || e.altKey) && /^Digit[1-6]$/.test(e.code) &&
            (e.target as HTMLElement)?.closest(".experiment-tree")) return;
        if ((e.ctrlKey || e.altKey) && /^Digit[1-6]$/.test(e.code) &&
            (e.target as HTMLElement)?.closest(".gate-manager,.population-grid,.tree-context")) return;
        const newKind = gatePlotShortcut(e);
        if(newKind){
          e.preventDefault();
          // Local gate commands use a single explicit selection. Never infer a
          // child from the plotted parent or reduce a group to its first gate.
          const canvas = e.target===document.body || (e.target as Element)?.closest(".plot-tile.active");
          if(canvas && !outsidePlot && active && !activeFit && tool==="select" && hasGateTarget){
            if(!plotSelection.multi && !staleSelection && plotSelection.gates.length===1)
              create(sample.id,plotSelection.gates[0],newKind);
            return;
          }
          if(newKind==="djf"||newKind==="proliferation")beginFit(newKind,"create");
          else create(sample.id,undefined,newKind);
          return;
        }
        if(e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&/^Digit[56]$/.test(e.code)){
          e.preventDefault();beginFit(e.code==="Digit5"?"djf":"proliferation","convert");return;
        }
        if(active && active.kind!=="spectrum" && e.altKey && !e.ctrlKey && !e.metaKey && /^Digit[1-4]$/.test(e.code)){
          e.preventDefault();
          const kind=(["scatter","density","histogram","contour"] as const)[Number(e.code.at(-1))-1];
          if(!active.allowed_kinds||active.allowed_kinds.includes(kind))changeKind(kind);
          return;
        }
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.repeat && !busy && toggleBarsAvailable && e.code === "KeyQ") {
        e.preventDefault();
        if (gatePlot) return;
        toggleQuick();
      }
      const fileKey=fileShortcut(e);
      if (fileKey==="Ctrl O") {
        e.preventDefault();
        if (gatePlot || previewActive || reportEdit || e.repeat || busy || transfer || pendingReportReturn) return;
        if(ncf?.library||experimentSession)window.open("/","_blank","noopener");else if(ncf)pickNcf();else {
          if("__TAURI_INTERNALS__" in window)void run(bridge.importFiles);
          else showImport({kind:"root",id:null,ordinary:true,allowProject:hosted});
        }
      }
      if (fileKey==="Ctrl S") {
        e.preventDefault();
        if (!e.repeat && !busy && !transfer && !gatePlot && !previewActive && !reportEdit && !pendingReportReturn && hasProject) saveShortcut.current();
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey &&
          (e.key.toLowerCase() === "z" || e.key.toLowerCase() === "y")) {
        e.preventDefault();
        const redo = e.shiftKey || e.key.toLowerCase() === "y";
        historyCommand(redo);
      }
    };
    if(pending && pending.view===acceptedWorkspace && active?.id===pending.plot && (selected?.id??null)===pending.gate &&
       active.selected_gate_id===pending.gate && pending.key.target===document.activeElement && !lock.current)
      handle(pending.key);
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, [
    busy,
    gatePlot,
    batch,
    hideLeft,hideTree,plotSelection,outsidePlot,clipboard,selected,active,activeFit,tube,localNcf,library,zoomed,showProperties,previewActive,tool,pan,viewTool,analysisPrefs,useNcfStats,
    origins,inventory,transfer,pendingReportReturn,copyLoading,removalHistory,reservationHistory,fitEdits,layout,blanks,plateIdentities,acceptedWorkspace,
    snapshot,
    locale,
    modal,
    spectrumEditor,
    impact,
    kindImpact,
    gateToRename,
    workspace,
    reportEdit,
    previewActive,
    gateToDelete,
    logicalEditor,
    quickEnabled,toggleBarsAvailable,canBatchQc,fitWorkspace,qcPlate,
    sample,
    run,
    cancelPreview,
    t,
  ]);
  // Clicking a title selects the plot itself. Limit that override to the
  // accepted activation response so a later gate click can duplicate a gate.
  const titleActivation=useRef<Workspace|null>(null);
  useLayoutEffect(()=>{
    if(titleActivation.current===acceptedWorkspace && acceptedWorkspace && active?.selected_gate_id)
      plotSelection.pick([]);
    titleActivation.current=null;
  },[acceptedWorkspace]);
  const activation=useRef<{id:string;title:boolean;done:Promise<boolean>}|null>(null);
  const activate = (id: string, title=false) => {
    if (activation.current) { activation.current.id=id; activation.current.title=title; return; }
    if (lock.current||previewActive)return;
    if (workspace?.active_plot_id===id) {
      if(title && (active?.selected_gate_id || plotSelection.picked?.length)) plotSelection.pick([]);
      return;
    }
    const done=run(async()=>{
      let target=id;
      let next=await bridge.activatePlot(target);
      while(activation.current && target!==activation.current.id){
        target=activation.current.id;
        try { next=await bridge.activatePlot(target); }
        catch(error) { setWorkspace(next); throw error; }
      }
      if (activation.current?.title && next.active_plot_id===target) titleActivation.current=next;
      if (dataBasis && next.active_id===dataBasis.active_id &&
          next.plot_views.length===dataBasis.plot_views.length &&
          next.plot_views.every((v,i)=>v.id===dataBasis.plot_views[i].id &&
            v.sample_id===dataBasis.plot_views[i].sample_id && v.data===dataBasis.plot_views[i].data))
        activationBases.current.set(next,dataBasis);
      return next;
    },"","local");
    activation.current={id,title,done};
    void done.finally(()=>{if(activation.current?.done===done)activation.current=null});
  };
  const jumpWindow=(id:string)=>{
    if(lock.current || previewActive || activation.current || !workspace || id===active?.id)return;
    const target=workspace.plot_views.find(v=>v.id===id);
    if(!target || !includesWindow(windows,target,sample?.id,active?.id))return;
    if(zoomed && target.sample_id!==sample?.id)windowJump.current=id;
    activate(id);
  };
  useLayoutEffect(()=>{
    if(!busy)windowJump.current=undefined;
  },[busy,active?.id]);
  // Keep slider elements mounted when a gesture starts in another tile.
  // The worker processes activation before resolving that plot's slider.
  const sliderTarget=useRef("");
  const armSlider=(id:string)=>{
    if(!hosted||!quickEnabled||lock.current||previewActive||active?.id===id||sliderTarget.current===id)return;
    sliderTarget.current=id;
    void bridge.activatePlot(id).then(w=>{
      if(sliderTarget.current===id)setWorkspace(w);
    }).catch(e=>setError(String(e))).finally(()=>{if(sliderTarget.current===id)sliderTarget.current=""});
  };
  const openAggregate=(id:string,tab:import('./CompensationView').MatrixTab='spillover')=>{
    if(lock.current||!acceptedWorkspace?.ordinary_specimens?.some(s=>s.id===id&&s.donors.length))return;
    cancelPreview();
    setError("");
    setAggregateSpecimenId(id);
    setAggregateTab(tab);
    setMainCompensationPreview(null);
    setModal('ordinary-aggregate');
  };
  const openOrdinarySetup=(node_id:string)=>void run(async()=>{const opened=await bridge.openOrdinarySpecimen(node_id);setOrdinaryEditor({node_id,opened});setModal('ordinary-specimen');});
  const mutateOrdinarySetup=async(action:()=>Promise<Workspace>)=>{
    if(!ordinaryEditor)return false;const node_id=ordinaryEditor.node_id;
    if(!await run(action))return false;
    const reopened=await run(async()=>{const opened=await bridge.openOrdinarySpecimen(node_id);setOrdinaryEditor({node_id,opened});});
    if(!reopened)setModal(null);return reopened;
  };
  const openOrdinaryDonor=(id:string)=>{void run(()=>bridge.selectSample(id)).then(ok=>{if(ok){setMainSpecimenOwner(undefined);setMainCompensationPreview(null);setModal('compensation');}});};
  const openModal = (next: typeof modal,specimenId?:string, target?:CompTarget) => {
    if (lock.current) return;
    setCompTarget(target);
    setQcInput(undefined);
    startControls(undefined);
    const owner=next==='spectral-specimen'?(specimenId??sample?.spectral_control?.specimen_id):undefined;
    cancelPreview();
    setError("");
    const show=()=>{setMainSpecimenOwner(undefined);setInitialSpecimenId(next==='spectral-specimen'?owner:undefined);setModal(next);};
    if(owner)void run(()=>bridge.recordSpecimenStainRanges(owner)).then(ok=>{if(ok)show();});
    else show();
  };
  // Use the same lock as drawing on this sample. Switching samples or
  // resolving an active preview still needs the full workspace transition.
  const plotEdit = (sampleId?:string|null, plotId=active?.id) =>
    hosted && plotId && sampleId===sample?.id && !previewActive ? {plotId} : undefined;
  const create = (sampleId?: string, gate?: Gate, requestedKind?: GatePlotKind, sourcePlotId?: string) => {
    const target = workspace?.samples.find(
      (s) => s.id === (sampleId ?? sample?.id),
    );
    if (requestedKind === "djf" || requestedKind === "proliferation") {
      if (!target || busy || lock.current || previewActive || gatePlot || reportEdit) return;
      // Fit placement owns a separate preview and commits a host plot only on
      // confirmation. Start from this gate's plot, never an unrelated active fit.
      const child = gate && gateChildPlot(target, gate.id, "histogram", newPlotFamily);
      const owner = target.plots.find(p => p.id === (sourcePlotId ?? target.active_plot_id));
      // Focused plot shortcuts use the plotted population and X channel. A
      // gate selected *inside* that plot is a different, explicit tree target.
      const population = sourcePlotId ? owner?.population_gate_id : gate?.id;
      const channel = child?.settings?.x ?? owner?.settings.x ?? 0;
      if ((sourcePlotId && !owner) || (population && !target.gates.some(g => g.id === population && g.available !== false)) ||
          (gate && !child) || !target.channels[channel] || target.unavailable_channels?.[channel] != null) {
        setToast(zh ? "门或其通道不可用" : "Gate or source channels unavailable");
        return;
      }
      const initial = resetInput({kind:requestedKind, sample_id:target.id, gate_id:population??null, channel, bins:128});
      const open = () => {
        setFitTarget({mode:"create", sample:target.id, initial});
        fits.begin();
        setAnalysisKind(requestedKind);
        openModal("advanced");
      };
      if (target.id === sample?.id) open();
      else void run(() => bridge.selectSample(target.id)).then(ok => { if (ok) open(); });
      return;
    }
    // Toolbar creation can continue a single selected gate on the active
    // canvas. A sample command or a multi-selection has no implicit parent.
    const selectedGate = analysisPrefs.suggestGateAxes && !sampleId && !sourcePlotId &&
      !activeFit && !outsidePlot && active?.kind !== "histogram" && requestedKind !== "histogram" &&
      hasGateTarget && !plotSelection.multi && plotSelection.gates.length === 1 &&
      plotSelection.gates[0].available !== false
      ? plotSelection.gates[0] : undefined;
    const candidate = gate ?? selectedGate;
    const suggestion = analysisPrefs.suggestGateAxes && candidate && target
      ? suggestedGatePlot(target,candidate.id,requestedKind,newPlotFamily,analysisPrefs.fluorescenceScale)
      : undefined;
    const child = suggestion ?? (gate && target && gateChildPlot(target,gate.id,requestedKind,newPlotFamily));
    if (gate && !child) {
      setToast(zh ? "门或其通道不可用" : "Gate or source channels unavailable");
      return;
    }
    const owner = target?.plots.find((p) => p.id === target.active_plot_id);
    const kind=child?.kind??requestedKind??owner?.kind??'density';
    let number=(target?.plots.length??0)+1;
    while(target?.plots.some(p=>p.name==='Plot '+number))number++;

    void run(() =>
      bridge.createPlot({
        ...(hosted?{name:'Plot '+number}:{}),
        sample_id: sampleId ?? sample?.id,
        kind,
        // Missing or ambiguous channels keep the normal parameter picker.
        // Its default population must not replace the selected gate.
        ...(!child && selectedGate ? {population_gate_id:selectedGate.id} : {}),
        ...(hosted&&kind==="contour"?{contour_percent:analysisPrefs.contour,show_outliers:analysisPrefs.outliers}:{
          ...(!child&&!requestedKind&&owner?.contour_percent?{contour_percent:owner.contour_percent}:{}),
          ...(!child&&!requestedKind&&owner?.show_outliers===false?{show_outliers:false}:{})
        }),
        ...(child ?? (kind==='spectrum'&&owner
          ? {settings:owner.settings,spectrum:owner.spectrum,population_gate_id:sampleId&&sampleId!==sample?.id?null:active?.population_gate_id??null}
          : {parameter_selection:newPlotFamily,axis_initialization:'references' as const})),
      },target),
      "",
      plotEdit(target?.id, gate?.owner_plot_id ?? owner?.id),
    );
  };
  const chooseGate = (s: Sample, g: Gate, showExport = false) => {
    void run(async () => {
      if (g.owner_plot_id && workspace?.active_plot_id !== g.owner_plot_id)
        await bridge.activatePlot(g.owner_plot_id);
      else if (s.id !== workspace?.active_id) await bridge.selectSample(s.id);
      const next = await bridge.selectGate(g.id, g.owner_plot_id ?? undefined, s.id);
      if (showExport) {
        const plot = next.samples.find(item=>item.id===s.id)?.plots.find(p=>p.id===next.active_plot_id);
        if (next.active_id===s.id && (plot?.selected_gate_id??next.selected_gate)===g.id) {
          setExportAll(false);
          setExportRaw(false);
          setShowExports(true);
        } else setToast(locale==="zh-CN"?"请重新选择要导出的门":"Select the gate to export again");
      }
      return next;
    }, "", plotEdit(s.id, g.owner_plot_id ?? undefined));
  };
  const openLogicalEditor=(s:Sample,g?:Gate)=>{if(lock.current)return;cancelPreview();setError('');setLogicalEditor({sampleId:s.id,gate:g&&isLogicalGate(g)?g:undefined});};
  const renameGate = (gate: Gate, name = gate.name) => {
    if (lock.current || gate.can_rename === false) return;
    if (previewActive) cancelPreview();
    setError("");
    setRenameDraft(name);
    setGateToRename(gate);
  };
  const confirmGateDelete=(g:Gate)=>void run(async()=>{const result=await bridge.gateDeleteImpact(g.id);setGateImpact(result);setGateToDelete(g);});
  const changeKind = (kind: PlotKind, plot=active, settings?:import("./types").PlotSettings) => {
    if (lock.current || !plot || (plot.allowed_kinds && !plot.allowed_kinds.includes(kind))) return;
    const fitted=activeFit && plot.id===activeFit.plot;
    if (fitted && kind === plot.kind) { restoreFitPlot();return; }
    if (kind === plot.kind) return;
    pin(null);
    setTool("select");
    cancelPreview();
    if(kind==='spectrum'&&sample){setSpectrumEditor({sampleId:sample.id,plotId:plot.id});return;}
    void run(async () => {
      if(plot.id!==active?.id)setWorkspace(await bridge.activatePlot(plot.id));
      const result = await bridge.plotKindImpact(plot.id, kind);
      if (result.requires_confirmation) { setKindImpact({...result,targetSettings:settings}); return; }
      const next=await bridge.setPlot(plot.id, {kind,...(settings?{settings}:{})});
      if(fitted)restoreFitPlot();
      return next;
    });
  };
  const shiftPlot = (delta: number) => {
    if (!sample || !active) return;
    const ids = [...sample.plots]
        .sort((a, b) => a.order - b.order)
        .map((p) => p.id),
      i = ids.indexOf(active.id),
      j = i + delta;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    void run(() => bridge.reorderPlots(sample.id, ids), "", hosted && !previewActive ? "local" : undefined);
  };
  const editOn=(id:string,action:()=>Promise<Workspace>,local=false)=>run(async()=>{
    const activated=id!==active?.id ? await bridge.activatePlot(id) : undefined;
    if(activated&&!local)setWorkspace(activated);
    try {return await action();}
    catch(error){
      if(activated&&local)setWorkspace(activated);
      throw error;
    }
  },"",local?"local":undefined);
  // Activation may calculate the previous selection's full statistics. Start
  // it during a captured draw, keeping the old view until the edit commits.
  type ActivationResult={view:Workspace}|{error:unknown};
  const preparing=useRef<{
    plotId:string; stop:()=>void; result?:ActivationResult; ready:Promise<ActivationResult>;
  } | null>(null);
  const prepareGate=(plotId:string,pointerId:number)=>{
    if(lock.current||sliderTarget.current||!active||active.id===plotId||previewActive)return;
    lock.current=true;
    const events=new AbortController();
    const ready=bridge.activatePlot(plotId).then(view=>({view}),error=>({error}));
    const entry={plotId,ready,stop:()=>events.abort()};
    preparing.current=entry;
    void ready.then(result=>{if(preparing.current===entry)preparing.current.result=result;});
    // A cancelled or undersized draw must not change the engine's selection.
    const cancel=(event:Event)=>{
      if(preparing.current!==entry||("pointerId" in event&&event.pointerId!==pointerId))return;
      entry.stop();
      preparing.current=null;
      lock.current=false;
      void run(async()=>{
        const result=await ready;
        if("error" in result)throw result.error;
        try {return await bridge.activatePlot(active.id);}
        catch(error){setWorkspace(result.view);throw error;}
      },"",{plotId});
    };
    const options={capture:true,signal:events.signal};
    window.addEventListener("lostpointercapture",cancel,options);
    window.addEventListener("pointercancel",cancel,options);
    window.addEventListener("blur",cancel,{signal:events.signal});
  };
  useEffect(()=>()=>preparing.current?.stop(),[]);
  const commitGate = (plotId:string,edit:()=>Promise<Workspace>)=>{
    const entry=preparing.current;
    if(entry){
      if(entry.plotId!==plotId)return Promise.resolve(false);
      entry.stop();
      preparing.current=null;
      lock.current=false;
    }
    return run(async()=>{
      const activateFirst=plotId!==active?.id||!!sliderTarget.current;
      sliderTarget.current="";
      const prepared=entry ? entry.result ?? await entry.ready : undefined;
      if(prepared&&"error" in prepared)throw prepared.error;
      const activated=prepared?.view??(activateFirst?await bridge.activatePlot(plotId):null);
      try {return await edit();}
      catch(error){
        if(activated)setWorkspace(activated);
        throw error;
      }
    },"",{plotId});
  };
  const changeAxes=(s:Sample,p:Sample["plots"][number],commit?:(apply:()=>Promise<Workspace>)=>void):import("./PlotAxes").AxisActions["apply"]=>
    async (settings,ranges,logicle,display)=>{
      const retarget=p.settings.x!==settings.x||p.settings.y!==settings.y;
      const linked=hosted && analysisPrefs.synchronizeScale;
      const affected=hosted ? gatesForScaleEdit(s,p,settings,linked,ranges,logicle,display) : [];
      if(affected.length){
        const warning=retarget
          ? (zh?"更换参数会将此图已有的门应用到新通道，门内事件、子群和统计可能改变。":"Changing channels retargets existing gates and can change membership, descendants and statistics.")
          : linked
          ? (zh?"同步坐标轴可能改变关联图的变换、门内事件、子群和统计。":"Synchronizing scales can change gate membership, descendants and statistics on linked plots.")
          : (zh?"更改变换可能改变门内事件、子群和统计。":"Changing the scale can change gate membership, descendants and statistics.");
        if(!await askConfirmation(s.name+" · "+p.name+"\n"+warning+"\n"+affected.map(g=>g.name).join(", "), {
          zh, title:zh?"核对受影响的门":"Review affected gates",
          action:zh?"应用更改":"Apply changes"
        })) return false;
      }
      const apply=async()=>{
        const session=overlaySession.current;
        const previous=logicle&&!retarget&&appliedLayers.size ? layerId(projectionKey(s,p)) : undefined;
        const before=previous && appliedLayers.get(previous);
        const next=await bridge.setPlotAxes(p.id,settings,ranges,logicle,display,hosted?linked:undefined);
        if(previous && before && session===overlaySession.current){
          const config=overlayAfterBi(next,s,p,before);
          if(config){
            const id=layerId(config.key);
            // Keep the old projection for undo and respect an existing edit at the destination.
            updateOverlays(old=>old.get(previous)===before&&!old.has(id)?new Map(old).set(id,config):old);
          }
        }
        return next;
      };
      if(commit)return commit(apply);
      // Keep the final projection on screen until the worker accepts it.
      // A viewport drag still owns the write lock, but must not disable the
      // entire workspace or publish an intermediate plot activation.
      const viewportOnly=!!display && settings===p.settings && !logicle && !ranges &&
        !previewActive && !affected.length && s.id===sample?.id;
      if(!await editOn(p.id,apply,viewportOnly))return false;
    };
  const applyGate=(source:Sample,id:string,target:string)=>{
    if(!hosted||busy||previewActive||!source.gates.some(g=>g.id===id&&g.available!==false))return;
    const destination=source.plots.find(plot=>plot.id===target);
    if(!destination||destination.kind==="spectrum"){
      setError(zh?"请选择同一样本的普通图":"Choose a plot in the same sample");return;
    }
    const fitted=fitViews.get(source.id,target);
    if(fitted){fitEdits.gate(fitted,id);return;}
    if(dependentGates(source.gates,target).has(id)){
      setError(zh?"不能使用依赖本图的门":"The gate depends on this plot");return;
    }
    void editOn(target,()=>bridge.setPlotPopulation(target,id));
  };
  const draw = (shape: Shape,plot:Sample['plots'][number]) => {
    if (plot.kind==='spectrum') return;
    return commitGate(plot.id,() =>
      bridge.addGate({
        plot_id: plot.id,
        name: gateName.trim() || `P${((workspace?.samples.find(s=>s.plots.some(q=>q.id===plot.id)))?.gates.length ?? 0) + 1}`,
        parent_id: plot.population_gate_id,
        shape,
      }).then(createdGates),
    ).then((ok) => {
      if (ok) {
        if(!repeated.current)setTool("select");
        setGateName("");
      }
    });
  };
  const analysisWorkspace = useMemo(()=>
    workspace && active
      ? {
          ...workspace,
          selected_gate: active.selected_gate_id ?? active.population_gate_id,
          settings: active.settings,
        }
      : workspace,[workspace,active]);
  const reportMembers=useMemo(()=>renderingScope&&workspace?
    new Set(scopeMembers(workspace,renderingScope.key).map(s=>s.id)):undefined,[workspace,renderingScope]);
  const allViews = (workspace?.plot_views ?? []).filter(v=>
    !hosted || !!batchReport || reportMembers?.has(v.sample_id) || includesWindow(windows,v,sample?.id,active?.id));
  const comparing = hosted && compare && allViews.some(view=>view.sample_id!==sample?.id);
  const plotPosition = (owner:Sample)=>platePosition(owner.location,plateIndex?.byKey)?.short ||
    locationName(owner,plateLabels) || owner.id;
  const {display,update,auto}=useDisplay(hosted,hideTree||focusPlot,!!active&&inspectorShown,tileSize);
  const restoredWell=!!sample?.location&&!!sample.plots?.some(p=>/^ncf-\d+-p\d+$/.test(p.id));
  useLayoutEffect(()=>{
    const grid=gridRef.current;
    if(!grid||!hosted)return;
    const resize=new ResizeObserver(([{contentRect:{width}}])=>{
      const minimum=tileSize||(display.comfortable?350:225);
      const maximum = !tileSize ? 3 : tileSize < 280 ? 5 : 4;
      setStudioColumns(Math.max(1,Math.min(maximum,Math.floor((width+5)/(minimum+5)))));
    });
    resize.observe(grid);
    return ()=>resize.disconnect();
  },[library,copyLoading,tileSize,display.comfortable]);
  const columns=display.columns||(hosted?studioColumns:((ncf||restoredWell)?auto:Math.min(auto,Math.max(1,allViews.length))));
  const squareSheet=hosted;
  const tiled=squareSheet&&!zoomed&&!focusPlot;
  const appearance=useAppearance(workspace?.samples.flatMap(s=>s.plots)??[],workspace,tube?.id,analysisPrefs);
  const gateStyles=useGateStyles(workspace,tube?.id,appearance.get);
  const createdGates=display.colorNewGates ? undefined : gateStyles.blackDefaults;
  const resetLayout=()=>{
    resetPanels(n=>n+1);
    viewInstrument(undefined);showAll(false);
    setHideLeft(window.innerWidth<=700);collapseCommands(false);setShowStatus(false);closeCommands();
    const body=gridRef.current?.closest<HTMLElement>(".workbench-body");
    body?.querySelector<HTMLElement>(".analysis-workspace")?.style.removeProperty("--cg-dock");
    body?.style.removeProperty("--ff-left");body?.style.removeProperty("--ff-right");
    body?.querySelectorAll<HTMLElement>(".studio-left,#experiment-manager").forEach(panel=>panel.style.removeProperty("--studio-split"));
    toggleTree(window.innerWidth<1000);toggleFocus(false);zoom(false);exitViewTool();showInspector(false);
    filePanel.reset();setBottomTab("gates");expandDock(false);sizeTiles(hosted ? defaultTile : 0);update({columns:0});showPlate(undefined);
  };
  const patchOptions=(patch:Partial<typeof analysisPrefs>)=>{
    if(workspace && ((patch.dilution!==undefined && patch.dilution!==analysisPrefs.dilution) ||
        (patch.unit!==undefined && patch.unit!==analysisPrefs.unit))) {
      absolute.pinDefaults(workspace.samples,analysisPrefs);
    }
    changePrefs(saveOptions({...analysisPrefs,...patch}));
  };
  const accountSettings=useRef<() => void>(null);
  const openAccount=hosted && spaceId && !review ? ()=>accountSettings.current?.() : undefined;
  const settings=<WorkspaceSettings studio={hosted} accountRef={openAccount ? accountSettings : undefined} onAbsolute={sample&&!busy&&!previewActive?()=>absolute.edit(sample.id):undefined} options={analysisPrefs} changeOptions={patchOptions} withHeader={plotStats.withHeader} setWithHeader={plotStats.setWithHeader} appearance={appearance.base} onAppearance={appearance.defaults}
    plotTitles={()=>({
      state:appearance.titleState(),
      setVisible:(visible,resetDisplay)=>appearance.showTitles(visible,true,resetDisplay),
      preview:sample&&active?caption(activeFit?{...active,population_gate_id:activeFit.record.input.gate_id}:active,sample,workspace,analysisPrefs,zh):undefined,
    })}
    onResetLayout={resetLayout} display={display} update={update} family={newPlotFamily} busy={busy}
    onFamily={next=>{setNewPlotFamily(next);rememberNewPlotFamily(next)}}/>;
  // A minimized last plot no longer has a title bar from which to restore the grid.
  useLayoutEffect(()=>{if(zoomed&&!active)zoom(false);},[zoomed,active?.id]);
  const maximize=async(id:string)=>{
    if(previewActive)return;
    if(id!==active?.id)activate(id);
    const pending=activation.current;
    if(pending?.id===id){if(!await pending.done||pending.id!==id)return}
    else if(busy||id!==active?.id)return;
    toggleZoom();
  };
  const shown = !renderingScope&&!batchReport&&(focusPlot||zoomed) && active ? allViews.filter(view=>view.id===active.id) : allViews,
    impactSample = workspace?.samples.find((s) => s.id === gateImpact?.sample_id);

  const layerId=(key:string)=>overlayKey(tube?.id,key);
  const recent=useRecentEvents(
    hosted && !library && view===linkedWorkspace ? dataBasis : null,
    allViews, shown, locale==="zh-CN", tube?.id,
    (s,p)=>!!fitViews.get(s.id,p.id) || appliedLayers.has(layerId(projectionKey(s,p))),
  );
  const visible=recent.rendered && recent.rendered!==dataBasis
    ? shown.map(v=>{
        const item=recent.rendered!.plot_views.find(row=>row.id===v.id && row.sample_id===v.sample_id);
        return item && item.data!==v.data ? {...v,data:item.data} : v;
      }) : shown;
  const tileWidth=usePlotWidth();
  const tileScale=plotScale(tileSize,active && visible.length ? tileWidth.width : 0);
  const reducedTile=compactTile(tileScale.pixels);
  const smallTiles=tiled && tileScale.pixels>0 && tileScale.pixels<230;
  const motionBasis=candidate ?? (recent.rendered && recent.rendered!==dataBasis ? recent.rendered : linkedWorkspace);
  const eventInk=useEventColors(recent.pending ? null : recent.rendered,
    visible,appearance.get,gateStyles.styles,gateStyles.orders,candidate);
  // Drafts feed drawing and readouts only. Tools, exports and persistence
  // always refer to the accepted workspace and never read a preview.
  const dragFrame=dragPreview.frame;
  const draft=dragFrame?.result ?? readout ?? undefined;
  const draftGates=draft?.samples.find(s=>s.id===sample?.id)?.gates;
  const draftSample=useMemo(()=>sample&&draftGates?{...sample,gates:draftGates}:sample,[sample,draftGates]);
  const previewGates=useMemo(()=>readout && draftGates ? new Map(draftGates.map(g=>[g.id,g])) : undefined,[draftGates,readout]);
  const displayScope=draftGates?.find(g=>g.id===scope?.id)??scope;
  const scopeText=draftSample && scopeSummary(draftSample,displayScope,zh,formatAvailableNumber);
  const draggedGate=draftGates?.find(g=>g.id===dragFrame?.id);
  const dragLabel=!dragFrame?undefined:dragFrame.status==="unavailable"?
    (zh?"松开后计算 · 当前为已提交结果":"Recalculate on release · committed values"):
    dragFrame.status==="waiting"?(zh?"计算预览中 · 当前为已提交结果":"Calculating · committed values"):
    dragFrame.status==="updating"?(zh?"上次预览 · 更新中":"Previous preview · updating"):
    dragFrame.status==="applying"?(zh?"预览 · 正在提交":"Preview · applying"):(zh?"预览":"Preview");
  const dragHint=dragLabel && [dragLabel,draggedGate && (draggedGate.name+" "+formatAvailableNumber(draggedGate.count,draggedGate.available,0)),zh?"Esc 取消":"Esc cancels"].filter(Boolean).join(" · ");
  const sampleStatus=loading && !transfer && !wellConfirmation.dialog
    ? (zh?"正在载入":"Loading")+" · "+loading+"…"
    : recent.pending ? (zh?"载入最近事件…":"Loading recent events…")
    : eventInk.pending ? (zh?"门着色中…":"Coloring gates…") : undefined;
  const loadingNote=sampleStatus && <span className="loading-sample" role="status" title={sampleStatus}>{sampleStatus}</span>;
  const canPreviewGates=hosted&&!previewActive&&!busy&&!recent.pending&&!eventInk.pending&&!mainCompensationPreview;
  const button = (key: string, action: () => void, disabled = false) => (
    <button
      className="button compact"
      disabled={busy || disabled}
      onClick={action}
    >
      {t(key)}
    </button>
  );
  // These controls bypass run(). Don't let them capture stale statistics or
  // remount the edited plot while its worker command is still in flight.
  const whenIdle = (action: () => void) => ({
    "aria-disabled": gatePlot || dragFrame ? true : undefined,
    onClick: () => { if (!lock.current&&!dragPreview.gesture.current) action(); },
  });
  const toggleQuick = () => {
    cancelPreview();
    setQuickEnabled(v => !v);
  };
  const historyTitle = (redo:boolean) => {
    if (reservationDirection(redo)) return [t(redo?"edit.redo":"edit.undo"),zh?"移除预排":"Remove reservations"].join(" · ");
    if(redo ? fitEdits.redo : fitEdits.undo)
      return [t(redo?"edit.redo":"edit.undo"),zh?"图上拟合":"Fit on plot"].join(" · ");
    if (removalDirection(redo) && removalHistory) {
      const labels = zh
        ? {specimenBundle:"粘贴标本模板",bundle:"粘贴样本模板",events:"删除事件",sample:"删除样本",specimen:"删除标本",group:"删除组"}
        : {specimenBundle:"Paste specimen template",bundle:"Paste sample template",events:"Delete events",sample:"Delete sample",specimen:"Delete specimen",group:"Delete group"};
      return [t(redo?"edit.redo":"edit.undo"), labels[removalHistory.action]].join(" · ");
    }
    const history=workspace?.edit_history, direction=redo?'redo':'undo';
    const label=history?.[`${direction}_label`], id=history?.[`${direction}_sample_id`];
    if (label === "replace_sample_analysis")
      return [t(redo?"edit.redo":"edit.undo"), zh?"替换分析和补偿":"Replace analysis and compensation"].join(" · ");
    const labels:Record<string,string>={add_partition:'edit.gateCreated',apply_template:'edit.template',create_bivariate_plots:'bivariate.createSelected',set_control_emission:'spectrum.changeEmission',set_spectrum_gate_range:'edit.gateChanged',create_logical_gate:'logic.createTitle',set_logical_gate:'logic.editTitle',create_plot:'plots.create',duplicate_plot:'plots.duplicate',delete_plot:'plots.deleteTitle',set_plot:'edit.plotChanged',set_plot_axes:'edit.plotChanged',set_plot_population:'plots.population',set_plot_populations:'plots.population',set_plot_visible:'edit.visibility',activate_plot:'edit.visibility',reorder_plots:'edit.order',add_gate:'edit.gateCreated',set_gate:'edit.gateChanged',delete_gate:'plots.deleteGateTitle'};
    const owner=workspace?.samples.find(s=>s.id===id)?.name;
    return [t(redo?'edit.redoHint':'edit.undoHint'),label==="smart_population_apply"?populationLabel:label==="delete_plots"?(zh?"删除所有图":"Delete all plots"):label==="set_sample_annotations"?(zh?"样本信息":"Sample information"):label==="set_post_gain"?(zh?"后增益":"Post gain"):label?t(labels[label]??'edit.group'):'',owner??''].filter(Boolean).join(' · ');
  };
  const duplicateReason=zh?"请选择独立几何门或完整的联动门组":"Choose a geometric gate or a complete linked group";
  const duplicateLabel=duplicate?.kind==="gates" ? (zh?"创建多个门副本":"Duplicate gates")+" ("+gateCount(duplicate.item)+")"
    : duplicate?.kind==="group" ? (zh?"创建整组副本":"Duplicate group")
    : duplicate && duplicate.kind!=="plot" ? (zh?"创建门副本":"Duplicate gate") : t("plots.duplicate");
  const duplicateButton=<button className="button compact" data-duplicate={duplicate?.kind} aria-label={duplicateLabel}
    aria-keyshortcuts={hosted&&active?.kind!=="spectrum"?"Control+D":undefined}
    title={duplicate?.kind==="blocked"?duplicateReason:duplicate?.kind==="gates"
      ? duplicateLabel+(zh?" · 可逐项撤销":" · Undo each edit separately"):duplicateLabel}
    disabled={busy||staleSelection||!duplicate||duplicate.kind==="blocked"||!!activeFit&&!hasFit(activeFit)} onClick={duplicateSelection}>
    {hosted&&<Copy size={14}/>}{hosted ? zh ? (duplicate?.kind==="group"?"克隆组":duplicate && duplicate.kind!=="plot"?"克隆门":"克隆图") : "Duplicate" : duplicateLabel}
  </button>;
  const keywordTables={session:viewSession.current,scope:viewScope,snapshot:batchSnapshot,setting:absolute.get};
  const viewingFields=report!==undefined||!!(renderingScope||batchReport||batch||eventFiles||lisOpen);
  // Every reader of a saved table needs the same columns as the editor,
  // including sample details, statistic bindings and the LIS export.
  const tableWorkspace=useMemo(()=>workspace&&canMerge?withSpecimenNumbers(workspace,layout):workspace,
    [workspace,canMerge,layout]);
  const computedFields=useStatisticKeywords(tableWorkspace??null,keywordTables,fits.records,zh,viewingFields);
  // Keep derived values out of the analysis, history and project documents.
  const fieldWorkspace=useMemo(()=>{
    if(!viewingFields||!tableWorkspace||!computedFields.values.size)return tableWorkspace;
    return {...tableWorkspace,samples:tableWorkspace.samples.map(s=>{
      const cells=computedFields.values.get(s.id);
      return cells?{...s,statistical_keywords:cells}:s;
    })};
  },[tableWorkspace,viewingFields,computedFields.values]);
  const fieldSample=fieldWorkspace?.samples.find(s=>s.id===sample?.id);
  const reportWorkspace=useMemo(()=>fieldWorkspace&&(report!==undefined||batchReport||scopeRequest)
    ?withReportPlates(fitReportWorkspace(fieldWorkspace,fitViews.index,zh),plateIndex?.records ?? [])
    :fieldWorkspace,[fieldWorkspace,fitViews.index,report,batchReport,scopeRequest,zh,plateIndex]);
  const reportSample=reportWorkspace?.samples.find(s=>s.id===sample?.id);
  const applySingleGain=(owner:Sample,channel:number,value:number,drag=true)=>{
    if(lock.current||previewActive||busy||!owner.channels[channel])return;
    const gains=owner.channels.map((_,i)=>i===channel?value:owner.post_gain?.[i]??1);
    const pinAxis=drag&&owner.id===sample?.id&&active?.kind==="histogram"&&active.settings.x===channel;
    void run(()=>bridge.setPostGain(owner,gains,pinAxis?active.id:undefined));
  };
  const chosen=useMemo(()=>menuGates(sample,selected,plotSelection.picked),[sample,selected,plotSelection.picked]);
  const gml=useGatingExport(workspace,zh);
  const gmlTargets=useMemo(()=>sample ? gateTargets(sample.gates,scope?.id,plotSelection.picked) : [],
    [sample,scope,plotSelection.picked]);
  const exportGates=(gate?:Gate|Gate[])=>{
    if(lock.current||!sample||busy||previewActive)return;
    gml.open(sample,gate);setShowExports(false);
  };
  const analyze=(kind:FitKind)=>{setFitTarget(undefined);fits.begin();setAnalysisKind(kind);openModal("advanced")};
  const beginFit=(kind:FitKind,mode:FitPlacement)=>{
    if(!sample||lock.current||previewActive)return;
    if(mode!=="create"&&(!active||active.kind==="spectrum"))return analyze(kind);
    const last=activeFit?.record.input;
    const initial=last&&(mode==="update"?{...last}:resetInput(last,{kind}));
    setFitTarget({mode,sample:sample.id,plot:active?.id,initial,display:mode==="update"?activeFit?.display:undefined});
    fits.begin();setAnalysisKind(kind);openModal("advanced");
  };
  const restoreFitPlot=()=>{
    if(activeFit)fitViews.remove(activeFit.sample,activeFit.plot);
  };
  const placeFit=(row:StoredFit|undefined,display:FitDisplay,mode:FitPlacement,keepOpen=false)=>{
    if(!sample||lock.current||previewActive)return;
    if(!row?.linkId||row.input.sample_id!==sample.id||row.status!=="ok"||!row.result||!reviewable(row.result)){
      setError(zh?"拟合结果已变更，请重新拟合":"Fit changed. Refit before placing the plot.");return;
    }
    const link=row.linkId;
    const commit=(plot:string)=>{
      fitViews.put({sample:sample.id,plot,link,display});
      if(keepOpen&&mode==="update")return;
      pin(null);exitViewTool();setTool("select");setQuickEnabled(false);showInspector(false);
      setModal(null);setFitTarget(undefined);setRibbon("plots");
    };
    if(mode!=="create"){
      if(active&&active.id===fitTarget?.plot&&sample.id===fitTarget.sample&&active.kind!=="spectrum")commit(active.id);
      return;
    }
    void run(async()=>{
      const next=await bridge.createPlot(fitHost(sample,row.input),sample);
      if(next.active_id===sample.id&&next.active_plot_id&&!sample.plots.some(p=>p.id===next.active_plot_id))commit(next.active_plot_id);
      return next;
    });
  };
  const toggleFitDisplay=(key:"stats"|"sum"|"components"|"fill")=>{
    if (!activeFit || !hasFit(activeFit) || busy || previewActive || gatePlot || lock.current) return;
    fitViews.put({
      sample:activeFit.sample, plot:activeFit.plot, link:activeFit.link,
      display:{...activeFit.display,[key]:!activeFit.display[key]}
    });
  };
  const fitCommands=(menu=false)=>activeFit&&sample&&<FitCommands compact={hosted&&!menu} view={activeFit} sample={sample} menu={menu} disabled={busy||previewActive||!!gatePlot}
    edit={()=>beginFit(activeFit.record.input.kind,"update")} results={()=>fits.select(activeFit.record.id)} restore={restoreFitPlot}
    toggle={()=>toggleFitDisplay("stats")}/>;
  const openFits=()=>{setModal(null);showBatch(false);fits.show()};
  const editFit=async(row:StoredFit)=>{
    if(sample?.id!==row.input.sample_id&&!await run(()=>bridge.selectSample(row.input.sample_id)))return;
    setFitTarget(undefined);fits.begin(row);setAnalysisKind(row.input.kind);openModal("advanced");
  };
  const waitForInk=()=>{
    if(recent.pending||recent.failed){
      setToast(recent.failed?(zh?"最近事件未载入，请重试":"Recent events unavailable. Retry to export."):(zh?"正在载入最近事件":"Loading recent events"));
      return true;
    }
    if(!eventInk.pending&&!eventInk.error)return false;
    setToast(eventInk.error?(zh?"门内着色失败，请重试":"Gate colors unavailable. Please retry."):(zh?"正在更新门颜色":"Updating gate colors"));
    return true;
  };
  const editReportPlot=async(sampleId:string,plotId:string)=>{
    if(lock.current||previewActive||busy||!workspace||reportEdit)return;
    if(scopeRequest){
      const target=reportMembers&&scopeEditTarget(workspace,reportMembers,sampleId,plotId);
      if(!target){
        scopeLibrary.say(zh?"原图已失效，请检查来源样本。":"Source plot unavailable. Check the report sample.");
        return;
      }
      setReportEdit({...target,scopeKey:scopeRequest.key});
    }else{
      if(sampleId!==sample?.id||!active||!sample.plots.some(p=>p.id===plotId&&p.visible))return;
      setReportEdit({sampleId,plotId,sample,plot:active});
    }
    toggleFocus(false);zoom(false);setRibbon("plots");
    setTool("select");pin(null);exitViewTool();
    if(plotId!==active?.id||sampleId!==sample?.id){
      // activate_plot also selects the owning tube. Keep the engine's actual
      // response even on a mismatch, and resume the same report on failure.
      let selected=false;
      const ok=await run(async()=>{
        const next=await bridge.activatePlot(plotId);
        selected=next.active_id===sampleId&&next.active_plot_id===plotId;
        return next;
      });
      if(!ok||!selected){
        if(scopeRequest){
          scopeLibrary.say(zh?"无法打开原图，已返回报告。":"Could not open the source plot. Returned to the report.");
          queueReportReturn(true);
        }else setReportEdit(undefined);
        return;
      }
    }
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      const tile=Array.from(gridRef.current?.querySelectorAll<HTMLElement>(".plot-tile")??[]).find(n=>n.dataset.plotId===plotId&&n.dataset.sampleId===sampleId);
      tile?.scrollIntoView({block:"nearest",inline:"nearest"});
      tile?.querySelector<HTMLButtonElement>(".plot-focus")?.focus({preventScroll:true});
    }));
  };
  const reportButton=reportEdit?(zh?"返回报告":"Return to report"):(zh?"图与报告":"Plot report");
  const openReport=()=>{
    if(lock.current)return;
    if(editingScope){
      // Returning is possible after changing tubes or removing the last
      // source plot. Missing report objects will block print, not navigation.
      toggleFocus(false);zoom(false);setTool("select");pin(null);exitViewTool();
      queueReportReturn(true);
      return;
    }
    if(waitForInk())return;
    if(reportEdit&&sample?.id!==reportEdit.sampleId)return setToast(zh?"请先切回编辑报告时的样本":"Switch back to the report sample first");
    if(reportEdit&&(focusPlot||zoomed)){
      toggleFocus(false);zoom(false);queueReportReturn(true);return;
    }
    const image=capturePlot();
    if(!image)return setError(zh?"请先显示当前图":"Show the active plot first");
    if(workspace&&sample&&active&&activeLayers){
      const store=configuration(workspace,overlayScope,sample,active);
      store.save(editorConfig(active.id,activeLayers,store.read()));
    }
    setOverlayEditor(undefined);showReport(image);setReportEdit(undefined);
  };
  useEffect(()=>{
    if(!pendingReportReturn||focusPlot||zoomed||busy||eventInk.pending||recent.pending)return;
    if(editingScope){
      if(computedFields.pending||previewActive)return;
      // All report members must have painted again before captureReports
      // runs. Keep ReportEditor mounted throughout, including its undo stack.
      let frame=0;
      const afterPaint=()=>{
        cancelAnimationFrame(frame);
        frame=requestAnimationFrame(()=>{
          frame=requestAnimationFrame(()=>{queueReportReturn(false);setReportEdit(undefined);});
        });
      };
      // A maximized plot first returns to the grid, then its canvas fits
      // the restored cell. A fast machine can paint both in separate frames.
      const observer=new ResizeObserver(afterPaint);
      gridRef.current?.querySelectorAll(".plot-canvas-host, .plot-frame").forEach(node=>observer.observe(node));
      afterPaint();
      return ()=>{observer.disconnect();cancelAnimationFrame(frame);};
    }
    const frame=requestAnimationFrame(()=>{
      queueReportReturn(false);
      if(reportEdit&&sample?.id===reportEdit.sampleId&&!previewActive)openReport();
    });
    return ()=>cancelAnimationFrame(frame);
  },[pendingReportReturn,focusPlot,zoomed,busy,eventInk.pending,recent.pending,reportEdit,sample?.id,previewActive,editingScope,computedFields.pending]);
  const overlayScope=JSON.stringify([overlaySession.current,tube?.id]);
  const activeLayers=sample&&active&&!activeFit&&!previewActive?appliedLayers.get(layerId(projectionKey(sample,active))):undefined;
  const overlayAxisNote=active?.kind==="histogram"&&activeLayers?
    (zh?"叠加图纵轴由各层峰值和归一化设置确定":"Overlay peak heights and normalization determine the Y axis"):undefined;
  const applyOverlay=({close,remove,...config}:AppliedOverlay)=>{
    if(!workspace||previewActive)return;
    const id=layerId(config.key);
    updateOverlays(old=>{
      const next=new Map(old);
      if(remove)next.delete(id);else next.set(id,config);
      return next;
    });
    for(const owner of workspace.samples){
      const target=owner.plots.find(p=>projectionKey(owner,p)===config.key);
      if(!target)continue;
      const store=configuration(workspace,overlayScope,owner,target);
      if(remove)store.clear();else store.save(editorConfig(target.id,config,store.read()));
      break;
    }
    if(close){
      // An overlay reached from a report must leave the suspended page intact.
      if(!reportEdit){startTreeReport(undefined);showReport(undefined)}
      setOverlayEditor(undefined);
    }
  };
  const showOverlay=(owner=sample,target=active,draft?:AppliedOverlay)=>{
    if(reportEdit&&(pendingReportReturn||draft||!activeLayers||
      owner?.id!==reportEdit.sampleId||target?.id!==reportEdit.plotId||
      sample?.id!==reportEdit.sampleId||active?.id!==reportEdit.plotId))
      return setToast(zh?"请先返回报告并完成编辑":"Return to the report before opening an overlay");
    if(lock.current||!workspace||!owner||!target||previewActive||waitForInk())return;
    setOverlayEditor({draft,sample:owner,plot:target});
  };
  const rangeAction=(mode:RangeCommand)=>{
    if(!sample||!active||active.kind==="spectrum"||busy||previewActive)return;
    const data=workspace?.plot_views.find(v=>v.id===active.id&&v.sample_id===sample.id)?.data;
    if(!data||data.available===false||activeFit||gatePlot||lock.current)return;
    if(mode==="pan"||mode==="in"||mode==="out"){
      pin(null);
      setTool("select");
      setViewTool(current=>current===mode?undefined:mode);
      return;
    }
    exitViewTool();
    const apply=changeAxes(sample,active);
    // An overlay scales Y to the layer peaks. Preserve the source histogram's count axis.
    const profile=active.kind==="histogram"&&!!activeLayers;
    const y=profile?(active.axis_ranges?.y??null):null;
    if(mode==="auto")apply(active.settings,{x:null,y});
    else if(mode==="full"){
      const limits=fullRange(sample,active);
      if(limits)apply(active.settings,profile?{...limits,y}:limits);
    }else{
      const bounds=zoomBounds(data,mode==="center-in"?.5:2);
      apply(active.settings,undefined,undefined,profile?{x:bounds.x}:bounds);
    }
  };
  const spectrum=active?.kind==="spectrum" ? visible.find(v=>v.id===active.id &&
    v.sample_id===sample?.id && v.data.available!==false)?.data.spectrum : undefined;
  const fitOutput=useMemo(()=>{
    if(!activeFit||!sample||!active)return;
    const index=activeFit.record.input.channel;
    const channel=displayChannels(aliases.current,sample)[index];
    if(channel)return fitClipboard(activeFit,sample,active,channelTitle(channel,postGainFactor(sample,index)),zh);
  },[activeFit,sample,active,aliases.current,zh]);
  const statsReady=!dragFrame&&!!active&&active.kind!=="spectrum"&&(!activeFit||!!fitOutput)&&!busy&&!previewActive&&!gatePlot&&!mainCompensationPreview&&
    visible.some(v=>v.id===active.id&&v.sample_id===sample?.id&&v.data.available!==false);
  const channelsReady=statsReady&&!activeFit&&!activeLayers&&!!workspace?.statistics.length;
  // Layout, source and numeric display changes can happen during a read
  // without changing the engine revision. A newer copy supersedes it too.
  const copyEpoch=useRef(0);
  const copyFields=sample&&active&&!activeFit?plotStats.fields(sample,active,!!activeLayers):undefined;
  useLayoutEffect(()=>{copyEpoch.current++},[workspace,activeLayers,fitOutput,copyFields,statsReady,absolute.get,preferNcf,zh,analysisPrefs,active && appearance.get(active.id)]);
  const sharePlot=(mode:CopyMode, invertHeader=false)=>{
    if(mode!=="text"&&mode!=="channels"&&waitForInk())return;
    if(lock.current||!workspace||!sample||!active||busy||previewActive)return;
    if(mode==="channels"&&!channelsReady)return;
    const epoch=++copyEpoch.current;
    const currentCopy=()=>copyEpoch.current===epoch&&!lock.current;
    const copied=(message:string)=>{if(currentCopy())setToast(message)};
    const copyError=(error:unknown)=>{if(currentCopy())setError(String(error))};
    const withHeader=invertHeader ? !plotStats.withHeader : plotStats.withHeader;
    let plotTable:(()=>ReturnType<typeof plotStats.tableImage>)|undefined;
    if(activeFit){
      const tile=document.querySelector<HTMLElement>(".plot-tile.active");
      if(!statsReady||!fitOutput||!tile||tile.dataset.sampleId!==sample.id||tile.dataset.plotId!==active.id||
          tile.dataset.fitLink!==activeFit.link||tile.dataset.fitStatus!=="ok"||tile.dataset.reportUnavailable==="true"||
          !tile.querySelector(".fit-view-frame"))return;
      if(mode==="text"){
        void copyPlotText(fitOutput.text(withHeader),sample.name+" - "+active.name,
          zh?"已复制拟合统计":"Fit statistics copied",zh,currentCopy).then(copied).catch(copyError);
        return;
      }
      if(mode==="with-stats"||mode==="pptx-stats")plotTable=async()=>fitOutput.image;
    }else if(mode==="text"||mode==="with-stats"||mode==="pptx-stats"){
      if(!statsReady)return;
      const sources=activeLayers?overlayChoices(workspace,sample,active):[];
      const layers=activeLayers?.layers.filter(l=>l.visible).flatMap((l,i)=>{
        const source=sources.find(c=>c.id===l.id);
        return source?[{sample:source.sample,plot:source.plot,selected:false,layer:i+1,color:l.color,
          view:workspace.plot_views.find(v=>v.id===source.plot.id&&v.sample_id===source.sample.id)}]:[];
      });
      const tile=document.querySelector<HTMLElement>(".plot-tile.active");
      const current=()=>copyEpoch.current===epoch&&!lock.current&&!!tile?.isConnected&&tile.matches(".plot-tile.active")&&
        tile.dataset.plotId===active.id&&tile.dataset.sampleId===sample.id&&tile.dataset.reportUnavailable!=="true"&&
        tile.dataset.overlayLayers===layers?.length.toString();
      if(!current()||(layers&&(!layers.length||layers.length!==activeLayers?.layers.filter(l=>l.visible).length)))
        return setToast(activeLayers?(zh?"叠加图尚未就绪":"Overlay is not ready"):(zh?"图下统计未就绪，请重试":"Plot statistics are not ready. Retry."));
      const visibleTable=tile?.querySelector(".ps-grid.expanded .ps-scroll");
      if(visibleTable?.matches('[aria-busy="true"]')||
        visibleTable?.querySelector('[data-status="failed"],[data-status="stale"],[data-status="missing"]'))
        return setToast(zh?"请等待图下统计更新或重试":"Wait for plot statistics to finish or retry");
      if(mode==="text"){
        void plotStats.copy(sample,active,layers,withHeader,activeLayers?.gates,current).then(ok=>copied(ok?(zh?"已复制图下统计":"Plot statistics copied"):(zh?"复制失败，请检查剪贴板权限和数据":"Check clipboard access and population data"))).catch(copyError);
        return;
      }
      plotTable=()=>plotStats.tableImage(sample,active,layers,activeLayers?.gates,current);
    }
    if(active.kind==="spectrum" && (!spectrum || gatePlot || tool!=="select"))return;
    void copyPlot(mode,{sample,spectrum,plot:active,copyBorder:display.copyBorder,withHeader,plotTable,
      current:currentCopy,scope,fields:stats.fields,sort:stats.sort,statistics:workspace.statistics,useNcf:useNcfStats,style:appearance.get(active.id),zh})
      .then(copied).catch(copyError);
  };
  copyRef.current=()=>sharePlot("image");
  const ncfCount=origins.filter(s=>s.sample!=='fcs').length;
  const canDropSample=!!workspace&&!busy&&!loading&&!transfer&&!gatePlot&&!previewActive&&!reportEdit&&!library;
  const highlightedDrop=useRef<{element:HTMLElement;quick:boolean}|undefined>(undefined);
  const clearOverlayDrop=()=>{
    const hint=highlightedDrop.current;
    if(hint){
      delete hint.element.dataset.overlayDrop;
      delete hint.element.dataset.overlayBlocked;
      highlightedDrop.current=undefined;
    }
  };
  const endSampleDrag=()=>{clearOverlayDrop();treeDrag.current=undefined};
  const startSampleDrag=(e:React.DragEvent)=>{
    endSampleDrag();
    if(!workspace||!canDropSample||!e.dataTransfer.types.includes(sampleDragType))return;
    const source=(e.target as Element).closest(".experiment-sample")?.querySelector<HTMLElement>(":scope > summary[data-tree-sample]");
    const id=source?.dataset.treeSample;
    if(id&&id===e.dataTransfer.getData(sampleDragType))treeDrag.current={workspace,id,
      list:e.dataTransfer.types.includes(sampleListType)?e.dataTransfer.getData(sampleListType):undefined};
  };
  const overlayDrop=(owner:Sample,p:Sample["plots"][number],ids:string[],quick:boolean)=>{
    const key=projectionKey(owner,p);
    const choices=overlayChoices(workspace!,owner,p);
    const next=appendSamples(key,choices,ids,analysisPrefs,
      appliedLayers.get(layerId(key)),p.kind==="histogram"?appearance.get(p.id):undefined);
    return {next,...overlayDropHint(next,choices,ids,quick,zh,{owner,plot:p,samples:workspace!.samples})};
  };
  const acceptSampleDrag=(e:React.DragEvent,p?:Sample["plots"][number],owner?:Sample)=>{
    if(!canDropSample||lock.current||!e.dataTransfer.types.includes(sampleDragType))return;
    const quick=e.ctrlKey||e.metaKey;
    const local=treeDrag.current;
    if(quick||e.altKey||e.dataTransfer.types.includes(sampleListType)){
      if(p?.kind!=="scatter"&&p?.kind!=="histogram")return;
      // DataTransfer is protected during dragover. Preview only a local selection,
      // at most once per target/modifier, and resolve the actual drop again below.
      const element=e.currentTarget as HTMLElement;
      const hint=highlightedDrop.current;
      if(workspace&&owner&&local?.workspace===workspace&&(hint?.element!==element||hint.quick!==quick)){
        clearOverlayDrop();
        const drag=sampleDrop(workspace,local.id,local.list,e,local.id);
        if(drag){
          const {next,label}=overlayDrop(owner,p,drag.ids,quick);
          element.dataset.overlayDrop=label;
          if(typeof next==="string")element.dataset.overlayBlocked="";
          highlightedDrop.current={element,quick};
        }
      }
    }else{
      clearOverlayDrop();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect="copy";
  };
  const dropSample=(e:React.DragEvent,owner?:Sample,p?:Sample["plots"][number])=>{
    const data=e.dataTransfer;
    if(!data.types.includes(sampleDragType))return;
    e.preventDefault();
    e.stopPropagation();
    const local=treeDrag.current;
    endSampleDrag();
    if(!workspace||!sample||!canDropSample||lock.current||template)return;
    const drop=sampleDrop(workspace,data.getData(sampleDragType),
      data.types.includes(sampleListType)?data.getData(sampleListType):undefined,e,
      local?.workspace===workspace?local.id:undefined);
    if(!drop)return;
    if(!owner||!p||(p.kind!=="scatter"&&p.kind!=="histogram"))return;
    const {next,label,fallback}=overlayDrop(owner,p,drop.ids,drop.kind==="quick");
    if(typeof next==="string")return setToast(label);
    if(drop.kind==="editor")return showOverlay(owner,p,next);
    applyOverlay(next);
    if (fallback) setToast(label);
  };
  const copyAnalysisDisplay = (copy: AnalysisCopy) => {
    appearance.copyAnalysis(copy);
    gateStyles.copyAnalysis(copy);
    setLabelOffsets(old => copyLabelOffsets(old, copy, tube?.id));
  };
  const runTemplate=(apply:()=>Promise<Workspace|void>)=>run(async()=>{
    const next=await apply();
    const copy = next && takePresentationCopy(next);
    if (copy) copyAnalysisDisplay(copy);
    if(copy && template?.distribute)setToast(zh?"已应用 · 可按目标样本逐个撤销":"Applied · Undo per target sample");
    return next;
  });
  const replacing=()=>!hasProject||askConfirmation(
    zh?"这会替换当前工作区，未保存的内容将丢失。":"Unsaved changes in the current workspace will be lost.",
    {zh,title:zh?"替换工作区？":"Replace workspace?",action:zh?"替换":"Replace",danger:true}
  );
  // Capture the committed workspace. A compensation preview is never a
  // source for an archive. Query responses and event buffers stay in the engine.
  const copySpecimen=async(node:string)=>{
    if(!workspace)return;
    let clip:SpecimenClip|undefined;
    const ok=await run(async()=>{
      const clips=await readSpecimens(workspace,node,(id,keys)=>bridge.exportTemplate(id,undefined,keys));
      if(clips.length!==1||clips[0].source!==node)throw Error("Select a specimen");
      clip=bindSpecimen(clips[0]);
    },zh?"已复制标本模板":"Specimen template copied");
    return ok?clip:undefined;
  };
  const [requestedReport,requestReport]=useState<{id:string;print:boolean|"pdf";insert?:ReportInsert}>();
  const [treeReport,startTreeReport]=useState<{print:boolean|"pdf";insert?:ReportInsert}>();
  const reportLibrary=useReportTools({
    readOptions:key=>scopeLibrary.read(key).options,
    projectViews:owner=>fitReportWorkspace(owner,fitViews.index,zh),
    workspace:fitWorkspace, well:tube?.id, zh, notify:setToast, fail:setError,
    validate:reports=>{
      const settings=projectSettings(blanks,{reports});
      if(settings)serializePresentation(settings);
    },
    open:(id,print=false,insert)=>{
      if(!workspace||lock.current||busy||previewActive||reportEdit)return;
      const requested=workspace.samples.find(s=>s.id===id);
      if(!requested)return;
      toggleFocus(false);zoom(false);setRibbon("plots");
      const session=viewSession.current;
      if(id!==workspace.active_id){
        void run(()=>bridge.selectSample(id)).then(ok=>{
          if(ok&&session===viewSession.current)requestReport({id,print,insert});
        });
      }else requestReport({id,print,insert});
    }
  });
  const scopeLibrary=useScopeTools({
    tables:keywordTables,fitRecords:fits.records,
    workspace:fitWorkspace,well:tube?.id,zh,notify:setToast,fail:setError,
    validate:scopeReports=>{
      const settings=projectSettings(blanks,{scopeReports});
      if(settings)serializePresentation(settings);
    },
    open:requestScope,
  });
  const reportDrop=useReportDrop(
    canDropSample&&hosted&&!ncf&&!requestedReport&&!scopeRequest&&report===undefined ? workspace : null,
    viewSession.current,
    (target,item)=>{
      if(lock.current||busy||reportEdit)return;
      if(target.type==="sample")reportLibrary.tools.open(target.id,false,item);
      else scopeLibrary.tools.open(target.id,false,item);
    }
  );
  const advanceSample=(inherit:boolean)=>{
    if(!workspace||!sample||lock.current||busy||previewActive||gatePlot||library)return;
    if(ncf&&tube){
      const dest=ncf.samples[ncf.samples.indexOf(tube)+1];
      if(dest)moveWell(dest);
      else setToast(zh?"已到最后一个孔":"Last well reached");
      return;
    }
    if(inventory?.active){
      const next=moveRecord(1);
      if(next)next();
      else if(!reportEdit&&!pendingReportReturn&&!transfer)setToast(zh?"已到最后一个样本":"Last sample reached");
      return;
    }
    const {next,specimen}=sampleSequence(workspace,canMerge?blanks:[]);
    if(next){
      if("sample" in next)switchSample(next.sample.id);
      else showBlank({kind:"import",id:next.empty.id});
      return;
    }
    if(!canMerge || !workspace.experiment_hierarchy){
      setToast(zh?"已到最后一个样本":"Last sample reached");
      return;
    }
    if(inherit&&(!templateEligible(sample)||!specimen)){
      setToast(zh?"当前样本无法作为分析模板。按 F3 新建空样本。":"Cannot use this sample as a template. Press F3 for a blank sample.");
      return;
    }
    const matrix=inherit&&canCopyMatrix(sample);
    showBlank({kind:"new",node:specimen?.id,...(inherit?{source:sample.id}:{}),
      follow:{source:sample.id,matrix,report:inherit&&reportLibrary.tools.has(sample.id),
        skipGroup:!inherit||(matrix&&!sample.compensation_source_id&&!sample.ordinary_source)}});
  };
  advanceRef.current=advanceSample;
  // Only propose transfers once the actual target exists. Keep the normal
  // compatibility, gain and report binding previews and their cancel paths.
  useEffect(()=>{
    if(!followUp||!workspace||busy||blankAction||matrixAction)return;
    const {target,settings}=followUp;
    const source=workspace.samples.find(s=>s.id===settings.source);
    const destination=workspace.samples.find(s=>s.id===target);
    reviewNext(undefined);
    if(!source||!destination||source===destination)return;
    if(settings.matrix){
      const clip=matrixClip(source);
      const linked=(destination.compensation_source_id||destination.ordinary_source);
      if(clip&&!linked){
        if(settings.report)reviewNext({target,settings:{...settings,matrix:false}});
        showTransfer({kind:"paste",ids:[target],clip});
        return;
      }
      if(!clip)setToast(zh?"来源补偿已不可用":"Source matrix unavailable");
    }
    if(settings.report){
      reportLibrary.tools.paste([target],source.id);
    }
  },[followUp,workspace,busy,blankAction,matrixAction]);
  useEffect(()=>{
    if(!requestedReport||busy||eventInk.pending||recent.pending||previewActive)return;
    if(sample?.id!==requestedReport.id){
      requestReport(undefined);
      return;
    }
    const frame=requestAnimationFrame(()=>{
      requestReport(undefined);
      const image=active?.visible ? capturePlot() : undefined;
      startTreeReport({print:requestedReport.print,insert:requestedReport.insert});
      setOverlayEditor(undefined);
      showReport(image??"");
    });
    return ()=>cancelAnimationFrame(frame);
  },[requestedReport,busy,eventInk.pending,recent.pending,previewActive,sample,active,zh]);
  function projectSettings(rows=blanks,custom?:{identities?:PlateInfo[],work?:WorkLayout,scopeReports?:ScopeArchive,reports?:ArchivedReports,aliases?:ChannelAliases,qc?:QcEntry[]}) {
    const scopeReports=custom && "scopeReports" in custom?custom.scopeReports:scopeLibrary.archive;
    const reports=custom && "reports" in custom ? custom.reports : reportLibrary.archive;
    if(!fitWorkspace)return;
    const {plate,tree}=splitRows(rows);
    const identities=custom?.identities??plateIdentities;
    const batchViews = !ncf && !origins.length ? projectViews(viewSession.current,fitWorkspace) : undefined;
    const receipts=tube ? [] : bridge.acquisitionReceipts(fitWorkspace);
    return presentationFor(fitWorkspace,{
      ...(batchViews ? {batchViews} : {}),
      ...(!tube&&identities.length?{plateIdentities:identities}:{}),
      ...(receipts.length?{sourceFiles:receipts}:{}),
      ...(reports?{reports}:{}),
      ...(scopeReports?{scopeReports}:{}),
      controlPlans:tube?undefined:saveControlPlans(controlPlans,fitWorkspace),
      qcHistory:saveQcHistory(custom?.qc??qcReports.rows),
      channelAliases:saveAliases(fitWorkspace,custom?.aliases??aliases.current),
      workListLayout:tube?undefined:workLayoutFor(fitWorkspace,rows,custom?.work??layout),
      ...(!tube&&plate.length?{platePlans:archivePlatePlans(plate)}:{}),
      ...(!tube&&tree.length?{blankSamples:archivePlatePlans(tree),workListOrder:workListOrder(rows)}:{}),
      ...archivePlots(fitWorkspace,tube?.id,labelOffsets,appliedLayers,absolute.input,recent.limits),
      workspaceTitle:appearance.workspaceTitle,
      fitViews:fitViews.archive(),fits:fits.archive(),appearance:appearance.archive(),gateStyles:gateStyles.archive(),plotStats:plotStats.archive()
    });
  };
  function savePlateIdentities(records:PlateInfo[]) {
    if(!fitWorkspace || !mergeFrom || lock.current || busy || reportEdit) throw Error("busy");
    const next=readPlateInfos(records);
    const config=projectSettings(blanks,{identities:next});
    if(config)serializePresentation(config);
    setPlateIdentities(next);
  }
  function createExperimentPlate(records:PlateInfo[],placed:import("./plate-plans").PlannedWell[]) {
    if(!fitWorkspace||!workspace||!mergeFrom||!plateIndex||lock.current||busy||reportEdit)throw Error("busy");
    const identities=readPlateInfos(records);
    const rows=mergeWorkList(blanks,[...placed,...unplaced]);
    if(rows.length!==placed.length+unplaced.length||reconcilePlateTypes(identities,workspace.samples,rows)!==identities)
      throw Error(zh?"请检查新板与预排孔位。":"Check new plate and planned wells.");
    // Validate the combined archive before publishing either half of this edit.
    const work=reconcileLayout(fitWorkspace,rows,layout);
    const config=projectSettings(rows,{identities,work});
    if(!config)throw Error("busy");
    serializePresentation(config);
    setPlateIdentities(identities);
    replaceBlanks(rows);
    replaceLayout(work);
  }
  function commitAliases(value:ChannelAliases) {
    const config=projectSettings(blanks,{aliases:value});
    if(config)serializePresentation(config);
    aliases.commit(value);
  }
  function prepareQcHistory(qc:QcEntry[]){
    const config=projectSettings(blanks,{qc});
    if(config)serializePresentation(config);
    return ()=>qcReports.replace(qc);
  }
  async function viewQcSample(item:QcEntry,recheck:boolean){
    if(!fitWorkspace||busy||lock.current||previewActive)return false;
    const matched=fitWorkspace.samples.filter(s=>qcMatches(item,s));
    if(matched.length!==1)return false;
    const id=matched[0].id;
    if(id!==sample?.id && !(await run(()=>bridge.selectSample(id))))return false;
    showAll(false);toggleFocus(false);zoom(false);
    setQcInput(recheck?{options:item.options,batch:item.batch,run:crypto.randomUUID()}:undefined);
    setModal(recheck?"smart-qc":null);
    qcReports.show(false);
    return true;
  }
  const replacePlanned=(rows:BlankRow[],filled?:BlankRow[],next?:Workspace)=>{
    replaceBlanks(rows);
    if(filled?.length&&next&&workspace)setControlPlans(plans=>filledPlans(plans,workspace,filled,next));
    const owner=next??fitWorkspace;
    if(owner)replaceLayout(old=>reconcileLayout(owner,rows,old,filled));
  };
  const validateBlanks=(rows:BlankRow[],work?:WorkLayout)=>{
    if(workspace && reconcilePlateTypes(plateIdentities,workspace.samples,rows)!==plateIdentities)
      throw Error(zh?"预排孔位超出已设板型。":"A planned well is outside the assigned plate type.");
    const config=projectSettings(rows,{work});
    if(config)serializePresentation(config);
  };
  const createPlan=async(draft:ControlPlanInput)=>{
    if(!workspace||!mergeFrom||!newControls||newControls.parent!==draft.parent_id)return false;
    return run(async()=>{
      const issue=planIssue(workspace,blanks,draft,zh);
      if(issue)throw Error(issue);
      const {plan,pending}=makePlan(draft,"_".repeat(128));
      // Check presentation capacity before mutating the engine's hierarchy.
      const config=projectSettings([...blanks,...pending]);
      if(config)serializePresentation({...config,controlPlans:{version:1,plans:[...availablePlans,plan]}});
      const old=new Set(workspace.experiment_hierarchy?.nodes.map(n=>n.id));
      const next=await bridge.createExperimentNode({parent_id:draft.parent_id,kind:"specimen",name:draft.name});
      const node=next.experiment_hierarchy?.nodes.find(n=>n.kind==="specimen"&&!old.has(n.id)&&n.parent_id===draft.parent_id&&n.name===draft.name);
      if(!node){setError(zh?"无法识别新标本。":"Cannot identify the new specimen.");return next;}
      setControlPlans(list=>[...list.filter(p=>p.node_id!==node.id),{...plan,node_id:node.id}]);
      replacePlanned([...blanks,...pending.map(r=>({...r,specimen_id:node.id}))],undefined,next);
      createControls(undefined);
      reviewControls({id:node.id});
      toggleTree(false);toggleFocus(false);
      return next;
    });
  };
  const savedViews=useRef(new WeakMap<Worker,string>());
  useEffect(()=>{
    if(busy||previewActive||!tube||!fitWorkspace)return;
    const session=bridge.wellSession(tube.id);
    if(!session)return;
    const signature=JSON.stringify(projectSettings()??null);
    const old=savedViews.current.get(session);
    if(old!==undefined&&old!==signature)bridge.markViewEdited(tube.id);
    savedViews.current.set(session,signature);
  });
  async function restoreView(next:OpenedProject,well?:string,sources:Source[]=[],sameSession=false){
    const checked=bridge.openedProofs.get(next);
    if(checked&&!well)proofHistory.current.set(viewSession.current,checked);
    const raw=next.flowforge_presentation;
    const owner=withLinkedLabels(next,sources)!;
    const data=boundPresentation(owner,raw);
    const loaded=restorePlots(owner,well,data??{});
    setLabelOffsets(old=>replaceWell(old,well,loaded.offsets));
    updateOverlays(old=>replaceWell(old,well,loaded.layers));
    absolute.restore(loaded.volumes,well);
    recent.restore(loaded.limits,well);
    let skipped=loaded.skipped+reportLibrary.restore(owner,data?.reports,well);
    skipped+=scopeLibrary.restore(owner,data?.scopeReports,well);
    if(!well) {
      let wells:ReturnType<typeof readPlatePlans>=[];
      try{wells=readPlatePlans(data?.platePlans)}catch{skipped++}
      let rows:BlankRow[]=wells;
      try{rows=restoreWorkList(wells,readUnplaced(data?.blankSamples,wells),data?.workListOrder)}
      catch{skipped++}
      replaceBlanks(rows);
      try{
        const saved=readPlateInfos(data?.plateIdentities);
        const valid=reconcilePlateTypes(saved,owner.samples,wells);
        if(saved!==valid)skipped++;
        setPlateIdentities(valid);
      }
      catch{setPlateIdentities([]);skipped++}
      try{setControlPlans(readControlPlans(data?.controlPlans,owner));}
      catch{setControlPlans([]);skipped++;}
      createControls(undefined);reviewControls(undefined);startControls(undefined);
      try{replaceLayout(restoreLayout(owner,rows,data?.workListLayout))}
      catch{replaceLayout(emptyLayout());skipped++}
    }
    skipped+=qcReports.restore(data?.qcHistory,well);
    skipped+=aliases.restore(owner,data?.channelAliases,well);
    skipped+=appearance.restore(data?.appearance,owner,well,data?.workspaceTitle);
    skipped+=gateStyles.restore(data?.gateStyles,owner,well);
    skipped+=plotStats.restore(data?.plotStats,owner,well);
    // The engine is already open at this point. Even if a supplementary fit
    // fails, always install that workspace so plots and commands stay in sync.
    let fitIssues=0,restoredFits:StoredFit[]=[];
    if(data?.fits!==undefined){
      try{fitIssues=await fits.restore(data.fits,owner,well,rows=>{restoredFits=rows});}
      catch{fitIssues++;}
    }
    skipped+=fitViews.restore(data?.fitViews,owner,restoredFits,well);
    if (data?.batchViews !== undefined && !sameSession && !well && !sources.length) {
      try {
        const displayed = displaySampleNames(owner)!;
        const source = projectViewSource(displayed.samples,displayed,new Map(),false,restoredFits);
        skipped += restoreProjectViews(viewSession.current,source,data.batchViews,(en,cn)=>zh?cn:en);
      } catch { skipped++; }
    }
    if(raw!==undefined&&!data)setError(zh?"项目已打开，视图版本或样本信息不匹配，未加载附加设置":"Project opened. Settings skipped due to an incompatible version or sample.");
    else if(skipped||fitIssues){
      const notes=[
        skipped?(zh?skipped+" 项配置未能恢复，请检查来源。":skipped+" settings could not be restored. Check their sources."):"",
        fitIssues?(zh?fitIssues+" 项拟合没有有效结果，请查看「拟合结果」。":fitIssues+" fit(s) unavailable. See Fit results."):"",
      ];
      setError(notes.filter(Boolean).join(" "));
    }
    else if(data)setToast(zh?"已恢复项目视图":"Project views restored");
  }
  const signing=useProjectSignatures({
    owner:hosted&&!review&&!ncf&&hasProject ? acceptedWorkspace : null, session:viewSession.current,
    history:proofHistory.current, report:report!==undefined || !!scopeRequest || !!batchReport,
    disabled:busy || !!gatePlot || previewActive || !!reportEdit || !!scopeRequest || eventInk.pending || recent.pending,
    zh, presentation:()=>projectSettings(),
  });
  const wellWorker=tube && bridge.wellSession(tube.id);
  const autosave=useAnalysisProgress({
    // A cold reopen loads the original (or an explicit version). It must
    // never write over the draft that belonged to the evicted worker.
    session:wellWorker ?? viewSession.current,well:tube?.id,
    // Queue the accepted draft until the current drag has committed or been cancelled.
    blocked:!hosted || !spaceId || review || busy || !!transfer || !!dragFrame || !!gatePlot || previewActive || !!reportEdit ||
      !!candidate || !!mainCompensationPreview || !!scopeRequest || signing.pending || eventInk.pending || recent.pending,
    capture:()=>acceptedWorkspace?.samples.length ? {
      view:acceptedWorkspace,records:signing.records,presentation:projectSettings(),sources:origins,loaded,
      name:snapshot || origins[0]?.path?.split("/").at(-1) || "",
      reason:experimentSession?.reason,experiment:!!experimentSession,singleWell:!!ncf?.library,
    }:undefined,
    saved:view=>{
      if(view!==acceptedWorkspace)return;
      if(experimentSession)experimentBaseline.current=view;
      if(ncf && tube && wellWorker && bridge.markWellSaved(wellWorker,view)){
        autosavedWells.current.add(tube.id);
      }
    },
  });
  const saveLabel=ncf?.library?(zh?"保存当前孔":"Save well"):(zh?"保存版本":"Save version");
  const progressLabel=!autosave.status?"":autosave.status.state==="saving"?(zh?"正在自动保存":"Autosaving"):
    autosave.status.state==="error"?(zh?"自动保存失败":"Autosave failed"):
      autosave.status.local?(zh?"已自动保存在此浏览器":"Autosaved in this browser"):(zh?"已自动保存":"Autosaved");
  const downloadProject=()=>bridge.exportProject(projectSettings(),signing.records);
  const resetProjectView = () => {
    targetClipboard(null);
    setRecovered(undefined);
    setExplorerRevision(undefined);
    showBatch(false);
    reportLibrary.clear();scopeLibrary.clear();requestReport(undefined);requestScope(undefined);queueReportReturn(false);
    setControlPlans([]);createControls(undefined);reviewControls(undefined);startControls(undefined);
    setPlateIdentities([]);
    setEmptyTarget(undefined);recordImport(undefined);replaceLayout(emptyLayout());replaceBlanks([]);showBlank(undefined);reviewNext(undefined);showSpecimen(undefined);showTransfer(undefined);showAutoRecovery(undefined);
    qcReports.reset();setQcInput(undefined);setBatchQc(undefined);
    aliases.reset();showAliases(undefined);
    setQuickConfirmation(undefined);
    appearance.reset();
    gateStyles.reset();
    recent.reset();
    overlaySession.current=crypto.randomUUID();updateOverlays(new Map());
    fits.reset();fitViews.reset();setFitTarget(undefined);absolute.reset();plotStats.reset();showAll(false);
    viewInstrument(undefined);
    setEventFiles(undefined);setImageFiles(undefined);showLis(false);showMerge(undefined);viewSession.current={};setBatchReport(undefined);setReportEdit(undefined);startTreeReport(undefined);showReport(undefined);setOverlayEditor(undefined);
    setLabelOffsets(new Map());
    copyGate(undefined);
  };
  function openRemoval(ids: string[], action: "sample"|"events") {
    if (!workspace || !mergeFrom || reportEdit || busy || lock.current || ids.length===0) return;
    const targets = ids.map(id => workspace.samples.find(s=>s.id===id));
    if (targets.some(s=>!s) || new Set(ids).size !== ids.length) return;
    setError("");
    showRemoval({targets: targets as Sample[], action, owner: workspace});
  }
  function openWellRemoval(request:PlateRemovalRequest) {
    if (!workspace || !mergeFrom || reportEdit || busy || lock.current) return;
    try {
      const preview = plateRemoval(workspace, blanks, request, plannedControlChannels, zh);
      const signature = JSON.stringify(captureView().presentation ?? null);
      setError("");
      showRemoval({owner:workspace, targets:preview.targets, action:"sample", wells:{request, preview, signature}});
    } catch(e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  function openBranchRemoval(roots: string[]) {
    if (!workspace || !mergeFrom || reportEdit || busy || lock.current) return;
    try {
      const plan = planBranchRemoval(workspace, roots, zh);
      const {presentation} = captureView();
      const byId = new Map(workspace.samples.map(s => [s.id,s]));
      const targets = plan.ids.map(id => byId.get(id)!);
      const branch = {
        plan, pending: branchBlanks(blanks, plan, workspace), impact: branchImpact(presentation, plan),
        signature: JSON.stringify(presentation ?? null),
      };
      setError("");
      showRemoval({targets, action:"sample", owner:workspace, branch});
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  const removalBlocked = (choice: RemovalChoice) => {
    if (!removal || !workspace || removal.owner!==workspace)
      return zh?"工作区已变化，请重新选择。":"Workspace changed. Select the sample again.";
    if (removal.wells) {
      if (!mergeFrom || reportEdit || choice.mode !== "sample" ||
          JSON.stringify(projectSettings() ?? null) !== removal.wells.signature)
        return zh?"项目已变化，请重新选择。":"Project changed. Select again.";
      if (!removal.targets.length) return;
    }
    if (removal.branch) {
      if (choice.mode !== "sample" || !mergeFrom || reportEdit)
        return zh?"请重新选择实验树中的项目。":"Select the items again in the experiment tree.";
      if (removal.branch.impact.blockedOverlay)
        return zh?"请先在叠图中显示其他图层。":"Show another overlay layer before deleting.";
      return;
    }
    const ids = removal.targets.map(s=>s.id);
    return choice.mode === "inside" || choice.mode === "outside"
      ? eventSubsetIssue(workspace,removal.targets[0],zh)
      : removalIssue(workspace,ids,choice.mode==="all"?"clear":"delete",zh);
  };
  const captureView = () => {
    const presentation = projectSettings();
    if (presentation) serializePresentation(presentation);
    return {presentation, loaded, session:viewSession.current};
  };
  async function installRemoval(next: Workspace, backup: RemovalView) {
    resetProjectView();
    viewSession.current = backup.session;
    setLoaded(backup.loaded);
    setMenu(undefined);
    setTool("select"); exitViewTool(); toggleFocus(false); zoom(false);
    setShowExports(false);
    if (!next.samples.length) toggleTree(false);
    await restoreView({...next,flowforge_presentation:backup.presentation},undefined,origins,true);
  }
  const sampleBundles:SampleBundleTools={
    fail:problem=>setError(problem instanceof Error?problem.message:String(problem)),
    read:id=>{
      if(!fitWorkspace||!canMerge)throw Error(zh?"请重新选择样本。":"Select a sample again.");
      const owner=fitReportWorkspace(fitWorkspace,fitViews.index,zh);
      return captureBundle(owner,id,reportLibrary.tools.read(id),
        scopeLibrary.read(sampleOptionKey(id)).options,aliases.current,zh);
    },
    paste:(bundle,targets)=>{
      if(!acceptedWorkspace||!fitWorkspace||!canMerge||busy||lock.current||previewActive||pendingBundle)return;
      const owner=acceptedWorkspace,token=crypto.randomUUID(),source=bundle.source;
      void run(async()=>{
        if(bundle.stamp!==sampleBundles.read(source).stamp)
          throw Error(zh?"来源已变化，请重新复制样本。":"Source changed. Copy the sample again.");
        checkBundleTargets(fitWorkspace,bundle,targets,aliases.current,zh);
        const undo=captureView();
        try{
          const prepared=await bridge.prepareSampleTransfer({token,source,targets,zh});
          const after=withLinkedLabels(prepared.workspace,origins)!;
          const presentation=bundlePresentation(fitWorkspace,after,undo.presentation,bundle,targets,zh);
          reviewBundle({owner,bundle,targets,token,undo,presentation,after,matrix:prepared.matrix});
        }catch(problem){
          await bridge.discardRemoval(token);
          throw problem;
        }
      });
    },
  };
  function closeBundle(){
    if(!pendingBundle||lock.current)return;
    const {token}=pendingBundle;
    reviewBundle(undefined);
    void bridge.discardRemoval(token).catch(sampleBundles.fail);
  }
  function commitBundle(){
    if(!pendingBundle||busy||lock.current)return;
    void run(()=>applyBundle(pendingBundle,"bundle").finally(()=>reviewBundle(undefined)));
  }
  async function applyBundle({token,undo,presentation,owner}:Pick<NonNullable<typeof pendingBundle>,
    "token"|"undo"|"presentation"|"owner">,action:"bundle"|"specimenBundle"){
    let installed=false;
    try{
      if(owner!==acceptedWorkspace||undo.session!==viewSession.current||
         JSON.stringify(undo.presentation)!==JSON.stringify(projectSettings()))
        throw Error(zh?"工作区已变化，请重新粘贴。":"Workspace changed. Paste again.");
      const next=await bridge.switchRemoval(token,"commit");
      installed=true;
      await installRemoval(next,{...undo,presentation});
      setRemovalHistory({token,redo:false,other:undo,action});
      setToast(action==="specimenBundle"
        ? (zh?"已粘贴标本模板 · 可撤销":"Specimen template pasted · Undo available")
        : (zh?"已粘贴样本模板 · 可撤销":"Sample template pasted · Undo available"));
      return next;
    }catch(problem){
      if(installed){
        const previous=await bridge.switchRemoval(token,"undo");
        await installRemoval(previous,undo);
        setWorkspace(previous);setRemovalHistory(undefined);
      }
      await bridge.discardRemoval(token);
      throw problem;
    }
  }
  function readSpecimenSource(key:string) {
    if(!fitWorkspace||!canMerge)throw Error(zh?"请重新选择标本。":"Select a specimen again.");
    return readSpecimenBundle(fitWorkspace,key,sampleBundles.read,scopeLibrary.read,zh);
  }
  const bindSpecimen=(clip:SpecimenClip)=>bindSpecimenBundle(clip,readSpecimenSource);
  async function prepareSpecimen(clip:SpecimenClip,pairs:Pairing[]):Promise<SpecimenReview> {
    if(!acceptedWorkspace||!fitWorkspace||!clip.source||busy||lock.current||previewActive||pendingBundle)
      throw Error(zh?"请重新选择标本。":"Select a specimen again.");
    const owner=acceptedWorkspace;
    const source=readSpecimenSource(clip.source);
    const plan=specimenAssignments(fitWorkspace,clip,source,pairs,aliases.current,zh);
    const undo=captureView(),token=crypto.randomUUID();
    const cancel=()=>{void bridge.discardRemoval(token).catch(sampleBundles.fail)};
    try {
      const prepared=await bridge.prepareSampleTransfer({token,zh,...plan.transfers[0],transfers:plan.transfers});
      const after=withLinkedLabels(prepared.workspace,origins)!;
      const {presentation,...details}=specimenPresentation(fitWorkspace,after,undo.presentation,source,plan,zh);
      return {...details,cancel,commit:()=>applyBundle({owner,token,undo,presentation},"specimenBundle")};
    }catch(problem){
      await bridge.discardRemoval(token);
      throw problem;
    }
  }
  function deleteEvents(choice: RemovalChoice) {
    if (!workspace || !removal || removalBlocked(choice) || busy || lock.current) return;
    const {targets,action,branch,wells} = removal;
    let pending = blanks;
    if (wells) {
      try {
        const checked = plateRemoval(workspace, blanks, wells.request, plannedControlChannels, zh);
        pending = checked.remaining;
        if (!targets.length) {
          changeReservations(pending, reconcileLayout(workspace, pending, layout), false);
          showRemoval(undefined);
          return;
        }
      } catch(e) {
        setError(e instanceof Error ? e.message : String(e));
        return;
      }
    }
    const ids = targets.map(s=>s.id), subject=targets[0];
    const gate = subject?.gates.find(g=>g.id===choice.gate);
    const token=crypto.randomUUID();
    void run(async()=>{
      const undo=captureView();
      if ((branch || wells) && (branch ?? wells)!.signature !== JSON.stringify(undo.presentation ?? null))
        throw Error(zh?"项目已变化，请重新选择。":"Project changed. Review the selection again.");
      let installed=false;
      try {
        const prepared=await bridge.prepareRemoval({
          ids, token, zh, mode:choice.mode, totals:targets.map(s=>s.events), branches:branch?.plan,
          subset:gate && gate.count!=null && (choice.mode==="inside"||choice.mode==="outside")
            ? {sample_id:subject.id,gate_id:gate.id,mode:choice.mode,events:subject.events,count:gate.count}
            : undefined
        });
        const presentation=removalPresentation(workspace,prepared,undo.presentation,pending,layout,zh,branch?.plan);
        const gone = new Set(prepared.removed);
        const after:RemovalView={
          presentation, loaded:new Map([...loaded].filter(([,id])=>!gone.has(id))),
          session: branch && !gone.size ? undo.session : {},
        };
        const next=await bridge.switchRemoval(token,"commit");
        installed=true;
        const base=packages.current.get(undo.session);
        if(base)packages.current.set(after.session,base);
        await installRemoval(next,after);
        setRemovalHistory({token,redo:false,other:undo,action:branch?.plan.kind ?? action});
        showRemoval(undefined);
        setToast(branch || wells ? (zh?"已删除所选项目 · 可撤销":"Selection deleted · Undo available")
          : zh ? (action==="sample"?"已删除样本 · 可撤销":"已删除事件 · 可撤销")
          : (action==="sample"?"Samples deleted · Undo available":"Events deleted · Undo available"));
        return next;
      } catch(error) {
        if (installed) {
          const old=await bridge.switchRemoval(token,"undo");
          await installRemoval(old,undo);
          setWorkspace(old);
          setRemovalHistory(undefined);showRemoval(undefined);
        }
        await bridge.discardRemoval(token);
        if (zh && error instanceof Error) {
          if(error.message==="Event selection changed.") throw Error("样本或门已变化，请重新选择。");
          if(error.message==="Event selection unavailable.") throw Error("无法核对所选门的全部事件。");
          if(error.message==="Unsupported event source.") throw Error("该数据来源不支持删除事件。");
        }
        throw error;
      }
    });
  }
  function changeReservations(rows:BlankRow[], work:WorkLayout, redo:boolean) {
    if (!workspace || !fitWorkspace || !mergeFrom || reportEdit || lock.current || busy) return;
    validateBlanks(rows, work);
    const signature = JSON.stringify(projectSettings(rows, {work}) ?? null);
    rememberReservations({owner:workspace, session:viewSession.current, rows:blanks, work:layout, redo, signature});
    replaceBlanks(rows);
    replaceLayout(work);
    setError("");
    setToast(redo ? (zh?"已恢复预排":"Reservations restored") : (zh?"已移除预排 · 可撤销":"Reservations removed · Undo available"));
  }
  const reservationCurrent = () => !!reservationHistory && reservationHistory.owner === workspace &&
    reservationHistory.session === viewSession.current && reservationHistory.signature === JSON.stringify(projectSettings() ?? null);
  const reservationDirection = (redo:boolean) => !!reservationHistory && !!mergeFrom && !reportEdit && reservationHistory.redo === redo;
  useEffect(() => {
    if (reservationHistory && !reservationCurrent()) rememberReservations(undefined);
  });
  // Deletions and complete sample pastes use a single engine + view snapshot.
  // Never replace subsequent user edits with the older view settings.
  useEffect(()=>{
    if (!removalHistory || busy || gatePlot || previewActive) return;
    const h=removalHistory;
    const signature=JSON.stringify(projectSettings()??null);
    if (bridge.removalTicket(acceptedWorkspace)===h.token && (h.signature===undefined || h.signature===signature)) {
      h.signature=signature;
      return;
    }
    setRemovalHistory(undefined);
    void bridge.discardRemoval(h.token).catch(()=>{});
  });
  const removalDirection=(redo:boolean)=>!!removalHistory && bridge.removalTicket(acceptedWorkspace)===removalHistory.token && removalHistory.redo===redo;
  function historyCommand(redo:boolean) {
    if (busy || lock.current) return;
    if (reservationHistory && reservationDirection(redo)) {
      if (!reservationCurrent()) { rememberReservations(undefined); return; }
      try {
        changeReservations(reservationHistory.rows, reservationHistory.work, !redo);
      } catch(e) {
        setError(e instanceof Error ? e.message : String(e));
      }
      return;
    }
    const fitStep = redo ? fitEdits.redo : fitEdits.undo;
    if(fitStep){fitStep();return;}
    if (!removalHistory || !removalDirection(redo)) {
      const history=workspace?.edit_history;
      if (history && (redo ? history.can_redo : history.can_undo)) {
        const label=redo ? history.redo_label : history.undo_label;
        const owner=redo ? history.redo_sample_id : history.undo_sample_id;
        const local=label && ["add_gate","set_gate","add_partition","create_plot","reorder_plots"].includes(label);
        void run(redo ? bridge.redoEdit : bridge.undoEdit, "", local ? plotEdit(owner) : undefined);
      }
      return;
    }
    const history=removalHistory;
    void run(async()=>{
      const current=captureView();
      if (history.signature!==undefined && history.signature!==JSON.stringify(current.presentation??null))
        throw Error(zh?"项目已变化，不能恢复之前的快照。":"The project has changed.");
      const next=await bridge.switchRemoval(history.token,redo?"redo":"undo");
      try {
        await installRemoval(next,history.other);
      } catch(error) {
        const prior=await bridge.switchRemoval(history.token,redo?"undo":"redo");
        await installRemoval(prior,current);
        setWorkspace(prior);
        throw error;
      }
      setRemovalHistory({token:history.token,redo:!redo,other:current,action:history.action});
      setToast(redo ? (zh?"已重做删除":"Deletion redone") : (zh?"已撤销删除":"Deletion undone"));
      return next;
    });
  }
  const [resuming,setResuming]=useState<{name:string;cancel:AbortController}>();
  const resume=async(item:Progress,file?:Entry)=>{
    if(await replacing())void run(async()=>{
      const cancel=new AbortController();
      setResuming({name:item.name,cancel});
      const result=await restoreProgress(item,cancel.signal).catch(error=>{
        if(!cancel.signal.aborted)throw error;
      }).finally(()=>setResuming(undefined));
      if(!result)return;
      const {view,loaded,reason,experiment}=result;
      resetProjectView();
      await restoreView(view,undefined,item.sources);
      const source=file && item.sources.some(o=>o.id===file.id && o.sha===file.digest)?file:undefined;
      if(experiment && source){
        rawGroups.current=rawDestinations();
        const row=source.samples.find(t=>loaded.get(source.id+"/"+t.id)===view.active_id)??source.samples[0];
        if(row)setRecovered({file:source,tube:row,edits:[],reason});
      }
      autosave.resume(viewSession.current,item);
      experimentBaseline.current=view;
      setSourceFile(source);setLoaded(loaded);setOrigins(item.sources);setSnapshot(item.name);setLibrary(false);
      return view;
    });
  };
  const restore=async(r:Revision)=>{
    if(await replacing())void run(async()=>{
      const view=await restoreVersion(r);
      resetProjectView();
      await restoreView(view,undefined,r.sources);
      fileOrigins.current.set(viewSession.current,{
        type:"version",name:r.name,bytes:r.size,time:r.stamp*1000,revision:r.id,digest:r.sha
      });
      remember([{kind:"revision",version:r}]);
      setSourceFile(undefined);setLoaded(new Map());setOrigins(r.sources);setSnapshot(r.name);setExplorerRevision(r.id);setLibrary(false);
      return view;
    });
  };
  const openDemo=async()=>{
    if(!await replacing())return;
    void run(async()=>{
      const next=await bridge.replaceWithDemo(50000);
      resetProjectView();
      setSourceFile(undefined);setLoaded(new Map());setOrigins([]);setSnapshot("");setLibrary(false);
      return next;
    },t("app.demoLoaded"));
  };
  const installFile=async(view:OpenedProject, file:File)=>{
    resetProjectView();
    await restoreView(view);
    setSourceFile(undefined);setLoaded(new Map());setOrigins([]);setSnapshot("");setLibrary(false);
    remember([{kind:"json",file}]);
    return view;
  };
  const openProject=(file?:File)=>void run(async()=>{
    if(!bridge.webProject()){
      const view=await bridge.importProject();
      if(view){resetProjectView();await restoreView(view);}
      return view;
    }
    const chosen=file??await bridge.chooseProjectFile();
    if(!chosen)return;
    if(/\.ffpack$/i.test(chosen.name)){
      showImport(undefined);
      showPackage({kind:"open",file:chosen});
      return;
    }
    if(!await replacing())return;
    showImport(undefined);
    const digest=await fileDigest(chosen);
    const view=await installFile(await bridge.readProject(await chosen.text(),true),chosen);
    recordSource(chosen,digest,view);
    return view;
  });
  // Well sessions are distinct even if their engine sample IDs coincide.
  const packOwner=()=>tube ? bridge.wellSession(tube.id) ?? tube : viewSession.current;
  const startPackage=()=>{
    if(!acceptedWorkspace || lock.current)return;
    const base=packages.current.get(packOwner());
    const live=new Set(acceptedWorkspace.samples.map(s=>s.id));
    const refs: Original[]=[...(base?.originals??[]),...bridge.acquisitionReceipts(acceptedWorkspace)];
    for(const origin of origins) {
      if(!origin.sha || ncf)continue;
      const owner=loaded.get(origin.id+"/"+origin.sample);
      if(!owner && fileOrigins.current.get(viewSession.current)?.type!=="version")continue;
      if(owner && origin.sample==="fcs")
        refs.push({kind:"FCS",sha256:origin.sha,sample:owner});
      else refs.push({kind:"library",sha256:origin.sha,sample:origin.sample,owner});
    }
    if(ncf?.sha)refs.push({kind:"library",sha256:ncf.sha,sample:tube?.id,owner:sample?.id});
    const originals=originalReferences(live,refs);
    setError("");
    showPackage({kind:"save",source:{...base,originals,files:bridge.availableFcs(originals,base?.files)}});
  };
  const packageDialog=packageRequest && <ProjectPackage request={packageRequest} zh={zh}
    busy={busy} error={error} clearError={()=>setError("")}
    close={()=>{setError(""); showPackage(undefined);}}
    open={async rev=>{
      if(packageRequest.kind!=="open"||!await replacing())return;
      const file=packageRequest.file;
      void run(async()=>{
        const text=await packJob({kind:"open",file,end:rev.end,hash:rev.hash});
        const view=await installFile(await bridge.readProject(text,true,true),file);
        packages.current.set(viewSession.current,{file:file.slice(0,rev.end),sequence:rev.index.sequence,originals:rev.index.originals,files:sourceSlices(file,rev)});
        fileOrigins.current.set(viewSession.current,{type:"FFPACK",name:file.name,bytes:file.size,time:file.lastModified,revision:"v"+rev.index.sequence});
        showPackage(undefined);
        return view;
      });
    }}
    save={(retain,embed)=>{
      if(packageRequest.kind!=="save")return;
      const {source}=packageRequest;
      void run(async()=>{
        const owner=packOwner();
        const presentation=projectSettings();
        if(presentation && (!acceptedWorkspace || !boundPresentation(acceptedWorkspace,presentation)))
          throw Error(zh?"当前视图依赖实验库的外部标签，请在实验库中保存版本。":
            "View labels depend on the library. Save a library version instead.");
        const data=await bridge.writeProject(presentation,signing.records);
        const result=await packJob({kind:"save",data,originals:source.originals,base:retain?source.file:undefined,files:embed?source.files:undefined});
        bridge.downloadPack(result.file,result.sequence);
        packages.current.set(owner,{file:result.file,sequence:result.sequence,originals:source.originals,files:source.files});
        showPackage(undefined);
        setToast((zh?"已校验并开始下载":"Verified. Download started")+" · v"+result.sequence+" · "+result.file.size.toLocaleString()+" B");
      });
    }}/>;

  useEffect(()=>{
    if (!experimentSession || !acceptedWorkspace) return;
    const warn=(e:BeforeUnloadEvent)=>{
      if(experimentBaseline.current!==acceptedWorkspace){e.preventDefault();e.returnValue=true;}
    };
    window.addEventListener("beforeunload",warn);
    return ()=>window.removeEventListener("beforeunload",warn);
  },[acceptedWorkspace,experimentSession]);
  const save=()=>{
    if(lock.current)return;
    if(review){void run(downloadProject);return;}
    versionOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const suggested = (snapshot || sample?.name || 'Analysis').replace(/[\r\n]/g, '');
    askVersionName(Array.from(suggested).slice(0,160).join(''));
  };
  const saveNamedVersion=(title:string)=>{
    if(lock.current)return;
    askVersionName(undefined);
    void run(async()=>{
      if(ncf?.library?.compute&&tube&&bridge.usingServerWell()){
        const {id}=await bridge.saveServerWell(title,projectSettings());
        revisions.current.set(tube.id,id);
        setWellUrl(tube.id,ncf.sha);
      }else await saveVersion(title,origins,projectSettings(),signing.records);
      if(experimentSession)experimentBaseline.current=acceptedWorkspace;
      if(tube)autosavedWells.current.delete(tube.id);
      bridge.markWellSaved();setSnapshot(title);
    },zh?'分析版本已保存':'Version saved');
  };
  saveShortcut.current=hosted?save:()=>void run(downloadProject,t("app.exported"));
  const ensureBrowserEngine=async()=>{
    if(!workspace)return bridge.initializeEmissionAxisPreferences();
  };
  const openExperiment=(source:NcfExperiment)=>void run(async()=>{
    const {file}=source;
    const plan=experimentPlan(source,zh);
    const layout=openingLayout(plan.records);
    const cancel=new AbortController();
    const batchJob=(index:number):Transfer=>{
      const {row,analysis}=plan.records[index];
      return {cancel,name:row.name||"SD "+row.id,
        well:layout.wells ? analysis?.well : undefined,
        batch:{prepared:index,total:plan.records.length,staged:true,layout},
        axes:row.channels?.slice(0,2)??[],events:row.events,state:{received:0,size:0}};
    };
    const first=batchJob(0);
    setTransfer(first);
    try {
      const next=await bridge.importNcfExperiment(plan,({row},index)=>{
        const job=index===0 ? first : batchJob(index);
        if(index)setTransfer(job);
        return readTube(file,row,job,file.digest);
      },cancel.signal,()=>setTransfer(job=>job?.cancel===cancel && job.batch
        ? {...job,batch:{...job.batch,prepared:job.batch.total}} : job));
      experimentBaseline.current=next;
      rawGroups.current=rawDestinations(plan.groups);
      if(plan.groups)rawGroups.current.bind(source.tube.id,next.samples[plan.start].id,next);
      setLoaded(new Map(plan.records.map(({row},i)=>[file.id+"/"+row.id,next.samples[i].id])));
      setOrigins(plan.records.map(({row})=>({id:file.id,sample:row.id,path:file.path,name:row.name,sha:file.digest})));
      setSourceFile(file);
      return next;
    } catch(error) {
      if(!cancel.signal.aborted)throw error;
    } finally {setTransfer(null)}
  });
  const openTubeInWorkspace=(file:Entry,tube:Tube)=>{
    const loadedId=loaded.get(file.id+"/"+tube.id);
    const existing=workspace?.samples.find(s=>s.id===loadedId);
    if(!existing && inventory?.file.id===file.id && capacity && !capacity.fits(tube)) {
      // Keep this workspace and all its edits. A separate tab starts a fresh
      // bounded batch from the same, digest-guarded acquisition.
      const tab=window.open("about:blank","_blank");
      if(!tab){setError(zh?"请允许弹窗以在新标签页打开该采集。":"Allow pop-ups to open this acquisition in a new tab.");return;}
      tab.opener=null;
      tab.location.replace("/?"+new URLSearchParams({ncf:file.id,sha:inventory.file.digest,sd:tube.id,scope:"selected"}));
      return;
    }
    const load=async()=>{
      await ensureBrowserEngine();
      const key=file.id+"/"+tube.id;
      const rememberFile=()=>{
        if(tube.id==="fcs" && file.digest)remember([{kind:"library",entry:file,tube}]);
      };
      const origin=origins.find(s=>s.id===file.id&&s.sample===tube.id);
      if((experimentSession?.file.id===file.id && file.digest!==experimentSession.file.digest) ||
          (origin?.sha && origin.sha!==file.digest))
        throw Error(zh?"文件版本已变更，请重新打开。":"Source version changed. Reopen the file.");
      if(existing){
        const w=await bridge.selectSample(existing.id);
        if(experimentSession&&experimentBaseline.current===acceptedWorkspace)experimentBaseline.current=w;
        rememberFile();
        setSourceFile(file);setLibrary(false);return w;
      }
      if(origin)throw Error(zh?'此样本已在当前工作区':'This sample is already open.');
      const job:Transfer={name:tube.name||file.path,axes:tube.channels?.slice(0,2)??[],events:tube.events,
        cancel:new AbortController(),state:{received:0,size:0}};
      setTransfer(job);
      const groups=experimentSession?.file.id===file.id ? (rawGroups.current??=rawDestinations()) : undefined;
      const w=await openTube(file,tube,job,groups?.target(tube.id,zh)).catch(error=>{
        if(!job.cancel.signal.aborted)throw error;
      }).finally(()=>setTransfer(null));
      if(!w)return;
      if(experimentSession&&!acceptedWorkspace)experimentBaseline.current=w;
      const added=w.samples.filter(s=>!workspace?.samples.some(prev=>prev.id===s.id));
      if(added.length===1){
        groups?.bind(tube.id,added[0].id,w);
        setLoaded(old=>new Map(old).set(key,added[0].id));
      }
      setSourceFile(file);
      rememberFile();
      setOrigins(old=>[...old,{id:file.id,sample:tube.id,path:file.path,name:tube.name,sha:file.digest}]);
      setLibrary(false);return w;
    };
    if(existing && !library)changeSample(existing.name+" · SD "+tube.id,load);
    else void run(load);
  };
  const rawDisabled=busy||previewActive||!!gatePlot||!!transfer||!!reportEdit||pendingReportReturn;
  // Decode one SD at a time. Each successful import has a single, unambiguous
  // sample ID, even if names repeat. Preserve completed work on cancel/error.
  const loadRemaining=()=>void run(async()=>{
    if(!inventory || !workspace || rawDisabled)return;
    const {file}=inventory;
    const remaining=capacity?.batch??[];
    if(!remaining.length)return;
    const conflicts=new Set(origins.filter(o=>o.id===file.id).map(o=>o.sample));
    if(remaining.some(t=>conflicts.has(t.id)))
      throw Error(zh?"样本来源不一致，请重新打开文件。":"Source mismatch. Reopen the file.");
    const cancel=new AbortController();
    let current=workspace;
    const ids=new Set(workspace.samples.map(s=>s.id));
    const imported=new Map<string,string>();
    const sources:Source[]=[];
    const groups=rawGroups.current??=rawDestinations();
    await ensureBrowserEngine();
    try{
      for(const tube of remaining){
        if(cancel.signal.aborted)break;
        const job:Transfer={cancel,name:tube.name||"SD "+tube.id,
          batch:{prepared:sources.length,total:remaining.length,staged:false},
          axes:tube.channels?.slice(0,2)??[],events:tube.events,state:{received:0,size:0}};
        setTransfer(job);
        current=await openTube(file,tube,job,groups.target(tube.id,zh));
        const added=current.samples.filter(s=>!ids.has(s.id));
        if(added.length!==1)throw Error(zh?"无法识别新样本":"Cannot identify the imported sample.");
        ids.add(added[0].id);
        groups.bind(tube.id,added[0].id,current);
        imported.set(file.id+"/"+tube.id,added[0].id);
        sources.push({id:file.id,sample:tube.id,path:file.path,name:tube.name,sha:file.digest});
      }
    }catch(error){
      if(!cancel.signal.aborted)setError(error instanceof Error?error.message:String(error));
    }finally{setTransfer(null)}
    if(!sources.length)return;
    setLoaded(old=>new Map([...old,...imported]));
    setOrigins(old=>[...old,...sources]);
    if(workspace.active_id && current.active_id!==workspace.active_id){
      try{current=await bridge.selectSample(workspace.active_id)}
      catch(error){setError(error instanceof Error?error.message:String(error))}
    }
    return current;
  });
  function moveRecord(step:number){
    if(!inventory || rawDisabled)return;
    const dest=adjacentRecord(inventory,step);
    if(dest)return ()=>openTubeInWorkspace(inventory.file,dest);
  }
  const openLocal:OpenLocal=(file,mode)=>{
    if(ncf||busy||reportEdit||previewActive||gatePlot||transfer)return;
    if(mode==="copy")showCopy({kind:"file",file});
    else if(mode==="template"){
      if(sample)openTemplate({source:sample.id,load:true,localFile:file});
    }else if(/\.fcs$/i.test(file.name))showImport({kind:"root",id:null,ordinary:true,initialFile:file});
    else openProject(file);
  };
  const importDialog=importTarget&&!ncf&&<ImportFcs workspace={workspace} error={error} warn={setError}
    openProject={importTarget.allowProject ? openProject : undefined}
    imported={files=>remember(files.slice(0,10).map(file=>({kind:"fcs",file})))}
    busy={busy} target={importTarget} close={()=>showImport(undefined)}
    run={fn=>run(async()=>{
      await ensureBrowserEngine();
      const view=await fn();
      setLibrary(false);
      return view;
    })}/>;
  const copyExperiment = mergeFrom && !review && !reportEdit && workspace && hasProject ?
    ()=>showCopy({kind:"current",workspace,rows:blanks,layout,plateIdentities}) : undefined;
  const copyDialog = copyFrom && <ExperimentCopy source={copyFrom} close={()=>showCopy(undefined)}/>;
  const explorerAllowed = hosted && !review;
  const explorerOpen = explorerAllowed && filePanel.visible && !focusPlot && !zoomed;
  // Unplaced samples still need the work list. Keep an empty grid folded
  // until the user opens it or assigns a well. Raw records have their own list.
  const plateAvailable=!!workspace && hasPlateTarget(!!sample,workspace.samples.length,!!mergeFrom && !!blanks.length);
  const plateOpen=plateAvailable && (plateOverride ?? (!experimentSession &&
    (!!ncf || !!plannedWells.length || !!workspace?.samples.some(s=>s.location))));
  const plateControl = {open:plateOpen, change:showPlate, commands:plateCommands};
  const plateHint=plateAvailable?undefined:(zh?"请先导入或新建样本":"Import or create a sample first");
  const plateBlocked=!plateAvailable||busy||!!gatePlot||previewActive||!!reportEdit||!!transfer||!!pendingReportReturn;
  const togglePlate=()=>{
    if(!plateAvailable)return;
    if(window.innerWidth<1000&&explorerOpen)filePanel.set(false);
    setSpectrumTree(active?.kind==="spectrum");
    showInspector(false);
    showPlate(treeHidden||!plateOpen);
    toggleTree(false);
    toggleFocus(false);
  };
  const toggleFiles=()=>{
    if(!explorerOpen){setHideLeft(false);toggleFocus(false);zoom(false);if(window.innerWidth<1000)toggleTree(true);}
    filePanel.set(!explorerOpen);
  };
  useExplorerLaunch({enabled:explorerAllowed&&!ncf&&!hasProject&&library&&!busy&&!ticket,
    onAdd:openTubeInWorkspace,onRestore:restore,onError:setError});
  const enterWorkspace=()=>void run(async()=>{
    const view=await ensureBrowserEngine();
    setLibrary(false);
    return view;
  });
  const newBlank=()=>{
    if(library&&!hasProject)enterWorkspace();
    else window.open(blankAddress(),"_blank","noopener,noreferrer");
  };
  const menuBlocked=busy || !!transfer || !!gatePlot || previewActive || !!reportEdit || !!scopeRequest ||
    !!modal || !!batch || !!copyFrom || !!importTarget || !!gateToRename || !!gateToDelete || !!logicalEditor;
  const reopenDocument=(doc:RecentDocument)=>{
    if(menuBlocked || lock.current)return;
    if(doc.kind==="revision")return restore(doc.version);
    if(doc.kind==="library"){
      // Never switch to an unrelated version just because the path still matches.
      const current=origins.find(s=>s.id===doc.entry.id && s.sample===doc.tube.id);
      if(current && current.sha!==doc.entry.digest){
        setError(zh?"来源版本不同，请从实验库重新打开。":"Different source version. Reopen from the library.");
        return;
      }
      return openTubeInWorkspace(doc.entry,doc.tube);
    }
    if(doc.kind==="json")return openProject(doc.file);
    showImport({kind:"root",id:null,ordinary:true,initialFile:doc.file});
  };
  const viewLibrary=()=>{
    if(ncf?.library||experimentSession||reportEdit){window.open("/","_blank","noopener");return}
    cancelPreview();setLibrary(true);
  };
  const fileMenu=<FileMenu studio={hosted}
    library={!library&&!review?viewLibrary:undefined}
    audit={!library&&ncf?.library&&tube&&sample?()=>setAuditOpen(true):undefined} zh={zh} blocked={menuBlocked} start={newBlank}
    info={!library && workspace ? {
      source:ncf?{name:ncf.name,type:"NCF",digest:ncf.sha}:fileOrigins.current.get(viewSession.current),
      count:workspace.samples.length,active:sample,build:packageInfo.version
    }:undefined}
    print={!library && !ncf && sample && !recent.failed ? ()=>reportLibrary.tools.open(sample.id,true) : undefined}
    batchPrint={!library && fieldWorkspace && sample ? ()=>setBatchReport({level:"sample",ids:[]}) : undefined}
    recent={!ncf&&!experimentSession?{items:documents,reopen:reopenDocument,clear:()=>setDocuments([])}:undefined}
    open={!ncf&&!experimentSession?()=>showImport({kind:"root",id:null,ordinary:true,allowProject:true}):undefined}
    folder={!ncf&&!experimentSession?()=>showImport({kind:"root",id:null,folder:true}):undefined}
    fromCurrent={!library?copyExperiment:undefined}
    save={!library&&!review&&hasProject?save:undefined} saveWell={!!ncf?.library}
    pack={!library&&hasProject&&bridge.webProject()?startPackage:undefined}
    download={!library&&workspace?()=>void run(downloadProject,t("app.exported")):undefined}
    sign={library?undefined:signing.openReview} canClose={!library&&!ncf&&!experimentSession&&hasProject}/>;
  const thresholdView=active&&allViews.find(v=>v.id===active.id&&v.sample_id===sample?.id);
  const canThreshold=!!(thresholdView&&active&&!activeFit&&!activeLayers&&
    previewable(active,thresholdView.data)&&!mainCompensationPreview);
  useLayoutEffect(()=>{thresholdReady.current=canThreshold;},[canThreshold]);
  // Both the plot header and the experiment tree use the same worker plan.
  // Read the current bindings after the asynchronous check, under the edit lock.
  const deletionContext = {
    owner:acceptedWorkspace, workspace,
    limits:recent.limits,
    views:()=>fitWorkspace && !ncf && !origins.length ? projectViews(viewSession.current,fitWorkspace) : undefined,
    reports:reportLibrary.archive, scope:scopeLibrary.archive,
    overlay:appliedLayers.size ? (s:Sample,p:PlotState)=>appliedLayers.get(layerId(projectionKey(s,p))) : undefined,
    fit:(id:string,plot:string)=>fitViews.get(id,plot)?.record.name,
    records:fits.records,
  };
  const latestDeletion = useRef(deletionContext);
  useLayoutEffect(()=>{latestDeletion.current=deletionContext});
  const replaceAnalysis = (source: string, targets: string[]) => {
    if (!workspace || !canDropSample || lock.current || pendingReportReturn || mainCompensationPreview) return;
    // A drop can edit other samples without ever changing the active one.
    // Snapshot enabled controls before run locks them. Keep the committed
    // selection visible until the replacement and its presentation arrive.
    markReplacement(source);
    void run(async () => {
      checkReplacement(workspace, source, targets, aliases.current, deletionContext, zh);
      const next = await bridge.replaceSampleAnalysis(source, targets);
      copyAnalysisDisplay(analysisIds(next, source, targets));
      setToast(zh ? `已替换 ${targets.length} 个样本的分析和补偿 · 可撤销`
        : `Analysis and compensation replaced · ${targets.length} sample${targets.length === 1 ? "" : "s"} · Undo available`);
      return next;
    }).finally(()=>markReplacement());
  };
  const deleteSinglePlot = (target:PlotState, tree:boolean, pending?:NonNullable<typeof impact>) => {
    if (!acceptedWorkspace || busy || gatePlot || previewActive || mainCompensationPreview ||
        (impact && impact!==pending)) return;
    const owner = pending?.owner ?? acceptedWorkspace;
    const changed = zh ? "图或依赖已改变。请取消后重新检查。" : "The plot or its links changed. Cancel and review again.";
    void run(async()=>{
      const plan = await bridge.plotDeleteImpact(target.id);
      const current = latestDeletion.current;
      if (owner!==current.owner || !current.workspace) throw Error(changed);
      const review = singlePlotReview(current.workspace,target,plan,current);
      if (!review || (pending && JSON.stringify(pending.review)!==JSON.stringify(review))) throw Error(changed);
      if (review.confirm && !pending) {
        setImpact({review,owner,target,tree});
        return;
      }
      const next = await bridge.deletePlot(target.id);
      if (pending) setImpact(null);
      return next;
    });
  };
  const cancelPlotDeletion = () => {
    if (!impact || lock.current) return;
    setImpact(null);
    setError("");
    requestAnimationFrame(()=>{
      if (document.activeElement!==document.body) return;
      const selector=impact.tree ? ".experiment-plot[data-plot-id]" : ".plot-tile[data-plot-id]";
      const plot=Array.from(document.querySelectorAll<HTMLElement>(selector)).find(el=>el.dataset.plotId===impact.target.id);
      (impact.tree ? plot : plot?.querySelector<HTMLElement>(".plot-titlebar .destructive"))?.focus({preventScroll:true});
    });
  };
  if(copyLoading)return <OpeningScreen status={zh?"正在新建实验…":"Creating experiment…"}/>;
  if(!workspace && !wellConfirmation.dialog && (experimentSession || (ncf?.library && tube))){
    const name=experimentSession?.file.path ?? ncf?.name;
    if(transfer)return <OpeningScreen name={name} job={transfer}/>;
    if(busy)return <OpeningScreen name={name} status={zh?"正在准备实验…":"Preparing experiment…"}/>;
    return <OpeningScreen name={name} status={error || (zh?"载入已取消":"Sample load cancelled")}
      retry={()=>experimentSession ? openExperiment(experimentSession) : tube && moveWell(tube)}>
      {experimentSession && !experimentSession.selectedOnly && experimentSession.file.samples.length>1 &&
        <a href={"/?"+new URLSearchParams({ncf:experimentSession.file.id,sha:experimentSession.file.digest,sd:experimentSession.tube.id,scope:"selected"})}>
          {zh?"仅打开所选采集":"Open the selected acquisition only"}
        </a>}
      {ncf?.library?.compute && !ncf.library.revision && tube &&
        <a href={"/?"+new URLSearchParams({ncf:ncf.library.key,sha:ncf.sha,sd:tube.id,engine:"browser"})}>
          {zh?"改用浏览器计算（将下载本孔全量事件）":"Use browser instead (downloads the full well)"}
        </a>}
    </OpeningScreen>;
  }
  if(library)return <div className={hosted?"ff-library-host":undefined} data-theme={studioTheme}>{copyDialog}{importDialog}
    {qcReports.open&&qcReports.instrumentOpen&&<InstrumentQcReports history={qcReports} standalone close={()=>qcReports.show(false)}/>}
    {packageDialog}
    {resuming&&<OpeningScreen name={resuming.name} status={zh?"正在校验并恢复分析…":"Verifying and restoring analysis…"}>
      <button type="button" onClick={()=>resuming.cancel.abort()}>{zh?"取消载入":"Cancel load"}</button>
    </OpeningScreen>}
    <DataLibrary openAccount={openAccount} resume={resume} instrument={()=>qcReports.showInstrument()} traditionalIcons={display.traditionalIcons} fromExperiment={showCopy} folder={()=>showImport({kind:"root",id:null,folder:true})} comfortable={display.comfortable} settings={settings} transfer={transfer} busy={busy} error={error} workspace={workspace??null} back={enterWorkspace}
    fileMenu={fileMenu}
    openFiles={()=>showImport({kind:"root",id:null,ordinary:true,allowProject:true})}
    local={()=>showImport({kind:"root",id:null,ordinary:true})}
    openLocal={openLocal} project={()=>openProject()} restore={restore}
    demo={openDemo}
    loaded={loaded} add={openTubeInWorkspace}/></div>;
  const inspector=active&&sample&&workspace&&(
              <div className="plot-inspector" hidden={!inspectorShown}>
              {hosted&&<header className="dock-heading">
                <SlidersHorizontal size={14}/><strong>{zh?"图表设置":"Plot settings"}</strong>
                {active.kind!=="spectrum"&&<button className="icon-button" aria-label={zh?"关闭图表设置":"Close plot settings"} onClick={()=>showInspector(false)}><X size={15}/></button>}
              </header>}
              <div className="property-row">
                <label>
                  {t("plots.name")}
                  <input
                    key={`${active.id}:${active.name}`}
                    aria-label={t("plots.name")}
                    defaultValue={active.name}
                    disabled={busy||active.can_rename===false}
                    title={active.can_rename===false?t('controlGates.protectedPlot'):undefined}
                    onBlur={(e) => {
                      const name = e.target.value.trim();
                      if (name && name !== active.name)
                        void run(() => bridge.setPlot(active.id, { name }));
                    }}
                  />
                </label>
                <label>
                  {t("plots.kind")}
                  <select
                    aria-label={t("plots.kind")}
                    value={active.kind}
                    disabled={busy||active.allowed_kinds?.length===1}
                    onChange={(e) => {
                      changeKind(e.target.value as PlotKind);
                    }}
                  >
                    {(["density", "scatter", "contour", "histogram", "spectrum"] as const).map(
                      (kind) => (
                        <option key={kind} value={kind} disabled={!!active.allowed_kinds&&!active.allowed_kinds.includes(kind)}>
                          {t(`plots.kind.${kind}`)}
                        </option>
                      ),
                    )}
                  </select>
                </label>
                {active.kind==='contour'&&<label>{t('plots.contourPercent')}<select aria-label={t('plots.contourPercent')} value={active.contour_percent??10} disabled={busy} onChange={event=>void run(()=>bridge.setPlot(active.id,{contour_percent:Number(event.target.value) as 2|5|10}))}>{[2,5,10].map(value=><option key={value} value={value}>{value}%</option>)}</select></label>}
                {active.kind==='contour'&&<label title={t('plots.showOutliersHint')}><input type="checkbox" checked={active.show_outliers??true} disabled={busy} onChange={event=>void run(()=>bridge.setPlot(active.id,{show_outliers:event.target.checked}))}/>{t('plots.showOutliers')}</label>}
                <label>
                  {t("plots.population")}
                  <select
                    aria-label={t("plots.population")}
                    value={active.population_gate_id ?? ""}
                    disabled={busy}
                    onChange={(e) =>
                      void run(() =>
                        bridge.setPlotPopulation(
                          active.id,
                          e.target.value || null,
                        ),
                      )
                    }
                  >
                    <option value="">{t("app.allEvents")}</option>
                    {sample.gates.map((g) => (
                      <option key={g.id} value={g.id} disabled={blocked.has(g.id)}>
                        {g.name || g.id} · {formatAvailableNumber(g.count,g.available,0)}
                      </option>
                    ))}
                  </select>
                </label>
                {button(
                  "plots.fromGate",
                  () => selected && create(sample.id, selected),
                  !selected || selected.available===false,
                )}
              </div>
              {active.kind==='spectrum'?<div className="spectrum-active-controls"><button className="button" disabled={busy} onClick={()=>setSpectrumEditor({sampleId:sample.id,plotId:active.id})}>{t('spectrum.settings')}</button><details><summary>{zh?"标记与门的联动":"Linked markers"}</summary><p className="muted small">{t('spectrum.markerLinkHelp')}</p></details><AxisSyncPreference referenceOnly={hosted} disabled={busy} checked={workspace.emission_axis_preferences?.reuse_across_populations??true} onChange={value=>void run(()=>bridge.setEmissionAxisPreferences(value))}/></div>:<>
              <div className="property-axes">
                {(
                  ["x", ...(active.kind === "histogram" ? [] : ["y"])] as (
                    "x" | "y"
                  )[]
                ).map((axis) => (
                  <Axis
                    key={`${active.id}:${axis}`}
                    axis={axis}
                    workspace={{ ...workspace, settings: active.settings }}
                    logicleSetting={active.logicle_settings?.[active.settings[axis]]}
                    disabled={busy}
                    onChange={(transform, channel, logicle) =>
                      changeAxes(sample,active)({
                        ...active.settings,
                        [axis]: channel,
                        [`${axis}_transform`]: transform,
                      }, undefined, logicle)
                    }
                  />
                ))}
              </div>
              <PlotAxisRanges profileNote={overlayAxisNote} key={JSON.stringify([active.id,active.settings,active.axis_ranges,!!overlayAxisNote])} plot={active} bounds={workspace.plot?.raw_bounds} disabled={busy} onApply={ranges=>changeAxes(sample,active)(active.settings,ranges)}/>
              {hosted&&<label className="axis-sync-preference" title={syncScaleHint(zh)}>
                <input className="sync-plot-preference" type="checkbox" disabled={busy||previewActive}
                  checked={analysisPrefs.synchronizeScale}
                  onChange={e=>patchOptions({synchronizeScale:e.target.checked})}/>
                {syncScaleLabel(zh)}
              </label>}
              <AxisSyncPreference referenceOnly={hosted} disabled={busy} checked={workspace.emission_axis_preferences?.reuse_across_populations??true} onChange={value=>void run(()=>bridge.setEmissionAxisPreferences(value))}/>
              </>}
              </div>
  );
  const matches=tube&&sample?compareGates(tube,sample).filter(r=>r.delta===0).length:0;
  const sourceTitle=zh?"NCF 原始数据":"NCF source";
  const originalExperiment=experimentSession && !experimentSession.reason && (experimentSession.review || recovered)
    ? experimentSession : undefined;
  const pasteAvailable=!!clipboard&&!!active&&!!sample&&!activeFit&&active.kind!=="spectrum"&&
    active.visible&&clipboard.axes===signature(active,sample);
  const plotCommands={
    copy:{
      label:hasGateTarget ? (zh?"复制门":"Copy gate")+(gateClip&&gateCount(gateClip)>1?" ("+gateCount(gateClip)+")":"")
        : (zh?"复制当前图":"Copy active plot"),
      hint:hasGateTarget&&!gateClip?(zh?"选区含不可复制的门":"Selection contains a gate that cannot be copied"):undefined,
      invoke:hasGateTarget&&gateClip?copySelectedGates:undefined
    },
    paste:{
      label:(zh?"粘贴门":"Paste gate")+(clipboard&&gateCount(clipboard)>1?" ("+gateCount(clipboard)+")":""),
      hint:clipboard&&!pasteAvailable?(zh?"请先匹配通道与坐标尺度":"Match the axes and scales before pasting a gate")
        :clipboard?.additional?(zh?"按组逐项粘贴，可逐项撤销":"Paste in order. Undo each edit separately."):undefined,
      invoke:pasteAvailable&&active&&clipboard?()=>void run(()=>pasteGate(active,clipboard)):undefined
    }
  };
  const plotDisplay:PlotDisplayOptions | undefined = active ? {
    appearance:appearance.get(active.id),
    changeAppearance:patch=>appearance.change(active.id,patch),
    togglePseudocolor:()=>appearance.togglePseudocolor(active.id),
    recent:recent.active(active.id)?()=>recent.open(active.id):undefined,
    limited:recent.limited(active.id),
    contour:patch=>void run(()=>bridge.setPlot(active.id,patch)),
    overlayHistogram:active.kind==="histogram"&&activeLayers?{
      value:activeLayers, disabled:busy, onChange:format=>applyOverlay({...activeLayers,...format})
    }:undefined,
  } : undefined;
  const imageReady=!dragFrame&&!!active&&(active.kind!=="spectrum"||!!spectrum)&&(!activeFit||statsReady)&&!busy&&!previewActive&&
    !gatePlot&&tool==="select"&&visible.some(v=>v.id===active.id&&v.sample_id===sample?.id&&v.data.available!==false);
  const overlayReady=!!active&&!activeFit&&!busy&&!previewActive&&!gatePlot&&tool==="select"&&
    (active.kind==="histogram"||active.kind==="scatter");
  const openBiVariatePlots=()=>openModal('bivariate-plots');
  const canAnalyze=!!sample&&!busy&&!previewActive&&!gatePlot;
  const plotProperties=()=>{
    if(!sample||!active||!canAnalyze||lock.current)return;
    if(activeFit)beginFit(activeFit.record.input.kind,"update");
    else if(active.kind==="spectrum")setSpectrumEditor({sampleId:sample.id,plotId:active.id});
    else {showInspector(focusPlot||!showProperties);toggleFocus(false)}
  };
  const canSetGain=canAnalyze&&!reportEdit&&!pendingReportReturn;
  const clearPostGain=sample?.post_gain
    ? ()=>void run(()=>bridge.setPostGain(sample,sample.channels.map(()=>1)))
    : undefined;
  const canEditPlot=canAnalyze&&!!active&&active.kind!=="spectrum"&&!activeFit;
  const menuAxes=canEditPlot && active?.visible && sample
    ? visible.find(v=>v.id===active.id&&v.sample_id===sample.id&&v.data.available!==false)?.data
    : undefined;
  const canCompensate=canAnalyze&&!sample?.fcs_only_unmixed;
  const canBatch=canAnalyze&&!!fieldWorkspace&&!reportEdit;
  const copyActive=hasGateTarget ? plotCommands.copy.invoke : imageReady?()=>{copyGate(undefined);sharePlot("image")}:undefined;
  const blockClipboard=busy||!!gatePlot||previewActive||tool!=="select"||!!reportEdit;
  const canUndo=!busy&&!!(fitEdits.undo||reservationDirection(false)||removalDirection(false)||workspace?.edit_history?.can_undo);
  const canRedo=!busy&&!!(fitEdits.redo||reservationDirection(true)||removalDirection(true)||workspace?.edit_history?.can_redo);
  const statsPossible=canEditPlot;
  const chooseDrawingTool=(kind:DrawingTool,continuous=false)=>{
    pin(continuous && kind!=="select"?kind:null);
    exitViewTool();
    setTool(kind);
  };
  const menuGate=chosen.single;
  const gateUnavailable=!canAnalyze||!menuGate||menuGate.available===false;
  const populationId=activeFit?activeFit.record.input.gate_id:active?.population_gate_id;
  const populationName=sample?.gates.find(g=>g.id===populationId)?.name || populationId || t("app.allEvents");
  const setPopulation=(id:string|null)=>{
    if(!active||!canAnalyze)return;
    if(activeFit)fitEdits.gate(activeFit,id);
    else void run(()=>bridge.setPlotPopulation(active.id,id));
  };
  const convertPlot=(k:GatePlotKind|"spectrum")=>k==="djf"||k==="proliferation"?beginFit(k,"convert"):changeKind(k);
  const menuKind=activeFit?(activeFit.record.input.kind==="proliferation"?"proliferation":"djf"):active?.kind;
  const kindName=(k:GatePlotKind|"spectrum")=>k==="djf"||k==="proliferation"?fitLabel({kind:k},zh):t(`plots.kind.${k}`);
  const kindIcon=(k:GatePlotKind|"spectrum")=>k==="djf"||k==="proliferation"?<FitGlyph cycle={k==="djf"}/>:<PlotGlyph kind={k}/>;
  const drawingCommands=[
    ["select",t("app.select"),MousePointer2],
    ["rectangle",t("app.rectangle"),Square],
    ["ellipse",t("app.ellipse"),Circle],
    ["polygon",t("app.polygon"),Triangle],
    ["freehand",zh?"手绘门":"Freehand",Pencil],
    ["quadrant",zh?"象限门":"Quadrant gate",Grid2X2],
    ["range",t("plots.range"),Minus],
    ["bi-range",zh?"双区间门":"Bi-range gate",SplitRange],
  ] as const;
  const selectBars=whenIdle(toggleQuick);
  const openQC=()=>openModal("smart-qc");
  const reportAvailable=!busy&&!previewActive&&!pendingReportReturn&&!!(editingScope||
    (active&&active.kind!=="spectrum"&&tool==="select"&&visible.some(v=>v.id===active.id&&v.data.available!==false)));
  const toggleDock=(panel:"gates"|"stats")=>{
    expandDock(focusPlot||!expandedDock||bottomTab!==panel);setBottomTab(panel);toggleFocus(false);
  };
  const sequence=workspace&&!ncf?sampleSequence(workspace):undefined;
  const samplePlate=ncf&&tube?{acquisitions:ncf.samples,activeId:tube.id,label:names.nameFor}:undefined;
  const sampleBusy=!canAnalyze||!!reportEdit||!!transfer||!!pendingReportReturn;
  const canImportSample=!ncf&&!experimentSession&&!menuBlocked&&!pendingReportReturn;
  const chooseSample=(id:string)=>{
    if(lock.current||sampleBusy)return;
    if(ncf){
      const dest=ncf.samples.find(t=>t.id===id);
      if(dest&&dest.id!==tube?.id)moveWell(dest);
    }else if(id!==sample?.id)switchSample(id);
  };
  const exportSampleEvents=(kind:"csv"|"fcs31")=>{
    if(sample&&!sampleBusy)setEventFiles({ids:[sample.id],kind,raw:false});
  };
  const exportSamplePlots=()=>{
    if(sample&&!sampleBusy)setImageFiles({ids:[sample.id]});
  };
  const stepSample=(step:number)=>{
    if(!workspace||sampleBusy)return;
    if(ncf&&tube){
      const dest=ncf.samples[ncf.samples.indexOf(tube)+step];
      if(dest)return ()=>chooseSample(dest.id);
    }else if(inventory?.active)return moveRecord(step);
    else if(sequence){
      const dest=sequence.order[sequence.index+step]?.sample;
      if(dest)return ()=>chooseSample(dest.id);
    }
  };
  const previous=stepSample(-1),next=stepSample(1);
  const rawRecords=inventory?.active?inventory:undefined;
  const sampleLabels=sampleNavigationLabels(zh,!!samplePlate,!!rawRecords);
  const distributeAnalysis={
    title: ncf ? (zh?"应用图和门到其他孔…":"Apply plots and gates to other wells…")
      : (zh?"应用图和门到其他样本…":"Apply plots and gates to other samples…"),
    disabled:!canDropSample||!sample?.plots.length||!!pendingReportReturn||
      (ncf ? !tube||!sample?.gates.length||ncf.samples.length<2||!!wellDrop
        : !workspace||workspace.samples.length<2),
    run:()=>{
      if(!sample||lock.current)return;
      if(ncf&&tube)dropOnGroup({source:tube,group:tube.group,chooseScope:true});
      else if(!ncf)openTemplate({source:sample.id,distribute:true});
    },
  };
  const wellUndoCount=ncf?bridge.wellGroupUndoCount():0;

  const historyButtons=<>
            <button className="button compact" aria-label={t("edit.undo")} title={historyTitle(false)} disabled={!canUndo} onClick={() => historyCommand(false)}><Undo2 size={15}/>{!hosted&&t("edit.undo")}</button>
            <button className="button compact" aria-label={t("edit.redo")} title={historyTitle(true)} disabled={!canRedo} onClick={() => historyCommand(true)}><Redo2 size={15}/>{!hosted&&t("edit.redo")}</button>
  </>;
  const createButtons=<>
            {(['scatter','density','histogram','contour'] as const).map((kind,i)=><button key={kind} data-create-kind={kind}
              aria-keyshortcuts={hosted?"Control+"+(i+1):undefined} className="button compact" disabled={hosted?!canAnalyze:busy||!sample} title={t(`plots.create.${kind}`)+(hosted?" · Ctrl + "+(i+1):"")} aria-label={t(`plots.create.${kind}`)} onClick={()=>create(undefined,undefined,kind)}>{hosted&&<PlotGlyph kind={kind}/>}{t(`plots.kind.${kind}`)}</button>)}
  </>;
  const fitButtons=(compact:boolean)=>(["djf","proliferation"] as const).map((kind,i)=>{
              const label=(zh?"新建":"New ")+fitLabel({kind},zh)+(zh?"图":" plot");
              return <button key={kind} className="button compact" disabled={!canAnalyze}
                data-new-fit={compact?undefined:kind} data-studio-fit={compact?kind:undefined} title={label+" · Ctrl + "+(i+5)} aria-label={label} aria-keyshortcuts={"Control+"+(i+5)}
                onClick={()=>beginFit(kind,"create")}><FitGlyph cycle={!i}/></button>;
            });
  const gateActions=active && sample && workspace && !activeFit && active.kind!=="spectrum" && hosted && tool==="select" && sample.gates.length>0 &&
                  <div className="quick-population">
                    <label className="quick-parent"><span>{zh?'父群体':'Parent'}</span>
                      <select aria-label={zh?'父群体':'Parent'} title={population?.name ?? t("app.allEvents")} disabled={busy} value={active.population_gate_id??""}
                        onChange={e=>void run(()=>bridge.setPlotPopulation(active.id,e.target.value||null))}>
                        <option value="">{t("app.allEvents")}</option>
                        {sample.gates.map(g=><option key={g.id} value={g.id} disabled={blocked.has(g.id)}>
                          {g.name || g.id} · {formatAvailableNumber(g.count,g.available,0)}
                        </option>)}
                      </select>
                    </label>
                    <GateQuickActions picked={plotSelection.picked} key={JSON.stringify([sample.id,active.id,selected?.id])}
                      gates={sample.gates} selected={selected} disabled={busy||previewActive}
                      select={g=>g?chooseGate(sample,g):void run(()=>bridge.selectGate(null,active.id,sample.id), "", plotEdit(sample.id))}
                      create={(g,kind)=>create(sample.id,g,kind)} apply={chooseTargets}/>
                  </div>;
  const drawButton=(id:DrawingTool,Icon:typeof Square,key:string,hotkey?:string)=>(
                  <button
                    key={id} data-draw={id} aria-label={t(key)} aria-keyshortcuts={hosted&&hotkey?"Control+"+hotkey:undefined}
                    className={`button compact ${!zoomTool && !pan && tool === id ? "applied" : ""}`}
                    aria-pressed={!zoomTool && !pan && tool === id}
                    disabled={busy}
                    title={hosted?t(key)+(hotkey?" · Ctrl + "+hotkey:"")+(id!=="select"?(zh?" · 双击连续圈门，Esc 退出":" · Double-click to repeat, Esc to exit"):""):undefined}
                    data-repeat={repeatTool===id}
                    onDoubleClick={()=>{if(hosted&&id!=="select")pin(id)}}
                    onClick={() => chooseDrawingTool(id)}
                  >
                    <Icon size={13} />
                    {t(key)}{repeatTool===id?" ∞":""}
                  </button>
  );
  const partitionButton=(k:"quadrant"|"bi-range")=>{
                  const Icon=k==="quadrant"?Grid2X2:SplitRange;
                  const title=k==="quadrant"?(zh?"象限门":"Quadrant gate"):(zh?"双区间门":"Bi-range gate");
                  return <button type="button" data-partition={k} key={k} className="button compact" disabled={busy||previewActive}
                    aria-label={title} aria-keyshortcuts={k==="quadrant"?"Control+Q":"Control+B"} title={title+(k==="quadrant"?" · Ctrl + Q":" · Ctrl + B")} aria-pressed={tool===k}
                    data-repeat={repeatTool===k} onDoubleClick={()=>pin(k)} onClick={()=>chooseDrawingTool(k)}>
                    <Icon size={14}/>{k==="quadrant"?(zh?"象限":"Quadrant"):(zh?"双区间":"Bi-range")}{repeatTool===k?" ∞":""}
                  </button>
  };
  const editingTools=active && sample && workspace && (
            <section className="active-plot-properties">
              {!hosted&&inspector}
              {activeFit&&<div className="plot-editing-toolbar">{fitCommands()}</div>}
              {!activeFit&&active.kind!=="spectrum"&&<div
                className="plot-editing-toolbar"
                role="toolbar"
                aria-label={t("app.gateToolbar")}
              >
                {drawButton("select",MousePointer2,"app.select")}
                {active.kind!=="histogram"&&<>
                  {drawButton("rectangle",Square,"app.rectangle","R")}
                  {drawButton("ellipse",Circle,"app.ellipse","E")}
                  {drawButton("polygon",Triangle,"app.polygon","P")}
                </>}
                {hosted&&active.kind!=="histogram"&&<button className="button compact" aria-pressed={tool==="freehand"} disabled={busy}
                  data-draw="freehand" aria-label={zh?"手绘门":"Freehand"} aria-keyshortcuts="Control+J"
                  data-repeat={repeatTool==="freehand"} onClick={()=>chooseDrawingTool("freehand")} onDoubleClick={()=>pin("freehand")}
                  title={zh?"手绘门 · Ctrl + J · 单击起笔，双击闭合，或按住拖绘":"Freehand · Ctrl + J · Click to start and double-click to close, or drag"}><Pencil size={13}/>{zh?"手绘门":"Freehand"}{repeatTool==="freehand"?" ∞":""}</button>}
                {hosted&&active.kind!=="histogram"&&partitionButton("quadrant")}
                {hosted&&<button type="button" className="button compact" data-new-logic aria-keyshortcuts="Control+L"
                  disabled={busy||previewActive||!!gatePlot||!sample.gates.length}
                  aria-label={t("logic.createTitle")} aria-haspopup="dialog" title={t("logic.createTitle")+" · Ctrl + L"}
                  onClick={()=>openLogicalEditor(sample)}><GitMerge size={14}/>{t("logic.create")}</button>}
                {(hosted||active.kind==="histogram")&&drawButton("range",Minus,"plots.range","H")}
                {hosted&&partitionButton("bi-range")}
                <i/>
                <RangeTools current={viewTool} onSelect={rangeAction} disabled={!!(busy||previewActive||gatePlot)}
                  limits={<>
                <button type="button" className="button compact" aria-label={zh?"自动范围":"Auto range"} aria-keyshortcuts="Control+A" data-auto-range title={(zh?"自动范围":"Auto range")+" · Ctrl+A"} disabled={!!(busy||previewActive||gatePlot)} onClick={()=>rangeAction("auto")}><Maximize size={14}/>{zh?"自动范围":"Auto range"}</button>
                {hosted&&<button type="button" className="button compact range-icon studio-full" aria-keyshortcuts="Control+F"
                  title={(zh?"完整范围":"Full range")+" · Ctrl+F"} aria-label={zh?"完整范围":"Full range"}
                  disabled={busy||previewActive||!!gatePlot||!fullRange(sample,active)} onClick={()=>rangeAction("full")}><Expand size={14}/></button>}
                  </>}/>
                {hosted&&<button type="button" className="button compact range-icon sync-plot-scale"
                  aria-label={syncScaleLabel(zh)} title={syncScaleLabel(zh)+" · "+syncScaleHint(zh)}
                  disabled={!!(busy||previewActive||gatePlot)} aria-pressed={analysisPrefs.synchronizeScale}
                  onClick={()=>patchOptions({synchronizeScale:!analysisPrefs.synchronizeScale})}><Link2 size={15}/></button>}
                {hosted&&<>
                  <i/>
                  <button type="button" className="button compact" data-threshold-preview disabled={!canAnalyze||!canThreshold}
                    aria-keyshortcuts="Control+T Alt+T" aria-haspopup="dialog" aria-label={zh?"阈值预览":"Threshold preview"}
                    title={(zh?"阈值预览 · 仅当前图，不更改采集":"Threshold preview · Display only, no acquisition changes")+" · Alt + T"}
                    onClick={()=>openModal("threshold-preview")}><ThresholdIcon/></button>
                  {active.kind!=="histogram"&&<button type="button" className="button compact" data-gain-settings disabled={!canAnalyze}
                    aria-haspopup="dialog" title={zh?"后增益设置":"Post gain settings"} aria-label={zh?"后增益设置":"Post gain settings"}
                    onClick={()=>openModal("post-gain")}><GainIcon/></button>}
                </>}
                {hosted&&active.kind==="histogram"&&<GainButton zh={zh} active={tool==="gain"} disabled={!!(busy||previewActive||gatePlot)}
                  toggle={()=>{pin(null);exitViewTool();setTool(tool==="gain"?"select":"gain")}}/>}
                <button type="button" className="button compact" aria-label={zh?"图表设置":"Plot settings"} title={zh?"图表设置":"Plot settings"} aria-expanded={showProperties} onClick={()=>showInspector(!showProperties)}><SlidersHorizontal size={14}/>{zh?"图表设置":"Plot settings"}</button>
                {tool !== "select" && tool!=="gain" && tool!=="quadrant" && tool!=="bi-range" && (
                  <input
                    aria-label={t("app.newGateName")}
                    placeholder={`P${sample.gates.length + 1}`}
                    value={gateName}
                    onChange={(e) => setGateName(e.target.value)}
                  />
                )}
                {!hosted &&
                <span className={tool==="select"&&!pan?"tool-hint":undefined}>{tool==="select"?(pan?(zh?"拖动画布平移 · Shift 拖动缩放":"Drag to pan · Shift-drag to zoom"):(zh?"右键坐标轴 · 拖动轴端箭头调范围 · Alt 平移":"Right-click axes · Drag arrowheads for limits · Alt to pan")):
                  tool==="gain"?(zh?"拖动曲线对齐峰 · Esc 退出":"Drag to align peaks · Esc to exit"):t("plots.newGateParent", {name: population?.name ?? t("app.allEvents")})}
                </span>}
              </div>}
            </section>
          );
  return (
    <UpdateTableDefaultsContext.Provider value={value => update({tableDefaults:Object.keys(value).length ? value : undefined})}>
    <TableDefaultsContext.Provider value={display.tableDefaults}>
    <PrefixContext.Provider value={display}>
    <AliasContext.Provider value={aliases.current}>
    <StatisticsCopyHeader.Provider value={plotStats.withHeader}>
    <ClipboardHost.Provider value={{slot:ribbon==="plots"?clipboardSlot:null,menu:editMenu,
      blocked:busy||!!gatePlot||previewActive||!!reportEdit,
      target:clipboardTarget==="tree"&&treeHidden?null:clipboardTarget}}>
    {plotSelection.dialog}
    <div data-theme={studioTheme} data-palette={studioPalette} data-left={hideLeft?"off":"on"} data-icons={display.traditionalIcons?"traditional":"standard"} data-sheet={squareSheet} data-density={display.comfortable?"comfortable":"compact"} data-hints={display.hints} data-dock={expandedDock?"expanded":"compact"} data-tab={ribbon} className={`workbench ${zoomed||focusPlot?"tile-zoom":columns>=3?"compact-grid":""} ${hosted?"hosted ff-studio":""} ${hideTree||focusPlot?"tree-off":""} ${focusPlot?"focus-on":""} ${mainCompensationPreview?'has-main-compensation-preview':''}`}>
      {currentImmune&&workspace&&sample&&<ImmuneBatch key={immuneKey}
        start={currentImmune} visible={immuneVisible} hide={()=>showImmune(false)}
        finish={()=>{showImmune(false);startImmune(undefined)}} error={error} busy={busy}
        plate={ncf} local={localNcf} revisions={revisions.current} targets={immuneTargets}
        samples={workspace.samples} active={tube?.id??sample.id} navigate={navigateImmune} run={run}/>}
      {versionName !== undefined && <SaveVersionDialog initialName={versionName} zh={zh} busy={busy}
        cancel={() => askVersionName(undefined)} confirm={saveNamedVersion}/>}
      {wellConfirmation.dialog}
      {wellDrop&&ncf&&<WellGroupDialog drop={wellDrop} plate={ncf} zh={zh} local={localNcf}
        revisions={revisions.current} run={run} close={()=>dropOnGroup(undefined)}
        refit={ids=>launchImmune({k:4},ids)}
        done={count=>setToast((zh?"已应用到 "+count+" 个孔 · 仅本页":"Applied to "+count+" wells · This tab only")+
          (bridge.wellGroupUndoCount()?(zh?" · 门 → 撤销上次跨孔应用":" · Gate → Undo last well transfer"):""))}/>}
      {ncf&&tube&&<>
        <input ref={picker} type="file" accept=".ncf" hidden id="local-ncf" onChange={e=>{
          const file=e.target.files?.[0];e.target.value="";
          if(!file)return;
          if(file.size!==ncf!.size){setError((zh?"文件大小与原始文件不符 · ":"File size differs from ")+ncf!.name);return}
          if(pendingTube.current)moveWell(pendingTube.current,file);else {linkFile(file);setError("");}
        }}/>
        {sourceDetails&&sample&&<SourceDetails tube={tube} sample={sample} close={()=>inspectSource(false)}/>}
        {!sample&&!ncf.library&&busy&&!transfer&&<OpeningScreen name={ncf.name}
          status={(zh?"正在核对":"Checking")+" "+tube.well+" · "+tube.name+" · "+tube.events.toLocaleString(locale)+(zh?" 事件":" events")}/>}
      </>}
      {toast&&<div className="plot-toast" role="status">{toast}</div>}
      {recent.dialog}
      {mergeFrom && !review && !reportEdit && <input type="file" hidden accept=".json"
        ref={templateInput} data-experiment-template="" onChange={e=>{
          const file=e.currentTarget.files?.[0];
          e.currentTarget.value="";
          if (file && !busy) showCopy({kind:"file",file,template:true});
        }}/>}
      {copyDialog}
      {importDialog}{packageDialog}
      {autoRecovery&&canMerge&&workspace&&<AutoRecoveryDialog workspace={workspace} action={autoRecovery}
        run={run} busy={busy} close={()=>showAutoRecovery(undefined)} />}
      {matrixAction&&canMerge&&workspace&&<TransferDialog workspace={workspace} action={matrixAction}
        run={run} busy={busy} close={()=>showTransfer(undefined)} />}
      {specimenAction&&canMerge&&workspace&&<SpecimenDialog workspace={workspace} action={specimenAction}
        bind={bindSpecimen} prepare={prepareSpecimen}
        run={run} rows={blanks} validate={validateBlanks} replace={replacePlanned}
        busy={busy} close={()=>showSpecimen(undefined)} />}
      {pendingBundle&&<SampleTemplatePaste bundle={pendingBundle.bundle}
          source={pendingBundle.owner.samples.find(s=>s.id===pendingBundle.bundle.source)!}
          targets={pendingBundle.targets.map(id=>pendingBundle.owner.samples.find(s=>s.id===id)!)}
          matrix={pendingBundle.matrix} after={pendingBundle.after} zh={zh} busy={busy}
          close={closeBundle} apply={commitBundle}/>}
        {removal&&canMerge&&workspace&&(removal.wells
        ? <RemoveWellsDialog preview={removal.wells.preview} plateLabels={plateLabels}
            busy={busy} error={error} close={()=>{setError("");showRemoval(undefined);}} apply={deleteEvents} blocked={removalBlocked}/>
        : removal.branch
        ? <RemoveBranchDialog plateLabels={plateLabels} workspace={workspace} preview={removal.branch} targets={removal.targets}
            busy={busy} error={error} close={()=>{setError("");showRemoval(undefined);}} apply={deleteEvents} blocked={removalBlocked}/>
        : <RemoveSampleDialog plateLabels={plateLabels} workspace={workspace}
        sample={removal.targets[0]} samples={removal.targets} action={removal.action} blocked={removalBlocked}
        busy={busy} error={error} close={()=>{setError("");showRemoval(undefined);}} apply={deleteEvents}/>)}
      {newControls&&mergeFrom&&workspace&&<ControlPlanDialog workspace={workspace} rows={blanks}
        parentId={newControls.parent} busy={busy} error={error} onClose={()=>createControls(undefined)} onCreate={createPlan}/>}
      {reviewPlan&&mergeFrom&&workspace&&<ControlPlanReview key={reviewPlan.node_id} plan={reviewPlan}
        initialSetup={reviewNode?.setup}
        onEdit={async draft=>{
          if(busy||lock.current||!fitWorkspace)return false;
          const revision=reviseControlPlan(workspace,blanks,reviewPlan,draft,zh);
          const next=controlPlans.map(p=>p===reviewPlan?revision.plan:p);
          const saved=saveControlPlans(next,fitWorkspace);
          readControlPlans(saved,fitWorkspace);
          const config=projectSettings(revision.rows);
          if(!config||!saved)return false;
          serializePresentation({...config,controlPlans:saved});
          setControlPlans(next);
          replacePlanned(revision.rows);
          setError("");
          return true;
        }}
        workspace={workspace} rows={blanks} run={run} busy={busy} error={error} replace={replacePlanned}
        onClose={()=>reviewControls(undefined)}
        onDrop={()=>{
          const remove=new Set(reviewPlan.slots.map(s=>s.id));
          replacePlanned(blanks.filter(r=>r.specimen_id!==reviewPlan.node_id||!remove.has(r.id)));
          setControlPlans(list=>list.filter(p=>p!==reviewPlan));reviewControls(undefined);
          // The review button disappears with its plan. Return to its retained specimen.
          requestAnimationFrame(()=>{
            if(document.activeElement!==document.body || document.querySelector("dialog[open]"))return;
            const rows=document.querySelectorAll<HTMLElement>("summary[data-branch-id]");
            Array.from(rows).find(row=>row.dataset.branchId===reviewPlan.node_id && row.getClientRects().length)
              ?.focus({preventScroll:true});
          });
        }}
        onManual={async(input,link)=>{
          if(input.target_sample_id!==workspace.active_id&&!await run(()=>bridge.selectSample(input.target_sample_id)))return;
          reviewControls(undefined);startControls({input,link});setModal("auto-compensation");
        }}
        onApplied={()=>{reviewControls(undefined);toggleTree(false);}}
        />}
      {blankAction&&canMerge&&workspace&&<BlankDialog plateLabels={plateLabels} workspace={workspace} action={blankAction} controlChannels={blankAction.id?plannedControlChannels.get(blankAction.id):undefined} afterNext={(target,settings)=>reviewNext({target,settings})}
        run={run} rows={blanks} validate={validateBlanks} replace={replacePlanned}
        busy={busy} close={()=>showBlank(undefined)} />}
      {mergeIds&&canMerge&&workspace&&<MergeWorkspace ids={mergeIds} workspace={workspace} run={run} busy={busy} close={()=>showMerge(undefined)}/>}
      {aliasSource&&fitWorkspace&&!previewActive&&<ChannelAliasesDialog
        source={aliasSource} workspace={fitWorkspace} focus={aliasEditor?.focus}
        previous={aliases.previous} next={aliases.next} close={()=>showAliases(undefined)}
        commit={commitAliases}/>}
      {instrumentView&&workspace&&sample&&!library&&!previewActive&&!reportEdit&&
        <CytometerPanel workspace={workspace} current={instrumentView} change={viewInstrument} zh={zh}/>}
      {details&&tableWorkspace&&<SampleDetails onAliases={id=>showAliases({id})} workspace={tableWorkspace} ids={details.ids} initialTab={details.merge?"merge":details.tab}
        keywordEditor={details.keywords} tables={keywordTables} fitRecords={fits.records}
        source={ncf&&tube?{file:ncf.name,sha:ncf.sha,tube}:undefined}
        run={run} close={()=>showDetails(undefined)}/>}
      {lisOpen&&fieldWorkspace&&<LisExport session={viewSession.current} workspace={fieldWorkspace} zh={zh}
        scope={viewScope} snapshot={batchSnapshot} absolute={absolute} fitRecords={fits.records}
        layouts={reportLibrary.archive} options={scopeLibrary.archive} fitViews={fitViews.index}
        pending={busy||computedFields.pending||previewActive||eventInk.pending||recent.pending}
        appearance={appearance.get} styles={gateStyles.styles} orders={gateStyles.orders}
        overlays={(s,p)=>appliedLayers.get(layerId(projectionKey(s,p)))}
        offsets={(s,p)=>labelOffsets.get(labelKey(tube?.id,s,p))}
        caption={(s,p)=>caption(p,s,fieldWorkspace,analysisPrefs,zh)} recent={recent.windowFor}
        close={()=>showLis(false)}/>}
      {imageFiles&&workspace&&<PlotExport scope={imageFiles} session={viewSession.current} workspace={workspace} fitViews={fitViews.index}
        appearance={appearance.get} styles={gateStyles.styles} orders={gateStyles.orders}
        overlays={(s,p)=>appliedLayers.get(layerId(projectionKey(s,p)))}
        offsets={(s,p)=>labelOffsets.get(labelKey(tube?.id,s,p))}
        caption={(s,p)=>caption(p,s,workspace,analysisPrefs,zh)} recent={recent.windowFor}
        close={()=>setImageFiles(undefined)}/>}
      {eventFiles&&fieldWorkspace&&<EventExport source={eventFiles} workspace={fieldWorkspace}
          gains={s=>s.post_gain} close={()=>setEventFiles(undefined)}/>}
      {gml.dialog}
      {archive&&workspace&&<GateArchive workspace={workspace} scope={archive} zh={zh} close={()=>setArchive(undefined)}/>}
      {recent.failed&&!recent.dialog&&!toast&&<button className="plot-toast" onClick={recent.again}>{zh?"最近事件未载入，显示全部 · 重试":"Showing all events on failed plots · Retry"}</button>}
      {eventInk.error&&!recent.failed&&!recent.dialog&&!toast&&<div className="plot-toast" role="alert">{zh?"未能获取门归属，当前显示默认点色":"Gate membership unavailable. Showing default point colors."}</div>}
      {overlayEditor&&workspace&&<OverlayDialog copyBorder={display.copyBorder} formatFor={appearance.get} sample={overlayEditor.sample} plot={overlayEditor.plot}
        workspace={workspace} overlayScope={overlayScope} plotStats={plotStats}
        workspaceLayer={key=>overlayEditor.draft?.key===key?overlayEditor.draft:appliedLayers.get(layerId(key))}
        onApplyOverlay={applyOverlay} close={()=>setOverlayEditor(undefined)}/>}
      {reportLibrary.dialog}
      {scopeLibrary.dialog}
      <ProjectSignatureFields.Provider value={signing.fields}>
      <FitReportStyle.Provider value={{ views:fitViews.index, get:appearance.get, base:appearance.base }}>
      <PaperPlotContext.Provider value={workspace&&!reportEdit&&(scopeRequest||report!==undefined)?{
        workspace,run,changeAxes,activated:setWorkspace,createdGates,
        busy:busy||!!gatePlot||previewActive||!!batchReport||!!transfer||!!loading||eventInk.pending||recent.pending,
        resolve:(sid,id)=>{
          const target=scopeEditTarget(workspace,reportMembers??new Set([workspace.active_id??""]),sid,id);
          if(!target||fitViews.get(sid,id)||(!recent.pending&&recent.unavailable(id))||
            appliedLayers.has(layerId(projectionKey(target.sample,target.plot))))return;
          const view=visible.find(v=>v.id===id&&v.sample_id===sid);
          if(!view||view.data.available===false)return;
          return {...target,view,format:appearance.get(id),gateStyles:gateStyles.styles.get(sid),
            eventColors:eventInk.colors?.get(id),titleText:caption(target.plot,target.sample,workspace,analysisPrefs,zh)};
        },
        refresh:()=>{if(report!==undefined)showReport(capturePlot()??"");},
      }:null}>
      {scopeRequest&&reportWorkspace&&(!ncf || (scopeRequest.audit && scopeRequest.key==="@file" &&
          scopeRequest.audit.key===ncf.library?.key && scopeRequest.audit.sha===ncf.sha && scopeRequest.audit.sd===tube?.id))&&<ScopeReport key={scopeRequest.key} request={scopeRequest}
        paused={editingScope} onEditPlot={editReportPlot}
        pendingInsert={scopeRequest.insert} onInsertHandled={()=>requestScope(v=>v?.insert ? {...v,insert:undefined}:v)}
        workspace={reportWorkspace} library={scopeLibrary} ready={!signing.pending&&!computedFields.pending&&!busy&&!eventInk.pending&&!recent.pending&&!previewActive}
        onExportPlots={reportImages} onBatch={setBatchReport} plotStats={plotStats} fitRecords={fits.records}
        tables={keywordTables} navigate={requestScope} close={()=>requestScope(undefined)}/>}
      {report!==undefined&&reportWorkspace&&((reportSample&&(active||treeReport))||reportEdit)&&<PlotReport formatFor={appearance.get} copyBorder={display.copyBorder} optionLibrary={scopeLibrary} reportTools={reportLibrary.tools} fitView={activeFit}
        pendingInsert={treeReport?.insert} onInsertHandled={()=>startTreeReport(v=>v?.insert ? {...v,insert:undefined}:v)}
        startLayout={!!treeReport} printLayout={treeReport?.print===true&&!signing.pending&&!computedFields.pending}
        pdfLayout={treeReport?.print==="pdf"} pdfReady={!signing.pending&&!computedFields.pending&&!busy&&!eventInk.pending&&!recent.pending&&!previewActive} onExportPlots={reportImages} onBatch={setBatchReport} tables={{session:viewSession.current,scope:viewScope,snapshot:batchSnapshot,setting:absolute.get}} editing={!!reportEdit} onEditPlot={editReportPlot} onApplyOverlay={applyOverlay} overlayScope={overlayScope} fitRecords={fits.records} plotStats={plotStats} useNcf={useNcfStats} image={report} sample={reportSample??reportEdit!.sample} plot={reportSample?.plots.find(p=>p.id===active?.id)??reportEdit?.plot} workspace={reportWorkspace} scope={scope} close={()=>{setReportEdit(undefined);startTreeReport(undefined);showReport(undefined);setOverlayEditor(undefined)}}/>}
      </PaperPlotContext.Provider>
      {batchReport&&reportWorkspace&&<BatchReports
        book={!ncf ? {layout:reportLibrary.tools.read,read:scopeLibrary.read,layouts:reportLibrary.archive,
          options:scopeLibrary.archive,tables:keywordTables,plotStats,fitRecords:fits.records} : undefined}
        session={viewSession.current} onExportPlots={reportImages} request={batchReport} snapshot={batchSnapshot} workspace={reportWorkspace} ready={!signing.pending&&!computedFields.pending&&!busy&&!eventInk.pending&&!recent.pending&&!previewActive} close={()=>setBatchReport(undefined)}/>}
      </FitReportStyle.Provider>
      </ProjectSignatureFields.Provider>
      <div className="workbench-background" inert={modal==='compensation'||modal==='ordinary-aggregate'}>
      <header className="workbench-titlebar">
        <div className="workbench-brand">
          {hosted&&settings}
          {hosted ? fileMenu : <><BrandMark/><strong>CytoGlint</strong></>}
          {!hosted&&!review&&<span>{t("plots.workspace")}</span>}
        </div>
      {hosted && <nav className="studio-menus" aria-label={zh?"工作区菜单":"Workspace menus"}>
        <StudioMenu name={zh?"编辑":"Edit"} selection={setEditMenu} items={[
          {title:t("edit.undo"),run:()=>historyCommand(false),disabled:!canUndo,shortcut:"Ctrl Z"},
          {title:t("edit.redo"),run:()=>historyCommand(true),disabled:!canRedo,shortcut:"Ctrl Y"},
          null,
          ...(outsidePlot?["selection" as const]:[
          {title:plotCommands.copy.label,run:()=>copyActive?.(),disabled:blockClipboard||!copyActive,shortcut:"Ctrl C"},
          {title:plotCommands.paste.label,run:()=>plotCommands.paste.invoke?.(),disabled:blockClipboard||!plotCommands.paste.invoke,shortcut:"Ctrl V"},
          {title:duplicateLabel,run:duplicateSelection,disabled:blockClipboard||duplicateButton.props.disabled,shortcut:"Ctrl D"},
          {title:zh?"全选门":"Select all gates",run:()=>{targetClipboard(null);plotSelection.selectAll()},disabled:!plotSelection.canSelectAll},
          {title:zh?"删除选中的门…":"Delete selected gates…",run:plotSelection.remove,disabled:!plotSelection.canRemove},
          ]),
          null,
          {title:zh?"剪贴板与复制选项":"Clipboard and copy options",run:()=>moreCommands("plots")}
        ]}/>
        <StudioMenu plotTools name={zh?"视图":"View"} items={[
          {title:zh?"图下统计表":"Plot statistics table",checked:!!(active&&sample&&plotStats.isOpen(sample,active,!!activeLayers)),disabled:!statsPossible,
            run:()=>active&&sample&&plotStats.toggle(sample,active,!!activeLayers)},
          {title:zh?"显示网格":"Grid",checked:!!active&&appearance.get(active.id).grid,disabled:!active,
            run:()=>active&&appearance.change(active.id,{grid:!appearance.get(active.id).grid})},
          {title:zh?"跨样本对比":"Compare samples",run:()=>showAll(!compare),checked:compare,disabled:!workspace||workspace.samples.length<2},
          null,
          {title:zh?"居中放大":"Zoom in at center",run:()=>rangeAction("center-in"),disabled:!canEditPlot},
          {title:zh?"居中缩小":"Zoom out at center",run:()=>rangeAction("center-out"),disabled:!canEditPlot},
          {title:zh?"自动范围":"Auto range",run:()=>rangeAction("auto"),disabled:!canEditPlot,shortcut:"Ctrl A"},
          {title:zh?"完整范围":"Full range",run:()=>rangeAction("full"),disabled:!canEditPlot||!active||!sample||!fullRange(sample,active),shortcut:"Ctrl F"},
          {title:zh?"专注绘图":"Focus",checked:focusPlot,run:()=>{zoom(false);toggleFocus(!focusPlot)}},
          {title:zh?"图窗缩放":"Plot zoom",page:"size",disabled:!sample||zoomed||focusPlot,
            detail:tileScale.manual?tileScale.percent+"%":(zh?"自动":"Auto"),
            choices:()=>sizeChoices(tileScale,zh,sizeTiles)},
          {title:(zh?"缩小图窗":"Smaller plots")+(reducedTile ? " · "+reducedTile+" px" : ""),
            disabled:!reducedTile||zoomed||focusPlot||!active,
            run:()=>{if(reducedTile)sizeTiles(reducedTile)}},
          {title:zh?"布局与图大小":"Layout and plot size",run:()=>moreCommands("view")}
        ]}/>
        <StudioMenu plotCommands name={zh?"图":"Plot"} items={[
          ...(["scatter","density","histogram","contour"] as const).map((kind,i)=>({
            title:t(`plots.create.${kind}`),run:()=>create(undefined,undefined,kind),disabled:!canAnalyze,shortcut:"Ctrl "+(i+1)
          })),
          null,
          {title:zh?"新建细胞周期图…":"New cell cycle plot…",shortcut:"Ctrl 5",run:()=>beginFit("djf","create"),disabled:!canAnalyze},
          {title:zh?"新建增殖图…":"New proliferation plot…",shortcut:"Ctrl 6",run:()=>beginFit("proliferation","create"),disabled:!canAnalyze},
          null,
          {page:"type",title:zh?"图形类型":"Plot type",detail:menuKind&&kindName(menuKind),
            disabled:!canAnalyze||!active, choices:()=>[...gatePlotKinds,"spectrum" as const].map((k,i)=>({
              title:kindName(k),checked:menuKind===k,icon:kindIcon(k),shortcut:i<6?"Alt "+(i+1):undefined,
              disabled:k==="djf"||k==="proliferation"?active?.kind==="spectrum"
                :!!active?.allowed_kinds&&!active.allowed_kinds.includes(k),
              run:()=>{if(menuKind!==k)convertPlot(k)}
            }))},
          {page:"source",title:zh?"数据源":"Gating",detail:populationName,
            disabled:!canAnalyze||!active||!!(activeFit&&!hasFit(activeFit)),
            choices:()=>!sample?[]:[
              {title:t("app.allEvents"),checked:!populationId,run:()=>{if(populationId)setPopulation(null)}},
              ...menuPopulationChoices(sample,blocked,!!activeFit,zh).map(({gate,title,owner,reason})=>({
                title,checked:populationId===gate.id,key:reason??formatAvailableNumber(gate.count,gate.available,0),
                hint:[title,owner,reason].filter(Boolean).join(" · "),disabled:!!reason,
                run:()=>{if(populationId!==gate.id)setPopulation(gate.id)}
              })),
              null,
              {title:zh?"将当前数据源应用到所有图":"Apply current gating to all plots",
                disabled:!canEditPlot||!!activeLayers||!canSetPlotPopulations(sample),
                hint:zh?"跳过依赖图、拟合图与叠加图，可一次撤销":"Skips dependent plots, fits and overlays. Undo restores the group.",
                run:()=>void applyPopulationToAll(populationId??null)}
            ]},
          {page:"name",title:zh?"图名":"Plot name",detail:active?.name,
            disabled:!canAnalyze||!active||active.can_rename===false, choices:()=>[],
            editor:finish=>active&&<PlotName key={JSON.stringify([sample?.id,active.id,active.name])}
              plot={active} disabled={!canAnalyze} rename={name=>{
                if(lock.current||!canAnalyze)return;
                finish();void run(()=>bridge.setPlot(active.id,{name}));
              }}/>},
          {page:"axes",title:zh?"坐标轴":"Axes",
            disabled:!menuAxes,
            footer:finish=>menuAxes && active && sample && <StudioAxisRanges
              key={JSON.stringify([sample.id,active.id,active.kind,active.settings,active.axis_ranges,menuAxes.raw_bounds,!!overlayAxisNote])}
              plot={active} data={menuAxes} zh={zh} profile={!!overlayAxisNote}
              apply={async limits=>{
                if(lock.current || !canEditPlot || gatePlot || previewActive)return;
                if(await changeAxes(sample,active)(active.settings,limits)===false)return;
                exitViewTool();finish();
              }}/>,
            choices:()=>!active||!sample?[]:[
              ...(["x","y"] as const).flatMap(axis=>{
                const count=axis==="y"&&active.kind==="histogram";
                const profile=count&&!!plotDisplay?.overlayHistogram;
                const disabled=profile||!openPlotAxis.current;
                const note=profile?overlayAxisNote:undefined;
                const channel=profile&&plotDisplay?.overlayHistogram?.value.normalize?(zh?"归一化":"Normalized"):
                  count?(zh?"计数":"Count"):plotChannelLabel(displayChannels(aliases.current,sample),
                  active.settings[axis],postGainFactor(sample,active.settings[axis]));
                const transform=active.settings[axis==="x"?"x_transform":"y_transform"];
                const prefix=axis.toUpperCase()+" · ";
                return [
                  {action:axis+"-channel",title:prefix+channel+"…", hint:note??channel, disabled,
                    run:()=>openPlotAxis.current?.(axis,"channel")},
                  {action:axis+"-scale",title:prefix+(zh?"尺度与范围…":"Scale and limits…"),
                    key:count?undefined:t(`app.${transform.type}`), hint:note, disabled,
                    run:()=>openPlotAxis.current?.(axis,"scale")}
                ];
              }),
              null,
              {action:"auto",title:zh?"自动范围":"Auto range",run:()=>rangeAction("auto"),shortcut:"Ctrl A"},
              {action:"full",title:zh?"完整范围":"Full range",run:()=>rangeAction("full"),
                disabled:!fullRange(sample,active),shortcut:"Ctrl F"}
            ]},
          {page:"display",title:zh?"显示选项":"Display options",icon:<SlidersHorizontal size={14}/>,
            disabled:!canAnalyze||!active,choices:()=>active&&plotDisplay?plotDisplayChoices(
              active, plotDisplay, zh, appearance.titleState(), appearance.showTitles,
              activeFit?{display:activeFit.display,labels:displayOptions(zh),ready:hasFit(activeFit),toggle:toggleFitDisplay}:undefined
            ):[]},
          {title:zh?"图形格式…":"Plot format…",run:()=>active&&appearance.edit(active.id),disabled:!active},
          {title:zh?"编辑叠加…":"Overlay…",run:()=>showOverlay(),disabled:!overlayReady},
          {action:"properties",title:zh?"图表设置":"Plot settings",
            checked:activeFit||active?.kind==="spectrum"?undefined:!focusPlot&&showProperties,
            run:plotProperties,disabled:!active||!canAnalyze},
          close => <PlotOutputMenu studio zh={zh} image={imageReady} stats={statsReady}
            imageOnly={active?.kind==="spectrum"} fit={!!activeFit} channels={channelsReady}
            share={sharePlot} close={close} shortcut={!hasGateTarget}
            saveAs={()=>{if(sample && active && imageReady) reportImages([{sampleId:sample.id,plotId:active.id}])}}/>,
          {title:zh?"图层、拟合与导出":"Layers, fitting and export",disabled:!sample,run:()=>moreCommands("plot")}
        ]}/>
        <StudioMenu plotTools name={zh?"门":"Gate"} items={[
          {title:t("plots.gateManager"),checked:expandedDock&&bottomTab==="gates",run:()=>toggleDock("gates")},
          distributeAnalysis,
          ...(wellUndoCount?[{
            title:(zh?"撤销上次跨孔应用":"Undo last well transfer")+" ("+wellUndoCount+")",
            disabled:!canDropSample||!!wellDrop,
            run:()=>void run(async()=>{bridge.undoWellGroup(zh);setToast(zh?"已撤销跨孔应用":"Well transfer undone");}),
          }]:[]),
          {title:zh?"群体统计":"Population statistics",checked:expandedDock&&bottomTab==="stats",run:()=>toggleDock("stats")},
          null,
          {page:"draw",title:zh?"绘制门":"Draw gate",disabled:!canEditPlot,icon:<Pencil size={14}/>,
            choices:()=>drawingCommands.map(([mode,title,Icon])=>({
              title,icon:<Icon size={14}/>,shortcut:mode==="select"?undefined:"Ctrl "+gateToolKeys[mode],checked:!viewTool&&tool===mode,
              hint:mode!=="select"?(zh?"Shift + Enter 连续圈门":"Shift + Enter to repeat"):undefined,
              disabled:active?.kind==="histogram"&&mode!=="select"&&mode!=="range"&&mode!=="bi-range",
              run:()=>chooseDrawingTool(mode),repeat:()=>chooseDrawingTool(mode,true)
            }))},
          {title:zh?"象限门":"Quadrant gate",run:()=>chooseDrawingTool("quadrant"),disabled:!canEditPlot||active?.kind==="histogram",shortcut:"Ctrl Q"},
          {title:zh?"双区间门":"Bi-range gate",run:()=>chooseDrawingTool("bi-range"),disabled:!canEditPlot,shortcut:"Ctrl B"},
          {title:t("logic.createTitle"),run:()=>sample&&openLogicalEditor(sample),shortcut:"Ctrl L",disabled:!canEditPlot||!sample?.gates.length},
          null,
          {page:"current",title:zh?"当前门":"Current gate",
            detail:menuGate?.name??(chosen.selection.length?String(chosen.selection.length):"—"),
            disabled:!canAnalyze||!sample?.gates.length,choices:()=>!sample?[]:[
              {title:zh?"取消选择":"Clear selection",checked:!chosen.unresolved && !chosen.selection.length,run:plotSelection.clear},
              ...menuPopulationChoices(sample,new Set(),false,zh).map(({gate,title,owner,reason})=>({
                title,checked:chosen.selection.includes(gate),key:reason??formatAvailableNumber(gate.count,gate.available,0),
                hint:[title,owner,reason].filter(Boolean).join(" · "),
                run:()=>{chooseDrawingTool("select");chooseGate(sample,gate)}
              })),
            ]},
          {page:"style",title:zh?"门属性":"Gate properties",disabled:!canAnalyze||!menuGate,
            choices:()=>{
              if(!sample||!menuGate)return [];
              const f=appearance.get(menuGate.owner_plot_id??active?.id??"");
              const style=gateStyles.styles.get(sample.id)?.get(menuGate.id);
              const label=(key:"name"|"percent",title:string)=>({
                title,disabled:!isGeometricGate(menuGate)||!allowsGateLabel(f,key),
                checked:isGeometricGate(menuGate)&&allowsGateLabel(f,key)&&style?.[key]!==false,
                hint:allowsGateLabel(f,key)?undefined:gateLabelHint(key,zh),
                stay:true,run:()=>gateStyles.patch(sample.id,[menuGate.id],{[key]:style?.[key]===false})
              });
              return [
                {title:zh?"重命名…":"Rename…",disabled:menuGate.can_rename===false,run:()=>renameGate(menuGate)},
                {title:zh?"编辑逻辑门…":"Edit logic gate…",disabled:!isLogicalGate(menuGate),run:()=>openLogicalEditor(sample,menuGate)},
                {title:zh?"门格式…":"Gate format…",run:()=>gateStyles.edit(menuGate)},
                null,
                label("name",zh?"显示门名":"Show gate name"),
                label("percent",zh?"显示父群体百分比":"Show percent of parent"),
                {title:zh?"事件着色":"Color events",checked:showsEventColor(f,style),stay:true,
                  run:()=>gateStyles.patch(sample.id,[menuGate.id],{colorMembers:!showsEventColor(f,style)})}
              ];
            }},
          {page:"apply",title:zh?"应用门":"Apply gate",disabled:gateUnavailable,
            choices:()=>{
              if(!sample||!menuGate)return [];
              const batch=gateBatch(menuGate);
              return [
              {title:zh?"应用到多张图…":"Apply to plots…",run:()=>chooseTargets(menuGate)},
              batch?{title:batch.label,key:String(batch.following.length),disabled:!batch.following.length,run:batch.apply}:null,
              null,
              ...studioDestinations(sample,menuGate,displayChannels(aliases.current,sample),zh,t).map(row=>({
                title:row.label,hint:row.title,key:row.note,checked:row.plot.population_gate_id===menuGate.id,
                disabled:!!row.blocked,run:()=>applyGate(sample,menuGate.id,row.plot.id)
              }))
              ];
            }},
          {page:"child",title:zh?"从门建图":"Create plot from gate",disabled:gateUnavailable,
            choices:()=>gatePlotKinds.map((kind,i)=>({
              title:kindName(kind),icon:kindIcon(kind),shortcut:"Ctrl "+(i+1),
              disabled:!!reportEdit&&(kind==="djf"||kind==="proliferation"),
              run:()=>{if(sample&&menuGate)create(sample.id,menuGate,kind)}
            }))},
          {title:zh?"导出门内事件…":"Export gated events…",disabled:gateUnavailable,
            run:()=>{if(sample&&menuGate)setEventFiles({ids:[sample.id],gate:menuGate.id,raw:false})}},
          {title:zh?"导出门 Gating-ML…":"Export gates · Gating-ML…",disabled:!canAnalyze||!sample?.gates.length||chosen.unresolved,
            run:()=>{if(!chosen.unresolved)exportGates(chosen.selection.length?chosen.selection:undefined)}},
          null,
          {title:zh?"父群体与门操作":"Parent population and gate actions",run:()=>moreCommands("gates"),disabled:!sample?.gates.length||plotSelection.multi,
            hint:!sample?.gates.length?(zh?"请先创建一个门":"Create a gate first"):plotSelection.multi?(zh?"请选择单个门":"Select a single gate"):undefined},
        ]}/>
        <StudioMenu name={zh?"分析":"Analysis"} items={[
          {title:qcLabel+"…",run:openQC,disabled:!canAnalyze,shortcut:"Alt J"},
          {title:zh?"质控报告…":"QC reports…",run:()=>qcReports.show(true),disabled:busy||previewActive},
          {title:zh?"批量质控…":"Batch QC…",run:()=>fitWorkspace&&openBatchQc(fitWorkspace.samples.map(s=>s.id)),disabled:!canBatchQc||!canAnalyze,shortcut:"Alt Shift J"},
          {title:zh?"仪器质控…":"Instrument QC…",run:()=>qcReports.showInstrument(),disabled:!fitWorkspace||busy||previewActive||!!gatePlot},
          null,
          {title:t("app.quick"),run:selectBars.onClick,checked:quickEnabled,disabled:busy||!toggleBarsAvailable,shortcut:"Alt Q"},
          {title:zh?"补偿矩阵…":"Compensation matrix…",run:()=>openModal("compensation"),disabled:!canAnalyze},
          {title:t("bivariate.open")+"…",run:()=>openModal("bivariate"),disabled:!canCompensate},
          {title:autoLabel+"…",run:()=>openModal("auto-preview"),disabled:!canCompensate,shortcut:"Alt M"},
          ...(workspace&&mergeFrom&&!reportEdit?[{title:zh?"新建自动补偿…":"New auto compensation…",run:()=>newPlan(null),disabled:busy||!!gatePlot}]:[]),
          {title:adjustLabel+"…",run:()=>openModal("smart-comp"),disabled:!canCompensate,shortcut:"Alt K"},
          {title:zh?"光谱解混与对照":"Unmixing and controls",run:()=>moreCommands("signal")},
          null,
          {title:populationLabel+"…",run:()=>openModal("populations"),disabled:!canAnalyze||!!reportEdit},
          {title:zh?"新建统计表…":"New statistical table…",run:()=>openBatch(newAnalysisView("table",batchSnapshot)),disabled:!canBatch},
          {title:zh?"新建热图…":"New heat map…",run:()=>openBatch(newAnalysisView("heat",batchSnapshot)),disabled:!canBatch||!hasMappedWells(fieldWorkspace?.samples??[],batchSnapshot)},
          distributeAnalysis,
          {title:zh?"批量统计与模板…":"Batch statistics and templates…",run:whenIdle(()=>openBatch(true)).onClick,disabled:!canAnalyze},
          {title:zh?"拟合与其他分析":"Fitting and other analyses",run:()=>moreCommands("analysis")},
          {title:reportButton,run:whenIdle(openReport).onClick,disabled:!reportAvailable},
          {title:zh?"批量打印报告…":"Batch print reports…",run:()=>setBatchReport({level:"sample",ids:[]}),disabled:!canBatch}
        ]}/>
        <StudioMenu name={zh?"样本":"Sample"} items={[
          ...(sample?[
            {title:sampleLabels.previous,run:()=>previous?.(),disabled:!previous,shortcut:"Ctrl ["},
            {title:sampleLabels.next,run:()=>next?.(),disabled:!next,shortcut:"Ctrl ]"},
            {page:"sample",title:sampleLabels.picker,disabled:sampleBusy||!tableWorkspace,
              detail:samplePlate?("SD "+samplePlate.activeId):sequence&&sequence.index>=0?sampleLabels.countPrefix+(sequence.index+1)+" / "+sequence.order.length:undefined,
              choices:()=>[],editor:(finish:()=>void)=>tableWorkspace&&<SampleChoices inline rawRecords={rawRecords}
                {...sampleCommands(tableWorkspace,samplePlate,plateIndex?.byKey,rawRecords)} busy={sampleBusy}
                zh={zh} plate={samplePlate} advance={mergeFrom?advanceSample:undefined}
                select={chooseSample} close={finish}/>},
            null
          ]:[]),
          ...(!ncf&&!experimentSession?[{page:"import",title:zh?"导入 FCS":"Import FCS",disabled:!canImportSample,choices:()=>[
            {action:"import-files",title:zh?"从文件…":"From files…",run:()=>showImport({kind:"root",id:null,ordinary:true})},
            {action:"import-folder",title:zh?"从文件夹…":"From folder…",run:()=>showImport({kind:"root",id:null,folder:true})},
            ...(sequence?.specimen&&mergeFrom?[{action:"import-specimen",title:zh?"添加到当前标本…":"Add to current specimen…",
              hint:sequence.specimen.name,run:()=>sequence.specimen&&showImport({kind:"specimen",id:sequence.specimen.id})}]:[]),
          ]}]:[]),
          ...(!experimentSession&&mergeFrom&&blanks.length?[{page:"blanks",title:zh?"导入到待填样本":"Import to blank sample",
            detail:String(blanks.length),disabled:!canImportSample||!workspace,choices:()=>[],
            editor:(finish:()=>void)=>workspace&&<SampleChoices inline pending rows={blankChoices(workspace,blanks,plateIndex?.byKey)}
              index={-1} busy={!canImportSample} zh={zh} close={finish} select={id=>{
                if(canImportSample&&!lock.current&&blanks.some(b=>b.id===id))showBlank({kind:"import",id});
              }}/>}] : []),
          ...(!sample&&workspace&&mergeFrom&&!experimentSession?[
            {title:zh?"新建空样本…":"New blank sample…",disabled:!canImportSample,run:()=>showBlank({kind:"new"})},
            {title:zh?"从模板文件新建样本…":"New sample from template file…",disabled:!canImportSample,run:()=>showBlank({kind:"load"})},
          ]:[]),
          ...(sample?[
            {page:"export",title:zh?"导出当前样本":"Export current sample",detail:sample?.name,disabled:sampleBusy,choices:()=>[
              {action:"sample-fcs",title:zh?"事件 · FCS 3.1…":"Events · FCS 3.1…",run:()=>exportSampleEvents("fcs31")},
              {action:"sample-csv",title:zh?"事件 · CSV…":"Events · CSV…",run:()=>exportSampleEvents("csv")},
              {action:"sample-plots",title:zh?"图像…":"Plot images…",run:exportSamplePlots},
            ]},
            {page:"info",title:zh?"样本信息":"Sample information",disabled:sampleBusy,choices:()=>[
              {action:"sample-details",title:zh?"查看详情…":"View details…",run:()=>sample&&showDetails({ids:[sample.id]})},
              {action:"sample-keywords",title:zh?"编辑关键字…":"Edit keywords…",run:()=>sample&&editKeywords([sample.id])},
            ]}
          ]:[]),
          null,
          {title:zh?"孔板视图…":"Plate view…",hint:plateHint,run:()=>plateCommands.current?.view(),disabled:plateBlocked},
          ...(!ncf?[{title:zh?"工作清单…":"Work list…",hint:plateHint,run:()=>plateCommands.current?.list?.(),disabled:plateBlocked}]:[]),
          ...(sample?[
            {title:zh?"后增益设置…":"Post gain settings…",run:()=>openModal("post-gain"),disabled:!canSetGain},
            {title:zh?"清除全部后增益":"Clear all post gains",run:()=>clearPostGain?.(),disabled:!canSetGain||!clearPostGain},
            {title:zh?"绝对计数…":"Absolute counts…",run:()=>sample&&absolute.edit(sample.id),disabled:!canAnalyze},
            {title:zh?"通道别名…":"Parameter aliases…",run:()=>sample&&showAliases({id:sample.id,focus:0}),disabled:!canAnalyze||!!reportEdit},
            ...(!ncf&&mergeFrom&&!reportEdit?[{title:zh?"删除事件…":"Delete events…",run:()=>sample&&openRemoval([sample.id],"events"),disabled:!canAnalyze}]:[]),
            {title:zh?"导出到 LIS…":"Export to LIS…",run:()=>showLis(true),disabled:!canBatch},
            {title:zh?"样本操作与导出":"Sample actions and export",run:()=>moreCommands("files")}
          ]:!ncf&&!experimentSession?[
            null,
            ...(copyExperiment?[{title:zh?"从当前实验新建…":"New from current…",run:copyExperiment,disabled:!canImportSample}]:[]),
            {title:zh?"打开示例数据":"Open demo data",run:openDemo,disabled:!canImportSample}
          ]:[])
        ]}/>
        <StudioMenu name={zh?"窗口":"Window"} items={[
          {title:zh?"参数与实验库":"Parameters and library",checked:!hideLeft&&!focusPlot,run:toggleParameters},
          {title:zh?"孔板管理":"Plate Manager",checked:plateOpen&&!treeHidden,run:togglePlate,disabled:!plateAvailable,hint:plateHint},
          {title:t("plots.experimentManager"),checked:!treeHidden,run:toggleManager,disabled:!workspace},
          {title:zh?"工具栏":"Toolbar",checked:!hideCommands,run:()=>collapseCommands(!hideCommands)},
          {title:zh?"状态栏":"Status bar",checked:showStatus,run:()=>setShowStatus(!showStatus)},
          null,
          {title:zh?"重置布局":"Reset layout",run:resetLayout},
          ...(openAccount?[null,{title:zh?"个人账号…":"My account…",run:openAccount}]:[]),
          ...(spaceId==="owner"&&!review?[
            {title:zh?"网站管理…":"Site administration…",
              run:()=>window.open(zh?"/admin?lang=zh":"/admin?lang=en","_blank","noopener")},
          ]:[]),
        ]}/>
      </nav>}
        {!hosted&&ncf&&tube&&sample&&<button className="ncf-origin" title={sourceTitle} aria-label={sourceTitle} disabled={busy} onClick={()=>inspectSource(true)}>
          <span>{tube.group} · {tube.well} · {tubeName}</span>
          <strong data-match={matches===tube.gates.length}>{sourceTitle}{tube.gates.length>0 && <> · {matches}/{tube.gates.length} {zh?"门计数一致":"counts match"}</>} ↗</strong>
        </button>}
        <div className="workbench-file-actions">
          {hosted&&!review&&<SpaceImport zh={zh} open={viewLibrary}/>}
          {review&&<button className="ff-back" title={zh?"刷新重置临时工作区，未下载的改动将丢失":"Reload and discard local edits"} onClick={async()=>{if(await askConfirmation(zh?"未下载的改动将丢失。":"Local edits that have not been downloaded will be lost.",{zh,title:zh?"重置隔离预览？":"Reset this session?",action:zh?"重置":"Reset",danger:true}))location.reload()}}>{ncf?(zh?"只读 · 重置":"Read only · Reset"):zh?"合成样本 · 重置":"Demo · Reset"}</button>}
          {hosted&&auditOpen&&ncf?.library&&tube&&sample&&<NcfAudit close={()=>setAuditOpen(false)} key={JSON.stringify([ncf.library.key,ncf.sha,tube.id])}
            sourceKey={ncf.library.key} sha={ncf.sha} name={ncf.name} well={tube.well} sd={tube.id}
            disabled={busy||previewActive||!!gatePlot||!!reportEdit||!!scopeRequest}
            onReport={audit=>{
              if(lock.current)return;
              scopeLibrary.say("");
              requestScope({key:"@file",print:false,audit});
            }}/> }
          {!hosted&&!ncf&&button("app.openProject",()=>openProject())}
          {!hosted&&bridge.webProject()&&<button className="button compact" disabled={menuBlocked||!hasProject}
            onClick={startPackage}>{zh?"保存项目包…":"Save package…"}</button>}
          {!hosted&&button(
            "app.saveProject",
            () => void run(downloadProject, t("app.exported")),
            !workspace,
          )}
          {signing.button}
          {!hosted&&settings}
        </div>
      </header>
      {hosted && !hideCommands && !toolPanel && <div className="studio-quick" role="toolbar" aria-label={t("plots.ribbon")}>
        <button type="button" className="narrow-panel left" aria-label={zh?"参数与实验库":"Parameters and library"}
          aria-pressed={!hideLeft&&!focusPlot} onClick={toggleParameters}><LeftDockGlyph size={15}/></button>
        <StudioStrip zh={zh} activeTool={viewTool??(tool==="select"?undefined:tool)}>
          {historyButtons}<i/>
          {createButtons}
          {editingTools&&<><i/>{editingTools}</>}
          {sample&&<>
            <i/>{fitButtons(true)}
            <button type="button" className="button compact" data-studio-bivariate aria-haspopup="dialog"
              disabled={!canAnalyze} aria-label={t("bivariate.plotsTitle")} title={t("bivariate.plotsTitle")}
              onClick={openBiVariatePlots}><Grid3X3 size={15}/></button>
            <button type="button" className="button compact home-stat-table" aria-haspopup="dialog"
              disabled={!canBatch} aria-label={zh?"新建统计表":"New statistical table"}
              title={zh?"新建统计表":"New statistical table"}
              onClick={()=>openBatch(newAnalysisView("table",batchSnapshot))}><SquareSigma size={15}/></button>
            {workspace&&active&&<>
              <i/>
              <MaximizedPlotNav compact samples={workspace.samples} views={(zoomed||focusPlot)?allViews:[]}
                current={active.id} zh={zh} position={plotPosition} activate={jumpWindow}
                disabled={!canAnalyze||!!mainCompensationPreview||!!renderingScope||!!batchReport}/>
            </>}
          </>}
        </StudioStrip>
        {sample&&<>
            <i/>
            <button className="quick-qc" aria-label={qcLabel} aria-keyshortcuts="Alt+J" disabled={!canAnalyze}
              title={qcLabel+(zh?" · 预览采集稳定性":" · Preview acquisition stability")+" · Alt + J"} onClick={openQC}><QcGlyph/></button>
            <button type="button" className="auto-matrix" aria-label={autoLabel} aria-keyshortcuts="Alt+M" disabled={!canCompensate}
              title={autoLabel+(zh?" · 预览":" · Preview")+" · Alt + M"} onClick={()=>openModal("auto-preview")}><TableProperties size={15}/></button>
            <button className="toggle-bars" aria-pressed={quickEnabled} aria-label={t("app.quick")}
              disabled={busy||!toggleBarsAvailable} title={barsHint} aria-keyshortcuts="Alt+Q"
              {...selectBars}><BarsGlyph/></button>
          </>}
        {!sample&&workspace&&mergeFrom&&!reportEdit&&<button type="button" className="auto-matrix" aria-label={autoLabel}
          disabled={busy} title={zh?"新建自动补偿…":"New auto compensation…"}
          onClick={()=>newPlan(null)}><TableProperties size={15}/></button>}
        {workspace&&<button type="button" className="narrow-panel right" aria-label={t("plots.experimentManager")}
          aria-pressed={!treeHidden} onClick={toggleManager}><RightDockGlyph size={15}/></button>}
        {editingScope&&<button className="report-return" aria-label={reportButton} title={reportButton} disabled={!reportAvailable} {...whenIdle(openReport)}><FileDown size={15}/></button>}
        {active&&sample&&active.kind!=="spectrum"&&<button className="toggle-plot-stats" title={zh?"图下统计表":"Plot statistics table"} aria-label={zh?"图下统计表":"Plot statistics table"} aria-pressed={plotStats.isOpen(sample,active,!!activeLayers)}
          disabled={!statsPossible} onClick={()=>plotStats.toggle(sample,active,!!activeLayers)}><Table2 size={14}/></button>}
        {!review&&<><i/>{autosave.status?.state==="error"&&<button type="button" className="autosave-retry" aria-live="polite"
          onClick={autosave.retry} title={autosave.status.error}>{progressLabel} · {zh?"重试":"Retry"}</button>}
          <button className="ff-save" data-progress={autosave.status?.state} aria-label={saveLabel} aria-haspopup="dialog" aria-keyshortcuts="Control+S Meta+S"
            title={progressLabel?saveLabel+" · "+progressLabel:saveLabel} disabled={!hasProject||menuBlocked} onClick={save}><Save size={15}/></button></>}
      </div>}
      <div className="workspace-commands" id="analysis-commands" hidden={hosted?!toolPanel:hideCommands}>
      {hosted&&<button type="button" className="studio-close" aria-label={zh?"收起更多工具":"Close additional tools"} onClick={closeCommands}><X size={14}/></button>}
      <div className="ribbon-window">
      {hosted && <RibbonNavigation key={ribbon} lane="commands" tab={ribbon} zh={zh} focus={focusPlot}/>}
      <nav className="workbench-ribbon" aria-label={t("plots.ribbon")}>
        {hosted&&ribbon==="plots"&&active&&sample&&
            <div className="tool-pair">
              <PlotShare key={active.id} zh={zh} share={sharePlot}
                exportImages={only=>setImageFiles({ids:[sample.id],...(only?{items:[{sampleId:sample.id,plotId:active.id}]}:{})})}
                image={imageReady}
                stats={statsReady} channels={channelsReady} imageOnly={active.kind==="spectrum"}/>
            </div>
        }
        {hosted&&ribbon==="analysis"&&sample&&<div className="tool-pair">
          <button className="button compact" disabled={!canAnalyze} onClick={openQC}>{qcLabel}</button>
            <QcActions key={"qc-"+sample.id} zh={zh} sample={sample} workspace={fitWorkspace}
              plate={!!qcPlate} disabled={busy||previewActive||!!gatePlot}
              fitted={!!activeFit} batch={canBatchQc?openBatchQc:undefined}
              check={options=>{
                openModal("smart-qc");
                if(options)setQcInput({options,batch:"",run:crypto.randomUUID()});
              }}
              reports={()=>qcReports.show(true)} instrument={()=>qcReports.showInstrument()}/>
        </div>}
        {hosted&&ribbon==="signal"&&sample&&<div className="tool-pair">
          <button className="button compact" disabled={!canCompensate} onClick={()=>openModal("auto-preview")}>{autoLabel}</button>
            <CompensationActions key={"comp-"+sample.id} zh={zh} saved={!!sample.auto_compensation}
              disabled={busy||previewActive||!!gatePlot||!!sample.fcs_only_unmixed}
              open={openModal} newPlan={mergeFrom&&!reportEdit?()=>newPlan(null):undefined}/>
        </div>}
        {hosted&&ribbon==="gates"&&gateActions}
        <div className="ribbon-group group-edit">
          <div>
            {historyButtons}
            {hosted&&ribbon==="plots"&&<>
              <button type="button" data-home-action="select-all" className="button compact"
                title={zh?"全选门":"Select all gates"} aria-label={zh?"全选门":"Select all gates"}
                disabled={!plotSelection.canSelectAll} onClick={()=>{targetClipboard(null);plotSelection.selectAll()}}><SquareDashedMousePointer size={15}/></button>
              <button type="button" data-home-action="delete" className="button compact" aria-haspopup="dialog"
                title={zh?"删除选中的门":"Delete selected gates"} aria-label={zh?"删除选中的门":"Delete selected gates"}
                disabled={outsidePlot||!plotSelection.canRemove} onClick={plotSelection.remove}><TrashGates size={15}/></button>
            </>}
          </div>
          <small>{t("edit.group")}</small>
        </div>
        {hosted&&sample&&workspace ? ribbon==="files"&&<SampleRibbon plateInfo={plateIndex?.byKey}
          workspace={tableWorkspace??workspace} zh={zh} busy={sampleBusy}
          plate={samplePlate} select={chooseSample} rawRecords={rawRecords} previous={previous} next={next}
          importFiles={!ncf&&!experimentSession?showImport:undefined}
          advance={mergeFrom?advanceSample:undefined}
          copyExperiment={copyExperiment}
          merge={mergeFrom?()=>mergeFrom(workspace.samples.map(s=>s.id)):undefined}
          demo={!ncf?openDemo:undefined}
          events={exportSampleEvents} images={exportSamplePlots}
          details={()=>showDetails({ids:[sample.id]})}
          keywords={()=>editKeywords([sample.id])}
          aliases={()=>showAliases({id:sample.id})}
          absolute={()=>absolute.edit(sample.id)}
          gain={()=>openModal("post-gain")}
          reset={clearPostGain}
          remove={mergeFrom?()=>openRemoval([sample.id],"events"):undefined}
        /> : !ncf&&<div className="ribbon-group group-files">
          <div>
            {button("app.importFcs", () => "__TAURI_INTERNALS__" in window ? void run(bridge.importFiles) : showImport({kind:"root",id:null,ordinary:true}))}
            {copyExperiment&&<button className="button compact experiment-copy-trigger" disabled={busy} aria-haspopup="dialog"
              title={zh?"从当前实验新建，不带事件":"Create from this experiment without events"} onClick={copyExperiment}>
              <FileStack size={14}/>{zh?"从实验新建…":"New from experiment…"}
            </button>}
            {mergeFrom&&workspace&&<button className="button compact" disabled={busy||workspace.samples.length<2}
              title={zh?"合并已载入样本…":"Merge loaded samples…"} onClick={()=>mergeFrom(workspace.samples.map(s=>s.id))}>
              <GitMerge size={14}/>{zh?"合并样本":"Merge samples"}
            </button>}
            {"__TAURI_INTERNALS__" in window&&<>
            {button("app.importNcf", () => void run(() => bridge.importNcf()))}
            {button("app.restoreNcfOrdinary", () => void run(() => bridge.importNcf(true)))}
            {button("app.restoreNcfSpectral", () => void run(() => bridge.importNcf('spectral')))}
            </>}
            {button(
              "app.demo",
              () => void run(() => bridge.loadDemo(50000), t("app.demoLoaded")),
            )}
          </div>
          <small>{t("app.samples")}</small>
        </div>}
        <div className="ribbon-group group-plots">
          <div className="new-plot-kinds" role="group" aria-label={t('plots.createKindGroup')}>
            {createButtons}
            {hosted&&fitButtons(false)}
          </div>
          <div>
            {hosted?<><button className="button compact" aria-label={t("plots.create")} title={t("plots.create")} disabled={busy||!sample} onClick={()=>create()}><Plus size={15}/></button>
              <div ref={setClipboardSlot} className="home-clipboard">
                <div className="home-default">
                  <ClipboardButtons blocked={busy||!!gatePlot||previewActive||tool!=="select"}
                    commands={{...plotCommands,copy:{...plotCommands.copy,invoke:copyActive}}}/>
                  {duplicateButton}
                </div>
              </div></>:<>
            {button("plots.create", () => create(), !sample)}
            <label className="muted" title={t('plots.newParametersHelp')}>{t('plots.newParameters')} <select className="new-plot-family" aria-label={t('plots.newParameters')} disabled={busy} value={newPlotFamily} onChange={e=>{const value=e.target.value as NewPlotFamily;setNewPlotFamily(value);rememberNewPlotFamily(value);}}><option value="height">{t('plots.heightPreferred')}</option><option value="area">{t('plots.areaPreferred')}</option></select></label>
            {duplicateButton}
            {button(
              "plots.minimize",
              () =>
                active &&
                void run(() => bridge.setPlotVisible(active.id, false)),
              !active,
            )}</>}
          </div>
          <small>{t("plots.plotCommands")}</small>
        </div>
        <div className="ribbon-group group-signal">
          <div>
            {hosted&&<button className="button compact post-gain-action" disabled={busy||!sample||previewActive} onClick={()=>openModal("post-gain")}>{zh?"后增益":"Post gain"}{sample?.post_gain?" *":""}</button>}
            {hosted&&sample?.post_gain&&<button className="button compact clear-post-gain" disabled={busy||previewActive}
              onClick={clearPostGain}
              title={zh?"清除当前样本全部后增益":"Clear all post gain for this sample"}>{zh?"清除后增益":"Clear post gain"}</button>}
            {button(
              "app.compensation",
              () => openModal("compensation"),
              !sample,
            )}
            {button("app.reference", () => openModal("spectral"), !sample||sample.fcs_only_unmixed===true)}
            {button('bivariate.open',()=>openModal('bivariate'),!sample)}
            {button("specimen.open",()=>openModal("spectral-specimen"),!sample||sample.fcs_only_unmixed===true)}
            {button("library.open",()=>openModal("spectral-library"),!workspace)}
            {button("userLibrary.open",()=>openModal("user-library"),!workspace)}
            {mergeFrom&&workspace&&<button className="button compact" disabled={busy} data-new-control-plan="" onClick={()=>newPlan(null)}>
              <Plus size={14}/>{zh?"新建自动补偿…":"New auto compensation…"}</button>}
            {button('autoComp.open',()=>openModal('auto-compensation'),!sample||sample.fcs_only_unmixed===true)}
            {button("app.sharing", () => openModal("sharing"), !sample)}
            {hosted&&button(
                  "app.clearAll",
                  () =>
                    void run(
                      bridge.resetCompensation,
                      t("app.compensationReset"),
                    ),
                  sample?.fcs_only_unmixed===true||(!sample?.compensated&&!sample?.compensation_state),
                )}
          </div>
          <small>{t("app.signal")}</small>
        </div>
        <div className="ribbon-group group-analysis">
          <div>
            {!hosted&&!ncf&&workspace&&workspace.samples.length>1&&<button className="button compact" aria-haspopup="dialog"
              disabled={distributeAnalysis.disabled} onClick={distributeAnalysis.run}>{distributeAnalysis.title}</button>}
            {!hosted&&<><button className="button compact" disabled={busy||!sample||previewActive||!!gatePlot||!!reportEdit} onClick={()=>openModal("populations")}>{populationLabel}</button>
            <button className="button compact" disabled={busy||!sample} onClick={()=>openModal("smart-qc")}>{qcLabel}</button>
            <button className="button compact" disabled={busy||!sample||sample.fcs_only_unmixed===true} onClick={()=>openModal("smart-comp")}>{adjustLabel}</button></>}
            {hosted&&fitWorkspace&&(qcPlate||(!ncf&&fitWorkspace.samples.length>1))&&<button className="button compact qc-batch-open"
              disabled={busy||previewActive||!!gatePlot} aria-haspopup="dialog"
              title={qcPlate?(zh?"按孔或分组检查原始事件":"Check original events by well or group"):(zh?"检查全部已载入样本":"Check all loaded samples")}
              onClick={()=>openBatchQc(fitWorkspace.samples.map(s=>s.id))}>
              <Activity size={13}/>{zh?"批量质控":"Batch QC"}</button>}
            <button className="button compact qc-reports-button" disabled={busy||!sample||previewActive}
              onClick={()=>qcReports.show(true)}><Activity size={13}/>{zh?"质控报告":"QC reports"}{qcReports.rows.length?" · "+qcReports.rows.length:""}</button>
            {hosted&&fitWorkspace&&<button className="button compact instrument-qc-open"
              aria-haspopup="dialog" disabled={busy||previewActive||!!gatePlot}
              onClick={()=>qcReports.showInstrument()}><FileStack size={13}/>{zh?"仪器质控":"Instrument QC"}</button>}
            {button("app.advanced", () => analyze("histogram"), !sample)}
            <button className="button compact fit-results" disabled={busy||!sample||previewActive} onClick={openFits}><Table2 size={13}/>{zh?"拟合结果":"Fit results"}{fits.records.length?" · "+fits.records.length:""}</button>
            {hosted&&<>
              <button className="button compact" disabled={busy||!sample} title="Alt + 5" onClick={()=>beginFit("djf","convert")}>{zh?"细胞周期":"Cell cycle"}</button>
              <button className="button compact" disabled={busy||!sample} title="Alt + 6" onClick={()=>beginFit("proliferation","convert")}>{zh?"细胞增殖":"Proliferation"}</button>
              <button className="button compact" disabled={busy||!sample} {...whenIdle(()=>openBatch("heat"))}>{zh?"热图":"Heat map"}</button>
              <button className="button compact" disabled={!overlayReady} onClick={()=>showOverlay()}>{zh?"叠加图":"Overlay"}</button>
            </>}
            {button('logic.create',()=>sample&&openLogicalEditor(sample),!sample?.gates.length)}
            {!hosted&&<button
              className={`button compact ${quickEnabled ? "applied" : ""}`}
              aria-pressed={quickEnabled}
              disabled={busy || !toggleBarsAvailable}
              {...whenIdle(toggleQuick)}
            >
              {t("app.quick")}
            </button>}
          </div>
          <small>{t("plots.analysis")}</small>
        </div>
        {hosted&&ribbon==="plot"&&(sample&&active&&plotDisplay?
          <PlotRibbon key={JSON.stringify([tube?.id,sample.id,active.id,!!activeFit,!!activeLayers])}
            plot={active} sample={sample} blocked={blocked} display={plotDisplay}
            onBiVariate={openBiVariatePlots}
            fitting={activeFit ? {display:activeFit.display,ready:hasFit(activeFit),
              gate:activeFit.record.input.gate_id,channel:activeFit.record.input.channel,
              changeChannel:channel=>fitEdits.edit(activeFit,resetInput(activeFit.record.input,{channel})),
              toggle:toggleFitDisplay,results:()=>fits.select(activeFit.record.id)} : undefined}
            copy={{image:imageReady,stats:statsReady,channels:channelsReady,share:sharePlot}}
            saveImage={imageReady?()=>reportImages([{sampleId:sample.id,plotId:active.id}]):undefined}
            overlay={overlayReady?()=>showOverlay():undefined}
            disabled={busy||!!previewActive||!!gatePlot}
            fit={activeFit?activeFit.record.input.kind==="proliferation"?"proliferation":"djf":undefined}
            bounds={visible.find(v=>v.id===active.id&&v.sample_id===sample.id)?.data.raw_bounds??workspace?.plot?.raw_bounds}
            rename={name=>void run(()=>bridge.setPlot(active.id,{name}))}
            convert={convertPlot}
            population={setPopulation}
            populationAll={applyPopulationToAll} hasOverlay={!!activeLayers}
            titleState={appearance.titleState()} showTitles={appearance.showTitles}
            axes={{apply:changeAxes(sample,active),changeKind:(kind,settings)=>changeKind(kind,active,settings)}}
            format={()=>appearance.edit(active.id)}
            properties={plotProperties}
          />:<>
            <button className="button compact" disabled={!sample||busy||previewActive}
              onClick={()=>create()}><Plus size={14}/>{t("plots.create")}</button>
            <button className="button compact pr-bivariate" disabled={!sample||busy||previewActive}
              onClick={openBiVariatePlots}><Grid3X3 size={14}/>{t('bivariate.plotsTitle')}</button>
          </>)}
        {hosted && ribbon==="gates" && sample && <GateRibbon
          key={JSON.stringify([tube?.id,sample.id])}
          gates={sample.gates} gate={plotSelection.multi?undefined:selected} disabled={busy||previewActive||!!gatePlot||plotSelection.multi}
          style={selected ? gateStyles.styles.get(sample.id)?.get(selected.id) : undefined}
          format={appearance.get(selected?.owner_plot_id??active?.id??"")}
          select={g=>g?chooseGate(sample,g):void run(()=>bridge.selectGate(null,active?.id,sample.id), "", plotEdit(sample.id))}
          editLogic={g=>openLogicalEditor(sample,g)}
          rename={(g,name)=>{
            if (g!==selected || g.can_rename===false || lock.current || previewActive) return;
            const plotId=g.owner_plot_id??active?.id;
            void run(()=>bridge.setGate(g.id,{name}),"",plotId?{plotId}:undefined);
          }}
          patch={(g,patch)=>gateStyles.patch(sample.id,[g.id],patch)}
          showStyle={gateStyles.edit}
          create={(g,kind)=>create(sample.id,g,kind)}
          apply={chooseTargets}
          batch={selected?gateBatch(selected):undefined}
          targets={selected?studioDestinations(sample,selected,displayChannels(aliases.current,sample),zh,t):[]}
          applyTo={(g,id)=>applyGate(sample,g.id,id)}
          exportEvents={g=>setEventFiles({ids:[sample.id],gate:g.id,raw:false})}
        />}
        {hosted && ribbon==="view" && (sample||workspace) && <ViewRibbon
          status={!!instrumentView&&!reportEdit&&!previewActive}
          toggleStatus={sample&&!reportEdit&&!previewActive?()=>viewInstrument(old=>old?undefined:{page:"status"}):undefined}
          explorer={explorerAllowed&&!reportEdit?<ExplorerToggle open={explorerOpen} toggle={toggleFiles} zh={zh} text/>:undefined}
          active={!!active&&active.kind!=="spectrum"} tree={!treeHidden} plate={plateOpen}
          dock={expandedDock && !focusPlot ? bottomTab : undefined}
          settings={showProperties && !focusPlot} zoomed={zoomed||focusPlot} scale={tileScale}
          resize={sizeTiles}
          showPlate={plateAvailable?togglePlate:undefined}
          showDock={panel=>{
            expandDock(focusPlot||!expandedDock||bottomTab!==panel);setBottomTab(panel);toggleFocus(false);
          }}
          inspector={()=>{showInspector(focusPlot||!showProperties);toggleFocus(false)}}
          reset={resetLayout}
        />}
        <div className="ribbon-group group-layout">
          <div>
            <label>
              {hosted?<Columns3 size={14}/>:t("plots.columns")}
              <select
                aria-label={t("plots.columns")}
                value={display.columns}
                onChange={(e) => update({columns:Number(e.target.value)})}
              >
                <option value={0}>{zh?"自适应":"Auto"}</option>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n}{!hosted&&n>=3?(zh?" · 紧凑":" · compact"):""}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="icon-button"
              disabled={busy || !active || active.order === 0}
              aria-label={t("plots.moveEarlier")}
              onClick={() => shiftPlot(-1)}
            >
              <ArrowLeft size={15} />
            </button>
            <button
              className="icon-button"
              disabled={
                busy ||
                !active ||
                active.order === (sample?.plots.length ?? 0) - 1
              }
              aria-label={t("plots.moveLater")}
              onClick={() => shiftPlot(1)}
            >
              <ArrowRight size={15} />
            </button>
          </div>
          <small>{t("plots.layout")}</small>
        </div>
      </nav>
      </div>
      </div>
      {((hosted && sample) || (!sampleDeletion && (error || notice)) || !!workspace?.warnings.length) && (
        <div className="workbench-notices" data-stable={hosted && sample ? "" : undefined}
          key={JSON.stringify([error, notice, workspace?.warnings])}>
          {hosted && sample && (sampleDeletion || (!error && !notice)) && !workspace?.warnings.length &&
            <span className="workspace-context">{sample.name} · {active?.name ?? t("plots.workspace")}</span>}
          {!sampleDeletion && (error || notice) && (
            <div
              className={`workbench-message ${error ? "error" : "success"}`}
              role={error ? "alert" : "status"}
            >
              <span>{diagnostic(error || notice)}</span>
              <button
                className="icon-button"
                aria-label={t("app.dismissNotice")}
                onClick={() => {
                  setError("");
                  setNotice("");
                }}
              >
                <X size={14} />
              </button>
            </div>
          )}
          {hosted && sample && !!workspace?.warnings.length && "showPopover" in HTMLElement.prototype ? (
            <div className="workbench-message warning warning-summary" role="status">
              <button type="button" popoverTarget="workbench-warnings"
                title={zh ? "查看完整提示" : "Show full warnings"}>
                <span>{diagnostic(workspace.warnings[0])}</span>
                {workspace.warnings.length > 1 && <b>+{workspace.warnings.length - 1}</b>}
                <ChevronDown size={13}/>
              </button>
              <div id="workbench-warnings" popover="auto" role="region"
                aria-label={zh ? "样本提示" : "Sample warnings"} onKeyDown={event=>event.stopPropagation()}>
                <header>
                  {zh ? "样本提示" : "Sample warnings"} · {workspace.warnings.length}
                  <button className="icon-button" aria-label={zh?"关闭":"Close"} type="button"
                    popoverTarget="workbench-warnings" popoverTargetAction="hide"><X size={14}/></button>
                </header>
                {workspace.warnings.map((w,i)=><p key={i}>{diagnostic(w)}</p>)}
              </div>
            </div>
          ) : workspace?.warnings.map((w, i) => (
            <div className="workbench-message warning" role="status" key={i}>
              {diagnostic(w)}
            </div>
          ))}
        </div>
      )}
      {workspace?.ncf_spectral_restoration && <details className="ncf-recovery-report">
        <summary>{t('app.ncfSpectralRecovery')}</summary>
        <ul>{workspace.ncf_spectral_restoration.owners.map(owner=><li key={owner.owner_group_id}>
          <strong>{t('app.ncfRecoveryOwner',{id:owner.owner_group_id})}: {t(owner.status==='restored'?'app.ncfRecoveryRestored':'app.ncfRecoverySnapshot')}</strong>
          <p>{t('app.ncfSpectralCounts',{controls:owner.controls,updated:owner.controls_updated_on_load})}</p>
          {owner.reason && <p>{diagnostic(owner.reason)}</p>}
        </li>)}</ul>
        {workspace.ncf_spectral_restoration.limitations.map((reason,i)=><p key={i}>{diagnostic(reason)}</p>)}
      </details>}
      {workspace?.ncf_ordinary_restoration && <details className="ncf-recovery-report">
        <summary>{t('app.ncfRecovery')}</summary>
        <ul>{workspace.ncf_ordinary_restoration.owners.map(owner=><li key={owner.owner_group_id}>
          <strong>{t('app.ncfRecoveryOwner',{id:owner.owner_group_id})}: {t(owner.status==='restored'?'app.ncfRecoveryRestored':'app.ncfRecoverySnapshot')}</strong>
          <p>{t('app.ncfRecoveryCounts',{donors:owner.donors,recipients:owner.recipients,updated:owner.recipients_updated_on_load})}</p>
          {owner.reason && <p>{diagnostic(owner.reason)}</p>}
        </li>)}</ul>
        <ul>{Object.entries(workspace.ncf_ordinary_restoration.skipped_recipients).map(([id,reason])=><li key={id}>{workspace.samples.find(s=>s.id===id)?.name??id}: {diagnostic(reason)}</li>)}</ul>
        {workspace.ncf_ordinary_restoration.limitations.map((reason,i)=><p key={i}>{diagnostic(reason)}</p>)}
      </details>}
      {workspace && <FcsCompensationImportStatus workspace={workspace} busy={busy} onGain={()=>openModal('post-gain')} onReview={id=>void(async()=>{
        if(id===workspace.active_id||await run(()=>bridge.selectSample(id)))openModal('compensation');
      })()} />}
      {workspace?.samples.filter(item=>item.reference_spectra&&(item.id===workspace.active_id||item.reference_spectra.status==='invalid'||item.reference_spectra.needs_update)).map(item=>{
        const setup=item.reference_spectra!;
        return <div key={`reference-${item.id}`} className={`auto-comp-workspace-status ${setup.status==='invalid'||setup.needs_update?'invalid':''}`} role={setup.status==='invalid'||setup.needs_update?'alert':'status'} aria-label={t('ref.workspaceStatus',{name:item.name})}>
          <strong>{item.name}</strong><span>{t(referenceStatusKey(item))}</span>{setup.error&&<span>{diagnostic(setup.error)}</span>}
          <button className="button compact" disabled={busy} onClick={()=>void(async()=>{if(item.id===workspace.active_id||await run(()=>bridge.selectSample(item.id)))openModal('spectral');})()}>{t('ref.manage')}</button>
        </div>;
      })}
      {workspace?.samples.filter(item=>item.auto_compensation&&(item.id===workspace.active_id||item.auto_compensation.status==='invalid')).map(item=>{
        const setup=item.auto_compensation!;
        const manualCount=setup.manual_parameters.length;
        const otherCount=setup.input.controls.length-manualCount;
        return <div key={item.id} className={`auto-comp-workspace-status ${setup.status==='invalid'?'invalid':''}`} role={setup.status==='invalid'?'alert':'status'} aria-label={t('autoComp.workspaceStatus',{name:item.name})}>
          <strong>{item.name}</strong><span>{t(setup.status==='valid'?'autoComp.liveValid':'autoComp.liveInvalid')}</span><span className="auto-comp-source-counts">{t(setup.status==='valid'?'autoComp.sourceCounts':'autoComp.heldCounts',{automatic:otherCount,held:otherCount,manual:manualCount})}</span>
          {setup.status==='invalid'&&setup.error&&<span className="auto-comp-status-error">{diagnostic(setup.error)}</span>}
          <button className="button compact" disabled={busy} onClick={()=>void(async()=>{if(item.id===workspace.active_id||await run(()=>bridge.selectSample(item.id)))openModal('auto-compensation');})()}>{t('autoComp.manage')}</button>
        </div>;
      })}
      {workspace?.samples.filter(item=>item.spectral_control&&(item.id===workspace.active_id||item.spectral_control.status==='invalid'||item.spectral_control.needs_update)).map(item=>{
        const control=item.spectral_control!,specimen=workspace.spectral_specimens?.find(group=>group.id===control.specimen_id);
        return <div key={`spectral-control-${item.id}`} className={`auto-comp-workspace-status ${control.status==='invalid'||control.needs_update?'invalid':''}`} role={control.status==='invalid'||control.needs_update?'alert':'status'} aria-label={t('specimen.workspace',{sample:item.name})}><strong>{item.name}</strong><span>{t('specimen.memberBadge',{name:specimen?.config.name??control.specimen_id})}</span><span>{t(controlStatusKey(control))}</span><NativeReferencePendingStatus control={control}/>{control.error&&<span>{diagnostic(control.error)}</span>}<button className="button compact" disabled={busy} onClick={()=>void(async()=>{if(item.id===workspace.active_id||await run(()=>bridge.selectSample(item.id)))openModal('spectral-specimen',control.specimen_id);})()}>{t('specimen.manage')}</button></div>;
      })}
      <StudioLayoutReset.Provider value={layoutReset}>
      <div className="workbench-body" data-inspector={hosted&&!!active&&!!sample&&!!workspace&&inspectorShown} onFocusCapture={captureClipboard} onPointerDownCapture={captureClipboard} {...reportDrop} onDragStart={startSampleDrag} onDragEnd={endSampleDrag}>
        {/* Keep the original worksheet width while a report source is edited.
            Report captures use its live canvases, including neighbouring plots. */}
        {hosted&&<StudioPanels sample={sample} session={tube??viewSession.current}
            gainTube={tube ?? activeRecord ?? linkedGainTube(sourceFile, origins, loaded, sample?.id)}
            sourceWell={!!tube||!!activeRecord||
              packages.current.get(viewSession.current)?.originals.some(o=>o.kind==="library"&&o.sample!=="fcs"&&o.owner===sample?.id)||
              origins.some(o=>o.sample!=="fcs"&&loaded.get(o.id+"/"+o.sample)===sample?.id)}
            aliases={aliases.current} zh={zh}
          disabled={busy||previewActive||!!gatePlot||!!transfer||!!reportEdit}
          editAlias={index=>sample&&showAliases({id:sample.id,focus:index})}
          libraryName={ncf?.name??sourceFile?.path}
          canExplore={explorerAllowed&&!reportEdit} explorerOpen={explorerOpen}
          toggleExplorer={toggleFiles} commitAliases={commitAliases} workspace={fitWorkspace}>
        {explorerAllowed&&filePanel.visible&&<div id="file-explorer" hidden={!explorerOpen} inert={!!reportEdit}>
          <ExplorerDivider zh={zh}/>
          <FileExplorer session={viewSession.current} deferOpen={menuBlocked||!explorerOpen}
            onLocal={!ncf?openLocal:undefined} onManage={filePanel.manage} busy={busy||previewActive||!!gatePlot||!!transfer||!!reportEdit} origins={ncf?.library&&tube
            ? [{id:ncf.library.key,sample:tube.id,sha:ncf.sha}] : origins}
            revisionId={tube?revisions.current.get(tube.id):explorerRevision}
            onClose={()=>filePanel.set(false)}
            onAdd={!ncf&&!reportEdit?openTubeInWorkspace:undefined}
            onRestore={!hasProject&&!ncf?restore:undefined}
            onTemplate={sample&&!reportEdit&&!busy&&!previewActive&&!gatePlot&&!transfer?
              file=>openTemplate({source:sample.id,load:true,localFile:file}):undefined}
            onCopy={!ncf&&!reportEdit?showCopy:undefined}/>
        </div>}
        </StudioPanels>}
        {hosted&&<PanelDivider side="left" zh={zh}/>}
        {hosted&&inspector}
        <main className="analysis-workspace" aria-busy={keepSampleView||!!transfer}
          data-switching={!!loading||undefined} data-replacing-analysis={!!replacingAnalysis||undefined}>
          {transfer&&!wellConfirmation.dialog&&<SampleTransfer job={transfer}/>}
          {hosted?<SamplePath zh={zh} preview={previewActive ? (
            <span className="quick-reading" role="status">
              {readout && draftChannels && sample ? <>
                {(draftPending ? (zh ? "上次统计 · 更新中 " : "Last statistics · updating ") : "") + formatNumber(draftPercent)}% · <CompensationDelta sample={sample} target={draftChannels.target}
                  before={linkedWorkspace?.statistics} after={readout.statistics} zh={zh} decimals={analysisPrefs.decimals}/>
              </> : (zh ? "预览 · 上次统计" : "Preview · previous stats")}
            </span>
          ) : loadingNote} labels={sampleLabels} file={activeRecord?inventory?.file.path:ncf?.name??sourceFile?.path}
            rawReason={activeRecord?experimentSession?.reason:undefined}
            rawLoaded={inventory && [inventory.loaded,inventory.rows.filter(row=>!row.unavailable).length]}
            well={activeRecord?[sample?.location?.well,"SD "+activeRecord.id].filter(Boolean).join(" · "):tube?.well??(sample?locationName(sample):undefined)}
            name={activeRecord && inventory?recordName(inventory.file,activeRecord,sample?.name):tubeName??sample?.name??t("plots.workspace")} sourceTitle={ncf&&tube?sourceTitle+(tube.gates.length?" · "+matches+"/"+tube.gates.length+(zh?" 门计数一致":" counts match"):""):originalExperiment?(zh?"在新标签页中查看原始孔分析":"Review original well in a new tab"):undefined} previous={previous} next={next}
            source={ncf&&sample&&tube&&!busy?()=>inspectSource(true):originalExperiment&&activeRecord&&!busy?()=>{
              const {file}=originalExperiment;
              window.open("/?"+new URLSearchParams({ncf:file.id,sha:file.digest,sd:activeRecord.id,engine:originalExperiment.server?"server":"browser"}),"_blank","noopener");
            }:undefined}/>:
          <div className="workspace-toolbar">
            <div>
              <Layers3 size={15} />
              <strong>{t("plots.workspace")}</strong>
              <span>{t("plots.visibleCount", { count: visible.length })}</span>
            </div>
            {loadingNote || <span>{t("plots.activePlot", { name: active?.name ?? "—" })}</span>}
          </div>}
          <div
            className="plots-grid" data-multirow={visible.length>columns} ref={gridRef}
            onDragOver={e=>acceptSampleDrag(e)} onDrop={e=>dropSample(e)}
            data-sized={!!tileSize&&!zoomed&&!focusPlot} data-small={smallTiles || undefined}
            style={{ "--tile-size":tileSize+"px", "--plot-columns": tiled?columns:Math.min(columns, Math.max(1, visible.length)) } as React.CSSProperties}
          >
            {visible.map((view) => {
              const proposed=draft?.plot_views.find(v=>v.id===view.id&&v.sample_id===view.sample_id);
              const s = workspace!.samples.find((s) => s.id === view.sample_id),
                p = s?.plots.find((p) => p.id === view.id);
              if (!s || !p) return null;
              const fitView=fitViews.get(s.id,p.id);
              const fitEditable=hosted && !!fitView && s.id===sample?.id && hasFit(fitView);
              const titleText=fitView?fitLabel(fitView.record.input,zh):caption(p,s,workspace,analysisPrefs,zh);
              const labelScope = labelKey(tube?.id,s,p);
              const projection=appliedLayers.size?projectionKey(s,p):"";
              const overlay=projection&&!fitView?appliedLayers.get(layerId(projection)):undefined;
              const applied=previewActive&&s.id===sample?.id?undefined:overlay;
              const specialized=!!fitView||!!applied||recent.limited(p.id)||eventInk.colors?.has(p.id);
              const drawing=proposed && (!specialized || readout) ? proposed : view;
              const isActive = active?.id === p.id,
                quickHere=quickEnabled&&canShowBars(s,p,view.data.available),
                pop = s.gates.find((g) => g.id === p.population_gate_id),
                data = !hosted && previewOwner===p.id && preview && p.kind!=="spectrum" ? preview : drawing.data,
                plotWorkspace = {
                  ...linkedWorkspace!,
                  active_id: s.id,
                  active_plot_id: p.id,
                  settings: p.settings,
                  plot: data,
                  gates: s.gates,
                  selected_gate: p.selected_gate_id,
                };
              const heading=hosted&&!fitView&&!compare ? pop?.name??t("app.allEvents") : titleText;
              const fullTitle=titleText.includes(heading) ? titleText : heading+" · "+titleText;
              // Overlay and recent-event plots keep their existing population
              // row even when the preview supplies a full-population drawing.
              const captionOnly=!fitView && !overlay && view.data.full_population_total===undefined;
              const canDragTitle=hosted&&!zoomed&&!focusPlot&&s.id===sample?.id&&
                (s.plots.length>1||(!ncf&&p.kind!=="spectrum"))&&!busy&&!previewActive;
              const eventCount=formatAvailableNumber(data.population_total??data.total,data.available,0)+" "+t("app.events");
              const headingHint=captionOnly || (smallTiles && quickHere && !applied && !fitView)
                ? fullTitle+" · "+eventCount
                : fullTitle;
              const captions = displayChannels(aliases.current,s);
              const axisLabel = (axis: "x" | "y") =>
                plotChannelLabel(captions,p.settings[axis],postGainFactor(s,p.settings[axis]));
              const rangeTool=plotViewTool(hosted||isActive?viewTool:undefined,s.id,sample?.id,p,data.available,!!fitView);
              return (
                <WorkspaceLayers key={p.id} format={appearance.get(p.id)} workspace={workspace!} sample={s} plot={p} config={applied} zh={zh} change={applyOverlay}>
                {layers=>(<section
                  ref={isActive&&hosted&&!tileSize&&!zoomed&&!focusPlot ? tileWidth.observe : undefined}
                  data-gate-frame={dragFrame&&draft&&s===sample?(specialized?"committed":"preview"):undefined}
                  data-fit-kind={fitView?.record.input.kind}
                  data-fit-link={fitView?.link}
                  data-fit-gate={fitEditable&&!fitLocked ? fitView!.record.input.gate_id??"" : undefined}
                  data-fit-status={fitView?.record.status}
                  data-overlay-layers={layers?.drawing?.visible.length}
                  data-report-unavailable={recent.unavailable(p.id)||(layers&&!layers.drawing)||(fitView&&!hasFit(fitView))?"true":undefined}
                  className={`plot-tile ${isActive ? "active" : ""}`}
                  aria-busy={gatePlot === p.id || undefined}
                  onDoubleClick={async e=>{
                    if(!hosted||previewActive||!(e.target as Element).closest(".plot-focus,canvas,.plot-population,.plot-canvas-host"))return;
                    if(zoomTool||(e.target as Element).closest(".axis-controls"))return;
                    await maximize(p.id);
                  }}
                  onContextMenu={async e=>{
                    if(!hosted||busy||gatePlot||previewActive||p.kind==="spectrum"||(e.target as Element).closest(".plot-axis,.axis-limit,.axis-below-zero,.quick-slider,.ps-grid,.ps-menu,input,select"))return;
                    e.preventDefault();
                    const point={id:p.id,x:e.clientX,y:e.clientY,header:!!(e.target as Element).closest(".plot-titlebar,.plot-population > .plot-parent-name")};
                    if(isActive||await run(()=>bridge.activatePlot(p.id)))setMenu(point);
                  }}
                  onDragLeave={e=>{
                    if(highlightedDrop.current?.element===e.currentTarget&&
                       !(e.relatedTarget instanceof Node&&e.currentTarget.contains(e.relatedTarget)))clearOverlayDrop();
                  }}
                  onDragOver={e=>{
                    if(!fitView){acceptSampleDrag(e,p,s);return;}
                    e.stopPropagation();
                    if(fitEditable&&!fitLocked&&e.dataTransfer.types.includes(workspaceGateMime)){
                      e.preventDefault();e.dataTransfer.dropEffect="copy";
                    }
                  }}
                  onDrop={e=>{
                    if(!fitView){dropSample(e,s,p);return;}
                    e.stopPropagation();
                    if(!fitEditable||fitLocked||!e.dataTransfer.types.includes(workspaceGateMime))return;
                    e.preventDefault();
                    const id=droppedWorkspaceGate(e.dataTransfer,s);
                    if(id)fitEdits.gate(fitView,id);
                  }}
                  data-plot-id={p.id}
                  data-sample-id={s.id}
                  data-caption-population={captionOnly?(pop?.name??t("app.allEvents")):undefined}
                  data-caption-count={captionOnly?eventCount:undefined}
                  aria-label={t("plots.plotLabel", { name: p.name })}
                >
                  <header className="plot-titlebar"
                    onDragOver={e=>{
                      if(!fitView&&!busy&&!previewActive&&s.id===sample?.id&&p.kind!=="spectrum"&&e.dataTransfer.types.includes("application/x-flow-gate")){
                        e.preventDefault();e.dataTransfer.dropEffect="link";
                      }
                    }}
                    onDrop={e=>{
                      e.preventDefault();
                      if(e.dataTransfer.types.includes(sampleDragType))return;
                      const id=e.dataTransfer.getData("application/x-flow-gate");
                      if(!fitView&&sample&&s.id===sample.id)applyGate(sample,id,p.id);
                    }}>
                    {dragFrame&&draft&&s===sample&&specialized&&<small>{zh?"已提交":"Committed"}</small>}
                    <button
                      draggable={canDragTitle}
                      onDragStart={e=>{
                        if(!canDragTitle||lock.current){e.preventDefault();return;}
                        followPlot(e,to=>{
                          const ids=[...s.plots].sort((a,b)=>a.order-b.order).map(q=>q.id);
                          const from=ids.indexOf(p.id),index=ids.indexOf(to);
                          if(from<0||index<0||from===index)return Promise.resolve(false);
                          ids.splice(from,1);ids.splice(index,0,p.id);
                          return run(()=>bridge.reorderPlots(s.id,ids),"","local");
                        });
                        e.dataTransfer.setData("application/x-flow-plot",p.id);
                        markFitPlot(e.dataTransfer,fitView);
                        if(fitView)e.dataTransfer.setData("application/x-flow-fit",JSON.stringify([s.id,fitView.record.id,fitView.record.linkId??null]));
                        e.dataTransfer.effectAllowed="copyMove";
                      }}
                      title={(zh?'双击标题或图内空白区域放大或还原':'Double-click title or plot background to zoom or restore')+
                        (!canDragTitle?"":ncf||p.kind==="spectrum"||reportEdit ? (zh?" · 拖动标题排序":" · Drag title to reorder") :
                          (zh?" · 拖动标题排序 · 拖至报告插图 · Alt 拖入统计":" · Drag title to reorder, drop on a report to insert, or hold Alt for statistics"))+
                        (hosted&&p.kind!=="spectrum"?(zh?" · Shift+F10 图菜单":" · Shift+F10 plot menu"):"")+
                        (hosted&&!fitView&&p.kind!=="spectrum"?(zh?" · Alt+↓ 指定群体":" · Alt+↓ Gating"):"")}
                      className="plot-focus"
                      aria-description={headingHint}
                      aria-keyshortcuts={hosted&&p.kind!=="spectrum"?(fitView?"Shift+F10":"Shift+F10 Alt+ArrowDown"):undefined}
                      onKeyDown={async event=>{
                        const header=!fitView&&event.key==="ArrowDown"&&event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey;
                        if(!hosted||busy||gatePlot||previewActive||p.kind==="spectrum"||
                          !(header||event.key==="ContextMenu"||(event.key==="F10"&&event.shiftKey)))return;
                        event.preventDefault();
                        const rect=event.currentTarget.getBoundingClientRect();
                        const point={id:p.id,x:rect.left,y:rect.bottom,keyboard:true,header};
                        if(isActive||await run(()=>bridge.activatePlot(p.id)))setMenu(point);
                      }}
                      onClick={() => activate(p.id,hosted && p.kind!=="spectrum" && !fitView)}
                      disabled={busy&&activation.current?.id!==p.id}
                    >
                      {fitView?<FitGlyph cycle={fitView.record.input.kind!=="proliferation"}/>:hosted?<PlotGlyph kind={p.kind}/>:<span className="plot-focus-dot" />}
                      {comparing && !batchReport && !renderingScope &&
                        <span className="window-owner" title={plotPosition(s)+" · "+s.name}>{plotPosition(s)}</span>}
                      <strong title={headingHint}>{titleText}</strong>
                      {(fitView || !analysisPrefs.titleSample || (tube && p.kind!=="spectrum")) &&
                      <small title={s.name}>{fitView?(captions[fitView.record.input.channel]?.label||fitView.record.channel):tube&&p.kind!=="spectrum"?[captions[p.settings.x],...(p.kind==="histogram"?[]:[captions[p.settings.y]])].map(c=>c?.label||c?.name).join(" × "):s.name.replace(/( · SD [0-9]+) · .*$/, "$1")}</small>}
                    </button>
                    {hosted&&!fitView&&p.kind!=="spectrum"&&<ScaleWarning options={analysisPrefs} data={data} zh={zh} patch={patchOptions}/>}
                    {hosted&&!fitView&&p.kind!=="spectrum"&&<button className="icon-button plot-statistics" disabled={busy||previewActive}
                      aria-label={zh?"显示统计":"Show statistics"} title={zh?"显示统计":"Show statistics"}
                      aria-expanded={isActive&&expandedDock&&bottomTab==="stats"} onClick={async()=>{
                        if(!isActive&&!await run(()=>bridge.activatePlot(p.id),"","local"))return;
                        expandDock(!(isActive&&expandedDock&&bottomTab==="stats"));setBottomTab("stats");
                      }}><Table2 size={12}/></button>}
                    {hosted&&isActive&&(zoomed||focusPlot)&&!renderingScope&&!batchReport&&
                      <MaximizedPlotNav samples={workspace!.samples} views={allViews} current={p.id} zh={zh} position={plotPosition}
                        disabled={busy||previewActive||!!gatePlot||!!mainCompensationPreview} activate={jumpWindow}/>}
                    {zoomed&&<button className="restore-grid" onClick={toggleZoom}>{zh?'返回多图':'Restore grid'}</button>}
                    {hosted&&!zoomed&&!focusPlot&&<button className="icon-button tile-maximize" disabled={busy||previewActive}
                      title={zh?"最大化此图":"Maximize plot"} aria-label={zh?"最大化此图":"Maximize plot"}
                      onClick={()=>void maximize(p.id)}><Maximize size={13}/></button>}
                    <button
                      className="icon-button"
                      aria-label={t("plots.minimizeNamed", { name: p.name })}
                      disabled={busy}
                      onClick={() =>
                        void run(() => bridge.setPlotVisible(p.id, false))
                      }
                    >
                      <Minus size={14} />
                    </button>
                    <button
                      className="icon-button destructive"
                      aria-label={t("plots.deleteNamed", { name: p.name })}
                      disabled={busy||!!gatePlot||previewActive||!!mainCompensationPreview||p.can_delete===false}
                      title={p.can_delete===false?t('controlGates.protectedPlot'):undefined}
                      onClick={()=>deleteSinglePlot(p,false)}
                    >
                      <X size={14} />
                    </button>
                  </header>
                  {fitView?<><div className="plot-population fit-view-population">
                    {fitEditable?<select className="fit-tile-gate" disabled={fitLocked}
                      title={zh?"更换群体并重新拟合":"Change population and refit"}
                      aria-label={zh?"拟合群体":"Fit population"} value={fitView.record.input.gate_id??""}
                      onChange={e=>fitEdits.gate(fitView,e.target.value||null)}>
                      <option value="">{t("app.allEvents")}</option>
                      {s.gates.map(g=><option value={g.id} key={g.id} disabled={g.available===false||g.count==null}>{g.name || g.id}</option>)}
                    </select>:<strong>{fitView.record.input.gate_id?fitView.record.population:t("app.allEvents")}</strong>}
                    <span>{hasFit(fitView)?formatNumber(fitView.record.result!.included,0)+" / "+formatNumber(fitView.record.result!.selected_events,0):"—"}</span>
                  </div>
                  <div className="plot-tile-canvas" onClick={()=>{if(!busy&&!isActive)activate(p.id)}}>
                    <FitCanvas view={fitView} sample={s} format={appearance.get(p.id)}
                      disabled={fitLocked} edit={fitEditable?input=>fitEdits.edit(fitView,input):undefined}
                      titleText={caption({...p,population_gate_id:fitView.record.input.gate_id},s,workspace,analysisPrefs,zh)}/>
                  </div></>:<>
                  {!captionOnly && <div className="plot-population">
                    <span className="plot-parent-name" title={(pop?.name ?? t("app.allEvents")) +
                      (hosted && p.kind !== "spectrum" ? (zh ? " · 右键指定群体" : " · Right-click for gating") : "")}>
                      {!hosted&&t("plots.population")+": "}
                      <strong>{layers?(zh?"基准 · ":"Base · "):""}{pop?.name ?? t("app.allEvents")}</strong>
                    </span>
                    {layers?<span className="workspace-layer-tools" onDoubleClick={e=>e.stopPropagation()}>
                      {layers.drawing?<button className="workspace-layer-legend" aria-pressed={layers.config.legend}
                        title={zh?"显示或隐藏图例":"Show or hide legend"} onClick={()=>layers.change({...layers.config,legend:!layers.config.legend})}>
                        <Layers3 size={12}/>{layers.drawing.visible.length}
                      </button>:layers.errors.length?<button title={layers.errors.join(", ")} onClick={layers.retry}>{zh?"重试":"Retry"}</button>:<small>{zh?"加载中…":"Loading…"}</small>}
                      <button className="workspace-layer-edit" disabled={busy||(!layers.drawing&&!layers.errors.length)} onClick={()=>showOverlay(s,p)}>{zh?"编辑叠加":"Edit layers"}</button>
                      <button className="workspace-layer-remove" title={zh?"移除叠加":"Remove overlay"} onClick={()=>layers.change({...layers.config,remove:true})}>×</button>
                    </span>:data.full_population_total!==undefined ? (
                      <span className="recent-events" title={zh?"显示最近事件 / 完整群体。统计基于完整群体":"Last events / population. Statistics use all events in this population."}>
                        {zh?"最近 ":"Last "}{formatNumber(data.population_total,0)} / {formatNumber(data.full_population_total,0)}
                      </span>
                    ) : <span>
                      {formatAvailableNumber(data.population_total??data.total,data.available,0)}{" "}
                      <span className="event-unit">{t("app.events")}</span>
                    </span>}
                  </div>}
                  <div
                    className="plot-tile-canvas"
                    inert={!!gatePlot && quickHere}
                    onFocusCapture={e=>{if(quickHere&&(e.target as Element).closest(".quick-slider"))armSlider(p.id)}}
                    onClick={e=>{if(hosted&&(!isActive||activation.current)&&tool==="select"&&(e.target as Element).matches("canvas"))activate(p.id)}}
                    onPointerDownCapture={(e) => {
                      if(gatePlot){e.preventDefault();e.stopPropagation();return;}
                      if(e.button===0 && (e.target as Element).matches("canvas")) autosave.defer();
                      if(quickHere&&e.button===0&&(e.target as Element).closest(".quick-slider"))armSlider(p.id);
                      if ((!hosted||p.kind==="spectrum")&&!isActive && e.button===0&&!e.ctrlKey&&!(e.target as HTMLElement).closest('[data-axes]')) activate(p.id);
                    }}
                  >
                    {p.kind==='spectrum'?<SpectrumPlot data={data} format={appearance.get(p.id)} titleText={titleText} disabled={busy||!isActive}
                      onMenu={hosted?async point=>{
                        if(busy||gatePlot||previewActive||!data.spectrum||data.available===false)return;
                        if(isActive||await run(()=>bridge.activatePlot(p.id)))
                          setMenu({id:p.id,x:point.x,y:point.y,spectrum:point});
                      }:undefined}
                      onEmission={data.spectrum?.emission?detector=>void run(()=>bridge.setControlEmission(s.id,data.spectrum!.emission!.group_id,detector)):undefined} onRange={(gateId,min,max)=>void run(()=>bridge.setSpectrumGateRange(p.id,gateId,min,max))} onOpenGate={gateId=>{const gate=s.gates.find(item=>item.id===gateId);if(gate)chooseGate(s,gate);}}/>:<QuickCompensation
                      key={p.id} epoch={epoch}
                      workspace={plotWorkspace}
                      historyEnabled={quickHere}
                      compareSession={viewSession.current}
                      compareStats={hosted && isActive && !layers && !fitView ? plotStats : undefined}
                      compareBlocked={!!gatePlot || !!mainCompensationPreview || previewActive || !!modal}
                      onAdjust={hosted && isActive && !layers && !fitView ? target=>{
                        if(!lock.current && !previewActive && !gatePlot && target.sampleId===sample?.id && target.plotId===active?.id)
                          openModal("smart-comp",undefined,target);
                      }:undefined}
                      enabled={
                        quickHere
                      }
                      busy={busy||(previewActive&&previewOwner!==p.id)}
                      previewing={previewOwner===p.id}
                      confirmation={quickConfirmation}
                      onConfirm={setQuickConfirmation}
                      onMatrix={hosted?cell=>{
                        if(lock.current)return;
                        setQuickCell(cell);
                        openModal('compensation');
                      }:undefined}
                      fullPreview={isActive&&candidate&&!draftPending?draftPercent:undefined}
                      comparisonDraft={isActive&&candidate&&!draftPending&&draftChannels&&previewActive&&!gatePlot&&!mainCompensationPreview ? {workspace:candidate,input:draftChannels} : undefined}
                      onMotion={input => {
                        setPreviewOwner(p.id);
                        if (hosted) moveDraft();
                        if (hosted && motionBasis) quickMotion.move(motionBasis, p.id, input);
                      }}
                      onPreview={(input, pair, resolved) => {
                        setPreviewOwner(p.id);
                        const request={...input,plot_id:p.id};
                        // Only the desktop needs the plot-only engine command.
                        // Never race a partial plot against a complete web preview.
                        if (!hosted) {
                          queue.current?.enqueue(request);
                          return;
                        }
                        const projected = input.interaction && motionBasis &&
                          quickMotion.move(motionBasis, p.id, {...input, percent: resolved ?? input.percent});
                        requestDraft(pair ? {...request,comparison_gate_ids:pair} : request, !projected);
                      }}
                      onCommit={(input) =>
                        run(async () => {
                          if (!isActive && sliderTarget.current !== p.id)
                            setWorkspace(await bridge.activatePlot(p.id));
                          return bridge.quickCompensate({ ...input, plot_id: p.id });
                        }, "", "quick")
                      }
                      onClearPreview={clearQuickPreview}
                      onCancel={cancelPreview}
                      onUndo={() => void run(bridge.undoCompensation)}
                      onRedo={() => void run(bridge.redoCompensation)}
                    >
                      <Plot quickMotion={hosted && previewActive && (!candidate || draftPending) && !fitView && !layers && s.id===sample?.id ? quickMotion : undefined}
                        layers={layers?.drawing} onGain={isActive&&(!layers||layers.drawing)?applySingleGain:undefined}
                        titleText={titleText}
                        data={data}
                        settings={p.settings}
                        format={appearance.get(p.id)} plotFormat={appearance.get} gateStyles={gateStyles.styles.get(s.id)}
                        eventColors={(data===view.data ? eventInk.colors?.get(p.id) : undefined) ?? eventInk.live?.get(data)}
                        axes={{openAxis:hosted&&isActive&&s.id===sample?.id?openPlotAxis:undefined,
                          compact:tiled,plot:p,sample:s,editAliases:hosted?focus=>showAliases({id:s.id,focus}):undefined,clearPostGain:(owner,c)=>applySingleGain(owner,c,1,false),busy:busy||previewActive||!!gatePlot,pan:rangeTool==="pan",zoomTool:rangeTool==="pan"?undefined:rangeTool,onExitTool:exitViewTool,
                          changeKind:hosted?(kind,settings)=>changeKind(kind,p,settings):undefined,
                          apply:changeAxes(s,p)}}
                        gates={drawing.gates.filter(isGeometricGate)}
                        selected={p.selected_gate_id}
                        marked={isActive&&s===sample?plotSelection.marked:undefined}
                        tool={isActive || (hosted&&(tool==="bi-range"||tool==="range"||p.kind!=="histogram")) ? tool : "select"}
                        density={p.kind === "density"}
                        showOutliers={p.show_outliers??true}
                        xLabel={axisLabel("x")}
                        yLabel={
                          p.kind === "histogram"
                            ? layers?.config.normalize?(zh?"峰值百分比":"% of peak"):t("plots.eventCount")
                            : axisLabel("y")
                        }
                        onPartition={(kind,point)=>{
                          void commitGate(p.id,()=>bridge.addPartition(p.id,kind,point).then(createdGates)).then(ok=>{
                            if(ok&&!repeated.current)setTool("select");
                          });
                        }}
                        prepareDraw={hosted&&!isActive&&s.id===sample?.id?pointerId=>prepareGate(p.id,pointerId):undefined}
                        onDraw={shape=>draw(shape,p)} onGateDoubleClick={id=>{const gate=s.gates.find(g=>g.id===id);if(gate)create(s.id,gate);}}
                        onRenameGate={(gate,name)=>run(()=>bridge.setGate(gate.id,{name}),"",{plotId:p.id})}
                        labelOffsets={labelOffsets.get(labelScope)}
                        onMoveLabel={(id, offset) => setLabelOffsets(previous => {
                          const offsets = new Map(previous.get(labelScope));
                          offsets.set(id, offset);
                          return new Map(previous).set(labelScope, offsets);
                        })}
                        onTitleContext={hosted?async point=>{
                          if(busy||gatePlot||previewActive)return;
                          if(isActive||await run(()=>bridge.activatePlot(p.id)))setMenu({id:p.id,...point,header:true});
                        }:undefined}
                        onGateContext={hosted?async(id,point)=>{
                          if(busy||gatePlot||previewActive)return;
                          if(isActive||await run(()=>bridge.activatePlot(p.id)))setMenu({id:p.id,...point,gateId:id});
                        }:undefined}
                        onPasteGate={hosted?(id,target)=>{
                          if(busy||gatePlot||previewActive||gateDrop(s,p,id,s.id,target,false)!=="paste")return;
                          const dest=s.plots.find(q=>q.id===target),item=gateForCopy({...p,selected_gate_id:id},s);
                          if(dest&&item&&item.axes===signature(dest,s))void editOn(target,()=>pasteGate(dest,item));
                        }:undefined}
                        onApplyGate={hosted?(id,target)=>applyGate(s,id,target):undefined}
                        gatePreview={canPreviewGates&&s===sample?{
                          move:(id,shape)=>{if(!lock.current)dragPreview.move(id,shape)},
                          cancel:dragPreview.cancel,hint:dragHint
                        }:undefined}
                        onGateMove={(id,shape)=>dragPreview.submit(id,shape,()=>commitGate(p.id,()=>bridge.setGate(id,{shape})))}
                        onSelect={(id,key) =>
                          void run(async()=>{
                            const activated=!isActive?await bridge.activatePlot(p.id):undefined;
                            try {
                              const view=await bridge.selectGate(id,p.id);
                              if(key && hosted && (id || gatePlotShortcut(key) || key.code==="KeyD"))
                                gateShortcut.current={view,plot:p.id,gate:id,key};
                              return view;
                            }
                            catch(error){if(activated)setWorkspace(activated);throw error;}
                          },"","local")
                        }
                        retainSelection={(hosted || isActive) && (keepSampleView || previewActive)}
                        disabled={busy || (!hosted&&!isActive) || previewActive}
                      />
                    </QuickCompensation>}
                  </div>
                  <footer className="plot-tile-footer">
                    <span>
                      {layers?.drawing?layers.drawing.visible.map(({source},i)=>
                        <span key={source.id} title={layers.drawing!.visible[i].title} style={{color:layers.drawing!.visible[i].color}}>
                          {i>0?" · ":""}{formatNumber(source.count,0)} / {formatNumber(source.data.population_total??source.data.total,0)}
                        </span>):data.available===false?t("availability.unavailable"):p.kind==='spectrum'?t('spectrum.fullPopulation',{count:formatNumber(data.population_total??data.total,0)}):p.kind==='contour'?t(hosted?'plots.contourCompact':'plots.contourFull',{count:formatNumber(data.contour?.included??0,0),total:formatNumber(data.contour?.population_total??data.contour?.input_count??((data.contour?.included??0)+(data.contour?.excluded??0)),0)}):p.kind === "histogram"
                        ? t(hosted?"plots.histogramCompact":"plots.histogramFull", {
                            total: formatNumber(data.population_total ?? data.total, 0),
                            count: formatNumber(
                              data.histogram?.included ?? 0,
                              0,
                            ),
                          })
                        : t("plots.sampled", {
                            shown: formatNumber(data.shown, 0),
                            total: formatNumber(
                              data.population_total ?? data.total,
                              0,
                            ),
                          })}
                    </span>
                    {data.bounds_is_preview&&<span>{t("axisRanges.preview")}</span>}
                    <span>{t(`plots.kind.${p.kind}`)}</span>
                  </footer>
                  {hosted&&p.kind!=="spectrum"&&(!layers||layers.drawing)&&<PlotStatistics guides={layers?.config.gates} layers={layers?.drawing?.visible.map(({source,color},i)=>({
                    sample:source.sample,plot:source.plot,selected:source.selected,layer:i+1,color,
                    view:workspace!.plot_views.find(v=>v.id===source.plot.id&&v.sample_id===source.sample.id)
                  }))} state={plotStats} sample={s} plot={p} view={view} draft={previewActive&&!layers ? readout ?? workspace ?? undefined : s===sample&&!specialized ? draft : undefined}
                    disabled={busy||previewActive||!!gatePlot&&!draft||!!mainCompensationPreview}/>}
                  </>}
                </section>)}
                </WorkspaceLayers>
              );
            })}
            {!visible.length && (
              <div className="workspace-empty">
                <ChartNoAxesColumn size={35} />
                <p>{sample && !sample.plots.length
                  ? (zh ? "此样本暂无图" : "No plots in this sample")
                  : !sample&&workspace ? (blanks.length?(zh?"待填入样本":"Pending samples"):(zh?"没有已载入样本":"No samples loaded")) : t(workspace ? "plots.noVisible" : "app.startingEngine")}</p>
                {sample && button("plots.create", () => create())}
                {!sample&&mergeFrom&&workspace&&<>
                  {blanks.length>0&&<div className="empty-sample-slot">
                    <select disabled={busy} value={pendingTarget?.id??""} aria-label={zh?"待填样本":"Pending sample"}
                      onChange={e=>setEmptyTarget(e.target.value)}>
                      {!pendingTarget&&<option value="" disabled>{zh?"选择一个样本":"Select a sample"}</option>}
                      {blanks.map(row=><option key={row.id} value={row.id}>
                        {[row.location && (plateLabels?.get(row.location.plate) ?? row.location.plate),row.location?.well,row.name].filter(Boolean).join(" · ")}
                      </option>)}
                    </select>
                    <button className="button compact" disabled={busy||!pendingTarget}
                      onClick={()=>pendingTarget&&showBlank({kind:"import",id:pendingTarget.id})}>{zh?"填入空样本":"Fill blank sample"}</button>
                  </div>}
                  <button className="button compact" disabled={busy} data-start-import={!blanks.length || undefined}
                    onClick={()=>showImport({kind:"root",id:null,ordinary:true})}><Plus size={14}/>{zh?"导入 FCS…":"Import FCS…"}</button>
                  <button className="button compact" disabled={busy} data-new-control-plan="" onClick={()=>newPlan(null)}>
                    <TableProperties size={14}/>{zh?"新建自动补偿…":"New auto compensation…"}</button>
                  {availablePlans.length>0&&<button className="button compact" disabled={busy}
                    onClick={()=>showPlan(availablePlans.find(p=>p.node_id===pendingTarget?.specimen_id)?.node_id??availablePlans[0].node_id)}>
                    {zh?"自动补偿对照…":"Compensation controls…"}</button>}
                </>}
              </div>
            )}
          </div>
          {!hosted&&editingTools}
          {hosted&&!focusPlot&&<GateDivider zh={zh} expand={expandDock}/>}
          <section id="gate-manager" className="gate-manager" data-gate-preview={dragFrame?.status} aria-busy={busy} data-kind={bottomTab}>
            <header className="dock-heading">
              <button aria-expanded={expandedDock} aria-label={zh?"切换统计面板":"Toggle statistics panel"} onClick={()=>expandDock(!expandedDock)}>{expandedDock?<ChevronDown size={15}/>:<ChevronUp size={15}/>}</button>
              <button
                className={bottomTab === "gates" ? "active" : ""}
                onClick={() => {setBottomTab("gates");expandDock(bottomTab!=="gates"||!expandedDock)}}
              >
                {hosted&&!zh?"Gate Manager":t("plots.gateManager")}
              </button>
              <button
                className={bottomTab === "stats" ? "active" : ""}
                onClick={() => {setBottomTab("stats");expandDock(bottomTab!=="stats"||!expandedDock)}}
              >
                {t("app.statistics")}
              </button>
              {bottomTab==="stats"&&stats.picker}
              {bottomTab === "stats" && hasNcfStats &&
                <select aria-label={zh?"统计方法":"Statistics method"} value={preferNcf ? "ncf" : "standard"}
                  title={zh?"NCF 1.5.6 使用推断的舍入及分位数算法，统计 CSV 保留两套结果。":"NCF 1.5.6 uses inferred rounding and percentile rules. Statistics CSV contains both methods."}
                  onChange={e=>setPreferNcf(e.target.value==="ncf")}>
                  <option value="ncf">NCF 1.5.6</option>
                  <option value="standard">CytoGlint</option>
                </select>}
              <span className="scope-summary" title={[tube?tube.well:locationName(sample,plateLabels),sample?.name,
                scopeText?.count,scopeText?.fraction,scopeText?.total].filter(Boolean).join(" · ")}>
                {hosted&&busy&&<span role="status" className="updating">{zh?"更新中… ":"Updating… "}</span>}
                {dragLabel&&<b className="gate-preview-label">{dragLabel}</b>}
                {hosted&&<b className="scope-sample" title={tube?undefined:locationName(sample,plateLabels)}>{tube?tube.well:currentPosition?.short ?? locationName(sample)} {tube?tubeName:sample?.name}</b>}
                {hosted && bottomTab==="gates" && !displayScope ? null : scopeText ? <>
                  <strong>{scopeText.count}</strong>
                  {scopeText.fraction && <span className="scope-rate">{scopeText.fraction}</span>}
                  {scopeText.total && <span className="scope-total">{scopeText.total}</span>}
                </> : t("plots.statisticsScope",{name:t("app.allEvents")})}
              </span>
              <div className="dock-actions">
                {button(
                  "plots.clearSelection",
                  plotSelection.clear,
                  !sample||(!selected&&!plotSelection.picked?.length),
                )}
                {!hosted&&button(
                  "app.clearAll",
                  () =>
                    void run(
                      bridge.resetCompensation,
                      t("app.compensationReset"),
                    ),
                  sample?.fcs_only_unmixed===true||(!sample?.compensated&&!sample?.compensation_state),
                )}
                {hosted&&<button className="button compact stats-download" disabled={busy||previewActive||!!dragFrame||!sample||!workspace?.statistics.length}
                  title={zh?"当前统计群体 · 全部通道 · 当前分析层":"Statistics population · all current channels"}
                  {...whenIdle(()=>sample&&workspace&&bridge.downloadStatistics(populationCsv(sample,scope,workspace.statistics),sample.id,scope?.id))}>
                  <Download size={13}/>{zh?"统计 CSV":"Statistics CSV"}
                </button>}
                <div ref={exportPanel} className="event-export">
                  {hosted&&<button className="button compact export-trigger" title={zh?"导出事件":"Export events"} aria-expanded={showExports}
                    disabled={busy||previewActive||!sample} onClick={()=>setShowExports(!showExports)}>
                    <Download size={13}/>{zh?"导出事件":"Export events"}<ChevronDown size={12}/>
                  </button>}
                  {(!hosted||showExports)&&<div className="export-options">
                  {hosted&&<><strong>{sample?.name}</strong>
                    <span>{exportAll||!scope?t("app.allEvents"):scope.name || scope.id} · {formatAvailableNumber(exportAll||!scope?sample?.events:scope.count,exportAll?true:scope?.available,0)} {t("app.events")}</span>
                  </>}
                  <select aria-label={t("plots.exportScope")} value={exportAll?"all":"current"} onChange={e=>setExportAll(e.target.value==="all")}><option value="current">{t("plots.currentScope")}</option><option value="all">{t("app.allEvents")}</option></select>
                  <select aria-label={t("availability.exportData")} value={exportRaw?"raw":adjustedExport?"post":"current"}
                    onChange={e=>{setExportRaw(e.target.value==="raw");setPostExport(e.target.value==="post");}}>
                    <option value="current">{gainOption?(zh?"当前通道 · 不含后增益":"Current · no post gain"):t("availability.processedData")}</option>
                    {gainOption&&<option value="post">{zh?"当前通道 · 含后增益 *":"Current · with post gain *"}</option>}
                    <option value="raw">{t("availability.rawData")}</option>
                  </select>
                  {hosted&&sample&&<button className="button compact event-settings" disabled={busy||previewActive}
                     onClick={()=>{setShowExports(false);setEventFiles({ids:[sample.id],gate:!exportAll?scope?.id:undefined,raw:exportRaw,post:!!adjustedExport})}}>
                    <SlidersHorizontal size={13}/>{zh?"导出设置…":"Export settings…"}
                  </button>}
                  {hosted&&workspace&&workspace.samples.length>1&&<button className="button compact" disabled={busy||previewActive}
                     onClick={()=>{setShowExports(false);setEventFiles({ids:workspace.samples.map(s=>s.id),raw:exportRaw})}}>
                    {zh?"批量导出事件…":"Batch export events…"}
                  </button>}
                  {hosted&&exportUnavailable&&<small role="alert">{t(exportUnavailable)}</small>}
                {(["csv", "fcs"] as const).map((format) => (
                  <button
                    key={format}
                    className="button compact"
                    disabled={busy || previewActive || !sample || !!exportUnavailable}
                    title={exportUnavailable?t(exportUnavailable):format==="fcs"?fcsExchangeHint(zh):undefined}
                    onClick={async () => {
                      if(format==="fcs" && !await confirmFcsExchange(zh))return;
                      void run(() => adjustedExport
                        ? bridge.exportPostGain(adjustedExport,format)
                        : bridge.exportEvents(format, !exportAll&&!!scope,exportRaw)).then(ok=>{if(ok)setShowExports(false);});
                    }}
                  >
                    {exportRaw?t("availability.rawFormat",{format:format.toUpperCase()}):format.toUpperCase()}
                  </button>
                ))}
                {hosted&&sample&&!!sample.gates.length&&<>
                  <small>{zh?"Gating-ML 2.0 · 搭配当前层全事件 FCS":"Gating-ML 2.0 · Current-layer FCS, all events"}</small>
                  <button className="button compact" onClick={()=>exportGates()} disabled={busy||previewActive}>{zh?"全部门":"All gates"}</button>
                  {!!gmlTargets.length&&<button className="button compact" data-gml-selected={gmlTargets.length}
                    title={gmlTargets.map(g=>g.name || g.id).join(", ")} onClick={()=>exportGates(gmlTargets)} disabled={busy||previewActive}>
                    {gmlTargets.length===1?gmlTargets[0].name || gmlTargets[0].id:(zh?"所选门":"Selected gates")+" ("+gmlTargets.length+")"}
                    {zh?" 及依赖":" + dependencies"}</button>}
                </>}
                  {hosted&&workspace&&workspace.samples.length>1&&<button className="button compact" disabled={busy||previewActive}
                    onClick={()=>{setShowExports(false);setArchive(gateArchiveScope(workspace,{kind:"root"},blanks))}}>
                    {zh?"批量导出 Gating-ML…":"Batch export Gating-ML…"}
                  </button>}
                  </div>}
                </div>
              </div>
            </header>
            {!hosted&&exportUnavailable&&<p className="alert warning" role="status">{t(exportUnavailable)}</p>}
            {bottomTab === "gates" ? (
              <div className="manager-table-scroll">
                {sample && <GateManager absolute={absolute.get(sample.id)} stats={expandedDock && !focusPlot && !draft ? plotStats : undefined}
                  onRun={run} samples={workspace?.samples??[]} key={sample.id} sample={draftSample!} tube={tube} selected={selected}
                  plotPicked={plotSelection.picked} onPick={plotSelection.pick}
                  hosted={hosted} busy={busy||previewActive||!!dragFrame}
                  styles={gateStyles.styles.get(sample.id)}
                  format={g=>appearance.get(g.owner_plot_id??active?.id??"")}
                  order={gateStyles.orders.get(sample.id)}
                  onOrder={ids=>gateStyles.order(sample.id,ids)}
                  onStyle={(ids,patch)=>gateStyles.patch(sample.id,ids,patch)}
                  onEditStyle={gateStyles.edit}
                  onPlotFormat={hosted?id=>appearance.edit(id,"gateLabel"):undefined}
                  onSelect={g=>chooseGate(sample,g)}
                  onCreate={(g,k)=>create(sample.id,g,k)} onApplyMany={hosted?chooseTargets:undefined} gateBatch={hosted?gateBatch:undefined}
                  onRename={(g,name)=>{
                    if(isLogicalGate(g))openLogicalEditor(sample,g);
                    else renameGate(g,name);
                  }}
                  onDelete={confirmGateDelete}
                  onApply={(id,target)=>applyGate(sample,id,target)}
                  onCopy={(g,p)=>{
                    const item=gateForCopy({...p,selected_gate_id:g.id},sample);
                    if(item){copyGate(item);setToast(item.partition ? (zh?"已复制整组门":"Gate group copied") : (zh?"门已复制":"Gate copied"))}
                  }}
                  onExport={hosted ? g=>chooseGate(sample,g,true) : undefined}
                  onGatingML={exportGates}
                />}
              </div>
            ) : (
              <PopulationGrid layout={stats} sample={draftSample} scope={scope?.id} useNcf={useNcfStats}
                statistics={draft?.statistics??workspace?.statistics??[]} notify={setToast}
                disabled={busy||previewActive||!!dragFrame||!!gatePlot||!!mainCompensationPreview||
                  !!loading||!!transfer||!!reportEdit||(hosted&&(!expandedDock||focusPlot))} />
            )}
          </section>
        </main>
        {hosted&&workspace&&<PanelDivider side="right" zh={zh}/>}
        {workspace && (
          <ExperimentTree studio={hosted} plateInfo={plateIndex?.byKey} previewGates={previewGates}
            raw={inventory && capacity ? {inventory, capacity, disabled:rawDisabled,loadRemaining,open:dest=>openTubeInWorkspace(inventory.file,dest)} : undefined}
            sampleBundles={canMerge&&!reportEdit&&!previewActive?sampleBundles:undefined}
            onReplaceAnalysis={canDropSample&&!pendingReportReturn&&!mainCompensationPreview?replaceAnalysis:undefined}
            workLayout={canMerge ? layout : undefined} onControlPlan={canMerge&&!reportEdit?newPlan:undefined}
            onReviewPlan={canMerge&&!reportEdit?showPlan:undefined}
            controlPlanIds={availablePlans.map(p=>p.node_id)} plateControl={plateControl} scopeTools={hosted&&!ncf&&!reportEdit?scopeLibrary.tools:undefined} reportTools={hosted&&!ncf&&!reportEdit?reportLibrary.tools:undefined}
            compensationTree={mergeFrom?{session:viewSession.current,
            canCopy:id=>canCopyMatrix(workspace.samples.find(s=>s.id===id)),
            copy:async id=>matrixClip(workspace.samples.find(s=>s.id===id)),open:showTransfer,recover:showAutoRecovery}:undefined}
            specimenTemplates={mergeFrom?{session:viewSession.current,open:showSpecimen,copy:copySpecimen,
            canCopy:id=>{
              const node=workspace.experiment_hierarchy?.nodes.find(n=>n.id===id);
              if(!node||node.kind!=="specimen"||node.control||!node.sample_ids.length)return false;
              return node.sample_ids.every(i=>{
                const s=workspace.samples.find(sample=>sample.id===i);
                return !!s&&!s.ordinary_source&&!s.compensation_source_id&&templateEligible(s);
              });
            }}:undefined} blank={canMerge?{copyExperiment,
                exportExperiment:copyExperiment&&workspace ? scope=>showCopy({kind:"current",scope,workspace,rows:blanks,layout,plateIdentities}) : undefined,
                fromTemplate:!review&&!reportEdit ? ()=>templateInput.current?.click() : undefined,
                removeBranches:reportEdit?undefined:openBranchRemoval,remove:reportEdit?undefined:openRemoval,advance:advanceSample,rows:blanks,layout,setPositions:(next,work)=>{validateBlanks(next,work);replaceBlanks(next);if(work)replaceLayout(work);},session:viewSession.current,open:showBlank}:undefined}
            plans={canMerge?{rows:plannedWells,other:unplaced,controlChannels:plannedControlChannels,
              removeSelection:reportEdit?undefined:openWellRemoval,
              undoRemoval:!reportEdit && (reservationDirection(false) ||
                (!fitEdits.undo && removalHistory?.action==="sample" && removalDirection(false))) ? ()=>historyCommand(false) : undefined,
              identities:reportEdit||!plateIndex?undefined:{records:plateIdentities,save:savePlateIdentities,create:createExperimentPlate},
              pendingId:sample?undefined:pendingTarget?.id,selectPending:sample?undefined:setEmptyTarget,
              validate:rows=>validateBlanks(mergeWorkList(blanks,[...rows,...unplaced])),
              replace:(rows,filled,next)=>replacePlanned(mergeWorkList(blanks,[...rows,...(filled&&next?afterFilling(unplaced,filled,next):unplaced)]),filled,next)
            }:undefined} templateSession={viewSession.current} mergedIds={mergedIds} onMerge={mergeFrom} onMergeInfo={canMerge&&!previewActive?ids=>showDetails({ids,merge:true}):undefined}
              onBatchQc={hosted&&!previewActive&&!ncf&&!gatePlot?openBatchQc:undefined}
              onImages={hosted&&!previewActive?setImageFiles:undefined} onBatchReport={hosted&&!previewActive?setBatchReport:undefined} onEventFiles={hosted&&!previewActive?setEventFiles:undefined}
              onApplyAliases={hosted&&!previewActive?commitAliases:undefined}
              onInfo={hosted?(ids,tab)=>{
                if (tab==="aliases") showAliases({id:ids[0]});
                else if (tab==="device"||tab==="status") viewInstrument({page:tab,pinned:ids[0]});
                else showDetails({ids,tab});
              }:undefined}
              onKeywords={hosted&&!previewActive?editKeywords:undefined}
              onAbsolute={hosted&&!previewActive?id=>absolute.edit(id):undefined}
              onImport={hosted&&!ncf&&!experimentSession?showImport:undefined}
              onAutoSetup={hosted&&!previewActive&&!ncf?async id=>{if(id===workspace.active_id||await run(()=>bridge.selectSample(id)))openModal("auto-compensation")}:undefined}
              onDeletePlots={hosted && !previewActive && !reportEdit && !pendingReportReturn && !mainCompensationPreview
                ? target => void run(async () => {
                    const plan = await bridge.samplePlotsImpact(target.id);
                    if (plan.sample_id !== target.id) throw Error(zh ? "样本已改变，请重新打开菜单" : "Sample changed. Reopen the menu.");
                    setSampleDeletion(plan);
                  })
                : undefined}
              onBatchGates={hosted&&!previewActive?setArchive:undefined} onDeletePlot={hosted&&!previewActive&&!mainCompensationPreview?p=>deleteSinglePlot(p,true):undefined} onTemplate={hosted?openTemplate:undefined}
            views={hosted&&sample&&<BatchTree fitRecords={fits.records} onReports={()=>setBatchReport({level:"sample",ids:[]})} workspace={tableWorkspace!} snapshot={batchSnapshot} scope={viewScope} session={viewSession.current} zh={zh} disabled={busy||previewActive} show={openBatch} editing={!!batch&&!dockedHeat}/>}
            fits={fits.records} onFit={id=>fits.select(id)} fitView={fitViews.get}
            fitLabel={(owner,id)=>{const v=fitViews.get(owner,id);return v?fitLabel(v.record.input,zh):undefined}}
            onRenameSample={names.editSample}
            source={ncf&&tube&&sample ? (analysis,onActiveMenu,views) => <NcfNavigator views={views} studio={hosted} sample={sample} onActiveMenu={onActiveMenu} plateControl={plateControl}
              info={hosted?()=>showDetails({ids:[sample.id]}):undefined}
              keywords={hosted&&!previewActive?()=>editKeywords([sample.id]):undefined}
              sampleName={names.nameFor} rename={names.editTube}
              tube={tube} busy={busy||previewActive||!!gatePlot} linked={!!localNcf}
              groupDrop={!reportEdit&&!transfer&&!wellDrop?dropOnGroup:undefined}
              open={t=>moveWell(t)} link={()=>pickNcf()}>{analysis}</NcfNavigator> : undefined}
            additions={hosted&&!ncf&&sourceFile&&sourceFile.id!==experimentSession?.file.id&&<SampleBrowser key={sourceFile.id}
              file={sourceFile} loaded={loaded} add={openTubeInWorkspace} busy={busy||previewActive}/>}
            onNativeReferences={target=>{const specimen=acceptedWorkspace?.spectral_specimens?.find(item=>item.id===target.specimen_id);if(!specimen||busy)return;cancelPreview();setMainCompensationPreview(null);setError('');setNativeControlSource({sampleId:target.sample_id,specimenId:specimen.id});setModal('native-control-sources');}}
            onNativeAddToLibrary={target=>{if(!acceptedWorkspace||busy||!nativeLibraryEntryAllowed(acceptedWorkspace,target))return;cancelPreview();setMainCompensationPreview(null);setError('');setNativeAddTarget({...target});setModal('native-add-library');}}
            onNativeControlSources={sampleId=>{const sample=acceptedWorkspace?.samples.find(item=>item.id===sampleId),specimen=acceptedWorkspace?.spectral_specimens?.find(item=>item.id===sample?.spectral_control?.specimen_id);if(!sample||!specimen||!nativeControlSourceEligible(specimen.config,sample))return;cancelPreview();setMainCompensationPreview(null);setError('');setNativeControlSource({sampleId,specimenId:specimen.id});setModal('native-control-sources');}}
            workspace={workspace}
            busy={busy||previewActive}
            error={error}
            onRun={runTemplate}
            onModel={(target,kind,tab)=>{void run(()=>bridge.selectSample(target.id)).then(ok=>{
              if(!ok)return;
              setInverseSample(kind==="compensation"&&tab==="inverse"?target.id:undefined);
              setMainSpecimenOwner(undefined);setMainCompensationPreview(null);setModal(kind);
            });}}
            onSample={(id) => {
              if(hosted && window.innerWidth<1000)toggleTree(true);
              if(hosted){showAll(false);toggleFocus(false);zoom(false);}
              switchSample(id);
            }}
            onPlot={async (p, owner) => {
              if (hosted && window.innerWidth < 1000) toggleTree(true);
              activate(p.id);
              const pending = activation.current;
              if (pending) {
                // Opening a plot is explicit navigation, like the maximized
                // plot strip. A normal sample change still restores the grid.
                const keepZoom = zoomed && owner && owner !== sample?.id;
                if (keepZoom) windowJump.current = p.id;
                if (!await pending.done || pending.id !== p.id) {
                  if (keepZoom && windowJump.current === p.id) windowJump.current = undefined;
                  return false;
                }
              } else if (workspace.active_plot_id !== p.id) return false;
              // Keep the requested plot beside existing windows. Never turn a
              // single tree activation into a request for its whole sample.
              if (hosted && owner) setWindows(current => updateWindows(current, sample?.id,
                { type: "owner", id: owner, plot: p.id }));
              return true;
            }}
            gateTools={hosted&&!previewActive&&!reportEdit?{
              styles:gateStyles.styles,patch:gateStyles.patch,orders:gateStyles.orders,order:gateStyles.order,
              format:appearance.get,editFormat:id=>appearance.edit(id,"gateLabel"),copy:copyGate,clipboard,
              paste:(plot,item)=>{if(!lock.current)void editOn(plot.id,()=>pasteGate(plot,item))}
            }:undefined}
            onGateAction={hosted&&sample?(gate,action)=>{
              if(lock.current||previewActive||!sample.gates.some(g=>g.id===gate.id))return;
              if(action==="apply")chooseTargets(gate);
              else if(action==="format")gateStyles.edit(gate);
              else if(action==="events")chooseGate(sample,gate,true);
              else if(gate.can_delete!==false)confirmGateDelete(gate);
            }:undefined}
            onReveal={action=>{
              if(hosted)setWindows(current=>updateWindows(current,sample?.id,action));
              if(action.type==="close")return;
              const plotId=action.plot;
              toggleFocus(false);zoom(false);
              if(hosted&&window.innerWidth<1000)toggleTree(true);
              if(plotId)requestAnimationFrame(()=>{
                const tile=Array.from(gridRef.current?.querySelectorAll<HTMLElement>(".plot-tile")??[]).find(n=>n.dataset.plotId===plotId);
                tile?.scrollIntoView({block:"nearest",inline:"nearest"});
              });
            }}
            onCreate={create}
            onReport={openReport}
            onGate={chooseGate}
            onFromGate={(s, g) => create(s.id, g)}
            onLogicalGate={openLogicalEditor}
            onSpecimen={id=>openModal('spectral-specimen',id)}
            onOrdinarySetup={openOrdinarySetup} onAggregate={openAggregate}
            onOrdinaryDonor={openOrdinaryDonor}
            onOrdinarySpecimen={(node_id,source_id)=>{cancelPreview();setError('');setMainCompensationPreview(null);setMainSpecimenOwner({node_id,source_id});setModal('compensation');}}
          />
        )}
      </div>
      </StudioLayoutReset.Provider>
      <footer className="workbench-status" hidden={hosted&&!showStatus&&!currentImmune&&!(canMerge&&acceptedWorkspace&&receipt)&&!(!ncf&&ncfCount&&!restoredWell&&!activeRecord)}>
        {currentImmune&&!reportEdit&&<button className="ib-resume" disabled={busy||previewActive||!!gatePlot||!!modal||!!transfer} onClick={()=>showImmune(true)}>
          {zh?"返回免疫复核":"Immune review"}</button>}
        <span>
          <span className="ready-dot" />
          {busy ? t("app.processing") : t("app.ready")}
        </span>
        {canMerge && acceptedWorkspace && receipt && <InheritanceSummary
          key={receipt.size} workspace={acceptedWorkspace} receipt={receipt} run={run}
          busy={busy || previewActive || !!modal} />}
        {!ncf&&origins.length>0&&<span title={origins.map(s=>s.path+' · '+s.sample).join('\n')}>{ncfCount?(restoredWell?(zh?'NCF 已保存分析':'NCF saved analysis'):(zh?'含 NCF 解码数据 · 未恢复原补偿':'NCF decoded · saved matrix not restored')):(zh?'实验库样本':'Library samples')} × {ncfCount||origins.length}</span>}
        <span title={t("plots.previewBudget")}>
          {display.hints?t("plots.previewBudget"):zh?"预览绘图 · 全量统计":"Preview · Full statistics"} ·{" "}
          {zh?"引擎":"Engine"} {formatNumber(workspace?.elapsed_ms ?? 0, 1)} ms
        </span>
        {hosted&&<PlotSize scale={tileScale} resize={sizeTiles} disabled={zoomed||focusPlot}/>}
        <span>CytoGlint {packageInfo.version} · {review?(zh?"隔离预览":"Review"):hosted?"Web":t("app.local")}</span>
      </footer>
      </div>
      {appearance.editor}
      {gateStyles.target&&sample&&<GateStyleDialog gate={gateStyles.target} sample={sample}
        format={appearance.get(gateStyles.target.owner_plot_id??active?.id??"")}
        style={gateStyles.styles.get(sample.id)?.get(gateStyles.target.id)}
        save={style=>gateStyles.save(sample.id,gateStyles.target!.id,style)}
        rename={name=>renameGate(gateStyles.target!, name)}
        close={()=>gateStyles.edit(undefined)}/>}
      {menu?.spectrum&&sample&&active?.id===menu.id&&spectrum&&
        <ImageMenu label={zh?"光谱图":"Spectrum plot"} point={menu.spectrum} close={()=>setMenu(undefined)}>
          {spectrum.emission&&menu.spectrum.detector!=null&&(() => {
            const emission=spectrum.emission, detector=spectrum.detectors[menu.spectrum!.detector!];
            return detector && <>
              <ImageChoice label={t("spectrum.useEmission",{detector})}
                disabled={busy||emission.detector===detector}
                action={()=>{setMenu(undefined);void run(()=>bridge.setControlEmission(sample.id,emission.group_id,detector));}}/>
              <hr/>
            </>;
          })()}
          <SpectrumPlotType label={zh?"图形类型":"Plot type"}
            disabled={busy||!!active.allowed_kinds&&!active.allowed_kinds.some(k=>k!=="spectrum")}>
            {(["scatter","density","histogram","contour"] as const).map(kind=>
              <ImageChoice key={kind} label={t(`plots.kind.${kind}`)}
                disabled={busy||!!active.allowed_kinds&&!active.allowed_kinds.includes(kind)}
                action={()=>{setMenu(undefined);changeKind(kind);}}/>
            )}
          </SpectrumPlotType>
          <ImageChoice label={zh?"图形格式…":"Plot format…"}  disabled={busy}
            action={()=>{setMenu(undefined);appearance.edit(active.id);}}/>
          <ImageChoice label={zh?"显示网格":"Grid"} checked={appearance.get(active.id).grid} disabled={busy}
            action={()=>{setMenu(undefined);appearance.change(active.id,{grid:!appearance.get(active.id).grid});}}/>
          <ImageChoice label={zh?"伪彩":"Pseudocolor"} checked={appearance.get(active.id).gradient!=="gray"} disabled={busy}
            action={()=>{setMenu(undefined);appearance.togglePseudocolor(active.id);}}/>
          <ImageChoice label={t("spectrum.settings")} disabled={busy}
            action={()=>{setMenu(undefined);setSpectrumEditor({sampleId:sample.id,plotId:active.id});}}/>
          <hr/>
          {(["copy","save"] as const).map(group=>
            <PlotOutputItems key={group} group={group} caption imageOnly zh={zh} image={imageReady} stats={false}
              share={mode=>{setMenu(undefined);sharePlot(mode);}}/>
          )}
          <ImageChoice label={zh?"另存为图像…":"Save as image…"} disabled={!imageReady}
            action={()=>{setMenu(undefined);reportImages([{sampleId:sample.id,plotId:active.id}]);}}/>
        </ImageMenu>}
      {menu&&!menu.spectrum&&sample&&plotDisplay&&active?.id===menu.id&&<PlotMenu point={menu} sample={sample} plot={active} close={()=>setMenu(undefined)}
        newLogic={()=>openLogicalEditor(sample)} logicDisabled={busy||!!previewActive||!!gatePlot}
        onCreate={(g,k)=>create(sample.id,g,k)} onApplyMany={chooseTargets}
        onRenameGate={renameGate} onDeleteGate={confirmGateDelete}
        showTable={plotStats.isOpen(sample,active,!!activeLayers)} toggleTable={()=>plotStats.toggle(sample,active,!!activeLayers)}
        exportTemplate={()=>openTemplate({source:sample.id,plot:active.id})}
        kind={changeKind} tool={(k,sticky)=>{pin(sticky?k:null);exitViewTool();setTool(k)}} compensate={()=>openModal("compensation")}
        smart={hosted?kind=>openModal(kind):undefined}
        display={plotDisplay}
        exportImage={()=>reportImages([{sampleId:sample.id,plotId:active.id}])}
        quick={quickEnabled} canToggleQuick={toggleBarsAvailable} barsHint={barsHint} toggle={toggleQuick}
        range={rangeAction} viewTool={viewTool} fitControls={fitCommands(true)} onFit={kind=>beginFit(kind,"convert")} postGain={()=>openModal("post-gain")} gates={exportGates} share={sharePlot} overlay={()=>showOverlay()} allowStats={statsReady} allowChannels={channelsReady}
        allowImage={imageReady}
        gateStyles={gateStyles.styles.get(sample.id)} gateFormat={g=>appearance.get(g.owner_plot_id??active.id)}
        picked={plotSelection.picked} plotGateIds={plotSelection.ids} reviewSelection={plotSelection.remove}
        priority={gateStyles.orders.get(sample.id)} onPriority={ids=>gateStyles.order(sample.id,ids)}
        patchGateStyle={(ids,patch)=>gateStyles.patch(sample.id,ids,patch)}
        styleGate={gateStyles.edit} format={()=>appearance.edit(active.id)} properties={()=>{toggleFocus(false);showInspector(true)}} copy={copyGate} clipboard={clipboard} run={run} zoomed={zoomed} zoom={toggleZoom}/>}
      {fits.selected!==null&&fitWorkspace&&sample&&<FitManager store={fits} samples={fitWorkspace.samples} zh={zh} well={!!ncf}
        edit={editFit} create={analyze} table={mode=>{fits.select(null);showBatch(mode)}}/>}
      {absolute.selected&&workspace&&<AbsoluteSettings store={absolute} workspace={workspace} plotStats={plotStats} changeOptions={patchOptions} zh={zh}/>}
      {sampleDeletion && workspace && <DeleteSamplePlots
        plan={sampleDeletion} workspace={workspace} busy={busy}
        error={error ? diagnostic(error) : ""}
        reports={reportLibrary.archive} scope={scopeLibrary.archive}
        overlay={appliedLayers.size ? (s,p)=>appliedLayers.get(layerId(projectionKey(s,p))) : undefined}
        close={()=>{ setSampleDeletion(null); setError(""); }}
        confirm={()=>void run(()=>bridge.deleteSamplePlots(sampleDeletion)).then(ok=>{
          if(!ok)return;
          if(sampleDeletion.sample_id===sample?.id){
            zoom(false);
            toggleFocus(false);
            showInspector(false);
            setTool("select");
            pin(null);
            exitViewTool();
          }
          setSampleDeletion(null);
        })}
      />}
      {template&&workspace&&<AnalysisTemplates action={template} samples={workspace.samples} hierarchy={workspace.experiment_hierarchy} busy={busy} error={error} zh={zh} run={runTemplate} close={()=>openTemplate(undefined)}/>}
      {multiGate&&sample&&<ApplyGateDialog sample={sample} gate={multiGate} batch={gateBatch(multiGate)} busy={busy||previewActive} onClose={()=>setApplyMany(undefined)}
        onApply={ids=>run(()=>bridge.setPlotPopulations(sample.id,ids,multiGate.id))}/>}
      {batch&&fieldWorkspace&&fieldSample&&<BatchAnalysis commands={batchCommands} onDock={setDockedHeat} onMerge={mergeFrom} absolute={absolute} fitRecords={fits.records} fitViews={fitViews.index} initialFit={batch==="cycle"||batch==="proliferation"?batch:undefined} onShowFits={openFits} scope={viewScope} session={viewSession.current} initialView={typeof batch==="object"?batch:undefined} allowMerge={canMerge&&!previewActive} workspace={fieldWorkspace} snapshot={batchSnapshot} initialTab={typeof batch==="object"?batch.type:batch==="heat"?"heat":"table"} samples={fieldWorkspace.samples} source={fieldSample} run={runTemplate} close={()=>showBatch(false)} busy={busy} error={error}/>}
      {batchQc&&batchQc.base===acceptedWorkspace&&<QcBatch samples={batchQc.samples} plate={batchQc.plate} historySize={qcReports.rows.length}
        close={()=>setBatchQc(undefined)} save={entries=>{
          prepareQcHistory([...qcReports.rows,...entries])();
          setBatchQc(undefined);
          qcReports.show(true);
        }}/>}
      {qcReports.open&&fitWorkspace&&<QcReports history={qcReports} workspace={fitWorkspace}
        replace={rows=>prepareQcHistory(rows)()} onView={viewQcSample} close={()=>qcReports.show(false)}/>}
      {modal==="populations"&&sample&&workspace&&<PopulationReview key={sample.id} sample={sample} samples={workspace.samples}
        acquisition={ncf&&tube?{file:ncf.name,sha:ncf.sha,sd:tube.id,well:tube.well,name:tubeName??tube.name}:undefined}
        startBatch={immuneTargets.length>1?input=>launchImmune(immuneSettings(sample,input),
          immuneTargets.filter(t=>!tube||t.group===tube.group).map(t=>t.id)):undefined}
        parent={scope?.id} busy={busy} error={error} close={()=>setModal(null)} run={run}/>}
      {(modal==="smart-qc"||modal==="smart-comp")&&sample&&<SmartAnalysis reviewStyle={{format:appearance.base, copyBorder:display.copyBorder}}
        onHistory={()=>qcReports.show(true)} records={qcReports.rows} initialQc={qcInput} initialTarget={compTarget}
        prepareRecord={entry=>prepareQcHistory([...qcReports.rows,entry])}
        onMatrix={()=>openModal("compensation")} onAutoCompensation={()=>openModal("auto-compensation")} key={JSON.stringify([modal,sample.id,qcInput])} kind={modal==="smart-qc"?"qc":"comp"} sample={sample} busy={busy} onClose={()=>setModal(null)} onRun={run}/>}
      {modal==="threshold-preview"&&sample&&active&&thresholdView&&<ThresholdPreview
        sample={sample} plot={active} view={thresholdView} format={appearance.get(active.id)}
        zh={zh} close={()=>setModal(null)}/>}
      {modal==="post-gain"&&sample&&<PostGain sample={sample} format={active?appearance.get(active.id):appearance.base} bounds={workspace?.plot?.raw_bounds}
        apply={async gains=>{
          let message="";
          if(await run(async()=>{
            try {return await bridge.setPostGain(sample,gains);}
            catch(e) {message=e instanceof Error?e.message:String(e);throw e;}
          }))setModal(null);
          else throw new Error(message||(zh?"请稍后重试":"Please try again"));
        }}
        onClose={()=>setModal(null)}/>}
      {modal === "advanced" && analysisWorkspace && sample && (
        <AdvancedAnalysis copyBorder={display.copyBorder}
          format={fitTarget?.plot && fitTarget.mode !== "create" ? appearance.get(fitTarget.plot) : appearance.base}
          key={`${sample.id}:${active?.id}:${scope?.id ?? ""}:${sample.compensated}`}
          initialKind={analysisKind} workspace={analysisWorkspace} initialInput={fitTarget?.initial??fits.initial} onFit={fits.record} onShowFits={openFits}
          placement={fitTarget&&{mode:fitTarget.mode,display:fitTarget.display,busy,error:error||undefined,
            existing:fitTarget.mode==="update"&&active?.id===fitTarget.plot&&sample.id===fitTarget.sample?activeFit?.record:undefined,
            commit:(row,display,keepOpen)=>placeFit(row,display,fitTarget.mode,keepOpen)}}
          onClose={() => {if(!lock.current)setModal(null)}}
        />
      )}
      {(modal==='bivariate'||modal==='bivariate-plots')&&workspace&&sample&&<BiVariateCompensation
        session={viewSession.current} origins={viewScope} snapshot={batchSnapshot} revision={fileOrigins.current.get(viewSession.current)?.digest}
        options={analysisPrefs} patchOptions={patchOptions} format={appearance.base} copyBorder={display.copyBorder} plotsOnly={modal==='bivariate-plots'} workspace={workspace} busy={busy} backendError={error} onClose={()=>setModal(null)} onApply={input=>run(()=>bridge.applyBiVariateDraft(input),t('app.compensationApplied'))} onCreate={input=>run(()=>bridge.createBiVariatePlots(input),t(modal==='bivariate-plots'?'bivariate.plotsCreated':'bivariate.created'))}/>}
      {modal === "compensation" && acceptedWorkspace && acceptedSample && (
        <Compensation
          key={mainSpecimenOwner?`specimen:${mainSpecimenOwner.node_id}:${mainSpecimenOwner.source_id}`:`sample:${acceptedSample.id}`}
          specimenOwner={mainSpecimenOwner}
          initialTab={!mainSpecimenOwner&&inverseSample===acceptedSample.id?"inverse":"spillover"}
          initialCell={!mainSpecimenOwner ? quickCell : undefined}
          onApplyResidualEdit={async input=>{const ok=await run(()=>bridge.applyResidualEdit(input),t("app.compensationApplied"));if(ok)setModal(null);return ok;}}
          onPreviewSpectralDraft={bridge.previewSpectralDraft}
          onApplySpectralDraft={async input=>{const ok=await run(()=>bridge.applySpectralDraft(input),t("app.compensationApplied"));if(ok)setModal(null);return ok;}}
          workspace={acceptedWorkspace}
          busy={busy}
          backendError={error}
          onClose={() => {setMainCompensationPreview(null);setModal(null);}}
          onPreviewWorkspace={setMainCompensationPreview}
          onApplyMainDraft={async input=>{const ok=await run(()=>bridge.applyMainCompensationDraft(input),t('app.compensationApplied'));if(ok){setMainCompensationPreview(null);setModal(null);}return ok;}}
          onResetResidual={async () => {
            if (await run(bridge.resetResidual, t("app.residualCleared")))
              setModal(null);
          }}
          onApply={async (input) => {
            const ok=await run(
                () => bridge.applyCompensation(input),
                t("app.compensationApplied"),
              );
            if(ok)setModal(null);
            return ok;
          }}
        />
      )}
      {(modal === 'auto-compensation' || modal === 'auto-preview' || modal === 'auto-match') && workspace && sample && <AutoCompensation
        onNewSpecimen={mergeFrom&&!reportEdit?()=>{setModal(null);startControls(undefined);newPlan(null);}:undefined}
        initialPlan={startAuto}
        onPreviewAutoGates={canMerge?async input=>{
          if(lock.current)throw Error("Busy");
          setError("");lock.current=true;setBusy(true);
          try{return await bridge.previewAutoGates(input);}finally{lock.current=false;setBusy(false);}
        }:undefined}
        onApplyAutoGates={canMerge?async(input,base)=>{
          let result:import("./auto-compensation-types").AutoGatePreview|null=null;
          const ok=await run(async()=>{const next=await bridge.applyAutoGates(input,base);result=next.auto_gates;return next;});
          return ok?result:null;
        }:undefined}
        matchLoaded={modal==='auto-match'} previewSaved={modal==='auto-preview'} allowLinkPreview={canMerge} onImportFiles={ncf||'__TAURI_INTERNALS__' in window?undefined:run} workspace={workspace} busy={busy} backendError={error} onClose={()=>{startControls(undefined);setModal(null);}} onCalculate={async(input,group)=>{setError('');lock.current=true;setBusy(true);try{return await (group?bridge.previewAutoGroup(input):bridge.calculateAutoCompensation(input));}finally{lock.current=false;setBusy(false);}}} onApply={async(input,scope,groupBase)=>{
        if(groupBase)return run(()=>bridge.applyAutoGroup(input,groupBase),t("app.compensationApplied"));
        let next:Workspace|undefined;
        const ok=await run(async()=>next=await bridge.applyAutoCompensation(input),t("app.compensationApplied"));
        if(ok&&scope&&next){
          const actual=afterAutoLink(next,input.target_sample_id);
          if(actual && actual.kind===scope.kind && actual.source===scope.source && JSON.stringify(actual.ids)===JSON.stringify(scope.ids))showTransfer(actual);
          else setToast(zh?"来源补偿已应用。范围有变，请在树中重新预览链接。":"Source applied. Scope changed. Review links in the tree.");
        }
        return ok;
      }} onRefresh={id=>run(()=>bridge.refreshAutoCompensation(id))} onResume={(id,parameters)=>run(()=>bridge.resumeAutoCompensation(id,parameters))} onClearSetup={id=>run(()=>bridge.clearAutoCompensationSetup(id))} onProposeGates={async input=>{setError('');lock.current=true;setBusy(true);try{return await bridge.proposeControlGates(input);}finally{lock.current=false;setBusy(false);}}} onApplyGates={async input=>{let generated:import('./control-gate-types').GeneratedControlGates|null=null;const targetId=workspace.active_id;const applied=await run(async()=>{const next=await bridge.applyControlGates(input);generated=next.generated_control_gates;return targetId&&next.active_id!==targetId?bridge.selectSample(targetId):next;});return applied?generated:null;}}/>}
      {modal==='native-add-library'&&acceptedWorkspace&&nativeAddTarget&&<NativeAddToLibrary key={`${nativeAddTarget.specimen_id??''}:${nativeAddTarget.sample_id??''}`} target={nativeAddTarget} onClose={()=>setModal(null)} onSaved={()=>setNotice(nativeLibraryEntryText(locale).saved)}/>}
      {modal==='user-library'&&workspace&&<UserLibrary workspace={workspace} onClose={()=>setModal(null)} onRun={run}/>}
      {modal==='spectral-library'&&workspace&&<SpectralLibrary workspace={workspace} busy={busy} error={error} onClose={()=>setModal(null)} onRun={run}/>}
      {modal==='ordinary-aggregate'&&acceptedWorkspace&&aggregateSpecimenId&&<OrdinaryAggregate initialTab={aggregateTab} key={aggregateSpecimenId} workspace={acceptedWorkspace} specimenId={aggregateSpecimenId} busy={busy} backendError={error} onClose={()=>setModal(null)} onApply={request=>run(()=>bridge.applyOrdinaryAggregateDraft(request))} onPreview={setMainCompensationPreview}/>}
      {modal==='ordinary-specimen'&&acceptedWorkspace&&ordinaryEditor&&<OrdinarySpecimen key={ordinaryEditor.node_id} workspace={acceptedWorkspace} node_id={ordinaryEditor.node_id} opened={ordinaryEditor.opened} busy={busy} backendError={error} onClose={()=>setModal(null)} onPreview={bridge.previewOrdinarySpecimen} onApply={input=>run(()=>bridge.configureOrdinarySpecimen(input))} onRefresh={id=>mutateOrdinarySetup(()=>bridge.refreshOrdinarySpecimen(id))} onResume={(id,sampleId)=>mutateOrdinarySetup(()=>bridge.resumeOrdinaryControl(id,sampleId))} onPublish={(id,enabled)=>mutateOrdinarySetup(()=>bridge.publishOrdinarySpecimen(id,enabled))} onClear={id=>run(()=>bridge.clearOrdinarySpecimen(id))} onPreviewNegativeRemoval={bridge.previewOrdinaryNegativeRemoval} onRemoveNegative={request=>run(()=>bridge.removeOrdinaryNegative(request))} onPreviewRemoval={bridge.previewOrdinaryControlRemoval} onRemove={request=>run(()=>bridge.removeOrdinaryControl(request))} onEditDonor={openOrdinaryDonor} onEditAggregate={openAggregate}/>}
      {modal==='native-control-sources'&&acceptedWorkspace&&nativeControlSource&&(()=>{const specimen=acceptedWorkspace.spectral_specimens?.find(item=>item.id===nativeControlSource.specimenId);return specimen?<NativeSourceDialog key={`${nativeControlSource.specimenId}:${nativeControlSource.sampleId??'specimen'}`} id={specimen.id} config={specimen.config} scope={nativeControlSource.sampleId?{kind:'control',sample_id:nativeControlSource.sampleId}:{kind:'specimen'}} workspace={acceptedWorkspace} busy={busy} externalError={error} onClose={()=>setModal(null)} onPreview={bridge.previewNativeSourceDialog} onApply={input=>run(()=>bridge.applyNativeSourceDialog(input))}/>:null;})()}
      {modal==='spectral-specimen'&&workspace&&<SpectralSpecimen key={initialSpecimenId??'active'} initialSpecimenId={initialSpecimenId} workspace={workspace} busy={busy} error={error} onClose={()=>setModal(null)} onConfigure={input=>run(()=>bridge.configureSpectralSpecimen(input))} onRefresh={id=>run(()=>bridge.refreshSpectralSpecimen(id))} onRemove={id=>run(()=>bridge.removeSpectralSpecimen(id))} onLibraryAction={async action=>{let view:Workspace|null=null;const ok=await run(async()=>{view=await action();return view;});return ok?view:null;}}/>}
      {modal === "spectral" && sample && workspace && (
        <SpectralSettings
          sample={sample}
          workspace={workspace}
          referenceActions={{onProposeGates:async input=>{setError('');lock.current=true;setBusy(true);try{return await bridge.proposeControlGates(input);}finally{lock.current=false;setBusy(false);}},onApplyGates:async input=>{let generated:import('./control-gate-types').GeneratedControlGates|null=null;const targetId=workspace.active_id;const applied=await run(async()=>{const next=await bridge.applyControlGates(input);generated=next.generated_control_gates;return targetId&&next.active_id!==targetId?bridge.selectSample(targetId):next;});return applied?generated:null;},onCalculate:async input=>{setError('');lock.current=true;setBusy(true);try{return await bridge.calculateReferenceSpectra(input);}finally{lock.current=false;setBusy(false);}},onApply:input=>run(()=>bridge.applyReferenceSpectra(input),t('app.referenceApplied')),onRefresh:id=>run(()=>bridge.refreshReferenceSpectra(id)),onAutoUpdate:(id,enabled)=>run(()=>bridge.setReferenceAutoUpdate(id,enabled)),onClear:id=>run(()=>bridge.clearReferenceSpectra(id))}}
          busy={busy}
          error={error}
          onClose={() => setModal(null)}
          onApply={async (input) => {
            if (
              await run(
                () => bridge.applyCompensation(input),
                t("app.referenceApplied"),
              )
            )
              setModal(null);
          }}
        />
      )}
      {modal === "sharing" && workspace && (
        <SharingSettings
          reviewTransfers={!!mergeFrom}
          workspace={workspace}
          busy={busy}
          error={error}
          run={run}
          onClose={() => setModal(null)}
        />
      )}
      {spectrumEditor&&workspace&&(()=>{const currentSample=workspace.samples.find(item=>item.id===spectrumEditor.sampleId),plot=currentSample?.plots.find(item=>item.id===spectrumEditor.plotId);return currentSample&&plot?<SpectrumControls key={plot.id} sample={currentSample} samples={workspace.samples} value={plot.spectrum} busy={busy} backendError={error} onClose={()=>setSpectrumEditor(null)} onReview={async()=>plot.kind==='spectrum'?null:bridge.plotKindImpact(plot.id,'spectrum')} onApply={(spectrum,confirmed)=>run(()=>bridge.setPlot(plot.id,{kind:'spectrum',spectrum,...(confirmed?{dependency_policy:'reset_populations' as const}:{})}))}/>:null;})()}
      {logicalEditor && workspace?.samples.some(s=>s.id===logicalEditor.sampleId)&&(
        <LogicalGateEditor key={`${logicalEditor.sampleId}:${logicalEditor.gate?.id??'new'}`}
          sample={workspace.samples.find(s=>s.id===logicalEditor.sampleId)!}
          gate={logicalEditor.gate} busy={busy} error={error}
          color={logicalEditor.gate&&gateStyles.styles.get(logicalEditor.sampleId)?.get(logicalEditor.gate.id)?.color}
          paletteColor={logicalEditor.gate&&gateStyles.styles.get(logicalEditor.sampleId)?.get(logicalEditor.gate.id)?.paletteColor}
          blackDefault={logicalEditor.gate?gateStyles.styles.get(logicalEditor.sampleId)?.get(logicalEditor.gate.id)?.blackOnCreate:!display.colorNewGates}
          format={appearance.get(workspace.samples.find(s=>s.id===logicalEditor.sampleId)?.active_plot_id??"")}
          onClose={()=>setLogicalEditor(null)}
          onSave={(name,logic,color)=>void run(async()=>{
            const {sampleId,gate}=logicalEditor;
            const next=await (gate?bridge.setLogicalGate(gate.id,name,logic):bridge.createLogicalGate(sampleId,name,logic));
            if(!gate&&!color)createdGates?.(next);
            // Only style the gate confirmed by the successful edit, never a
            // previous selection or a same-named gate on a different sample.
            const saved=next.samples.find(s=>s.id===sampleId)?.gates.find(g=>
              isLogicalGate(g)&&g.id===(gate?.id??next.selected_gate)&&g.name===name);
            if(saved){
              const style={...gateStyles.styles.get(sampleId)?.get(saved.id)};
              if(style.color!==color){
                if(color)style.color=color;
                else delete style.color;
                gateStyles.save(sampleId,saved.id,style);
              }
            }
            return next;
          }).then(ok=>{if(ok)setLogicalEditor(null);})}/>
      )}
      {names.dialog}
      {gateToRename && (
        <div className="modal-backdrop"><section className="modal plot-delete-dialog" role="dialog" aria-modal="true" aria-labelledby="rename-gate-title">
          <div className="modal-heading"><h2 id="rename-gate-title">{t("edit.renameTitle")}</h2></div>
          <form onSubmit={(event)=>{
            event.preventDefault();
            const name = renameDraft.trim();
            if (renameBusy || (!name && !isGeometricGate(gateToRename))) return;
            if (name === gateToRename.name) { setGateToRename(null); return; }
            const plotId = gateToRename.owner_plot_id ?? active?.id;
            void run(() => bridge.setGate(gateToRename.id, {name}), "", plotId ? {plotId} : undefined)
              .then(ok => { if (ok) setGateToRename(null); });
          }}>
            <label>{t("app.gateName")}<input autoFocus onFocus={event=>event.target.select()} aria-label={t("app.gateName")} value={renameDraft} onChange={event=>setRenameDraft(event.target.value)} disabled={renameBusy}/></label>
            {error && <div className="inline-error" role="alert">{diagnostic(error)}</div>}
            <div className="modal-footer"><button type="button" className="button" disabled={renameBusy} onClick={()=>setGateToRename(null)}>{t("plots.cancel")}</button><button className="button primary" disabled={renameBusy || (!renameDraft.trim() && !isGeometricGate(gateToRename))}>{t("edit.apply")}</button></div>
          </form>
        </section></div>
      )}
      {kindImpact && <PlotKindReview
        samples={workspace?.samples ?? []} plan={kindImpact} busy={busy}
        error={error ? diagnostic(error) : ""}
        close={() => setKindImpact(null)}
        confirm={() => void run(() => bridge.setPlot(kindImpact.plot_id, {
          kind: kindImpact.to_kind, settings: kindImpact.targetSettings, dependency_policy: "reset_populations",
        })).then(ok => {
          if (!ok) return;
          if (activeFit?.plot === kindImpact.plot_id) restoreFitPlot();
          setKindImpact(null);
        })}
      />}
      {impact && workspace && <SinglePlotDeletion review={impact.review} samples={workspace.samples}
        busy={busy} error={error ? diagnostic(error) : ""} cancel={cancelPlotDeletion}
        confirm={()=>deleteSinglePlot(impact.target,impact.tree,impact)}/>}
      {(gateImpact || gateToDelete) && (
        <div className="modal-backdrop">
          <section
            className="modal plot-delete-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="plot-delete-title"
          >
            <div className="modal-heading">
              <h2 id="plot-delete-title">
                {t("plots.deleteGateTitle")}
              </h2>
            </div>
            {gateImpact ? (
              <>
                <p>{t('logic.deleteImpact')}</p>
                <h3>{t("plots.removedGates")}</h3>
                <ul>
                  {gateImpact.removed_gate_ids.map((id) => (
                    <li key={id}>
                      {impactSample?.gates.find((g) => g.id === id)?.name || id}
                    </li>
                  ))}
                  {!gateImpact.removed_gate_ids.length && (
                      <li>{t("plots.none")}</li>
                    )}
                </ul>
                <h3>{t("plots.resetPopulations")}</h3>
                <ul>
                  {gateImpact.dependent_plot_ids.map((id) => (
                    <li key={id}>
                      {impactSample?.plots.find((p) => p.id === id)?.name ?? id}
                    </li>
                  ))}
                  {!gateImpact.dependent_plot_ids.length && (
                    <li>{t("plots.none")}</li>
                  )}
                </ul>
              </>
            ) : (
              <p>
                {t("plots.deleteGateExplanation", {
                  name: gateToDelete?.name || gateToDelete?.id || "",
                })}
              </p>
            )}
            {gateImpact&&<AfDeletionNotice samples={workspace?.samples??[]} sampleId={gateImpact.sample_id} removedGateIds={gateImpact.removed_gate_ids}/>}
            {error && (
              <div className="inline-error" role="alert">
                {diagnostic(error)}
              </div>
            )}
            <div className="modal-footer">
              {button("plots.cancel", () => {
                setImpact(null);
                setGateToDelete(null);
                setGateImpact(null);
              })}
              <button
                className="button danger"
                disabled={busy}
                onClick={() => {
                  void run(() =>
                    bridge.deleteGate(gateToDelete!.id),
                  ).then((ok) => {
                    if (ok) {
                      setImpact(null);
                      setGateToDelete(null);
                      setGateImpact(null);
                    }
                  });
                }}
              >
                {t("plots.confirmDelete")}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
    </ClipboardHost.Provider>
    </StatisticsCopyHeader.Provider>
    </AliasContext.Provider>
    </PrefixContext.Provider>
    </TableDefaultsContext.Provider>
    </UpdateTableDefaultsContext.Provider>
  );
}
