import {ImportedReferenceInvalidation} from './CopiedCalibrationStatus';
import {useI18n} from './i18n';
import LibraryCalibrationEditor from './LibraryCalibrationEditor';
import {copyCalibrationRecord} from './copy-calibration';
import type {Sample,Workspace} from './types';

export default function CopyTargetCalibration({sample,workspace,detectors,draft,onChange,onDiscard,disabled}:{sample:Sample;workspace:Workspace;detectors:string[];draft:string|undefined;onChange:(value:string)=>void;onDiscard:()=>void;disabled:boolean}) {
  const {t}=useI18n(),record=copyCalibrationRecord(sample,workspace),edited=draft!==undefined;
  return <details className="specimen-member">
    <summary>{t('signal.copyAcquisitionFor',{sample:sample.name})}</summary>
    <ImportedReferenceInvalidation frozen={sample.compensation_palette?.frozen}/>
    <p className={record.kind==='missing'||record.kind==='conflict'?'alert warning':'muted small'} role="status">{t(`signal.copyAcquisition_${record.kind}`)}</p>
    {edited&&<p className="muted small">{t('signal.copyAcquisitionDraft')}</p>}
    <LibraryCalibrationEditor required title={t('signal.copyAcquisitionFor',{sample:sample.name})} value={draft??(record.value?JSON.stringify(record.value):'')} detectors={detectors} disabled={disabled} onChange={onChange}/>
    <button type="button" className="button compact" disabled={disabled||!edited} onClick={onDiscard}>{t('signal.copyAcquisitionDiscard')}</button>
  </details>;
}
