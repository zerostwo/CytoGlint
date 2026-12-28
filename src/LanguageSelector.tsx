import {useI18n,SUPPORTED_LOCALES} from './i18n';
import type {Locale} from './locale-store';
/** Mounted once in Settings. Other dialogs subscribe to the same locale store. */
export default function LanguageSelector(){
  const {locale,setLocale,t}=useI18n();
  const label=t('app.displayLanguage');
  return <label className="language-control"><span>{label}</span><select aria-label={label} value={locale} onChange={event=>setLocale(event.target.value as Locale)}>{SUPPORTED_LOCALES.map(item=><option key={item.code} value={item.code}>{item.name}</option>)}</select></label>;
}
