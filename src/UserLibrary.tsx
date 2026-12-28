import NumberField from "./NumberField";
import {useEffect,useState} from 'react';
import * as bridge from './bridge';
import LibraryProfile from './LibraryProfile';
import NativeUserLibrary from './NativeUserLibrary';
import BackgroundQcPolicy,{BackgroundQcSummary} from './BackgroundQcPolicy';
import {useI18n} from './i18n';
import type {LibraryEntry} from './spectral-library-types';
import type {UserLibrary as Catalog} from './user-library-store';
import type {Workspace} from './types';
export default function UserLibrary({workspace,onClose,onRun}:{workspace:Workspace;onClose:()=>void;onRun:(action:()=>Promise<Workspace>)=>Promise<boolean>}){
 const {locale,diagnostic}=useI18n(),l=(en:string,zh:string)=>locale==='zh-CN'?zh:en;
 const [base,setBase]=useState<Catalog|null>(null),[entries,setEntries]=useState<LibraryEntry[]>([]),[selected,setSelected]=useState<string[]>([]),[editor,setEditor]=useState<LibraryEntry|null>(null),[query,setQuery]=useState('');
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [nativeOpen,setNativeOpen]=useState(false);
 const [review,setReview]=useState<{target:'user'|'project';base:LibraryEntry[];incoming:LibraryEntry[];report:bridge.LibraryMergeReport;choices:bridge.LibraryMergeChoice[]}|null>(null);
 const dirty=base&&JSON.stringify(entries)!==JSON.stringify(base.entries),working=busy||!base;
 const perform=async(action:()=>Promise<void>)=>{setBusy(true);setError('');setNotice('');try{await action();}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}};
 const reload=()=>perform(async()=>{const value=await bridge.readUserLibrary();setBase(value);setEntries(value.entries);setEditor(null);setReview(null);setSelected([]);});
 useEffect(()=>{void reload();},[]);
 const stage=async(target:'user'|'project',incoming:LibraryEntry[])=>{const current=target==='user'?entries:workspace.spectral_library??[];const report=await bridge.previewLibraryMerge(current,incoming);setReview({target,base:current,incoming,report,choices:[]});setEditor(null);};
 const choice=async(id:string,action:bridge.LibraryMergeChoice['action'])=>{if(!review)return;const choices=[...review.choices.filter(c=>c.incoming_id!==id),{incoming_id:id,action,new_id:action==='keep_both'?`user-${crypto.randomUUID()}`:undefined}];const report=await bridge.previewLibraryMerge(review.base,review.incoming,choices);setReview({...review,choices,report});};
 const accept=()=>perform(async()=>{if(!review||review.report.unresolved)return;if(review.target==='user'){setEntries(review.report.entries);setReview(null);setNotice(l('Import staged. Apply user library to persist it.','导入已暂存，请应用用户库以保存。'));}else{let failure:unknown;const ok=await onRun(()=>bridge.applyProjectLibraryCatalog(review.base,review.report.entries).catch(e=>{failure=e;throw e;}));if(!ok)throw failure??Error('Project import failed; review retained');setReview(null);setNotice(l('Selected references copied into the project. Specimen snapshots require explicit replacement.','所选参考已复制到项目；标本快照仍需明确替换。'));}});
 const selectedEntries=entries.filter(e=>selected.includes(e.id));
 if(nativeOpen)return <NativeUserLibrary workspace={workspace} onClose={()=>{setNativeOpen(false);void reload();}}/>;
 return <div className="modal-backdrop"><section className="modal user-library-dialog" role="dialog" aria-modal="true" aria-labelledby="user-library-title" aria-busy={busy}>
  <header className="modal-heading"><h2 id="user-library-title">{l('User reference library','用户参考库')}</h2></header>
  <p>{l('A personal catalog shared across projects on this device. Changes remain staged until Apply. Project entries and specimen snapshots have separate lifecycles.','当前设备上跨项目使用的个人参考库。应用前的修改仅暂存；项目参考及标本快照拥有独立生命周期。')}</p>
  <div className="library-toolbar">
   <button className="button" disabled={working||!!dirty||!!editor||!!review} onClick={()=>setNativeOpen(true)}>{l('Saved native references','已保存原生参考')}</button>
   <button className="button" disabled={working||!!review||!!editor} onClick={()=>void perform(async()=>{const incoming=await bridge.readLibraryTransfer();if(incoming)await stage('user',incoming);})}>{l('Review file import','预览文件导入')}</button>
   <button className="button" disabled={working||!!review||!!editor||!workspace.spectral_library?.length} onClick={()=>void perform(()=>stage('user',workspace.spectral_library??[]))}>{l('Review project references','预览项目参考')}</button>
   <button className="button" disabled={working||!!review||!selectedEntries.length||!!dirty||!!editor} onClick={()=>void perform(()=>stage('project',selectedEntries))}>{l('Copy selected into project','将所选复制到项目')}</button>
   <button className="button" disabled={working||!selectedEntries.length} onClick={()=>void perform(()=>bridge.exportLibraryTransfer(selectedEntries))}>{l('Export selected draft entries','导出所选草稿条目')}</button>
   <button className="button" disabled={busy} onClick={()=>void reload()}>{dirty||editor||review?l('Reload and discard draft','重新加载并放弃草稿'):l('Reload user library','重新加载用户库')}</button>
  </div>
  <p className="muted small">{l('Capture references in the project Reference library, then review them here. Browser catalogs are local to this browser profile and site address; export a backup before clearing site data.','先在项目参考库捕获参考，再在此预览。浏览器库属于当前浏览器配置和站点地址；清除站点数据前请导出备份。')}</p>
  {base&&<p>{l('Saved generation','已保存版本')}: {base.generation} · {l('Draft entries','草稿条目')}: {entries.length} · {dirty?l('Unapplied changes','存在未应用修改'):l('Saved','已保存')}</p>}
  <div className="user-library-columns"><section>
   <input aria-label={l('Search user references','搜索用户参考')} placeholder={l('Search user references','搜索用户参考')} value={query} onChange={e=>setQuery(e.target.value)}/>
   {entries.filter(e=>[e.title,...e.spectra.map(s=>s.source.name)].join(' ').toLowerCase().includes(query.toLowerCase())).map(e=><div className="library-entry" key={e.id}>
    <input type="checkbox" disabled={working||!!review} aria-label={`${l('Select user entry','选择用户条目')} ${e.title}`} checked={selected.includes(e.id)} onChange={event=>setSelected(old=>event.target.checked?[...old,e.id]:old.filter(id=>id!==e.id))}/>
    <button className="library-entry-button" disabled={working||!!review||!!editor} onClick={()=>setEditor(structuredClone(e))}><strong>{e.title}</strong><span>{e.spectra.map(s=>s.source.name).join(', ')} · {l('Revision','修订')} {e.revision}</span><span>{(workspace.spectral_library??[]).some(p=>p.id===e.id)?l('Also present in project','项目也含此 ID'):l('User catalog only','仅用户库')}</span></button>
   </div>)}
   {!entries.length&&base&&<p>{l('No user references yet. Import a file or review project references.','用户库尚无参考。请导入文件或预览项目参考。')}</p>}
  </section><section>
  {editor&&!review&&<fieldset disabled={working} className="user-library-editor"><legend>{l('Edit staged entry','编辑暂存条目')}</legend>
   <label>{l('Title','名称')}<input aria-label="User entry title" value={editor.title} onChange={e=>setEditor({...editor,title:e.target.value})}/></label>
   <label>{l('Material','材料')}<select aria-label="User entry material" value={editor.material} onChange={e=>setEditor({...editor,material:e.target.value as LibraryEntry['material']})}>{(['cells','beads','unknown']as const).map(v=><option key={v} value={v}>{l(v,{cells:'细胞',beads:'微球',unknown:'未知'}[v])}</option>)}</select></label>
   <label>{l('Notes','备注')}<textarea aria-label="User entry notes" value={editor.note??''} onChange={e=>setEditor({...editor,note:e.target.value})}/></label>
   <>{editor.background&&<BackgroundQcPolicy name={editor.title} detectors={editor.detectors} legacy={!!editor.background_use_qc_gain} families={editor.background_qc_families} onChange={(legacy,families)=>setEditor({...editor,background_use_qc_gain:legacy,background_qc_families:families})}/>}</><LibraryProfile detectors={editor.detectors} spectra={editor.spectra} background={editor.background}/>
   {editor.spectra.map((s,i)=><div className="library-vector-fields" key={i}>{editor.detectors.map((d,j)=><label key={d}>{s.source.name} / {d}<NumberField type="number" aria-label={`User spectrum ${s.source.name} ${d}`} value={Number.isFinite(s.values[j])?s.values[j]:''} step="any" onChange={e=>setEditor({...editor,spectra:editor.spectra.map((v,k)=>k===i?{...v,values:v.values.map((x,c)=>c===j?e.target.value===''?NaN:Number(e.target.value):x)}:v)})}/></label>)}</div>)}
   <div className="library-toolbar"><button className="button" onClick={()=>void perform(async()=>{const changed={...editor,revision:(entries.find(e=>e.id===editor.id)?.revision??0)+1};const report=await bridge.previewLibraryMerge([],entries.map(e=>e.id===changed.id?changed:e));setEntries(report.entries);setEditor(null);})}>{l('Stage entry changes','暂存条目修改')}</button><button className="button" onClick={()=>{setEntries(entries.filter(e=>e.id!==editor.id));setEditor(null);}}>{l('Stage deletion','暂存删除')}</button><button className="button" onClick={()=>setEditor(null)}>{l('Discard entry edits','放弃条目编辑')}</button></div>
  </fieldset>}
  {review&&<section className="user-library-review"><h3>{review.target==='user'?l('Import into user draft','导入用户库草稿'):l('Import into current project','导入当前项目')}</h3><p>{l('Same dye is advisory only. Different IDs remain distinct; integer revision never silently wins a conflict.','同染料仅作提示。不同 ID 保持独立；整数修订号不会自动决定冲突。')}</p>
   {review.report.review.map(r=><article key={r.incoming.id}><label><input type="checkbox" disabled={working||r.status==='exact_duplicate'} aria-label={`${l('Include incoming','包含来件')} ${r.incoming.title}`} checked={r.action!=='skip'} onChange={e=>{const include=e.target.checked;void perform(async()=>{if(!include){await choice(r.incoming.id,'skip');return;}const choices=review.choices.filter(c=>c.incoming_id!==r.incoming.id);const report=await bridge.previewLibraryMerge(review.base,review.incoming,choices);setReview({...review,choices,report});});}}/>{l('Include this reference','包含此参考')}</label><h4>{r.incoming.title} · {l(r.status,{new:'新条目',id_conflict:'ID 冲突',exact_duplicate:'完全重复'}[r.status])}</h4><div className="user-library-comparison">{[r.existing,r.incoming].map((entry,i)=>entry&&<div key={i}><strong>{i===0?l('Existing','现有'):l('Incoming','来件')}</strong><p>{entry.title} · {entry.id} · {entry.material} · {entry.acquired_at??l('Acquisition unknown','采集时间未知')}</p><p>{entry.calibration?.instrument_type??l('Instrument unknown','仪器未知')} · {entry.note}</p><>{entry.background&&<BackgroundQcSummary name={entry.title} legacy={!!entry.background_use_qc_gain} families={entry.background_qc_families}/>}</><LibraryProfile detectors={entry.detectors} spectra={entry.spectra} background={entry.background}/></div>)}</div>
    {r.same_dye_candidates.length>0&&<p>{l('Same-dye candidates; identity unproven','同染料候选，身份尚未证实')}: {r.same_dye_candidates.join(', ')}</p>}
    {r.status==='id_conflict'&&<select disabled={working} aria-label={`Resolve ${r.incoming.id}`} value={r.action==='unresolved'?'':r.action} onChange={e=>void perform(()=>choice(r.incoming.id,e.target.value as bridge.LibraryMergeChoice['action']))}><option value="" disabled>{l('Choose resolution','选择处理方式')}</option><option value="replace">{l('Replace; retain local ID','替换并保留本地 ID')}</option><option value="skip">{l('Skip incoming','跳过来件')}</option><option value="keep_both">{l('Keep both with new ID','新建 ID 并保留两者')}</option></select>}
   </article>)}
   <div className="library-toolbar"><button className="button primary" disabled={working||review.report.unresolved>0} onClick={()=>void accept()}>{review.target==='user'?l('Stage reviewed import','暂存已复核导入'):l('Apply reviewed project import','应用已复核项目导入')}</button><button className="button" disabled={working} onClick={()=>setReview(null)}>{l('Cancel import review','取消导入预览')}</button></div>
  </section>}
  </section></div>
  {error&&<p role="alert" className="inline-error">{diagnostic(error)}</p>}{notice&&<p role="status">{notice}</p>}
  <footer className="modal-footer"><button className="button" disabled={busy} onClick={onClose}>{dirty||editor||review?l('Discard draft and close','放弃草稿并关闭'):l('Close','关闭')}</button><button className="button primary" disabled={working||!dirty||!!editor||!!review} onClick={()=>void perform(async()=>{if(!base)return;const saved=await bridge.commitUserLibrary(base.generation,entries);setBase(saved);setEntries(saved.entries);setNotice(l('User library saved. Existing project and specimen snapshots are unchanged.','用户库已保存，已有项目及标本快照保持原状。'));})}>{l('Apply user library','应用用户库')}</button></footer>
 </section></div>;
}
