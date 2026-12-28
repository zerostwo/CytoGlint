import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Activity, Download, Pause, Play, Save, X } from "lucide-react";
import { type QcEntry, saveQcHistory, QC_MAX_ROWS, QC_TEXT_LIMIT } from "./qc-history";
import { batchQcCsv, qcBatchRow, type QcBatchResult } from "./qc-batch";
import { previewQcSample } from "./bridge";
import { useI18n } from "./i18n";
import { formatEventShare, formatNumber } from "./display-number";
import type { Sample } from "./types";
import type { Snapshot } from "./ncf-data";
import { checkPlateWell, plateTargets, type PlateTarget } from "./ncf-qc";
import QcWellPicker from "./QcWellPicker";
import "./styles/QcBatch.css";

type Props = {
  samples: Sample[];
  plate?: Snapshot;
  historySize: number;
  save: (entries: QcEntry[]) => void;
  close: () => void;
};

export default function QcBatch(props:Props) {
  const { locale } = useI18n();
  const { plate }=props;
  const targets=useMemo(()=>plate?plateTargets(plate):[],[plate]);
  const [chosen,choose]=useState<PlateTarget[]>();
  const [picking,pick]=useState(!!plate);
  if (picking && plate) return <QcWellPicker targets={targets} active={plate.library?.sd}
    zh={locale==="zh-CN"} initial={chosen} close={props.close} start={list=>{choose(list);pick(false)}}/>;
  return <QcBatchRun {...props} samples={chosen??props.samples} back={plate?()=>pick(true):undefined}/>;
}

function QcBatchRun({ samples, historySize, save, close, back }: Omit<Props,"samples"> & {
  samples:(Sample|PlateTarget)[]; back?:()=>void
}) {
  const { locale, diagnostic } = useI18n();
  const zh = locale === "zh-CN";
  const l = (en:string,cn:string) => zh ? cn : en;
  const el = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<QcBatchResult[]>([]);
  const [paused, setPaused] = useState(false);
  const [excluded, setExcluded] = useState(new Set<string>());
  const [operator, setOperator] = useState("");
  const [batch, setBatch] = useState("");
  const [error, setError] = useState("");
  const [interruption,interrupt] = useState("");
  const plateRead = useRef<{source:PlateTarget; controller:AbortController; result:ReturnType<typeof checkPlateWell>} | undefined>(undefined);
  const next = samples[rows.length];
  const running = !!next && !paused;
  const selected = rows.flatMap(({entry}) => entry && !excluded.has(entry.sampleId) ? [entry] : []);
  const skipped = rows.filter(r => r.error).length;
  const full = historySize + selected.length > QC_MAX_ROWS;
  const multiPlate=useMemo(()=>new Set(samples.map(t=>t.location?.plate)).size>1,[samples]);
  const n = (x:number) => formatNumber(x,0);
  useLayoutEffect(()=>{
    const dialog = el.current!;
    dialog.showModal();
    return () => dialog.close();
  },[]);
  // Keep one remote check in flight. A paused plate retains its pending
  // promise, so pressing Resume cannot allocate another server process.
  useEffect(()=>()=>{plateRead.current?.controller.abort();plateRead.current=undefined},[]);
  useEffect(()=>{
    if (!next || paused) return;
    let current = true;
    const timer = setTimeout(async()=>{
      if ("wellSource" in next) {
        if (plateRead.current?.source!==next) {
          const controller=new AbortController();
          plateRead.current={source:next, controller, result:checkPlateWell(next,controller.signal,zh)};
        }
        const result=await plateRead.current.result;
        if (!current) return;
        plateRead.current=undefined;
        if (result.retry && result.error) {
          interrupt(result.error);
          setPaused(true);
        } else setRows(done=>[...done,result]);
      } else {
        const result = await qcBatchRow(next,previewQcSample);
        if (current) setRows(done=>[...done,result]);
      }
    },0);
    return ()=>{current=false;clearTimeout(timer)};
  },[next,paused,zh]);
  function record(download=false) {
    if (running || !selected.length || (!download&&full)) return;
    try {
      const output = selected.map(e=>({...e,operator:operator.trim(),batch:batch.trim()}));
      if(download) {
        exportFile(JSON.stringify(saveQcHistory(output)), "application/json", "SmartQC-history.json");
        setError("");
      } else save(output);
    } catch {
      setError(l("Report limit reached. Export CSV or select fewer samples.","已达到报告容量上限，请导出 CSV 或减少选中样本。"));
    }
  }
  function exportFile(text:string,type:string,name:string) {
    const url=URL.createObjectURL(new Blob([text],{type:type+";charset=utf-8"}));
    const a=document.createElement("a");
    a.href=url;
    a.download=name;
    a.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  return createPortal(
    <dialog className="ff-preferences qc-batch" ref={el} aria-labelledby="qc-batch-title"
      onKeyDown={event=>event.stopPropagation()} onCancel={event=>{event.preventDefault();close()}}>
      <header><Activity size={15}/><strong id="qc-batch-title">{l("Batch QC","批量质控")}</strong>
        <span>{l("Original events · Acquisition stability","原始事件 · 采集稳定性")}</span>
        <button aria-label={l("Close","关闭")} onClick={close}><X size={15}/></button></header>
      <section className="qcb-top">
        <strong role="status">{running?l("Checking","检查中"):next?l("Paused","已暂停"):l("Finished","已完成")} {rows.length}/{samples.length}</strong>
        <progress max={samples.length} value={rows.length} aria-label={l("Progress","进度")}/>
        {!!skipped&&<span>{l("Skipped","跳过")} {skipped}</span>}
        {next && <button className="button compact" aria-label={interruption?l("Retry","重试"):paused?l("Resume","继续"):l("Pause","暂停")} onClick={()=>{interrupt("");setPaused(!paused)}}>
          {paused?<Play size={13}/>:<Pause size={13}/>}{interruption?l("Retry","重试"):paused?l("Resume","继续"):l("Pause","暂停")}</button>}
        {interruption&&<><span role="alert">{next?.location?.well} · {interruption}</span>
          <button className="button compact qcb-skip" onClick={()=>{
            setRows(done=>[...done,{error:interruption}]);interrupt("");setPaused(false)
          }}>{l("Skip","跳过")}</button></>}
      </section>
      <section className="qcb-scroll">
        <table aria-busy={running}>
          <thead><tr><th><input type="checkbox" aria-label={l("Select all results","选择全部结果")} disabled={running||rows.length===skipped}
            ref={node=>{if(node) node.indeterminate=excluded.size>0 && selected.length>0;}}
            checked={!!selected.length&&!excluded.size} onChange={e=>{
              setError("");setExcluded(e.target.checked?new Set():new Set(rows.flatMap(r=>r.entry?[r.entry.sampleId]:[])));
            }}/></th>
            <th>{l("Sample","样本")}</th><th>{l("Events","事件数")}</th>
            <th>{l("Good","良好")}</th><th>{l("Flagged","标记")}</th><th>%</th>
            <th>{l("Window","每窗")}</th><th>{l("Rate check","速率检查")}</th></tr></thead>
          <tbody>{samples.map((sample,i)=>{
            const r=rows[i], e=r?.entry;
            const label=("wellSource" in sample
              ? [multiPlate&&sample.location.plate,sample.location.well,sample.tube.group,sample.name,"SD "+sample.id]
              : [sample.location?.plate,sample.location?.well,sample.name]).filter(Boolean).join(" · ");
            return <tr key={sample.id} data-sample={sample.id} data-state={e?"ready":r?"skipped":running&&sample===next?"running":"pending"}>
              <td>{e&&<input type="checkbox" checked={!excluded.has(e.sampleId)} aria-label={label} disabled={running}
                onChange={()=>{setError("");const updated=new Set(excluded);if(updated.has(e.sampleId))updated.delete(e.sampleId);else updated.add(e.sampleId);setExcluded(updated)}}/>}</td>
              <th scope="row" title={label+" · "+sample.id}>{label}</th><td>{n(sample.events)}</td>
              {e?<><td>{n(e.good)}</td><td>{n(e.flagged)}</td>
                <td className="qcb-pct" style={{backgroundSize:(100*e.flagged/e.events)+"% 100%"}}>{formatEventShare(e.flagged,e.events)}</td>
                <td>{n(e.options.window)}</td>
                <td>{e.rateWindows===null?l("No time","无时间通道"):n(e.rateWindows)+" / "+n(e.windows)}</td></>:
                <td className="qcb-reason" colSpan={5}>{r?.error?diagnostic(r.error):running&&sample===next?l("Checking…","检查中…"):"—"}</td>}
            </tr>;
          })}</tbody>
        </table>
      </section>
      <section className="qcb-meta">
        <label>{l("Operator","操作员")}<input maxLength={QC_TEXT_LIMIT} value={operator} onChange={e=>setOperator(e.target.value)}/></label>
        <label>{l("Batch","批次")}<input maxLength={QC_TEXT_LIMIT} value={batch} onChange={e=>setBatch(e.target.value)}/></label>
        <span>{back?l("Export or add to the current well’s QC history","可导出或添加到当前孔的质控历史"):l("Default settings per sample · No gate changes","按管使用默认设置 · 不改动门")}</span>
      </section>
      {(full||error)&&<p role="alert">{full?l("QC history holds up to 1,000 reports.","质控历史最多容纳 1,000 条报告。"):error}</p>}
      <footer>
        <button disabled={running||!rows.length} title={l("All rows, including skips","含跳过和待检查的全部样本")} onClick={()=>exportFile(batchQcCsv(samples,rows,zh,diagnostic),"text/csv","SmartQC-batch.csv")}><Download size={13}/>{l("All rows CSV","全部 CSV")}</button>
        <button className="qcb-json" disabled={running||!selected.length} onClick={()=>record(true)}><Download size={13}/>{l("Selected JSON","所选 JSON")}</button>
        {back&&<button className="qcb-back" disabled={running} onClick={back}>{l("Choose wells","重新选孔")}</button>}
        <button onClick={close}>{l("Close","关闭")}</button>
        <button className="qcb-save" disabled={running||!selected.length||full} onClick={()=>record()}><Save size={13}/>{back?l("Add to current well","加入本孔报告"):l("Record selected","记录所选")} · {selected.length}</button>
      </footer>
    </dialog>,document.body);
}
