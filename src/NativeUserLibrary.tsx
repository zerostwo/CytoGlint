import {useEffect,useState} from 'react';
import * as bridge from './bridge';
import {useI18n} from './i18n';
import LiveNativeLibraryCapture from './LiveNativeLibraryCapture';
import NativeAddToLibrary from './NativeAddToLibrary';
import type {Workspace} from './types';
import type {LiveNativeLibraryTarget,NativeLibraryCandidates,NativeLibraryMergeChoice,NativeLibraryMergeReport,NativeLibraryRecord} from './native-library-types';
import type {UserLibrary} from './user-library-store';
import './styles/NativeUserLibrary.css';
import {nativeArchiveJson} from './native-archive-json';

export {NativeLibraryInspector} from './NativeLibraryInspector';
import {NativeLibraryInspector} from './NativeLibraryInspector';

interface Review {base:NativeLibraryRecord[];incoming:NativeLibraryRecord[];choices:NativeLibraryMergeChoice[];report:NativeLibraryMergeReport}
export function NativeLibraryReviewStatus({status}:{status:NativeLibraryMergeReport['review'][number]['status']}){
 const {locale}=useI18n();
 const labels={new:{en:'New entry',zh:'新条目'},exact_duplicate:{en:'Exact duplicate',zh:'完全重复'},id_conflict:{en:'Identity conflict',zh:'ID 冲突'}};
 return <>{labels[status][locale==='zh-CN'?'zh':'en']}</>;
}
export default function NativeUserLibrary({workspace,onClose}:{workspace?:Workspace;onClose:()=>void}){
 const {locale,diagnostic}=useI18n(),l=(en:string,zh:string)=>locale==='zh-CN'?zh:en;
 const [base,setBase]=useState<UserLibrary|null>(null),[entries,setEntries]=useState<NativeLibraryRecord[]>([]);
 const [candidates,setCandidates]=useState<NativeLibraryCandidates>({entries:[],unavailable:[]});
 const [addTarget,setAddTarget]=useState<LiveNativeLibraryTarget|null>(null);
 const [captureMode,setCaptureMode]=useState<'copied'|'current'>('copied'),[captureEpoch,setCaptureEpoch]=useState(0);
 const [picked,setPicked]=useState<string[]>([]),[selected,setSelected]=useState<string[]>([]);
 const [review,setReview]=useState<Review|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const dirty=!!base&&nativeArchiveJson(entries)!==nativeArchiveJson(base.native_entries??[]),working=busy||!base;
 const perform=async(action:()=>Promise<void>)=>{setBusy(true);setError('');setNotice('');try{await action();}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}};
 const reload=()=>perform(async()=>{setCaptureEpoch(epoch=>epoch+1);const catalog=await bridge.readUserLibrary();setBase(catalog);setEntries(catalog.native_entries??[]);setReview(null);setSelected([]);setPicked([]);setCandidates({entries:[],unavailable:[]});setCandidates(await bridge.nativeLibraryCandidates());});
 useEffect(()=>{void reload();},[]);
 const stage=async(incoming:NativeLibraryRecord[])=>{const report=await bridge.previewNativeLibraryMerge(entries,incoming);setReview({base:entries,incoming,choices:[],report});};
 const resolve=async(id:string,action:NativeLibraryMergeChoice['action']|'add')=>{if(!review)return;const choices:NativeLibraryMergeChoice[]=[...review.choices.filter(c=>c.incoming_id!==id),...(action==='add'?[]:[{incoming_id:id,action,...(action==='keep_both'?{new_id:`native-${crypto.randomUUID()}`}:{})}])];const report=await bridge.previewNativeLibraryMerge(review.base,review.incoming,choices);setReview({...review,choices,report});};
 if(addTarget)return <NativeAddToLibrary target={addTarget} onClose={()=>{setAddTarget(null);void reload();}} onSaved={catalog=>{setBase(catalog);setEntries(catalog.native_entries??[]);setSelected([]);}}/>;
 return <div className="modal-backdrop"><section className="modal user-library-dialog native-user-library" role="dialog" aria-modal="true" aria-labelledby="native-user-library-title" aria-busy={busy}>
  <header className="modal-heading"><h2 id="native-user-library-title">{l('Saved native references','已保存原生参考')}</h2></header>
  <p>{l('Archive complete saved native snapshots, including signed Height, Area, backgrounds and provenance. This archive does not apply references to samples or establish instrument compatibility.','归档完整原生快照，包括有符号的高度、面积、背景及来源。本归档不会将参考应用到样本，也不代表已验证仪器兼容性。')}</p>
  <p className="muted small">{l('Changes remain staged until Apply. Capturing a project snapshot leaves the project unchanged. Browser catalogs belong to this browser profile and site; export a backup before clearing site data.','应用前的修改仅暂存。捕获项目快照不会修改项目。浏览器库属于当前浏览器配置和站点，清除站点数据前请导出备份。')}</p>
  <div className="library-toolbar">
   <button className="button" disabled={working||!!review} onClick={()=>void perform(async()=>{const incoming=await bridge.readNativeLibraryTransfer();if(incoming)await stage(incoming);})}>{l('Review native file import','预览原生文件导入')}</button>
   <button className="button" disabled={working||!!review||!selected.length} onClick={()=>void perform(()=>bridge.exportNativeLibraryTransfer(entries.filter(e=>selected.includes(e.id))))}>{l('Export selected native draft entries','导出所选原生草稿条目')}</button>
   <button className="button" disabled={busy} onClick={()=>void reload()}>{dirty||review?l('Reload and discard native draft','重新加载并放弃原生草稿'):l('Reload native library','重新加载原生库')}</button>
  </div>
  {base&&<p>{l('Saved generation','已保存版本')}: {base.generation} · {l('Native draft entries','原生草稿条目')}: {entries.length} · {dirty?l('Unapplied changes','存在未应用修改'):l('Saved','已保存')}</p>}
  {!review&&<label className="native-capture-mode">{l('Capture source','捕获来源')}<select data-native-capture-mode="true" aria-label={l('Capture source','捕获来源')} disabled={working} value={captureMode} onChange={event=>{setCaptureMode(event.target.value as 'copied'|'current');setPicked([]);}}><option value="copied">{l('Saved copied snapshots','已保存复制快照')}</option><option value="current">{l('Current native control references','当前原生对照参考')}</option></select></label>}
  {!review&&<div className="native-library-columns">{captureMode==='current'?<LiveNativeLibraryCapture key={captureEpoch} workspace={workspace} disabled={working} nativeAddDisabled={dirty} onNativeAdd={setAddTarget} onReview={incoming=>void perform(()=>stage(incoming))}/>:<section><h3>{l('Project native snapshots','项目原生快照')}</h3>
   <p className="muted small">{l('Candidates come from saved copied-source inventories. This is not capture from current gates or a calibration compatibility check.','候选来自已保存的复制来源清单，并非从当前门控捕获，也不是校准兼容性检查。')}</p>
   {candidates.entries.map(entry=><article className="native-library-entry" key={entry.id} data-native-candidate-id={entry.id}><label><input type="checkbox" disabled={working} aria-label={`${l('Capture native snapshot','捕获原生快照')} ${entry.title}`} checked={picked.includes(entry.id)} onChange={event=>setPicked(old=>event.target.checked?[...old,entry.id]:old.filter(id=>id!==entry.id))}/><strong>{entry.title}</strong></label><p>{entry.origin.sample_name??entry.origin.specimen?.name} · {entry.source_name} · {entry.dye} · {entry.is_unstained?l('Unstained','未染色'):l('Single stained','单染色')}</p><NativeLibraryInspector entry={entry}/></article>)}
   {!candidates.entries.length&&base&&<p>{l('No saved native snapshots available in this project.','当前项目没有可用的已保存原生快照。')}</p>}
   {candidates.unavailable.length>0&&<details><summary>{l('Unavailable project sources','不可用项目来源')} ({candidates.unavailable.length})</summary>{candidates.unavailable.map((item,index)=><p key={index}>{item.sample_id}: {diagnostic(item.reason)}</p>)}</details>}
   <button className="button" disabled={working||!picked.length} onClick={()=>void perform(()=>stage(candidates.entries.filter(e=>picked.includes(e.id))))}>{l('Review selected captures','预览所选捕获')}</button>
  </section>}<section><h3>{l('Native archive draft','原生归档草稿')}</h3>
   {entries.map(entry=><article className="native-library-entry" key={entry.id} data-native-entry-id={entry.id}><label><input type="checkbox" disabled={working} aria-label={`${l('Select native entry','选择原生条目')} ${entry.title}`} checked={selected.includes(entry.id)} onChange={event=>setSelected(old=>event.target.checked?[...old,entry.id]:old.filter(id=>id!==entry.id))}/><strong>{entry.title}</strong></label><p>{entry.source_name} · {entry.dye} · {l('Revision','修订')} {entry.revision}</p><NativeLibraryInspector entry={entry}/><button className="button" disabled={working} aria-label={`${l('Remove native draft entry','移除原生草稿条目')} ${entry.title}`} onClick={()=>{setEntries(old=>old.filter(e=>e.id!==entry.id));setSelected(old=>old.filter(id=>id!==entry.id));}}>{l('Stage removal','暂存移除')}</button></article>)}
   {!entries.length&&base&&<p>{l('No archived native references.','尚无已归档原生参考。')}</p>}
  </section></div>}
  {review&&<section className="user-library-review"><h3>{l('Review native archive import','预览原生归档导入')}</h3><p>{l('Identity conflicts require an explicit choice. Revision numbers never silently replace a saved snapshot.','身份冲突必须明确选择处理方式。修订号不会自动替换已保存快照。')}</p>
   {review.report.review.map(row=><article key={row.incoming.id}><h4>{row.incoming.title} · <NativeLibraryReviewStatus status={row.status}/></h4>
    <div className="user-library-comparison">{[row.existing,row.incoming].map((entry,i)=>entry&&<section key={i}><strong>{i===0?l('Existing','现有'):l('Incoming','来件')}</strong><p>{entry.title} · {entry.id}</p><NativeLibraryInspector entry={entry}/></section>)}</div>
    {row.status!=='exact_duplicate'&&<label>{l('Import action','导入操作')}<select disabled={working} aria-label={`${l('Resolve native entry','处理原生条目')} ${row.incoming.id}`} value={row.action==='unresolved'?'':row.action} onChange={event=>void perform(()=>resolve(row.incoming.id,event.target.value as NativeLibraryMergeChoice['action']|'add'))}>{row.status==='id_conflict'?<><option value="" disabled>{l('Choose resolution','选择处理方式')}</option><option value="replace">{l('Replace existing','替换现有')}</option><option value="keep_both">{l('Keep both with new ID','使用新 ID 保留两者')}</option></>:<option value="add">{l('Add snapshot','添加快照')}</option>}<option value="skip">{l('Skip incoming','跳过来件')}</option></select></label>}
   </article>)}
   <div className="library-toolbar"><button className="button primary" disabled={working||review.report.unresolved>0} onClick={()=>{setEntries(review.report.entries);setReview(null);setPicked([]);setSelected([]);setNotice(l('Native snapshots staged. Apply to save the archive.','原生快照已暂存，请应用以保存归档。'));}}>{l('Stage reviewed native import','暂存已复核原生导入')}</button><button className="button" disabled={working} onClick={()=>setReview(null)}>{l('Cancel native import review','取消原生导入预览')}</button></div>
  </section>}
  {error&&<p role="alert" className="inline-error">{diagnostic(error)}</p>}{notice&&<p role="status">{notice}</p>}
  <footer className="modal-footer"><button className="button" disabled={busy} onClick={onClose}>{dirty||review?l('Discard native draft and return','放弃原生草稿并返回'):l('Back to user library','返回用户参考库')}</button><button className="button primary" disabled={working||!dirty||!!review} onClick={()=>void perform(async()=>{if(!base)return;const saved=await bridge.commitNativeUserLibrary(base.generation,entries);setBase(saved);setEntries(saved.native_entries??[]);setNotice(l('Native archive saved. Project and sample references are unchanged.','原生归档已保存，项目及样本参考保持原状。'));})}>{l('Apply native archive','应用原生归档')}</button></footer>
 </section></div>;
}
