import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { ArrowDownToLine, CircleStop, Clock, FileChartColumn, FileClock, Info, Server } from "lucide-react";
import type { Progress } from "./sample-stream";
import { getLocale } from "./locale-store";

export type Transfer = {
  name: string;
  axes: string[];
  events: number;
  cancel: AbortController;
  server?: boolean;
  state: Progress;
  notify?: (p: Progress) => void;
};

const stages = {
  preparing: [FileClock, "Preparing sample…", "正在读取样本…"],
  transferring: [ArrowDownToLine, "Reconstructed", "已接收并还原"],
  "awaiting-end": [Clock, "Waiting for end of stream…", "等待数据流结束…"],
  parsing: [FileChartColumn, "Parsing and computing full statistics…", "正在解析并计算全量统计…"],
  computing: [Server, "Computing full statistics on the server…", "服务器正在计算全量统计…"],
  cancelling: [CircleStop, "Cancelling…", "正在取消…"],
} as const;

function transferSize(received: number, size: number) {
  const scale = size >= 1e6 ? 1e6 : size >= 1e3 ? 1e3 : 1;
  const unit = scale === 1e6 ? "MB" : scale === 1e3 ? "kB" : "B";
  const format = (bytes: number) => (bytes / scale).toFixed(scale === 1 ? 0 : 1);
  return `${format(received)} / ${format(size)} ${unit}`;
}

export function SampleTransfer({ job }: { job: Transfer }) {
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
  const data = p.preview;
  useEffect(() => {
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

  const axes = job.axes.join(" × ");
  const pointCount = data && (data.length / 2).toLocaleString(locale);
  const previewDetail = zh ? `${pointCount} 点 · 线性坐标` : `${pointCount} points · Linear scale`;
  // Receiving all bytes does not mean that the stream has closed or passed validation.
  const stage = cancelling ? "cancelling"
    : job.server ? "computing"
    : p.parsing ? "parsing"
    : !(p.size > 0) ? "preparing"
    : p.received === p.size ? "awaiting-end" : "transferring";
  const [Icon, en, cn] = stages[stage];
  const status = zh ? cn : en;
  const percent = stage === "transferring" ? Math.floor((p.received * 100) / p.size) : undefined;

  return (
    <section className="ff-transfer" data-stage={stage} aria-label={zh ? "载入样本" : "Sample load"}>
      {data && (
        <canvas
          width={240}
          height={240}
          ref={canvas}
          role="img"
          title={axes}
          aria-label={axes + (zh ? " 线性预览，仅供参考" : " linear preview only")}
        />
      )}
      <strong title={job.name}>{job.name}</strong>
      <div className="ff-transfer-meta">
        <span>{job.events.toLocaleString(locale)} {zh ? "事件" : "events"}</span>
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
        {(stage === "transferring" || stage === "awaiting-end") && (
          <span className="ff-transfer-amount" title={`${p.received} / ${p.size} B`}>
            {transferSize(p.received, p.size)} {percent !== undefined && <b>{percent}%</b>}
          </span>
        )}
        <progress aria-label={`${job.name} · ${status}`} max={100} value={percent} />
      </div>
      {!p.parsing && (
        <button type="button" disabled={cancelling} onClick={() => job.cancel.abort()}>
          {zh ? "取消载入" : "Cancel load"}
        </button>
      )}
    </section>
  );
}
