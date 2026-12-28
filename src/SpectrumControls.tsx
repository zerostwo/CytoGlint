import NumberField from "./NumberField";
import AfDeletionNotice from './AfDeletionNotice';
import {useState} from 'react';
import {useI18n} from './i18n';
import {spectrumDetectors,moveSpectrumDetector} from './spectrum-plot';
import {isGeometricGate,type Sample,type SpectrumConfig,type Transform,type PlotKindImpact} from './types';

type Props={sample:Sample;samples?:Sample[];value?:SpectrumConfig|null;busy:boolean;backendError?:string;onClose:()=>void;onReview:(value:SpectrumConfig)=>Promise<PlotKindImpact|null>;onApply:(value:SpectrumConfig,confirmed:boolean)=>Promise<boolean>};
const defaultTransform=(type:string):Transform=>type==='asinh'?{type,cofactor:150}:type==='logicle'?{type,t:262144,w:.5,m:4.5,a:0}:type==='log10'?{type}:{type:'linear'};
export function spectrumConfigError(config:SpectrumConfig,sample:Sample):string|null {
 const available=spectrumDetectors(sample.original_channels,config.family);
 if(!config.detectors.length||new Set(config.detectors).size!==config.detectors.length||config.detectors.some(name=>!available.includes(name)))return 'spectrum.chooseDetectors';
 if(config.y_range&&(!config.y_range.every(Number.isFinite)||config.y_range[0]>=config.y_range[1]||(config.y_transform.type==='log10'&&config.y_range[0]<=0)))return 'spectrum.invalidRange';
 if(config.log_floor!==undefined&&(!Number.isFinite(config.log_floor)||config.log_floor<=0||config.log_floor>16777216))return 'spectrum.invalidLogFloor';
 if(config.y_range===null&&config.auto_range==='fluorescence_staircase'&&config.y_transform.type==='asinh')return 'spectrum.staircaseAsinh';
 if(config.display_policy==='source_grid_f32_v1'&&config.y_transform.type==='asinh')return 'spectrum.gridAsinh';
 const transform=config.y_transform;
 if(transform.type==='asinh'&&(!Number.isFinite(transform.cofactor)||transform.cofactor<=0))return 'spectrum.invalidTransform';
 if(transform.type==='logicle'&&(![transform.t,transform.w,transform.m,transform.a].every(Number.isFinite)||transform.t<=0||transform.m<=0||transform.w<0||2*transform.w>transform.m||transform.a< -transform.w||transform.a>transform.m-2*transform.w))return 'spectrum.invalidTransform';
 if(config.markers){
  if(!config.detectors.includes(config.markers.emission_detector))return 'spectrum.invalidMarkers';
  const ids=[config.markers.negative_gate_id,config.markers.positive_gate_id].filter(Boolean);
  if(!ids.length||new Set(ids).size!==ids.length)return 'spectrum.invalidMarkers';
  for(const id of ids){const gate=sample.gates.find(g=>g.id===id);if(!gate||!isGeometricGate(gate)||gate.shape.type!=='range'||sample.original_channels[gate.x]?.name!==config.markers.emission_detector)return 'spectrum.invalidMarkers';}
 }
 return null;
}
export default function SpectrumControls({sample,samples=[sample],value,busy,backendError='',onClose,onReview,onApply}:Props){
 const {t,diagnostic}=useI18n();
 const [draft,setDraft]=useState<SpectrumConfig>(()=>value?structuredClone(value):{detectors:[],family:'height',mode:'original',y_transform:{type:'linear'},y_range:null,auto_range:'fluorescence_staircase',log_floor:1,display_policy:'source_grid_f32_v1',markers:null});
 const [add,setAdd]=useState(''),[error,setError]=useState(''),[pending,setPending]=useState(false),[impact,setImpact]=useState<PlotKindImpact|null>(null);
 const [rangeMin,setRangeMin]=useState(value?.y_range?String(value.y_range[0]):''),[rangeMax,setRangeMax]=useState(value?.y_range?String(value.y_range[1]):'');
 const locked=busy||pending,candidates=spectrumDetectors(sample.original_channels,draft.family);
 const config:SpectrumConfig={...draft,y_range:draft.y_range===null?null:[rangeMin.trim()?Number(rangeMin):NaN,rangeMax.trim()?Number(rangeMax):NaN]};
 const invalid=spectrumConfigError(config,sample);
 const edit=(patch:Partial<SpectrumConfig>)=>{setDraft(old=>({...old,...patch}));setImpact(null);setError('');};
 const transform=(patch:Partial<Transform>)=>edit({y_transform:{...draft.y_transform,...patch} as Transform});
 const submit=async()=>{if(locked||invalid)return;setPending(true);setError('');try{if(!impact){const review=await onReview(config);if(review?.requires_confirmation){setImpact(review);return;}}if(await onApply(config,!!impact))onClose();else setError('spectrum.applyFailed');}catch(cause){setError(cause instanceof Error?cause.message:String(cause));}finally{setPending(false);}};

 const markerGates=sample.gates.filter(g=>isGeometricGate(g)&&g.shape.type==='range'&&sample.original_channels[g.x]?.name===draft.markers?.emission_detector);
 const updateMarker=(patch:Partial<NonNullable<SpectrumConfig['markers']>>)=>edit({markers:{emission_detector:'',negative_gate_id:null,positive_gate_id:null,...draft.markers,...patch}});
 return <div className="modal-backdrop"><section className="modal spectrum-settings-dialog" role="dialog" aria-modal="true" aria-labelledby="spectrum-settings-title" aria-busy={locked}>
  <div className="modal-heading"><h2 id="spectrum-settings-title">{t('spectrum.settings')}</h2></div>
  <div className="spectrum-settings-body"><p>{t('spectrum.settingsHelp')}</p><p className="muted small">{t('spectrum.colorHelp')}</p><fieldset disabled={locked}>
   <div className="spectrum-settings-row"><label>{t('spectrum.family')}<select aria-label={t('spectrum.family')} value={draft.family} onChange={event=>{edit({family:event.target.value as SpectrumConfig['family']});setAdd('');}}><option value="height">{t('paired.height')}</option><option value="area">{t('paired.area')}</option></select></label>
   <label>{t('spectrum.mode')}<select aria-label={t('spectrum.mode')} value={draft.mode} onChange={event=>edit({mode:event.target.value as SpectrumConfig['mode']})}><option value="original">{t('spectrum.original')}</option><option value="smooth">{t('spectrum.smooth')}</option></select></label></div>
   <h3>{t('spectrum.detectors')}</h3><p className="muted small">{t('spectrum.familyHelp')}</p>
   <ol className="spectrum-detector-list">{draft.detectors.map((name,index)=><li key={name}><span>{name}{!candidates.includes(name)&&` · ${t('availability.unavailable')}`}</span><button type="button" className="button compact" aria-label={t('spectrum.up',{name})} disabled={index===0} onClick={()=>edit({detectors:moveSpectrumDetector(draft.detectors,index,-1)})}>↑</button><button type="button" className="button compact" aria-label={t('spectrum.down',{name})} disabled={index===draft.detectors.length-1} onClick={()=>edit({detectors:moveSpectrumDetector(draft.detectors,index,1)})}>↓</button><button type="button" className="button compact" aria-label={t('spectrum.remove',{name})} onClick={()=>edit({detectors:draft.detectors.filter(detector=>detector!==name)})}>{t('spectrum.removeShort')}</button></li>)}</ol>
   <div className="spectrum-settings-row"><label>{t('spectrum.addDetector')}<select aria-label={t('spectrum.addDetector')} value={add} onChange={event=>setAdd(event.target.value)}><option value="">{t('ref.choose')}</option>{candidates.filter(name=>!draft.detectors.includes(name)).map(name=><option key={name} value={name}>{name}</option>)}</select></label><button type="button" className="button" disabled={!add||draft.detectors.includes(add)} onClick={()=>{edit({detectors:[...draft.detectors,add]});setAdd('');}}>{t('spectrum.add')}</button><button type="button" className="button" disabled={!candidates.length} onClick={()=>edit({detectors:[...candidates]})}>{t('spectrum.useFamily')}</button></div>
   <div className="spectrum-settings-row"><label>{t('spectrum.transform')}<select aria-label={t('spectrum.transform')} value={draft.y_transform.type} onChange={event=>edit({y_transform:defaultTransform(event.target.value)})}>{['linear','log10','asinh','logicle'].map(type=><option key={type} value={type}>{t(`app.${type}`)}</option>)}</select></label>
   {draft.y_transform.type==='asinh'&&<label>{t('spectrum.cofactor')}<NumberField type="number" aria-label={t('spectrum.cofactor')} value={Number.isFinite(draft.y_transform.cofactor)?draft.y_transform.cofactor:''} onChange={event=>transform({cofactor:event.target.value===''?NaN:Number(event.target.value)})}/></label>}
   {draft.y_transform.type==='logicle'&&(['t','w','m','a'] as const).map(key=><label key={key}>{key.toUpperCase()}<NumberField type="number" aria-label={t('spectrum.logicle',{parameter:key.toUpperCase()})} value={draft.y_transform.type==='logicle'&&Number.isFinite(draft.y_transform[key])?draft.y_transform[key]:''} onChange={event=>transform({[key]:event.target.value===''?NaN:Number(event.target.value)})}/></label>)}</div>
   <label>{t('spectrum.displayPolicy')}<select aria-label={t('spectrum.displayPolicy')} value={draft.display_policy??'continuous_f64_v1'} onChange={event=>edit({display_policy:event.target.value as SpectrumConfig['display_policy']})}><option value="continuous_f64_v1">{t('spectrum.continuousDisplay')}</option><option value="source_grid_f32_v1">{t('spectrum.gridDisplay')}</option></select></label>
   <p className="muted small">{t(draft.display_policy==='source_grid_f32_v1'?'spectrum.gridHelp':'spectrum.continuousHelp')}</p>
   <label className="reference-auto-toggle"><input type="checkbox" checked={draft.y_range===null} onChange={event=>edit({y_range:event.target.checked?null:[NaN,NaN]})}/>{t('spectrum.autoRange')}</label>
   {draft.y_range===null&&<><label>{t('spectrum.autoMethod')}<select aria-label={t('spectrum.autoMethod')} value={draft.auto_range??'full_extent'} onChange={event=>edit({auto_range:event.target.value as SpectrumConfig['auto_range']})}><option value="full_extent">{t('spectrum.fullExtent')}</option><option value="fluorescence_staircase">{t('spectrum.staircase')}</option></select></label>{draft.auto_range==='fluorescence_staircase'&&<><p className="muted small">{t('spectrum.staircaseHelp')}</p>{draft.y_transform.type==='log10'&&<label>{t('spectrum.logFloor')}<NumberField type="number" aria-label={t('spectrum.logFloor')} value={Number.isFinite(draft.log_floor??1)?draft.log_floor??1:''} onChange={event=>edit({log_floor:event.target.value===''?NaN:Number(event.target.value)})}/><span className="muted small">{t('spectrum.logFloorHelp')}</span></label>}</>}</>}
   {draft.y_range!==null&&<div className="spectrum-settings-row"><label>{t('spectrum.rawMin')}<NumberField type="number" aria-label={t('spectrum.rawMin')} peer={rangeMax} value={rangeMin} onChange={event=>{setRangeMin(event.target.value);setImpact(null);setError('');}}/></label><label>{t('spectrum.rawMax')}<NumberField type="number" aria-label={t('spectrum.rawMax')} peer={rangeMin} value={rangeMax} onChange={event=>{setRangeMax(event.target.value);setImpact(null);setError('');}}/></label></div>}
   <h3>{t('spectrum.markers')}</h3><p className="muted small">{t('spectrum.markerLinkHelp')}</p>
   <label className="reference-auto-toggle"><input type="checkbox" checked={!!draft.markers} onChange={event=>edit({markers:event.target.checked?{emission_detector:'',negative_gate_id:null,positive_gate_id:null}:null})}/>{t('spectrum.linkMarkers')}</label>
   {draft.markers&&<div className="spectrum-settings-row"><label>{t('spectrum.emission')}<select aria-label={t('spectrum.emission')} value={draft.markers.emission_detector} onChange={event=>updateMarker({emission_detector:event.target.value})}><option value="">{t('ref.choose')}</option>{draft.markers.emission_detector&&!draft.detectors.includes(draft.markers.emission_detector)&&<option value={draft.markers.emission_detector}>{draft.markers.emission_detector} · {t('availability.unavailable')}</option>}{draft.detectors.map(name=><option key={name} value={name}>{name}</option>)}</select></label>
   {(['negative','positive'] as const).map(role=>{const id=draft.markers![`${role}_gate_id`];return <label key={role}>{t(`spectrum.${role}`)}<select aria-label={t(`spectrum.${role}Gate`)} value={id??''} onChange={event=>updateMarker({[`${role}_gate_id`]:event.target.value||null})}><option value="">{t('spectrum.none')}</option>{id&&!markerGates.some(g=>g.id===id)&&<option value={id}>{sample.gates.find(g=>g.id===id)?.name??id} · {t('availability.unavailable')}</option>}{markerGates.map(gate=><option key={gate.id} value={gate.id}>{gate.name}</option>)}</select></label>;})}</div>}
  </fieldset>
  {invalid&&<p className="alert warning" role="status">{t(invalid)}</p>}
  {impact&&<section className="alert warning" aria-label={t('spectrum.conversionImpact')}><h3>{t('spectrum.conversionImpact')}</h3><p>{t('edit.convertExplanation',{kind:t('plots.kind.spectrum')})}</p><h4>{t('plots.removedGates')}</h4><ul>{[...new Set([...impact.owned_gate_ids,...impact.legacy_descendant_gate_ids,...impact.dependent_logical_gate_ids??[]])].map(id=><li key={id}>{sample.gates.find(g=>g.id===id)?.name??id}</li>)}</ul><h4>{t('plots.resetPopulations')}</h4><ul>{impact.dependent_plot_ids.map(id=><li key={id}>{sample.plots.find(p=>p.id===id)?.name??id}</li>)}</ul></section>}
  {impact&&<AfDeletionNotice samples={samples} sampleId={sample.id} removedGateIds={[...impact.owned_gate_ids,...impact.legacy_descendant_gate_ids,...(impact.dependent_logical_gate_ids??[])]}/>}
  {error&&<p className="inline-error" role="alert">{diagnostic(error==='spectrum.applyFailed'&&backendError?backendError:error)}</p>}</div>
  <div className="modal-footer"><button className="button" disabled={locked} onClick={onClose}>{t('plots.cancel')}</button><button className="button primary" disabled={locked||!!invalid} onClick={()=>void submit()}>{t(impact?'edit.convertConfirm':'spectrum.apply')}</button></div>
 </section></div>;
}
