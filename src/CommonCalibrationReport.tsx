import { measurement } from "./NumericReadout";
import { formatNumber } from "./display-number";
import {useI18n} from './i18n';
import type {CommonCalibrationReport as Report,CommonCalibrationSource,SpectralSpecimenConfig} from './spectral-specimen-types';
import type {Workspace} from './types';
export default function CommonCalibrationReport({report,workspace,config,proposed=false,pending=false}:{report:Report;workspace:Workspace;config:SpectralSpecimenConfig;proposed?:boolean;pending?:boolean}){
 const {t,diagnostic}=useI18n();
 const name=(source:CommonCalibrationSource|null)=>!source?t('commonBasis.unknown'):source.kind==='sample'?`${t('commonBasis.sample')}: ${workspace.samples.find(s=>s.id===source.sample_id)?.name??source.sample_id}`:source.kind==='library'?`${t('library.library')}: ${config.local_library?.find(l=>l.setup_id===source.setup_id)?.entry.title??source.setup_id}`:`${t('commonBasis.planned')}: ${config.calibration_workflow?.automatic_basis?.controls.filter(c=>c.kind==='planned').find(c=>c.id===source.id)?.name??source.id}`;
 const calibration=report.calibration;
 return <section className="specimen-member" aria-label={t(proposed?'commonBasis.proposed':'commonBasis.configured')}><h3>{t(proposed?'commonBasis.proposed':'commonBasis.configured')}</h3><p className="muted small">{t('commonBasis.provenanceHelp')}</p>{pending&&<p className="alert warning">{t('commonBasis.pending')}</p>}
 <dl>{(['base','gains','lasers','qc_candidate','qc'] as const).map(field=><div key={field}><dt>{t(`commonBasis.${field}`)}</dt><dd>{report.mode==='explicit'?t('commonBasis.manual'):name(report[field])}</dd></div>)}</dl>
 {calibration&&<><p>{t('library.instrumentRequired')}: {calibration.instrument_type??'—'} · {t('library.gainMode')}: {calibration.gain_mode?t(calibration.gain_mode==='linear'?'library.linearGain':'library.nonlinearGain'):'—'}</p><div className="matrix-table-scroll"><table className="specimen-table"><thead><tr><th>{t('specimen.detectors')}</th><th>{t('library.gain')}</th><th>{t('library.originGain')}</th><th>{t('library.qcGain')}</th></tr></thead><tbody>{report.detectors.map(detector=><tr key={detector}><th>{detector}</th><td>{measurement(calibration.gains?.[detector])}</td><td>{measurement(calibration.origin_gains?.[detector])}</td><td>{measurement(calibration.qc_gains?.[detector])}</td></tr>)}</tbody></table></div><p>{t('library.lasers')}: {Object.entries(calibration.laser_powers??{}).map(([laser,power])=>`${laser}: ${formatNumber(power)}`).join(', ')||'—'}</p></>}
 {report.diagnostics.map((message,index)=><p className="muted small" key={index}>{diagnostic(message)}</p>)}{report.error&&<p role="alert" className="inline-error">{diagnostic(report.error)}</p>}
 </section>;
}
