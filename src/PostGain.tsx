import { confirmFcsExchange } from "./event-export";
import { useDisplayChannels } from "./AliasContext";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FileDown, RotateCcw, X } from "lucide-react";
import { useI18n } from "./i18n";
import { formatNumber } from "./display-number";
import { PeakAlignment, type PeakPair } from "./PeakAlignment";
import NumberField from "./NumberField";
import { exportEvents, exportPostGain, exportEditableMatrixEvents, previewPostGain } from "./bridge";
import { editableFcsPlan, editableFcsTitle, editableFcsHint, editableFcsErrors } from "./editable-fcs";
import type { GainPreview, GainRequest } from "./post-gain";
import type { Sample } from "./types";
import { channelTitle } from "./PlotAxes";
import { gainControl, gainText } from "./gain-indicator";
import { GainHistogram, type Trial } from "./GainHistogram";
import { analysisOptions } from "./analysis-options";
import type { PlotFormat } from "./plot-format";
import "./styles/PostGain.css";

export default function PostGain({ sample, bounds, onClose, apply, format }: {
  format: PlotFormat;
  bounds?: (number|null)[];
  sample: Sample; onClose: () => void; apply:(values:number[])=>Promise<void>;
}) {
  const initialGains=sample.post_gain;
  const control = gainControl(sample);
  const { locale, diagnostic } = useI18n();
  const captions = useDisplayChannels(sample);
  const zh = locale === "zh-CN";
  const dialog = useRef<HTMLDialogElement>(null);
  const plot = sample.plots.find(p=>p.id===sample.active_plot_id);
  const gate = sample.gates.find(g=>g.id===(plot?.selected_gate_id ?? plot?.population_gate_id));
  const [channel, setChannel] = useState(plot?.settings.x ?? 0);
  const [factors,setFactors] = useState(()=>sample.channels.map((_,i)=>String(initialGains?.[i]??1)));
  const [gated,setGated] = useState(false);
  const [full,setFull] = useState(false);
  const domain=useMemo(()=>{
    if(!plot||plot.kind==="spectrum")return;
    const axis=channel===plot.settings.x?"x":plot.kind!=="histogram"&&channel===plot.settings.y?"y":null;
    if(!axis)return;
    const limits=plot.axis_ranges?.[axis]??(axis==="x"?bounds?.slice(0,2):bounds?.slice(2,4));
    const [lo,hi]=limits??[];
    return lo!=null&&hi!=null&&Number.isFinite(hi-lo)&&hi>lo?[lo,hi] as [number,number]:undefined;
  },[channel,plot,bounds]);
  const [include,setInclude] = useState(true);
  const [editableConsent,allowOriginals] = useState("");
  const [exporting,setExporting] = useState(false);
  const [pointer,mark] = useState<PeakPair>();
  const [trial, setTrial] = useState<Trial>();
  const released = useRef<GainPreview | undefined>(undefined);
  const [loading,setLoading] = useState(false);
  const [error,setError] = useState("");
  const gains = useMemo(()=>factors.map(Number),[factors]);
  const dirty = gains.some((v,i)=>v!==(initialGains?.[i]??1));
  const changed = gains.some(g=>g!==1);
  const invalid = gains.some(g=>!Number.isFinite(g)||g<=0);
  const exportGain = include && changed && !invalid;
  const request = useMemo(()=>({sample_id:sample.id,channel,gains,gate_id:gated && gate ? gate.id : null}),[sample.id,channel,gains,gated,gate]);
  const input = useMemo<GainRequest>(() => full || !domain ? request : {...request,domain}, [request,full,domain]);
  const [result, setResult] = useState<{input: typeof input; data: GainPreview}>();
  const preview = result?.input === input ? result.data : undefined;
  const title = zh ? "后增益" : "Post gain";
  const count = gated ? (gate?.count ?? 0) : sample.events;
  const plan = editableFcsPlan(
    [{s:sample, g:gains, scope:{id:request.gate_id, count}}],
    {format:"fcs31", raw:false, aliases:false, post:exportGain, gate:request.gate_id??""},
  );
  const editable = !!plan.key && editableConsent === plan.key;
  useEffect(()=>{allowOriginals("")},[plan.key,channel,sample]);
  const setFactor=(factor:string)=>setFactors(values=>values.map((v,i)=>i===channel?factor:v));
  function message(cause: unknown) {
    const raw = cause instanceof Error ? cause.message : String(cause);
    const labels: Record<string,string> = {
      ...editableFcsErrors,
      "Post gain is unavailable for compensation controls": "补偿对照样本不能设置后增益。",
      "Post gain exceeds the event precision range": "增益超出事件数值范围，请调整倍数。",
      "Post gain requires linear acquisition values": "此通道记录了非线性采集值，不能直接调整后增益。",
      "Post gain population changed": "选定群体已改变，请重新打开后增益。",
      "Post gain sample or channels changed": "当前样本或通道已改变，请重新打开后增益。",
    };
    return zh && labels[raw] ? labels[raw] : diagnostic(raw);
  }
  useEffect(()=>{
    const node=dialog.current!;
    node.showModal();
    return ()=>node.close();
  },[]);
  useLayoutEffect(()=>{
    setError("");
    const frame = released.current;
    released.current = undefined;
    // Reuse a completed drag only for an exact, fixed-range release.
    // With automatic bounds the final preview needs a new extent.
    if (frame && input.domain && frame.gain === gains[channel] && frame.channel === channel &&
        frame.domain.every((v,i) => v === input.domain?.[i])) {
      setResult({input,data:frame});
      setLoading(false);
      return;
    }
    setResult(undefined);
    if(invalid || control){setLoading(false);return;}
    let disposed=false;
    setLoading(true);
    const timer=setTimeout(()=>{
      previewPostGain(input).then(data=>{if(!disposed)setResult({input,data})})
        .catch(e=>{if(!disposed)setError(message(e))})
        .finally(()=>{if(!disposed)setLoading(false)});
    },100);
    return ()=>{disposed=true;clearTimeout(timer)};
  },[input,invalid,control]);
  const save=async(format:"csv"|"fcs")=>{
    if(format==="fcs" && !await confirmFcsExchange(zh))return;
    setExporting(true); setError("");
    try {
      const attach = editable && format==="fcs";
      if(exportGain) await exportPostGain(request,format,attach);
      else if(attach) await exportEditableMatrixEvents(sample.id,request.gate_id,count);
      else await exportEvents(format,gated);
    }catch(e){setError(message(e));}
    finally{setExporting(false);allowOriginals("")}
  };
  const commit=async()=>{
    setExporting(true); setError("");
    try { await apply(gains); } catch(e) {setError(message(e));} finally {setExporting(false);}
  };
  const rows = [
    ["mean", zh?"均值":"Mean"],["median", zh?"中位数":"Median"],
    ["sd", zh?"标准差":"SD"],["min",zh?"最小值":"Min"],["max",zh?"最大值":"Max"]
  ] as const;
  const shown = trial?.data ?? preview;
  const star = shown && shown.gain !== 1 ? "*" : "";
  const locked = exporting || !!trial;
  const otherChannels = gains.some((v,i)=>i!==channel && v!==1);
  const problem = invalid ? (zh?"请输入大于零的有限数值。":"Enter a finite value greater than zero.") : error;
  const digits = analysisOptions().decimals;
  if (control) return (
    <dialog className="pg-window pg-control" ref={dialog} aria-label={title}
      onCancel={e=>{e.preventDefault();onClose()}}>
      <header><strong>{title}</strong><span title={sample.name}>{sample.name}</span>
        <button aria-label={zh?"关闭":"Close"} onClick={onClose}><X size={14}/></button>
      </header>
      <p role="alert">{zh ? "补偿对照样本不能设置后增益。" : "Post gain is unavailable for compensation controls."}</p>
    </dialog>
  );
  return (
    <dialog className="pg-window" ref={dialog} aria-label={title} onCancel={e=>{e.preventDefault(); if(!locked)onClose()}}>
      <header><strong>{title}</strong><span title={sample.name}>{sample.name}</span>
        <button aria-label={zh?"关闭":"Close"} disabled={locked} onClick={onClose}><X size={14}/></button>
      </header>
      <section className="pg-controls">
        <label>{zh?"通道":"Channel"}<select value={channel} disabled={locked||invalid} onChange={e=>setChannel(Number(e.target.value))}>
          {captions.map((ch,i)=><option key={i} value={i} disabled={!!sample.unavailable_channels?.[i]}>{channelTitle(ch,gains[i]!==1?gains[i]:undefined)}</option>)}
        </select></label>
        <label>{zh?"倍数":"Factor"}<NumberField value={trial?.data ? String(trial.data.gain) : factors[channel]} disabled={locked} aria-invalid={invalid} peer="1" precision={4}
          type="number" step="any" min={0} onChange={e=>setFactor(e.target.value)}/></label>
        <button disabled={locked||gains[channel]===1} onClick={()=>setFactor("1")}><RotateCcw size={12}/>{zh?"清除此项":"Clear"}</button>
        <button disabled={locked||!changed} onClick={()=>setFactors(sample.channels.map(()=>"1"))}>{zh?"全部清除":"Clear all"}</button>
      </section>
      <div className="pg-scope">
        {gate && <label title={gate.name}><input type="checkbox" checked={gated} disabled={locked||gate.available===false} onChange={e=>setGated(e.target.checked)}/><b>{zh?"仅此群体":"Only"} {gate.name}</b></label>}
        {domain&&<label title={zh?"仅切换直方图显示范围，统计使用全部所选事件":"Only affects the preview. Statistics use all selected events."}>
          <input type="checkbox" className="pg-full" checked={full} disabled={locked} onChange={e=>setFull(e.target.checked)}/>
          {zh?"完整范围":"Full range"}</label>}
        {otherChannels && !trial ? <div className="pg-summary">{gains.map((g,i)=>g!==1&&i!==channel&&
          <button key={i} disabled={locked||invalid} onClick={()=>setChannel(i)}
            title={channelTitle(captions[i],g)}>{sample.channels[i].name}* ×{gainText(g)}</button>)}</div> :
          <span role="status">{trial?.error ? (zh?"预览不可用 · Esc 取消":"Unavailable · Esc")
            : trial ? (zh?"预览 · Esc 取消":"Preview · Esc")
            : (zh?"拖峰或输入倍数":"Drag peak or enter factor")}</span>}
      </div>
      <div className="pg-preview" aria-busy={loading}>
        {preview && shown ?
        <GainHistogram source={preview} request={request} pointer={pointer} mark={mark} trial={trial} onTrial={setTrial} format={format} zh={zh}
          name={sample.channels[channel].name} disabled={exporting||loading} apply={v=>{
            released.current = trial?.data;
            setFactor(String(v));
          }}/> : <div className="pg-empty" role={problem ? "alert" : "status"}>
            {problem || (loading ? (zh?"正在计算全部事件…":"Computing all events…") : title)}
          </div>}
        <div className="pg-values"><table><thead><tr><th>{zh?"值":"Data"}</th><th>{zh?"有效事件":"Finite"}</th>{rows.map(([key,label])=><th key={key}>{label}</th>)}</tr></thead>
          <tbody>{(["before","after"] as const).map(key=><tr key={key}>
            <th>{key==="before"?(zh?"增益前":"Before gain"):title+star}</th>
            <td>{shown ? formatNumber(shown[key].valid_count,0)+" / "+formatNumber(shown[key].count,0) : "—"}</td>
            {rows.map(([field])=><td key={field} title={String(shown?.[key][field] ?? "—")}>
              {formatNumber(shown?.[key][field],field==="mean"||field==="median" ? digits : 2)}
              {key==="after" && shown?.[key][field]!=null ? star : ""}
            </td>)}
          </tr>)}</tbody></table></div>
      </div>
      <PeakAlignment key={JSON.stringify([channel,gated,full,factors[channel]])} gain={gains[channel]}
        drag={pointer} disabled={locked||loading||!preview?.after.valid_count||invalid} setFactor={setFactor} zh={zh}/>
      {problem && preview && <div role="alert">{problem}</div>}
      {sample.editable_fcs_available ? (
        <div className="pg-editable" title={editableFcsTitle(zh)}>
          <label>
            <input type="checkbox" checked={editable}
              disabled={!plan.key || !preview || loading || locked || invalid}
              aria-describedby="pg-editable-hint"
              onChange={e=>allowOriginals(e.target.checked?plan.key:"")}/>
            {zh?"可编辑 FCS 3.1":"Editable FCS 3.1"}
          </label>
          <span id="pg-editable-hint" title={editableFcsHint(plan.reason,zh)}>
            {plan.key ? (zh?"附带导出事件的原始值和调整参数，可在 CytoGlint 重调。":"Includes raw values and settings for exported events.") : editableFcsHint(plan.reason,zh)}
          </span>
        </div>
      ) : <p>{zh?"FCS 保存最终值。请保存项目以便重调。":"FCS stores final values. Save a project to edit gains later."}</p>}
      <footer>
        <label><input type="checkbox" disabled={locked||!changed||invalid} checked={exportGain} onChange={e=>setInclude(e.target.checked)}/>{zh?"导出包含后增益":"Include post gain"}</label>
        {(["csv","fcs"] as const).map(format=><button key={format} disabled={!preview || loading || locked || invalid} onClick={()=>void save(format)}>
          <FileDown size={13}/>{zh?"导出":"Export"} {format.toUpperCase()}</button>)}
        <button className="pg-apply" disabled={!dirty||!preview||loading||locked||invalid}
          onClick={()=>void commit()}>{zh?"应用到样本":"Apply to sample"}</button>
      </footer>
    </dialog>
  );
}
