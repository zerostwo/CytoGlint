import {eventPercentLabel, formatNumber} from './display-number';
import {translate} from './i18n-core';
import {getLocale} from './locale-store';

/** An unavailable measurement is different from a measured zero or an undefined statistic. */
export function formatAvailableNumber(value:number|null|undefined,available:boolean|undefined,precision=2,suffix=''){
  if(available===false)return translate('availability.unavailable',{},getLocale());
  if(suffix==='%')return eventPercentLabel(value,precision);
  return formatNumber(value,precision)+(value!=null&&Number.isFinite(value)?suffix:'');
}

export function referenceStatusKey(sample:import('./types').Sample){
 const setup=sample.reference_spectra;
 if(setup?.needs_update)return setup.pending_empty?'availability.emptyPendingReference':'ref.needsUpdate';
 if(setup?.report?.outcome==='empty')return sample.compensation_state?'availability.emptyLocalReference':'availability.emptyApplied';
 return setup?.status==='valid'?'ref.valid':'ref.invalid';
}
export function controlStatusKey(control:import('./spectral-specimen-types').SpectralControl){
 if(control.empty_result)return control.needs_update?'availability.emptyPending':'availability.emptyApplied';
 return control.needs_update?'specimen.pending':control.status==='invalid'?'specimen.invalid':nativeControlPendingKeys(control).length?'specimen.pending':'specimen.current';
}

/** Reference recalculation, reference validation and event unmixing are independent. */
export function nativeControlPendingKeys(control:import('./spectral-specimen-types').SpectralControl){
 const pending=control.native_reference_pending;
 return [
  pending?.need_manual_update&&'nativeSources.referenceRecalculationPending',
  pending?.need_manual_validate&&'nativeSources.referenceValidationPending',
  control.manual_unmix_required&&'nativeSources.eventUnmixingPending',
 ].filter((key):key is string=>typeof key==='string');
}

/** A retained diff is displayed even after validation clears; it is not a validation flag. */
export function nativeReferenceChangeParameters(control:import('./spectral-specimen-types').SpectralControl){
 const field=control.native_reference_pending?.manual_validate_parameters;
 return field?.status==='decoded'?field.value:[];
}

export function exportUnavailableReason(sample:import('./types').Sample|undefined,scope:import('./types').Gate|undefined,all:boolean,raw:boolean){
 if(!sample)return null;
 if(!raw&&Object.keys(sample.unavailable_channels??{}).length)return 'availability.processedExportHelp';
 if(!all&&scope?.available===false)return 'availability.gatedExportHelp';
 return null;
}
