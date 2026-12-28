import {useCallback,useSyncExternalStore} from 'react';
import {getLocale,subscribeLocale,setLocale,DEFAULT_LOCALE} from './locale-store';
import {translate,translateDiagnostic,type Params} from './i18n-core';
export {SUPPORTED_LOCALES} from './locale-store';
export function useI18n(){
  const locale=useSyncExternalStore(subscribeLocale,getLocale,()=>DEFAULT_LOCALE);
  const t=useCallback((key:string,params?:Params)=>translate(key,params,locale),[locale]);
  const diagnostic=useCallback((message:string)=>translateDiagnostic(message,locale),[locale]);
  return {locale,setLocale,t,diagnostic};
}
