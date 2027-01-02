import {preferences as spacePreferences, spaceKey} from "./space-context.ts";
export type Locale = 'en-US' | 'zh-CN';
export const DEFAULT_LOCALE: Locale = 'en-US';
export const LOCALE_STORAGE_KEY = 'flowforge.locale';
export const SUPPORTED_LOCALES: ReadonlyArray<{code:Locale;name:string}> = [
  {code:'en-US',name:'English'}, {code:'zh-CN',name:'简体中文'},
];
export interface PreferenceStorage {getItem(key:string):string|null;setItem(key:string,value:string):void}
export function normalizeLocale(value:unknown):Locale {return value==='zh-CN'?'zh-CN':'en-US';}
export function readLocale(storage?:PreferenceStorage|null):Locale {
  try{return normalizeLocale(storage?.getItem(LOCALE_STORAGE_KEY));}catch{return DEFAULT_LOCALE;}
}
function browserStorage():PreferenceStorage|undefined {try{if(typeof window!=='undefined'&&window.__ncf&&!window.__ncf.library)return;return typeof window==='undefined'?undefined:spacePreferences;}catch{return undefined;}}
let current=readLocale(browserStorage());
const listeners=new Set<()=>void>();
export const getLocale=():Locale=>current;
export const subscribeLocale=(listener:()=>void):(()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};};
export function applyDocumentLocale(locale:Locale):void {
  if(typeof document==='undefined')return;
  document.documentElement.lang=locale;
  document.title=locale==='zh-CN'?'CytoGlint · 流式细胞分析':'CytoGlint · Flow Cytometry Analysis';
}
export function setLocale(locale:Locale,storage:PreferenceStorage|null|undefined=browserStorage()):void {
  const next=normalizeLocale(locale);
  try{storage?.setItem(LOCALE_STORAGE_KEY,next);}catch{/* In-memory switching remains available when persistence is blocked. */}
  applyDocumentLocale(next);
  if(current===next)return;
  current=next;for(const listener of listeners)listener();
}
if(typeof window!=='undefined'){
  applyDocumentLocale(current);
  window.addEventListener('storage',event=>{if((!window.__ncf||window.__ncf.library)&&event.key===spaceKey(LOCALE_STORAGE_KEY))setLocale(normalizeLocale(event.newValue),null);});
}
