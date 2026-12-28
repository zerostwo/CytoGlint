import {useI18n} from './i18n';
import type {FrozenReferenceSetup} from './types';

export function importedReferencesInvalidated(frozen?:FrozenReferenceSetup|null):boolean {
  const calibration=frozen?.calibration;
  return !!calibration&&typeof calibration==='object'&&'kind' in calibration&&calibration.kind==='fcs_spectral_import'&&'references_invalidated' in calibration&&calibration.references_invalidated===true;
}

export function ImportedReferenceInvalidation({frozen}:{frozen?:FrozenReferenceSetup|null}) {
  const {t}=useI18n();
  return importedReferencesInvalidated(frozen)?<p className="alert warning" role="status">{t('fcsImport.instrumentInvalidated')}</p>:null;
}

export default function CopiedCalibrationStatus({frozen}:{frozen:FrozenReferenceSetup}) {
  const {t}=useI18n(),context=frozen.calibration_context;
  if(frozen.native_calibration)return <div aria-label={t('signal.copiedCalibrationTitle')}><p className="muted small" role="status">{t(frozen.native_calibration.recipient?(frozen.native_calibration.alternative_setup?'signal.nativeCopiedAlternatives':'signal.nativeCopiedRecipient'):'signal.nativeCopiedSource')}</p></div>;
  const imported=frozen.calibration&&typeof frozen.calibration==='object'&&'kind' in frozen.calibration&&frozen.calibration.kind==='fcs_spectral_import';
  if(imported)return <div aria-label={t('signal.copiedCalibrationTitle')}><p className="muted small" role="status">{t('fcsImport.calibrationContext')}</p><ImportedReferenceInvalidation frozen={frozen}/></div>;
  return <div aria-label={t('signal.copiedCalibrationTitle')}>
    <p className={context?.target_verified?'muted small':'alert warning'} role="status">{t(!context?'signal.copiedCalibrationUnknown':context.target_verified?(context.qc_fallback?'signal.copiedCalibrationQcFallback':'signal.copiedCalibrationVerified'):'signal.copiedCalibrationUnverified')}</p>
    {context?.qc_fallback&&!context.target_verified&&<p className="muted small">{t('signal.copiedQcInherited')}</p>}
    {context&&<details><summary>{t('signal.copiedCalibrationTitle')}</summary><dl>
      <dt>{t('signal.copiedReferenceInstrument')}</dt><dd>{context.reference_basis.instrument_type??t('library.unknown')}</dd>
      <dt>{t('signal.copiedRecipientInstrument')}</dt><dd>{context.recipient_basis.instrument_type??t('library.unknown')}</dd>
      <dt>{t('library.gainMode')}</dt><dd>{t(context.recipient_basis.gain_mode==='linear'?'library.linearGain':context.recipient_basis.gain_mode==='nonlinear'?'library.nonlinearGain':'library.unknown')}</dd>
    </dl></details>}
  </div>;
}
