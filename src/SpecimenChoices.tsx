import {useState} from 'react';
import CommonCalibrationReport from './CommonCalibrationReport';
import {useI18n} from './i18n';
import {previewSpecimenChoices} from './bridge';
import {parseCalibration} from './LibraryCalibrationEditor';
import type {SpectralSpecimenConfig,SpecimenChoicePreview,ControlMaterial} from './spectral-specimen-types';
import type {Workspace} from './types';

export default function SpecimenChoices({workspace,config,id,calibration,disabled,onChange}:{workspace:Workspace;id?:string;config:SpectralSpecimenConfig;calibration:string;disabled:boolean;onChange:(config:SpectralSpecimenConfig)=>void}){
 const {t,diagnostic,locale}=useI18n();
 const [result,setResult]=useState<{key:string;report:SpecimenChoicePreview}|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const key=JSON.stringify({config,id,calibration}),shown=result?.key===key?result.report:null;
 const samples=workspace.samples.filter(s=>config.members.some(m=>m.sample_id===s.id)||config.backgrounds?.some(b=>b.sample_id===s.id));
 const compare=async()=>{setBusy(true);setError('');try{setResult({key,report:await previewSpecimenChoices({...config,...(id?{id}:{}),target_calibration:parseCalibration(calibration)})});}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}};
 return <section className="specimen-choice-panel"><h3>{t('choices.materials')}</h3><p className="muted small">{t('choices.scope')}</p><div className="channel-checks">{samples.map(sample=><label key={sample.id}>{sample.name}<select disabled={disabled} aria-label={t('choices.materialFor',{sample:sample.name})} value={config.control_materials?.[sample.id]??'unknown'} onChange={e=>onChange({...config,control_materials:{...config.control_materials,[sample.id]:e.target.value as ControlMaterial}})}>{(['unknown','cells','beads']as const).map(m=><option key={m} value={m}>{t(`choices.${m}`)}</option>)}</select></label>)}</div>
 <h3>{t('choices.compareTitle')}</h3><p className="muted small">{t('choices.compareHelp')}</p><button type="button" className="button" disabled={disabled||busy} onClick={()=>void compare()}>{t('choices.compare')}</button>
 {shown?.common_calibration&&<CommonCalibrationReport report={shown.common_calibration} workspace={workspace} config={config} proposed/>}
 {shown?.sources.map(source=><section key={source.source_name}><h4>{source.source_name} · {t(`choices.basis.${source.basis}`)}</h4><div className="matrix-table-scroll"><table className="specimen-table"><thead><tr><th>{t('choices.reference')}</th><th>{t('choices.similarity')}</th><th>{t('choices.status')}</th></tr></thead><tbody>{source.candidates.map(row=><tr key={JSON.stringify(row.selection)}><th>{row.title}</th><td aria-label={t('choices.scoreFor',{reference:row.title})}>{row.selected?'':row.score===null?'N/A':new Intl.NumberFormat(locale,{maximumFractionDigits:2}).format(row.score)}</td><td>{row.selected?t('choices.selected'):row.reason?diagnostic(row.reason):t('choices.advisory')}</td></tr>)}</tbody></table></div></section>)}
 {error&&<p role="alert" className="inline-error">{diagnostic(error)}</p>}
 </section>;
}
