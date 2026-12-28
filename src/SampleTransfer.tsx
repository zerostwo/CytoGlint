import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowDownToLine, CircleStop, Clock, FileChartColumn, FileClock, Info, Server } from "lucide-react";
import type { Progress } from "./sample-stream";
import { getLocale } from "./locale-store";
import { sampleLoad, type SampleBatch } from "./sample-load";
import { useStudioTheme } from "./studio-theme";
import { BrandMark } from "./WorkspaceSettings";
import "./styles/SampleTransfer.css";

export type Transfer = {
  name: string;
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

// A newly opened file owns the whole tab. Never overlay a live analysis or a
// confirmation dialog when fetching another sample in an existing project.
export function OpeningScreen({ name, status, retry, children }: {
  name?: string;
  status?: string;
  retry?: () => void;
  children?: ReactNode;
}) {
  const theme = useStudioTheme();
  const zh = getLocale() === "zh-CN";
  return <main className="cg-opening" data-theme={theme}>
    <header>
      <BrandMark/><strong>CytoGlint</strong>
      {name && <span title={name} dir="auto">{name.split(/[\\/]/).at(-1)}</span>}
      <a href="/">{zh ? "实验库" : "Library"}</a>
    </header>
    <div className="ncf-opening">
      {status && <strong role={retry ? "alert" : "status"}>{status}</strong>}
      {status && !retry && <progress aria-label={status}/>}
      {retry && <button type="button" className="button" onClick={retry}>{zh ? "重试" : "Retry"}</button>}
      {children}
    </div>
  </main>;
}

export function SampleTransfer({ job, full }: { job: Transfer; full?: boolean }) {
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
    ctx.clearRect(0, 0, 240, 240);
    ctx.fillStyle = getComputedStyle(ctx.canvas).color;
    ctx.globalAlpha = 0.65;
    for (let i = 0; i < x.length; i++)
      ctx.fillRect(
        4 + (230 * (x[i] - a)) / (b - a || 1),
        234 - (230 * (y[i] - c)) / (d - c || 1),
        2.6,
        2.6,
      );
  }, [data]);

  const axes = preview.axes.join(" × ");
  const pointCount = data && (data.length / 2).toLocaleString(locale);
  const previewDetail = zh ? `${pointCount} 点 · 线性坐标` : `${pointCount} points · Linear scale`;
  const { batch } = job;
  const { stage, percent, max, value, canCancel } = sampleLoad(p, batch, job.server, cancelling);
  const [Icon, en, cn] = stages[stage];
  const status = zh ? cn : en;
  const prepared = batch && (zh ? `已准备 ${batch.prepared} / ${batch.total} 个样本` :
    `${batch.prepared} / ${batch.total} samples prepared`);
  const amount = (!batch || p.received > 0) && (stage === "transferring" || stage === "awaiting-end") && (
    <span className="ff-transfer-amount" title={`${p.received} / ${p.size} B`}>
      {transferSize(p.received, p.size)} {percent !== undefined && <b>{percent}%</b>}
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
    <canvas width={240} height={240} ref={canvas} role="img" title={axes}
      aria-label={preview.name + " · " + axes + (zh ? " 线性预览，仅供参考" : " linear preview only")} />
  );
  const events = <span>{job.events.toLocaleString(locale)} {zh ? "事件" : "events"}</span>;
  if (full) return (
    <section className="ff-transfer full-transfer" data-stage={stage} aria-label={zh ? "载入样本" : "Sample load"}>
      {plot && <figure>
        {plot}
        <figcaption>
          <span title={preview.name}>{preview.name}</span>
          <span title={axes}>{axes}</span>
          <span>{previewDetail}</span>
          <b>{zh ? "预览仅供参考" : "Preview only"}</b>
        </figcaption>
      </figure>}
      <div className="opening-summary" role="status">
        <strong>{batch ? (zh ? "正在打开实验" : "Opening experiment") : job.name}</strong>
        {prepared ? <span>{prepared}</span> : events}
      </div>
      {meter}
      <div className="opening-actions">
        <div className="opening-details">
          {batch && stage !== "finishing" && <><strong title={job.name}>{job.name}</strong>{events}</>}
          <span className="opening-phase" role={batch && !cancelling && stage !== "finishing" ? undefined : "status"}><Icon size={14} aria-hidden="true"/>{status}</span>
          {amount}
        </div>
        {cancel}
      </div>
    </section>
  );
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
