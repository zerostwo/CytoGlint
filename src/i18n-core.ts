import {nativeSourceMessages} from './locales/native-sources.ts';
import {fcsImportMessages} from './locales/fcs-import.ts';
import {ordinarySpecimenMessages} from './locales/ordinary-specimen.ts';
import {bivariateMessages} from './locales/bivariate.ts';
import {unsavedDraftMessages} from './locales/unsaved-draft.ts';
import {axisRangeMessages} from './locales/axis-ranges.ts';
import {spectrumMessages} from './locales/spectrum.ts';
import {spectralGateMessages} from './locales/spectral-gates.ts';
import {spectralOrganizationMessages} from './locales/spectral-organization.ts';
import {experimentTreeMessages} from './locales/experiment-tree.ts';
import {pairedSpectralMessages} from './locales/paired-spectral.ts';
import {specimenCalibrationMessages} from './locales/specimen-calibration.ts';
import {spectralChoiceMessages} from './locales/spectral-choices.ts';
import {userLibraryMessages} from './locales/user-library.ts';
import {smartDiagnosticMessages} from './locales/smart-diagnostics.ts';
import {spectralLibraryDiagnosticMessages} from './locales/spectral-library-diagnostics.ts';
import {spectralLibraryMessages} from './locales/spectral-library.ts';
import {spectralSpecimenDiagnosticMessages} from './locales/spectral-specimen-diagnostics.ts';
import {spectralSpecimenMessages} from './locales/spectral-specimen.ts';
import {autofluorescenceMessages} from './locales/autofluorescence.ts';
import {backgroundDiagnosticMessages} from './locales/background-diagnostics.ts';
import {backgroundMessages} from './locales/background.ts';
import {referenceDiagnosticMessages} from './locales/reference-diagnostics.ts';
import {referenceMessages} from './locales/reference.ts';
import {eventWlsDiagnosticMessages} from './locales/event-wls-diagnostics.ts';
import {eventWlsMessages} from './locales/event-wls.ts';
import {controlGateDiagnosticMessages} from './locales/control-gate-diagnostics.ts';
import {plotDiagnosticMessages} from './locales/plot-diagnostics.ts';
import {editHistoryMessages} from './locales/edit-history.ts';
import {logicalGateMessages} from './locales/logical-gates.ts';
import {autoCompensationMessages} from './locales/auto-compensation.ts';
import {controlGateMessages} from './locales/control-gates.ts';
import {plotMessages} from './locales/plots.ts';
import {appMessages} from './locales/app.ts';
import {signalMessages} from './locales/signal.ts';
import {diagnosticMessages} from './locales/diagnostics.ts';
import {nativeDiagnosticMessages} from './locales/native-diagnostics.ts';
import {getLocale,type Locale} from './locale-store.ts';
export type Message = {en:string;'zh-CN':string};
export type Params = Record<string,string|number>;
export const catalogs=[nativeSourceMessages,fcsImportMessages,ordinarySpecimenMessages,bivariateMessages,unsavedDraftMessages,axisRangeMessages,spectrumMessages,spectralGateMessages,spectralOrganizationMessages,experimentTreeMessages,pairedSpectralMessages,specimenCalibrationMessages,spectralChoiceMessages,userLibraryMessages,smartDiagnosticMessages,spectralLibraryDiagnosticMessages,spectralLibraryMessages,spectralSpecimenDiagnosticMessages,spectralSpecimenMessages,autofluorescenceMessages,backgroundDiagnosticMessages,backgroundMessages,referenceDiagnosticMessages,referenceMessages,eventWlsDiagnosticMessages,eventWlsMessages,controlGateDiagnosticMessages,controlGateMessages,autoCompensationMessages,logicalGateMessages,editHistoryMessages,plotDiagnosticMessages,plotMessages,appMessages,signalMessages,diagnosticMessages,nativeDiagnosticMessages];
export const messages:Record<string,Message> = Object.assign(Object.create(null),...catalogs);
const value=(message:Message,locale:Locale)=>locale==='zh-CN'?message['zh-CN']:message.en;
export function interpolate(template:string,params:Params={}):string {
  return template.replace(/\{(\w+)\}/g,(match,key)=>Object.prototype.hasOwnProperty.call(params,key)?String(params[key]):match);
}
export function translate(key:string,params:Params={},locale:Locale=getLocale()):string {
  const message=messages[key];return message?interpolate(value(message,locale),params):key;
}
const exact=new Map<string,Message>();
const patterns:Array<{expression:RegExp;keys:string[];message:Message}>=[];
const escape=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
for(const message of Object.values(messages)){
  for(const template of [message.en,message['zh-CN']]){
    if(!/\{\w+\}/.test(template)){exact.set(template,message);continue;}
    const keys:string[]=[];let previous=0,pattern='^';
    for(const m of template.matchAll(/\{(\w+)\}/g)){
      pattern+=escape(template.slice(previous,m.index))+'([\\s\\S]*?)';keys.push(m[1]);previous=m.index!+m[0].length;
    }
    pattern+=escape(template.slice(previous))+'$';patterns.push({expression:new RegExp(pattern),keys,message});
  }
}
/** Localize application diagnostics only. Never call this on sample names, channel names or data. */
export function translateDiagnostic(text:string,locale:Locale=getLocale()):string {
  if(messages[text])return translate(text,{},locale);
  const message=exact.get(text);if(message)return value(message,locale);
  // Names and filenames are user data. Translate only the engine's trailing diagnostic.
  const boundary=text.lastIndexOf(" · ");
  if(boundary>0){
    const reason=text.slice(boundary+3);
    if(exact.has(reason)||/^(?:Missing target channel |Unavailable or ambiguous target channel )/.test(reason))
      return text.slice(0,boundary+3)+translateDiagnostic(reason,locale);
  }
  const channelFailure=text.match(/^(s\d+: )((?:Missing target channel |Unavailable or ambiguous target channel ).+)$/);
  if(channelFailure)return channelFailure[1]+translateDiagnostic(channelFailure[2],locale);
  const ncfEligibility=text.match(/^Saved recipient eligibility is (Eligible|Ineligible|Unknown): ([\s\S]*)$/);
  if(ncfEligibility){
    const status=locale==='zh-CN'?({Eligible:'适用',Ineligible:'不适用',Unknown:'未知'} as Record<string,string>)[ncfEligibility[1]]:ncfEligibility[1];
    const reason=ncfEligibility[2].split('; ').map(part=>translateDiagnostic(part,locale)).join(locale==='zh-CN'?'；':'; ');
    return translate('native.ncfEligibility',{status,reason},locale);
  }
  const eventContext=text.match(/^Event (\d+), detector (\d+): ([\s\S]*)$/)??text.match(/^事件 (\d+)，检测器 (\d+)：([\s\S]*)$/);
  if(eventContext)return `${locale==='zh-CN'?`事件 ${eventContext[1]}，检测器 ${eventContext[2]}：`:`Event ${eventContext[1]}, detector ${eventContext[2]}: `}${translateDiagnostic(eventContext[3],locale)}`;
  for(const {expression,keys,message} of patterns){const match=text.match(expression);if(match){const params:Params={};keys.forEach((key,i)=>params[key]=(key==='reason'&&(message.en.startsWith('Frozen reference is unavailable:')||message.en.startsWith('Frozen background is unavailable:')))?translateDiagnostic(match[i+1],locale):match[i+1]);return interpolate(value(message,locale),params);}}
  // Nested solver errors retain their numerical details while translating their diagnostic body.
  if(text.startsWith('residual: '))return `${locale==='zh-CN'?'残余补偿':'Residual compensation'}: ${translateDiagnostic(text.slice(10),locale)}`;
  return text;
}
