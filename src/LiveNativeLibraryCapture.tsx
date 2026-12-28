import {nativeLibraryEntry,nativeLibraryEntryAllowed,nativeLibraryEntryReason} from './native-library-entry';
import {useEffect,useState,useSyncExternalStore} from 'react';
import * as bridge from './bridge';
import {useI18n} from './i18n';
import {NativeLibraryInspector} from './NativeLibraryInspector';
import {LiveNativeLibraryCapture as Controller,liveNativeLibraryOptions,liveNativeCaptureLabels,liveNativeCaptureDiagnostic} from './live-native-library-capture';
import type {LiveNativeLibraryTarget,NativeLibraryRecord} from './native-library-types';
import type {Workspace} from './types';

export function LiveNativeLibraryCaptureView({controller,workspace,disabled=false,onReview,onNativeAdd,nativeAddDisabled=false,locale='en'}:{controller:Controller;workspace?:Workspace;disabled?:boolean;onReview:(entries:NativeLibraryRecord[])=>void;onNativeAdd?:(target:LiveNativeLibraryTarget)=>void;nativeAddDisabled?:boolean;locale?:string}){
 const {diagnostic}=useI18n(),labels=liveNativeCaptureLabels[locale==='zh-CN'?'zh-CN':'en'];
 const state=useSyncExternalStore(controller.subscribe,controller.getSnapshot,controller.getSnapshot),options=liveNativeLibraryOptions(workspace);
 const nativeEntry=workspace&&state.target?nativeLibraryEntry(workspace,state.target):null;
 const group=options.find(option=>option.target.specimen_id===state.target?.specimen_id);
 return <section data-live-library-capture="true"><h3>{labels.title}</h3><p className="muted small">{labels.description}</p>
  <label>{labels.specimen}<select data-live-library-target="true" aria-label={labels.specimen} disabled={disabled} value={state.target?.specimen_id??''} onChange={event=>controller.select(event.target.value?{specimen_id:event.target.value}:null)}><option value="">{labels.choose}</option>{options.map(option=><option key={option.target.specimen_id} value={option.target.specimen_id}>{option.name}</option>)}</select></label>
  <label>{labels.control}<select data-live-library-scope="true" aria-label={labels.control} disabled={disabled||!group} value={state.target?.sample_id??''} onChange={event=>{if(group)controller.select({...group.target,...(event.target.value?{sample_id:event.target.value}:{})});}}><option value="">{labels.all}</option>{group?.controls.map(control=><option key={control.id} value={control.id}>{control.name}</option>)}</select></label>
  {!options.length&&<p>{labels.empty}</p>}
  {onNativeAdd&&<button className="button" data-native-add-open="true" disabled={disabled||state.busy||!nativeEntry?.visible||!nativeEntry.enabled||nativeAddDisabled} title={nativeEntry?.reason?diagnostic(nativeLibraryEntryReason(nativeEntry.reason,locale)):undefined} onClick={()=>{if(workspace&&state.target&&nativeLibraryEntryAllowed(workspace,state.target))onNativeAdd({...state.target});}}>{locale==='zh-CN'?'将当前参考添加到参考库':'Add current references to library'}</button>}
  <button className="button" data-live-library-prepare="true" disabled={disabled||state.busy||!state.target} onClick={()=>void controller.prepare()}>{state.busy?labels.preparing:labels.prepare}</button>
  {state.report&&<div data-live-library-report="true" data-live-library-report-specimen={state.report.scope.specimen_id} data-live-library-report-sample={state.report.scope.sample_id??''}><p>{labels.scope}: {state.report.scope.name}</p>
   {state.report.entries.map(entry=><article className="native-library-entry" key={entry.id} data-live-library-candidate-id={entry.id}><label><input type="checkbox" disabled={disabled||state.busy} aria-label={`${labels.pick} ${entry.title}`} checked={state.picked.includes(entry.id)} onChange={event=>controller.pick(entry.id,event.target.checked)}/><strong>{entry.title}</strong></label><p>{entry.origin.sample_name??entry.origin.specimen?.name} · {entry.source_name} · {entry.dye}</p><NativeLibraryInspector entry={entry}/></article>)}
   {!state.report.entries.length&&<p>{labels.none}</p>}
   {!!state.report.unavailable.length&&<section><h4>{labels.unavailable}</h4>{state.report.unavailable.map((item,index)=><p key={index}>{item.source_key}: {diagnostic(liveNativeCaptureDiagnostic(item.reason,locale))}</p>)}</section>}
   {!!state.report.limitations.length&&<section><h4>{labels.limits}</h4><ul>{state.report.limitations.map((item,index)=><li key={index}>{diagnostic(liveNativeCaptureDiagnostic(item,locale))}</li>)}</ul></section>}
  </div>}
  {state.error&&<p role="alert" className="inline-error">{diagnostic(liveNativeCaptureDiagnostic(state.error,locale))}</p>}
  <p className="muted small">{labels.workflow}</p>
  <button className="button" data-live-library-review="true" disabled={disabled||state.busy||!state.picked.length} onClick={()=>onReview(controller.selected())}>{labels.review}</button>
 </section>;
}
export default function LiveNativeLibraryCapture({workspace,disabled,onReview,onNativeAdd,nativeAddDisabled}:{workspace?:Workspace;disabled:boolean;onReview:(entries:NativeLibraryRecord[])=>void;onNativeAdd?:(target:LiveNativeLibraryTarget)=>void;nativeAddDisabled?:boolean}){
 const {locale}=useI18n();
 const [controller]=useState(()=>new Controller(bridge.liveNativeLibraryCandidates));
 useEffect(()=>{
  const options=liveNativeLibraryOptions(workspace),active=options.find(option=>option.controls.some(sample=>sample.id===workspace?.active_id));
  controller.select(active?{...active.target,sample_id:workspace!.active_id!}:options[0]?.target??null);
  return()=>controller.dispose();
 },[controller,workspace]);
 return <LiveNativeLibraryCaptureView controller={controller} workspace={workspace} disabled={disabled} onReview={onReview} onNativeAdd={onNativeAdd} nativeAddDisabled={nativeAddDisabled} locale={locale}/>;
}
