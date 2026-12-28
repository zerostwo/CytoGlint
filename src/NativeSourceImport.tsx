import {useEffect,useId,useState,useSyncExternalStore} from 'react';
import * as bridge from './bridge';
import {useI18n} from './i18n';
import {NativeLibraryInspector} from './NativeUserLibrary';
import type {NativeSourceTableRow} from './types';
import {NativeSourceImportController,nativeImportCanAdd,nativeImportRecordKey,nativeImportVisibleRecords,type NativeImportStatus,type NativeSourceImportAdapter} from './native-source-import';
import './styles/NativeSourceImport.css';
import {nativeImportDiagnostic} from './native-source-import-labels';

export interface NativeSourceImportProps extends Omit<NativeSourceImportAdapter,'loadCatalog'|'createId'> {
  existingRows:NativeSourceTableRow[];
  existingDyes?:string[];
  loadCatalog?:NativeSourceImportAdapter['loadCatalog'];
}
export function NativeImportStatusLabel({status}:{status:NativeImportStatus|undefined}){
  const {locale}=useI18n();
  const labels:Record<NativeImportStatus,[string,string]>={pass:['Compatible','兼容'],incompatible:['Incompatible','不兼容'],unavailable:['Unavailable','不可用'],filtered_out:['Filtered out','已筛除'],confirmation_required:['Gain confirmation required','需要确认增益差异'],not_requested:['Not requested','未请求']};
  return <>{status?labels[status]?.[locale==='zh-CN'?1:0]??status:locale==='zh-CN'?'等待检查':'Awaiting check'}</>;
}

/** Mount once per outer editor opening; callbacks address that exact draft. */
export default function NativeSourceImport(props:NativeSourceImportProps){
  const {locale,diagnostic}=useI18n(),l=(en:string,zh:string)=>locale==='zh-CN'?zh:en;
  const [controller]=useState(()=>new NativeSourceImportController({...props,loadCatalog:props.loadCatalog??bridge.readUserLibrary}));
  const state=useSyncExternalStore(controller.subscribe,controller.getSnapshot,controller.getSnapshot);
  const [tab,setTab]=useState<'single'|'unstained'>('single'),[existingOnly,setExistingOnly]=useState(false),[showUnavailable,setShowUnavailable]=useState(false);
  const id=useId();
  useEffect(()=>{void controller.load();return()=>controller.dispose();},[controller]);
  const existingDyes=props.existingDyes??props.existingRows.filter(row=>!row.is_unstained).map(row=>row.dye);
  const visible=nativeImportVisibleRecords(state,tab,existingDyes,existingOnly,showUnavailable);
  const busy=state.busy!==null,hasWarning=state.staged.some(row=>row.compatibility.outcome==='confirmation_required');
  const serials=[...new Set(state.catalog.flatMap(record=>{
    const context=record.import_instrument;if(context?.status!=='decoded')return[];
    const preferred=context.value.lite.status==='missing'||context.value.lite.status==='null'?context.value.full:context.value.lite;
    if(preferred.status!=='decoded'||preferred.value.serial_number.status!=='decoded')return[];
    return [preferred.value.serial_number.value];
  }))].sort();
  const switchTab=(next:'single'|'unstained')=>{setTab(next);};
  return <div className="modal-backdrop"><section className="modal native-source-import" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-busy={busy} onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();controller.cancel();}}}>
    <header className="modal-heading"><div><h2 id={`${id}-title`}>{l('Import from Library','从参考库导入')}</h2><p>{l('Add saved reference sources to this editor draft. Apply in the parent editor to update the sample.','向当前编辑器草稿添加已保存参考来源。在上级编辑器中应用后才会更新样本。')}</p></div></header>
    <div className="native-import-filters">
      <label>{l('Instrument serial number','仪器序列号')}<select disabled={state.busy==='loading'||state.busy==='committing'||state.busy==='confirming'} value={state.options.serial_number==null?'all':JSON.stringify(state.options.serial_number)} onChange={event=>void controller.setOptions({...state.options,serial_number:event.target.value==='all'?null:JSON.parse(event.target.value) as string})}><option value="all">{l('All','全部')}</option>{serials.map(serial=><option key={serial} value={JSON.stringify(serial)}>{serial||l('(empty)','（空）')}</option>)}</select></label>
      <label><input type="checkbox" disabled={state.busy==='loading'||state.busy==='committing'||state.busy==='confirming'} checked={!!state.options.exact_gains} onChange={event=>void controller.setOptions({...state.options,exact_gains:event.target.checked})}/>{l('Exact gains','相同增益')}</label>
      <label><input type="checkbox" checked={existingOnly} onChange={event=>setExistingOnly(event.target.checked)}/>{l('Only existing dyes','仅已有染料')}</label>
      <label><input type="checkbox" checked={showUnavailable} onChange={event=>setShowUnavailable(event.target.checked)}/>{l('Show unavailable references','显示不可用参考')}</label>
      <button type="button" className="button" disabled={busy} onClick={()=>void controller.load()}>{l('Reload library','重新加载参考库')}</button>
    </div>
    <div className="native-import-columns"><section aria-label={l('Library references','参考库条目')}>
      <div className="copied-source-tabs" role="tablist" aria-label={l('Reference type','参考类型')}>{(['single','unstained'] as const).map(kind=><button type="button" key={kind} role="tab" id={`${id}-${kind}-tab`} aria-controls={`${id}-catalog`} aria-selected={tab===kind} tabIndex={tab===kind?0:-1} onClick={()=>switchTab(kind)} onKeyDown={event=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(event.key)){event.preventDefault();const next=event.key==='Home'?'single':event.key==='End'?'unstained':tab==='single'?'unstained':'single';switchTab(next);document.getElementById(`${id}-${next}-tab`)?.focus();}}}>{kind==='single'?l('Single stained','单染色'):l('Unstained','未染色')} ({state.catalog.filter(row=>row.is_unstained===(kind==='unstained')).length})</button>)}</div>
      <div id={`${id}-catalog`} role="tabpanel" aria-labelledby={`${id}-${tab}-tab`} className="native-import-catalog">
        {state.busy==='loading'||state.busy==='checking'?<p role="status">{l('Checking library compatibility…','正在检查参考库兼容性…')}</p>:!visible.length?<p>{l('No references match these filters. Show unavailable references to inspect compatibility details.','没有符合筛选条件的参考。可显示不可用参考以查看兼容性详情。')}</p>:visible.map(record=>{
          const key=nativeImportRecordKey(record),compatibility=state.report?.records.find(row=>nativeImportRecordKey(row)===key)?.compatibility;
          const duplicate=record.is_unstained&&state.staged.some(row=>nativeImportRecordKey(row.record)===key);
          return <article key={key} className="native-import-candidate" data-native-import-candidate={record.id}>
            <label><input type="checkbox" checked={state.picked.includes(key)} disabled={busy||duplicate||!nativeImportCanAdd(compatibility?.outcome)} aria-label={`${l('Select library reference','选择参考库条目')} ${record.title}`} onChange={event=>controller.pick(key,event.target.checked)}/><strong>{record.source_name||record.title}</strong></label>
            <p>{record.dye} · {l('Revision','修订')} {record.revision} · <NativeImportStatusLabel status={compatibility?.outcome}/>{duplicate&&` · ${l('Already added in this dialog','本次对话框中已添加')}`}</p>
            <details><summary>{l('Compatibility details','兼容性详情')}</summary>{compatibility?.checks.map(check=><p key={check.code}><NativeImportStatusLabel status={check.status}/> · {nativeImportDiagnostic(diagnostic(check.detail),locale)}</p>)}</details>
            <NativeLibraryInspector entry={record}/>
          </article>;
        })}
      </div>
      <button type="button" className="button primary" disabled={busy||!state.picked.some(key=>visible.some(row=>nativeImportRecordKey(row)===key))} onClick={()=>controller.add(state.picked.filter(key=>visible.some(row=>nativeImportRecordKey(row)===key)))}>{l('Add selected','添加所选')}</button>
    </section><section className="native-import-staged" aria-label={l('Sources added in this dialog','本次添加的来源')}>
      <h3>{l('Sources added in this dialog','本次添加的来源')} ({state.staged.length})</h3>
      <p className="muted small">{l('Repeated single-stained references remain separate source instances. Existing sources stay in the parent draft.','重复添加的单染色参考保留为独立来源实例。已有来源保留在上级草稿中。')}</p>
      {!state.staged.length&&<p>{l('Select references in the library, then Add selected.','先选择参考库条目，再点击添加所选。')}</p>}
      {state.staged.map((row,index)=><article key={row.instance_id} data-native-import-instance={row.instance_id}><h4>{index+1}. {row.record.source_name||row.record.title}</h4><p>{row.record.dye} · {row.record.is_unstained?l('Unstained','未染色'):l('Single stained','单染色')} · <NativeImportStatusLabel status={row.compatibility.outcome}/></p><button type="button" className="button" disabled={busy} aria-label={`${l('Remove added source','移除已添加来源')} ${index+1}`} onClick={()=>controller.remove(row.instance_id)}>{l('Remove','移除')}</button></article>)}
      {hasWarning&&<div className="alert warning"><p>{l('The original reference gains differ substantially from the target. Review the gain warnings before continuing.','原始参考增益与目标存在较大差异，请在继续前检查增益警告。')}</p>{state.staged.filter(row=>row.compatibility.outcome==='confirmation_required').map(row=><p key={row.instance_id}>{row.record.source_name}: {row.compatibility.checks.filter(check=>check.status==='confirmation_required').map(check=>nativeImportDiagnostic(diagnostic(check.detail),locale)).join(' ')}</p>)}<label><input type="checkbox" checked={state.warningAccepted} disabled={busy} onChange={event=>controller.acceptWarning(event.target.checked)}/>{l('Continue with these gain differences','确认继续使用这些增益差异')}</label></div>}
    </section></div>
    {state.error&&<p role="alert" className="inline-error">{nativeImportDiagnostic(diagnostic(state.error),locale)}</p>}
    <footer className="modal-footer"><span className="muted small">{state.generation===null?'':`${l('Library generation','参考库版本')}: ${state.generation}`}</span><button type="button" className="button" autoFocus disabled={state.busy==='committing'} onClick={()=>controller.cancel()}>{l('Cancel','取消')}</button><button type="button" className="button primary" disabled={busy||!state.staged.length||(hasWarning&&!state.warningAccepted)} onClick={()=>void controller.confirm()}>{state.busy==='confirming'||state.busy==='committing'?l('Checking…','正在检查…'):l('OK','确定')}</button></footer>
  </section></div>;
}
