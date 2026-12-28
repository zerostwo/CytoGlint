import MatrixTemplateDialog from "./MatrixTemplateDialog";
import NumberField from "./NumberField";
import { downloadCoefficientCsv, moveToOrdinaryCell, navigateOrdinaryMatrix, OrdinaryInverse, OrdinarySlider } from "./OrdinaryMatrixTools";
import { compensationInverse, type CompensationInverse } from "./ordinary-inverse";
import { canCopyMatrix } from "./compensation-tree";
import { formatNumber } from "./display-number";
import { comparisonDigits, previewAtStart, openingInverse, spilloverComparison, spilloverCsv, type MatrixTab } from "./CompensationView";
import "./styles/CompensationView.css";
import {visibleMatrixPositions} from "./parameter-visibility";
import {MainModeDraft,openingMainModes,mainModesChanged,type MainCompensationModes,type MainModeValues,type MainModeResolution} from './main-compensation-modes';
import {MainCompensationDraft,clearedMainCompensation,type MainCompensationChange,type MainCompensationPreview,type MainCompensationRequest,type MainSpecimenOwner} from './main-compensation-draft';
import {MatrixClipboardDraft,matrixClipboardPercent,matrixClipboardTrustedPercent,type MatrixClipboardResult,type MatrixClipboardCopy,type MatrixClipboardGrid} from './matrix-clipboard';
import {useMatrixClipboardTools} from './MatrixClipboardTools';
import {useMatrixCellFeedback} from './MatrixCellFeedback';
import {detectorsInMatrix,detectorCellRatio,detectorCellPair,detectorCellKey,detectorDisplayNames,type DetectorMatrixLayout} from './detector-matrix';
import {MatrixCellDraft,exactCellMatrix,cellBaseline,sliderPercent,editablePercent,spilloverPercents} from './matrix-cell-draft';
import * as bridge from './bridge';
import {clearResidualDraft, restoreResidualDraft, residualFamilies, residualFamily, residualPairAllowed, type ResidualFamily} from "./residual-edit";
import {memberReferenceSelection} from './spectral-specimen-draft';
import {appendSpectralOperation} from './spectral-draft';
import {matrixDraftChanged} from './draft-matrix';
import {useUnsavedDraftClose} from './UnsavedDraftClose';
import {copiedReferenceOperation,type CopiedReferenceAction,type CopiedReferenceDraft} from './copied-references';
import { useI18n } from "./i18n";
import CopiedReferenceEditor from "./CopiedReferenceEditor";
import NativeSourceImport from './NativeSourceImport';
import {existingNativeDyes} from './native-source-import';
import CopiedCalibrationStatus from "./CopiedCalibrationStatus";
import { useEffect, useRef, useState } from "react";
import { ArrowLeftRight, ChevronDown, ChevronUp, Check, Columns2, Download, FolderInput, X } from "lucide-react";
import type { NativeCopiedSetupRow, NativeSourceTable, SpectralDraftOperation, SpectralDraftRequest, SpectralDraftPreview, ApplyResidualEdit, CompensationInput, CompensationState, CompensationPalette, FrozenReferenceSetup, Workspace } from "./types";
import {
  fluorescenceEligibility,
  quickCellKey,
  type QuickCell,
  matrixToPercent,
  percentToMatrix,
  residualChannels,
  spectralOutputsInactive,
} from "./quick-compensation";

export function CopiedSpectralSelection({palette,editorFrozen,sourceTable,busy=false,onChange,onRemove,onImport}:{palette:CompensationPalette;editorFrozen?:FrozenReferenceSetup|null;sourceTable?:NativeSourceTable|null;busy?:boolean;onRemove?:(identity:NativeCopiedSetupRow['identity'])=>void;onImport?:()=>void;onChange?:(draft:CopiedReferenceDraft,action:CopiedReferenceAction)=>void}) {
  const {t}=useI18n();
  return <section className="specimen-saved" aria-label={t('signal.copiedSelectionTitle')}>
    <h3>{t('signal.copiedSelectionTitle')}</h3>
    <p className="muted small">{t(palette.frozen?'signal.copiedFrozenHelp':'signal.copiedSelectionHelp')}</p>
    <dl>
      <dt>{t('signal.copiedFrom')}</dt><dd>{palette.origin.name} · {t(palette.origin.kind==='sample'?'signal.copiedSample':'signal.copiedSpecimen')}</dd>
      <dt>{t('signal.copiedActiveOwner')}</dt><dd>{palette.active_owner??t('signal.copiedNone')}</dd>
      <dt>{t('signal.copiedDisabledSources')}</dt><dd>{palette.disabled_sources.length?palette.disabled_sources.join(', '):t('signal.copiedNone')}</dd>
      <dt>{t('signal.copiedAvailableSources')}</dt><dd>{palette.available_sources.length?palette.available_sources.join(', '):t('signal.copiedNone')}</dd>
    </dl>
    {palette.frozen&&<CopiedCalibrationStatus frozen={palette.frozen}/>}
    {palette.frozen&&onChange&&<CopiedReferenceEditor palette={editorFrozen?{...palette,frozen:editorFrozen}:palette} completeNative={(palette.frozen.native_calibration?.version??0)>=3} sourceTable={sourceTable} busy={busy} onChange={onChange} onRemove={onRemove} onImport={onImport}/>}
  </section>;
}

export function MainCompensationModeControls({capabilities,values,locked,pending,error,onChange}:{capabilities:MainCompensationModes;values:MainModeValues;locked:boolean;pending:boolean;error:string;onChange:(action:'link'|'automatic',checked:boolean)=>void}){
  const {t,diagnostic}=useI18n();
  return <div className="main-compensation-modes">
          {capabilities.link&&<label><input type="checkbox" checked={values.link===true} disabled={locked||pending||(!values.link&&!capabilities.link.can_enable)} onPointerDown={event=>event.preventDefault()} onChange={event=>onChange('link',event.target.checked)}/>{t(capabilities.link.scope_kind==='experiment'?'signal.mainPublishExperiment':capabilities.link.scope_kind==='group'?'signal.mainPublishGroup':'signal.mainLink')}{capabilities.link.source_name&&<span className="muted"> · {capabilities.link.source_name}</span>}</label>}
          {capabilities.link?.reason&&<p className="muted small">{diagnostic(capabilities.link.reason)}</p>}
          {capabilities.automatic&&<label><input type="checkbox" checked={values.auto_calculate===true} disabled={locked||pending||(!values.auto_calculate&&!capabilities.automatic.can_enable)} onPointerDown={event=>event.preventDefault()} onChange={event=>onChange('automatic',event.target.checked)}/>{t('signal.mainAutoCalculate')}</label>}
          {capabilities.automatic?.reason&&<p className="muted small">{diagnostic(capabilities.automatic.reason)}</p>}
          {values.auto_calculate===true&&<p className="muted small">{t('signal.mainAutoReadOnly')}</p>}
          {pending&&<p role="status" className="muted small">{t('signal.mainModePending')}</p>}
          {error&&<p className="inline-error" role="alert">{diagnostic(t(error))}</p>}
        </div>;
}

export default function Compensation({
  workspace,
  onClose,
  onApply,
  busy,
  onResetResidual,
  onPreviewSpectralDraft,
  onApplySpectralDraft,
  onApplyResidualEdit,
  backendError = "",
  onPreviewWorkspace,
  onApplyMainDraft,
  specimenOwner,
  initialTab = "spillover",
  initialCell,
}: {
  specimenOwner?:MainSpecimenOwner;
  initialTab?:MatrixTab;
  initialCell?:QuickCell;
  workspace: Workspace;
  onClose: () => void;
  onApply: (input: CompensationInput) => Promise<boolean>;
  busy: boolean;
  onResetResidual: () => Promise<void>;
  onApplyResidualEdit?: (input:ApplyResidualEdit) => Promise<boolean>;
  onPreviewSpectralDraft?: (input:SpectralDraftRequest) => Promise<SpectralDraftPreview>;
  onApplySpectralDraft?: (input:SpectralDraftRequest) => Promise<boolean>;
  backendError?: string;
  onPreviewWorkspace?:(preview:MainCompensationPreview|null)=>void;
  onApplyMainDraft?:(input:MainCompensationRequest)=>Promise<boolean>;
}) {
  const { t, diagnostic, locale } = useI18n();
  const zh=locale==='zh-CN';
  const originalSample = workspace.samples.find((s) => s.id === (specimenOwner?.source_id??workspace.active_id))!;
  const openingKey = !specimenOwner && initialTab === "spillover"
    ? quickCellKey(originalSample, initialCell) : undefined;
  const [selectedCell,selectCell]=useState(openingKey ?? "");
  const editor = useRef<HTMLElement>(null);
  const [atStart, setAtStart] = useState(false);
  const [compactPreview, setCompactPreview] = useState(false);
  const [showChannels, setShowChannels] = useState(false);
  const openingTable = useRef<HTMLDivElement>(null);
  const located = useRef(false);
  const sampleName = originalSample.display_name || originalSample.name;
  const modern=!!onPreviewWorkspace&&!!onApplyMainDraft;
  const [mainOpening,setMainOpening]=useState(modern),[mainBase,setMainBase]=useState<string|null>(null),[mainError,setMainError]=useState('');
  const [mainPreviewEnabled,setMainPreviewEnabled]=useState(false),[mainPreviewPending,setMainPreviewPending]=useState(false),[hasProjection,setHasProjection]=useState(false);
  const [draftRevision,setDraftRevision]=useState(0);const openingRestore=useRef(false),mainToggleGeneration=useRef(0),mainToggling=useRef(false);
  const mainAlive=useRef(false),mainOpenGeneration=useRef(0),mainPrepareGeneration=useRef(0),projectionCallback=useRef(onPreviewWorkspace);projectionCallback.current=onPreviewWorkspace;
  const [modeCapabilities,setModeCapabilities]=useState<MainCompensationModes|null>(null),[modeValues,setModeValues]=useState<MainModeValues>({link:null,auto_calculate:null}),[modePending,setModePending]=useState(false),[modeError,setModeError]=useState('');
  const modeValuesRef=useRef<MainModeValues>({link:null,auto_calculate:null}),modeOpening=useRef<MainCompensationModes|null>(null),modeGeneration=useRef(0),modeAction=useRef<Promise<MainModeResolution|null>|null>(null),everPreviewed=useRef(false);
  const modeDraft=useRef<MainModeDraft|null>(null);
  if(!modeDraft.current)modeDraft.current=new MainModeDraft(bridge.resolveMainCompensationMode,result=>{if(mainAlive.current){modeValuesRef.current={link:result.link,auto_calculate:result.auto_calculate};setModeValues(modeValuesRef.current);}},value=>{if(mainAlive.current)setModePending(value);},message=>{if(mainAlive.current)setModeError(message);});
  const acceptedProjection=useRef<MainCompensationPreview|null>(null);
  const mainDraft=useRef<MainCompensationDraft|null>(null);
  if(!mainDraft.current)mainDraft.current=new MainCompensationDraft(bridge.previewMainCompensationDraft,value=>{if(mainAlive.current){acceptedProjection.current=value;setHasProjection(!!value);if(value)everPreviewed.current=true;projectionCallback.current?.(value);}},message=>{if(mainAlive.current)setMainError(message);},value=>{if(mainAlive.current)setMainPreviewPending(value);});
  const invalidateProjection=()=>{mainPrepareGeneration.current++;mainDraft.current!.invalidate();};
  const changed=()=>{openingRestore.current=false;modeDraft.current!.invalidate();invalidateProjection();setDraftRevision(value=>value+1);};
  const openMainDraft=async()=>{const generation=++mainOpenGeneration.current;setMainOpening(true);setMainError('');try{const result=await bridge.openMainCompensationDraft(originalSample.id,specimenOwner?.node_id);if(!mainAlive.current||generation!==mainOpenGeneration.current)return;const modes=await bridge.mainCompensationModes(originalSample.id,result.base,specimenOwner?.node_id);if(mainAlive.current&&generation===mainOpenGeneration.current){modeOpening.current=modes;setModeCapabilities(modes);modeValuesRef.current=openingMainModes(modes);setModeValues(modeValuesRef.current);mainDraft.current!.open(result);setMainBase(result.base);}}catch(cause){if(mainAlive.current&&generation===mainOpenGeneration.current)setMainError(cause instanceof Error?cause.message:String(cause));}finally{if(mainAlive.current&&generation===mainOpenGeneration.current)setMainOpening(false);}};
  useEffect(()=>{mainAlive.current=true;if(modern)void openMainDraft();return()=>{mainAlive.current=false;modeGeneration.current++;modeAction.current=null;modeDraft.current!.invalidate(false);mainToggleGeneration.current++;mainOpenGeneration.current++;mainPrepareGeneration.current++;mainDraft.current!.cancel();};},[]);
  const unified=!!originalSample.compensation_palette?.frozen&&!!onPreviewSpectralDraft&&!!onApplySpectralDraft;
  const [preview,setPreview]=useState<SpectralDraftPreview|null>(null);
  const [operations,setOperations]=useState<SpectralDraftOperation[]>([]);
  const [sourceImportOpen,setSourceImportOpen]=useState(false);
  const sourceImportWasOpen=useRef(false);
  useEffect(()=>{if(sourceImportWasOpen.current&&!sourceImportOpen)document.querySelector<HTMLButtonElement>('[data-native-import-open]')?.focus();sourceImportWasOpen.current=sourceImportOpen;},[sourceImportOpen]);
  const [previewPending,setPreviewPending]=useState(false),[draftError,setDraftError]=useState('');
  const [applying,setApplying]=useState(false),applyLock=useRef(false);
  const [cellPending,setCellPending]=useState(false),[clipboardPending,setClipboardPending]=useState(false),[clipboardError,setClipboardError]=useState('');
  const previewGeneration=useRef(0),previewLock=useRef(false);
  useEffect(()=>()=>{previewGeneration.current++;},[]);
  const sample=preview?{...originalSample,compensation_state:preview.model,compensation_palette:preview.palette,residual_edit_sources:preview.residual_edit_sources,channels:[...originalSample.original_channels,...(preview.model.source_channels??[])]}:originalSample;
  const actionLocked=busy||previewPending||applying||(modern&&(mainOpening||!mainBase));
  const locked=actionLocked||cellPending||clipboardPending||modePending;
  const matrixLocked=locked||modeValues.auto_calculate===true;
  const [base]=useState(()=>structuredClone({model:originalSample.compensation_state!,palette:originalSample.compensation_palette!,acquisition_calibration:originalSample.acquisition_calibration??null}));
  // Resolve alternative source availability without changing the accepted model.
  // An empty operation list is a read-only preview; Apply still requires an edit.
  useEffect(()=>{
    if(!unified)return;
    const generation=++previewGeneration.current;
    previewLock.current=true;setPreviewPending(true);
    void onPreviewSpectralDraft!({sample_id:originalSample.id,base,operations:[]}).then(result=>{
      if(generation===previewGeneration.current)setPreview(result);
    },cause=>{
      if(generation===previewGeneration.current)setDraftError(cause instanceof Error?cause.message:String(cause));
    }).finally(()=>{
      if(generation===previewGeneration.current){previewLock.current=false;setPreviewPending(false);}
    });
  },[]);
  const state = sample.compensation_state,
    spectral = !!state && state.method !== "compensation";
  const inactiveOutputs=spectralOutputsInactive(state);
  const [matrixView,setMatrixView]=useState<'detectors'|'parameters'>(openingKey ? 'parameters' : 'detectors');
  const [detectorLayout,setDetectorLayout]=useState<DetectorMatrixLayout|null>(null),[layoutError,setLayoutError]=useState(''),[layoutLoading,setLayoutLoading]=useState(false);
  const [detectorEdit,setDetectorEdit]=useState<{key:string;text:string;initial:string}|null>(null);
  useEffect(()=>{if(spectral)return;let active=true;setLayoutLoading(true);setLayoutError('');
    bridge.detectorMatrixLayout(sample.id).then(layout=>{if(active)setDetectorLayout(layout);},cause=>{if(active)setLayoutError(cause instanceof Error?cause.message:String(cause));}).finally(()=>{if(active)setLayoutLoading(false);});
    return()=>{active=false;};
  },[sample.id,spectral]);
  const controlSpecimen=workspace.spectral_specimens?.find(item=>item.id===sample.spectral_control?.specimen_id);
  const controlMember=controlSpecimen?.config.members.find(item=>item.sample_id===sample.id);
  const canEditSource=(channel:number)=>!spectral||(sample.residual_edit_sources !== undefined
    ? sample.residual_edit_sources.includes(sample.channels[channel]?.name)
    : !sample.spectral_control||!!controlMember?.own_sources.includes(sample.channels[channel]?.name));
  const sameBasis=(source:number,target:number)=>residualPairAllowed(state,source,target,residualChannels(sample).map(index=>sample.channels[index].name),sample.spectral_control?sample.spectral_control.source_model??null:undefined);
  const partialOwnership=spectral&&!!sample.spectral_control&&residualChannels(sample).some(channel=>!canEditSource(channel));
  const eligible = sample.channels
    .map((c, i) => ({ c, i }))
    .filter(({ c }) => fluorescenceEligibility(c) !== "excluded")
    .map(({ i }) => i);
  const [channels, setChannels] = useState(
    spectral ? residualChannels(sample) : (state?.channels ?? eligible),
  );
  const asPercent=spectral?matrixToPercent:spilloverPercents;
  const [cells, setCells] = useState<string[][]>(() =>
    state
      ? asPercent(
          spectral
            ? (state.residual_matrix ??
                residualChannels(sample).map((_, i) =>
                  residualChannels(sample).map((__, j) => (i === j ? 1 : 0)),
                ))
            : state.matrix,
        ).map((row) => row.map(String))
      : eligible.map((_, i) =>
          eligible.map((__, j) => (i === j ? "100" : "0")),
        ),
  );
  const acceptedNames=channels.map(index=>sample.channels[index].name);
  const editableSources=sample.residual_edit_sources??[];
  const [restoreBaseline]=useState(()=>({names:[...acceptedNames],channels:[...channels],cells:cells.map(row=>[...row])}));
  // Restore is available only when the effective reference is this local donor.
  // Imported controls can deliberately disable the automatic self-source rule.
  const canRestoreSource=(name:string)=>{
    if(!sample.spectral_control)return true;
    if(!controlMember?.own_sources.includes(name))return false;
    const source=controlSpecimen?.config.sources.find(item=>item.source_name===name);
    if(!source)return false;
    const selected=memberReferenceSelection(controlMember,source);
    return selected.kind==='control'&&selected.sample_id===sample.id;
  };
  const frozen=sample.compensation_palette?.frozen;
  const initialRestoreSources=frozen?.sources.filter(source=>source.options.some(option=>option.id===frozen.selected[source.name]&&option.values!=null)).map(source=>source.name)??[];
  const restoreSources=unified?(preview?.residual_restore_sources??initialRestoreSources):(sample.residual_edit_sources??acceptedNames.filter((_,index)=>canEditSource(channels[index]))).filter(canRestoreSource);
  const families=residualFamilies(acceptedNames,[...editableSources,...restoreSources]);
  const [family,setFamily]=useState<ResidualFamily>(()=>families[0]??'other');
  const [clearSources,setClearSources]=useState<string[]>([]);
  const canClear=spectral&&(unified||!!onApplyResidualEdit)&&sample.residual_edit_sources!==undefined;
  const canRestore=spectral;
  const stageRestore=()=>{
    if(unified){void transition({kind:'restore',family});return;}
    if(locked||advanced)return;
    clipboardDraft.current?.clear();setClipboardError('');
    const draft=restoreResidualDraft(cells,acceptedNames,restoreSources,family,restoreBaseline,clearSources);
    setCells(draft.cells);setClearSources(draft.clearSources);setError('');changed();
  };
  const stageClear=()=>{
    if(unified){void transition({kind:'clear',family});return;}
    clipboardDraft.current?.clear();setClipboardError('');
    const draft=clearResidualDraft(cells,acceptedNames,editableSources,family,clearSources);
    setCells(draft.cells);setClearSources(draft.clearSources);setError('');changed();
  };
  const [csv, setCsv] = useState(""),
    [advanced, setAdvanced] = useState(false),
    [error, setError] = useState("");
  const [acceptedModel]=useState(()=>structuredClone(originalSample.compensation_state));
  const ordinaryExact=useRef<CompensationInput|null>(spectral?null:{channels:[...channels],matrix:state?.matrix??channels.map((_,r)=>channels.map((__,c)=>r===c?1:0)),method:'compensation'});
  const spectralExact=useRef<{names:string[];matrix:number[][]}|null>(spectral?{names:acceptedNames,matrix:state!.residual_matrix??channels.map((_,r)=>channels.map((__,c)=>r===c?1:0))}:null);
  const cellFeedback=useMatrixCellFeedback(index=>sample.channels[index]?.name??String(index));
  // Cell validation publishes the new model first. React can paint before the
  // effect below starts resolving its mode, which briefly disables all cells.
  const awaitingCellMode=useRef(false);
  const cellDraft=useRef<MatrixCellDraft<CompensationInput>|null>(null);
  if(!cellDraft.current)cellDraft.current=new MatrixCellDraft((model,cause)=>{ordinaryExact.current=model;setDetectorEdit(null);setCells(asPercent(model.matrix).map(row=>row.map(String)));setDraftError(cause??'');setError('');if(!cause){
    awaitingCellMode.current=true;
    changed();
  }},setCellPending);
  const clipboardDraft=useRef<MatrixClipboardDraft<MatrixClipboardResult>|null>(null);
  if(!clipboardDraft.current)clipboardDraft.current=new MatrixClipboardDraft(result=>{
    cellDraft.current?.cancel();
    if(result.model.method==='compensation')ordinaryExact.current={...result.model,weights:result.model.weights??undefined};
    else spectralExact.current={names:result.model.source_channels?.map(channel=>channel.name)??acceptedNames,matrix:result.model.residual_matrix!};
    setDetectorEdit(null);setCells(asPercent(result.model.method==='compensation'?result.model.matrix:result.model.residual_matrix!).map(row=>row.map(String)));setDraftError('');setClipboardError('');setError('');changed();
  },setClipboardPending,setClipboardError);
  useEffect(()=>()=>{cellDraft.current?.cancel(false);clipboardDraft.current?.clear(false);},[]);
  const gridRef=useRef<HTMLDivElement>(null);
  const restoreBeforeCell=useRef(false);
  // Escape first reverts just the pending cell. The frame's unsaved-changes
  // guard remains in charge when there is no unconfirmed text.
  useEffect(()=>{
    const discard=(event: KeyboardEvent)=>{
      const draft=cellDraft.current!;
      if(event.key!=='Escape'||event.isComposing||!draft.modified||
        !(event.target instanceof HTMLInputElement)||!gridRef.current?.contains(event.target))return;
      const baseline=draft.baseline;
      if(!baseline)return;
      event.preventDefault();
      event.stopImmediatePropagation();
      draft.cancel();
      setCells(asPercent(baseline.matrix).map(row=>row.map(String)));
      setDetectorEdit(null);
      openingRestore.current=restoreBeforeCell.current;
      setDraftRevision(rev=>rev+1);
    };
    window.addEventListener('keydown',discard,true);
    return ()=>window.removeEventListener('keydown',discard,true);
  },[]);
  const beginCell=(source:number,target:number,text?:string,scope:'detector'|'parameter'='parameter')=>{
    if(spectral||matrixLocked||advanced)return;
    const baseline=exactCellMatrix(cells,cellBaseline(ordinaryExact.current,channels),true);
    if(!baseline)return;
    clipboardDraft.current?.clear();setClipboardError('');cellFeedback.clear();
    restoreBeforeCell.current=openingRestore.current;
    cellDraft.current!.begin({channels:[...channels],matrix:baseline,method:'compensation'},text??cells[source][target],0,800,
      async(model,percent)=>{const {model:result}=await cellFeedback.review(bridge.resolveMatrixCellSequence({sample_id:sample.id,expected_model:acceptedModel,model,source:channels[source],target:channels[target],percent,scope}));return {channels:result.channels,matrix:result.matrix,method:'compensation'};});
    setDraftError('');
  };
  const confirmCell=()=>cellDraft.current!.confirm();
  const detectorIndices=new Map(channels.map((index,position)=>[index,position]));
  const detectors=detectorsInMatrix(detectorLayout,detectorIndices),detectorNames=detectorDisplayNames(detectors);
  const detectorMatrix=exactCellMatrix(cells,cellBaseline(ordinaryExact.current,channels),true);
  const [inverse,setInverse]=useState<CompensationInverse|null>(()=>openingInverse(originalSample,initialTab,detectorMatrix));
  // Comparisons always use the complete parameter basis. Leaving comparison
  // returns to the user's previous view without normalizing detector fallbacks.
  const [compareTo,setCompareTo] = useState<string | null>(null);
  const comparing = compareTo !== null && !spectral && !advanced;
  const collapsed=!comparing&&!spectral&&!advanced&&matrixView==='detectors'&&!!detectors.length&&!layoutError;
  const beginDetectorCell=(source:number,target:number,key:string,text:string)=>{beginCell(source,target,text,'detector');setDetectorEdit({key,text,initial:text});};
  const editDetectorCell=(source:number,target:number,key:string,text:string,initial:string)=>{openingRestore.current=false;modeDraft.current!.invalidate();invalidateProjection();if(!cellDraft.current!.editing)beginDetectorCell(source,target,key,initial);cellDraft.current!.change(text);setDetectorEdit(previous=>({key,text,initial:previous?.key===key?previous.initial:initial}));};
  const close=()=>{modeGeneration.current++;modeAction.current=null;modeDraft.current!.invalidate();mainToggleGeneration.current++;mainOpenGeneration.current++;invalidateProjection();mainDraft.current!.cancel();clipboardDraft.current?.clear();setClipboardError('');cellDraft.current?.cancel();cellFeedback.clear();onClose();};
  const toggle = (index: number) => {
    changed();
    clipboardDraft.current?.clear();setClipboardError('');
    cellDraft.current?.cancel();cellFeedback.clear();setDetectorEdit(null);
    const next = channels.includes(index)
      ? channels.filter((i) => i !== index)
      : [...channels, index].sort((a, b) => a - b);
    setCells(
      next.map((source) =>
        next.map((target) => {
          const s = channels.indexOf(source),
            t = channels.indexOf(target);
          return s >= 0 && t >= 0
            ? cells[s][t]
            : source === target
              ? "100"
              : "0";
        }),
      ),
    );
    setChannels(next);
    setAdvanced(false);
  };
  const setCell = (source: number, target: number, value: string) => {
    openingRestore.current=false;modeDraft.current!.invalidate();invalidateProjection();
    clipboardDraft.current?.clear();setClipboardError('');
    if(!spectral){if(!cellDraft.current!.editing)beginCell(source,target);cellDraft.current!.change(value);}
    setCells((rows) =>
      rows.map((row, s) =>
        s === source
          ? row.map((cell, t) => (t === target ? value : cell))
          : row,
      ),
    );
  };
  const trustedMatrix=()=>spectral
    ? (JSON.stringify(spectralExact.current?.names)===JSON.stringify(acceptedNames)?spectralExact.current?.matrix:state?.residual_matrix??undefined)
    : (cellBaseline(ordinaryExact.current,channels));
  const exactResidual=(rows:number[][])=>exactCellMatrix(rows.map(row=>row.map(String)),trustedMatrix(),true)??percentToMatrix(rows);
  const readRows = (confirmedCells=cells):number[][]|null => {
    let rows: number[][];
    if (advanced) {
      rows = csv
        .trim()
        .split(/\n+/)
        .map((row) =>
          row
            .trim()
            .split(/[,;\t ]+/)
            .map((value) => (value === "" ? NaN : Number(value))),
        );
    } else
      rows = confirmedCells.map((row) =>
        row.map((value) => (value.trim() === "" ? NaN : Number(value))),
      );
    if (
      (!channels.length&&!clearSources.length&&!unified) ||
      rows.length !== channels.length ||
      rows.some(
        (row, i) =>
          row.length !== channels.length ||
          row.some(
            (n, j) =>
              !Number.isFinite(n) ||
              (!( !advanced && matrixClipboardTrustedPercent(n,i,j,trustedMatrix())) && i !== j &&
                (n < (spectral ? -99 : 0) || n > (spectral ? 99 : 800))),
          ),
      )
    ) {
      setError("signal.matrixError");
      return null;
    }
    if (spectral && state?.residual_full_matrix && advanced && rows.some((row,i)=>row[i]!==Number(cells[i]?.[i]))) {
      setError("paired.savedDiagonalReadOnly");
      return null;
    }
    if (rows.some((row, i) => row[i] !== 100 && !(spectral&&state?.residual_full_matrix&&advanced&&row[i]===Number(cells[i]?.[i])) && (advanced||!matrixClipboardTrustedPercent(row[i],i,i,trustedMatrix())))) {
      setError("signal.diagonalError");
      return null;
    }
    if(spectral&&rows.some((row,i)=>row.some((value,j)=>!sameBasis(i,j)&&value!==0))){setError("paired.crossResidual");return null;}
    setError("");
    return rows;
  };
  const matrixDirty=advanced||JSON.stringify(cells.map(row=>row.map(value=>value.trim()===''?NaN:Number(value))))!==JSON.stringify(asPercent(state?.residual_matrix??channels.map((_,i)=>channels.map((__,j)=>i===j?1:0))));
  const flushMatrix=(rows:number[][])=>{const matrix=exactResidual(rows);return advanced||JSON.stringify(matrix)!==JSON.stringify(state?.residual_matrix??channels.map((_,r)=>channels.map((__,c)=>r===c?1:0)))?appendSpectralOperation(operations,{kind:'residual',source_names:acceptedNames,matrix}):operations;};
  const transition=async(operation:SpectralDraftOperation,propagateError=false)=>{
    if(!unified||previewLock.current||applyLock.current||busy||clipboardPending){if(propagateError)throw new Error('The parent editor is busy. Retry after the current operation finishes');return;}
    clipboardDraft.current?.clear();setClipboardError('');
    const rows=readRows();if(!rows){if(propagateError)throw new Error('The parent residual matrix has invalid pending values');return;}
    const next=appendSpectralOperation(flushMatrix(rows),operation);
    const generation=++previewGeneration.current;previewLock.current=true;setPreviewPending(true);setDraftError('');
    try{
      const result=await onPreviewSpectralDraft!({sample_id:sample.id,base,operations:next});
      if(generation!==previewGeneration.current){if(propagateError)throw new Error('The parent editor changed before the import preview completed');return;}
      setOperations(next);setPreview(result);changed();
      const names=result.model.source_channels?.map(source=>source.name)??[];
      spectralExact.current={names,matrix:result.model.residual_matrix??names.map((_,r)=>names.map((__,c)=>r===c?1:0))};
      setChannels(names.map((_,i)=>originalSample.original_channels.length+i));
      setCells(asPercent(result.model.residual_matrix??names.map((_,i)=>names.map((__,j)=>i===j?1:0))).map(row=>row.map(String)));
      setAdvanced(false);setCsv('');
      const nextFamilies=residualFamilies(names,[...result.residual_edit_sources,...result.residual_restore_sources]);
      if(!nextFamilies.includes(family))setFamily(nextFamilies[0]??'other');
    }catch(value){if(generation===previewGeneration.current)setDraftError(value instanceof Error?value.message:String(value));if(propagateError)throw value;}
    finally{if(generation===previewGeneration.current){previewLock.current=false;setPreviewPending(false);}}
  };
  const changeReferences=(draft:CopiedReferenceDraft,action:CopiedReferenceAction)=>{
    void transition(copiedReferenceOperation(draft,action));
  };
  const ordinaryChange=(result:MainModeResolution):MainCompensationChange=>({kind:'ordinary',model:result.model,link:result.link,auto_calculate:result.auto_calculate});
  const prepareChange=async(confirm=true,resolveModes=true):Promise<MainCompensationChange|null>=>{
    const lifetime=modeGeneration.current;
    if(resolveModes&&modeAction.current){const result=await modeAction.current;return result&&mainAlive.current&&lifetime===modeGeneration.current?ordinaryChange(result):null;}
    const clipboard=await clipboardDraft.current!.wait();if(!clipboard.ok)return null;
    const confirmed=!spectral&&!advanced&&confirm?
      await (applyLock.current ? confirmCell() : cellDraft.current!.confirmForPaste()):{ok:true,model:undefined};if(!confirmed.ok||(modern&&(!mainAlive.current||lifetime!==modeGeneration.current)))return null;
    if(openingRestore.current)return {kind:'restore'};
    const pasted=!advanced?clipboard.result?.model:undefined;
    const rows=readRows(confirmed.model?asPercent(confirmed.model.matrix).map(row=>row.map(String)):pasted?asPercent(spectral?pasted.residual_matrix!:pasted.matrix).map(row=>row.map(String)):cells);if(!rows)return null;
    if(unified)return {kind:'spectral',draft:{sample_id:sample.id,base,operations:flushMatrix(rows)}};
    if(spectral)return {kind:'residual',residual_matrix:exactResidual(rows),clear_sources:[...clearSources]};
    const model=confirmed.model??(pasted?{...pasted,weights:pasted.weights??undefined}:undefined)??{channels,matrix:advanced?percentToMatrix(rows):exactCellMatrix(cells,cellBaseline(ordinaryExact.current,channels),true)??percentToMatrix(rows),method:'compensation' as const};
    const exact={...model,weights:model.weights??null};
    if(modern&&mainBase&&resolveModes){const result=await modeDraft.current!.resolve({sample_id:sample.id,base:mainBase,...(specimenOwner?{specimen_node_id:specimenOwner.node_id}:{}),model:exact,...modeValuesRef.current,action:'edit'});return result?ordinaryChange(result):null;}
    return {kind:'model',model:exact};
  };
  const publishCurrentPreview=async(confirm=false)=>{
    // Enter and Tab can focus an untouched cell before the committed preview is published.
    const draft = cellDraft.current!;
    if (applyLock.current || modeAction.current || (!confirm && (draft.active || (single ? draft.modified : draft.editing)))) return;
    const generation=++mainPrepareGeneration.current;mainDraft.current!.invalidate();
    const change=await prepareChange(confirm);
    if(change&&mainAlive.current&&!applyLock.current&&generation===mainPrepareGeneration.current&&mainPreviewEnabled)mainDraft.current!.update(change);
  };
  useEffect(()=>{
    // Hold the requested focus through the gap before modeDraft.active becomes
    // true. Preserve cancellation on a newer click, key press or window blur.
    const waitForCell=awaitingCellMode.current;
    const publish=modern&&mainBase&&!mainToggling.current;
    if(!publish){awaitingCellMode.current=false;return;}
    const pending=publishCurrentPreview();
    if(!waitForCell)return;
    let current=true;
    void pending.finally(()=>{if(current)awaitingCellMode.current=false;});
    return ()=>{current=false;};
  },[draftRevision,mainBase,mainPreviewEnabled]);
  const toggleMainPreview=async(enabled:boolean)=>{
    const generation=++mainToggleGeneration.current;setMainPreviewEnabled(enabled);mainPrepareGeneration.current++;mainDraft.current!.setEnabled(false);
    if(!enabled){mainToggling.current=false;return;}
    if (!spectral && !specimenOwner && !hasProjection) {
      const plot = editor.current?.closest(".workbench")?.querySelector(".plot-tile.active");
      setAtStart(previewAtStart(plot?.getBoundingClientRect(), window.innerWidth, window.innerHeight));
    }
    mainToggling.current=true;
    try{const change=await prepareChange();if(!mainAlive.current||generation!==mainToggleGeneration.current)return;
      if(change){mainDraft.current!.update(change);mainDraft.current!.setEnabled(true);}else setMainPreviewEnabled(false);
    }finally{if(generation===mainToggleGeneration.current)mainToggling.current=false;}
  };
  const changeMode=(action:'link'|'automatic',checked:boolean)=>{
    if(locked||!mainBase||spectral)return;
    const generation=++modeGeneration.current;invalidateProjection();modeDraft.current!.invalidate();setModeError('');
    const task=(async()=>{await Promise.resolve();const change=await prepareChange(true,false);if(!change||!mainAlive.current||generation!==modeGeneration.current)return null;
      const model=change.kind==='model'||change.kind==='ordinary'?change.model:change.kind==='restore'&&ordinaryExact.current?{...ordinaryExact.current,weights:ordinaryExact.current.weights??null}:null;if(!model)return null;
      const intent={...modeValuesRef.current,...(action==='link'?{link:checked}:{auto_calculate:checked})};
      const result=await modeDraft.current!.resolve({sample_id:sample.id,base:mainBase,...(specimenOwner?{specimen_node_id:specimenOwner.node_id}:{}),model,...intent,action});
      if(!result||!mainAlive.current||generation!==modeGeneration.current)return null;
      clipboardDraft.current!.clear();cellDraft.current!.cancel();cellFeedback.clear();setDetectorEdit(null);setAdvanced(false);setCsv('');setError('');setDraftError('');setClipboardError('');
      ordinaryExact.current={...result.model,weights:result.model.weights??undefined};setChannels([...result.model.channels]);setCells(asPercent(result.model.matrix).map(row=>row.map(String)));openingRestore.current=false;
      mainDraft.current!.update(ordinaryChange(result),checked&&!(specimenOwner&&action==='link'));
      return result;
    })();modeAction.current=task;void task.finally(()=>{if(modeAction.current===task)modeAction.current=null;});
  };
  const resetOrdinaryDraft=(restore:boolean)=>{
    if(actionLocked||cellPending||clipboardPending||(!restore&&modeValues.auto_calculate===true))return;
    modeGeneration.current++;modeAction.current=null;modeDraft.current!.invalidate();setModeError('');
    invalidateProjection();clipboardDraft.current!.clear();cellDraft.current!.cancel();cellFeedback.clear();setDetectorEdit(null);
    setAdvanced(false);setCsv('');setClearSources([]);setError('');setDraftError('');setClipboardError('');setMainError('');
    if(restore){
      if(modeOpening.current){modeValuesRef.current=openingMainModes(modeOpening.current);setModeValues(modeValuesRef.current);}
      const nextChannels=[...restoreBaseline.channels],matrix=acceptedModel?.matrix??nextChannels.map((_,r)=>nextChannels.map((__,c)=>r===c?1:0));
      ordinaryExact.current={channels:nextChannels,matrix:structuredClone(matrix),method:'compensation'};setChannels(nextChannels);setCells(asPercent(matrix).map(row=>row.map(String)));openingRestore.current=true;
    }else{
      const change=clearedMainCompensation(channels);if(change.kind!=='model')return;
      ordinaryExact.current={...change.model,weights:undefined};setCells(asPercent(change.model.matrix).map(row=>row.map(String)));openingRestore.current=false;
    }
    setDraftRevision(value=>value+1);
  };
  const submit = async ():Promise<boolean> => {
    if(actionLocked||previewLock.current||applyLock.current)return false;
    applyLock.current=true;setApplying(true);invalidateProjection();
    try {
      const change=await prepareChange();if(!change)return false;invalidateProjection();setDraftError('');
      if(modern&&mainBase){const request=await mainDraft.current!.finalRequest(change.kind==='ordinary'?{...change,finalize:everPreviewed.current}:change);return request&&mainAlive.current?await onApplyMainDraft!(request):false;}
      if(change.kind==='spectral')return !change.draft.operations.length||await onApplySpectralDraft!(change.draft);
      if(change.kind==='residual')return clearSources.length&&onApplyResidualEdit?await onApplyResidualEdit({sample_id:sample.id,residual_matrix:change.residual_matrix,clear_sources:change.clear_sources}):await onApply({...state!,weights:state!.weights??undefined,residual_matrix:change.residual_matrix});
      if(change.kind==='restore')return await onApply(ordinaryExact.current!);
      return await onApply({...change.model,weights:change.model.weights??undefined});
    }catch(cause){setDraftError(cause instanceof Error?cause.message:String(cause));return false;}
    finally{applyLock.current=false;setApplying(false);}
  };
  const displayedPositions=visibleMatrixPositions(sample,channels);
  const parameterKey=(source:number,target:number)=>'parameter:'+source+':'+target;
  const sliderCell=(()=>{
    const matrix=detectorMatrix??cellDraft.current!.baseline?.matrix;
    if(spectral||advanced||inverse||!matrix)return null;
    const entries=collapsed?detectors:displayedPositions;
    let first=null;
    for(const source of entries) for(const target of entries){
      if(source===target)continue;
      if('parameters' in source && 'parameters' in target && detectorLayout){
        const key=detectorCellKey(source,target);
        if(first&&key!==selectedCell)continue;
        const pair=detectorCellPair(source,target,detectorLayout,detectorIndices);
        if(!pair)continue;
        const label=detectorNames.get(source.id)+' → '+detectorNames.get(target.id);
        const saved=editablePercent(detectorCellRatio(source,target,matrix,detectorIndices));
        const field=sliderPercent(detectorEdit?.key===key?detectorEdit.text:undefined,saved);
        const cell={key,label,...field,row:source.id,col:target.id,source:pair.source,target:pair.target};
        if(!selectedCell||selectedCell===key)return cell;
        first??=cell;
      }else if('position' in source && 'position' in target){
        const key=parameterKey(source.index,target.index);
        if(first&&key!==selectedCell)continue;
        const s=source.position,c=target.position;
        if(!sameBasis(s,c)||!canEditSource(source.index))continue;
        const label=acceptedNames[s]+' → '+acceptedNames[c];
        const saved=cellDraft.current!.baseline?.matrix[c][s]??matrix[c][s];
        const cell={key,label,row:source.index,col:target.index,...sliderPercent(cells[s][c],saved*100),source:s,target:c};
        if(!selectedCell||selectedCell===key)return cell;
        first??=cell;
      }
    }
    // A plot may include a parameter outside the accepted matrix. Do not
    // silently select a different pair or add a channel merely by opening it.
    return selectedCell === openingKey && matrixView === "parameters" ? null : first;
  })();
  useEffect(() => {
    if (!openingKey || located.current || mainOpening || sliderCell?.key !== openingKey) return;
    const active = openingTable.current?.querySelector<HTMLElement>("td[data-spillover-active]");
    if (!active) return;
    located.current = true;
    // Focus would start a draft edit while the user is just inspecting.
    active.scrollIntoView({block:"nearest", inline:"center"});
  }, [openingKey, mainOpening, sliderCell?.key]);
  // Focus scrolling does not account for the frozen row and column headers.
  // Scroll just the table when changing cells or resizing the preview panel.
  useEffect(() => {
    if (spectral || specimenOwner || !sliderCell) return;
    const active = gridRef.current?.querySelector<HTMLElement>("td[data-spillover-active]");
    const viewport = active?.closest<HTMLElement>(".matrix-table-scroll");
    if (!active || !viewport) return;
    const reveal = () => {
      if (!viewport.clientWidth || !viewport.clientHeight) return;
      const item = active.getBoundingClientRect();
      const box = viewport.getBoundingClientRect();
      const corner = viewport.querySelector("thead th")!.getBoundingClientRect();
      const right = box.left + viewport.clientLeft + viewport.clientWidth;
      const bottom = box.top + viewport.clientTop + viewport.clientHeight;
      if (item.left < corner.right) viewport.scrollLeft -= Math.ceil(corner.right - item.left);
      else if (item.right > right) viewport.scrollLeft += Math.ceil(item.right - right);
      if (item.top < corner.bottom) viewport.scrollTop -= Math.ceil(corner.bottom - item.top);
      else if (item.bottom > bottom) viewport.scrollTop += Math.ceil(item.bottom - bottom);
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [spectral, specimenOwner, sliderCell?.key, comparing]);
  const commitSlider=(value:number)=>{
    if(!sliderCell||sliderCell.invalid||matrixLocked||cellDraft.current!.active||!detectorMatrix)return;
    const {source,target,key}=sliderCell;
    // Exactly one existing cell transaction per drag, including detector pulse
    // propagation, preview invalidation, retry prompts and accepted-state checks.
    if(collapsed)editDetectorCell(source,target,key,String(value),String(sliderCell.value));
    else setCell(source,target,String(value));
    void confirmCell();
  };
  // A typed value and the next nudge or drag are one edit of the same
  // coefficient. Do not let the first blur disable and swallow that gesture.
  const finishEdit=()=>cellDraft.current!.confirmForPaste();
  const leaveOrdinaryCell=(next:EventTarget|null)=>{
    if(next instanceof HTMLInputElement && next.closest('.ordinary-slider'))return;
    void finishEdit();
  };
  const matrixMounted=()=>mainAlive.current&&!applyLock.current;
  const modeSettling=()=>awaitingCellMode.current||!!modeDraft.current?.active;
  const handleMatrixPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    if(spectral||matrixLocked||advanced||event.defaultPrevented||event.button!==0)return;
    const input=document.activeElement, next=event.target;
    if(!(input instanceof HTMLInputElement)||!(next instanceof HTMLInputElement)||
       !event.currentTarget.contains(input)||input===next||next.disabled||!cellDraft.current!.modified)return;
    event.preventDefault();
    void moveToOrdinaryCell(input,next,finishEdit,matrixMounted,modeSettling);
  };
  const handleMatrixKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if(spectral||matrixLocked||advanced)return;
    if(event.key==='Enter'&&event.target instanceof HTMLInputElement){
      event.preventDefault();
      return moveToOrdinaryCell(event.target,event.target,confirmCell,matrixMounted,modeSettling);
    }
    return navigateOrdinaryMatrix(event,finishEdit,matrixMounted,modeSettling);
  };
  const showInverse=async()=>{
    if(spectral||locked||inverse)return;
    if(advanced){
      const rows=readRows();
      if(rows){
        const result=compensationInverse(percentToMatrix(rows));
        setInverse(result);
        // Pointer-down keeps focus until validation, so onBlur will not run.
        if(result.ok&&mainPreviewEnabled)changed();
      }
      return;
    }
    const generation=modeGeneration.current;
    const confirmed=await cellDraft.current!.confirmForPaste();
    if(!confirmed.ok||!mainAlive.current||generation!==modeGeneration.current||applyLock.current)return;
    setDetectorEdit(null);
    // Always use the full parameter operator, including hidden channels.
    setInverse(compensationInverse(sample.compensated && !state && !matrixDirty && !confirmed.model
      ? null : confirmed.model?.matrix??detectorMatrix));
  };
  const references = comparing ? workspace.samples.filter(other => other.id !== sample.id && canCopyMatrix(other)) : [];
  const reference = references.find(other => other.id === compareTo);
  const referenceModel = reference?.compensation_state;
  const comparison = (() => {
    if (!comparing || !detectorMatrix) return null;
    const draft = { labels: acceptedNames, matrix: detectorMatrix };
    if (compareTo === sample.id) {
      if (sample.compensated && !acceptedModel) return null;
      return spilloverComparison(draft, {
        labels: restoreBaseline.names,
        matrix: acceptedModel?.matrix ?? percentToMatrix(restoreBaseline.cells.map(row => row.map(Number))),
      });
    }
    if (!reference || !referenceModel) return null;
    return spilloverComparison(draft, {
      labels: referenceModel.channels.map(i => reference.channels[i]?.name),
      matrix: referenceModel.matrix,
    });
  })();
  const comparisonCell = (s: number, c: number) => {
    const value = comparison?.rows[s][c];
    if (!value) return null;
    const { before, difference } = value;
    return <small className="spillover-before" data-change={difference > 0 ? "up" : difference < 0 ? "down" : "same"}
      title={(zh ? '参照值 ' : 'Reference ') + before + '% · Δ ' + difference}>
      {formatNumber(before,comparisonDigits(value))}%{difference !== 0 && <b> {difference > 0 ? '+' : ''}{formatNumber(difference)}</b>}
    </small>;
  };
  const matrixAction = async (action: 'compare' | 'export') => {
    if (locked || spectral || advanced) return;
    if (action === 'compare' && comparing && (!channels.length || cellDraft.current!.rejected)) {
      setCompareTo(null);
      return;
    }
    if (!channels.length) return;
    const generation = modeGeneration.current;
    const confirmed = await cellDraft.current!.confirmForPaste();
    if (!confirmed.ok || !mainAlive.current || generation !== modeGeneration.current || applyLock.current) return;
    setDetectorEdit(null);
    if (action === 'compare') {
      setCompareTo(comparing ? null : sample.id);
      return;
    }
    const matrix = confirmed.model?.matrix ?? detectorMatrix;
    const csv = matrix && spilloverCsv({ labels: acceptedNames, matrix });
    if (csv) downloadCoefficientCsv(csv, "spillover-parameters-percent.csv");
    else setClipboardError('signal.clipboardInvalid');
  };
  const clipboardGrid:MatrixClipboardGrid=collapsed?{kind:'detector',ids:detectors.map(detector=>detector.id)}:{kind:'parameter',indices:displayedPositions.map(item=>item.index)};
  const currentClipboardModel=(confirmed?:CompensationInput):CompensationState|null=>{
    if(spectral){const residual=exactCellMatrix(cells,trustedMatrix(),true);return residual?{...state!,residual_matrix:residual}:null;}
    const matrix=confirmed?.matrix??exactCellMatrix(cells,trustedMatrix(),true);return matrix?{channels:[...channels],matrix,method:'compensation',weights:null}:null;
  };
  const clipboardCopy=(model:CompensationState|null):MatrixClipboardCopy=>({
    labels:collapsed?detectors.map(detector=>detectorNames.get(detector.id)!):displayedPositions.map(item=>acceptedNames[item.position]),
    values:!model?[]:collapsed?detectors.map(source=>detectors.map(target=>matrixClipboardPercent(detectorCellRatio(source,target,model.matrix,new Map(model.channels.map((index,position)=>[index,position])))))):displayedPositions.map(source=>displayedPositions.map(target=>matrixClipboardPercent((spectral?model.residual_matrix!:model.matrix)[target.position][source.position]))),
  });
  const pasteMatrix=async(text:string,row:number,column:number)=>{
    if(actionLocked||modePending||modeValues.auto_calculate===true||advanced||clipboardDraft.current!.active)return;
    const confirmation=!spectral?cellDraft.current!.confirmForPaste():Promise.resolve({ok:true,model:undefined});
    setClipboardError('');setDraftError('');setError('');
    await clipboardDraft.current!.run(async current=>{
      const confirmed=await confirmation;if(!current()||!confirmed.ok)return null;
      if(spectral&&!readRows())return null;
      const model=currentClipboardModel(confirmed.model);if(!model)return null;
      const result=await cellFeedback.review(bridge.resolveMatrixClipboard({sample_id:sample.id,expected_model:acceptedModel,model,paste:{grid:clipboardGrid,row,column,text},...(unified?{spectral_draft:{sample_id:sample.id,base,operations}}:{})}));
      return current()?result:null;
    });
  };
  const clipboardTools=useMatrixClipboardTools({copy:clipboardCopy(currentClipboardModel()),prepareCopy:async()=>{
    const previous=await clipboardDraft.current!.wait();if(!previous.ok)return null;
    const confirmed = spectral ? null : await cellDraft.current!.confirmForPaste();
    if (confirmed && !confirmed.ok) return null;
    return clipboardCopy(previous.result?.model??currentClipboardModel(confirmed?.model));
  },onPaste:pasteMatrix,copyDisabled:actionLocked||advanced,pasteDisabled:actionLocked||modePending||modeValues.auto_calculate===true||advanced||clipboardPending,scopeKey:JSON.stringify({sample:sample.id,grid:clipboardGrid})});
  const [template,setTemplate]=useState<{target:typeof originalSample;draft:CompensationState}>();
  const openTemplate=async()=>{
    if(matrixLocked||advanced||clipboardTools.reading||template)return;
    const generation=modeGeneration.current;
    const confirmed=await cellDraft.current!.confirmForPaste();
    if(!confirmed.ok||!mainAlive.current||generation!==modeGeneration.current||applyLock.current)return;
    setDetectorEdit(null);
    const draft=currentClipboardModel(confirmed.model);
    if(draft)setTemplate({target:originalSample,draft});
  };
  const stageTemplate=(value:CompensationState)=>{
    if(!template||template.target!==originalSample||matrixLocked||advanced||applyLock.current)return;
    clipboardDraft.current!.clear();cellDraft.current!.cancel();cellFeedback.clear();
    setDetectorEdit(null);setDraftError("");setClipboardError("");setModeError("");setMainError("");setError("");
    ordinaryExact.current={...value,weights:undefined};
    setCells(asPercent(value.matrix).map(row=>row.map(String)));
    setMatrixView("parameters");setCompareTo(null);setTemplate(undefined);changed();
  };
  const closeGuard=useUnsavedDraftClose({
    dirty:mainModesChanged(modeValues,modeOpening.current)||!!(detectorEdit&&detectorEdit.text!==detectorEdit.initial)||!!operations.length||!!clearSources.length||JSON.stringify(channels)!==JSON.stringify(restoreBaseline.channels)||matrixDraftChanged(acceptedNames,cells,restoreBaseline,advanced?csv:null),
    blocked:locked||sourceImportOpen||!!template,suspended:sourceImportOpen||!!template,onClose:close,onApply:submit,
    error:error?t(error,{range:spectral?'−99–99':'0–800'}):diagnostic(t(draftError||backendError)),
  });
  const single = !spectral && !specimenOwner;
  const floating = single && hasProjection;
  const canFold = floating && !!sliderCell && !draftError && !error && !backendError && !modeError && !mainError;
  const folded = canFold && compactPreview;
  const channelPicker = single && sample.channels.length > 6;
  const foldTitle = folded ? (zh ? "展开矩阵" : "Expand matrix") : (zh ? "仅显示调节条" : "Show slider only");
  const edgeTitle = zh ? "切换预览停靠侧" : "Move preview to opposite side";
  if(sourceImportOpen)return <NativeSourceImport existingRows={preview?.native_source_table?.rows??[]} existingDyes={existingNativeDyes(sample.compensation_palette?.frozen,preview?.native_source_table?.rows??[])}
    evaluate={(records,options)=>bridge.nativeLibraryImportPreflight(originalSample.id,records,options)}
    onCancel={()=>setSourceImportOpen(false)}
    onConfirm={async operation=>{await transition(operation,true);setSourceImportOpen(false);}}/>;
  return (
    <div
      data-preview-start={floating && atStart || undefined}
      className={`modal-backdrop ${hasProjection?'main-compensation-preview-backdrop':''}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) closeGuard.requestClose(e.currentTarget);
      }}
    >
      <section
        className={`modal compensation-modal ${hasProjection?'main-compensation-preview-dock':''}`}
        ref={editor}
        data-spillover-editor={single || undefined}
        data-slider-only={folded || undefined}
        data-compact-matrix={(!spectral && channels.length <= 5 && detectors.length <= 5) || undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby="compensation-title"
      >
        <div className="modal-heading">
          <div>
            <span className="eyebrow">{t("signal.processing")}</span>
            <h2 id="compensation-title">
              {t(
                spectral ? (sample.compensation_palette?.frozen ? "signal.copiedCompensationTitle" : "signal.residualMatrixTitle") : "signal.matrixTitle",
              )}
            </h2>
            {specimenOwner&&<p className="muted small" data-main-specimen-owner={specimenOwner.node_id}>{t('signal.mainSpecimenContext',{name:workspace.experiment_hierarchy?.nodes.find(node=>node.id===specimenOwner.node_id)?.name??specimenOwner.node_id,source:originalSample.name})}</p>}
          </div>
          <div className="modal-heading-actions">
            {!spectral && !specimenOwner && <span className="matrix-owner" title={sampleName}>{sampleName}</span>}
            {floating && <>
              <button type="button" className="icon-button matrix-swap-edge" title={edgeTitle}
                aria-label={edgeTitle} onClick={() => setAtStart(v => !v)}>
                <ArrowLeftRight size={15}/>
              </button>
              {canFold && <button type="button" className="icon-button matrix-fold" title={foldTitle}
                aria-label={foldTitle} aria-expanded={!folded} onClick={() => setCompactPreview(v => !v)}>
                {folded ? <ChevronDown size={16}/> : <ChevronUp size={16}/>}
              </button>}
            </>}
            <button
              className="icon-button"
              aria-label={t("signal.closeCompensation")}
              disabled={locked}
              onClick={event=>closeGuard.requestClose(event.currentTarget)}
            >
              <X size={18} />
            </button>
          </div>
        </div>
        {modern&&<div className={!spectral?'spillover-options':undefined}>
        <div className="main-compensation-preview-controls">
          <label title={t('signal.mainPreviewHelp')}><input type="checkbox" checked={mainPreviewEnabled} disabled={actionLocked||cellPending||clipboardPending} onPointerDown={event=>event.preventDefault()} onChange={event=>void toggleMainPreview(event.target.checked)}/>{t('signal.mainPreview')}</label>
          {(spectral||mainPreviewPending||hasProjection)&&<span className="muted small">{t(mainPreviewPending?'signal.mainPreviewPending':hasProjection?(mainPreviewEnabled?'signal.mainPreviewVisible':'signal.mainPreviewFrozen'):'signal.mainPreviewHelp')}</span>}
          {mainOpening&&<span role="status">{t('signal.mainDraftOpening')}</span>}
          {mainError&&<p className="inline-error" role="alert">{diagnostic(t(mainError))}</p>}
          {!mainBase&&!mainOpening&&<button className="button" onClick={()=>void openMainDraft()}>{t('signal.mainDraftRetry')}</button>}
        </div>
        {!spectral&&!inverse&&modeCapabilities&&<MainCompensationModeControls capabilities={modeCapabilities} values={modeValues} locked={locked} pending={modePending} error={modeError} onChange={changeMode}/>}
        </div>}
        {unified&&<p className="muted small">{t("signal.unifiedDraftHelp")}</p>}
        {previewPending&&<p className="alert warning" role="status">{t("signal.spectralDraftPending")}</p>}
        {!!operations.length&&<p className="alert warning" role="status">{t("signal.spectralDraftUnsaved")}</p>}
        {cellFeedback.warning}
        {clipboardError&&<p className="inline-error" role="alert">{diagnostic(t(clipboardError))}</p>}
        {draftError&&<p className="inline-error" role="alert">{diagnostic(t(draftError))} {t(spectral?"signal.spectralDraftFailed":"signal.cellResolveFailed")}</p>}
        {!spectral&&<div className="ordinary-matrix-tabs" role="group" aria-label={zh?'矩阵视图':'Matrix view'}>
          <button className="button compact" aria-pressed={!inverse} onClick={()=>setInverse(null)}>{zh?'溢出矩阵':'Spillover matrix'}</button>
          <button className="button compact" aria-pressed={!!inverse} disabled={locked||clipboardTools.reading}
            onPointerDown={event=>event.preventDefault()} onClick={()=>void showInverse()}>
            {zh?'补偿矩阵（逆矩阵）':'Compensation matrix (inverse)'}
          </button>
          {!inverse && channelPicker && <button type="button" className="button compact matrix-channels"
            aria-expanded={showChannels} onClick={() => setShowChannels(v => !v)}>
            {zh ? "通道" : "Channels"} {channels.length}/{sample.channels.length}
            {showChannels ? <ChevronUp size={12}/> : <ChevronDown size={12}/>}
          </button>}
          {sliderCell&&modeValues.auto_calculate!==true&&<span className="muted small">
            {zh?'Tab 换格':'Tab to move'} · 0–800%
          </span>}
        </div>}
        {!spectral && !state && !sample.compensated && channels.length>0 && (
          <div className="alert warning" role="status" data-matrix-draft={matrixDirty?"edited":"identity"}>
            <strong>{matrixDirty ? (zh?"补偿草稿，尚未应用":"Compensation draft · Not applied")
              : (zh?"默认单位矩阵，尚未应用":"Default identity matrix · Not applied")}</strong>
          </div>
        )}
        {inverse&&<OrdinaryInverse result={inverse} labels={acceptedNames}/>}
        {spectral&&!inactiveOutputs&&!previewPending&&<p className="muted">{t("signal.matrixDescription")}</p>}
        {spectral&&sample.compensation_palette&&<CopiedSpectralSelection palette={sample.compensation_palette} editorFrozen={preview?.editor_frozen} sourceTable={preview?.native_source_table} busy={locked} onChange={unified?changeReferences:undefined} onRemove={unified?identity=>void transition({kind:'remove_source',identity}):undefined} onImport={unified&&!sample.spectral_control&&!sample.fcs_only_unmixed?()=>setSourceImportOpen(true):undefined}/>}
        {sample.compensated && !state && (
          <div className="alert warning">{t("signal.legacyMatrix")}</div>
        )}
        {inactiveOutputs&&<div className="alert warning" role="status"><strong>{t("signal.noActiveSpectralOutputs")}</strong><p>{t("signal.noActiveSpectralHelp",{method:t(state!.method==='wls_event'?'signal.methodEventWls':state!.method==='wls'?'signal.methodWls':'signal.methodLs')})}</p></div>}
        {spectral && !inactiveOutputs && (
          <div className="alert warning">
            {t(sample.fcs_only_unmixed?"fcsImport.unmixedHelp":unified?"signal.unifiedResidualOnly":"signal.residualOnly", { method: state!.method==='wls_event'?t('signal.methodEventWls'):state!.method.toUpperCase() })}
          </div>
        )}
        {sample.compensation_source_id && (
          <div className="alert warning">{t("signal.manualUnlinks")}</div>
        )}
        {spectral&&sample.spectral_control&&<p className="alert warning">{t(controlMember?.own_sources.length?'specimen.residualOwned':'specimen.residualNoOwn')}</p>}
        {!spectral && !inverse && (!channelPicker || showChannels) && (
          <div className="channel-checks">
            {sample.channels.map((c, i) => (
              <label key={i}>
                <input
                  type="checkbox"
                  disabled={matrixLocked}
                  checked={channels.includes(i)}
                  onChange={() => toggle(i)}
                />
                {c.name}
              </label>
            ))}
          </div>
        )}
        {!inactiveOutputs&&!!state?.spectral_bases?.length&&<p className="muted small">{t(state.residual_full_matrix?"paired.fullResidualHelp":"paired.residualHelp")} {state.spectral_bases.map(basis=>`${t(`paired.${basis.basis}`)}: ${basis.source_indices.map(index=>state.source_channels?.[index]?.name).join(", ")}`).join(" · ")}</p>}
        {(canClear||canRestore)&&<section className="specimen-saved" aria-label={t('signal.residualClearScope')}>
          <label>{t('signal.residualClearScope')}{' '}
            <select aria-label={t('signal.residualClearScope')} value={family} disabled={matrixLocked} onChange={e=>setFamily(e.target.value as ResidualFamily)}>
              {families.map(item=><option key={item} value={item}>{t(`signal.residualFamily.${item}`)}</option>)}
            </select>
          </label>{' '}
          {canClear&&<button className="button" disabled={matrixLocked||advanced||!editableSources.some(name=>residualFamily(name)===family)} onClick={stageClear}>{t('signal.clearResidualDraft')}</button>}{' '}
          <button className="button" disabled={matrixLocked||advanced||!restoreSources.some(name=>residualFamily(name)===family)} onClick={stageRestore}>{t('signal.restoreResidualDraft')}</button>
          <p className="muted small">{t(unified?'signal.residualRestoreCopiedHelp':'signal.residualRestoreLocalHelp')}</p>
          {canClear&&<p className="muted small">{t('signal.residualClearDraftHelp')}</p>}
          {sample.spectral_control&&<p className="muted small">{t('signal.residualRestoreSelfHelp')}</p>}
          {advanced&&<p className="muted small">{t('signal.residualClearCsv')}</p>}
          {!!clearSources.length&&<p className="alert warning" role="status">{t('signal.residualClearPending',{sources:clearSources.join(', ')})}</p>}
        </section>}
        {!inverse&&!inactiveOutputs&&!previewPending&&<>
        {!spectral&&<section className="specimen-saved spillover-tools">
          <label><select aria-label={t('signal.matrixView')} value={comparing?'parameters':matrixView} disabled={locked||advanced||comparing} onChange={event=>setMatrixView(event.target.value as 'detectors'|'parameters')}><option value="detectors">{t('signal.detectors')}</option><option value="parameters">{t('signal.parameters')}</option></select></label>
          {clipboardTools.toolbar}
          <button className="button compact spillover-export" disabled={locked||advanced||clipboardTools.reading||!channels.length||(sample.compensated&&!state&&!matrixDirty)}
            title={zh?'导出全部参数草稿，来源为行，接收为列 (%)':'Export all draft parameters, source rows and receiver columns (%)'}
            onPointerDown={event=>event.preventDefault()} onClick={()=>void matrixAction('export')}>
            <Download size={13}/>{zh?'参数 CSV':'Parameters CSV'}
          </button>
          <button className="button compact spillover-compare" aria-pressed={comparing}
            disabled={locked||advanced||clipboardTools.reading||(!comparing&&(!channels.length||(sample.compensated&&!state)))}
            title={zh?'按参数名对照完整矩阵':'Compare full matrices by parameter name'}
            onPointerDown={event=>event.preventDefault()} onClick={()=>void matrixAction('compare')}>
            <Columns2 size={13}/>{zh?'对照':'Compare'}
          </button>
          {!specimenOwner&&<button type="button" className="button compact spillover-template" aria-haspopup="dialog"
            disabled={matrixLocked||advanced||clipboardTools.reading||!detectorMatrix||!channels.length||!!modeValues.link}
            title={zh?"补偿模板 · 导入或导出":"Import or export a compensation template"}
            onPointerDown={event=>event.preventDefault()} onClick={()=>void openTemplate()}>
            <FolderInput size={13}/>{zh?"模板…":"Template…"}
          </button>}
          {template&&<MatrixTemplateDialog target={template.target} draft={template.draft}
            unavailable={template.target!==originalSample||matrixLocked||advanced||!!modeValues.link}
            stage={stageTemplate} close={()=>setTemplate(undefined)}/>}
          {comparing&&<select className="spillover-reference" aria-label={zh?'参照矩阵':'Reference matrix'}
              disabled={locked} value={compareTo} onChange={event=>setCompareTo(event.target.value)}>
            <option value={sample.id}>{acceptedModel?(zh?'打开时的矩阵':'As opened'):(zh?'默认单位矩阵':'Default identity')}</option>
            {references.map(other=><option key={other.id} value={other.id}>{other.display_name||other.name} · {other.id}</option>)}
          </select>}
          {openingKey && initialCell && selectedCell === openingKey && matrixView === "parameters" &&
            !sliderCell && !mainOpening && !advanced &&
            <span className="muted small" role="status">
              {sample.channels[initialCell.source].name} → {sample.channels[initialCell.target].name}
              {zh ? " · 此系数不在当前矩阵中" : " · Pair unavailable in this matrix"}
            </span>}
          {!comparing&&matrixView==='detectors'&&(layoutLoading||layoutError||!detectors.length)&&<p className="muted small">{t(layoutLoading?'signal.detectorLoading':'signal.detectorFallback')} {layoutError&&diagnostic(layoutError)}</p>}
          {collapsed&&detectorLayout?.limitations?.map(message=><p className="muted small" key={message}>{diagnostic(message)}</p>)}
          {collapsed&&<span className="muted small"> {zh?'同步更新匹配的脉冲参数':'Updates matching pulse parameters'}</span>}
        </section>}
        {spectral&&displayedPositions.length<channels.length&&<p role="status" className="muted small">{t(displayedPositions.length?'visibility.matrixSubset':'visibility.allHidden')}</p>}
        {spectral&&clipboardTools.toolbar}
        <div className="matrix-caption">{t("signal.matrixCaption")}
          {comparing&&<span role="status" className="spillover-summary">{!detectorMatrix?(zh?'请完成输入':'Finish editing'):
            comparison?(zh?'下行显示参照值与差值（百分点） · 差异 ':'Reference below · Δ in percentage points · Changes ') + comparison.changed
            :(zh?'需要同一组不重名的参数':'Requires the same set of unique parameter names')}</span>}
        </div>
        <div ref={gridRef} className="spillover-grid" {...clipboardTools.handlers} onPointerDown={handleMatrixPointer} onKeyDown={event=>void handleMatrixKey(event)}
          onCopyCapture={event=>{
            // A detector's displayed edit is provisional. Resolve it before
            // copying so shortcuts and the toolbar export the same draft.
            if (!spectral && (cellDraft.current!.modified || cellDraft.current!.active)) {
              event.preventDefault();
              event.stopPropagation();
              void clipboardTools.copy();
            }
          }}>
        {collapsed&&detectorLayout&&detectorMatrix?<div className="matrix-table-scroll"><table className="matrix-table"><thead><tr><th>{t('signal.matrixCorner')}</th>{detectors.map(detector=><th key={detector.id} scope="col" data-spillover-header={sliderCell?.col===detector.id || undefined} title={detectorNames.get(detector.id)}>{detectorNames.get(detector.id)}</th>)}</tr></thead><tbody>{detectors.map((source,sourceRow)=><tr key={source.id}><th scope="row" data-spillover-header={sliderCell?.row===source.id || undefined} title={detectorNames.get(source.id)}>{detectorNames.get(source.id)}</th>{detectors.map((target,targetColumn)=>{
          const pair=detectorCellPair(source,target,detectorLayout,detectorIndices),key=detectorCellKey(source,target),display=String(editablePercent(detectorCellRatio(source,target,detectorMatrix,detectorIndices)));
          return <td key={target.id} data-spillover-active={sliderCell?.key===key||undefined} {...clipboardTools.cell(sourceRow,targetColumn)}><NumberField type="number" min="0" max="800" step="0.01" aria-label={t('signal.detectorCellPercent',{source:detectorNames.get(source.id)!,target:detectorNames.get(target.id)!})} value={detectorEdit?.key===key?detectorEdit.text:display} disabled={matrixLocked||!pair} title={!pair?t('signal.detectorReadOnly'):undefined}
            onFocus={event=>{if(pair){event.currentTarget.select();selectCell(key);beginDetectorCell(pair.source,pair.target,key,display);}}}
            onChange={event=>{if(pair)editDetectorCell(pair.source,pair.target,key,event.target.value,display);}}
            aria-invalid={sliderCell?.key===key&&sliderCell.invalid||undefined}
            onBlur={event=>leaveOrdinaryCell(event.relatedTarget)}/><span>%</span></td>;
        })}</tr>)}</tbody></table></div>:<div ref={openingTable} className="matrix-table-scroll">
          <table className="matrix-table">
            <thead>
              <tr>
                <th>{t("signal.matrixCorner")}</th>
                {displayedPositions.map(({index:i}) => (
                  <th key={i} scope="col" data-spillover-header={sliderCell?.col===i || undefined} title={sample.channels[i].name}>{sample.channels[i].name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {displayedPositions.map(({index:source,position:s},displayRow) => (
                <tr key={source}>
                  <th scope="row" data-spillover-header={sliderCell?.row===source || undefined} title={sample.channels[source].name}>{sample.channels[source].name}</th>
                  {displayedPositions.map(({index:target,position:column},displayColumn) => (
                    <td key={target} data-spillover-active={sliderCell?.key===parameterKey(source,target)||undefined} {...clipboardTools.cell(displayRow,displayColumn)}>
                      <NumberField
                        aria-label={t("signal.cellPercent", {
                          source: sample.channels[source].name,
                          target: sample.channels[target].name,
                        })}
                        type="number"
                        min={spectral ? -99 : 0}
                        max={spectral ? 99 : 800}
                        step="0.01"
                        value={cells[s]?.[column] ?? ""}
                        precision={comparisonDigits(comparison?.rows[s][column])}
                        disabled={matrixLocked || advanced || s === column || !sameBasis(s,column) || !canEditSource(source)}
                        onFocus={event=>{if(!spectral){event.currentTarget.select();selectCell(parameterKey(source,target));}beginCell(s,column);}}
                        onChange={(e) => setCell(s, column, e.target.value)}
                        onBlur={event=>{if(!spectral)leaveOrdinaryCell(event.relatedTarget);else changed();}}
                        aria-invalid={sliderCell?.key===parameterKey(source,target)&&sliderCell.invalid||undefined}
                      />
                      <span>%</span>
                      {comparisonCell(s,column)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>}
        </div>
        {sliderCell&&<OrdinarySlider key={sliderCell.key} pair={sliderCell.label} value={sliderCell.value}
          invalid={sliderCell.invalid} leaveField={()=>{void finishEdit();}}
          disabled={matrixLocked||clipboardTools.reading||sliderCell.invalid}
          preview={mainPreviewEnabled&&mainBase&&hasProjection&&!mainPreviewPending&&!mainError ? {
            resolve:async(percent,current)=>{
              const request=mainDraft.current!.request;
              const matrix=exactCellMatrix(cells,cellBaseline(ordinaryExact.current,channels),true);
              if(!request||!matrix)return;
              const cell=await bridge.resolveMatrixCellSequence({
                sample_id:sample.id,expected_model:acceptedModel,model:{channels:[...channels],matrix,method:'compensation'},
                source:channels[sliderCell.source],target:channels[sliderCell.target],percent,scope:collapsed?'detector':'parameter'});
              if(!current()||cell.failures.length)return;
              const mode=await bridge.resolveMainCompensationMode({
                sample_id:sample.id,base:mainBase,...(specimenOwner?{specimen_node_id:specimenOwner.node_id}:{}),
                model:{channels:cell.model.channels,matrix:cell.model.matrix,method:'compensation',weights:null},...modeValuesRef.current,action:'edit'});
              if(!current())return;
              const frame=await bridge.previewMainCompensationDraft({...request,change:ordinaryChange(mode)});
              return ()=>projectionCallback.current?.(frame);
            },
            restore:()=>{if(mainAlive.current)projectionCallback.current?.(acceptedProjection.current);}
          }:undefined}
          commit={commitSlider}/>}
        <label className="csv-toggle" title={t("signal.csvEditor")}>
          <input
            type="checkbox"
            checked={advanced}
            disabled={matrixLocked || partialOwnership}
            onChange={(e) => {
              setCompareTo(null);
              clipboardDraft.current?.clear();setClipboardError('');cellDraft.current?.cancel();cellFeedback.clear();setDetectorEdit(null);setAdvanced(e.target.checked);
              if (e.target.checked)
                setCsv(cells.map((row) => row.join(", ")).join("\n"));
              // Mode switches change which values will be applied, even when
              // the grid itself has not changed. Rebuild from the next render.
              changed();
            }}
          />
          {spectral?t("signal.csvEditor"):(zh?"CSV 编辑器":"CSV editor")}
        </label>
        {advanced && (
          <textarea
            aria-label={t("signal.csvAria")}
            rows={Math.min(9, Math.max(4, channels.length))}
            value={csv}
            disabled={matrixLocked}
            onChange={(e) => {openingRestore.current=false;modeDraft.current!.invalidate();invalidateProjection();setCsv(e.target.value);}}
            onBlur={()=>changed()}
            spellCheck={false}
          />
        )}
        </>}
        {spectral&&<p className="muted small">{t(inactiveOutputs?"signal.inactiveResidualHelp":"signal.matrixPersistence")}</p>}
        {!spectral&&!inverse&&<details className="ordinary-matrix-help">
          <summary>{zh?'溢出设置与复制粘贴说明':'Spillover and clipboard help'}</summary>
          <p>{t('signal.matrixDescription')}</p>
          {collapsed&&<p>{t('signal.detectorMatrixHelp')}</p>}
          <p>{zh?'Tab / Shift+Tab 移到下一个或上一个可编辑格。Ctrl / ⌘ + 方向键沿行列移动。对照仅查看数值，粘贴和链接仍需校验。':'Tab / Shift+Tab moves between editable cells. Ctrl / ⌘ + arrows moves along a row or column. Comparison only shows values. Paste and link still require validation.'}</p>
          <p>{t('signal.matrixCellPulse')}</p>
          <p>{t('signal.clipboardHint')}</p>
          <p>{t('signal.matrixPersistence')}</p>
        </details>}
        {(error || backendError) && (
          <div className="inline-error" role="alert">
            {error
              ? t(error, { range: spectral ? "−99–99" : "0–800" })
              : diagnostic(backendError)}
          </div>
        )}
        <div className="modal-footer">
          {!spectral&&!inverse&&<><button className="button" disabled={matrixLocked} onPointerDown={event=>event.preventDefault()} onClick={()=>resetOrdinaryDraft(false)}>{t('signal.mainClear')}</button><button className="button" disabled={actionLocked||cellPending||clipboardPending} onPointerDown={event=>event.preventDefault()} onClick={()=>resetOrdinaryDraft(true)}>{t('signal.mainRestore')}</button></>}
          {spectral && (
            <button
              className="button"
              disabled={matrixLocked || partialOwnership}
              onClick={() => {if(unified)void transition({kind:'reset_residual'});else if(modern){clipboardDraft.current!.clear();cellFeedback.clear();setCells(channels.map((_,r)=>channels.map((__,c)=>r===c?'100':'0')));setClearSources(sample.residual_edit_sources??acceptedNames);setAdvanced(false);changed();}else void onResetResidual();}}
            >
              {t(unified||modern?"signal.resetResidualDraft":"signal.clearResidual")}
            </button>
          )}
          <button className="button" disabled={busy||applying} onClick={close}>
            {t("signal.cancel")}
          </button>
          {inverse?<button className="button primary" onClick={()=>setInverse(null)}>
            {zh?'返回溢出矩阵':'Back to spillover'}
          </button>:<button
            className="button primary"
            disabled={actionLocked || (unified?(!clipboardPending&&!operations.length&&!matrixDirty):((!channels.length&&!clearSources.length) || (spectral&&!clearSources.length&&(sample.residual_edit_sources!==undefined?!acceptedNames.some(name=>editableSources.includes(name)):!!sample.spectral_control&&!controlMember?.own_sources.length))))}
            onPointerDown={event=>{if(cellDraft.current?.editing)event.preventDefault();}}
            onClick={() => void submit()}
          >
            <Check size={15} />
            {t(unified?"signal.applySpectralDraft":"signal.applyCompensation")}
          </button>}
        </div>
      </section>
      {closeGuard.confirmation}
      {cellFeedback.dialog}
      {clipboardTools.dialog}
    </div>
  );
}
