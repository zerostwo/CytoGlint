import {useState} from 'react';
import BackgroundQcPolicy from './BackgroundQcPolicy';
import LibraryCalibrationEditor,{parseCalibration} from './LibraryCalibrationEditor';
import {useI18n} from './i18n';
import type {Workspace} from './types';
import type {SpectralSpecimenConfig,SpecimenCalibrationWorkflow} from './spectral-specimen-types';

export function pruneCalibrationPolicies(config:SpectralSpecimenConfig):SpectralSpecimenConfig {
 const workflow=config.calibration_workflow;if(!workflow)return config;
 const qc_sources=Object.fromEntries(Object.entries(workflow.qc_sources).flatMap(([id,names])=>{
  const owned=config.members.find(member=>member.sample_id===id)?.own_sources??[];
  const retained=names.filter(name=>owned.includes(name));return retained.length?[[id,retained]]:[];
 }));
 const qc_background_families=workflow.qc_background_families&&Object.fromEntries(Object.entries(workflow.qc_background_families).filter(([id])=>config.backgrounds?.some(background=>background.sample_id===id)));
 return {...config,calibration_workflow:{...workflow,qc_sources,qc_background_families,qc_backgrounds:workflow.qc_backgrounds.filter(id=>config.backgrounds?.some(background=>background.sample_id===id))}};
}

export default function SpecimenCalibration({workspace,config,disabled,onChange}:{workspace:Workspace;config:SpectralSpecimenConfig;disabled:boolean;onChange:(config:SpectralSpecimenConfig)=>void}){
 const {t}=useI18n();
 const [selectedId,setSelectedId]=useState('');
 const workflow=config.calibration_workflow;
 const used=new Set(config.members.map(member=>member.sample_id));
 for(const candidate of workflow?.automatic_basis?.controls??[])if(candidate.kind==='sample')used.add(candidate.sample_id);
 for(const background of config.backgrounds??[])used.add(background.sample_id);
 for(const source of config.sources){if(source.selection.kind==='control')used.add(source.selection.sample_id);if(source.unstained_owner?.kind==='sample')used.add(source.unstained_owner.sample_id);}
 for(const member of config.members){if(member.active_unstained_owner?.kind==='sample')used.add(member.active_unstained_owner.sample_id);for(const override of member.overrides??[])if(override.selection.kind==='control')used.add(override.selection.sample_id);}
 for(const sample of workspace.samples.filter(sample=>used.has(sample.id))){const input=sample.reference_spectra?.input;if(!input)continue;for(const control of input.controls){used.add(control.sample_id);used.add(control.negative.sample_id);}for(const control of input.autofluorescence??[]){used.add(control.sample_id);if(control.negative)used.add(control.negative.sample_id);}if(input.background)used.add(input.background.sample_id);}
 const samples=[...workspace.samples.filter(sample=>used.has(sample.id)),...workspace.samples.filter(sample=>!used.has(sample.id))];
 const selected=samples.find(sample=>sample.id===selectedId)??samples[0];
 const recording=selected&&workflow?.samples[selected.id];
 const localModel=selected?.spectral_control?selected.spectral_control.source_model:selected?.compensation_state;
 const ownedSources=config.members.find(member=>member.sample_id===selected?.id)?.own_sources??[];
 const sourceNames=localModel?.method!=='compensation'?(localModel?.source_channels?.map(source=>source.name)??[]).filter(name=>ownedSources.includes(name)):[];
 const recordDetectors=new Set(config.detectors);
 for(const candidate of workflow?.automatic_basis?.controls??[])if(candidate.kind==='sample'&&candidate.sample_id===selected?.id)for(const detector of candidate.detectors)recordDetectors.add(detector);
 // A canonical donor may retain disabled detectors. Its acquisition record must
 // remain complete even when the shared panel currently uses only a subset.
 for(const owner of workspace.samples.filter(sample=>config.members.some(member=>member.sample_id===sample.id))){
  const recipe=owner.reference_spectra?.input;
  const uses=owner.id===selected?.id||recipe?.controls.some(control=>control.sample_id===selected?.id||control.negative.sample_id===selected?.id)||recipe?.autofluorescence?.some(control=>control.sample_id===selected?.id||control.negative?.sample_id===selected?.id);
  if(uses){const model=owner.spectral_control?owner.spectral_control.source_model:owner.compensation_state;for(const index of model?.channels??[])recordDetectors.add(owner.original_channels[index].name);}
 }
 const backgroundCandidate=selected&&config.backgrounds?.some(background=>background.sample_id===selected.id);
 const update=(next:SpecimenCalibrationWorkflow)=>onChange({...config,calibration_workflow:next});
 return <section className="specimen-member" aria-label={t('calibrationWorkflow.title')}><h3>{t('calibrationWorkflow.title')}</h3>
 <label><input type="checkbox" disabled={disabled} checked={!!workflow} onChange={event=>onChange({...config,calibration_workflow:event.target.checked?{samples:{},qc_sources:{},qc_backgrounds:[]}:null})}/>{t('calibrationWorkflow.enabled')}</label>
 <p className="muted small">{t('calibrationWorkflow.help')}</p>
 {workflow&&<><p className="muted small">{t('calibrationWorkflow.required')}</p><label className="form-field">{t('calibrationWorkflow.sample')}<select aria-label={t('calibrationWorkflow.sample')} disabled={disabled} value={selected?.id??''} onChange={event=>setSelectedId(event.target.value)}>{samples.map(sample=><option key={sample.id} value={sample.id}>{sample.name} · {t(workflow.samples[sample.id]?'calibrationWorkflow.recorded':'calibrationWorkflow.missing')}{used.has(sample.id)?` · ${t('calibrationWorkflow.used')}`:''}</option>)}</select></label>
 {selected&&<>{!recording?<button type="button" className="button" disabled={disabled} onClick={()=>update({...workflow,samples:{...workflow.samples,[selected.id]:{}}})}>{t('calibrationWorkflow.record')}</button>:<>
 <LibraryCalibrationEditor required key={selected.id} title={t('calibrationWorkflow.forSample',{sample:selected.name})} value={JSON.stringify(recording)} detectors={[...recordDetectors]} disabled={disabled} onChange={value=>update({...workflow,samples:{...workflow.samples,[selected.id]:parseCalibration(value)??{}}})}/>
 <h4>{t('calibrationWorkflow.qc')}</h4><p className="muted small">{t('calibrationWorkflow.qcHelp')}</p><div className="channel-checks">{sourceNames.map(source=><label key={source}><input type="checkbox" disabled={disabled} aria-label={t('calibrationWorkflow.qcSource',{source,sample:selected.name})} checked={workflow.qc_sources[selected.id]?.includes(source)??false} onChange={event=>{const names=workflow.qc_sources[selected.id]??[];const qc_sources={...workflow.qc_sources,[selected.id]:event.target.checked?[...names,source]:names.filter(name=>name!==source)};if(!qc_sources[selected.id].length)delete qc_sources[selected.id];update({...workflow,qc_sources});}}/>{source}</label>)}</div>{backgroundCandidate&&<BackgroundQcPolicy name={selected.name} detectors={config.detectors} disabled={disabled} legacy={workflow.qc_backgrounds.includes(selected.id)} families={workflow.qc_background_families?.[selected.id]} legacyLabel={t('calibrationWorkflow.qcBackground',{sample:selected.name})} onChange={(legacy,families)=>{const qc_background_families={...workflow.qc_background_families};if(families===undefined)delete qc_background_families[selected.id];else qc_background_families[selected.id]=families;update({...workflow,qc_backgrounds:legacy?[...new Set([...workflow.qc_backgrounds,selected.id])]:workflow.qc_backgrounds.filter(id=>id!==selected.id),qc_background_families});}}/>}
 {!sourceNames.length&&<p className="muted small">{t('calibrationWorkflow.noSources')}</p>}
 <button type="button" className="button" disabled={disabled} onClick={()=>{const samples={...workflow.samples},qc_sources={...workflow.qc_sources},qc_background_families={...workflow.qc_background_families};delete samples[selected.id];delete qc_sources[selected.id];delete qc_background_families[selected.id];update({...workflow,samples,qc_sources,qc_background_families,qc_backgrounds:workflow.qc_backgrounds.filter(id=>id!==selected.id)});}}>{t('calibrationWorkflow.clear')}</button>
 </>}</>}
 </>}
 </section>;
}
