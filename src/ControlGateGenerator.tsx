import { formatFieldValue } from "./display-number";
import {useEffect,useRef,useState} from 'react';
import {useI18n} from './i18n';
import type {Sample} from './types';
import type {ControlGateInput,ControlGateProposal,GeneratedControlGates,ControlGatePurpose,SpectralGateProfile} from './control-gate-types';

type Props={previewOnOpen?:{position:number;total:number};purpose?:ControlGatePurpose;assignment?:{useNegative:boolean;onChange:(value:boolean)=>void};sample:Sample;parameter:string;sharedNegative:boolean;parameters:string[];busy:boolean;backendError:string;onBack:()=>void;onPreview:(input:ControlGateInput)=>Promise<ControlGateProposal>;onApply:(input:ControlGateInput)=>Promise<GeneratedControlGates|null>;onGenerated:(result:GeneratedControlGates)=>void};
const extent=(values:number[])=>{const finite=values.filter(Number.isFinite);const lo=finite.length?Math.min(...finite):0;const hi=finite.length?Math.max(...finite):1;return [lo,hi>lo?hi:lo+1] as const;};
export function ScatterPreview({proposal,label}:{proposal:ControlGateProposal;label:string}){
  const points=proposal.preview?.scatter_points??[],vertices=proposal.main.raw_vertices??[];
  const data=[...points,...vertices],xr=extent(data.map(p=>p[0])),yr=extent(data.map(p=>p[1]));
  const x=(v:number)=>35+330*(v-xr[0])/(xr[1]-xr[0]),y=(v:number)=>205-180*(v-yr[0])/(yr[1]-yr[0]);
  return <svg viewBox="0 0 400 240" role="img" aria-label={label} className="control-gate-preview"><path d="M35 20V205H375" fill="none" stroke="#b6c7d9"/>{points.map((p,i)=><circle key={i} cx={x(p[0])} cy={y(p[1])} r="1.1" fill="#466f96" opacity=".4"/>)}{vertices.length>=3&&<polygon points={vertices.map(p=>`${x(p[0])},${y(p[1])}`).join(' ')} fill="#dc505012" stroke="#bb3e49" strokeWidth="1.8"/>}<text x="200" y="233" textAnchor="middle">{proposal.scatter_channels?.[0]}</text><text x="12" y="112" textAnchor="middle" transform="rotate(-90 12 112)">{proposal.scatter_channels?.[1]}</text></svg>;
}
export function HistogramPreview({proposal,label}:{proposal:ControlGateProposal;label:string}){
  const histogram=proposal.preview?.histogram;
  if(!histogram||!histogram.x.length)return null;
  const xr=extent(histogram.x),max=Math.max(1,...histogram.counts),x=(v:number)=>35+330*(v-xr[0])/(xr[1]-xr[0]),y=(v:number)=>205-180*v/max;
  const band=(range:[number,number]|null,color:string)=>{if(!range)return null;const low=Math.max(35,Math.min(365,x(range[0]))),high=Math.max(35,Math.min(365,x(range[1])));return <rect x={low} y="25" width={Math.max(0,high-low)} height="180" fill={color} opacity=".15"/>;};
  return <svg viewBox="0 0 400 240" role="img" aria-label={label} className="control-gate-preview">{band(histogram.negative,'#397fc2')}{band(histogram.positive,'#319664')}<path d="M35 20V205H375" fill="none" stroke="#b6c7d9"/><polyline points={histogram.x.map((v,i)=>`${x(v)},${y(histogram.counts[i]??0)}`).join(' ')} fill="none" stroke="#263f61" strokeWidth="1.5"/><text x="200" y="233" textAnchor="middle">{proposal.resolved_source}</text></svg>;
}
export function matchingGatePurpose(input:ControlGateInput,purpose:ControlGatePurpose,profile:SpectralGateProfile){
 const existing=input.spectral_profile??{kind:'generic'};
 return (input.purpose??'ordinary')===purpose&&existing.kind===profile.kind&&(existing.kind!=='novo_cyte_a10'||profile.kind!=='novo_cyte_a10'||existing.third_party===profile.third_party);
}
/** Main-only requests have no stain inspection plots, including regenerated sets. */
export function controlGateRequest(input:ControlGateInput,purpose:ControlGatePurpose,profile:SpectralGateProfile,sharedNegative:boolean):ControlGateInput {
 return {...input,purpose,...(purpose!=='ordinary'?{spectral_profile:profile}:{}),shared_negative:sharedNegative,...(purpose==='spectral_unstained'?{inspection_parameters:[]}: {})};
}
/** Reject incompatible results before assigning population IDs to the reference draft. */
export function generatedPopulationMatches(result:GeneratedControlGates,sampleId:string,source:string,purpose:ControlGatePurpose):boolean {
 return result.sample_id===sampleId&&result.source_parameter===source&&(result.purpose??'ordinary')===purpose&&(purpose==='spectral_unstained'?!!result.main_gate_id&&!result.negative_gate_id&&!result.positive_gate_id:!!result.positive_gate_id&&!!result.negative_gate_id);
}
export default function ControlGateGenerator({previewOnOpen,purpose='ordinary',assignment,sample,parameter,sharedNegative,parameters,busy,backendError,onBack,onPreview,onApply,onGenerated}:Props){
 const {t,diagnostic}=useI18n(),spectral=purpose!=='ordinary',unstained=purpose==='spectral_unstained';
 const [source,setSource]=useState(unstained?'':parameter),[mode,setMode]=useState<'area'|'height'>(/-H$/i.test(parameter)?'height':'area');
 const [profile,setProfile]=useState<SpectralGateProfile>({kind:'generic'});
 const [groupId,setGroupId]=useState(''),[acknowledged,setAcknowledged]=useState(false),[report,setReport]=useState<ControlGateProposal|null>(null),[error,setError]=useState(''),[pending,setPending]=useState<'preview'|'apply'|null>(null);
 const locked=busy||pending!==null;
 const groups=(sample.control_gate_groups??[]).filter(group=>group.input.source_parameter===source&&matchingGatePurpose(group.input,purpose,profile));
 const rawNames=sample.original_channels.map(c=>c.name).filter((name,index,names)=>names.indexOf(name)===index&&names.lastIndexOf(name)===index);
 const valid=unstained||rawNames.includes(source);
 const invalidate=()=>{setReport(null);setAcknowledged(false);setError('');};
 const edit=()=>{invalidate();setGroupId('');};
 const input=():ControlGateInput=>{const group=groups.find(g=>g.id===groupId);return controlGateRequest({...((group?.input)??{sample_id:sample.id,source_parameter:source,mode,shared_negative:sharedNegative,inspection_parameters:parameters.filter(p=>p!==source&&rawNames.includes(p))}),...(groupId?{regenerate_group_id:groupId}:{})},purpose,profile,sharedNegative);};
 const preview=async()=>{invalidate();setPending('preview');try{setReport(await onPreview(input()));}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setPending(null);}};
 // Only a confirmed file-match queue requests an initial preview.
 // Never regenerate or apply gates on entry, edits or a StrictMode replay.
 const started=useRef(false);
 useEffect(()=>{
   if(!previewOnOpen||spectral||started.current||locked||!valid)return;
   started.current=true;
   void preview();
 },[previewOnOpen,spectral,locked,valid]);
 const apply=async()=>{if(!report||locked||!valid||(groupId&&!acknowledged))return;setPending('apply');setError('');try{const result=await onApply(input());if(result){if(!generatedPopulationMatches(result,sample.id,source,purpose))setError('spectralGates.resultMismatch');else onGenerated(result);}}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setPending(null);}};
 const status=(value:string)=>t(value==='not_applicable'?'spectralGates.notApplicable':value==='fitted'?'controlGates.fitted':value==='unavailable'?(unstained?'spectralGates.mainRequired':'controlGates.unavailable'):'controlGates.unchanged');
 return <div className="modal-backdrop"><section className="modal auto-compensation-dialog control-gate-dialog" role="dialog" aria-modal="true" aria-labelledby="control-gate-title" aria-busy={locked}>
 <div className="modal-heading"><div><span className="eyebrow">{t('signal.processing')}</span><h2 id="control-gate-title">{t(spectral?'spectralGates.title':'controlGates.title')}{previewOnOpen && ' · '+previewOnOpen.position+' / '+previewOnOpen.total}</h2></div></div>
 <div className="control-gate-body">
 <p>{t(unstained?'spectralGates.unstainedHelp':spectral?'spectralGates.stainHelp':'controlGates.description')}</p><p><strong>{t('controlGates.context',{sample:sample.name,parameter:unstained?t('controlGates.mainCount'):source||'—'})}</strong></p>
 {spectral&&<fieldset disabled={locked} className="reference-options">
 {!unstained&&<label>{t('spectralGates.rawSource')}<select aria-label={t('spectralGates.rawSource')} value={source} onChange={event=>{edit();setSource(event.target.value);}}><option value="">{t('ref.choose')}</option>{rawNames.map(name=><option key={name} value={name}>{name}</option>)}</select></label>}
 <label>{t('spectralGates.scatterMode')}<select aria-label={t('spectralGates.scatterMode')} value={mode} onChange={event=>{edit();setMode(event.target.value as typeof mode);}}><option value="area">{t('paired.area')}</option><option value="height">{t('paired.height')}</option></select></label>
 <label>{t('spectralGates.profile')}<select aria-label={t('spectralGates.profile')} value={profile.kind} onChange={event=>{edit();setProfile(event.target.value==='generic'?{kind:'generic'}:{kind:'novo_cyte_a10',third_party:false});}}><option value="generic">{t('spectralGates.generic')}</option><option value="novo_cyte_a10">{t('spectralGates.a10')}</option></select></label>
 {profile.kind==='novo_cyte_a10'&&<label><input type="checkbox" aria-label={t('spectralGates.thirdParty')} checked={profile.third_party} onChange={event=>{edit();setProfile({kind:'novo_cyte_a10',third_party:event.target.checked});}}/>{t('spectralGates.thirdParty')}</label>}
 </fieldset>}
 {assignment&&<label><input type="checkbox" checked={assignment.useNegative} disabled={locked} aria-label={t('spectralGates.useNegative')} onChange={event=>{invalidate();assignment.onChange(event.target.checked);}}/>{t('spectralGates.useNegative')}</label>}
 {(!previewOnOpen||groups.length>0)&&<label className="control-gate-set-picker">{t('controlGates.existing')}<select aria-label={t('controlGates.existing')} disabled={locked} value={groupId} onChange={e=>{setGroupId(e.target.value);const group=groups.find(item=>item.id===e.target.value);if(group)setMode(group.input.mode);invalidate();}}><option value="">{t('controlGates.new')}</option>{groups.map((group,i)=><option key={group.id} value={group.id}>{t('controlGates.existingItem',{number:i+1,mode:t(group.manual_gate_ids.length?'controlGates.manual':'controlGates.automatic')})}</option>)}</select></label>}
 <p className="muted small">{t('controlGates.previewOnly')}</p>{spectral&&<p className="alert warning">{t('spectralGates.persistHelp')}</p>}
 {report&&<section aria-label={t('controlGates.results')} className="control-gate-results">
 <dl className="control-gate-counts">{[['inputCount',report.input_events],['mainCount',report.parent_events],...(!unstained?[['negativeCount',report.negative_events],['positiveCount',report.positive_events]]:[])].map(([key,value])=><div key={key}><dt>{t(`controlGates.${key}`)}</dt><dd>{Number(value).toLocaleString()}</dd></div>)}</dl>
 <div className="control-gate-previews"><div><h3>{t('controlGates.scatter')}</h3><p>{status(report.main.status)}</p>{report.main.status!=='unavailable'&&<ScatterPreview proposal={report} label={t('controlGates.scatter')}/>}</div>{!unstained&&<div><h3>{t('controlGates.stain')}</h3><p>{status(report.stain.status)}</p><HistogramPreview proposal={report} label={t('controlGates.stain')}/></div>}</div>
 <p className="muted small">{t('controlGates.previewBudget',{shown:report.preview?.scatter_points?.length??0})}</p>
 {!unstained&&<table className="control-gate-bounds"><caption>{t('controlGates.rawBounds',{parameter:report.resolved_source})}</caption><tbody><tr><th>{t('controlGates.negativeCount')}</th><td>{report.stain.negative?.map((v,i,pair)=>formatFieldValue(String(v),String(pair[1-i]))).join(' – ')??'—'}</td></tr><tr><th>{t('controlGates.positiveCount')}</th><td>{report.stain.positive?.map((v,i,pair)=>formatFieldValue(String(v),String(pair[1-i]))).join(' – ')??'—'}</td></tr></tbody></table>}
 {[...report.warnings,report.main.error,report.stain.error].filter(Boolean).map((warning,i)=><p key={i} className="alert warning">{diagnostic(warning!)}</p>)}
 </section>}
 {groupId&&<div className="alert warning"><p>{t('controlGates.replaceWarning')}</p><label><input type="checkbox" disabled={locked||!report} checked={acknowledged} onChange={e=>setAcknowledged(e.target.checked)}/>{t('controlGates.replaceConfirm')}</label></div>}
 {(backendError||error)&&<p className="inline-error" role="alert">{diagnostic(backendError||error)}</p>}
 </div>
 <div className="modal-footer"><button className="button" disabled={locked} onClick={onBack}>{t(spectral?'spectralGates.back':'controlGates.back')}</button><button className="button" disabled={locked||!valid} onClick={()=>void preview()}>{t(pending==='preview'?'controlGates.previewing':'controlGates.preview')}</button><button className="button primary" disabled={locked||!valid||!report||!!groupId&&!acknowledged||(unstained&&(!report.main.raw_vertices||report.main.status==='unavailable'))} onClick={()=>void apply()}>{t(pending==='apply'?'controlGates.applying':'controlGates.apply')}</button></div>
 </section></div>;
}
