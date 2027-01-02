import {spaceFetch} from "./space-context.ts";
import {attachProofs,detachProofs,verifyProofs,type ProjectProof,type CheckedProof} from "./project-signatures";
import { scaleNewPlot } from "./new-plot-scale";
import { analysisOptions } from "./analysis-options";
import {boundPresentation,checkedServerProject,encodeWebProject,serializePresentation,splitPresentation,type OpenedProject,type Presentation} from "./project-presentation";
import type {AnalysisTemplate,TemplatePlan,TemplatePreview} from "./template-file";
import {plotUpdates} from "./plot-updates";
import {restorePlotTransfer} from "./plot-transfer";
import {scaleMode} from "./plot-scale-sync";
import {splitAxisReset} from "./axis-reset";
import {translateDiagnostic} from './i18n-core';
import {qcCsvParts} from './smart-qc-export';
import {nativeArchiveJson} from './native-archive-json';
import {loadEmissionAxisPreferences,rememberEmissionAxisPreferences} from './emission-axis-preferences';
import type {Workspace,PlotSettings,GateInput,CompensationInput,QuickCompensationInput,PlotData} from './types';
const desktop=()=> '__TAURI_INTERNALS__' in window;
import {gateTemplate,checkGatePreview} from "./group-gates";
import {planWellSwitch, type WellModule} from "./well-cache";
import type {Acquisition} from './ncf-data';
import {ComputeCapacity,computeHeaders,type ComputeSource} from "./compute";
const sessions=new Map<Worker,string>();
import {fileDigest,validOriginal, type Original} from "./project-pack";
import {libraryFrame,revisionParts} from "./library-revision";
const inputFiles=new WeakMap<Worker,Map<string,File>>();
const localSources = new WeakMap<Worker,Map<string,Original>>();
export function acquisitionReceipts(view:Workspace) {
  const sources = worker && localSources.get(worker);
  return view.samples.flatMap(s => sources?.get(s.id) ?? []);
}
export function availableFcs(originals:Original[], previous?:Map<string,Blob>) {
  const inputs=worker && inputFiles.get(worker), files=new Map<string,Blob>();
  for(const r of originals) if(r.kind==="FCS") {
    const file=inputs?.get(r.sha256)??previous?.get(r.sha256);
    if(file)files.set(r.sha256,file);
  }
  return files;
}
export const downloadOriginal = (file:Blob, sha:string) =>
  download(file, "Original-"+sha.slice(0,12)+".fcs","application/octet-stream");
export const webProject = () => !desktop();
export const downloadPack = (file: Blob, version: number) =>
  download(file, "Analysis-v"+version+".ffpack", "application/octet-stream");
const removalTickets=new WeakMap<Workspace,string>();
export const removalTicket=(w:Workspace|null)=>w ? removalTickets.get(w) : undefined;
function endSession(target:Worker){
  const sid=sessions.get(target);
  sessions.delete(target);
  target.terminate();
  if(sid)return spaceFetch("/api/compute/close",{method:"POST",headers:computeHeaders,body:JSON.stringify({sid}),keepalive:true}).catch(()=>{});
}
if(typeof window!=="undefined"&&typeof window.addEventListener==="function"){
  window.addEventListener("pagehide",e=>{
    if(!e.persisted)for(const w of sessions.keys())endSession(w);
  });
}
type ReviewSlot={worker:Worker;view:Workspace;dirty:boolean;name:string};
const slots=new Map<string,ReviewSlot>();
const wellHeap=new WeakMap<Worker,number>();
let wellModule:WellModule|undefined;
let worker:Worker|undefined;let requestId=0;
const requests=new Map<number,{owner:Worker;files?:File[];draft?:Promise<unknown>;resolve:(value:unknown)=>void;reject:(reason:Error)=>void}>();
async function request<T>(command:string,payload:unknown={}):Promise<T>{
  if(desktop()) {const {invoke}=await import('@tauri-apps/api/core');return invoke<T>('dispatch',{command,payload})}
  worker ??= createWorker();
  return send<T>(worker,command,payload);
}
function createWorker(){
    const currentWorker=new Worker(new URL('./engine.worker.ts',import.meta.url),{type:'module'});
    const completeView=plotUpdates();
    const sources = new Map<string, Original>();
    localSources.set(currentWorker, sources);
    const inputs = new Map<string,File>();
    inputFiles.set(currentWorker, inputs);
    currentWorker.onmessage=({data})=>{
      if(data.wellModule){wellModule=data.wellModule;return;}
      const pending=requests.get(data.id);
      if(!pending||pending.owner!==currentWorker)return;
      requests.delete(data.id);
      try {
        if(data.sid)sessions.set(currentWorker,data.sid);
        if(data.heapBytes)wellHeap.set(currentWorker,data.heapBytes);
        if(data.error)throw data.capacity ? new ComputeCapacity(data.error) : new Error(data.error);
        if(data.plots)restorePlotTransfer(data.result,data.plots);
        if(data.action==="import_project"){sources.clear();inputs.clear();}
        if(data.receipts?.length && Array.isArray(data.result?.samples)){
          // import_fcs and staged imports append in file order.
          const added = data.result.samples.slice(-data.receipts.length);
          if(added.length===data.receipts.length) added.forEach((s:{id:string},i:number) => {
            sources.set(s.id, {kind:"FCS",sample:s.id,...data.receipts[i]});
            const input=pending.files?.[i];
            if(input)inputs.set(data.receipts[i].sha256,input);
          });
        }
        if(Array.isArray(data.result?.plot_views)){
          completeView(data.result,data.action!=="preview_gate");
          if(data.action==="preview_gate"){
            pending.resolve(data.result);
            return;
          }
          if(data.removalToken)removalTickets.set(data.result,data.removalToken);
        }
        for(const slot of slots.values()){
          if(slot.worker!==currentWorker||!Array.isArray(data.result?.plot_views))continue;
          slot.view=data.result;
          if(!["select_gate","activate_plot","view","select_sample"].includes(data.action))slot.dirty=true;
        }
        pending.resolve(data.result);
      } catch(error) {
        pending.reject(error instanceof Error?error:new Error(String(error)));
      }
    };
    currentWorker.onerror=event=>{
      for(const [id,p] of requests)if(p.owner===currentWorker){
        requests.delete(id);
        p.reject(new Error(event.message||'分析引擎无法启动'));
      }
    };
    return currentWorker;
}
async function send<T>(owner:Worker, command:string, payload:unknown):Promise<T>{
  const id=++requestId;
  const result = new Promise<T>((resolve,reject)=>{
    // File handles stay in this tab. Only fingerprints enter JSON or
    // the hosted version. The package dialog separately opts into bytes.
    const files=(payload as {files?:File[]})?.files;
    requests.set(id,{owner,files,resolve:resolve as (value:unknown)=>void,reject});
    const bytes=(payload as {bytes?:ArrayBuffer})?.bytes;
    const message={id,command,payload,transferPlots:true};
    const transfer=bytes?[bytes]:[];
    if(command==="import_ncf_review" && wellModule && !("compute" in (payload as WellInput))){
      try { owner.postMessage({...message,wellModule},transfer);return; }
      catch { wellModule=undefined; }
    }
    try { owner.postMessage(message,transfer); }
    catch(error) { requests.delete(id);reject(error); }
  });
  if(command==="stage_draft" || command==="export_draft"){
    const pending=requests.get(id);
    if(pending)pending.draft=result;
  }
  return result;
}
function chooseFiles(accept:string,multiple=false):Promise<File[]>{return new Promise(resolve=>{const input=document.createElement('input');input.type='file';input.accept=accept;input.multiple=multiple;input.onchange=()=>resolve(Array.from(input.files??[]));input.oncancel=()=>resolve([]);input.click()})}
function download(bytes:BlobPart,name:string,type:string){const blob=new Blob([bytes],{type});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000)}
export function downloadStatistics(csv:string, sampleId:string, gateId?:string) {
  const name=[sampleId,gateId??'all','statistics'].join('-').replace(/[^a-zA-Z0-9_-]/g,'_');
  download(csv,name+'.csv','text/csv;charset=utf-8');
}
export type PopulationStatistics = {
  sample_id: string;
  gate_id: string | null;
  count: number | null;
  available: boolean;
  unavailable_reason: string | null;
  statistics: import("./types").Statistic[];
};
export const populationStatistics=(sample_id:string,gate_id:string|null,percentiles?:number[],hpcv?:boolean)=>
  request<PopulationStatistics>("population_statistics",{sample_id,gate_id,percentiles,hpcv});
export const overlayQuery=(payload:import("./overlay-query").OverlayRequest)=>request<import("./overlay-query").OverlayResponse>("overlay_query",payload);
export const gateDisplayMasks=(sample_id:string,gate_ids:string[],indices:number[])=>
  request<import("./event-colors").DisplayMasks>("gate_display_masks",{sample_id,gate_ids,indices});

export const initialize=()=>request<Workspace>('view');
export const initializeEmissionAxisPreferences=()=>request<Workspace>('set_emission_axis_preferences',loadEmissionAxisPreferences());
export async function setEmissionAxisPreferences(reuse_across_populations:boolean):Promise<Workspace>{
  const preference={reuse_across_populations};
  const workspace=await request<Workspace>('set_emission_axis_preferences',preference);
  rememberEmissionAxisPreferences(preference);
  return workspace;
}
export const loadDemo=(events=50000)=>request<Workspace>('demo',{events});
export const selectSample=(id:string)=>request<Workspace>('select_sample',{id});
export const renameSample=(sample_id:string,name:string|null)=>request<Workspace>('rename_sample',{sample_id,name});
export const updatePlot=(settings:PlotSettings)=>request<Workspace>('plot',settings);
export const addGate=(input:GateInput)=>request<Workspace>('add_gate',input);
export const addPartition = (plot_id: string, kind: 'quadrant' | 'bi-range', point: [number, number], rays?: Extract<import('./types').Shape, {type: 'quadrant'}>['rays'], names?: string[]) =>
  request<Workspace>('add_partition', { plot_id, kind, point, ...(rays ? {rays} : {}), ...(names ? {names} : {}) });
export const selectGate=(id:string|null,plot_id?:string,sample_id?:string)=>request<Workspace>('select_gate',{id,plot_id,sample_id});
export const deleteGate=(id:string)=>request<Workspace>('delete_gate',{id});
export const previewGate=(id:string,shape:import("./types").Shape,omitStatistics=false)=>
  request<Workspace>("preview_gate",omitStatistics ? {id,shape,omit_statistics:true} : {id,shape});
export const setGate=(id:string,input:{name?:string;shape?:import('./types').Shape;partition?:import('./partition-rename').PartitionRename})=>request<Workspace>('set_gate',{id,...input});
export const createLogicalGate=(sample_id:string,name:string,logic:import('./types').LogicalExpression)=>request<Workspace>('create_logical_gate',{sample_id,name,logic});
export const setLogicalGate=(id:string,name:string,logic:import('./types').LogicalExpression)=>request<Workspace>('set_logical_gate',{id,name,logic});
export type MultiGateImpact = import("./types").GateDeleteImpact & {
  gate_ids:string[];
  protected_gate_ids:string[];
  dependent_logical_gate_ids:string[];
  affected_plot_ids:string[];
  affected_reference_gate_ids:string[];
  can_delete:boolean;
};
export const gateDeleteImpactMany=(sample_id:string,ids:string[])=>
  request<MultiGateImpact>("gate_delete_impact",{sample_id,ids});
export const deleteGates=(sample_id:string,ids:string[])=>
  request<Workspace>("delete_gate",{sample_id,ids});
export const recentPlot=(sample_id:string,plot_id:string,window:import('./recent-events').EventWindow)=>
  request<PlotData>("recent_plot",{sample_id,plot_id,...window});
export const gateDeleteImpact=(id:string)=>request<import('./types').GateDeleteImpact>('gate_delete_impact',{id});
export const undoEdit=()=>request<Workspace>('undo_edit');
export const redoEdit=()=>request<Workspace>('redo_edit');
export const mainCompensationModes=(sample_id:string,base:string,specimen_node_id?:string)=>request<import('./main-compensation-modes').MainCompensationModes>('main_compensation_modes',{sample_id,base,...(specimen_node_id?{specimen_node_id}:{})});
export const resolveMainCompensationMode=(input:import('./main-compensation-modes').MainModeRequest)=>request<import('./main-compensation-modes').MainModeResolution>('resolve_main_compensation_mode',input);
export const openMainCompensationDraft=(sample_id:string,specimen_node_id?:string)=>request<import('./main-compensation-draft').MainCompensationOpening>('open_main_compensation_draft',{sample_id,...(specimen_node_id?{specimen_node_id}:{})});
export const previewMainCompensationDraft=(input:import('./main-compensation-draft').MainCompensationRequest)=>request<import('./main-compensation-draft').MainCompensationPreview>('preview_main_compensation_draft',input);
export const applyMainCompensationDraft=(input:import('./main-compensation-draft').MainCompensationRequest)=>request<Workspace>('apply_main_compensation_draft',input);
export const applyCompensation=(input:CompensationInput)=>request<Workspace>('compensate',input);
export const calculateAutoCompensation=(input:import('./auto-compensation-types').AutoCompensationInput)=>request<import('./auto-compensation-types').AutoCompensationReport>('calculate_auto_compensation',input);
export const proposeControlGates=(input:import('./control-gate-types').ControlGateInput)=>request<import('./control-gate-types').ControlGateProposal>('propose_control_gates',input);
export const applyControlGates=(input:import('./control-gate-types').ControlGateInput)=>request<import('./control-gate-types').ControlGateApplication>('apply_control_gates',input);
type AutoGateInput=import("./auto-compensation-types").AutoCompensationInput;
type AutoGatePreview=import("./auto-compensation-types").AutoGatePreview;
export const previewAutoGates=(input:AutoGateInput)=>request<AutoGatePreview>("preview_auto_gates",{input});
export const applyAutoGates=(input:AutoGateInput,base:string)=>request<Workspace & {auto_gates:AutoGatePreview}>("apply_auto_gates",{input,base});
export const previewControlPlan=(req:import("./control-plan").PlanRequest)=>request<import("./control-plan").PlanPreview>("preview_control_plan",req);
export const applyControlPlan=(req:import("./control-plan").PlanRequest,base:string)=>request<Workspace>("apply_control_plan",{...req,base});
export const previewAutoGroup=(input:import('./auto-compensation-types').AutoCompensationInput)=>request<import('./auto-compensation-types').AutoCompensationReport>('preview_auto_group',{input});
export const applyAutoGroup=(input:import('./auto-compensation-types').AutoCompensationInput,base:string)=>request<Workspace>('apply_auto_group',{input,base});
export const applyAutoCompensation=(input:import('./auto-compensation-types').AutoCompensationInput)=>request<Workspace>('apply_auto_compensation',input);
export const refreshAutoCompensation=(target_sample_id:string)=>request<Workspace>('refresh_auto_compensation',{target_sample_id});
export const resumeAutoCompensation=(target_sample_id:string,parameters?:string[])=>request<Workspace>('resume_auto_compensation',{target_sample_id,parameters});
export const clearAutoCompensationSetup=(target_sample_id:string)=>request<Workspace>('clear_auto_compensation_setup',{target_sample_id});
export const resetCompensation=()=>request<Workspace>('reset_compensation');
export const resolveQuickCompensation=(input:QuickCompensationInput&{plot_id:string})=>request<import('./quick-compensation').QuickResolution>('resolve_quick_compensation',input);
export const usingServerWell=()=>!!worker&&sessions.has(worker);
export const resolveQuickBatch=(input:Omit<QuickCompensationInput,"percent">&{values:number[];plot_id:string})=>
  request<({value:import('./quick-compensation').QuickResolution}|{error:string})[]>("resolve_quick_batch",input);
export const resolveBiVariateQuick=(input:import('./bivariate-compensation').BiVariateQuickRequest)=>request<import('./bivariate-compensation').BiVariateQuickResolution>('resolve_bivariate_quick',input);
export const quickCompensate=(input:QuickCompensationInput)=>request<Workspace>('quick_compensate',input);
export const previewCompensation=(input:QuickCompensationInput)=>request<PlotData>('preview_compensation',input);
export const openBiVariateSettings=(profile?:import('./bivariate-settings').BiVariateSettings)=>request<import('./bivariate-settings').BiVariateSettings>('open_bivariate_settings',profile?{profile}:{});
export const setBiVariateSettings=(settings:import('./bivariate-settings').BiVariateSettings)=>request<import('./bivariate-settings').BiVariateSettings>('set_bivariate_settings',settings);
export const openBiVariateDraft=(sample_id:string,gate_override?:{name:string|null},options?:{lazy_axes?:boolean;plots_only?:boolean})=>request<import('./bivariate-compensation').BiVariateDraft>('open_bivariate_draft',{sample_id,...(gate_override?{gate_override}:{}),...(options??{})});
export const saveBiVariateView=(input:{sample_id:string;base:string;view:import('./bivariate-compensation').BiVariateSampleView})=>request<import('./bivariate-compensation').BiVariateSampleView>('save_bivariate_view',input);
export const previewBiVariateDraft=(input:import('./bivariate-compensation').BiVariatePreviewRequest)=>request<import('./bivariate-compensation').BiVariatePreview>('preview_bivariate_draft',input);
export const autoBelowZeroBiVariateAxes=(input:import('./bivariate-compensation').BiVariateBelowZeroRequest)=>request<import('./bivariate-compensation').BiVariateAutoScaleResult>('autobelowzero_bivariate_axes',input);
export const autoScaleBiVariateAxes=(input:import('./bivariate-compensation').BiVariateAutoScaleRequest)=>request<import('./bivariate-compensation').BiVariateAutoScaleResult>('autoscale_bivariate_axes',input);
export const applyBiVariateDraft=(input:import('./bivariate-compensation').BiVariateApplyRequest)=>request<Workspace>('apply_bivariate_draft',input);
export const createBiVariatePlots=(input:import('./bivariate-compensation').BiVariateCreateRequest)=>request<Workspace>('create_bivariate_plots',input);
export const undoCompensation=()=>request<Workspace>('undo_compensation');
export const redoCompensation=()=>request<Workspace>('redo_compensation');
export interface AnalysisResult {kind:string;x:number[];counts:number[];included:number;excluded:number;result:Record<string,unknown>|null}
export const analyzePopulation=(input:import('./fit-record').FitInput)=>request<import('./fit-record').FitResult>('analyze_population',input);
export const runAnalysis=(input:Record<string,unknown>)=>request<AnalysisResult>('analyze',input);
export type SampleOrganization = {
  parent_id?: string | null;
  allow_shared?: boolean;
  rows: {
    sample_id: string;
    location?: {plate:string;well:string} | null;
    name?: string;
    specimen_id?: string;
    new_specimen?: string;
  }[];
}
export const organizeSamples=(input:SampleOrganization)=>request<Workspace>('organize_samples',input);
export const undoOrganizeSamples=()=>request<Workspace>('undo_organization');
export const setSampleAnnotations=(changes:ReturnType<typeof import("./sample-annotations").noteChanges>)=>
  request<Workspace>("set_sample_annotations",{changes});
export const sampleDetails=(sample_ids:string[])=>request<import('./SampleDetails').SampleDetail[]>('sample_details',{sample_ids});
export const importOrganized=(input:{files:File[];skip_inheritance?:boolean;paths:string[][];parent_id:string|null;specimen_id?:string;specimen_name?:string;planned?:import("./plate-plans").BlankRow[]})=>{
  const { files, ...placement } = input;
  return request<Workspace>('import_fcs_batch',{files,placement,fingerprint:true});
};
export const previewPlannedMatrices=(token:string,input:import("./matrix-import").MatrixImport)=>
  request<(import("./planned-matrix").MatrixBinding|null)[]>("matrix_preview",{token,input});
export const applyPlannedMatrices=(token:string,ids:string[])=>request<Workspace>("matrix_commit",{token,ids});
export const cancelPlannedMatrices=(token:string)=>request<boolean>("matrix_discard",{token});
export const pasteSampleEvents=(source_id:string,slot:import("./plate-plans").BlankRow,skip=false)=>request<Workspace>("paste_sample_events",{source_id,slot,...(skip?{skip_inheritance:true}:{})});
export const linkOrdinarySpecimen=(specimen_id:string,target_ids:string[])=>request<Workspace>("link_ordinary_specimen",{specimen_id,target_ids});
export const appendMergedFcs=(file:File)=>request<Workspace>("import_fcs_batch",{files:[file]});
export async function importFiles():Promise<Workspace>{
  if(desktop()){
    const {open}=await import('@tauri-apps/plugin-dialog');const {invoke}=await import('@tauri-apps/api/core');
    const selected=await open({multiple:true,filters:[{name:translateDiagnostic('Flow cytometry'),extensions:['fcs']}]});if(!selected)return initialize();
    let view:Workspace|undefined;for(const path of Array.isArray(selected)?selected:[selected])view=await invoke<Workspace>('load_fcs_path',{path});return view??initialize();
  }
  return importSelectedFiles(await chooseFiles('.fcs',true));
}
export const importControlFcs=(file:File)=>request<Workspace>("import_fcs_batch",{files:[file],controls:true,fingerprint:true});
export async function importSelectedFiles(files:File[],skipInheritance=false,fingerprint=true):Promise<Workspace>{
  if(skipInheritance&&files.length)return request<Workspace>('import_fcs_batch',{files,controls:true,fingerprint});
  if(files.length>1)return request<Workspace>('import_fcs_batch',{files,fingerprint});
  const [file]=files;
  return file?request<Workspace>('import_fcs',{name:file.name,bytes:await file.arrayBuffer(),fingerprint,files:[file]}):initialize();
}
export const exportEventSelection=(options:import("./event-export").EventSelection)=>request<Uint8Array>("export_event_selection",options);
export const eventExportFields=(sample_ids:string[])=>request<import("./event-export").ExportFields[]>("event_export_fields",{sample_ids});
export async function exportEvents(format:'fcs'|'csv',gated:boolean,raw=false):Promise<void>{
  if(desktop()) {const{save}=await import('@tauri-apps/plugin-dialog');const{invoke}=await import('@tauri-apps/api/core');const path=await save({defaultPath:`CytoGlint-${raw?'raw-':''}${gated?'gate':'all'}.${format}`,filters:[{name:format.toUpperCase(),extensions:[format]}]});if(path)await invoke('save_events_path',{path,format,gated,raw});return}
  const bytes=await request<Uint8Array>(raw?'export_raw_events':'export_events',{format,gated});download(bytes.slice().buffer,`CytoGlint-${raw?'raw-':''}${gated?'gate':'all'}.${format}`,format==='csv'?'text/csv':'application/octet-stream');
}
export const setPostGain = (sample: import("./types").Sample,gains:number[],holdPlot?:string) =>
  request<Workspace>("set_post_gain", {
    sample_id:sample.id,channels:sample.channels.map(c=>c.name),
    expected:sample.post_gain??null,gains,hold_plot_id:holdPlot,
  });
export const previewPostGain = (input: import("./post-gain").GainRequest) =>
  request<import("./post-gain").GainPreview>("preview_post_gain", input);
export async function exportPostGain(input: import("./post-gain").GainRequest, format: "csv" | "fcs", editable=false) {
  const bytes = await request<Uint8Array>("export_post_gain_events", {
    ...input, format, ...(editable && format==="fcs" ? { editable:true } : {}),
  });
  download(bytes.slice().buffer, `CytoGlint-post-gain-${input.gate_id ? "gate" : "all"}.${format}`,
    format === "csv" ? "text/csv" : "application/octet-stream");
}
// A matrix-only export must use ungained values, including after clearing a draft.
export async function exportEditableMatrixEvents(sample_id: string, gate_id: string | null, expected_count: number) {
  const bytes = await exportEventSelection({
    sample_id, gate_id, expected_count, format:"fcs31", range:"default", raw:false, aliases:false, editable:true,
  });
  download(bytes.slice().buffer, `CytoGlint-compensation-${gate_id ? "gate" : "all"}.fcs`, "application/octet-stream");
}
export async function exportProject(presentation?:Presentation, records?:readonly ProjectProof[]):Promise<void>{
  if(desktop()){const{save}=await import('@tauri-apps/plugin-dialog');const{invoke}=await import('@tauri-apps/api/core');const path=await save({defaultPath:'Analysis.flowforge',filters:[{name:translateDiagnostic('CytoGlint project'),extensions:['flowforge']},{name:translateDiagnostic('Legacy JSON project'),extensions:['json']}]});if(path)await invoke('save_project_path',{path});return}
  download(await writeProject(presentation,records),'Analysis.flowforge.json','application/json');
}
export async function importNcf(restoreOrdinary:boolean|'spectral'=false):Promise<Workspace>{
  if(!desktop())throw new Error('NCF snapshot import is available in the desktop app');
  const {open,save}=await import('@tauri-apps/plugin-dialog');
  const {invoke}=await import('@tauri-apps/api/core');
  const path=await open({multiple:false,filters:[{name:translateDiagnostic('NCF acquisition snapshot'),extensions:['ncf']}]});
  if(typeof path!=='string')return initialize();
  const destination=await save({defaultPath:'Imported.flowforge',filters:[{name:translateDiagnostic('CytoGlint project'),extensions:['flowforge']}]});
  return destination?invoke<Workspace>(restoreOrdinary==='spectral'?'restore_ncf_spectral_path':restoreOrdinary?'restore_ncf_ordinary_path':'import_ncf_path',{path,destination}):initialize();
}
export async function importProject():Promise<Workspace|undefined>{
  if(desktop()){const{open}=await import('@tauri-apps/plugin-dialog');const{invoke}=await import('@tauri-apps/api/core');const path=await open({multiple:false,filters:[{name:translateDiagnostic('CytoGlint project'),extensions:['flowforge','json']}]});return typeof path==='string'?invoke<Workspace>('load_project_path',{path}):undefined}
  const files=await chooseFiles('.json');return files[0]?readProject(await files[0].text()):undefined;
}

export const resetResidual=()=>request<Workspace>('reset_residual');
export const setCompensationControl=(source_id:string,group?:string)=>request<Workspace>('set_compensation_control',{source_id,group});
export const setCompensationGroup=(sample_ids:string[],group:string)=>request<Workspace>('set_compensation_group',{sample_ids,group});
export const previewCompensationTransfer=(plan:import("./compensation-tree").TransferInput)=>request<import("./compensation-tree").TransferPreview>("preview_compensation_transfer",plan);
export const applyCompensationTransfer=(plan:import("./compensation-tree").TransferInput & {base:string})=>request<Workspace>("apply_compensation_transfer",plan);
export const shareCompensation=(source_id:string,target_ids:string[],mode:'copy'|'link',scope:'all'|'reference'|'residual'='all',target_calibrations?:Record<string,import('./spectral-library-types').LibraryCalibration>)=>request<Workspace>('share_compensation',{source_id,target_ids,mode,scope,...(target_calibrations&&Object.keys(target_calibrations).length?{target_calibrations}:{})});
export const copySpecimenCompensation=(source_kind:'ordinary_specimen'|'spectral_specimen',specimen_id:string,target_ids:string[],scope:'all'|'reference'|'residual')=>request<Workspace>('copy_specimen_compensation',{source_kind,specimen_id,target_ids,scope});
export const unlinkCompensation=(target_ids:string[])=>request<Workspace>('unlink_compensation',{target_ids});

export const createPlot=(input:import('./types').CreatePlotInput, target?:import('./types').Sample)=>
  request<Workspace>('create_plot',scaleNewPlot(input,target,analysisOptions().fluorescenceScale));
export const duplicatePlot=(plot_id:string)=>request<Workspace>('duplicate_plot',{plot_id});
export const activatePlot=(plot_id:string)=>request<Workspace>('activate_plot',{plot_id});
export const setPlot=(plot_id:string,input:Partial<Pick<import('./types').PlotState,'name'|'kind'|'settings'|'spectrum'|'contour_percent'|'show_outliers'>>&{dependency_policy?:'reset_populations'})=>request<Workspace>('set_plot',{plot_id,...input});
export const plotKindImpact=(plot_id:string,kind:import('./types').PlotKind)=>request<import('./types').PlotKindImpact>('plot_kind_impact',{plot_id,kind});
export const setPlotPopulation=(plot_id:string,population_gate_id:string|null)=>request<Workspace>('set_plot_population',{plot_id,population_gate_id});
export const setPlotVisible=(plot_id:string,visible:boolean)=>request<Workspace>('set_plot_visible',{plot_id,visible});
export const samplePlotsImpact = (sample_id: string) =>
  request<import("./types").SamplePlotsImpact>("plots_delete_impact", { sample_id });
export const deleteSamplePlots = (impact: import("./types").SamplePlotsImpact) =>
  request<Workspace>("delete_plots", { ...impact, dependency_policy: "reset_populations" });
export const plotDeleteImpact=(plot_id:string)=>request<import('./types').PlotDeleteImpact>('plot_delete_impact',{plot_id});
export const deletePlot=(plot_id:string)=>request<Workspace>('delete_plot',{plot_id,dependency_policy:'reset_populations'});
export const reorderPlots=(sample_id:string,plot_ids:string[])=>request<Workspace>('reorder_plots',{sample_id,plot_ids});
export const plotView=(plot_id:string)=>request<import('./types').PlotView>('plot_view',{plot_id});

export const calculateReferenceSpectra=(requestInput:import('./reference-types').ReferenceRequest)=>request<import('./reference-types').ReferenceReport>('calculate_reference_spectra',requestInput);
export const applyReferenceSpectra=(requestInput:import('./reference-types').ReferenceRequest)=>request<Workspace>('apply_reference_spectra',requestInput);
export const refreshReferenceSpectra=(target_sample_id:string)=>request<Workspace>('refresh_reference_spectra',{target_sample_id});
export const clearReferenceSpectra=(target_sample_id:string)=>request<Workspace>('clear_reference_spectra_setup',{target_sample_id});
export const setReferenceAutoUpdate=(target_sample_id:string,enabled:boolean)=>request<Workspace>('set_reference_spectra_auto_update',{target_sample_id,enabled});

export const openOrdinarySpecimen=(node_id:string)=>request<import('./ordinary-specimen-types').OrdinarySpecimenOpening>('open_ordinary_specimen',{node_id});
export const previewOrdinarySpecimen=(input:import('./ordinary-specimen-types').OrdinarySpecimenRequest)=>request<import('./ordinary-specimen-types').OrdinarySpecimenPreview>('preview_ordinary_specimen',input);
export const configureOrdinarySpecimen=(input:import('./ordinary-specimen-types').OrdinarySpecimenRequest)=>request<Workspace>('configure_ordinary_specimen',input);
export const refreshOrdinarySpecimen=(specimen_id:string)=>request<Workspace>('refresh_ordinary_specimen',{specimen_id});
export const resumeOrdinaryControl=(specimen_id:string,sample_id:string)=>request<Workspace>('resume_ordinary_control',{specimen_id,sample_id});
export const publishOrdinarySpecimen=(specimen_id:string,enabled:boolean)=>request<Workspace>('publish_ordinary_specimen',{specimen_id,enabled});
export const previewOrdinaryControlRemoval=(input:import('./ordinary-specimen-types').OrdinaryRemovalRequest)=>request<import('./ordinary-specimen-types').OrdinaryRemovalPreview>('preview_ordinary_control_removal',input);
export const removeOrdinaryControl=(input:import('./ordinary-specimen-types').OrdinaryRemovalRequest)=>request<Workspace>('remove_ordinary_control',input);
export const previewOrdinaryNegativeRemoval=(input:import('./ordinary-specimen-types').OrdinaryRemovalRequest)=>request<import('./ordinary-specimen-types').OrdinaryNegativeRemovalPreview>('preview_ordinary_negative_removal',input);
export const removeOrdinaryNegative=(input:import('./ordinary-specimen-types').OrdinaryRemovalRequest)=>request<Workspace>('remove_ordinary_negative',input);
export const clearOrdinarySpecimen=(specimen_id:string)=>request<Workspace>('clear_ordinary_specimen',{specimen_id});
export const configureSpectralSpecimen=(input:import('./spectral-specimen-types').ConfigureSpectralSpecimen)=>request<Workspace>('configure_spectral_specimen',input);
export const refreshSpectralSpecimen=(id:string)=>request<Workspace>('refresh_spectral_specimen',{id});
export const removeSpectralSpecimen=(id:string)=>request<Workspace>('remove_spectral_specimen',{id});

export const saveSpectralLibraryEntry=(entry:import('./spectral-library-types').LibraryEntry)=>request<Workspace>('save_spectral_library_entry',{entry});
export const removeSpectralLibraryEntry=(id:string)=>request<Workspace>('remove_spectral_library_entry',{id});
export const importSpecimenLibrary=(id:string,catalog_id:string,setup_id:string)=>request<Workspace>('import_specimen_library',{id,catalog_id,setup_id});
export const replaceSpecimenLibrary=(id:string,setup_id:string,catalog_id:string)=>request<Workspace>('replace_specimen_library',{id,setup_id,catalog_id});
export const removeSpecimenLibrary=(id:string,setup_id:string)=>request<Workspace>('remove_specimen_library',{id,setup_id});
export const previewSpectralLibrary=(input:{entry?:import('./spectral-library-types').LibraryEntry;catalog_id?:string;id?:string;setup_id?:string;detectors?:string[];target_calibration?:import('./spectral-library-types').LibraryCalibration})=>request<import('./spectral-library-types').LibraryPreview>('preview_spectral_library',input);
export async function exportSpectralLibrary(ids?:string[]):Promise<void>{
  if(desktop()){const{save}=await import('@tauri-apps/plugin-dialog');const{invoke}=await import('@tauri-apps/api/core');const path=await save({defaultPath:'References.flowforge-library.json',filters:[{name:translateDiagnostic('CytoGlint spectral library'),extensions:['json']}]});if(path)await invoke('save_spectral_library_path',{path,ids});return;}
  const library=await request<import('./spectral-library-types').LibraryTransfer>('export_spectral_library',ids?{ids}:{});download(JSON.stringify(library,null,2),'References.flowforge-library.json','application/json');
}
export async function importSpectralLibrary():Promise<Workspace>{
  if(desktop()){const{open}=await import('@tauri-apps/plugin-dialog');const{invoke}=await import('@tauri-apps/api/core');const path=await open({multiple:false,filters:[{name:translateDiagnostic('CytoGlint spectral library'),extensions:['json']}]});return typeof path==='string'?invoke<Workspace>('load_spectral_library_path',{path}):initialize();}
  const files=await chooseFiles('.json');return files[0]?request<Workspace>('import_spectral_library',{library:JSON.parse(await files[0].text())}):initialize();
}

export interface CaptureLibraryInput {detectors?:string[];sample_id:string;source_names:string[];title:string;role:'dye'|'unstained';material:'cells'|'beads'|'unknown';calibration?:import('./spectral-library-types').LibraryCalibration;background_gate_id?:string;note?:string;acquired_at?:string;use_qc_gain?:boolean}
export const captureSpectralLibraryEntry=(input:CaptureLibraryInput)=>request<Workspace>('capture_spectral_library',input);

export const smartPreview=(kind:"qc"|"comp",input:unknown)=>request<import("./SmartAnalysis").SmartReport>(`smart_${kind}_preview`,{input});
export const previewQcSample=(sample_id:string,input:import("./smart-preview").QcOptions)=>
  request<import("./SmartAnalysis").SmartReport>("smart_qc_sample_preview",{sample_id,input});
export const smartApply=(kind:"qc"|"comp",input:unknown,expected:unknown)=>request<Workspace>(`smart_${kind}_apply`,{input,expected});
export function downloadSmartReport(report:unknown){download(JSON.stringify(report,null,2),"CytoGlint-smart-report.json","application/json");}
export async function downloadQcEvents(report:import('./smart-qc-export').QcReasonReport){
 download(new Blob(qcCsvParts(report),{type:'text/csv;charset=utf-8'}),'CytoGlint-qc-events.csv','text/csv;charset=utf-8');
}

export interface LibraryMergeChoice {incoming_id:string;action:'replace'|'skip'|'keep_both';new_id?:string}
export interface LibraryMergeReport {entries:import('./spectral-library-types').LibraryEntry[];unresolved:number;review:{incoming:import('./spectral-library-types').LibraryEntry;existing:import('./spectral-library-types').LibraryEntry|null;status:'new'|'exact_duplicate'|'id_conflict';action:string;same_dye_candidates:string[]}[]}
export const previewLibraryMerge=(existing:import('./spectral-library-types').LibraryEntry[],incoming:import('./spectral-library-types').LibraryEntry[],choices:LibraryMergeChoice[]=[])=>request<LibraryMergeReport>('preview_library_merge',{existing,incoming,choices});
export const applyProjectLibraryCatalog=(expected:import('./spectral-library-types').LibraryEntry[],entries:import('./spectral-library-types').LibraryEntry[])=>request<Workspace>('apply_project_library_catalog',{expected,entries});
export async function readUserLibrary():Promise<import('./user-library-store').UserLibrary>{
 let value:import('./user-library-store').UserLibrary;
 if(desktop()){const {invoke}=await import('@tauri-apps/api/core');value=await invoke('read_user_library');}
 else {const {readBrowserUserLibrary}=await import('./user-library-store');value=await readBrowserUserLibrary();}
 return request('validate_user_library',nativeArchiveJson(value));
}
export async function commitUserLibrary(expected:number,entries:import('./spectral-library-types').LibraryEntry[]):Promise<import('./user-library-store').UserLibrary>{
 const validated=await request<import('./user-library-store').UserLibrary>('validate_user_library',{format:'flowforge-user-library',version:1,generation:expected,entries});
 if(desktop()){const {invoke}=await import('@tauri-apps/api/core');return invoke('commit_user_library',{expected,entries:validated.entries});}
 const {commitBrowserUserLibrary}=await import('./user-library-store');return commitBrowserUserLibrary(expected,validated.entries);
}
export const nativeLibraryCandidates=()=>request<import('./native-library-types').NativeLibraryCandidates>('native_library_candidates');
export const liveNativeLibraryCandidates=(target:import('./native-library-types').LiveNativeLibraryTarget)=>request<import('./native-library-types').LiveNativeLibraryCandidates>(target.specimen_id?'native_add_to_library_candidates':'native_sample_add_to_library_candidates',target);
export const previewNativeLibraryMerge=(existing:import('./native-library-types').NativeLibraryRecord[],incoming:import('./native-library-types').NativeLibraryRecord[],choices:import('./native-library-types').NativeLibraryMergeChoice[]=[])=>request<import('./native-library-types').NativeLibraryMergeReport>('preview_native_library_merge',nativeArchiveJson({existing,incoming,choices}));
export async function commitNativeUserLibrary(expected:number,entries:import('./native-library-types').NativeLibraryRecord[]):Promise<import('./user-library-store').UserLibrary>{
 const validated=await request<import('./native-library-types').NativeLibraryTransfer>('validate_native_library_transfer',nativeArchiveJson({format:'flowforge-native-reference-library',version:entries.some(entry=>entry.catalog!=null)?3:entries.some(entry=>entry.origin.specimen)?2:1,entries}));
 if(desktop()){const {invoke}=await import('@tauri-apps/api/core');return invoke('commit_native_user_library',{expected,entries:nativeArchiveJson(validated.entries)});}
 const {commitBrowserNativeUserLibrary}=await import('./user-library-store');return commitBrowserNativeUserLibrary(expected,validated.entries);
}
export async function readNativeLibraryTransfer():Promise<import('./native-library-types').NativeLibraryRecord[]|null>{
 let document:unknown;
 if(desktop()){
  const {open}=await import('@tauri-apps/plugin-dialog');const {invoke}=await import('@tauri-apps/api/core');
  const path=await open({multiple:false,filters:[{name:'CytoGlint native reference library',extensions:['json']}]});
  if(typeof path!=='string')return null;document=await invoke('read_native_library_transfer_path',{path});
 }else{const files=await chooseFiles('.json');if(!files[0])return null;document=JSON.parse(await files[0].text());}
 return (await request<import('./native-library-types').NativeLibraryTransfer>('validate_native_library_transfer',nativeArchiveJson(document))).entries;
}
export async function exportNativeLibraryTransfer(entries:import('./native-library-types').NativeLibraryRecord[]):Promise<void>{
 const document=await request<import('./native-library-types').NativeLibraryTransfer>('validate_native_library_transfer',nativeArchiveJson({format:'flowforge-native-reference-library',version:entries.some(entry=>entry.catalog!=null)?3:entries.some(entry=>entry.origin.specimen)?2:1,entries}));
 if(desktop()){
  const {save}=await import('@tauri-apps/plugin-dialog');const {invoke}=await import('@tauri-apps/api/core');
  const path=await save({defaultPath:'Native-references.flowforge-native-library.json',filters:[{name:'CytoGlint native reference library',extensions:['json']}]});
  if(path)await invoke('save_native_library_transfer_path',{path,document:nativeArchiveJson(document)});return;
 }
 download(nativeArchiveJson(document),'Native-references.flowforge-native-library.json','application/json');
}
export async function readLibraryTransfer():Promise<import('./spectral-library-types').LibraryEntry[]|null>{
 let document:import('./spectral-library-types').LibraryTransfer;
 if(desktop()){const {open}=await import('@tauri-apps/plugin-dialog');const {invoke}=await import('@tauri-apps/api/core');const path=await open({multiple:false,filters:[{name:translateDiagnostic('CytoGlint spectral library'),extensions:['json']}]});if(typeof path!=='string')return null;document=await invoke('read_library_transfer_path',{path});}
 else {const files=await chooseFiles('.json');if(!files[0])return null;document=JSON.parse(await files[0].text());}
 if(document?.format!=='flowforge-spectral-library'||document.version!==1||!Array.isArray(document.entries))throw Error('Unsupported spectral library format');
 return (await previewLibraryMerge([],document.entries)).entries;
}
export async function exportLibraryTransfer(entries:import('./spectral-library-types').LibraryEntry[]):Promise<void>{
 const document={format:'flowforge-spectral-library',version:1,entries:(await previewLibraryMerge([],entries)).entries};
 if(desktop()){const {save}=await import('@tauri-apps/plugin-dialog');const {invoke}=await import('@tauri-apps/api/core');const path=await save({defaultPath:'User-references.flowforge-library.json',filters:[{name:translateDiagnostic('CytoGlint spectral library'),extensions:['json']}]});if(path)await invoke('save_library_transfer_path',{path,document});return;}
 download(JSON.stringify(document,null,2),'User-references.flowforge-library.json','application/json');
}

export const previewSpecimenChoices=(config:import('./spectral-specimen-types').SpectralSpecimenConfig&{id?:string})=>request<import('./spectral-specimen-types').SpecimenChoicePreview>('preview_specimen_choices',config);

export const previewCommonCalibration=(config:import('./spectral-specimen-types').ConfigureSpectralSpecimen)=>request<import('./spectral-specimen-types').CommonCalibrationReport>('preview_common_calibration',config);

export const createExperimentNode=(input:{parent_id:string|null;kind:'group'|'specimen';name:string})=>request<Workspace>('create_experiment_node',input);
export const renameExperimentNode=(node_id:string|null,name:string)=>request<Workspace>('rename_experiment_node',{node_id,name});
export const moveExperimentNode=(node_id:string,parent_id:string|null,index?:number)=>request<Workspace>('move_experiment_node',{node_id,parent_id,index});
export const moveExperimentSample=(sample_id:string,specimen_id:string,index?:number)=>request<Workspace>('move_experiment_sample',{sample_id,specimen_id,index});
export const removeExperimentNode=(node_id:string)=>request<Workspace>('remove_experiment_node',{node_id});
export const setCompensationScope=(source_id:string,enabled:boolean)=>request<Workspace>('set_compensation_scope',{source_id,enabled});

export const setSpectrumGateRange=(plot_id:string,gate_id:string,min:number,max:number)=>request<Workspace>('set_spectrum_gate_range',{plot_id,gate_id,min,max});
export const setControlEmission=(sample_id:string,group_id:string,detector:string)=>request<Workspace>('set_control_emission',{sample_id,group_id,detector});

export const recordSpecimenStainRanges=(id:string)=>request<Workspace>('record_specimen_stain_ranges',{id});

export const setPlotAxes=(plot_id:string,settings:import('./types').PlotState['settings'],ranges?:import('./types').AxisRanges,edit?:import('./types').PlotAxisChange,display_ranges?:Partial<import('./types').AxisRanges>,linked?:boolean)=>{
  const pair=edit?.mode==="pair" ? edit.edits : undefined;
  const {axis_ranges,logicle}=splitAxisReset(edit?.mode==="pair"?undefined:edit,ranges,display_ranges);
  const mode=desktop()?{}:scaleMode(linked,!!(display_ranges||axis_ranges)&&!logicle&&!pair);
  return request<Workspace>('set_plot_axes',{plot_id,settings,...mode,
    ...(display_ranges?{display_ranges}:{}),...(axis_ranges?{axis_ranges}:{}),...(logicle?{logicle}:{}),
    ...(pair?{logicle_pair:pair}:{})});
};

export const applyCopiedReferences=(input:import("./types").ApplyCopiedReferences)=>request<Workspace>("apply_copied_references",input);

export const applyResidualEdit=(input:import("./types").ApplyResidualEdit)=>request<Workspace>("apply_residual_edit",input);

export const previewSpectralDraft=(input:import('./types').SpectralDraftRequest)=>request<import('./types').SpectralDraftPreview>('preview_spectral_draft',input);
export const nativeLibraryImportPreflight=(sample_id:string,records:import('./native-library-types').NativeLibraryRecord[],options:import('./native-source-import').NativeSourceImportOptions)=>request<import('./native-source-import').NativeSourceImportReport>('native_library_import_preflight',{sample_id,records_json:records.map(nativeArchiveJson),options});
export const applySpectralDraft=(input:import('./types').SpectralDraftRequest)=>request<Workspace>('apply_spectral_draft',input);

export const openSpecimenSpectralDraft=(id:string)=>request<import('./spectral-specimen-types').AggregateSpectralDraftView>('open_specimen_spectral_draft',{id});
export const previewSpecimenSpectralDraft=(input:import('./spectral-specimen-types').AggregateSpectralDraftRequest)=>request<import('./spectral-specimen-types').AggregateSpectralDraftView>('preview_specimen_spectral_draft',input);
export const applySpecimenSpectralDraft=(input:import('./spectral-specimen-types').AggregateSpectralDraftRequest)=>request<Workspace>('apply_specimen_spectral_draft',input);

export const resolveMatrixCell=(input:import('./types').MatrixCellRequest)=>request<import('./types').CompensationState>('resolve_matrix_cell',input);
export const resolveBiVariateMatrixCell=(input:import('./types').BiVariateMatrixCellRequest)=>request<{matrix:number[][];percent:number}>('resolve_bivariate_matrix_cell',input);

export const detectorMatrixLayout=(sample_id:string)=>request<import('./detector-matrix').DetectorMatrixLayout>('detector_matrix_layout',{sample_id});

export const resolveMatrixCellSequence=(input:import('./types').MatrixCellSequenceRequest)=>request<import('./matrix-cell-sequence').MatrixCellSequence&{model:import('./types').CompensationState}>('resolve_matrix_cell_sequence',input);
export const resolveBiVariateMatrixCellSequence=(input:import('./types').BiVariateMatrixCellSequenceRequest)=>request<import('./matrix-cell-sequence').MatrixCellSequence&{matrix:number[][]}>('resolve_bivariate_matrix_cell_sequence',input);

export const resolveBiVariateMatrixAction=(input:import('./bivariate-matrix-action').BiVariateMatrixActionRequest)=>request<import('./bivariate-matrix-action').BiVariateMatrixActionResult>('resolve_bivariate_matrix_action',input);

export const resolveMatrixClipboard=(input:import('./matrix-clipboard').MatrixClipboardRequest)=>request<import('./matrix-clipboard').MatrixClipboardResult>('resolve_matrix_clipboard',input);
export const resolveBiVariateMatrixClipboard=(input:import('./matrix-clipboard').BiVariateClipboardRequest)=>request<import('./matrix-clipboard').BiVariateClipboardResult>('resolve_bivariate_matrix_clipboard',input);

export const openOrdinaryAggregateDraft=(specimen_id:string)=>request<import('./ordinary-aggregate-draft').OrdinaryAggregateOpening>('open_ordinary_aggregate_draft',{specimen_id});
export const previewOrdinaryAggregateDraft=(input:import('./ordinary-aggregate-draft').OrdinaryAggregateRequest)=>request<import('./ordinary-aggregate-draft').OrdinaryAggregatePreview>('preview_ordinary_aggregate_draft',input);
export const applyOrdinaryAggregateDraft=(input:import('./ordinary-aggregate-draft').OrdinaryAggregateRequest)=>request<Workspace>('apply_ordinary_aggregate_draft',input);
export const resolveOrdinaryAggregateNumeric=(input:import('./ordinary-aggregate-draft').AggregateNumericRequest)=>request<import('./ordinary-aggregate-draft').AggregateNumericResolution>('resolve_ordinary_aggregate_numeric',input);

export const previewNativeSpecimenLibrary=(config:import('./spectral-specimen-types').SpectralSpecimenConfig,setup_id:string)=>request<import('./spectral-library-types').LibraryPreview>('preview_native_specimen_library',{config,setup_id});

export const previewNativeSourceDialog=(input:import('./spectral-specimen-types').NativeSourceDialogRequest)=>request<import('./spectral-specimen-types').NativeSourceDialogPreview>('preview_native_source_dialog',input);
export const applyNativeSourceDialog=(input:import('./spectral-specimen-types').NativeSourceDialogRequest)=>request<Workspace>('apply_native_source_dialog',input);

export const previewNativeLibraryAdd=(input:import('./native-library-types').NativeLibraryAddRequest)=>request<import('./native-library-types').NativeLibraryAddReport>('preview_native_library_add',nativeArchiveJson(input));

export const loadBytes=(name:string,bytes:ArrayBuffer)=>request<Workspace>('import_fcs',{name,bytes});
export const appendRawNcf=(name:string,bytes:ArrayBuffer,row:import("./library").Tube,
  target:import("./ncf-experiment").RawDestination)=>request<Workspace>('append_raw_ncf',{
  name,bytes,record:{source:{id:row.id,sc:row.sc,events:row.events},...target},
});
export const openedProofs=new WeakMap<Workspace,CheckedProof[]>();
async function stageWorkspace(load:(candidate:Worker)=>Promise<Workspace>):Promise<Workspace>{
    // A failed decode, unsupported engine schema or WASM memory error must
    // leave the existing session usable. Never replace a remote well here.
    const old = worker;
    if(old && (sessions.has(old) || [...slots.values()].some(s=>s.worker===old)))
      throw Error("Open the package in a new workspace.");
    const candidate = createWorker();
    try {
      await send(candidate,"set_emission_axis_preferences",loadEmissionAxisPreferences());
      const view=await load(candidate);
      if (worker !== old) throw Error("Workspace changed during import");
      worker = candidate;
      if(old) {
        for(const [id, item] of requests) if(item.owner===old) {
          requests.delete(id);
          item.reject(Error("Workspace closed"));
        }
        old.terminate();
      }
      return view;
    } catch(error) {candidate.terminate(); throw error;}
}
// Stage into one isolated engine. A failed or cancelled SD never publishes a
// partial project. Transfer one buffer at a time so the UI holds no event copy.
export function importNcfExperiment(
  plan: ReturnType<typeof import("./ncf-experiment").experimentPlan>,
  read: (record:import("./ncf-experiment").NcfRecord,index:number)=>Promise<ArrayBuffer>,
  signal: AbortSignal,
  onPrepared?: () => void,
) {
  return stageWorkspace(async candidate=>{
    for(const [index,record] of plan.records.entries()){
      signal.throwIfAborted();
      const bytes=await read(record,index);
      signal.throwIfAborted();
      const {row,analysis}=record;
      await send(candidate,"stage_ncf",{
        name:row.name || "SD "+row.id, bytes,
        record:{id:row.id,sc:row.sc,events:row.events,spec:analysis?.spec,alias:analysis?.displayName},
      });
    }
    signal.throwIfAborted();
    onPrepared?.();
    const view=await send<Workspace>(candidate,"finish_ncf",{paths:plan.paths,start:plan.start});
    signal.throwIfAborted();
    if (view.samples.length!==plan.records.length || view.samples[plan.start].id!==view.active_id)
      throw Error("Incomplete NCF experiment.");
    return view;
  });
}
export const replaceWithDemo=(events=50000)=>desktop() ? loadDemo(events) : stageWorkspace(
  candidate=>send<Workspace>(candidate,"demo",{events}));
export async function readProject(source:string, staged=false, requireBoundView=false, events?:ArrayBuffer, signal?:AbortSignal):Promise<OpenedProject>{
  const {project,records}=detachProofs(source);
  const {text,presentation}=splitPresentation(project);
  const checked=records.length?await verifyProofs(records,project):undefined;
  if (requireBoundView && checked?.some(p=>!p.valid)) throw Error("Project signature verification failed");
  let view: Workspace;
  if (staged && !desktop()) {
    if(events && records.length)throw Error("Signed projects must contain their original data");
    view=await stageWorkspace(async candidate=>{
      signal?.throwIfAborted();
      const next=events ? await send<Workspace>(candidate,"import_draft",{text,bytes:events})
        : await send<Workspace>(candidate,"import_project",{text});
      signal?.throwIfAborted();
      if (requireBoundView && presentation !== undefined && !boundPresentation(next,presentation))
        throw Error("Incompatible package view or sample identity");
      return next;
    });
  } else view=await request<Workspace>('import_project',{text});
  const receipts = boundPresentation(view,presentation)?.sourceFiles;
  if (worker && Array.isArray(receipts)) {
    const sources=localSources.get(worker);
    const live=new Set(view.samples.map(s=>s.id));
    for (const ref of receipts) if(validOriginal(ref) && ref.kind==="FCS" && ref.sample && live.has(ref.sample))
      sources?.set(ref.sample,ref);
  }
  if(checked)openedProofs.set(view,checked);
  if(presentation!==undefined)Object.assign(view,{flowforge_presentation:presentation});
  return view;
}
function projectPayload(presentation?:Presentation){
  if(!presentation)return {};
  serializePresentation(presentation);
  return {presentation};
}
type StagedData = {id:string; sha:string; size:number};
type Draft = {text:string|Blob; events?:Uint8Array<ArrayBuffer>|Blob; digest?:string; staged?:StagedData};
export async function draftProject(presentation:Presentation|undefined, records:readonly ProjectProof[], previous?:string,
    stage?:{source:import("./library").Source; pending:string[]}):Promise<Draft> {
  if(records.length)return {text:await writeProject(presentation,records)};
  if(worker && sessions.has(worker)){
    if(stage){
      const {id,sha,sample}=stage.source;
      const binding={id,sha,sample};
      const result=await request<{id?:string;sha:string;size:number;text:string}>("stage_draft",{binding,previous});
      const staged=result.id ? {id:result.id,sha:result.sha,size:result.size} : undefined;
      if(staged)stage.pending.push(staged.id);
      if(!staged && result.sha!==previous)throw Error("Missing event data in server draft.");
      return {text:encodeWebProject(result.text,presentation),staged,digest:result.sha};
    }
    const frame=await request<Blob>("export_draft",projectPayload(presentation));
    const {meta,events}=await revisionParts(frame);
    if(!events)throw Error("Missing events in server draft.");
    const text=await checkedServerProject(meta,presentation);
    const digest=await fileDigest(events);
    return {text,events:digest===previous?undefined:events,digest};
  }
  const draft=await request<{text:string;events?:Uint8Array<ArrayBuffer>;digest:string}>("export_draft",{previous});
  return {...draft,text:encodeWebProject(draft.text,presentation)};
}
export async function writeNcfRevision(presentation?:Presentation){
  const draft=await request<string|{text:string;events:Uint8Array<ArrayBuffer>}>("export_revision");
  if(typeof draft==="string")return encodeWebProject(draft,presentation);
  return libraryFrame(encodeWebProject(draft.text,presentation),draft.events);
}
export async function writeProject(presentation?:Presentation,records:readonly ProjectProof[]=[]):Promise<string|Blob>{
  const remote=!!worker&&sessions.has(worker);
  const raw=await request<string|Blob>('export_project',remote?projectPayload(presentation):{});
  if(remote) {
    if(!(raw instanceof Blob) || records.length)throw Error("Unexpected hosted project format");
    return checkedServerProject(raw,presentation);
  }
  if(typeof raw!=="string")throw Error("Unexpected project format");
  return attachProofs(encodeWebProject(raw,presentation),records);
}
export async function chooseProjectFile():Promise<File|undefined>{
  return (await chooseFiles('.json,.ffpack'))[0];
}
export async function chooseSavedProject(){
  const [file]=await chooseFiles(".json");
  if(file)return readProject(await file.text());
}
export const mapWell=(sample_id:string,location:{plate:string;well:string}|null)=>request<Workspace>('map_well',{sample_id,location});
export const prepareSampleTransfer=(input:import("./sample-transfer-transaction").SampleTransferRequest)=>
  request<import("./sample-transfer-transaction").PreparedSampleTransfer>("removal_prepare_sample_transfer",input);
export const prepareRemoval=(input:import("./removal-transaction").RemovalRequest)=>
  request<import("./removal-transaction").PreparedRemoval>("removal_prepare",input);
export const switchRemoval=(token:string,direction:"commit"|"undo"|"redo")=>
  request<Workspace>("removal_switch",{token,direction});
export const discardRemoval=(token:string)=>request<boolean>("removal_discard",{token});
export const exportTemplate=(sample_id:string,plot_id?:string,keyword_names?:string[])=>request<AnalysisTemplate>('export_template',{sample_id,plot_id,keyword_names});
export const previewSpecimenTemplates=(input:import("./specimen-template").SpecimenPlan)=>request<import("./specimen-template").SpecimenPreview>("preview_specimen_templates",input);
export const applySpecimenTemplates=(input:import("./specimen-template").SpecimenPlan)=>request<Workspace>("apply_specimen_templates",input);
export const previewPlateTemplates=(input:import("./plate-preview").PlatePlan)=>request<import("./plate-preview").PlatePreview>("preview_plate_templates",input);
export const applyPlateTemplates=(input:import("./plate-preview").PlatePlan)=>request<Workspace>("apply_plate_templates",input);
export const previewTemplate=(input:TemplatePlan)=>request<TemplatePreview>('preview_template',input);
export const importTemplate=(input:TemplatePlan)=>request<Workspace>('apply_template',input);
export const setPlotPopulations=(sample_id:string,plot_ids:string[],gate_id:string|null)=>request<Workspace>('set_plot_populations',{sample_id,plot_ids,gate_id});
export const applyTemplate=(source_id:string,targets:string[])=>request<Workspace>('apply_template',{source_id,targets});
export const replaceSampleAnalysis=(source_id:string,targets:string[])=>request<Workspace>('replace_sample_analysis',{source_id,targets});
export const previewQuickWorkspace=(input:import('./quick-compensation').QuickPreviewInput)=>request<{workspace:Workspace}>('preview_quick_workspace',input);


// A different worker and plot-delta decoder per well. Reuse a warm, fully
// reconstructed view without issuing a costly full-view request. Bound RAM.
export async function keepWellsOpen(){
  await Promise.all([...sessions.values()].map(async sid=>{
    const r=await spaceFetch("/api/compute/touch",{method:"POST",headers:computeHeaders,body:JSON.stringify({sid})});
    if(!r.ok)throw Error("A server session expired. Reopen the affected well from your last save.");
  }));
}
export const saveServerWell=(name:string,presentation?:Presentation)=>request<{ok:true;id:string}>("save_well",{name,...projectPayload(presentation)});
export const wellSession=(id:string)=>slots.get(id)?.worker;
export const cachedWells=()=>Array.from(slots.keys());
export const hasWellEdits=()=>wellGates.size>0||Array.from(slots.values()).some(slot=>slot.dirty);
export function markViewEdited(well:string){const slot=slots.get(well);if(slot&&slot.worker===worker)slot.dirty=true;}
export function markWellSaved(owner=worker,view?:Workspace){
  for(const [id,slot] of slots)if(slot.worker===owner && (!view || slot.view===view)){
    slot.dirty=false;
    wellGates.delete(id);
    return true;
  }
  return false;
}
function activateWell(plan:ReturnType<typeof planWellSwitch<ReviewSlot>>, next:ReviewSlot){
  const memory=sessions.has(next.worker)?undefined:(navigator as Navigator & {deviceMemory?:number}).deviceMemory;
  const closed=plan.commit(next,memory,slot=>wellHeap.get(slot.worker));
  worker=next.worker;
  for(const slot of closed)endSession(slot.worker);
  return next.view;
}
// A cached well is immediately usable only if activation is synchronous.
// The same plan still checks ownership and protects dirty wells on commit.
export function cachedWellActivation(id:string){
  if(requests.size || !slots.has(id))return;
  const owner=worker, plan=planWellSwitch(slots,id), hit=plan.hit;
  if(!hit || plan.edited)return;
  return ()=>{
    if(worker!==owner || requests.size)throw Error("Well changed. Try again.");
    return activateWell(plan,hit);
  };
}
export async function reviewAcquisition(tube:Acquisition,confirmClose:(name:string)=>Promise<boolean>,file?:File,readSample?:()=>Promise<ArrayBuffer>,compute?:ComputeSource & {allowBrowser?:boolean},signal?:AbortSignal):Promise<Workspace|undefined>{
  signal?.throwIfAborted();
  const old=worker;
  // Loading a different well uses a separate worker. The current worker
  // stays resident after this switch, so its immutable draft can finish in
  // parallel. An older worker may be evicted and must finish its export first.
  const pending=[...requests.values()];
  if(pending.some(r=>!r.draft))throw Error("Finish the current operation before switching wells.");
  const closing=pending.filter(r=>r.owner!==old);
  if(closing.length)await Promise.allSettled(closing.map(r=>r.draft));
  const plan=planWellSwitch(slots,tube.id);
  const check=()=>{
    signal?.throwIfAborted();
    if(worker!==old || [...requests.values()].some(r=>!r.draft || r.owner!==old))
      throw Error("Well changed. Try again.");
    plan.check();
  };
  check();
  if(plan.edited){
    if(!await confirmClose(plan.edited.name))return;
    check();
  }
  const activate=(next:ReviewSlot)=>{
    check();
    return activateWell(plan,next);
  };
  if(plan.hit)return activate(plan.hit);
  let opening=createWorker();
  try {
    let view:Workspace | undefined;
    if(compute){
      const {allowBrowser,...source}=compute;
      try {
        view=await send<Workspace>(opening,"import_ncf_review",{compute:source});
        // A malformed success is not a capacity rejection. In particular
        // it must never turn a requested revision into the original well.
        if(!Array.isArray(view?.samples) || view.samples.length!==1)
          throw Error("Invalid server analysis response. Reopen the well.");
      } catch(error) {
        if(!(error instanceof ComputeCapacity) || !allowBrowser || source.revision || !readSample)throw error;
        check();
        endSession(opening);
        opening=createWorker();
      }
    }
    if(!view){
      const packed=!file&&tube.id==="1"?document.querySelector("#ncf-embedded")?.textContent:undefined;
      const bytes=await readSample?.();
      check();
      view=await send<Workspace>(opening,"import_ncf_review",{tube,file,packed,bytes});
    }
    const template=wellGates.get(tube.id);
    if(template){
      signal?.throwIfAborted();
      const presentation=(view as OpenedProject).flowforge_presentation;
      view=await send<Workspace>(opening,"apply_template",wellPlan(view,template));
      if(presentation)Object.assign(view,{flowforge_presentation:presentation});
    }
    // Receive the session id before closing a cancelled open, so the new
    // process is released rather than retained until the idle timeout.
    // Keep the old worker and its edits on a failed or cancelled import.
    return activate({worker:opening,view,name:tube.well+" "+tube.name,dirty:false});
  }catch(e){
    endSession(opening);
    throw e;
  }
}

// A plate lives for one tab. Retain immutable analysis definitions, never an
// event buffer per well. Reconstruct from the same snapshot/revision on reopen.
const wellGates=new Map<string,AnalysisTemplate>();
// Only one batch of inactive wells. A cached worker can be discarded only
// when its full analysis can be reconstructed from the same base and overlay.
let lastWellGroup:{before:Map<string,AnalysisTemplate|undefined>;applied:AnalysisTemplate}|undefined;
export function wellGroupUndoCount(){
  const last=lastWellGroup;
  if(!last||Array.from(last.before.keys()).some(id=>wellGates.get(id)!==last.applied))return 0;
  return last.before.size;
}
export function undoWellGroup(zh:boolean){
  const last=lastWellGroup;
  if(!last||!wellGroupUndoCount()||requests.size)
    throw Error(zh?"孔已更改或仍在计算，未撤销。":"Wells changed or still busy. Nothing undone.");
  // Check the entire scope before changing a single overlay or worker.
  for(const id of last.before.keys()){
    const slot=slots.get(id);
    if(slot?.dirty)throw Error(zh?"目标孔有未保存编辑，无法批量撤销。":"A target has unsaved edits. Cannot undo this batch.");
    if(slot&&slot.worker===worker)throw Error(zh?"请先返回来源孔再撤销。":"Return to the source well before undo.");
  }
  for(const [id,prior] of last.before){
    const slot=slots.get(id);
    if(slot){endSession(slot.worker);slots.delete(id);}
    if(prior)wellGates.set(id,prior);
    else wellGates.delete(id);
  }
  lastWellGroup=undefined;
}
export function wellGateCount(tube:Acquisition){
  return slots.get(tube.id)?.view.samples[0]?.gates.length ??
    wellGates.get(tube.id)?.gates.length ?? tube.gates.length;
}
export const hasGroupGates=(id:string)=>wellGates.has(id);
function wellPlan(view:Workspace,template:AnalysisTemplate):TemplatePlan{
  if(view.samples.length!==1||!view.active_id)throw Error("Expected one well");
  return {template,mode:"replace",targets:[view.active_id]};
}
export type WellInput={compute:ComputeSource}|{tube:Acquisition;file?:File;packed?:string;bytes?:ArrayBuffer};
export async function applyWellGroup(
  source:Acquisition, targets:Acquisition[], input:(tube:Acquisition)=>Promise<WellInput>,
  progress:(well:string,index:number)=>void, signal:AbortSignal, zh:boolean,
):Promise<Workspace|undefined>{
  const ids=new Set(targets.map(t=>t.id));
  if(!targets.length||ids.size!==targets.length||ids.has(source.id)||requests.size)
    throw Error(zh?"请重新拖入样本":"Drag the sample again");
  const current=worker;
  const check=()=>{
    signal.throwIfAborted();
    if(worker!==current)throw Error(zh?"当前孔已更改":"Current well changed");
    for(const t of targets)if(slots.get(t.id)?.dirty)
      throw Error(t.well+(zh?" 有临时编辑，请先保存。":" has unsaved edits. Save this well first."));
  };
  check();
  // Cold wells are evaluated one at a time. No eviction or change to the
  // current tab's decoder or edit history, even on a late validation error.
  async function isolated<T>(t:Acquisition, action:(w:Worker,v:Workspace)=>Promise<T>){
    const payload=await input(t);
    check();
    const temp=createWorker();
    try{
      const view=await send<Workspace>(temp,"import_ncf_review",payload);
      check();
      return await action(temp,view);
    }finally{await endSession(temp);}
  }
  const exportFrom=(w:Worker,v:Workspace)=>send<AnalysisTemplate>(w,"export_template",{sample_id:v.active_id});
  const cached=slots.get(source.id);
  const original=cached?await exportFrom(cached.worker,cached.view):
    wellGates.get(source.id)??await isolated(source,exportFrom);
  const template=gateTemplate(original,zh);
  let active:ReviewSlot|undefined;
  for(const [i,t] of targets.entries()){
    check();
    progress(t.well,i+1);
    const slot=slots.get(t.id);
    try{
      if(slot && slot.worker===current){
        active=slot;
        checkGatePreview(await previewTemplate(wellPlan(slot.view,template)),template,zh,slot.view.samples[0]);
      }else{
        await isolated(t,async(w,v)=>{
          const plan=wellPlan(v,template);
          checkGatePreview(await send<TemplatePreview>(w,"preview_template",plan),template,zh,v.samples[0]);
          check();
          const result=await send<Workspace>(w,"apply_template",plan);
          const applied=result.samples[0];
          if(result.samples.length!==1 || applied.id!==v.active_id || applied.events!==t.events ||
            applied.plots.length!==template.plots.length || applied.gates.length!==template.gates.length)
            throw Error("Incomplete gate transfer");
        });
      }
    }catch(e){
      if(signal.aborted)throw e;
      throw Error(t.well+" · "+(e instanceof Error?e.message:String(e)));
    }
  }
  check();
  // The active well is the only live mutation and goes last. Inactive clean
  // caches can be reopened from their verified template. No save or upload.
  const next=active?await importTemplate(wellPlan(active.view,template)):undefined;
  if(active)active.dirty=false; // group base is recoverable across cache eviction
  lastWellGroup=active?undefined:{
    before:new Map(targets.map(t=>[t.id,wellGates.get(t.id)])),applied:template,
  };
  for(const t of targets){
    const slot=slots.get(t.id);
    if(slot && slot!==active){endSession(slot.worker);slots.delete(t.id);}
    wellGates.set(t.id,template);
  }
  return next;
}

import type {PopulationInput, PopulationReport} from "./populations";
export const populationPreview=(input:PopulationInput)=>request<PopulationReport>("smart_population_preview",{input});
export const populationApply=(input:PopulationInput, token:string)=>request<Workspace>("smart_population_apply",{input,token});


// Use a warm analysis exactly as edited. A cold acquisition gets a transient
// worker and never evicts a review slot.
export async function previewImmuneWell(tube:Acquisition,load:()=>Promise<WellInput>,
  inputFor:(sample:import("./types").Sample)=>PopulationInput,signal:AbortSignal){
  const slot=slots.get(tube.id);
  const temp=slot?undefined:createWorker();
  try {
    const owner=slot?.worker??temp!;
    let view:Workspace;
    if(slot)view=slot.view;
    else {
      const payload=await load();
      signal.throwIfAborted();
      view=await send<Workspace>(owner,"import_ncf_review",payload);
      signal.throwIfAborted();
      const template=wellGates.get(tube.id);
      if(template)view=await send<Workspace>(owner,"apply_template",wellPlan(view,template));
    }
    signal.throwIfAborted();
    const s=view.samples[0];
    if(view.samples.length!==1||view.active_id!==s.id||s.events!==tube.events)
      throw Error("Unexpected well or event count");
    const input=inputFor(s);
    const report=await send<PopulationReport>(owner,"smart_population_preview",{input});
    signal.throwIfAborted();
    if(slots.get(tube.id)!==slot)throw Error("Well changed");
    return {input,report};
  } finally {
    if(temp)await endSession(temp);
  }
}
export const wellHasQc=(id:string)=>slots.get(id)?.view.samples[0]?.gates.some(g=>"quality" in g)??false;
export const wellNeedingSaveBeforeSwitch=(id:string)=>planWellSwitch(slots,id).editedId;
