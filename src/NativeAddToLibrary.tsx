import {useEffect,useRef,useState,useSyncExternalStore} from 'react';
import * as bridge from './bridge';
import {useI18n} from './i18n';
import {NativeLibraryInspector} from './NativeLibraryInspector';
import {NativeAddToLibraryController as Controller,nativeAddAcquisition,nativeAddDiagnostic,nativeAddDecoded,nativeAddDisplayRows,nativeAddMetadata,nativeAddName,nativeAddSerial} from './native-add-to-library';
import {liveNativeCaptureDiagnostic} from './live-native-library-capture';
import type {LiveNativeLibraryTarget,NativeLibraryRecord} from './native-library-types';
import type {UserLibrary} from './user-library-store';
import './styles/NativeAddToLibrary.css';

export function NativeAddToLibraryView({controller,onClose,locale='en'}:{controller:Controller;onClose:()=>void;locale?:string}){
 const {diagnostic}=useI18n(),l=(en:string,zh:string)=>locale==='zh-CN'?zh:en;
 const state=useSyncExternalStore(controller.subscribe,controller.getSnapshot,controller.getSnapshot);
 const [kind,setKind]=useState<'ordinary'|'unstained'>('ordinary'),[similar,setSimilar]=useState(false);
 const prompt=state.report?.next_prompt,busy=['loading','reviewing','committing'].includes(state.phase),sample=!!controller.target.sample_id;
 useEffect(()=>{setSimilar(false);},[prompt?.candidate_id]);
 const close=()=>{if(controller.cancel())onClose();};
 const summary=(record:NativeLibraryRecord)=><p>{nativeAddName(record)} · {record.dye} · {nativeAddAcquisition(record)||l('Acquisition unavailable','采集时间不可用')}{nativeAddSerial(record)&&<> · {l('Instrument serial','仪器序列号')}: {nativeAddSerial(record)}</>}</p>;
 return <div className="modal-backdrop"><section className="modal native-add-library" role="dialog" aria-modal="true" aria-labelledby="native-add-title" aria-busy={busy} data-native-add-phase={state.phase}>
  <header className="modal-heading"><h2 id="native-add-title">{l('Add current references to library','将当前参考添加到参考库')}</h2></header>
  <p>{sample?l('Add this control’s current reference directly. Existing matches require Yes or No before the user library is updated.','直接添加此对照的当前参考。存在匹配条目时，需选择“是”或“否”后才会更新用户参考库。'):l('Select current references and edit source names or notes. Add uses native metadata matching and saves the user library after duplicate decisions.','选择当前参考并编辑来源名称或备注。添加时按原生元数据匹配，完成重复条目决策后保存用户参考库。')}</p>
  <p className="muted small">{l('Prepared snapshots are independent of the project. Library changes are separate from project save and undo.','准备的快照独立于项目。参考库修改不随项目保存或撤销操作变化。')}</p>
  {state.capture&&<p>{l('Scope','范围')}: {state.capture.scope.name}</p>}
  {state.phase==='picker'&&!sample&&<>
   <div role="tablist" aria-label={l('Reference type','参考类型')}>{(['ordinary','unstained'] as const).map(value=><button type="button" role="tab" key={value} aria-selected={kind===value} data-native-add-tab={value} onClick={()=>setKind(value)}>{value==='ordinary'?l('Single stained','单染色'):l('Unstained','未染色')} ({state.candidates.filter(row=>row.record.is_unstained===(value==='unstained')).length})</button>)}</div>
   <div className="native-add-table"><table><thead><tr><th>{l('Select','选择')}</th><th>{kind==='ordinary'?l('Source name','来源名称'):l('Unstained control','未染色对照')}</th><th>{l('Dye / saved acquisition','染料／已保存采集时间')}</th><th>{l('Display name / marker / control type','显示名称／标记／对照类型')}</th><th>{l('Note','备注')}</th><th>{l('Reference','参考')}</th></tr></thead><tbody>
    {nativeAddDisplayRows(state.candidates,kind).map(({candidate_id,record})=>{const metadata=nativeAddMetadata(record);return <tr key={candidate_id} data-native-add-candidate={candidate_id} data-native-add-record-id={record.id}>
     <td><input type="checkbox" aria-label={`${l('Select reference','选择参考')} ${record.dye}`} checked={state.picked.includes(candidate_id)} onChange={event=>controller.pick(candidate_id,event.target.checked)}/></td>
     <td>{record.is_unstained?record.dye:<input data-native-add-source={candidate_id} aria-label={`${l('Source name','来源名称')} ${record.dye}`} maxLength={64} value={nativeAddDecoded(metadata?.source_name)??nativeAddName(record)} disabled={!metadata} onChange={event=>controller.edit(candidate_id,'source_name',event.target.value)}/>}</td>
     <td>{record.dye}<br/>{nativeAddAcquisition(record)||l('Unavailable','不可用')}</td>
     <td>{nativeAddDecoded(metadata?.display_name)??l('Unavailable','不可用')} / {nativeAddDecoded(metadata?.marker)??l('Unavailable','不可用')} / {nativeAddDecoded(metadata?.control_type)===1?l('Beads','微球'):nativeAddDecoded(metadata?.control_type)===2?l('Cells','细胞'):nativeAddDecoded(metadata?.control_type)===0?l('Not specified','未指定'):l('Unavailable','不可用')}</td>
     <td><textarea data-native-add-note={candidate_id} aria-label={`${l('Note','备注')} ${record.dye}`} maxLength={256} value={nativeAddDecoded(metadata?.note)??''} disabled={!metadata} onChange={event=>controller.edit(candidate_id,'note',event.target.value)}/></td>
     <td><NativeLibraryInspector entry={record}/></td>
    </tr>;})}
   </tbody></table></div>
  </>}
  {state.phase==='prompt'&&prompt&&<section data-native-add-prompt={prompt.candidate_id} data-native-add-prompt-kind={prompt.kind}>
   <h3>{prompt.kind==='ordinary'?l('Replace existing single-stained reference?','替换现有单染色参考？'):l('Replace existing unstained reference?','替换现有未染色参考？')}</h3>
   <div className="native-add-comparison"><section><h4>{l('Existing','现有')}</h4>{summary(prompt.existing)}<NativeLibraryInspector entry={prompt.existing}/></section><section><h4>{l('Incoming','来件')}</h4>{summary(prompt.incoming)}<NativeLibraryInspector entry={prompt.incoming}/></section></div>
   <label><input type="checkbox" data-native-add-similar="true" checked={similar} onChange={event=>setSimilar(event.target.checked)}/>{prompt.kind==='ordinary'?l('Apply this answer to remaining single-stained duplicates','将此回答应用于后续单染色重复条目'):l('Apply this answer to remaining unstained duplicates','将此回答应用于后续未染色重复条目')}</label>
   <div className="library-toolbar"><button className="button primary" data-native-add-yes="true" onClick={()=>void controller.answer(true,similar)}>{l('Yes — replace','是，替换')}</button><button className="button" data-native-add-no="true" onClick={()=>void controller.answer(false,similar)}>{l('No — skip','否，跳过')}</button></div>
  </section>}
  {state.emptyConfirmation&&<section role="alert" data-native-add-empty="true"><p>{l('No references are selected. Close without adding any references?','尚未选择参考。是否不添加参考并关闭？')}</p><button className="button" data-native-add-empty-yes="true" onClick={close}>{l('Yes — close','是，关闭')}</button><button className="button" data-native-add-empty-no="true" onClick={()=>controller.dismissEmpty()}>{l('No — return to selection','否，返回选择')}</button></section>}
  {state.capture?.unavailable.map((item,index)=><p key={index}>{item.source_key}: {diagnostic(liveNativeCaptureDiagnostic(item.reason,locale))}</p>)}
  {!!state.capture?.limitations.length&&<details><summary>{l('Preparation limitations','准备限制')}</summary><ul>{state.capture.limitations.map((item,index)=><li key={index}>{diagnostic(liveNativeCaptureDiagnostic(item,locale))}</li>)}</ul></details>}
  {state.report?.actions.filter(action=>action.outcome==='unavailable').map(action=><p className="inline-error" role="alert" key={action.candidate_id}>{diagnostic(action.reason??l('Native metadata matching is unavailable','原生元数据匹配不可用'))}</p>)}
  {state.error&&<p role="alert" className="inline-error">{diagnostic(nativeAddDiagnostic(liveNativeCaptureDiagnostic(state.error,locale),locale))}</p>}
  {state.reloadRequired&&<p>{l('Reload the catalog before retrying. Previous duplicate answers will be cleared.','请先重新加载参考库再重试。之前的重复条目回答将清除。')}</p>}
  {state.phase==='saved'&&<p role="status" data-native-add-saved="true">{l('User library saved','用户参考库已保存')} · {l('Added','新增')}: {state.report?.actions.filter(action=>action.outcome==='add').length??0} · {l('Replaced','替换')}: {state.report?.actions.filter(action=>action.outcome==='replace').length??0} · {l('Skipped','跳过')}: {state.report?.actions.filter(action=>action.outcome==='skip').length??0}</p>}
  {busy&&<p role="status">{state.phase==='committing'?l('Saving user library…','正在保存用户参考库…'):l('Preparing native Add…','正在准备原生添加…')}</p>}
  <footer className="modal-footer">
   <button className="button" disabled={state.phase==='committing'} onClick={close}>{state.phase==='saved'?l('Close','关闭'):l('Cancel','取消')}</button>
   {!busy&&state.phase!=='saved'&&<button className="button" data-native-add-reload="true" onClick={()=>void (state.capture?controller.reloadCatalog():controller.load())}>{l('Reload catalog and clear answers','重新加载参考库并清除回答')}</button>}
   {state.phase==='blocked'&&!sample&&<button className="button" onClick={()=>controller.back()}>{l('Back to selection','返回选择')}</button>}
   {state.phase==='picker'&&<button className="button primary" data-native-add-submit="true" disabled={!state.catalog||state.reloadRequired||!state.candidates.length} onClick={()=>void controller.add()}>{sample?l('Retry Add','重试添加'):l('Add','添加')}</button>}
  </footer>
 </section></div>;
}
export default function NativeAddToLibrary({target,onClose,onSaved}:{target:LiveNativeLibraryTarget;onClose:()=>void;onSaved:(catalog:UserLibrary)=>void}){
 const {locale}=useI18n(),saved=useRef(onSaved);saved.current=onSaved;
 const [controller]=useState(()=>new Controller(target,{extract:bridge.liveNativeLibraryCandidates,loadCatalog:bridge.readUserLibrary,preview:bridge.previewNativeLibraryAdd,commit:bridge.commitNativeUserLibrary,uuid:()=>crypto.randomUUID(),now:()=>new Date().toISOString(),onSaved:catalog=>saved.current(catalog)}));
 useEffect(()=>{void controller.load();return()=>controller.dispose();},[controller]);
 return <NativeAddToLibraryView controller={controller} onClose={onClose} locale={locale}/>;
}
