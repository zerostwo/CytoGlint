import { percentage as percent } from "./NumericReadout";
import {afterAutoLink,autoDependents,tubeName} from "./auto-recovery";
import {useAutoGroupLinks} from "./AutoGroupLinks";
import {sampleIsSpectral} from "./experiment-hierarchy";
import type {CompensationAction} from "./compensation-tree";
import { formatNumber } from "./display-number";
import {formatAvailableNumber} from './availability';
import {useEffect,useRef,useState} from 'react';
import {FilePlus2,ListChecks,ScanLine,X} from 'lucide-react';
import {importControlFcs,selectSample} from './bridge';
import {matchedPreview,controlReadiness, emptyControl, importControls, pulseOf, selectParameters, type GateStep, type ImportAction, type ImportRow, type Statistic} from './auto-control-import';
import {ControlImportStatus,ControlMatchReview,sampleName} from './AutoControlReview';
import './styles/AutoCompensation.css';
import {useI18n} from './i18n';
import ControlGateGenerator from './ControlGateGenerator';
import type {ControlGateInput,ControlGateProposal,GeneratedControlGates} from './control-gate-types';
import {autoGatePlan,matchesAutoGates} from './auto-gates';
import {AutoGateReview} from './AutoGateReview';
import {AutoSpilloverTable} from './AutoSpilloverTable';
import {fluorescenceEligibility} from './quick-compensation';
import type {Workspace, Sample, CompensationState} from './types';
import type {AutoGatePreview, AutoCompensationControl, AutoCompensationInput, AutoCompensationReport, AutoCompensationContribution} from './auto-compensation-types';

type Props = {
  workspace: Workspace;
  previewSaved?: boolean;
  matchLoaded?: boolean;
  onNewSpecimen?:()=>void;
  initialPlan?: {input:AutoCompensationInput;link:boolean};
  onPreviewAutoGates?: (input:AutoCompensationInput) => Promise<AutoGatePreview>;
  onApplyAutoGates?: (input:AutoCompensationInput,base:string) => Promise<AutoGatePreview|null>;
  busy: boolean;
  backendError?: string;
  onClose: () => void;
  onImportFiles?:ImportAction;
  onCalculate: (input: AutoCompensationInput, group?:boolean) => Promise<AutoCompensationReport>;
  allowLinkPreview?:boolean;
  onApply: (input: AutoCompensationInput, scope?:CompensationAction, groupBase?:string) => Promise<boolean>;
  onRefresh: (targetId:string) => Promise<boolean>;
  onResume: (targetId:string, parameters?:string[]) => Promise<boolean>;
  onClearSetup: (targetId:string) => Promise<boolean>;
  onProposeGates: (input:ControlGateInput) => Promise<ControlGateProposal>;
  onApplyGates: (input:ControlGateInput) => Promise<GeneratedControlGates|null>;
};

/** Read-only backend evidence; contributions are never reconstructed from the aggregate. */
export function AutoCompensationContributionDetails({contribution,report,samples}:{contribution:AutoCompensationContribution;report:AutoCompensationReport;samples:Sample[]}) {
  const {t}=useI18n();
  const sampleLabel=(id:string)=>{const sample=samples.find(item=>item.id===id);return sample?`${sample.name} (${id})`:t('autoComp.contributionMissingSample',{id});};
  const gateLabel=(sampleId:string,gateId:string)=>{const gate=samples.find(item=>item.id===sampleId)?.gates.find(item=>item.id===gateId);return gate?`${gate.name} (${gateId})`:t('autoComp.contributionMissingGate',{id:gateId});};
  const population=report.populations.find(item=>item.parameter===contribution.parameter&&item.sample_id===contribution.sample_id);
  const column=contribution.automatic_column,aggregateSource=report.channels.indexOf(contribution.parameter);
  return <div data-contribution-source={contribution.parameter} data-contribution-donor={contribution.sample_id}>
    <p>{t('autoComp.contributionDonor',{name:sampleLabel(contribution.sample_id)})}</p>
    <p>{t('autoComp.contributionOwned',{parameters:contribution.owned_parameters.join(', ')})}</p>
    {population?<dl><dt>{t('autoComp.positive')}</dt><dd>{sampleLabel(population.sample_id)} · {gateLabel(population.sample_id,population.positive_gate_id)} · {t('autoComp.contributionEvents',{count:formatNumber(population.positive_events,0)})}</dd><dt>{t('autoComp.negative')}</dt><dd>{sampleLabel(population.negative_sample_id)} · {gateLabel(population.negative_sample_id,population.negative_gate_id)} · {t('autoComp.contributionEvents',{count:formatNumber(population.negative_events,0)})}</dd></dl>:<p className="muted small">{t('autoComp.contributionNoPopulation')}</p>}
    <div className="matrix-table-scroll"><table className="auto-comp-counts"><caption>{t('autoComp.contributionColumn',{source:contribution.parameter})}</caption><thead><tr><th>{t('autoComp.contributionReceiver')}</th><th>{t('autoComp.contributionStandalone')}</th><th>{t('autoComp.contributionAggregate')}</th></tr></thead><tbody>{column.receivers.map((receiver,row)=>{const aggregateRow=report.channels.indexOf(receiver);return <tr key={receiver}><th scope="row">{receiver}</th><td><output aria-label={t('autoComp.contributionValue',{source:contribution.parameter,target:receiver})}>{percent(column.parameter!==contribution.parameter?undefined:column.values[row])}</output></td><td><output aria-label={t('autoComp.contributionAggregateValue',{source:contribution.parameter,target:receiver})}>{percent(aggregateRow<0||aggregateSource<0?undefined:report.matrix[aggregateRow]?.[aggregateSource])}</output></td></tr>;})}</tbody></table></div>
    <p className="muted small">{t('autoComp.contributionIdentity')}</p>
  </div>;
}
export function AutoCompensationContributionReview({report,samples,saved=false}:{report:AutoCompensationReport;samples:Sample[];saved?:boolean}) {
  const {t}=useI18n();const contributions=report.contributions??[];
  const [selection,setSelection]=useState('');
  const key=(item:AutoCompensationContribution)=>JSON.stringify([item.sample_id,item.parameter]);
  const selected=contributions.find(item=>key(item)===selection)??contributions[0];
  return <section className="auto-comp-live" aria-label={t(saved?'autoComp.contributionSaved':'autoComp.contributionTitle')}>
    <h3>{t(saved?'autoComp.contributionSaved':'autoComp.contributionTitle')}</h3><p className="muted small">{t('autoComp.contributionHelp')}</p>
    {selected?<><label>{t('autoComp.contributionSelect')} <select aria-label={t('autoComp.contributionSelect')} value={key(selected)} onChange={event=>setSelection(event.target.value)}>{contributions.map(item=>{const sample=samples.find(sample=>sample.id===item.sample_id);return <option key={key(item)} value={key(item)}>{item.parameter} · {sample?`${sample.name} (${item.sample_id})`:t('autoComp.contributionMissingSample',{id:item.sample_id})}</option>;})}</select></label><AutoCompensationContributionDetails contribution={selected} report={report} samples={samples}/></>:<p className="muted small">{t('autoComp.contributionUnavailable')}</p>}
  </section>;
}

export default function AutoCompensation({workspace,onNewSpecimen,initialPlan,onPreviewAutoGates,onApplyAutoGates,matchLoaded,previewSaved,allowLinkPreview,busy,backendError='',onClose,onImportFiles,onCalculate,onApply,onRefresh,onResume,onClearSetup,onProposeGates,onApplyGates}: Props) {
  const {t,diagnostic,locale}=useI18n();
  const l=(en:string,cn:string)=>locale==="zh-CN"?cn:en;
  const [targetId]=useState(workspace.active_id);
  const target=workspace.samples.find(sample=>sample.id===targetId);
  const saved=target?.auto_compensation;
  const initial=initialPlan?.input.target_sample_id===targetId?initialPlan:undefined;
  const defaults=initial?.input??saved?.input;
  const supportsBatch=!!onPreviewAutoGates&&!!onApplyAutoGates;
  const [batch,setBatch]=useState<{workspace:Workspace;request:AutoCompensationInput;preview:AutoGatePreview;matched:boolean}>();
  const [committed,setCommitted]=useState<AutoGatePreview>();
  const eligible=(target?.original_channels??[]).filter(channel=>fluorescenceEligibility(channel)!=='excluded').map(channel=>channel.name);
  const duplicates=[...new Set(eligible.filter((name,i)=>eligible.indexOf(name)!==i))];
  const parameters=eligible.filter(name=>!duplicates.includes(name));
  const [controls,setControls]=useState<AutoCompensationControl[]>(()=>defaults?defaults.controls.map(control=>({...control})):parameters.map(parameter=>emptyControl(parameter)));
  const rowDrafts=useRef(new Map<string,AutoCompensationControl>());
  const [defaultStatistic,setDefaultStatistic]=useState<Statistic>(controls[0]?.statistic??'median');
  const [imports,setImports]=useState<ImportRow[]>([]);
  const [review,setReview]=useState(false);
  const [showImports,setShowImports]=useState(true);
  const [stopping,setStopping]=useState(false);
  const stopRequested=useRef(false);
  const picker=useRef<HTMLInputElement>(null);
  const [universal,setUniversal]=useState(!!defaults?.universal_negative);
  const [negativeSample,setNegativeSample]=useState(defaults?.universal_negative?.sample_id??'');
  const [negativeGate,setNegativeGate]=useState(defaults?.universal_negative?.gate_id??'');
  const [report,setReport]=useState<AutoCompensationReport|null>(null);
  const setupSection=useRef<HTMLDivElement>(null);
  const controlGrid=useRef<HTMLDivElement>(null);
  const reviewSource=(source?:string)=>{
    const host=controlGrid.current;
    const row=host && Array.from(host.querySelectorAll<HTMLElement>("[data-control]"))
      .find(item=>item.dataset.control===source);
    if(!host||!row){setupSection.current?.scrollIntoView({block:'start'});return;}
    host.scrollLeft=0;
    host.scrollTop+=row.getBoundingClientRect().top-host.getBoundingClientRect().top-host.clientHeight/2;
    host.scrollIntoView({block:"center"});
    row.querySelector("select")?.focus({preventScroll:true});
  };
  const resultSection=useRef<HTMLElement>(null);
  const calculatedFor=useRef<Workspace|undefined>(undefined);
  const stale=!!report&&calculatedFor.current!==workspace;
  const [updateAccepted,acceptUpdate]=useState(false);
  const [reviewLinks,chooseReview]=useState(false);
  const canGroup=!!allowLinkPreview&&!!target&&!target.compensation_source_id&&!target.ordinary_source&&
    !target.ordinary_control&&!target.fcs_detector_spectral&&!sampleIsSpectral(target);
  const [groupLinks,setGroupLinks]=useState(!!initial?.link&&canGroup);
  const scope=!groupLinks&&report&&allowLinkPreview&&target?afterAutoLink(workspace,target.id):undefined;
  const dependents=report&&target?autoDependents(workspace,[target.id]):[];
  const scopeIds=new Set(scope?.ids);
  const scopeNames=scope?workspace.samples.filter(s=>scopeIds.has(s.id)).map(tubeName):[];
  useEffect(()=>{
    if(report)resultSection.current?.scrollIntoView({block:'start'});
  },[report]);
  const [emptyPolicy,setEmptyPolicy]=useState<'require_events'|'zero_statistics'>(defaults?.empty_population_policy??'require_events');
  const [error,setError]=useState('');
  const [pending,setPending]=useState<'calculate'|'apply'|'saved'|'import'|null>(null);
  const [overwriteAcknowledged,setOverwriteAcknowledged]=useState(false);
  const [queue,setQueue]=useState<(GateStep & {previewOnOpen?:{position:number;total:number}})[]>([]);
  const generator=queue[0];
  const manual=saved?.manual_parameters??[];
  const needsOverwriteReview=manual.length>0;
  const locked=busy||pending!==null;
  const invalidate=()=>{setReport(null);setError('');setOverwriteAcknowledged(false);acceptUpdate(false);chooseReview(false);};
  const selected=controls.map(c=>c.parameter);
  const shared=universal?{sample_id:negativeSample,gate_id:negativeGate}:null;
  const check=(rows:AutoCompensationControl[])=>controlReadiness(rows,workspace.samples,parameters,shared);
  const {compatible:samples,hasGate,ready,valid:readyToCalculate}=check(controls);
  const batchPlan=supportsBatch&&!readyToCalculate&&!review
    ? autoGatePlan(controls,workspace.samples,parameters,shared) : undefined;
  const sampleById=(id:string)=>samples.find(sample=>sample.id===id);
  const current=!!target&&targetId===workspace.active_id;
  const valid=current&&!review&&readyToCalculate;
  const input=(rows=controls):AutoCompensationInput=>({target_sample_id:targetId!,controls:rows.map(control=>({...control})),universal_negative:shared,empty_population_policy:emptyPolicy});
  const group=useAutoGroupLinks(workspace,target,input(),stale?null:report);
  const update=(parameter:string,change:Partial<AutoCompensationControl>)=>{invalidate();setControls(rows=>rows.map(row=>row.parameter===parameter?{...row,...change}:row));};
  const selectRows=(next:string[])=>{
    invalidate();
    for(const row of controls)rowDrafts.current.set(row.parameter,row);
    setControls(selectParameters(next,rowDrafts.current,defaultStatistic));
  };
  const toggle=(parameter:string)=>selectRows(parameters.filter(name=>name===parameter?!selected.includes(name):selected.includes(name)));
  const bulkStatistic=(statistic:Statistic)=>{
    invalidate();
    setDefaultStatistic(statistic);
    for(const [name,row] of rowDrafts.current)rowDrafts.current.set(name,{...row,statistic});
    setControls(rows=>rows.map(row=>({...row,statistic})));
  };
  const statisticValue=controls.every(row=>row.statistic===controls[0]?.statistic)?controls[0]?.statistic??defaultStatistic:'mixed';
  const importFiles=async(files:File[])=>{
    if(!onImportFiles||!files.length||!targetId||locked||!current)return;
    invalidate();setReview(false);setShowImports(true);setPending('import');setStopping(false);stopRequested.current=false;
    setImports(files.map(file=>({name:file.name,state:'queued'})));
    try{
      const ran=await onImportFiles(async()=>{
        const result=await importControls(files,workspace,targetId,importControlFcs,selectSample,setImports,()=>stopRequested.current);
        if(result.restoreError)setError(result.restoreError);
        if(result.view.active_id===targetId&&controls.some(c=>!c.sample_id)&&result.rows.some(row=>row.state==='loaded'))setReview(true);
        return result.view;
      });
      if(!ran){setImports([]);setError('autoComp.actionFailed');}
    }catch(cause){setError(cause instanceof Error?cause.message:String(cause));}
    finally{setPending(null);}
  };
  // Matching changes only this draft. Send the exact reviewed rows to the
  // read-only calculation before React commits the local state change.
  const calculate=async(rows=controls)=>{
    if(!current||locked||!check(rows).valid)return;
    invalidate();calculatedFor.current=workspace;setPending('calculate');
    try{setReport(await onCalculate(input(rows),groupLinks));}
    catch(cause){setError(cause instanceof Error?cause.message:String(cause));}
    finally{setPending(null);}
  };
  // A manual negative remains in the local draft while a shared tube is
  // selected. Only the active roles go to the batch planner.
  const withHiddenNegatives=(rows:AutoCompensationControl[],previous:AutoCompensationControl[])=>
    rows.map((row,i)=>shared && previous[i]?.sample_id===row.sample_id
      ? {...row,negative_gate_id:previous[i].negative_gate_id} : row);
  const mismatch=l('Control assignments changed. Preview again.','对照分配已变化，请重新预览。');
  const previewBatch=async(rows=controls,matched=false)=>{
    if(!current||locked||!onPreviewAutoGates||!onApplyAutoGates)return;
    const plan=autoGatePlan(rows,workspace.samples,parameters,shared);
    if(!plan)return;
    invalidate();
    setControls(withHiddenNegatives(plan.rows,rows));
    if(!plan.missing){await calculate(plan.rows);return;}
    const request=input(plan.rows);
    setPending('calculate');
    try{
      const preview=await onPreviewAutoGates(request);
      if(!matchesAutoGates(request,preview))throw Error(mismatch);
      setBatch({workspace,request,preview,matched});
    }catch(cause){setError(cause instanceof Error?cause.message:String(cause));}
    finally{setPending(null);}
  };
  const commitBatch=async()=>{
    if(!batch||batch.workspace!==workspace||locked||!current||!onApplyAutoGates)return;
    setPending('apply');setError('');
    try{
      const result=await onApplyAutoGates(batch.request,batch.preview.base);
      if(!result){setError(t('autoComp.actionFailed'));return;}
      if(!matchesAutoGates(batch.request,result))throw Error(mismatch);
      setControls(withHiddenNegatives(result.input.controls,controls));
      if(shared)setNegativeGate(result.input.universal_negative!.gate_id);
      setCommitted(result);
      setBatch(undefined);
    }catch(cause){setError(cause instanceof Error?cause.message:String(cause));}
    finally{setPending(null);}
  };
  // A successful gate edit installs a fresh workspace. Bind the matrix to that
  // revision only, and let the group planner validate its new membership.
  useEffect(()=>{
    if(!committed||locked)return;
    setCommitted(undefined);
    if(!current||!readyToCalculate){setError(mismatch);return;}
    if(groupLinks)void calculate(committed.input.controls);
    else {calculatedFor.current=workspace;setReport(committed.report);}
  },[committed,locked,workspace]);
  const acceptMatches=(rows:AutoCompensationControl[],action:'table'|'preview'|'batch'|GateStep[])=>{
    if(!review||locked||!current)return;
    invalidate();setControls(rows);setReview(false);
    if(action==='preview')void calculate(rows);
    if(action==='batch')void previewBatch(rows);
    if(Array.isArray(action))setQueue(action.map((step,i)=>({...step,previewOnOpen:{position:i+1,total:action.length}})));
  };
  // A shortcut may start a read. Never commit on entry, edits or a StrictMode replay.
  const firstEntry=useRef(true);
  useEffect(()=>{
    if(!firstEntry.current||locked)return;
    firstEntry.current=false;
    if(initialPlan&&!initial){setError(mismatch);return;}
    // The main action previews either a valid saved plan or an unambiguous,
    // complete set of loaded controls. Only the explicit match command opens
    // review on a miss. The setup action always leaves the draft alone.
    if ((previewSaved || matchLoaded) && !defaults && target && current && controls.length) {
      const propose = !!previewSaved && !matchLoaded && supportsBatch;
      const matched = !duplicates.length && matchedPreview(target,workspace.samples,parameters,propose);
      if (matched && check(matched).valid) {
        setControls(matched);
        void calculate(matched);
      } else if (matched && propose) {
        void previewBatch(matched,true);
      } else if (matchLoaded) setReview(true);
      return;
    }
    if(initial&&!valid)void previewBatch();
    else if((initial||(previewSaved&&saved?.status==='valid'))&&valid)void calculate();
  },[locked]);
  const blocked=locked||!valid||!report||stale||group.blocked||(groupLinks&&(!canGroup||!report.group_links?.base))||(needsOverwriteReview&&!overwriteAcknowledged)||(dependents.length>0&&!updateAccepted);
  const apply=async()=>{if(blocked)return;setError('');setPending('apply');try{if(await onApply(input(),reviewLinks?scope:undefined,groupLinks?report?.group_links?.base:undefined))onClose();else setError('autoComp.applyFailed');}catch(cause){setError(cause instanceof Error?cause.message:String(cause));}finally{setPending(null);}};
  const savedAction=async(action:()=>Promise<boolean>)=>{if(locked||!current)return;invalidate();setPending('saved');try{if(!await action())setError('autoComp.actionFailed');}catch(cause){setError(cause instanceof Error?cause.message:String(cause));}finally{setPending(null);}};
  const sampleOptions=(selected='',row=false)=> <><option value="">{t(selected&&row?'autoComp.exclude':'autoComp.select')}</option>{selected&&!sampleById(selected)&&<option value={selected}>{t('autoComp.unavailableSample',{name:workspace.samples.find(sample=>sample.id===selected)?.name??selected})}</option>}{samples.map(sample=><option key={sample.id} value={sample.id}>{sampleName(sample,samples)}</option>)}</>;
  const gateOptions=(id:string,selected:string|null,newMain=false)=> <><option value="">{newMain?l('Generate Main gate','自动生成主群门'):t('autoComp.select')}</option>{selected&&!hasGate(id,selected)&&<option value={selected}>{t('autoComp.missingGate',{id:selected})}</option>}{sampleById(id)?.gates.filter(gate=>gate.available!==false).map(gate=><option key={gate.id} value={gate.id}>{gate.name} · {formatAvailableNumber(gate.count,gate.available,0)}</option>)}</>;
  const liveChannels=saved?.input.controls.map(control=>control.parameter)??[];
  const coefficient=(model:CompensationState|null|undefined,source:string,receiver:string,isBaseline=false)=>{
    if(!model)return isBaseline?'—':target?.compensated?t('autoComp.unknownApplied'):`${source===receiver?100:0}%`;
    if(model.method!=='compensation')return t('autoComp.notOrdinary');
    const sourceIndex=target?.original_channels.findIndex(channel=>channel.name===source)??-1;
    const receiverIndex=target?.original_channels.findIndex(channel=>channel.name===receiver)??-1;
    const column=model.channels.indexOf(sourceIndex),row=model.channels.indexOf(receiverIndex);
    const value=column<0||row<0?(source===receiver?1:0):model.matrix[row]?.[column];
    return percent(value);
  };
  if(batch){
    const changed=!current||batch.workspace!==workspace;
    const back=()=>{setBatch(undefined);invalidate();};
    return <div className="modal-backdrop"><section className="modal auto-compensation-dialog ac-setup ac-batch"
      role="dialog" aria-modal="true" aria-labelledby="ac-batch-heading" aria-busy={locked}
      data-auto-matched={batch.matched || undefined}>
      <div className="modal-heading">
        <h2 id="ac-batch-heading">{l('Review gates & matrix','核对门与矩阵')} · {target?.name}</h2>
        <button className="icon-button" disabled={locked} aria-label={t('signal.closeCompensation')} onClick={back}><X size={18}/></button>
      </div>
      <AutoGateReview request={batch.request} preview={batch.preview} samples={workspace.samples} disabled={locked||changed}/>
      {(changed||backendError||error)&&<p className="inline-error" role="alert">{changed?mismatch:diagnostic(backendError||error)}</p>}
      <div className="modal-footer">
        <small>{batch.matched && l('Check filename matches. ','请核对文件名匹配。')}
          {l('Only gates and plots are created. Apply compensation separately.','本步创建门和图，补偿需另行应用。')}</small>
        <button type="button" className="button" disabled={locked} onClick={back}>{t('autoComp.returnToTable')}</button>
        <button type="button" className="button primary" data-apply-gates="" disabled={locked||changed} onClick={()=>void commitBatch()}>
          {locked?t('controlGates.applying'):l('Create all gates','确认生成全部门')}
        </button>
      </div>
    </section></div>;
  }
  const generatorSample=generator&&workspace.samples.find(s=>s.id===generator.sampleId);
  if(generator&&generatorSample&&current)return <ControlGateGenerator
    key={JSON.stringify([generator.sampleId,generator.parameter])}
    purpose="ordinary" sample={generatorSample} parameter={generator.parameter}
    parameters={selected} sharedNegative={universal} busy={busy} backendError={backendError}
    previewOnOpen={generator.previewOnOpen} onBack={()=>setQueue([])}
    onPreview={onProposeGates} onApply={onApplyGates} onGenerated={result=>{
      if((result.purpose??'ordinary')!=='ordinary'||result.sample_id!==generator.sampleId||
          result.source_parameter!==generator.parameter||!result.negative_gate_id||!result.positive_gate_id){
        setError('spectralGates.resultMismatch');setQueue([]);return;
      }
      update(generator.parameter,{sample_id:result.sample_id,negative_gate_id:result.negative_gate_id,positive_gate_id:result.positive_gate_id});
      setQueue(steps=>steps.slice(1));
    }}/>;
  return <div className="modal-backdrop"><section className="modal auto-compensation-dialog ac-setup" role="dialog" aria-modal="true" aria-labelledby="auto-comp-title" aria-busy={locked}>
    <div className="modal-heading"><div><span className="eyebrow">{t('signal.processing')}</span><h2 id="auto-comp-title">{t('autoComp.title')}</h2></div><div className="modal-heading-actions"><button className="icon-button" disabled={locked} aria-label={t('signal.closeCompensation')} onClick={onClose}><X size={18}/></button></div></div>
    <div ref={setupSection} className="ac-toolbar ac-target">
      <strong>{target?t('autoComp.target',{name:sampleName(target,workspace.samples)}):t('autoComp.missingTarget')}</strong>
      {onNewSpecimen&&!initialPlan&&!review&&!controls.some(c=>c.sample_id)&&<button type="button" className="button" disabled={locked} onClick={onNewSpecimen}>
        {l("New control specimen…","新建对照标本…")}</button>}
      {onImportFiles&&<>
        <input type="file" hidden ref={picker} accept=".fcs" multiple aria-label={t('autoComp.addFcs')} disabled={locked||!current} onChange={event=>{const files=Array.from(event.target.files??[]);event.target.value='';void importFiles(files);}}/>
        <button type="button" className="button" disabled={locked||!current} title={t('autoComp.importHelp')} onClick={()=>picker.current?.click()}><FilePlus2 size={14}/>{t('autoComp.addFcs')}</button>
      </>}
      {canGroup&&<label className="ac-group-toggle"><input type="checkbox" data-group-links="" checked={groupLinks}
        disabled={locked||!current} onChange={e=>{invalidate();setGroupLinks(e.target.checked)}}/>
        {l("Link all samples in group","链接同组全部样本")}</label>}
      <button type="button" className="button" disabled={locked||!current||!controls.length} aria-expanded={review} onClick={()=>setReview(!review)}><ListChecks size={14}/>{t('autoComp.matchFiles')}</button>
    </div>
    {!current&&<p className="inline-error" role="alert">{t('autoComp.targetChanged')}</p>}
    {!!imports.length&&<ControlImportStatus expanded={showImports} setExpanded={setShowImports} rows={imports} samples={workspace.samples} parameters={selected} importing={pending==='import'} stopping={stopping} stop={()=>{stopRequested.current=true;setStopping(true)}}/>}
    <details className="ac-guide"><summary>{t('autoComp.setupHelp')}</summary>
      <p>{t('autoComp.description')}</p><p>{t('autoComp.original')}</p><p>{t('autoComp.emptyHelp')}</p>
    </details>
    {saved&&!review&&pending!=='import'&&<details className="ac-guide ac-saved" open={!previewSaved||saved.status!=='valid'||!!saved.report?.warnings.length}>
      <summary>{t('autoComp.liveTitle')} · {t(saved.status==='valid'?'autoComp.liveValid':'autoComp.liveInvalid')}</summary>
      <section className="auto-comp-live" aria-label={t('autoComp.liveTitle')}>
      <p className="muted small">{t('autoComp.liveHelp')}</p>
      {saved.status==='invalid'&&<><p role="alert" className="alert warning">{t('autoComp.invalidHelp')}</p>{saved.error&&<p className="inline-error">{diagnostic(saved.error)}</p>}</>}
      <div className="matrix-table-scroll"><table className="auto-comp-live-table"><caption>{t('autoComp.comparison')}</caption><thead><tr><th>{t('autoComp.parameter')}</th><th>{t('autoComp.state')}</th>{liveChannels.map(channel=><th key={channel}>{channel}</th>)}<th/></tr></thead><tbody>{liveChannels.map(source=><tr key={source}><th scope="row">{source}</th><td><span className={manual.includes(source)?'auto-comp-mode manual':'auto-comp-mode'}>{t(manual.includes(source)?'autoComp.manual':saved.status==='invalid'?'autoComp.held':'autoComp.automatic')}</span></td>{liveChannels.map(receiver=><td key={receiver}><span><small>{t('autoComp.applied')}</small><output aria-label={t('autoComp.appliedCell',{source,target:receiver})}>{coefficient(target?.compensation_state,source,receiver)}</output></span><span><small>{t('autoComp.baseline')}</small><output aria-label={t('autoComp.baselineCell',{source,target:receiver})}>{coefficient(saved.status==='valid'?saved.automatic_model:null,source,receiver,true)}</output></span></td>)}<td><button className="button compact" disabled={locked||!current||saved.status!=='valid'||!manual.includes(source)} onClick={()=>void savedAction(()=>onResume(targetId!,[source]))}>{t('autoComp.resumeRow',{channel:source})}</button></td></tr>)}</tbody></table></div>
      {saved.status==='valid'&&!!saved.report?.warnings.length&&<ul className="alert warning">{saved.report.warnings.map((warning,index)=><li key={index}>{diagnostic(warning)}</li>)}</ul>}
      {saved.report&&<AutoCompensationContributionReview report={saved.report} samples={workspace.samples} saved/>}
      <div className="auto-comp-live-actions"><button className="button" disabled={locked||!current} onClick={()=>void savedAction(()=>onRefresh(targetId!))}>{t('autoComp.refresh')}</button><button className="button" disabled={locked||!current||saved.status!=='valid'||!manual.length} onClick={()=>void savedAction(()=>onResume(targetId!))}>{t('autoComp.resumeAll')}</button><button className="button" disabled={locked||!current} onClick={()=>void savedAction(()=>onClearSetup(targetId!))}>{t('autoComp.detach')}</button></div>
      </section>
    </details>}
    <fieldset disabled={locked||!current} className="auto-comp-inputs">
      <legend>{t('autoComp.channels')}</legend>
      <div className="ac-toolbar ac-options">
        <div role="group" aria-label={t('autoComp.selectPulse')}>{(['area','height','all'] as const).map(pulse=>{
          const names=parameters.filter(parameter=>pulse==='all'||pulseOf(parameter)===pulse);
          if(pulse==='all'&&!parameters.some(name=>pulseOf(name)!==pulseOf(parameters[0])))return null;
          const active=names.length===selected.length&&names.length>0&&names.every(name=>selected.includes(name));
          return <button key={pulse} data-pulse={pulse} type="button" className="button compact" disabled={!names.length} aria-pressed={active} onClick={()=>selectRows(names)}>{t(pulse==='area'?'autoComp.areaAll':pulse==='height'?'autoComp.heightAll':'autoComp.allPulses')}</button>;
        })}</div>
        <label>{t('autoComp.statistic')} <select aria-label={t('autoComp.statisticsAll')} value={statisticValue} onChange={e=>bulkStatistic(e.target.value as Statistic)}>
          {statisticValue==='mixed'&&<option value="mixed" disabled>{t('autoComp.mixed')}</option>}
          <option value="median">{t('autoComp.median')}</option><option value="mean">{t('autoComp.mean')}</option>
        </select></label>
      <label>{t('autoComp.emptyPolicy')} <select aria-label={t('autoComp.emptyPolicy')} value={emptyPolicy} onChange={event=>{invalidate();setEmptyPolicy(event.target.value as typeof emptyPolicy);}}><option value="zero_statistics">{t('autoComp.emptyZero')}</option><option value="require_events">{t('autoComp.emptyRequire')}</option></select></label>
        {report&&!review&&<button className="button compact" type="button" data-return-matrix=""
          onClick={()=>{resultSection.current?.scrollIntoView({block:'start'});resultSection.current?.querySelector<HTMLElement>('.ac-spill-grid')?.focus({preventScroll:true});}}>
          {t('autoComp.result')} ↓</button>}
        {!review&&<strong className={readyToCalculate?'ac-ok':''}>{t('autoComp.ready',{ready,total:controls.length})}</strong>}
      </div>
      {!!duplicates.length&&<p className="ac-caution">{t('autoComp.duplicateChannels',{names:duplicates.join(', ')})}</p>}
      <div className="channel-checks">{parameters.map((parameter,index)=><label key={`${parameter}-${index}`}><input type="checkbox" checked={controls.some(row=>row.parameter===parameter)} onChange={()=>toggle(parameter)}/>{parameter}</label>)}</div>
      {review&&<ControlMatchReview controls={controls} samples={workspace.samples} targetId={targetId} shared={shared} parameters={parameters} imports={imports} batch={supportsBatch} onAccept={acceptMatches} onClose={()=>setReview(false)}/>}
      {!review&&<><div className="auto-comp-grid-scroll" ref={controlGrid}><table className="auto-comp-grid"><thead><tr>{['parameter','sample','negative','positive','statistic'].map(key=><th key={key}>{t(`autoComp.${key}`)}</th>)}</tr></thead><tbody>{controls.map(control=><tr key={control.parameter} data-control={control.parameter}><th scope="row">{control.parameter}</th>
        <td><div className="ac-sample"><select aria-label={t('autoComp.sampleFor',{channel:control.parameter})} value={control.sample_id} onChange={event=>{
          if(event.target.value)update(control.parameter,{sample_id:event.target.value,negative_gate_id:null,positive_gate_id:''});
          else {toggle(control.parameter);rowDrafts.current.delete(control.parameter);}
        }}>{sampleOptions(control.sample_id,true)}</select><button type="button" className="button compact control-gate-open" disabled={!sampleById(control.sample_id)} aria-label={t('controlGates.openFor',{parameter:control.parameter})} onClick={()=>{invalidate();setQueue([{parameter:control.parameter,sampleId:control.sample_id}])}} title={t('controlGates.open')}><ScanLine size={14} aria-hidden/><span>{t('controlGates.open')}</span></button></div></td>
        <td>{universal?<span className="muted">{t('autoComp.universalUsed')}</span>:<select disabled={!sampleById(control.sample_id)} aria-label={t('autoComp.negativeFor',{channel:control.parameter})} value={control.negative_gate_id??''} onChange={event=>update(control.parameter,{negative_gate_id:event.target.value||null})}>{gateOptions(control.sample_id,control.negative_gate_id)}</select>}</td>
        <td><select disabled={!sampleById(control.sample_id)} aria-label={t('autoComp.positiveFor',{channel:control.parameter})} value={control.positive_gate_id} onChange={event=>update(control.parameter,{positive_gate_id:event.target.value})}>{gateOptions(control.sample_id,control.positive_gate_id)}</select></td>
        <td><select aria-label={t('autoComp.statisticFor',{channel:control.parameter})} value={control.statistic} onChange={event=>update(control.parameter,{statistic:event.target.value as 'median'|'mean'})}><option value="median">{t('autoComp.median')}</option><option value="mean">{t('autoComp.mean')}</option></select></td>
      </tr>)}</tbody></table></div>
      </>}
      {(!review||supportsBatch)&&<>
      <label className="auto-comp-universal-toggle"><input type="checkbox" checked={universal} onChange={event=>{invalidate();setUniversal(event.target.checked);}}/>{t('autoComp.universal')}</label>
      {universal&&<div className="auto-comp-universal"><label>{t('autoComp.universalSample')}<select aria-label={t('autoComp.universalSample')} value={negativeSample} onChange={event=>{invalidate();setNegativeSample(event.target.value);setNegativeGate('');}}>{sampleOptions(negativeSample)}</select></label><label>{t('autoComp.universalGate')}<select aria-label={t('autoComp.universalGate')} disabled={!sampleById(negativeSample)} value={negativeGate} onChange={event=>{invalidate();setNegativeGate(event.target.value);}}>{gateOptions(negativeSample,negativeGate,supportsBatch&&sampleById(negativeSample)?.gates.length===0)}</select></label><p className="muted small">{t('autoComp.universalHelp')}</p></div>}
      </>}
    </fieldset>
    {!review&&!samples.length&&<p className="alert warning">{t('autoComp.noControls')}</p>}
    {!valid&&!review&&!batchPlan&&<p className="muted small">
      {supportsBatch&&controls.length>=2&&controls.some(c=>!c.sample_id)
        ? l("Choose one control tube per channel to preview gates.","每个通道选一管对照后即可预览门。")
        : t('autoComp.invalid')}
    </p>}
    {report&&<section ref={resultSection} className="auto-comp-result" aria-label={t('autoComp.result')}>
      <AutoSpilloverTable report={report} disabled={locked||stale} onReview={reviewSource}/>
      <details className="ac-guide ac-contributions">
        <summary>{l("Source contributions","各对照的贡献")}</summary>
        <AutoCompensationContributionReview report={report} samples={workspace.samples}/>
      </details>
      <table className="auto-comp-counts"><caption>{t('autoComp.counts')}</caption><thead><tr><th>{t('autoComp.parameter')}</th><th>{t('autoComp.negativeEvents')}</th><th>{t('autoComp.positiveEvents')}</th></tr></thead><tbody>{report.populations.map(population=><tr key={population.parameter}><th scope="row">{population.parameter}</th><td>{population.negative_events.toLocaleString()}</td><td>{population.positive_events.toLocaleString()}</td></tr>)}</tbody></table>
      {report.warnings.length>0&&<ul className="alert warning">{report.warnings.map((warning,index)=><li key={index}>{diagnostic(warning)}</li>)}</ul>}
    </section>}
    {stale&&<p role="alert" className="inline-error">{l("Workspace changed. Recalculate to apply.","工作区已变更，请重新计算后再应用。")}</p>}
    {report&&dependents.length>0&&<div className="alert warning ac-follow">
      <label><input type="checkbox" data-auto-follow="" checked={updateAccepted} disabled={locked} onChange={e=>acceptUpdate(e.target.checked)}/>
        {l("Allow existing links and dependents to update","允许已有链接和依赖样本随之更新")} · {dependents.length}
      </label>
      <details><summary>{l("Samples","样本")}</summary>{dependents.map(tubeName).join(" / ")}</details>
    </div>}
    {groupLinks&&group.panel}
    {scope&&<div className="ac-follow">
      <label><input type="checkbox" data-auto-links="" disabled={locked} checked={reviewLinks} onChange={e=>chooseReview(e.target.checked)}/>
        {l("Preview group links after applying","应用后预览同组链接")} · {scope.ids.length}
      </label>
      {!!scope.ids.length&&<details><summary>{l("Targets","目标样本")}</summary>{scopeNames.join(" / ")}</details>}
      {reviewLinks&&<small>{l("The source is saved first. New links need separate confirmation.","先保存来源，新增链接另行确认。")}</small>}
    </div>}
    {report&&needsOverwriteReview&&<div className="alert warning auto-comp-overwrite"><p>{t('autoComp.overwriteWarning',{parameters:manual.join(', ')})}</p><label><input type="checkbox" checked={overwriteAcknowledged} disabled={locked} onChange={event=>setOverwriteAcknowledged(event.target.checked)}/>{t('autoComp.overwriteConfirm')}</label></div>}
    {(backendError||error)&&<p className="inline-error" role="alert">{backendError?diagnostic(backendError):error.startsWith('autoComp.')?t(error):diagnostic(error)}</p>}
    {!review&&<div className="modal-footer"><button className="button" disabled={locked} onClick={onClose}>{t('signal.cancel')}</button>{batchPlan?<button className="button primary" data-preview-gates="" disabled={locked||!current} onClick={()=>void previewBatch()}>{t(pending==='calculate'?'autoComp.calculating':batchPlan.missing?'autoComp.batchPreview':'autoComp.matchPreview')}</button>:<button className="button" disabled={locked||!valid} onClick={()=>void calculate()}>{t(pending==='calculate'?'autoComp.calculating':'autoComp.calculate')}</button>}<button className="button primary" disabled={blocked} onClick={()=>void apply()}>{groupLinks&&pending!=="apply"?l("Apply and link","应用并链接"):reviewLinks&&scope&&pending!=="apply"?l("Apply & preview links","应用并预览链接"):t(pending==='apply'?'autoComp.applying':'autoComp.apply')}</button></div>}
  </section></div>;
}
