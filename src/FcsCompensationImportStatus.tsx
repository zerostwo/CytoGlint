import {ImportedReferenceInvalidation,importedReferencesInvalidated} from './CopiedCalibrationStatus';
import {useI18n} from './i18n';
import type {FcsCompensationImportReport,Workspace} from './types';

/** Historical import evidence, independent of the current compensation model. */
export function fcsImportNotices(workspace:Pick<Workspace,'samples'|'active_id'|'fcs_compensation_import'>):{id:string;name:string;report:FcsCompensationImportReport;basis:boolean;native:boolean;mapping:string;unmixed:boolean;spectral:boolean}[]{
  return workspace.samples.flatMap(sample=>{
    const report=sample.fcs_compensation_import??(sample.id===workspace.active_id?workspace.fcs_compensation_import:null);
    return report&&(sample.id===workspace.active_id||report.status!=='applied')?[{id:sample.id,name:sample.name,report,spectral:sample.fcs_detector_spectral===true,unmixed:sample.fcs_only_unmixed===true,basis:sample.fcs_import_basis_restored===true,native:sample.fcs_native_identity_restored===true,mapping:(sample.source_original_channels??[]).flatMap((source,i)=>{const target=sample.original_channels?.[i];return target&&source.name!==target.name?[`${source.name} → ${target.name}`]:[];}).join('; ')}]:[];
  });
}

export default function FcsCompensationImportStatus({workspace,busy,onReview,onGain}:{workspace:Workspace;busy:boolean;onReview:(sampleId:string)=>void;onGain?:()=>void}){
  const {t,diagnostic}=useI18n();
  const active=workspace.samples.find(sample=>sample.id===workspace.active_id);
  return <><ImportedReferenceInvalidation frozen={active?.compensation_palette?.frozen}/>{fcsImportNotices(workspace).map(({id,name,report,basis,native,mapping,unmixed,spectral})=>{
    const warning=report.status!=='applied';
    if (!warning && active?.id === id && active.editable_fcs_restored) {
      return <div key={id} data-fcs-import-status="applied" className="auto-comp-workspace-status editable-restored" role="status">
        <strong>{name}</strong><span>{t("fcsImport.editable")}</span>
        {onGain && <button className="button compact" disabled={busy} onClick={onGain}>{t("fcsImport.editableGain")}</button>}
        <button className="button compact" disabled={busy} onClick={()=>onReview(id)}>{t("fcsImport.editableComp")}</button>
      </div>;
    }
    const domainMessage=warning?null:report.message==='Embedded ordinary compensation was expanded to the imported fluorescence domain'?'fcsImport.domainMatched':report.message==='Embedded compensation has no eligible fluorescence parameters'?'fcsImport.noFluorescence':null;
    const basisMessage=spectral&&!warning?'fcsImport.spectralRestored':unmixed&&!warning?'fcsImport.unmixedRestored':native?'fcsImport.nativeIdentityRestored':basis?'fcsImport.basisRestored':null;
    return <div key={`fcs-import-${id}`} data-fcs-import-status={report.status} className={`auto-comp-workspace-status ${warning?'invalid':''}`} role={warning?'alert':'status'} aria-label={t('fcsImport.history',{name})}>
      <strong>{name}</strong><span>{t(domainMessage??basisMessage??`fcsImport.${report.status}`)}</span><code>{report.keyword}</code>
      {domainMessage&&basisMessage&&<span>{t(basisMessage)}</span>}
      {spectral&&!importedReferencesInvalidated(workspace.samples.find(sample=>sample.id===id)?.compensation_palette?.frozen)&&<span>{t('fcsImport.spectralHelp')}</span>}
      {unmixed&&<span>{t('fcsImport.unmixedHelp')}</span>}
      {native&&mapping&&<span>{t('fcsImport.detectorMapping',{mapping})}</span>}
      {warning&&<><span>{diagnostic(report.message)}</span><span>{t('fcsImport.retained')}</span></>}
      <button className="button compact" disabled={busy} onClick={()=>onReview(id)}>{t('fcsImport.review')}</button>
    </div>;
  })}</>;
}
