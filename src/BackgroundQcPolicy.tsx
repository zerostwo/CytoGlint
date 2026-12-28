import {useI18n} from './i18n';
import {BACKGROUND_QC_FAMILIES,backgroundQcFamilies} from './background-qc-policy';
import type {BackgroundQcFamily} from './spectral-library-types';
type PolicyProps={name:string;detectors:string[];legacy:boolean;families?:BackgroundQcFamily[]|null;disabled?:boolean;legacyLabel?:string;onChange:(legacy:boolean,families:BackgroundQcFamily[]|undefined)=>void};
export function BackgroundQcSummary({name,legacy,families}:{name:string;legacy:boolean;families?:BackgroundQcFamily[]|null}){
 const {t}=useI18n();return <p className="muted small" aria-label={t('backgroundQc.summaryFor',{name})}>{t('backgroundQc.summary',{name,policy:families==null?t(legacy?'backgroundQc.sharedOn':'backgroundQc.sharedOff'):families.length?families.map(family=>t(`backgroundQc.${family}`)).join(', '):t('backgroundQc.off')})}</p>;
}
export default function BackgroundQcPolicy({name,detectors,legacy,families,disabled=false,legacyLabel,onChange}:PolicyProps){
 const {t}=useI18n(),explicit=families!=null,available=backgroundQcFamilies(detectors);
 return <fieldset disabled={disabled} className="background-qc-policy"><legend>{t('backgroundQc.title',{name})}</legend>
 <label className="form-field">{t('backgroundQc.mode')}<select aria-label={t('backgroundQc.modeFor',{name})} value={explicit?'families':'legacy'} onChange={event=>onChange(legacy,event.target.value==='families'?[]:undefined)}><option value="legacy">{t('backgroundQc.legacy')}</option><option value="families">{t('backgroundQc.separate')}</option></select></label>
 {explicit?<div className="channel-checks">{BACKGROUND_QC_FAMILIES.map(family=><label key={family}><input type="checkbox" disabled={!available.includes(family)&&!families.includes(family)} aria-label={t('backgroundQc.familyFor',{name,family:t(`backgroundQc.${family}`)})} checked={families.includes(family)} onChange={event=>onChange(legacy,event.target.checked?[...families,family]:families.filter(value=>value!==family))}/>{t(`backgroundQc.${family}`)}</label>)}</div>:<label><input type="checkbox" aria-label={legacyLabel??t('backgroundQc.sharedFor',{name})} checked={legacy} onChange={event=>onChange(event.target.checked,undefined)}/>{legacyLabel??t('backgroundQc.sharedFor',{name})}</label>}
 <BackgroundQcSummary name={name} legacy={legacy} families={families}/><p className="muted small">{t('backgroundQc.help')}</p>{explicit&&!available.length&&<p className="muted small">{t('backgroundQc.namedRequired')}</p>}
 </fieldset>;
}
