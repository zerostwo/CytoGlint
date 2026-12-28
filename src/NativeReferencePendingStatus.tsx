import {nativeControlPendingKeys,nativeReferenceChangeParameters} from './availability';
import {useI18n} from './i18n';
import type {SpectralControl} from './spectral-specimen-types';

export default function NativeReferencePendingStatus({control,className}:{control:SpectralControl;className?:string}){
 const {t}=useI18n(),keys=nativeControlPendingKeys(control),parameters=nativeReferenceChangeParameters(control);
 if(!keys.length&&!parameters.length)return null;
 return <div className={className} data-native-reference-pending="">
  {keys.map((key,index)=><span key={key} data-native-pending-kind={key}>{index>0?' · ':''}{t(key)}</span>)}
  {parameters.length>0&&<span data-native-reference-change-parameters="">{keys.length>0?' · ':''}{t('nativeSources.referenceChangeParameters',{parameters:parameters.join(', ')})}</span>}
 </div>;
}
