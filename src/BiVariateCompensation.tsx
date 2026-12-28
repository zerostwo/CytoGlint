import BiVariateSelection from './BiVariateSelection';
import BiVariateRange from './BiVariateRange';
import {gridDestination,restoreGridPage} from './bivariate-page';
import {useGridSelection} from './use-grid-selection';
import {preferences as spacePreferences} from "./space-context.ts";
import {scaleCounts} from './scale-warning';
import ScaleWarning from './ScaleWarning';
import type {AnalysisOptions} from './analysis-options';
import {gridWarningData,type GridContext} from './bivariate-statistics';
import {useBiVariateOutput} from './BiVariateOutput';
import {defaultFormat,type PlotFormat} from './plot-format';
import {useBiVariateEventWindow} from './BiVariateEventWindow';
import {MAX_WINDOW_EVENTS} from './bivariate-settings';
import {gridProfile,gridToken,type GridProfile,type GridSource} from './bivariate-profile';
import {readGridAxes,saveGridAxes} from './bivariate-profile-axes';
import {navigateOrdinaryMatrix,OrdinaryInverse,OrdinarySlider} from './OrdinaryMatrixTools';
import {gridParameterKey,gridSpillover} from './grid-spillover';
import {compensationInverse} from './ordinary-inverse';
import BiVariateParameters from './BiVariateParameters';
import {Grid2X2, Grid3X3, Scan, LocateFixed, Maximize, ArrowDownToLine} from 'lucide-react';
import {BiVariateQuickDirection} from './BiVariateRail';
export {BiVariateQuickDirection};
import {useLayoutEffect,useMemo} from 'react';
import {OVERVIEW_PAGE_SIZE,gridMatrixGuard,gridMatrixLabels,fullGrid,squarePage,gridRegion,toggleParameters,gridParameterFilter,matchedGridParameters,eventWindow,gridGateToken,readGridGate,readGridPreferences,type BivariateRegion} from './bivariate-grid';
import {BiVariateOverlay,useUncompensated,overlayDomain} from './BiVariateOverlay';
import './styles/BiVariateGrid.css';
import BiVariateSheet, {useGridRoom} from './BiVariateSheet';
import './styles/BiVariateSheet.css';
import NumberField from "./NumberField";
import {MatrixClipboardDraft,matrixClipboardPercent,type BiVariateClipboardResult,type MatrixClipboardCopy,type MatrixClipboardGrid} from './matrix-clipboard';
import {useMatrixClipboardTools} from './MatrixClipboardTools';
import {BiVariateMatrixActionDraft,type BiVariateMatrixAction} from './bivariate-matrix-action';
import {useMatrixCellFeedback} from './MatrixCellFeedback';
import {detectorsInMatrix,detectorCellRatio,detectorCellPair,detectorCellKey,detectorDisplayNames,type DetectorMatrixLayout} from './detector-matrix';
import {MatrixCellDraft} from './matrix-cell-draft';
import {useEffect,useRef,useState} from 'react';
import {plotGridSettings,PlotGridDisplay,BiVariateSettingsWriter,DEFAULT_BIVARIATE_SETTINGS,readBiVariateProfile,writeBiVariateProfile,closingBiVariateSettings,validBiVariateSettings} from './bivariate-settings';
import type {BiVariateSettings} from './bivariate-settings';
import type {Transform,Workspace} from './types';
import * as bridge from './bridge';
import Plot from './Plot';
import BiVariateAxisEditor from './BiVariateAxisEditor';
import {BiVariateAxes,useGridAxisPreview} from './BiVariateAxes';
import {useI18n} from './i18n';
import {UnsavedDraftClose} from './UnsavedDraftClose';
import {LatestPreviewQueue,SerialInteractionQueue,QuickMatrixGesture,stepPercent} from './quick-compensation';
import {biVariateDirty,draftCellsToMatrix,matrixToDraftCells,visibleBiVariateAxes,biVariatePanelKey,biVariateViewport,biVariateRangeKeys,moveGridFocus,selectBiVariatePanels,refreshBiVariateViewportsWithAxes,resolvedBiVariateAxes,mergeResolvedBiVariateAxes,biVariateInitializationAxes,biVariateGateId,biVariateGateName,plotGridGateId,plotGridDuplicateGates,biVariateAutoScaleAxes,validateBiVariateAutoScaleResult,biVariateBelowZeroPlan,validateBiVariateBelowZeroResult} from './bivariate-compensation';
import type {BiVariateSampleView,BiVariateAxisView,BiVariateAutoScaleResult,BiVariateBelowZeroRequest,BiVariateApplyRequest,BiVariateCreateRequest,BiVariateCreatePanel,BiVariateAxis,BiVariateDraft,BiVariateFamily,BiVariateMode,BiVariatePreview,BiVariatePreviewRequest} from './bivariate-compensation';

const noop=()=>{};
const transformFor=(type:Transform['type']):Transform=>type==='asinh'?{type,cofactor:150}:type==='logicle'?{type,t:262144,w:.5,m:4.5,a:0}:{type};
type Transition={kind:'close'}|{kind:'sample';id:string};
interface GridConfiguration {
  plot_type:BiVariateSettings['plot_type'];contour_percent:2|5|10;
  gate_id:string|null;gate_name:string|null;axis_views:Record<string,BiVariateAxisView>;max_events:number;x_transform:Transform;y_transform:Transform;
  panels:{x:number;y:number}[];rows:number[];columns:number[];anchor:boolean;selection_scope:string;domain_panels:{x:number;y:number}[];
}

interface QueuedBiVariatePreview {request:BiVariatePreviewRequest;key:string;configuration:GridConfiguration;axisNames:Record<number,string>}

function SwitchPrompt({sample,pending,error,onApply,onDiscard,onKeep}:{sample:string;pending:boolean;error:string;onApply:()=>void;onDiscard:()=>void;onKeep:()=>void}){
  const {t}=useI18n(),dialog=useRef<HTMLDialogElement>(null),keep=useRef<HTMLButtonElement>(null);
  useEffect(()=>{dialog.current?.showModal();keep.current?.focus();const element=dialog.current;return()=>{if(element?.open)element.close();};},[]);
  return <dialog ref={dialog} className="unsaved-draft-close" aria-labelledby="bivariate-switch-title" aria-busy={pending} onCancel={event=>{event.preventDefault();if(!pending)onKeep();}}>
    <header><h2 id="bivariate-switch-title">{t('bivariate.switchTitle')}</h2></header>
    <p>{t('bivariate.switchHint',{sample})}</p>
    {error&&<p role="alert" className="inline-error">{error}</p>}
    <footer><button className="button primary" disabled={pending} onClick={onApply}>{t('bivariate.applySwitch')}</button><button className="button" disabled={pending} onClick={onDiscard}>{t('bivariate.discardSwitch')}</button><button ref={keep} className="button" disabled={pending} onClick={onKeep}>{t('unsavedDraft.keep')}</button></footer>
  </dialog>;
}

type GridProps = GridSource & {
  options:AnalysisOptions;
  patchOptions:(patch:Partial<AnalysisOptions>)=>void;
  format?:PlotFormat;copyBorder?:boolean;plotsOnly?:boolean;workspace:Workspace;busy:boolean;onClose:()=>void;onApply:(input:BiVariateApplyRequest)=>Promise<boolean>;onCreate:(input:BiVariateCreateRequest)=>Promise<boolean>;backendError?:string};
type MatrixTarget = {
  id:string;
  family:BiVariateFamily;
  refreshed:()=>void;
};

// The same (disabled) dialog stays available while identifying a source.
// It has no storage or engine access until the real profile arrives.
const waitingProfile:GridProfile={key:'',storage:{getItem:()=>null,setItem:noop},temporary:true};

// Keep the plot-only model mounted. The independent editor has its own token,
// cell drafts and undo boundary. Opening it never switches the active sample.
export default function BiVariateCompensation(props:GridProps){
  const scope=useMemo(()=>({session:props.session,origins:props.origins,snapshot:props.snapshot,revision:props.revision,plotsOnly:!!props.plotsOnly}),
    [props.session,props.origins,props.snapshot,props.revision,props.plotsOnly]);
  const [activeTarget,edit]=useState<{scope:typeof scope;target:MatrixTarget}>();
  const target=activeTarget?.scope===scope?activeTarget.target:undefined;
  const [loaded,ready]=useState<{scope:typeof scope;profile:GridProfile}>();
  // Invalidate synchronously when switching projects, even if the old source
  // is still resolving or the next sample has the same generated ID.
  const profile=loaded?.scope===scope?loaded.profile:waitingProfile;
  useEffect(()=>{
    let active=true;
    void gridProfile(scope,props.workspace.samples,scope.plotsOnly).then(profile=>{if(active)ready({scope,profile})});
    return ()=>{active=false};
  },[scope]);
  return <>
    <BiVariateWindow {...props} key={profile.key} profile={profile} openMatrix={props.plotsOnly?target=>edit({scope,target}):undefined} suspended={!!target}/>
    {target&&<BiVariateWindow {...props} profile={profile} key={target.id} plotsOnly={false} matrixTarget={target}
      onClose={()=>edit(undefined)}
      onApply={async input=>{
        if(input.sample_id!==target.id || input.view || !props.workspace.samples.some(s=>s.id===target.id&&!gridMatrixGuard(s)))return false;
        const ok=await props.onApply(input);
        if(ok)target.refreshed();
        return ok;
      }}/>}
  </>;
}

function BiVariateWindow({workspace,profile,options,patchOptions,format=defaultFormat,copyBorder=false,busy,onClose,onApply,onCreate,backendError='',plotsOnly=false,matrixTarget,openMatrix,suspended}:GridProps & {
  profile:GridProfile; matrixTarget?:MatrixTarget; openMatrix?:(target:MatrixTarget)=>void; suspended?:boolean;
}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [inverse,showInverse]=useState(false);
  useLayoutEffect(()=>{
    const popup=dialog.current;
    if(!popup)return;
    popup.showModal();
    return ()=>popup.close();
  },[]);
  const {t,diagnostic,locale}=useI18n();
  const label=(en:string,zh:string)=>locale==='zh-CN'?zh:en;
  const count=(n:number)=>n.toLocaleString(locale);
  const duplicateNames=useMemo(()=>{
    const seen=new Set<string>(),duplicates=new Set<string>();
    for(const {name} of workspace.samples){if(seen.has(name))duplicates.add(name);seen.add(name);}
    return duplicates;
  },[workspace.samples]);
  const {key:profileKey, storage}=profile;
  const gridScope=plotsOnly?{plots_only:true}:{};
  const plotDisplay=useMemo(()=>plotsOnly?new PlotGridDisplay(storage,profileKey):undefined,[storage,profileKey,plotsOnly]);
  const [gridOverride,setGridOverride]=useState<boolean>();
  const [sampleId,setSampleId]=useState(()=>{
    if(matrixTarget)return matrixTarget.id;
    try{
      const remembered=storage.getItem(profileKey);
      if(remembered && /^(0|[1-9]\d*)$/.test(remembered)){
        const item=workspace.samples[Number(remembered)];
        if(item)return item.id;
      }
    }catch{/* in-memory defaults */}
    return workspace.active_id??workspace.samples[0]?.id??'';
  });
  const samplePosition=workspace.samples.findIndex(item=>item.id===sampleId);
  const sample=workspace.samples.find(item=>item.id===sampleId);
  const model=useMemo(()=>gridToken([sample?.post_gain,sample?.compensation_state]),[sample?.post_gain,sample?.compensation_state]);
  const editedAxes=useRef(new Set<string>());
  const protectedMatrix=matrixTarget&&sample?gridMatrixGuard(sample):undefined;
  const readOnly=!!matrixTarget&&(!sample||!!protectedMatrix);
  const [overlay,setOverlay]=useState(false),[percent,setPercent]=useState<number|null>(null);
  const [optionsOpen,setOptionsOpen]=useState(false);
  const [help,setHelp]=useState(false);
  const [showDetails,setShowDetails]=useState(false);
  const [draft,setDraft]=useState<BiVariateDraft|null>(null),[cells,setCells]=useState<string[][]>([]);
  const [selectedSpillover,selectSpillover]=useState<string|null>(null);
  const matrixKey=profileKey+'.'+samplePosition+'.matrix-view';
  const [matrixView,setMatrixView]=useState<'detectors'|'parameters'>(()=>{
    try{if(matrixTarget&&storage.getItem(matrixKey)==='parameters')return 'parameters';}catch{/* fallback */}
    return 'detectors';
  });
  const [detectorLayout,setDetectorLayout]=useState<DetectorMatrixLayout|null>(null),[layoutError,setLayoutError]=useState(''),[layoutLoading,setLayoutLoading]=useState(false);
  const [detectorEdit,setDetectorEdit]=useState<{key:string;text:string;initial:string}|null>(null);
  useEffect(()=>{if(plotsOnly||!draft||draft.spectral)return;let active=true;setDetectorLayout(null);setLayoutLoading(true);setLayoutError('');
    bridge.detectorMatrixLayout(draft.sample_id).then(layout=>{if(active)setDetectorLayout(layout);},cause=>{if(active)setLayoutError(cause instanceof Error?cause.message:String(cause));}).finally(()=>{if(active)setLayoutLoading(false);});
    return()=>{active=false;};
  },[draft?.sample_id,draft?.spectral,draft?.base,plotsOnly]);
  const [family,setFamily]=useState<BiVariateFamily>('height'),[mode,setMode]=useState<BiVariateMode>('editing');
  const [hideAF,setHideAF]=useState(true),[plotType,setPlotType]=useState<BiVariateSettings['plot_type']>('density'),[contourPercent,setContourPercent]=useState<2|5|10>(10),[live,setLive]=useState(true),[quick,setQuick]=useState(false),[showMatrix,setShowMatrix]=useState(true);
  const [selected,setSelected]=useState<number[]>([]),[current,setCurrent]=useState<number|null>(null),[layout,setLayout]=useState<'all'|'anchor'>('all');
  const [rowPage,setRowPage]=useState(0),[columnPage,setColumnPage]=useState(0),[gateId,setGateId]=useState<string|null>(null);
  const [gatePending,setGatePending]=useState(false);
  const duplicateGates=useMemo(()=>plotGridDuplicateGates(plotsOnly?sample?.gates??[]:[]),[plotsOnly,sample?.gates]);
  const gateWarning=gatePending
    ? label('Multiple gates share this name. Choose a population.','有多个同名门，请选择群体。')
    : draft?.create_by_gate_id!==true&&gateId&&(duplicateGates.get(gateId)??0)>1
      ? label('Preview only. Give this gate a unique name in Gate Manager before creating plots.',
          '仅可预览。请在门管理中为此门设置唯一名称后再创建图。')
      : undefined;
  const [maxEvents,setMaxEvents]=useState(50000),[axisViews,setAxisViews]=useState<Record<string,BiVariateAxisView>>({}),[axisChoice,setAxisParameter]=useState('');
  const [inheritedFilter, setInheritedFilter] = useState(false);
  const parameterCarry=useRef<{filtered:boolean; family:BiVariateFamily; axes:BiVariateAxis[]; selected:number[]}|undefined>(undefined);
  const renderedView=useRef<BiVariateSampleView|null>(null),gateCarry=useRef<{name:string|null}|undefined>(undefined);
  const [fitGrid,setFitGrid]=useState(false);
  const [overviewZoom,setOverviewZoom]=useState<number|null>(null);
  const openingEvents=useRef(DEFAULT_BIVARIATE_SETTINGS.max_events);
  const [zoom,setZoom]=useState(.5),[settingsReady,setSettingsReady]=useState(false),[settingsOpening,setSettingsOpening]=useState(true),[settingsClosing,setSettingsClosing]=useState(false),[settingsError,setSettingsError]=useState(''),[profileUnavailable,setProfileUnavailable]=useState(false);
  const preferences=useRef<BiVariateSettings>({...DEFAULT_BIVARIATE_SETTINGS}),openingHideAF=useRef(true),settingsCloseLock=useRef(false),settingsOpenGeneration=useRef(0),settingsOpenLock=useRef(false);
  const [renderedConfig,setRenderedConfig]=useState<GridConfiguration|null>(null);
  const [opening,setOpening]=useState(false),[applying,setApplying]=useState(false),[previewing,setPreviewing]=useState(false);
  const [viewSaveError,setViewSaveError]=useState('');
  const [autoAxisAction,setAutoAxisAction]=useState<'scale'|'below_zero'>('scale');
  const [autoScaling,setAutoScaling]=useState(false),autoScaleLock=useRef(false),acceptedPreviewKey=useRef('');
  const [autoScaleUnavailable,setAutoScaleUnavailable]=useState<string[]>([]);
  const [error,setError]=useState(''),[previewError,setPreviewError]=useState(''),[notice,setNotice]=useState(''),[result,setResult]=useState<BiVariatePreview|null>(null),[paintedKey,setPaintedKey]=useState('');
  const [transition,setTransition]=useState<Transition|null>(null);
  const [invalidRail,setInvalidRail]=useState(false);
  const [quickResolving,setQuickResolving]=useState(false),[cellPending,setCellPending]=useState(false),[actionPending,setActionPending]=useState(false),[clipboardPending,setClipboardPending]=useState(false);
  type QuickItem={source:number;target:number;change:number|{delta:number};finalize:boolean;finalizeOnly?:boolean;gesture?:QuickMatrixGesture};
  const [quickOwner,setQuickOwner]=useState<string|null>(null);
  const quickQueue=useRef<SerialInteractionQueue<number[][],QuickItem,import('./bivariate-compensation').BiVariateQuickResolution&{skipped?:boolean;rollbackError?:string}>|null>(null),quickGeneration=useRef(0),resolvedQuickMatrix=useRef<number[][]|null>(null),quickGesture=useRef<{source:number;target:number;state:QuickMatrixGesture;before:number[][];texts:string[][];error:string;notice:string}|null>(null);
  const cancelQuick=()=>{
    const drag=quickGesture.current;
    quickGeneration.current++;
    quickQueue.current?.cancel();
    quickQueue.current=null;
    quickGesture.current=null;
    setQuickResolving(false);
    setQuickOwner(null);
    if(drag){
      // Cancel outstanding resolutions as well as the events already painted.
      // Preserve any edits made before this pointer took the slider.
      resolvedQuickMatrix.current=drag.before;
      setCells(drag.texts);
      setError(drag.error);
      setNotice(drag.notice);
    }
  };
  const cellFeedback=useMatrixCellFeedback(index=>workspace.samples.find(item=>item.id===sampleId)?.channels[index]?.name??String(index));
  const cellDraft=useRef<MatrixCellDraft<number[][]>|null>(null);
  if(!cellDraft.current)cellDraft.current=new MatrixCellDraft((matrix,cause)=>{resolvedQuickMatrix.current=matrix;setDetectorEdit(null);setCells(matrixToDraftCells(matrix));setError(cause??'');setNotice('');},setCellPending);
  const actionDraft=useRef<BiVariateMatrixActionDraft|null>(null);
  if(!actionDraft.current)actionDraft.current=new BiVariateMatrixActionDraft(result=>{
    cellDraft.current?.cancel();clipboardDraft.current?.clear();resolvedQuickMatrix.current=result.matrix;setDetectorEdit(null);setCells(matrixToDraftCells(result.matrix));cellFeedback.report(result);setError('');setNotice('');
  },setActionPending,setError);
  const clipboardDraft=useRef<MatrixClipboardDraft<BiVariateClipboardResult>|null>(null);
  if(!clipboardDraft.current)clipboardDraft.current=new MatrixClipboardDraft(result=>{cellDraft.current?.cancel();resolvedQuickMatrix.current=result.matrix;setDetectorEdit(null);setCells(matrixToDraftCells(result.matrix));setError('');setNotice('');},setClipboardPending,setError);
  useEffect(()=>()=>{cellDraft.current?.cancel(false);actionDraft.current?.cancel(false);clipboardDraft.current?.clear(false);},[]);
  const [selecting,setSelecting]=useState(false),[creatingPreview,setCreatingPreview]=useState(false),selectionGeneration=useRef(0);
  const [selectedPlots,setSelectedPlots]=useState<Record<string,BiVariateCreatePanel>>({});
  const selectionScope=useRef(''),selectionAnchor=useRef<{x:number;y:number;selected:boolean}|null>(null);
  const owner=useRef<HTMLDivElement>(null),origin=useRef<HTMLElement|null>(null),mounted=useRef(false),openGeneration=useRef(0),applyLock=useRef(false);
  const acceptPreview=useRef<(input:QueuedBiVariatePreview,value:BiVariatePreview)=>void>(()=>{});
  const queue=useRef<LatestPreviewQueue<QueuedBiVariatePreview,{input:QueuedBiVariatePreview;value:BiVariatePreview}>|null>(null);
  if(!queue.current)queue.current=new LatestPreviewQueue(async input=>({value:await bridge.previewBiVariateDraft(input.request),input}),output=>acceptPreview.current(output.input,output.value),cause=>{setPreviewing(false);setPreviewError(cause instanceof Error?cause.message:String(cause));});
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;quickQueue.current?.cancel();quickGeneration.current++;openGeneration.current++;selectionGeneration.current++;queue.current?.cancel();};},[]);

  const settingsWriter=useRef<BiVariateSettingsWriter|null>(null);
  if(!settingsWriter.current)settingsWriter.current=new BiVariateSettingsWriter(bridge.setBiVariateSettings,cause=>{if(mounted.current)setSettingsError(cause instanceof Error?cause.message:String(cause));},()=>{if(mounted.current)setSettingsError('');});
  const openSettings=async()=>{
    if(matrixTarget){setSettingsOpening(false);setSettingsReady(true);return;}
    if(settingsOpenLock.current)return;
    settingsOpenLock.current=true;setSettingsOpening(true);const generation=++settingsOpenGeneration.current;setSettingsError('');
    let profile:BiVariateSettings|undefined;
    const display=plotDisplay?.read();
    const local=display??readBiVariateProfile(spacePreferences);
    profile=local.settings;
    setProfileUnavailable(local.unavailable);
    if(display)setGridOverride(display.grid);
    try{
      const value=display?.settings??await bridge.openBiVariateSettings(profile);
      if(!mounted.current||generation!==settingsOpenGeneration.current)return;
      if(!validBiVariateSettings(value))throw Error('bivariate.settingsInvalid');
      preferences.current={...value};openingHideAF.current=value.hide_af;openingEvents.current=value.max_events;
      setHideAF(value.hide_af);setPlotType(value.plot_type);setContourPercent(value.contour_percent??10);setLive(value.live);setQuick(value.quick);setShowMatrix(value.show_matrix);setLayout(value.layout);setMaxEvents(value.max_events);setZoom(value.zoom);setSettingsReady(true);
    }catch(cause){if(mounted.current&&generation===settingsOpenGeneration.current)setSettingsError(cause instanceof Error?cause.message:String(cause));}
    finally{settingsOpenLock.current=false;if(mounted.current&&generation===settingsOpenGeneration.current)setSettingsOpening(false);}
  };
  useEffect(()=>{if(profile!==waitingProfile)void openSettings();},[]);
  const persist=(patch:Partial<BiVariateSettings>)=>{
    preferences.current={...preferences.current,...patch};
    if(plotDisplay){
      if(!plotDisplay.save(patch))setProfileUnavailable(true);
    }else settingsWriter.current!.push(preferences.current);
  };
  const prepareClose=async()=>{
    if(settingsCloseLock.current)return false;
    settingsCloseLock.current=true;setSettingsClosing(true);
    try{
      if(!settingsReady||plotsOnly||matrixTarget)return true;
      const method=workspace.samples.find(item=>item.id===sampleId)?.compensation_state?.method;
      const value=closingBiVariateSettings(preferences.current,!!method&&method!=='compensation',openingHideAF.current);
      preferences.current=value;settingsWriter.current!.push(value);
      if(!await settingsWriter.current!.flush())return false;
      return true;
    }finally{settingsCloseLock.current=false;if(mounted.current)setSettingsClosing(false);}
  };
  const completeClose=()=>{
    if(settingsReady&&!matrixTarget){
      const saved=plotDisplay?plotDisplay.save():writeBiVariateProfile(spacePreferences,preferences.current);
      if(!saved)setProfileUnavailable(true);
    }
    onClose();
  };
  const close=async()=>{
    if(settingsCloseLock.current||autoScaleLock.current)return;
    // Cancel is allowed during preview/preflight; invalidate it before awaiting metadata.
    clipboardDraft.current?.clear();actionDraft.current?.cancel();cellDraft.current?.cancel();cellFeedback.clear();cancelQuick();selectionGeneration.current++;queue.current?.cancel();setPreviewing(false);setSelecting(false);setCreatingPreview(false);applyLock.current=false;
    if(await prepareClose()&&mounted.current)completeClose();
  };
  const preserveOnRetry=useRef(false);
  const load=async(id:string,preserve=false)=>{
    preserveOnRetry.current=preserve;
    if(!preserve)selectSpillover(null);
    clipboardDraft.current?.clear();actionDraft.current?.cancel();cellDraft.current?.cancel();if(!preserve)cellFeedback.clear();setDetectorEdit(null);if(!preserve){setDetectorLayout(null);setLayoutError('');}cancelQuick();resolvedQuickMatrix.current=null;const generation=++openGeneration.current;queue.current?.cancel();setPreviewing(false);setOpening(true);setError('');setPreviewError('');setNotice('');setAutoScaleUnavailable([]);setResult(null);setPaintedKey('');if(!preserve){setRenderedConfig(null);setSelectedPlots({});selectionAnchor.current=null;}
    try{
      const gates=workspace.samples.find(item=>item.id===id)?.gates??[];
      let raw=null;
      try{if(!matrixTarget)raw=storage.getItem(profileKey+'.'+samplePosition);}catch{setProfileUnavailable(true);}
      const savedGate=plotsOnly?readGridGate(raw,gates):undefined;
      let pending=false;
      if(plotsOnly&&raw&&savedGate===undefined){
        try{pending=JSON.parse(raw)?.gatePending===true;}catch{/* Ignore malformed profile. */}
      }
      const selectedGate=plotsOnly?plotGridGateId(gates,savedGate,gateCarry.current?.name??null,pending):null;
      const gate=plotsOnly?{name:biVariateGateName(gates,selectedGate??null)}:gateCarry.current;
      const value=await bridge.openBiVariateDraft(id,preserve?undefined:gate,{...gridScope,lazy_axes:true});
      if(!mounted.current||generation!==openGeneration.current)return false;
      if(value.sample_id!==id)throw Error('bivariate.failed');
      if(matrixTarget){
        const families=value.axes.filter(a=>a.matrix_index!==null&&a.visible!==false);
        if(!preserve)setFamily(families.find(a=>a.family===matrixTarget.family)?.family??families[0]?.family??'other');
        setSelected(families.map(a=>a.index));
        setHideAF(false);
        setCells(matrixToDraftCells(value.matrix));
        setDraft(value);
        return true;
      }
      setDraft(value);setCells(plotsOnly?[]:matrixToDraftCells(value.matrix));
      if(!preserve){
        const axis=plotsOnly?readGridAxes(raw,value.axes,gates,model):undefined;
        const views=axis?{...value.view.axes,...axis.views}:value.view.axes;
        editedAxes.current=new Set(Object.keys(axis?.views??{}));
        setAxisViews(views);
        renderedView.current={...value.view,axes:views};
        setAxisParameter(axis?.choice??value.axes.find(axis=>axis.visible!==false)?.name??value.axes[0]?.name??'');
        gateCarry.current=undefined;
        const restored=readGridPreferences(raw,value.axes);
        const carry=plotsOnly ? parameterCarry.current : undefined;
        parameterCarry.current=undefined;
        const preferred=carry?.family??(preferences.current.is_height?'height':'area');
        const nextFamily=restored?.family??value.axes.find(axis=>axis.visible!==false&&axis.family===preferred)?.family??value.axes.find(axis=>axis.visible!==false)?.family??'other';
        setFamily(nextFamily);
        const nextSelected=restored?.selected??(carry?.filtered
          ? matchedGridParameters(carry.axes,carry.selected,value.axes)
          : value.axes.map(axis=>axis.index));
        setInheritedFilter(!!(restored ? restored.filtered : carry?.filtered));
        setSelected(nextSelected);
        setCurrent(restored?.current??value.axes.find(axis=>axis.visible!==false&&axis.family===nextFamily&&!axis.is_af)?.index??null);
        // A remembered count belongs to this sample, just like its percentage.
        // New samples start from the opening profile, never a previous in-window edit.
        setMaxEvents(restored?.maxEvents??openingEvents.current);
        setPercent(restored?.percent??null);
        setOverlay(restored?.overlay??false);
        setOverviewZoom(plotsOnly?restored?.overviewZoom??null:null);
        // Respect saved manual sizes and older profiles. A new, default
        // plot-only window opens with all parameters fitting on one page.
        setFitGrid(plotsOnly&&(restored?!!restored.fitGrid:preferences.current.zoom===plotGridSettings().zoom));
        setGateId(plotsOnly?selectedGate??null:biVariateGateId(gates,value.view.gate_name));
        setGatePending(plotsOnly&&selectedGate===undefined);
        if(plotsOnly&&selectedGate===undefined)setRenderedConfig(null);
        // Only remember the view, never a pending Create Selected command.
        const pageAxes=visibleBiVariateAxes(value,nextFamily,hideAF).filter(a=>nextSelected.includes(a.index));
        const first=restoreGridPage(pageAxes,restored?.fitGrid||restored?.overviewZoom!=null?OVERVIEW_PAGE_SIZE:3,
          plotsOnly?restored?.pageStart:undefined);
        setRowPage(first.row);setColumnPage(first.column);setMode(plotsOnly?'pre_editing':'editing');
      }
      return true;
    }catch(cause){if(mounted.current&&generation===openGeneration.current){setDraft(null);setError(cause instanceof Error?cause.message:String(cause));}return false;}
    finally{if(mounted.current&&generation===openGeneration.current)setOpening(false);}
  };
  useEffect(()=>{if(settingsReady)void load(sampleId);},[sampleId,settingsReady]);
  const filtered = plotsOnly && !!draft && gridParameterFilter(draft.axes, selected, inheritedFilter);
  const changeParameters = (next:number[]) => {
    setInheritedFilter(false);
    setSelected(next);
    setRowPage(0);
    setColumnPage(0);
  };
  const axes=draft?visibleBiVariateAxes(draft,family,hideAF):[];
  const gridAxes=axes.filter(axis=>selected.includes(axis.index));
  const overview=plotsOnly&&(fitGrid||overviewZoom!==null);
  const pageSize=overview?OVERVIEW_PAGE_SIZE:3;
  const page=squarePage(gridAxes,rowPage,columnPage,pageSize);
  const firstX=page.rows[0]?.index,firstY=page.columns[0]?.index;
  useEffect(()=>{
    if(matrixTarget||!draft||draft.sample_id!==sampleId||opening)return;
    try{
      const gate=plotsOnly&&!gatePending?gridGateToken(workspace.samples.find(item=>item.id===sampleId)?.gates.find(g=>g.id===gateId)):undefined;
      const axes=plotsOnly?saveGridAxes(draft.axes,axisChoice,renderedView.current?.axes??{},editedAxes.current,model):undefined;
      const pageStart=plotsOnly&&page.pages>1&&firstX!==undefined&&firstY!==undefined?[firstX,firstY]:undefined;
      storage.setItem(profileKey+'.'+samplePosition,JSON.stringify({selected,current,family,pageStart,overlay,percent,maxEvents,overviewZoom,fitGrid:fitGrid||undefined,gate,gatePending:gatePending||undefined,filtered:filtered||undefined,axes}));
      storage.setItem(profileKey,String(samplePosition));
    }catch{setProfileUnavailable(true);}
  },[storage,profileKey,samplePosition,sampleId,draft,opening,selected,current,family,overlay,percent,maxEvents,overviewZoom,fitGrid,gateId,gatePending,filtered,axisChoice,renderedConfig?.axis_views,model,firstX,firstY,page.pages]);
  const axisChoices=plotsOnly?gridAxes:draft?.axes.filter(axis=>axis.visible!==false||axis.name===axisChoice)??[];
  const axisParameter=plotsOnly&&!gridAxes.some(a=>a.name===axisChoice)?gridAxes[0]?.name??'':axisChoice;
  const families=(['height','area','other'] as const).filter(item=>!draft||
    draft.axes.some(a=>a.family===item&&(!plotsOnly||a.visible!==false)));
  const chooseFamily=(next:BiVariateFamily)=>{
    if(blocked||next===family)return;
    setFamily(next);
    if(next!=='other')persist({is_height:next==='height'});
    setRowPage(0);setColumnPage(0);
  };
  const signalAxes=axes.filter(axis=>axis.matrix_index!==null);
  const showCompensationChannels=()=>{
    if(signalAxes.length<2)return;
    setSelected(toggleParameters(selected,axes,false).concat(signalAxes.map(axis=>axis.index)));
    if(!signalAxes.some(axis=>axis.index===current))setCurrent(signalAxes[0].index);
    setAxisParameter(signalAxes[0].name);
    setRowPage(0);setColumnPage(0);
    setQuick(true);
    persist({quick:true});
  };
  const currentAxis=axes.find(axis=>axis.index===current)??axes[0];
  const room=useGridRoom(plotsOnly&&fitGrid,!!draft&&settingsReady&&!opening,gridAxes.length);
  const plotZoom=plotsOnly&&fitGrid?room.zoom:overviewZoom??zoom;
  const switchPageSize=(size:number)=>{
    const first=restoreGridPage(gridAxes,size,[firstX,firstY]);
    setRowPage(first.row);setColumnPage(first.column);
  };
  const anchorTargets=currentAxis?gridAxes.filter(axis=>axis.index!==currentAxis.index):[];
  const anchorPages=Math.max(1,Math.ceil(anchorTargets.length/6));
  const anchorPage=anchorTargets.slice(Math.min(columnPage,anchorPages-1)*6,(Math.min(columnPage,anchorPages-1)+1)*6);
  const panels=layout==='all'?page.panels:currentAxis?anchorPage.map(axis=>({x:currentAxis.index,y:axis.index})):[];
  // Standalone previews use the original model, never percent strings or editor drafts.
  const matrix=plotsOnly?(draft?.matrix??null):cellDraft.current?.baseline??draftCellsToMatrix(cells,resolvedQuickMatrix.current??draft?.matrix);
  const dirty=!plotsOnly&&(!!(detectorEdit&&detectorEdit.text!==detectorEdit.initial)||!!draft&&biVariateDirty(cells,draft.matrix));
  const externallyBlocked=busy||opening||applying||actionPending||autoScaling||selecting||creatingPreview||settingsClosing||!settingsReady;
  const axisDrag=useGridAxisPreview();
  const operationBlocked=externallyBlocked||quickOwner!==null||axisDrag.active;
  const interactionBlocked=operationBlocked||cellPending||clipboardPending;
  const railBlocked=externallyBlocked||cellPending||clipboardPending||readOnly||axisDrag.active;
  const previewBlocked=externallyBlocked||cellPending||clipboardPending||quickResolving;
  const blocked=interactionBlocked||quickResolving;
  const editingDisabled=readOnly||blocked||mode!=='editing';
  const displayCells=plotsOnly?[]:mode==='pre_editing'&&draft?matrixToDraftCells(draft.matrix):mode==='blank'&&draft?matrixToDraftCells(draft.matrix.map((row,r)=>row.map((_,c)=>r===c?1:0))):cells;
  const detectorIndices=new Map((draft?.axes??[]).filter(axis=>axis.matrix_index!==null).map(axis=>[axis.index,axis.matrix_index!]));
  const detectors=detectorsInMatrix(detectorLayout,detectorIndices),detectorNames=detectorDisplayNames(detectors);
  const detectorMatrix=plotsOnly?null:draftCellsToMatrix(displayCells,mode==='pre_editing'?draft?.matrix:mode==='blank'?undefined:resolvedQuickMatrix.current??draft?.matrix);
  const collapsed=!!draft&&!draft.spectral&&matrixView==='detectors'&&!!detectors.length&&!layoutError;
  const axisNames=Object.fromEntries((draft?.axes??[]).map(axis=>[axis.index,axis.name]));
  const population=gateId?sample?.gates.find(g=>g.id===gateId)?.count:sample?.events;
  const windowSize=eventWindow(population??0,maxEvents,percent);
  const configuration:GridConfiguration={plot_type:plotType,contour_percent:contourPercent,gate_id:gateId,gate_name:biVariateGateName(sample?.gates??[],gateId),axis_views:axisViews,panels,max_events:windowSize,x_transform:transformFor('linear'),y_transform:transformFor('linear'),rows:page.rows.map(axis=>axis.index),columns:page.columns.map(axis=>axis.index),anchor:layout==='anchor',domain_panels:layout==='all'?fullGrid(gridAxes):currentAxis?anchorTargets.map(y=>({x:currentAxis.index,y:y.index})):[],selection_scope:JSON.stringify({sample:sampleId,family,hideAF,parameters:gridAxes.map(axis=>axis.index),layout,anchor:layout==='anchor'?currentAxis?.index:null,gateId,maxEvents:plotsOnly?[maxEvents,percent]:windowSize,axisViews})};
  const configurationKey=JSON.stringify(configuration);
  useEffect(()=>{
    if(matrixTarget||!draft||opening||gatePending||(plotsOnly&&draft.sample_id!==sampleId))return;
    if(live||!renderedConfig)setRenderedConfig(configuration);
  },[configurationKey,live,opening,draft?.base,gatePending]);
  const request:BiVariatePreviewRequest|null=!gatePending&&draft&&matrix&&renderedConfig?{...gridScope,diagonal_histograms:true,sample_id:draft.sample_id,base:draft.base,matrix,mode,plot_type:renderedConfig.plot_type,contour_percent:renderedConfig.contour_percent,gate_id:renderedConfig.gate_id,panels:renderedConfig.panels,max_events:renderedConfig.max_events,x_transform:renderedConfig.x_transform,y_transform:renderedConfig.y_transform,axis_views:renderedConfig.axis_views,resolve_axes:true,initialize_axes:biVariateInitializationAxes(renderedConfig.domain_panels)}:null;
  const requestKey=JSON.stringify(request),currentRequest=useRef(request);currentRequest.current=request;
  // Returning to an already painted coefficient restores it immediately.
  // A failed request for a different value must not label that valid frame.
  useLayoutEffect(()=>setPreviewError(''),[requestKey]);
  const publishResolvedAxes=(input:QueuedBiVariatePreview,resolved:Record<string,BiVariateAxisView>,preview?:BiVariatePreview)=>{
    const nextScope=JSON.stringify({...JSON.parse(input.configuration.selection_scope),axisViews:resolved});
    // Materialization adds metadata without changing which plots the user selected.
    selectionScope.current=nextScope;
    setAxisViews(previous=>mergeResolvedBiVariateAxes(previous,input.request.axis_views??{},resolved));
    setRenderedConfig({...input.configuration,axis_views:resolved,selection_scope:nextScope});
    // Only accepted changes to materialized axes are user preferences.
    // Initial automatic bounds and temporary drag/preview values stay out.
    const prior=renderedView.current?.axes;
    if(plotsOnly&&prior)for(const name of Object.keys(resolved)){
      if(Object.hasOwn(prior,name)&&JSON.stringify(prior[name])!==JSON.stringify(resolved[name]))editedAxes.current.add(name);
    }
    renderedView.current={gate_name:input.configuration.gate_name,axes:resolved};
    const nextKey=JSON.stringify({...input.request,axis_views:resolved});
    // Region selection refreshes the viewports while previews are suspended.
    // Its closure predates setSelecting(true), so blocked may still be false.
    // Only reuse this key if it still matches the painted frame on resume.
    if(!preview||nextKey!==input.key||blocked)acceptedPreviewKey.current=nextKey;
    if(preview){setResult(preview);setPaintedKey(nextKey);setPreviewing(false);setPreviewError('');}
    else setPaintedKey(previous=>previous===input.key?nextKey:previous);
  };
  acceptPreview.current=(input,value)=>{
    if(!mounted.current||JSON.stringify(currentRequest.current)!==input.key)return;
    const resolved=resolvedBiVariateAxes(input.request,value,input.axisNames);
    publishResolvedAxes(input,resolved,value);
  };
  const updatePreview=()=>{
    if(previewBlocked||!currentRequest.current)return;
    setPreviewError('');setPreviewing(true);
    queue.current?.enqueue({request:currentRequest.current,key:JSON.stringify(currentRequest.current),configuration:renderedConfig!,axisNames});
  };
  useEffect(()=>{
    queue.current?.cancel();setPreviewing(false);
    if(!request||previewBlocked)return;
    // An interrupted quick adjustment can leave a previously accepted key
    // behind. Only reuse the frame if it is still the one being displayed.
    if(acceptedPreviewKey.current===requestKey){acceptedPreviewKey.current='';if(paintedKey===requestKey)return;}
    const timer=setTimeout(updatePreview,90);
    return()=>clearTimeout(timer);
  },[requestKey,previewBlocked]);
  const previewCurrent=!!result&&request?.sample_id===sampleId&&paintedKey===requestKey;
  useEffect(()=>{
    if(renderedConfig&&selectionScope.current!==renderedConfig.selection_scope){selectionScope.current=renderedConfig.selection_scope;setSelectedPlots({});selectionAnchor.current=null;}
  },[renderedConfig?.selection_scope]);
  const availablePlots:Record<string,BiVariateCreatePanel>={};
  if(previewCurrent&&renderedConfig)for(const panel of result!.panels){const ranges=biVariateViewport(panel.data,renderedConfig.axis_views[axisNames[panel.x]]?.transform??renderedConfig.x_transform,renderedConfig.axis_views[axisNames[panel.y]]?.transform??renderedConfig.y_transform);if(ranges)availablePlots[biVariatePanelKey(panel)]={x:panel.x,y:panel.y,axis_ranges:ranges};}
  useEffect(()=>{
    if(!previewCurrent)return;
    // Mode/matrix previews refresh the viewport of selected visible pairs, never their identity.
    setSelectedPlots(previous=>{const next={...previous};for(const panel of result!.panels){const key=biVariatePanelKey(panel);if(next[key]){if(availablePlots[key])next[key]=availablePlots[key];else delete next[key];}}return next;});
  },[paintedKey]);
  const pendingConfiguration=configurationKey!==JSON.stringify(renderedConfig);
  const overlayEnabled=overlay&&mode!=='blank'&&draft&&!draft.spectral;
  const axisReady=previewCurrent&&!previewBlocked&&quickOwner===null&&!previewing&&!pendingConfiguration&&!previewError&&!transition&&!suspended;
  const overlayResponse=useUncompensated(overlayEnabled&&previewCurrent&&(!blocked||axisDrag.active)?request:null,result,axisNames);
  const eventDialog=useBiVariateEventWindow({
    request:previewCurrent&&!blocked&&!previewing?request:null,result,names:axisNames,overlay:!!overlayEnabled,
    live,maxEvents,percent,commit:choice=>{
      setPercent(choice.unit==='percent'?choice.value:null);
      if(choice.unit==='count'&&choice.value!==maxEvents){
        setMaxEvents(choice.value);if(!plotsOnly)persist({max_events:choice.value});
      }
    },
  });
  // During a matrix recalculation the previous frame may stay on screen, but
  // never becomes the basis for selecting, creating or fitting a plot. Compare
  // all other request fields, including source revision, axes, gate and window.
  const frameKey=request&&request.sample_id===sampleId&&!opening&&!plotsOnly&&mode==='editing'
    ? JSON.stringify({...request,matrix:undefined,overlay:!!overlayEnabled}) : '';
  const previous=useRef<{key:string;data:BiVariatePreview;raw?:BiVariatePreview}|undefined>(undefined);
  useLayoutEffect(()=>{
    if(!frameKey||previous.current?.key!==frameKey||previewError)previous.current=undefined;
    if(frameKey&&result&&previewCurrent&&!previewError){
      // Exclude the temporary event-window trial. A disabled editor may
      // temporarily suspend its overlay without changing the painted pair.
      const raw=overlayResponse?.data??(previous.current?.data===result?previous.current.raw:undefined);
      previous.current={key:frameKey,data:result,raw};
    }
  },[frameKey,result,previewCurrent,previewError,overlayResponse]);
  const holding=!!frameKey&&!previewCurrent&&!previewError&&previous.current?.key===frameKey;
  const canDragAxes=axisReady&&!eventDialog.trial&&(!overlayEnabled||!!overlayResponse?.data);
  const trial=canDragAxes?axisDrag.trial:undefined;
  const [sliderTrial,setSliderTrial]=useState<{key:string;data:BiVariatePreview;cells:string[][]}>();
  const sliderFrame=live&&sliderTrial?.key===requestKey?sliderTrial:undefined;
  const railCells=sliderFrame?.cells??displayCells;
  const shownResult=previewCurrent?(trial?.data??eventDialog.trial??sliderFrame?.data??result):holding?previous.current?.data:null;
  const shownRaw=previewCurrent?(trial?.raw??eventDialog.raw??overlayResponse?.data):holding?previous.current?.raw:undefined;
  const shownViews=trial?.views??renderedConfig?.axis_views;
  const waiting=!previewCurrent&&!!request&&!previewError;
  const frameStatus=holding?label('Updating · previous preview','更新中 · 上次预览'):t('bivariate.previewing');
  const previewLabel=gatePending?'':creatingPreview?t('bivariate.refreshingSelected'):selecting?t('bivariate.selecting'):autoScaling?t(autoAxisAction==='below_zero'?'bivariate.autoBelowZeroFitting':'bivariate.autoScaling'):(waiting||previewing)?frameStatus:previewCurrent&&shownResult?t('bivariate.counts',{shown:count(shownResult.preview_events),population:count(shownResult.population_total),total:count(shownResult.sample_total)}):t('bivariate.previewStale');
  const overlayLabel=overlayResponse?.error?diagnostic(overlayResponse.error):
    shownRaw?label('Orange · Uncompensated preview only','橙色 · 仅预览未补偿数据'):label('Loading overlay…','读取叠加数据…');
  const shareable=!invalidRail&&previewCurrent&&!sliderFrame&&!blocked&&!previewing&&!pendingConfiguration&&!previewError&&
    !transition&&!suspended&&!eventDialog.trial&&(!overlayEnabled||!!shownRaw);
  const accepted=shareable?result??undefined:undefined;
  const gridContext:GridContext={sampleId, sample:sample?.display_name??sample?.name??'',
    gate:renderedConfig?.gate_name??null, plotType:renderedConfig?.plot_type, plotsOnly};
  const output=useBiVariateOutput(accepted,shownRaw,gridContext,locale==='zh-CN',format,copyBorder);
  // Reconcile the accepted event window once per result, never on pointer moves.
  const warningData=useMemo(()=>accepted
    ?gridWarningData(accepted,gridContext):undefined,
    [accepted,gridContext.sampleId,gridContext.sample,gridContext.gate,gridContext.plotType,plotsOnly]);
  const autoScale=async(panel:{x:number;y:number},orientation:'x'|'y',action:'scale'|'below_zero'='scale',direct?:BiVariateAxisView|'reset')=>{
    if(autoScaleLock.current||(direct?!canDragAxes:blocked)||previewing||pendingConfiguration||!previewCurrent||!request||!renderedConfig)return;
    // A handle owns one shared parameter. Only toolbar actions can fit
    // additional parameters belonging to selected pairs.
    const peers=direct?[]:Object.values(selectedPlots);
    const belowPlan=action==='below_zero'?biVariateBelowZeroPlan(panel,orientation,peers,renderedConfig.axis_views,axisNames,availablePlots):null;
    if(action==='below_zero'&&!belowPlan)return;
    const initialKey=requestKey,generation=openGeneration.current;
    const current=()=>mounted.current&&generation===openGeneration.current&&JSON.stringify(currentRequest.current)===initialKey;
    autoScaleLock.current=true;setAutoScaling(true);setAutoAxisAction(action);setError('');setNotice('');setAutoScaleUnavailable([]);queue.current?.cancel();
    try{
      let fitted:Pick<BiVariateAutoScaleResult,'axis_views'|'unavailable_parameters'>;
      if(direct&&direct!=='reset'){
        fitted={axis_views:{...renderedConfig.axis_views,[axisNames[panel[orientation]]]:direct},unavailable_parameters:[]};
      }else if(action==='below_zero'){
        let plan=belowPlan!;
        if(plan.panels.length){
          const refreshed=await refreshBiVariateViewportsWithAxes({...request,panels:plan.panels},bridge.previewBiVariateDraft,()=>!current(),axisNames);
          if(!refreshed||!current())return;
          const viewports={...availablePlots,...Object.fromEntries(refreshed.panels.map(pair=>[biVariatePanelKey(pair),pair]))};
          plan=biVariateBelowZeroPlan(panel,orientation,peers,renderedConfig.axis_views,axisNames,viewports)!;
        }
        if(!plan||plan.panels.length||plan.axes.some(axis=>axis.minimum===null||axis.maximum===null))throw Error('Bivariate Auto Below Zero requires a finite displayed viewport');
        const input:BiVariateBelowZeroRequest={...request,below_zero_axes:plan.axes.map(axis=>({index:axis.index,maximum:axis.maximum!,...(renderedConfig.axis_views[axisNames[axis.index]].range===null?{minimum:axis.minimum!}:{})}))};
        const result=await bridge.autoBelowZeroBiVariateAxes(input);
        if(!current())return;
        validateBiVariateBelowZeroResult(input,result,axisNames,renderedConfig.gate_name);
        fitted=result;
      }else{
        const input={...request,auto_scale_axes:biVariateAutoScaleAxes(panel,orientation,peers)};
        const result=await bridge.autoScaleBiVariateAxes(input);
        if(!current())return;
        validateBiVariateAutoScaleResult(input,result,axisNames);
        fitted=result;
      }
      const nextRequest={...request,axis_views:fitted.axis_views};
      // Keep the action atomic: failed rendering must not replace the last accepted view.
      // The final pointer position is frequently already on screen. Reuse
      // only an exact match, including the sample, matrix, gate and ranges.
      const preview=trial&&JSON.stringify(trial.request)===JSON.stringify(nextRequest)
        ?trial.data:await bridge.previewBiVariateDraft(nextRequest);
      if(!current())return;
      const resolved=resolvedBiVariateAxes(nextRequest,preview,axisNames);
      publishResolvedAxes({request,key:initialKey,configuration:renderedConfig,axisNames},resolved,preview);
      if(direct&&!showDetails)setAxisParameter(axisNames[panel[orientation]]);
      setAutoScaleUnavailable(fitted.unavailable_parameters);
    }catch(cause){if(current())setError(cause instanceof Error?cause.message:String(cause));}
    finally{autoScaleLock.current=false;if(mounted.current)setAutoScaling(false);}
  };
  const drag=useGridSelection(requestKey,blocked||previewing||pendingConfiguration||!previewCurrent||!!transition||!!suspended,
    selectedPlots,availablePlots,(next,anchor)=>{setSelectedPlots(next);selectionAnchor.current=anchor;});
  const {active:selectionDrag,marquee,display}=drag;
  const pageKeys=(renderedConfig?.panels??[]).map(biVariatePanelKey);
  const pageSelected=pageKeys.filter(key=>display[key]).length;
  const [jump,setJump]=useState<string>();
  const visitGrid=(row:number,column:number)=>{
    if(!plotsOnly||!renderedConfig||renderedConfig.anchor||blocked||pendingConfiguration||
      !gridAxes[row]||!gridAxes[column])return;
    const xPage=Math.floor(row/pageSize),yPage=Math.floor(column/pageSize);
    if(xPage!==rowPage||yPage!==columnPage){
      // A direct visit requests only a different slice of the accepted view,
      // including in manual mode. Never apply pending parameter or gate edits.
      const page=squarePage(gridAxes,xPage,yPage,pageSize);
      setRowPage(xPage);setColumnPage(yPage);
      setRenderedConfig({...renderedConfig,panels:page.panels,rows:page.rows.map(a=>a.index),columns:page.columns.map(a=>a.index)});
    }
    setJump(gridAxes[row].index+':'+gridAxes[column].index);
  };
  useLayoutEffect(()=>{
    // Move focus as soon as the destination is mounted. The current preview
    // check in choosePlot still guards every activation of the focused tile.
    if(!jump)return;
    const tile=owner.current?.querySelector<HTMLElement>('[data-bivariate-pair="'+jump+'"]');
    if(tile){
      tile.focus({preventScroll:true});
      tile.scrollIntoView({block:'nearest',inline:'nearest'});
    }
    setJump(undefined);
  },[jump]);
  const selectedCount=<BiVariateSelection panels={renderedConfig?.domain_panels??[]} selection={display}
    axes={draft?.axes??[]} pageKeys={pageKeys} disabled={blocked||previewing||pendingConfiguration||!!selectionDrag.current}
    visit={plotsOnly&&previewCurrent?({x,y})=>visitGrid(gridAxes.findIndex(a=>a.index===x),gridAxes.findIndex(a=>a.index===y)):undefined}
    remove={keys=>{
      selectionAnchor.current=null;
      setSelectedPlots(previous=>selectBiVariatePanels(previous,availablePlots,keys,false));
    }}/>;
  const selectGridKeys=(keys:string[],on:boolean)=>{
    if(blocked||previewing||pendingConfiguration||!previewCurrent||selectionDrag.current)return;
    selectionAnchor.current=null;
    setSelectedPlots(previous=>selectBiVariatePanels(previous,availablePlots,keys,on));
  };
  const createReason=invalidRail||selectionDrag.current?'bivariate.createBusy':cellDraft.current?.rejected?'signal.cellResolveFailed':(operationBlocked||quickResolving)?'bivariate.createBusy':!matrix?'bivariate.invalid':pendingConfiguration?'bivariate.createUpdate':previewing||(!previewCurrent&&!!renderedConfig?.panels.length)?'bivariate.createPreview':!Object.keys(selectedPlots).length?'bivariate.createChoose':Object.keys(selectedPlots).length+(sample?.plots?.length??0)>256?'bivariate.createLimit':null;
  const selectAllPlots=async(region:BivariateRegion='all',extend?:Set<string>)=>{
    if(blocked||!draft||!matrix||!renderedConfig)return;
    if(pendingConfiguration){setError('bivariate.createUpdate');return;}
    if(!previewCurrent&&renderedConfig.panels.length){setError('bivariate.createPreview');return;}
    const domain=extend
      ? renderedConfig.domain_panels.filter(pair=>extend.has(biVariatePanelKey(pair)))
      : gridRegion(renderedConfig.domain_panels,region);
    if(!domain.length)return;
    const count=extend ? new Set([...Object.keys(selectedPlots),...extend]).size : domain.length;
    if(count+(sample?.plots?.length??0)>256){setError('bivariate.createLimit');return;}
    const generation=++selectionGeneration.current;setSelecting(true);setError('');queue.current?.cancel();setPreviewing(false);
    try{
      const refreshed=await refreshBiVariateViewportsWithAxes({...gridScope,diagonal_histograms:true,sample_id:draft.sample_id,base:draft.base,matrix,gate_id:renderedConfig.gate_id,mode,plot_type:renderedConfig.plot_type,contour_percent:renderedConfig.contour_percent,panels:domain,max_events:renderedConfig.max_events,x_transform:renderedConfig.x_transform,y_transform:renderedConfig.y_transform,axis_views:renderedConfig.axis_views,resolve_axes:true,initialize_axes:biVariateInitializationAxes(renderedConfig.domain_panels)},bridge.previewBiVariateDraft,()=>!mounted.current||generation!==selectionGeneration.current,axisNames);
      if(!refreshed||!request)return;
      publishResolvedAxes({request,key:requestKey,configuration:renderedConfig,axisNames},refreshed.axis_views);
      const added=Object.fromEntries(refreshed.panels.map(panel=>[biVariatePanelKey(panel),panel]));
      setSelectedPlots(previous=>extend?{...previous,...added}:added);
      if(!extend)selectionAnchor.current=null;
    }catch(cause){
      if(mounted.current&&generation===selectionGeneration.current){
        // No part of a rejected range was published. Keep the exact frame we
        // started from to avoid a delayed redraw disabling the retry shortcut.
        if(previewCurrent&&JSON.stringify(currentRequest.current)===requestKey)
          acceptedPreviewKey.current=requestKey;
        setError(cause instanceof Error?cause.message:String(cause));
      }
    }finally{if(mounted.current&&generation===selectionGeneration.current)setSelecting(false);}
  };
  const choosePlot=(panel:{x:number;y:number},selected:boolean,shift=false)=>{
    if(blocked||previewing||pendingConfiguration||!previewCurrent)return;
    const key=biVariatePanelKey(panel);if(!availablePlots[key])return;
    const anchor=selectionAnchor.current;
    if(shift&&anchor&&renderedConfig){
      const keys=biVariateRangeKeys(renderedConfig.domain_panels,renderedConfig.anchor,anchor,panel);
      if(keys.length){
        // Off-page viewports must pass the same bounded preflight as Select All.
        if(anchor.selected&&keys.some(id=>!pageKeys.includes(id)))void selectAllPlots('all',new Set(keys));
        else setSelectedPlots(previous=>selectBiVariatePanels(previous,availablePlots,keys,anchor.selected));
        return;
      }
    }
    setSelectedPlots(previous=>selectBiVariatePanels(previous,availablePlots,[key],selected));selectionAnchor.current={...panel,selected};
  };
  const selectionKey=(event:React.KeyboardEvent<HTMLElement>,panel:{x:number;y:number})=>{
    if(event.target!==event.currentTarget||selectionDrag.current||event.nativeEvent.isComposing)return;
    if(renderedConfig&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&
       ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key)){
      event.preventDefault();
      if(plotsOnly&&!renderedConfig.anchor){
        const next=gridDestination(gridAxes,panel,event.key);
        if(next)visitGrid(next.row,next.column);
        return;
      }
      const tiles=Array.from(event.currentTarget.closest('.bivariate-grid')?.querySelectorAll<HTMLElement>('[data-bivariate-pair]')??[]);
      const next=moveGridFocus(tiles.indexOf(event.currentTarget),renderedConfig.anchor?3:renderedConfig.columns.length,tiles.length,event.key);
      tiles[next]?.focus({preventScroll:true});
      tiles[next]?.scrollIntoView({block:'nearest',inline:'nearest'});
      return;
    }
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='a'){event.preventDefault();void selectAllPlots();return;}
    if(event.key===' '||event.key==='Enter'){event.preventDefault();choosePlot(panel,!selectedPlots[biVariatePanelKey(panel)],event.shiftKey);}
  };
  useEffect(()=>{if(!quick||mode!=='editing'||busy)cancelQuick();},[quick,mode,busy]);
  const resolveQuickCell=(target:number,source:number,change:number|{delta:number},finalize=false,finalizeOnly=false,gesture?:QuickMatrixGesture)=>{
    if(railBlocked||mode!=='editing'||!draft||!matrix||!draft.editable[target]?.[source])return;
    clipboardDraft.current?.clear();cellDraft.current?.cancel();cellFeedback.clear();setDetectorEdit(null);
    if(!quickQueue.current){const base=draft;quickQueue.current=new SerialInteractionQueue(matrix,
      async(input,previous)=>{
        input.gesture?.capture(previous);
        const percent=input.finalizeOnly?previous[input.target][input.source]*100:typeof input.change==='number'?input.change:stepPercent(previous[input.target][input.source]*100,input.change.delta,base.spectral);
        if(input.finalizeOnly&&!input.gesture?.shouldFinalize(base.spectral))return {requested_percent:percent,percent,retried:false,matrix:previous,skipped:true};
        try{return await bridge.resolveBiVariateQuick({sample_id:base.sample_id,base:base.base,matrix:previous,source:input.source,target:input.target,percent,finalize_pulses:!base.spectral&&input.finalize,finalize_only:input.finalizeOnly});}
        catch(error){input.gesture?.reject();if(input.finalizeOnly&&input.gesture){const matrix=input.gesture.rollback();return {requested_percent:percent,percent:matrix[input.target][input.source]*100,retried:false,matrix,rollbackError:error instanceof Error?error.message:String(error)};}throw error;}
      },
      result=>result.matrix,
      (result,input,previous)=>{if('skipped' in result&&result.skipped)return;input.gesture?.accept(previous[input.target][input.source]*100,result.percent,'operator_changed' in result?result.operator_changed:undefined);if(mounted.current){resolvedQuickMatrix.current=result.matrix;setCells(matrixToDraftCells(result.matrix));setError('rollbackError' in result?result.rollbackError??'':'');setNotice('');}},
      cause=>{if(mounted.current)setError(cause instanceof Error?cause.message:String(cause));});}
    const generation=quickGeneration.current,queue=quickQueue.current;setQuickResolving(true);
    const active=quickGesture.current;
    return queue.enqueue({target,source,change,finalize,finalizeOnly,gesture:gesture??(!finalize&&active?.target===target&&active?.source===source?active.state:undefined)}).then(async result=>{
      await queue.flush();
      if(mounted.current&&generation===quickGeneration.current)setQuickResolving(false);
      return result?.percent;
    });
  };
  const beginQuickGesture=(target:number,source:number,owner:string)=>{
    if(blocked||!matrix||quickGesture.current||cellDraft.current?.editing)return false;
    quickGesture.current={target,source,state:new QuickMatrixGesture(),before:matrix,texts:cells,error,notice};
    setQuickOwner(owner);
    return true;
  };
  const finishQuickGesture=(target:number,source:number)=>{
    const gesture=quickGesture.current;quickGesture.current=null;setQuickOwner(null);
    if(gesture?.target!==target||gesture.source!==source||!quickQueue.current)return;
    // Queue behind every pointer callback. The actual coefficient and sticky
    // change flag are read when this finalizer runs, never from an older render.
    resolveQuickCell(target,source,0,true,true,gesture.state);
  };
  const beginGridCell=(target:number,source:number,text?:string,scope:'detector'|'parameter'='parameter')=>{
    if(editingDisabled||!draft||!matrix)return;
    clipboardDraft.current?.clear();cancelQuick();cellFeedback.clear();setError('');
    cellDraft.current!.begin(matrix,text??cells[target][source],draft.spectral?-100:0,draft.spectral?100:800,
      async(matrix,percent)=>(await cellFeedback.review(bridge.resolveBiVariateMatrixCellSequence({sample_id:draft.sample_id,base:draft.base,matrix,source,target,percent,scope:draft.spectral?'parameter':scope}))).matrix);
  };
  const setGridCell=(target:number,source:number,value:string)=>{
    if(editingDisabled)return;if(!cellDraft.current!.editing)beginGridCell(target,source);cellDraft.current!.change(value);
    setCells(previous=>previous.map((row,r)=>r===target?row.map((cell,c)=>c===source?value:cell):row));setNotice('');
  };
  const confirmGridCell=()=>cellDraft.current!.confirm();
  const beginDetectorCell=(target:number,source:number,key:string,text:string)=>{beginGridCell(target,source,text,'detector');setDetectorEdit({key,text,initial:text});};
  const editDetectorCell=(target:number,source:number,key:string,text:string,initial:string)=>{if(!cellDraft.current!.editing)beginDetectorCell(target,source,key,initial);cellDraft.current!.change(text);setDetectorEdit(previous=>({key,text,initial:previous?.key===key?previous.initial:initial}));};
  const setCell=(target:number,source:number,value:string)=>{
    if(editingDisabled||!draft?.editable[target]?.[source])return;
    clipboardDraft.current?.clear();cellDraft.current?.cancel();cellFeedback.clear();setDetectorEdit(null);cancelQuick();setNotice('');setError('');setCells(previous=>previous.map((row,r)=>r===target?row.map((cell,c)=>c===source?value:cell):row));
  };
  const clipboardAxes=axes.filter(axis=>axis.matrix_index!==null);
  const clipboardGrid:MatrixClipboardGrid=collapsed?{kind:'detector',ids:detectors.map(detector=>detector.id)}:{kind:'parameter',indices:clipboardAxes.map(axis=>axis.index)};
  const clipboardCopy=(matrix:number[][]|null):MatrixClipboardCopy=>({labels:collapsed?detectors.map(detector=>detectorNames.get(detector.id)!):clipboardAxes.map(axis=>axis.name),values:!matrix?[]:collapsed?detectors.map(source=>detectors.map(target=>matrixClipboardPercent(detectorCellRatio(source,target,matrix,detectorIndices)))):clipboardAxes.map(source=>clipboardAxes.map(target=>matrixClipboardPercent(matrix[target.matrix_index!][source.matrix_index!])))});
  const pasteMatrix=async(text:string,row:number,column:number)=>{
    if(readOnly||operationBlocked||quickResolving||mode!=='editing'||!draft||!matrix||clipboardDraft.current!.active)return;
    const confirmation=cellDraft.current!.confirmForPaste();
    cancelQuick();setNotice('');setError('');queue.current?.cancel();setPreviewing(false);
    await clipboardDraft.current!.run(async current=>{
      const confirmed=await confirmation;if(!current()||!confirmed.ok)return null;
      const result=await cellFeedback.review(bridge.resolveBiVariateMatrixClipboard({sample_id:draft.sample_id,base:draft.base,matrix:confirmed.model??matrix,paste:{grid:clipboardGrid,row,column,text}}));
      return current()?result:null;
    });
  };
  const clipboardTools=useMatrixClipboardTools({copy:clipboardCopy(detectorMatrix),prepareCopy:async()=>{
    const pasted=await clipboardDraft.current!.wait();if(!pasted.ok)return null;
    return clipboardCopy(mode==='editing'?(pasted.result?.matrix??detectorMatrix):detectorMatrix);
  },onPaste:pasteMatrix,copyDisabled:operationBlocked||quickResolving||!draft,pasteDisabled:readOnly||operationBlocked||quickResolving||clipboardPending||mode!=='editing'||!draft||!matrix,scopeKey:JSON.stringify({sample:sampleId,grid:clipboardGrid,mode})});
  const sliderCell=!plotsOnly && showMatrix && !inverse && !readOnly && mode==='editing'
      && sample && !gridMatrixGuard(sample) && draft?.sample_id===sample.id && matrix
    ? gridSpillover(draft,matrix,clipboardAxes,collapsed?detectorLayout:null,detectorIndices,selectedSpillover)
    : undefined;
  const commitSpillover=(value:number)=>{
    if(!sliderCell||editingDisabled||clipboardTools.reading||cellDraft.current!.active||cellDraft.current!.editing)return;
    // A drag is a single cell edit. Let the same resolver handle pulse propagation,
    // partial failures and acknowledgement before changing the preview matrix.
    beginGridCell(sliderCell.target,sliderCell.source,String(sliderCell.value),collapsed?'detector':'parameter');
    cellDraft.current!.change(String(value));
    void confirmGridCell();
  };
  const leaveGridCell=()=>{
    if(draft?.spectral)void confirmGridCell();
    else {
      // Selecting a cell for the slider must not write a detector fallback.
      if(!cellDraft.current!.modified)setDetectorEdit(null);
      void cellDraft.current!.confirmForPaste();
    }
  };
  const apply=async(reload=true):Promise<boolean>=>{
    if(readOnly||plotsOnly||autoScaleLock.current||applyLock.current||operationBlocked||quickResolving||invalidRail||!draft)return false;
    if(!matrix){setError('bivariate.invalid');return false;}
    applyLock.current=true;setApplying(true);setNotice('');queue.current?.cancel();setPreviewing(false);
    try{
      const pasted=await clipboardDraft.current!.wait();if(!pasted.ok)return false;
      const confirmed=await confirmGridCell();if(!confirmed.ok)return false;setError('');
      const appliedMatrix=confirmed.model??pasted.result?.matrix??matrix;
      if(matrixTarget&&!appliedMatrix.some((row,r)=>row.some((value,c)=>value!==draft.matrix[r][c])))return true;
      const ok=await onApply({sample_id:draft.sample_id,base:draft.base,matrix:appliedMatrix,...(renderedView.current?{view:renderedView.current}:{})});
      if(!mounted.current)return ok;
      if(!ok){setError('bivariate.failed');return false;}
      if(reload&&!(await load(draft.sample_id,true))){setNotice('bivariate.appliedReloadFailed');return true;}
      setNotice('bivariate.saved');return true;
    }catch(cause){if(mounted.current)setError(cause instanceof Error?cause.message:String(cause));return false;}
    finally{applyLock.current=false;if(mounted.current)setApplying(false);}
  };
  const createSelected=async()=>{
    if(applyLock.current||gateWarning||createReason||!draft||!matrix||!renderedConfig)return;
    const generation=++selectionGeneration.current;
    applyLock.current=true;setCreatingPreview(true);setNotice('');queue.current?.cancel();setPreviewing(false);
    try{
      let createMatrix=draft.matrix;
      if(!plotsOnly){
        const pasted=await clipboardDraft.current!.wait();if(!pasted.ok)return;
        const confirmed=await confirmGridCell();if(!confirmed.ok)return;
        createMatrix=confirmed.model??pasted.result?.matrix??matrix;
      }
      setError('');
      if(!await prepareClose()||!mounted.current||generation!==selectionGeneration.current)return;
      const refreshed=await refreshBiVariateViewportsWithAxes({...gridScope,diagonal_histograms:true,sample_id:draft.sample_id,base:draft.base,matrix:createMatrix,gate_id:renderedConfig.gate_id,mode,plot_type:renderedConfig.plot_type,contour_percent:renderedConfig.contour_percent,panels:renderedConfig.domain_panels.filter(pair=>Object.hasOwn(selectedPlots,biVariatePanelKey(pair))),max_events:renderedConfig.max_events,x_transform:renderedConfig.x_transform,y_transform:renderedConfig.y_transform,axis_views:renderedConfig.axis_views,resolve_axes:true,initialize_axes:biVariateInitializationAxes(renderedConfig.domain_panels)},bridge.previewBiVariateDraft,()=>!mounted.current||generation!==selectionGeneration.current,axisNames);
      if(!refreshed||!request)return;
      publishResolvedAxes({request,key:requestKey,configuration:renderedConfig,axisNames},refreshed.axis_views);
      setCreatingPreview(false);setApplying(true);
      const ok=await onCreate({...gridScope,diagonal_histograms:true,sample_id:draft.sample_id,base:draft.base,matrix:createMatrix,gate_id:renderedConfig.gate_id,panels:refreshed.panels,x_transform:renderedConfig.x_transform,y_transform:renderedConfig.y_transform,kind:renderedConfig.plot_type,contour_percent:renderedConfig.contour_percent,view:{gate_name:renderedConfig.gate_name,axes:refreshed.axis_views}});
      if(!mounted.current||generation!==selectionGeneration.current)return;
      if(ok)completeClose();else setError('bivariate.createFailed');
    }catch(cause){if(mounted.current&&generation===selectionGeneration.current)setError(cause instanceof Error?cause.message:String(cause));}
    finally{if(generation===selectionGeneration.current){applyLock.current=false;if(mounted.current){setApplying(false);setCreatingPreview(false);}}}
  };
  const finish=async(action:Transition,alreadySaved=false)=>{
    if(action.kind==='close'){setTransition(null);void close();return;}
    if(!alreadySaved&&applyLock.current)return;
    if(!draft){setSampleId(action.id);return;}
    applyLock.current=true;setApplying(true);setError('');setViewSaveError('');
    try{
      if(!plotsOnly&&!alreadySaved&&renderedView.current&&Object.keys(renderedView.current.axes).length)await bridge.saveBiVariateView({sample_id:draft.sample_id,base:draft.base,view:renderedView.current});
      if(!mounted.current)return;
      gateCarry.current={name:biVariateGateName(sample?.gates??[],gateId)};
      if(plotsOnly)parameterCarry.current={family,axes:draft.axes,selected,filtered};
      setTransition(null);setNotice('');setSampleId(action.id);
    }catch(cause){if(mounted.current){setError('bivariate.viewSaveFailed');setViewSaveError(cause instanceof Error?cause.message:String(cause));}}
    finally{applyLock.current=false;if(mounted.current)setApplying(false);}
  };
  const requestTransition=(action:Transition,trigger?:HTMLElement|null)=>{
    if(autoScaleLock.current||blocked||previewing||transition)return;
    if(!dirty){finish(action);return;}
    origin.current=trigger??(document.activeElement instanceof HTMLElement?document.activeElement:null);setError('');setTransition(action);
  };
  const keep=()=>{
    if(blocked)return;setTransition(null);
    setTimeout(()=>{if(!mounted.current)return;if(origin.current?.isConnected)origin.current.focus();else owner.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();},0);
  };
  const latest=useRef({blocked,previewing,transition,keep,requestTransition});latest.current={blocked,previewing,transition,keep,requestTransition};
  useEffect(()=>{
    if(suspended||matrixTarget)return;
    const escape=(event:KeyboardEvent)=>{if(event.key!=='Escape'||quickGesture.current||selectionDrag.current||
      (event.target instanceof HTMLInputElement && event.target.hasAttribute('data-rail-editing'))||
      document.querySelector('dialog.bi-range-popup[open], dialog.scale-dialog[open], dialog.bi-axis-dialog[open], dialog.bi-window-dialog[open], dialog.bi-parameter-menu[open], .ordinary-slider[data-dragging], .bi-axis-control[data-dragging], .bi-image-menu'))return;
      event.preventDefault();event.stopImmediatePropagation();const state=latest.current;if(state.blocked||state.previewing)return;if(state.transition)state.keep();else state.requestTransition({kind:'close'});};
    window.addEventListener('keydown',escape,true);return()=>window.removeEventListener('keydown',escape,true);
  },[suspended]);
  // The workspace shortcuts must stay scoped to the open grid. Defer to
  // native editors, confirmation prompts, nested modals and pointer gestures.
  useEffect(()=>{
    if(suspended||matrixTarget||transition||!draft)return;
    const hotkey=(e:KeyboardEvent)=>{
      if(e.defaultPrevented||e.repeat||e.isComposing||e.shiftKey||e.metaKey||
        (e.target as Element)?.closest?.('input:not([type=checkbox]), textarea, [contenteditable=true]')||
        document.querySelector('dialog[open], .bi-image-menu, .bi-axis-control[data-dragging]')||selectionDrag.current)return;
      if(!plotsOnly&&e.altKey&&!e.ctrlKey&&e.code==='KeyQ'){
        e.preventDefault();
        if(!blocked){setQuick(!quick);persist({quick:!quick});}
      }else if(e.ctrlKey&&!e.altKey&&(e.code==='BracketLeft'||e.code==='BracketRight')){
        e.preventDefault();
        const next=workspace.samples[samplePosition+(e.code==='BracketLeft'?-1:1)];
        if(next)requestTransition({kind:'sample',id:next.id});
      }
    };
    window.addEventListener('keydown',hotkey);
    return ()=>window.removeEventListener('keydown',hotkey);
  });
  const applyTransition=async()=>{const target=transition;if(!target)return;if(target.kind==='close'&&!await prepareClose())return;if(await apply(false)&&mounted.current){setTransition(null);if(target.kind==='close')completeClose();else void finish(target,true);}};
  const acceptAndClose=async()=>{if(!await prepareClose())return;if(await apply(false)){if(mounted.current)completeClose();}};
  const displayError=error==='bivariate.viewSaveFailed'?`${t(error)} ${diagnostic(viewSaveError)}`:error?diagnostic(t((error==='bivariate.failed'||error==='bivariate.createFailed')&&backendError?backendError:error)):previewError?diagnostic(previewError):'';
  // Restore Current uses global data-axis indices, not matrix positions or page slots.
  const selectedActionParameters=layout==='all'?gridAxes.map(axis=>axis.index):currentAxis?[currentAxis.index]:[];
  const scopeAction=(action:BiVariateMatrixAction)=>{
    if(readOnly||!draft||!matrix||operationBlocked||clipboardPending||quickResolving||mode!=='editing'||actionDraft.current!.active)return;
    cancelQuick();setNotice('');setError('');queue.current?.cancel();setPreviewing(false);
    const input={sample_id:draft.sample_id,base:draft.base,action,scope:collapsed?'detector' as const:'parameter' as const,displayed_parameters:axes.map(axis=>axis.index),selected_parameters:selectedActionParameters};
    void actionDraft.current!.run(confirmGridCell,matrix,confirmed=>bridge.resolveBiVariateMatrixAction({...input,matrix:confirmed}));
  };
  // Both states reserve identical canvas and rail geometry, including at 100% zoom.
  const framePixels=Math.round(plotZoom*400);
  const frameFormat=useMemo(()=>gridOverride===undefined?format:{...format,grid:gridOverride},[format,gridOverride]);
  const panelWidth=overview ? framePixels+4 : Math.max(250,framePixels+(plotsOnly?0:20));
  const gridWidth=overview ? Math.min(OVERVIEW_PAGE_SIZE,gridAxes.length)*(fitGrid?182:panelWidth+2)+64 : framePixels*3+78;
  const renderPanel=(x:BiVariateAxis,y:BiVariateAxis)=>{
    const diagonal=x.index===y.index;
    const initial=result?.panels.find(panel=>panel.x===x.index&&panel.y===y.index)?.data;
    const raw=shownRaw?.panels.find(panel=>panel.x===x.index&&panel.y===y.index)?.data;
    const data=overlayDomain(shownResult?.panels.find(panel=>panel.x===x.index&&panel.y===y.index)?.data??null,raw);
    const source=x.matrix_index,target=y.matrix_index;
    const pair={x:x.index,y:y.index},pairKey=biVariatePanelKey(pair),isSelected=!!display[pairKey],selectable=!!availablePlots[pairKey];
    const warning=warningData?.get(pairKey);
    const scope=warning&&scaleCounts(warning);
    const tally=scope&&(scope.outside||data?.contour)
      ?count(scope.total-scope.outside)+' / '+count(scope.total)
      :scope?count(scope.total):undefined;
    const countHint=scope&&[
      label('In range / preview','范围内 / 预览')+' · '+count(scope.total-scope.outside)+' / '+count(scope.total),
      data?.event_grid
        ? label('128 × 128 display bins','128 × 128 显示网格')+' · '+label('Outside','越界')+' '+count(data.event_grid.outside)+' · '+label('Invalid','无效')+' '+count(data.event_grid.invalid)
        : !data?.histogram&&!data?.contour&&t('bivariate.drawn',{count:count(data?.shown??0)}),
    ].filter(Boolean).join(' · ');
    const rails=quick&&!plotsOnly&&!diagonal&&source!==null&&target!==null;
    const orientations:('x'|'y')[]=diagonal?['x']:['x','y'];
    const yName=diagonal?label('Count','计数'):y.name;
    const title=diagonal?(x.label||x.name)+' · '+label('Histogram','直方图'):(x.label||x.name)+' × '+(y.label||y.name);
    const heading=overview&&panelWidth<190 ? (diagonal?x.name:x.name+'×'+y.name) : title;
    return <section className={`bivariate-panel${isSelected?' selected':''}`} key={pairKey} data-bivariate-pair={pairKey} data-frame={holding?"previous":previewCurrent?"current":"empty"} aria-busy={waiting} aria-haspopup="menu" {...output.actions(title,!!data&&data.available!==false)} data-diagonal={diagonal} aria-label={`${x.name} × ${y.name}`} tabIndex={0} onPointerDown={event=>drag.start(event,pair,()=>choosePlot(pair,!isSelected,true))} {...drag.events(pair)} onKeyDown={event=>selectionKey(event,pair)}>
      <label className="bivariate-panel-selection" title={t(isSelected?'bivariate.plotSelected':'bivariate.selectForCreate')}><input type="checkbox" checked={isSelected} disabled={blocked||previewing||pendingConfiguration||!selectable} aria-label={t('bivariate.selectPlot',{x:x.name,y:y.name})} onChange={event=>choosePlot(pair,event.target.checked,(event.nativeEvent as MouseEvent).shiftKey)}/></label>
      <header>
        <strong title={title}>{heading}</strong>
        {holding&&<small className="bi-updating" title={frameStatus}>{label("Previous","上次预览")}</small>}
        {tally&&<small data-window-grid={data?.event_grid?.size} title={countHint}>{tally}{!overview&&' '+label('events','个事件')}</small>}
        {warning&&<ScaleWarning data={warning} options={options} patch={patchOptions} zh={locale==='zh-CN'}
          grid={{title,overlay:!!shownRaw}}/>}
      </header>
      {!selectable&&previewCurrent&&<p className="bivariate-selection-warning">{t('bivariate.invalidViewport')}</p>}
      <div className={plotsOnly?undefined:"bi-plot-stage"}>
      {(!plotsOnly||showDetails)&&<div className="bi-panel-tools"><div className="bivariate-options">{orientations.map(orientation=><button key={orientation} className="button compact" disabled={blocked||previewing||pendingConfiguration||!previewCurrent} aria-label={t('bivariate.autoScaleAxis',{axis:orientation.toUpperCase(),name:orientation==='x'?x.name:y.name})} title={t('bivariate.autoScale',{axis:orientation.toUpperCase()})+' · '+t('bivariate.autoScaleHint')} onClick={()=>void autoScale(pair,orientation)}><Maximize size={10}/><span className="bi-tool-name">{label('Fit','缩放')}</span> {orientation.toUpperCase()}</button>)}</div>
      <div className="bivariate-options">{orientations.map(orientation=><button key={orientation} className="button compact" disabled={blocked||previewing||pendingConfiguration||!previewCurrent||!renderedConfig||!biVariateBelowZeroPlan(pair,orientation,Object.values(selectedPlots),renderedConfig.axis_views,axisNames,availablePlots)} aria-label={t('bivariate.autoBelowZeroAxis',{axis:orientation.toUpperCase(),name:orientation==='x'?x.name:y.name})} title={t('bivariate.autoBelowZero',{axis:orientation.toUpperCase()})+' · '+t('bivariate.autoBelowZeroHint')} onClick={()=>void autoScale(pair,orientation,'below_zero')}><ArrowDownToLine size={10}/><span className="bi-tool-name">{label('Below 0','零下')}</span> {orientation.toUpperCase()}</button>)}</div>
      </div>}
      {rails&&draft&&<BiVariateQuickDirection onInvalidChange={setInvalidRail} previewReady={previewCurrent&&!previewing&&!quickResolving} source={x.name} target={y.name} value={railCells[target]?.[source]??''} spectral={draft.spectral} vertical disabled={railBlocked||(quickOwner!==null&&quickOwner!==pairKey+':v')||mode!=='editing'||!draft.editable[target]?.[source]} numericDisabled={quickResolving||quickOwner!==null} onChange={value=>setCell(target,source,value)} onInteractive={(change,finalize)=>resolveQuickCell(target,source,change,finalize)} onStart={()=>beginQuickGesture(target,source,pairKey+':v')} onEnd={()=>finishQuickGesture(target,source)} onCancel={cancelQuick}/>}
      {rails&&draft&&<BiVariateQuickDirection onInvalidChange={setInvalidRail} previewReady={previewCurrent&&!previewing&&!quickResolving} source={y.name} target={x.name} value={railCells[source]?.[target]??''} spectral={draft.spectral} vertical={false} disabled={railBlocked||(quickOwner!==null&&quickOwner!==pairKey+':h')||mode!=='editing'||!draft.editable[source]?.[target]} numericDisabled={quickResolving||quickOwner!==null} onChange={value=>setCell(source,target,value)} onInteractive={(change,finalize)=>resolveQuickCell(source,target,change,finalize)} onStart={()=>beginQuickGesture(source,target,pairKey+':h')} onEnd={()=>finishQuickGesture(source,target)} onCancel={cancelQuick}/>}
      <div className="bi-thumbnail" data-axis-preview={!!trial||undefined}>{!data
        ? <span className="bi-wait" aria-hidden>{waiting?'…':'—'}</span>
        : <Plot format={frameFormat} data={data} settings={{x:x.index,y:y.index,x_transform:shownViews?.[x.name]?.transform??transformFor('linear'),y_transform:diagonal?transformFor('linear'):shownViews?.[y.name]?.transform??transformFor('linear'),max_points:eventDialog.trial?.preview_events??renderedConfig?.max_events??maxEvents}} gates={[]} selected={null} tool="select" density={!diagonal&&renderedConfig?.plot_type==='density'} xLabel={x.name} yLabel={yName} onDraw={noop} onSelect={noop} disabled thumbnail/>}
        {data&&raw&&<BiVariateOverlay format={frameFormat} data={data} raw={raw}/>}
        {initial&&selectable&&renderedConfig&&request&&<BiVariateAxes
          data={initial} shown={data??undefined} ranges={availablePlots[pairKey].axis_ranges} views={shownViews??renderedConfig.axis_views}
          names={{x:x.name,y:y.name}} channelRanges={{x:sample?.channels[x.index]?.range??0,y:sample?.channels[y.index]?.range??0}}
          pixels={framePixels} format={frameFormat} zh={locale==='zh-CN'} enabled={canDragAxes}
          start={axisDrag.start} cancel={axisDrag.cancel}
          preview={(name,view)=>axisDrag.preview(view?{request:{...request,axis_views:{...renderedConfig.axis_views,[name]:view}},names:axisNames,overlay:!!overlayEnabled}:undefined)}
          commit={(dir,grip,view)=>void autoScale(pair,dir,grip==='bi'?'below_zero':'scale',view??'reset')}/>}
      </div>
      </div>
    </section>;
  };
  const pageControl=(kind:'row'|'column',value:number,total:number,set:(value:number)=>void)=><div className="bivariate-pagination"><span>{t(kind==='row'?'bivariate.rowPage':'bivariate.columnPage')}</span><button className="button compact" aria-label={`${t(kind==='row'?'bivariate.rowPage':'bivariate.columnPage')} ${t('bivariate.previous')}`} disabled={blocked||value<=0} onClick={()=>set(value-1)}>‹</button><span>{t('bivariate.page',{page:Math.min(value,total-1)+1,pages:total})}</span><button className="button compact" aria-label={`${t(kind==='row'?'bivariate.rowPage':'bivariate.columnPage')} ${t('bivariate.next')}`} disabled={blocked||value>=total-1} onClick={()=>set(value+1)}>›</button></div>;
  const matrixPanel=!plotsOnly&&showMatrix&&!inverse&&draft&&<section className="bivariate-matrix"><h3>{t(draft.spectral?'bivariate.residual':'bivariate.matrix')}</h3>
          <details className="bi-matrix-help">
            <summary>{label('Matrix help','矩阵说明')}</summary>
            <p>{t('bivariate.matrixHint')}</p>
            {!draft.spectral&&<p>{t('signal.matrixCellPulse')}</p>}
            {collapsed&&<p>{t('signal.detectorMatrixHelp')}</p>}
            <p>{t('signal.clipboardHint')}</p>
          </details>{!draft.spectral&&<><label>{t('signal.matrixView')} <select aria-label={t('signal.matrixView')} value={matrixView} disabled={blocked} onChange={event=>{
            const value=event.target.value==='parameters'?'parameters':'detectors';
            setMatrixView(value);
            if(matrixTarget)try{storage.setItem(matrixKey,value);}catch{setProfileUnavailable(true);}
          }}><option value="detectors">{t('signal.detectors')}</option><option value="parameters">{t('signal.parameters')}</option></select></label>{matrixView==='detectors'&&(layoutLoading||layoutError||!detectors.length)&&<p className="bivariate-hint">{t(layoutLoading?'signal.detectorLoading':'signal.detectorFallback')} {layoutError&&diagnostic(layoutError)}</p>}{collapsed&&detectorLayout?.limitations?.map(message=><p className="bivariate-hint" key={message}>{diagnostic(message)}</p>)}</>}
          {clipboardTools.toolbar}<div {...clipboardTools.handlers}
            onKeyDown={event=>{
              if(!draft.spectral&&!editingDisabled)
                void navigateOrdinaryMatrix(event,()=>cellDraft.current!.confirmForPaste(),()=>mounted.current);
            }}>{collapsed&&detectorLayout&&detectorMatrix?<div className="bivariate-matrix-scroll"><table><thead><tr><th>→</th>{detectors.map(detector=><th key={detector.id}>{detectorNames.get(detector.id)}</th>)}</tr></thead><tbody>{detectors.map((source,sourceRow)=><tr key={source.id}><th>{detectorNames.get(source.id)}</th>{detectors.map((target,targetColumn)=>{
            const pair=detectorCellPair(source,target,detectorLayout,detectorIndices,(target,source)=>!!draft.editable[target]?.[source]),key=detectorCellKey(source,target),display=String(detectorCellRatio(source,target,detectorMatrix,detectorIndices)*100);
            return <td key={target.id} data-spillover-active={sliderCell?.key===key||undefined} {...clipboardTools.cell(sourceRow,targetColumn)}><NumberField inputMode="decimal" aria-label={t('signal.detectorCellPercent',{source:detectorNames.get(source.id)!,target:detectorNames.get(target.id)!})} value={detectorEdit?.key===key&&mode==='editing'?detectorEdit.text:display} disabled={editingDisabled||!pair} title={!pair?t('signal.detectorReadOnly'):undefined}
              onFocus={event=>{
                if(!pair)return;
                event.currentTarget.select();
                selectSpillover(key);
                beginDetectorCell(pair.target,pair.source,key,display);
              }}
              onChange={event=>{if(pair)editDetectorCell(pair.target,pair.source,key,event.target.value,display);}}
              onBlur={leaveGridCell} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();void confirmGridCell();}}}/></td>;
          })}</tr>)}</tbody></table></div>:<div className="bivariate-matrix-scroll"><table><thead><tr><th>→</th>{axes.filter(axis=>axis.matrix_index!==null).map(axis=><th key={axis.index}>{axis.name}</th>)}</tr></thead><tbody>{axes.filter(axis=>axis.matrix_index!==null).map((source,sourceRow)=><tr key={source.index}><th>{source.name}</th>{axes.filter(axis=>axis.matrix_index!==null).map((target,targetColumn)=><td key={target.index} data-spillover-active={sliderCell?.key===gridParameterKey(source.index,target.index)||undefined} {...clipboardTools.cell(sourceRow,targetColumn)}><NumberField aria-label={`${source.name} → ${target.name} %`} value={displayCells[target.matrix_index!]?.[source.matrix_index!]??''} disabled={editingDisabled||!draft.editable[target.matrix_index!]?.[source.matrix_index!]} title={!draft.editable[target.matrix_index!]?.[source.matrix_index!]?t('bivariate.locked'):undefined} inputMode="decimal" onFocus={event=>{
            if(!draft.spectral){
              event.currentTarget.select();
              selectSpillover(gridParameterKey(source.index,target.index));
            }
            beginGridCell(target.matrix_index!,source.matrix_index!);
          }} onChange={event=>setGridCell(target.matrix_index!,source.matrix_index!,event.target.value)} onBlur={leaveGridCell} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();void confirmGridCell();}}}/></td>)}</tr>)}</tbody></table></div>}</div>
          {sliderCell&&<OrdinarySlider key={sliderCell.key} pair={sliderCell.label} value={sliderCell.value}
            disabled={editingDisabled||clipboardTools.reading||sliderCell.value<0||sliderCell.value>800}
            preview={live&&axisReady&&!matrixTarget&&request&&draft&&matrix ? {
              resolve:async(percent,current)=>{
                const resolved=await bridge.resolveBiVariateMatrixCellSequence({
                  sample_id:draft.sample_id,base:draft.base,matrix,source:sliderCell.source,
                  target:sliderCell.target,percent,scope:collapsed?'detector':'parameter'});
                if(!current()||resolved.failures.length)return;
                const input={...request,matrix:resolved.matrix};
                const data=await bridge.previewBiVariateDraft(input);
                if(!current()||!resolvedBiVariateAxes(input,data,axisNames))return;
                return ()=>setSliderTrial({key:requestKey,data,cells:matrixToDraftCells(resolved.matrix)});
              },
              restore:()=>setSliderTrial(undefined)
            }:undefined}
            commit={commitSpillover}/>}
        </section>;
  const matrixDialogs=<>
    {cellFeedback.dialog}
    {clipboardTools.dialog}
    <UnsavedDraftClose open={transition?.kind==='close'} pending={blocked} error={settingsError?`${t('bivariate.settingsFailed')} ${diagnostic(t(settingsError))}`:displayError} onApply={()=>void applyTransition()} onDiscard={()=>{if(transition&&!blocked)finish(transition);}} onKeepEditing={keep}/>
  </>;
  if(matrixTarget){
    const title=label('Compensation','补偿');
    const familyChoices=[...new Set((draft?.axes??[]).filter(a=>a.visible!==false&&a.matrix_index!==null).map(a=>a.family))];
    const links=workspace.samples.filter(s=>s.compensation_source_id===sampleId).length;
    const actionDisabled=readOnly||invalidRail||operationBlocked||quickResolving||!draft||clipboardTools.reading;
    const preventBlur=(e:React.PointerEvent)=>{if(cellDraft.current?.editing)e.preventDefault()};
    return <dialog ref={dialog} className="bi-matrix-dialog bi-grid-window" aria-labelledby="bi-matrix-title"
      onCancel={e=>{e.preventDefault();requestTransition({kind:'close'});}}
      onKeyDown={e=>e.stopPropagation()}>
      <header className="bivariate-header">
        <h2 id="bi-matrix-title">{title}</h2>
        <strong className="bi-matrix-owner" title={sample?.display_name||sample?.name}>
          {sample?.display_name||sample?.name}
          {sample&&duplicateNames.has(sample.name)&&' · '+(sample.location?.well??sample.id)}
        </strong>
        <button type="button" className="icon-button" aria-label={t('signal.closeCompensation')} disabled={blocked}
          onClick={event=>requestTransition({kind:'close'},event.currentTarget)}>×</button>
      </header>
      <div className="bivariate-content">
        {cellFeedback.warning}
        {displayError&&<p className="inline-error" role="alert">{displayError}</p>}
        {notice&&<p className="bivariate-hint" role="status">{t(notice)}</p>}
        {!settingsReady||opening?<p role="status">{t('bivariate.loading')}</p>:!draft?
          <button className="button" onClick={()=>void load(sampleId)}>{t('bivariate.retry')}</button>:<>
          {readOnly?<p className="bivariate-hint bi-read-only" role="status">{protectedMatrix==='automatic'?
            label('Read only · Auto calculation is on.','只读 · 已启用自动计算。'):
            label('Read only · Linked to a compensation source.','只读 · 已关联补偿来源。')}</p>:
            !!links&&<p className="bivariate-hint" role="status">{label('Linked samples','关联样本')} · {links}</p>}
          <div className="bivariate-options">
            {!draft.spectral&&<button type="button" className="button compact bi-inverse"
              aria-pressed={inverse} disabled={blocked||clipboardTools.reading}
              onClick={()=>showInverse(!inverse)}>{label('Inverse matrix','逆矩阵')}</button>}
            {!inverse&&!collapsed&&familyChoices.length>1&&<label>{t('bivariate.family')}
              <select disabled={blocked} value={family} onChange={e=>setFamily(e.target.value as BiVariateFamily)}>
                {familyChoices.map(f=><option key={f} value={f}>{f==='area' ? t('bivariate.area') : f==='height' ? t('bivariate.height') : t('bivariate.other')}</option>)}
              </select></label>}
          </div>
          {inverse?<OrdinaryInverse result={compensationInverse(matrix)} labels={gridMatrixLabels(draft)}/>:matrixPanel}
        </>}
      </div>
      <footer className="bivariate-footer"><div className="bivariate-footer-actions">
        {!readOnly&&!inverse&&<>
          <button className="button compact" disabled={actionDisabled||clipboardPending||!matrix} onPointerDown={preventBlur}
            onClick={()=>scopeAction('clear')}>{t('bivariate.clear')}</button>
          <button className="button compact" disabled={actionDisabled||clipboardPending||!matrix} onPointerDown={preventBlur}
            onClick={()=>scopeAction('restore_all')}>{t('bivariate.restoreAll')}</button>
        </>}
        <span className="bivariate-dirty" style={{visibility:dirty?'visible':'hidden'}}>{t('bivariate.unsaved')}</span>
        {!readOnly&&<>
          <button className="button compact" disabled={actionDisabled||!dirty} onPointerDown={preventBlur}
            onClick={()=>void apply()}>{t('bivariate.apply')}</button>
          <button className="button primary" disabled={actionDisabled} onPointerDown={preventBlur}
            onClick={()=>void acceptAndClose()}>{t('bivariate.ok')}</button>
        </>}
        <button className="button" disabled={busy||applying} onClick={()=>void close()}>{readOnly?label('Close','关闭'):t('bivariate.cancel')}</button>
      </div></footer>
      {matrixDialogs}
    </dialog>;
  }
  const sizeControl=<label className="bivariate-zoom">{t('bivariate.plotSize')}<input type="range" min="20" max="100" step="1" value={Math.round(plotZoom*100)} disabled={blocked} onChange={event=>{
            const value=Number(event.target.value)/100;
            if(overview){setFitGrid(false);setOverviewZoom(value);}
            else {setZoom(value);persist({zoom:value});}
          }}/><output>{Math.round(plotZoom*100)}%</output></label>;
  const selectionMenu=<select className="bi-select-region" value="" title={t('bivariate.selectionHelp')}
            aria-label={label('Select plots','选择图')} disabled={blocked||previewing||pendingConfiguration||!matrix||!previewCurrent}
            onChange={e=>{
              const region=e.currentTarget.value;
              if(region==='page'||region==='clearPage')selectGridKeys(pageKeys,region==='page');
              else if(region==='none'){setSelectedPlots({});selectionAnchor.current=null;}
              else if(region==='all'||region==='lower'||region==='upper'||region==='diagonal')void selectAllPlots(region);
            }}>
            <option value="" disabled hidden>{label('Select plots','选择图')}</option>
            {layout==='all'&&([['lower',label('Lower left','左下三角')],['upper',label('Upper right','右上三角')],['diagonal',label('Histograms','对角直方图')]] as const).map(([region,title])=>
              <option key={region} value={region} disabled={!renderedConfig||!gridRegion(renderedConfig.domain_panels,region).length}>{title}</option>)}
            <option value="page" disabled={!pageKeys.some(key=>availablePlots[key]&&!display[key])}>{label('Select this page','选中本页')}</option>
            <option value="clearPage" disabled={!pageSelected}>{label('Clear this page','取消本页选择')}</option>
            <option value="all" disabled={!renderedConfig?.domain_panels.length}>{t('bivariate.selectAll')}</option>
            <option value="none" disabled={!Object.keys(selectedPlots).length}>{t('bivariate.selectNone')}</option>
          </select>;
  const fitLabel=label('Fit matrix to window','矩阵适应窗口');
  return <div className="modal-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget)requestTransition({kind:'close'});}}>
    {output.menu}
    {output.feedback}
    <div ref={owner} className="modal bivariate-modal bi-grid-window" data-plots-only={plotsOnly||undefined} data-overview={overview||undefined} data-compact={overview&&panelWidth<190||undefined}
      style={plotsOnly?{width:`min(${Math.max(900,gridWidth)}px, calc(100vw - 28px))`}:undefined} role="dialog" aria-modal="true" aria-labelledby="bivariate-title">
      <header className="bivariate-header"><h2 id="bivariate-title">{t(plotsOnly?'bivariate.plotsTitle':'bivariate.title')}</h2><button className="icon-button" aria-label={t(plotsOnly?'bivariate.closePlots':'bivariate.close')} disabled={blocked||previewing} onClick={event=>requestTransition({kind:'close'},event.currentTarget)}>×</button></header>
      <div className="bivariate-toolbar">
        <div className="bi-nav">
        <button type="button" className="button compact" aria-label={label('Previous sample','上一个样本')} aria-keyshortcuts="Control+[" title={label('Previous sample','上一个样本')+' · Ctrl + ['} disabled={blocked||previewing||samplePosition<=0} onClick={event=>requestTransition({kind:'sample',id:workspace.samples[samplePosition-1].id},event.currentTarget)}>‹</button>
        <label>{t('bivariate.sample')}<select aria-label={t('bivariate.sample')} value={sampleId} disabled={blocked||previewing} onChange={event=>requestTransition({kind:'sample',id:event.target.value},event.currentTarget)}>{workspace.samples.map(item=><option value={item.id} key={item.id}>{item.name}{duplicateNames.has(item.name)?' · '+(item.location?.well??item.id):''}</option>)}</select></label>
        <button type="button" className="button compact" aria-label={label('Next sample','下一个样本')} aria-keyshortcuts="Control+]" title={label('Next sample','下一个样本')+' · Ctrl + ]'} disabled={blocked||previewing||samplePosition>=workspace.samples.length-1} onClick={event=>requestTransition({kind:'sample',id:workspace.samples[samplePosition+1].id},event.currentTarget)}>›</button>
        <button type="button" className="button compact bi-jump-active"
          title={label('Active sample','当前样本')} aria-label={label('Active sample','当前样本')}
          disabled={blocked||previewing||!workspace.active_id||workspace.active_id===sampleId}
          onClick={event=>{if(workspace.active_id)requestTransition({kind:'sample',id:workspace.active_id},event.currentTarget);}}>
          <LocateFixed size={14}/>
        </button>
        </div>
        {openMatrix&&<button className="button compact bi-compensation" aria-haspopup="dialog"
          disabled={!sample||blocked||previewing||pendingConfiguration||!draft||draft.sample_id!==sampleId}
          onClick={()=>openMatrix({id:sampleId,family,refreshed:()=>{
            // Rebind the entire grid to the accepted model, even with Live off.
            // Selection uses the requested window, not a changed gate count.
            acceptedPreviewKey.current='';
            setRenderedConfig(null);
            void load(sampleId,true);
          }})}><Grid2X2 size={13}/>{label('Compensation…','补偿…')}</button>}
        {plotsOnly&&draft&&families.includes('height')&&families.includes('area')?(
          <div className="bi-families" role="radiogroup" aria-label={t('bivariate.family')}>
            {families.map(f=><button type="button" key={f} className="button compact"
              data-family={f} role="radio" aria-checked={family===f} tabIndex={family===f?0:-1}
              disabled={blocked} onClick={()=>chooseFamily(f)} onKeyDown={event=>{
                if(event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
                const step=event.key==='ArrowRight'||event.key==='ArrowDown'?1:
                  event.key==='ArrowLeft'||event.key==='ArrowUp'?-1:0;
                if(!step&&event.key!=='Home'&&event.key!=='End')return;
                event.preventDefault();event.stopPropagation();
                const next=event.key==='Home'?0:event.key==='End'?families.length-1:
                  (families.indexOf(f)+step+families.length)%families.length;
                event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus();
                chooseFamily(families[next]);
              }}>{t(`bivariate.${f}`)}</button>)}
          </div>
        ):<label>{t('bivariate.family')}<select value={family} disabled={blocked}
          onChange={event=>chooseFamily(event.target.value as BiVariateFamily)}>
          {families.map(item=><option key={item} value={item}>{t(`bivariate.${item}`)}</option>)}
        </select></label>}
        {!plotsOnly&&<label>{t('bivariate.mode')}<select value={mode} disabled={blocked} onChange={event=>setMode(event.target.value as BiVariateMode)}>{(['editing','pre_editing','blank'] as const).map(item=><option key={item} value={item}>{t(`bivariate.${item}`)}</option>)}</select></label>}
        <label>{t('bivariate.gate')}<select value={gatePending?'__choose_gate__':gateId??''} disabled={blocked}
          aria-describedby={gateWarning?'bi-gate-warning':undefined}
          onChange={event=>{setGatePending(false);setGateId(event.target.value||null);}}>
          {gatePending&&<option value="__choose_gate__" disabled hidden>{label('Choose population…','选择群体…')}</option>}
          <option value="">{t('bivariate.allEvents')}</option>
          {sample?.gates?.map(gate=>{
            const ordinal=duplicateGates.get(gate.id);
            return <option key={gate.id} value={gate.id} disabled={gate.available===false}>
              {ordinal ? '#'+ordinal+' · '+gate.name+' · '+gate.id+(gate.count==null?'':' · '+count(gate.count)) : gate.name}
            </option>;
          })}
        </select></label>
      </div>
      <div className="bivariate-content">
        {gateWarning&&!opening&&<p id="bi-gate-warning" role="status" className="bivariate-hint">{gateWarning}</p>}
        {settingsError&&<div className="inline-error bivariate-settings-error" role="alert"><span>{t('bivariate.settingsFailed')} {diagnostic(t(settingsError))}</span><button className="button compact" disabled={settingsClosing||settingsOpening} onClick={()=>{if(settingsReady)void settingsWriter.current!.flush();else void openSettings();}}>{t('bivariate.settingsRetry')}</button></div>}{profileUnavailable&&<p className="alert warning" role="status">{t('bivariate.profileUnavailable')}</p>}
        {!settingsReady&&!settingsError&&<p role="status">{t('bivariate.settingsLoading')}</p>}
        {autoScaleUnavailable.length>0&&<p className="alert warning" role="status">{t('bivariate.autoScaleUnavailable',{parameters:autoScaleUnavailable.join(', ')})}</p>}
        {cellFeedback.warning}
        {displayError&&<p className="inline-error" role="alert">{displayError}</p>}{notice&&<p className={`alert ${notice==='bivariate.appliedReloadFailed'?'warning':'success'}`} role="status">{t(notice)}</p>}
        {!settingsReady?null:opening?<p role="status">{t('bivariate.loading')}</p>:!draft?<button className="button" onClick={()=>void load(sampleId,preserveOnRetry.current)}>{t('bivariate.retry')}</button>:<>
          <div className="bivariate-options bi-preview-options">
            <button type="button" className="button compact bi-toggle-options"
              aria-expanded={optionsOpen} onClick={()=>{setOptionsOpen(!optionsOpen);setShowDetails(false);setHelp(false);}}>
              {label('Plot options','图形选项')} {optionsOpen?'▴':'▾'}
            </button>
            <label className="bi-kind">{t('plots.kind')}<select aria-label={t('plots.kind')} disabled={blocked} value={plotType} onChange={event=>{const value=event.target.value as BiVariateSettings['plot_type'];setPlotType(value);persist({plot_type:value});}}>{(['scatter','density','contour'] as const).map(kind=><option key={kind} value={kind}>{t(`plots.kind.${kind}`)}</option>)}</select></label>
            {plotType==='contour'&&<label>{t('plots.contourPercent')}<select aria-label={t('plots.contourPercent')} disabled={blocked} value={contourPercent} onChange={event=>{const value=Number(event.target.value) as 2|5|10;setContourPercent(value);persist({contour_percent:value});}}>{[2,5,10].map(value=><option key={value} value={value}>{value}%</option>)}</select></label>}
            {([[hideAF,(value:boolean)=>{setHideAF(value);persist({hide_af:value});setRowPage(0);setColumnPage(0);},'hideAF'],[live,(value:boolean)=>{setLive(value);persist({live:value});},'live'],[quick,(value:boolean)=>{setQuick(value);persist({quick:value});},'quick'],[showMatrix,(value:boolean)=>{setShowMatrix(value);persist({show_matrix:value});},draft.spectral?'residual':'showMatrix']] as const).filter(([, ,key])=>(key!=='hideAF'||draft.spectral)&&(!plotsOnly||key==='live'||key==='hideAF')).map(([value,set,key])=><label key={key} className={key==='quick'?'bi-quick-toggle':undefined} title={key==='quick'?t('bivariate.quick')+' · Alt + Q'+(draft.spectral?'':' · '+t('signal.quickPulseFinalize')):undefined}><input type="checkbox" aria-keyshortcuts={key==='quick'?'Alt+Q':undefined} checked={value} disabled={blocked} onChange={event=>set(event.target.checked)}/>{t(`bivariate.${key}`)}</label>)}
            {!draft.spectral&&<label className="bi-overlay-switch" title={overlayEnabled?overlayLabel:undefined}><input type="checkbox" checked={overlay&&mode!=='blank'} onChange={event=>setOverlay(event.target.checked)} disabled={blocked||mode==='blank'}/>{label('Overlay uncompensated','叠加未补偿数据')}</label>}
            <div className="bi-event-choice">
            {eventDialog.button}
            <label title={t('bivariate.events')}>{percent!==null?<NumberField aria-label={label('Percentage of latest events','最近事件百分比')} precision={2} type="number" min="0.01" max="100" step="0.01" value={percent} disabled={blocked} onChange={event=>{const next=Math.round(Number(event.target.value)*100)/100;if(next>0&&next<=100)setPercent(next);}}/>:<NumberField aria-label={label('Latest event count','最近事件数')} precision={0} type="number" min="0" max={MAX_WINDOW_EVENTS} value={maxEvents} disabled={blocked} onChange={event=>{const value=Number(event.target.value);if(Number.isInteger(value)&&value>=0&&value<=MAX_WINDOW_EVENTS){setMaxEvents(value);if(!plotsOnly)persist({max_events:value});}}}/>}</label>
            <select aria-label={label('Event window unit','事件窗口单位')} disabled={blocked} value={percent===null?'count':'percent'} onChange={e=>setPercent(e.target.value==='percent'?100:null)}>
              <option value="count">{label('Events','个事件')}</option><option value="percent">%</option>
            </select>
            </div>
            <button className="button compact" data-manual={!live||undefined} disabled={blocked||!matrix||gatePending} onClick={()=>{setRenderedConfig(configuration);if(configurationKey===JSON.stringify(renderedConfig))updatePreview();}}>{t('bivariate.update')}</button>
            <button type="button" className="button compact bi-details" aria-expanded={showDetails} onClick={()=>setShowDetails(v=>!v)}>{label('Axis settings','坐标轴设置')} {showDetails?'▴':'▾'}</button>
            <button type="button" className="button compact bi-grid-help" aria-expanded={help} onClick={()=>setHelp(v=>!v)}>{label('Help','帮助')} {help?'▴':'▾'}</button>
          </div>
          <div className="bivariate-options bi-grid-controls">
            {!plotsOnly&&<><label>{t('bivariate.layout')}<select value={layout} disabled={blocked} onChange={event=>{setLayout(event.target.value as 'all'|'anchor');persist({layout:event.target.value as 'all'|'anchor'});setRowPage(0);setColumnPage(0);}}><option value="all">{t('bivariate.allPairs')}</option><option value="anchor">{t('bivariate.anchor')}</option></select></label>
            <label>{t('bivariate.current')}<select value={currentAxis?.index??''} disabled={blocked||!axes.length} onChange={event=>{setCurrent(Number(event.target.value));setColumnPage(0);}}>{axes.map(axis=><option key={axis.index} value={axis.index}>{axis.name}</option>)}</select></label></>}

          {!plotsOnly&&sizeControl}
          <button type="button" className="button compact bi-axis-grid" aria-pressed={frameFormat.grid} disabled={blocked}
            title={label('Plot gridlines','图内网格线')} onClick={()=>{
              const grid=!frameFormat.grid;
              const override=plotDisplay&&grid===format.grid?undefined:grid;
              setGridOverride(override);
              if(plotDisplay&&!plotDisplay.save({grid:override}))setProfileUnavailable(true);
            }}>
            <Grid2X2 size={13}/>{label('Grid','网格')}
          </button>
          {plotsOnly&&<button type="button" className="button compact bi-overview"
            title={label('Compact grid · up to 8 × 8 per page','紧凑排列 · 每页最多 8 × 8')}
            aria-pressed={overview} disabled={blocked}
            onClick={()=>{setFitGrid(!overview);setOverviewZoom(null);switchPageSize(overview?3:OVERVIEW_PAGE_SIZE);}}>
            <Grid3X3 size={13}/>{label('Overview','总览')}
          </button>}
          {!plotsOnly&&selectionMenu}
            <span className="bivariate-preview-status" role="status" title={previewLabel}>{previewLabel}</span>
            {overlayEnabled&&overlayResponse?.error&&<span role="alert" className="bi-overlay-status">{overlayLabel}</span>}
            {showDetails&&!!axisChoices.length&&<label>{t('bivariate.axisParameter')}<select aria-label={t('bivariate.axisParameter')} value={axisParameter} disabled={blocked} onChange={event=>setAxisParameter(event.target.value)}>{axisChoices.map(axis=><option key={axis.name} value={axis.name}>{axis.name}{axis.visible===false?` · ${t("visibility.hidden")}`:""}</option>)}</select></label>}
          </div>
          {showDetails&&!!axisChoices.length&&(axisViews[axisParameter]?<BiVariateAxisEditor
            key={`${sampleId}-${axisParameter}-${JSON.stringify(axisViews[axisParameter])}`} name={axisParameter}
            channelRange={sample?.channels[draft.axes.find(a=>a.name===axisParameter)?.index??-1]?.range??0}
            value={axisViews[axisParameter]} disabled={blocked} onChange={value=>setAxisViews(previous=>({...previous,[axisParameter]:value}))}/>:<p className="bivariate-hint" role="status">{t('bivariate.axisUninitialized',{name:axisParameter})}</p>)}
          {help&&<div className="bi-help-text">
            <p>{label('Right-click an axis or press F2 to enter limits and Bi values. Double-click a handle to reset it.','右键坐标轴或按 F2 输入上下限和 Bi 零以下范围，双击箭头可重置。')}</p>
            {!plotsOnly&&<p>{t('bivariate.axisHint')}</p>}
            {quick&&!plotsOnly&&!draft.spectral&&<p>{t('signal.quickPulseFinalize')}</p>}
            <p>{t(plotsOnly?'bivariate.plotsHint':'bivariate.previewHint')} {t('bivariate.drawBudget')}</p>
            {!plotsOnly&&<><p>{t('bivariate.createHint')}</p>
              {(workspace.emission_axis_preferences?.reuse_across_populations??true)&&<p>{t('bivariate.createSyncHint')}</p>}
              <p>{t('bivariate.scopeHint')}</p></>}
          </div>}
          <fieldset className="bivariate-parameters" aria-label={t('bivariate.parameters')} disabled={blocked}>
          <BiVariateParameters key={sampleId} axes={axes} selected={selected} disabled={blocked}
            anchor={layout==='anchor'?currentAxis?.index:undefined}
            commit={changeParameters}/>
          {!plotsOnly&&<button className="button compact bi-signal-only" type="button"
            title={label('Show compensation bars for these channels','显示当前矩阵通道的补偿条')}
            disabled={signalAxes.length<2} onClick={showCompensationChannels}>{label('Compensation channels only','仅补偿通道')}</button>}
          {axes.length<=6&&<><label className="bi-all-parameters"><input ref={input=>{if(input)input.indeterminate=gridAxes.length>0&&gridAxes.length!==axes.length;}} type="checkbox" disabled={!axes.length} checked={!!axes.length&&gridAxes.length===axes.length} onChange={e=>changeParameters(toggleParameters(selected,axes,e.target.checked))}/>{label('Select all parameters','全选参数')}</label>
          {axes.map(axis=><label key={axis.index}><input type="checkbox" checked={selected.includes(axis.index)} onChange={event=>changeParameters(toggleParameters(selected,[axis],event.target.checked))}/>{axis.name}</label>)}</>}</fieldset>
          {!gatePending&&!live&&configurationKey!==JSON.stringify(renderedConfig)&&<p className="bivariate-hint">{t('bivariate.previewStale')}</p>}
          {mode==='blank'&&<p className="bivariate-hint">{t('bivariate.blankHint')}</p>}
          {!gatePending&&(layout==='all'?page.pages>1:anchorPages>1)&&<div className="bivariate-pages">
            {layout==='all'&&pageControl('row',rowPage,page.pages,setRowPage)}
            {plotsOnly&&<BiVariateRange key={sampleId+':'+gridAxes.map(a=>a.index).join(',')}
              axes={gridAxes} pageSize={pageSize} row={Math.min(rowPage,page.pages-1)*pageSize} column={Math.min(columnPage,page.pages-1)*pageSize}
              selection={selectedPlots} limit={256-(sample?.plots?.length??0)} zh={locale==='zh-CN'}
              disabled={blocked||previewing||pendingConfiguration||!previewCurrent||!!selectionDrag.current}
              select={(keys,add)=>{
                selectionAnchor.current=null;
                if(add)void selectAllPlots('all',new Set(keys));
                else selectGridKeys(keys,false);
              }}
              visit={visitGrid}/>}
            {pageControl('column',columnPage,layout==='all'?page.pages:anchorPages,setColumnPage)}
          </div>}
          <div className="bi-grid-body" ref={room.body}>
          <div className="bi-plot-column" style={{flexBasis:overview?26+(panelWidth+2)*(renderedConfig?.columns.length??1):(panelWidth+4)*(renderedConfig?.anchor?3:renderedConfig?.columns.length??1)-4}}>
          {overview&&renderedConfig&&!renderedConfig.anchor?<div className="bivariate-grid" style={{
            gridTemplateColumns:`26px repeat(${Math.max(1,renderedConfig.columns.length)},${panelWidth}px)`,
            '--bivariate-plot-size':`${framePixels}px`
          } as React.CSSProperties}>
            <BiVariateSheet rows={renderedConfig.rows} columns={renderedConfig.columns} axes={draft.axes}
              zh={locale==='zh-CN'} panel={renderPanel} picked={key=>!!display[key]} canPick={key=>!!availablePlots[key]}
              disabled={blocked||previewing||pendingConfiguration||!previewCurrent||!!selectionDrag.current}
              toggle={selectGridKeys}/>
          </div>:renderedConfig&&!renderedConfig.anchor?<div className="bivariate-grid" style={{gridTemplateColumns:`repeat(${Math.max(1,renderedConfig.columns.length)},${panelWidth}px)`,'--bivariate-plot-size':`${framePixels}px`} as React.CSSProperties}>{renderedConfig.rows.flatMap(xi=>renderedConfig.columns.map(yi=>{const x=draft.axes.find(axis=>axis.index===xi),y=draft.axes.find(axis=>axis.index===yi);return x&&y?(renderedConfig.panels.some(panel=>panel.x===xi&&panel.y===yi)?renderPanel(x,y):<div className="bivariate-grid-placeholder" key={`${xi}:${yi}`} aria-hidden="true">{xi===yi?x.name:''}</div>):null;}))}</div>:<div className="bivariate-grid bivariate-anchor-grid" style={{gridTemplateColumns:`repeat(3,${panelWidth}px)`,'--bivariate-plot-size':`${framePixels}px`} as React.CSSProperties}>{renderedConfig?.panels.map(panel=>{const x=draft.axes.find(axis=>axis.index===panel.x),y=draft.axes.find(axis=>axis.index===panel.y);return x&&y?renderPanel(x,y):null;})}</div>}
          {draft.axes.length>0&&draft.axes.every(axis=>axis.visible===false)&&<p role="status" className="bivariate-hint">{t('visibility.allHidden')}</p>}
          {!gatePending&&!renderedConfig?.panels.length&&<p className="bivariate-hint">{t(gridAxes.length<2?'bivariate.empty':'bivariate.emptyPage')}</p>}
          </div>
          {matrixPanel}
          </div>
        </>}
      </div>
      {plotsOnly?<footer className="bivariate-footer">
        <div className="bivariate-footer-actions">
          {sizeControl}
          <button className="button compact bi-fit-grid" type="button" aria-label={fitLabel} title={fitLabel}
            aria-pressed={fitGrid} disabled={blocked} onClick={()=>{
              if(fitGrid){setFitGrid(false);setOverviewZoom(room.zoom);}
              else {setFitGrid(true);setOverviewZoom(null);if(!overview)switchPageSize(OVERVIEW_PAGE_SIZE);}
            }}><Scan size={14}/></button>
          {selectionMenu}
          {selectedCount}
          <button className="button primary" disabled={!!gateWarning||!!createReason} title={gateWarning??(createReason?t(createReason):undefined)}
            onClick={()=>void createSelected()}>{t('bivariate.createSelected')}</button>
          <button className="button" disabled={busy||applying||autoScaling||settingsClosing||settingsOpening}
            onClick={()=>void close()}>{label('Close','关闭')}</button>
        </div>
        {!gateWarning&&!selectionDrag.current&&createReason&&createReason!=="bivariate.createChoose"&&<p className="bivariate-hint">{t(createReason)}</p>}
      </footer>:<footer className="bivariate-footer"><div className="bivariate-footer-actions"><button title={t('bivariate.scopeHint')} className="button" disabled={invalidRail||operationBlocked||clipboardPending||quickResolving||mode!=='editing'||!draft||!matrix} onPointerDown={event=>{if(cellDraft.current?.editing)event.preventDefault();}} onClick={()=>scopeAction('clear')}>{t('bivariate.clear')}</button><button title={t('bivariate.scopeHint')} className="button" disabled={invalidRail||operationBlocked||clipboardPending||quickResolving||mode!=='editing'||!draft||!matrix} onPointerDown={event=>{if(cellDraft.current?.editing)event.preventDefault();}} onClick={()=>scopeAction('restore_current')}>{t('bivariate.restoreCurrent')}</button><button title={t('bivariate.scopeHint')} className="button" disabled={invalidRail||operationBlocked||clipboardPending||quickResolving||mode!=='editing'||!draft||!matrix} onPointerDown={event=>{if(cellDraft.current?.editing)event.preventDefault();}} onClick={()=>scopeAction('restore_all')}>{t('bivariate.restoreAll')}</button><span className="bivariate-dirty" style={{visibility:dirty?'visible':'hidden'}}>{t('bivariate.unsaved')}</span>{selectedCount}<button className="button primary" disabled={!!createReason} title={createReason?t(createReason):t('bivariate.createHint')} onPointerDown={event=>{if(cellDraft.current?.editing)event.preventDefault();}} onClick={()=>void createSelected()}>{t('bivariate.createSelected')}</button><button className="button primary" disabled={invalidRail||operationBlocked||quickResolving||!draft} onPointerDown={event=>{if(cellDraft.current?.editing)event.preventDefault();}} onClick={()=>void apply()}>{t('bivariate.apply')}</button><button className="button" disabled={invalidRail||operationBlocked||quickResolving||!draft} onPointerDown={event=>{if(cellDraft.current?.editing)event.preventDefault();}} onClick={()=>void acceptAndClose()}>{t('bivariate.ok')}</button><button className="button" disabled={busy||applying||autoScaling||settingsClosing||settingsOpening} onClick={()=>void close()}>{t('bivariate.cancel')}</button></div>
        {createReason&&!['bivariate.createChoose','bivariate.createPreview','bivariate.createBusy'].includes(createReason)&&
          <p className="bivariate-hint">{t(createReason)}</p>}
        {(dirty||!createReason||mode!=='editing')&&<p className="bivariate-hint" title={t('bivariate.createHint')}>
          {label('Create Selected also applies the compensation draft.','创建选中图时会同时应用补偿草稿。')}
        </p>}
      </footer>}
    </div>
    {matrixDialogs}
    {marquee&&<div className="bivariate-selection-marquee" style={marquee}>
      {marquee.width>50&&marquee.height>20&&<strong>{count(Object.keys(display).length)} · Esc</strong>}
    </div>}
    {transition?.kind==='sample'&&<SwitchPrompt sample={draft?.name??sample?.name??''} pending={blocked} error={settingsError?`${t('bivariate.settingsFailed')} ${diagnostic(t(settingsError))}`:displayError} onApply={()=>void applyTransition()} onDiscard={()=>{if(!blocked)finish(transition);}} onKeep={keep}/>}
  </div>;
}
