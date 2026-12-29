import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowDownToLine, ArrowLeft, CircleStop, Clock, FileChartColumn, FileClock, Info, RotateCw, Server, Check } from "lucide-react";
import type { Progress } from "./sample-stream";
import { getLocale } from "./locale-store";
import { sampleLoad, type SampleBatch } from "./sample-load";
import { useStudioTheme } from "./studio-theme";
import { BrandMark } from "./WorkspaceSettings";
import { wells96 } from "./plate-view";
import "./styles/SampleTransfer.css";

export type Transfer = {
  name: string;
  well?: string;
  axes: string[];
  events: number;
  cancel: AbortController;
  server?: boolean;
  batch?: SampleBatch;
  state: Progress;
  notify?: (p: Progress) => void;
};

const stages = {
  preparing: [FileClock, "Preparing sample…", "正在读取样本…"],
  transferring: [ArrowDownToLine, "Receiving sample…", "正在接收并还原样本…"],
  "awaiting-end": [Clock, "Waiting for end of stream…", "等待数据流结束…"],
  parsing: [FileChartColumn, "Parsing and computing full statistics…", "正在解析并计算全量统计…"],
  computing: [Server, "Computing full statistics on the server…", "服务器正在计算全量统计…"],
  finishing: [FileChartColumn, "Finalizing experiment…", "正在完成实验校验…"],
  cancelling: [CircleStop, "Cancelling…", "正在取消…"],
} as const;

function transferSize(received: number, size: number) {
  const scale = size >= 1e6 ? 1e6 : size >= 1e3 ? 1e3 : 1;
  const unit = scale === 1e6 ? "MB" : scale === 1e3 ? "kB" : "B";
  const format = (bytes: number) => (bytes / scale).toFixed(scale === 1 ? 0 : 1);
  return `${format(received)} / ${format(size)} ${unit}`;
}

function OpeningTitle({name, title, children}: {name?:string; title:string; children?:ReactNode}) {
  return <div className="opening-title">
    <div>
      {name && <span>{title}</span>}
      <h1 dir="auto" title={name}>{name ?? title}</h1>
    </div>
    {children}
  </div>;
}

function BatchOverview({batch, zh}: {batch:SampleBatch; zh:boolean}) {
  const {prepared, layout} = batch;
  if (!layout) return null;
  const {wells, rows} = layout;
  const labels = zh ? {ready:"已准备", current:"处理中", queued:"排队中", empty:"空孔"}
    : {ready:"Prepared", current:"In progress", queued:"Queued", empty:"Empty"};
  const state = (i:number) => i < prepared ? "ready" : i === prepared ? "current" : "queued";
  if (wells) return <div className="opening-plate">
    <div className="opening-wells" aria-label={(zh ? "孔板 " : "Plate ") + layout.plate} role="group">
      <span/>
      {Array.from({length:12}, (_,i) => <span key={i}>{i+1}</span>)}
      {wells96.map((well, i) => {
        const index = wells.get(well);
        const status = index === undefined ? "empty" : state(index);
        const row = index === undefined ? undefined : rows[index];
        const title = [well, row && "SD "+row.id, row?.name, labels[status]].filter(Boolean).join(" · ");
        return <Fragment key={well}>
          {i%12===0 && <span>{well[0]}</span>}
          <i role="img" title={title} aria-label={title} data-well={well} data-state={status}/>
        </Fragment>;
      })}
    </div>
    <div className="opening-legend">
      {Object.entries(labels).map(([key, label]) => <span key={key}><i data-state={key}/>{label}</span>)}
    </div>
  </div>;
  const start = Math.max(0, Math.min(prepared-4, rows.length-9));
  return <table className="opening-queue">
    <thead><tr>
      <th>SD</th><th>{zh?"样本":"Sample"}</th>
      <th>{zh?"事件":"Events"}</th><th>{zh?"状态":"Status"}</th>
    </tr></thead>
    <tbody>{rows.slice(start, start+9).map((row,i) => {
      const status = state(start+i);
      return <tr key={row.id} data-state={status}>
        <td title={row.id}>{row.id}</td>
        <td title={row.name} dir="auto">{row.name || "SD "+row.id}</td>
        <td>{row.events.toLocaleString(getLocale())}</td>
        <td>{status==="ready" && <Check size={14} aria-hidden/>}{labels[status]}</td>
      </tr>;
    })}</tbody>
  </table>;
}

// A newly opened file owns the whole tab. The in-workspace strip below stays
// compact so subsequent transfers never cover live plots or confirmation UI.
export function OpeningScreen({ name, status, retry, children, job }: {
  name?: string;
  status?: string;
  retry?: () => void;
  children?: ReactNode;
  job?: Transfer;
}) {
  const theme = useStudioTheme();
  const zh = getLocale() === "zh-CN";
  const title=retry ? (zh ? "打开实验" : "Open experiment") : (zh ? "正在打开实验" : "Opening experiment");
  const file=name?.split(/[\\/]/).at(-1);
  return <main className="cg-opening" data-theme={theme}>
    <header>
      <BrandMark/><strong>CytoGlint</strong>
      <a href="/"><ArrowLeft size={15} aria-hidden/>{zh ? "实验库" : "Library"}</a>
    </header>
    <div className="opening-center">
      {job ? <SampleTransfer job={job} full file={file}/> :
        <section className="opening-panel" data-retry={!!retry}>
          <OpeningTitle name={file} title={title}/>
          <div className="opening-message">
            <div role={retry ? "alert" : "status"}>{status}</div>
            {!retry && <progress aria-label={status}/>}
          </div>
          {(retry||children)&&<div className="opening-options">
            {children}
            {retry && <button type="button" onClick={retry}><RotateCw size={14} aria-hidden/>{zh ? "重试" : "Retry"}</button>}
          </div>}
        </section>}
    </div>
  </main>;
}

export function SampleTransfer({ job, full, file }: { job: Transfer; full?: boolean; file?: string }) {
  const { signal } = job.cancel;
  // Read the current job immediately, including when a batch advances in place.
  const subscribe = useCallback((update: () => void) => {
    job.notify = update;
    signal.addEventListener("abort", update);
    return () => {
      job.notify = undefined;
      signal.removeEventListener("abort", update);
    };
  }, [job, signal]);
  const state = useSyncExternalStore(subscribe, () => signal.aborted ? null : job.state);
  const cancelling = state === null;
  const p = state ?? job.state;
  const locale = getLocale();
  const zh = locale === "zh-CN";
  const canvas = useRef<HTMLCanvasElement>(null);
  // Keep the most recent real preview stable while requesting the next SD.
  // Its own name and axes stay attached until the next preview is available.
  const [previous, remember] = useState<Transfer>();
  useLayoutEffect(() => {
    if (full && job.batch && p.preview) remember(job);
  }, [job, p.preview, full]);
  const preview = !p.preview && full && job.batch && previous?.cancel === job.cancel
    ? previous : job;
  const data = preview.state.preview;
  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx || !data) return;
    const x = data.filter((_, i) => !(i % 2)),
      y = data.filter((_, i) => i % 2);
    const a = Math.min(...x),
      b = Math.max(...x),
      c = Math.min(...y),
      d = Math.max(...y);
    // Keep the small workspace thumbnail intact. The full view is displayed
    // near its native size, so use two backing pixels per CSS pixel.
    const scale = full ? 2 : 1;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, 240, 240);
    ctx.fillStyle = getComputedStyle(ctx.canvas).color;
    ctx.globalAlpha = full ? 0.55 : 0.65;
    const dot = full ? 1.6 : 2.6;
    for (let i = 0; i < x.length; i++)
      ctx.fillRect(
        4 + (230 * (x[i] - a)) / (b - a || 1),
        234 - (230 * (y[i] - c)) / (d - c || 1),
        dot,
        dot,
      );
  }, [data, full]);

  const axes = preview.axes.join(" × ");
  const pointCount = data && (data.length / 2).toLocaleString(locale);
  const previewDetail = zh ? `${pointCount} 点 · 线性坐标` : `${pointCount} points · Linear scale`;
  const { batch } = job;
  const { stage, percent, max, value, canCancel } = sampleLoad(p, batch, job.server, cancelling);
  useEffect(() => {
    if (!full || !canCancel || cancelling) return;
    const escape = (e:KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      job.cancel.abort();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [full, canCancel, cancelling, job.cancel]);
  const [Icon, en, cn] = stages[stage];
  const status = zh ? cn : en;
  const prepared = batch && (zh ? `已准备 ${batch.prepared} / ${batch.total} 个样本` :
    `${batch.prepared} / ${batch.total} samples prepared`);
  const amount = (!batch || p.received > 0) && (stage === "transferring" || stage === "awaiting-end") && (
    <span className="ff-transfer-amount" title={`${p.received} / ${p.size} B`}>
      {transferSize(p.received, p.size)} {!full && percent !== undefined && <b>{percent}%</b>}
    </span>
  );
  const meter = <progress aria-label={prepared ?? `${job.name} · ${status}`}
    aria-valuetext={prepared} max={max} value={value} />;
  const cancel = canCancel && (
    <button type="button" disabled={cancelling} onClick={() => job.cancel.abort()}>
      {zh ? "取消载入" : "Cancel load"}
    </button>
  );
  const plot = data && (
    <canvas width={full ? 480 : 240} height={full ? 480 : 240} ref={canvas} role="img" title={axes}
      aria-label={preview.name + " · " + axes + (zh ? " 线性预览，仅供参考" : " linear preview only")} />
  );
  const events = <span>{job.events.toLocaleString(locale)} {zh ? "事件" : "events"}</span>;
  if (full) {
    const title=batch ? (zh ? "正在打开实验" : "Opening experiment") : (zh ? "正在打开样本" : "Opening sample");
    const percentage = batch && max > 0 && value !== undefined ? Math.floor(100 * value / max) : percent;
    const well = job.well;
    const previewRow = preview.batch?.layout?.rows[preview.batch.prepared];
    const position = preview.well || (previewRow && "SD "+previewRow.id);
    return (
      <section className="opening-panel ff-transfer full-transfer" data-stage={stage}
        data-batch={!!batch?.layout} aria-label={zh ? "载入样本" : "Sample load"}>
        <OpeningTitle name={file || job.name} title={title}>{cancel}</OpeningTitle>
        {meter}
        <div className="opening-summary" role="status">
          <span>{prepared ?? events}</span>
          {percentage !== undefined && <b>{percentage}%</b>}
        </div>
        {(batch?.layout || plot) && <div className="opening-content">
          {batch && <BatchOverview batch={batch} zh={zh}/>}
          {plot && <figure>
            <div className="opening-current">
              <strong title={preview.name} dir="auto">{preview.name}</strong>
              <span>{position && position+" · "}{preview.events.toLocaleString(locale)} {zh?"事件":"events"}</span>
            </div>
            <div className="opening-axes">
              <span title={preview.axes[1]}>{preview.axes[1]}</span>
              {plot}
              <span title={preview.axes[0]}>{preview.axes[0]}</span>
            </div>
            <figcaption>{zh ? "预览仅供参考" : "Preview only"} · {previewDetail}</figcaption>
          </figure>}
        </div>}
        <div className="opening-phase" role={batch && !cancelling && stage !== "finishing" ? undefined : "status"}>
          <Icon size={15} aria-hidden/>
          {stage!=="finishing" && (batch || job.name!==file) && <strong dir="auto" title={job.name}>
            {well && well+" · "}{job.name}
          </strong>}
          {well && stage!=="finishing" && (!plot || preview!==job) && events}
          <span>{status}</span>
          {amount}
        </div>
      </section>
    );
  }
  return (
    <section className="ff-transfer" data-stage={stage} aria-label={zh ? "载入样本" : "Sample load"}>
      {plot}
      <strong title={job.name}>{job.name}</strong>
      <div className="ff-transfer-meta">
        {events}
        {data && axes && <span title={axes}>{axes}</span>}
      </div>
      {data && (
        <div className="ff-transfer-note">
          <Info size={13} aria-hidden="true" />
          <span>{zh ? "预览仅供参考" : "Preview only"}</span>
          <span title={previewDetail}>{previewDetail}</span>
        </div>
      )}
      <div className="ff-transfer-meter">
        <span role="status"><Icon size={14} aria-hidden="true" />{status}</span>
        {prepared && <span>{prepared}</span>}
        {amount}
        {meter}
      </div>
      {cancel}
    </section>
  );
}
