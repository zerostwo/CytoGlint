import {spaceFetch} from "./space-context.ts";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Compute, computeHeaders } from "./compute";
import type { Snapshot } from "./ncf-data";
import { readWell, wellName, type WellOutput } from "./ncf-reports";
import Plot from "./Plot";
import { plotChannelLabel } from "./axis-channel";
import { readFormat, type PlotFormat } from "./plot-format";
import { renderPlot } from "./plot-paint";
import { plotUpdates } from "./plot-updates";
import { isGeometricGate, type PlotState, type PlotView, type Sample } from "./types";
import type { ReportOptions } from "./report-batch";
import { prepareReports, type Preview, type Page } from "./report-pages";
import { useI18n } from "./i18n";
import { formatNumber } from "./display-number";

// A detached root is deliberately outside the live sheet and alias contexts.
// Both print layers are painted by Plot's layout effects at the fixed export size.
function SheetPlot({sample, plot, view, format}: {
  sample: Sample; plot: PlotState; view: PlotView; format: PlotFormat;
}) {
  const {t} = useI18n();
  const axis = (a: "x" | "y") => plotChannelLabel(sample.channels, plot.settings[a]);
  return <Plot data={view.data} settings={plot.settings} exportWidth={420}
    gates={view.gates.filter(isGeometricGate)} selected={plot.selected_gate_id}
    format={format} tool="select" disabled density={plot.kind === "density"} showOutliers={plot.show_outliers ?? true}
    axes={{compact:true, plot, sample, busy:true, pan:false, apply:()=>{}}}
    xLabel={axis("x")} yLabel={plot.kind === "histogram" ? t("plots.eventCount") : axis("y")}
    onDraw={()=>{}} onSelect={()=>{}} />;
}

function paintPlot(sample: Sample, plot: PlotState, view: PlotView, format: PlotFormat) {
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    flushSync(() => root.render(<SheetPlot sample={sample} plot={plot} view={view} format={format} />));
    return renderPlot(host, 2);
  } finally {
    root.unmount();
  }
}

async function closeWell(sid: string, zh: boolean) {
  // Closing a session is idempotent. Retry a broken connection once, and
  // never start the next well if the server did not confirm release.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const result = await spaceFetch("/api/compute/close", {
        method:"POST", headers:computeHeaders, body:JSON.stringify({sid}), keepalive:true,
      });
      if (result.ok && (await result.json())?.ok === true) return;
    } catch { /* retry */ }
  }
  throw Error(zh ? "无法确认临时孔已关闭" : "Temporary well closure not confirmed");
}

let pending: Promise<void> = Promise.resolve();

// Serial through cleanup, including close-and-reopen while an open request
// is still in flight. No call changes the active worker, slots or sequence.
export function prepareWells(
  snapshot: Snapshot, plan: WellOutput[], options: ReportOptions, zh: boolean, signal: AbortSignal,
  progress: (done: number, total: number, name: string) => void,
): Promise<Preview> {
  const job = pending.then(async () => {
    const l = (en:string,cn:string) => zh ? cn : en;
    const preview: Preview = { files:[], plots:0, missing:[], captured:[] };
    const format = readFormat();
    const total = plan.reduce((n,p) => n+p.wells.length,0);
    let done = 0, bytes = 0;
    for (const {filename, wells} of plan) {
      const pages: Page[] = [];
      for (const tube of wells) {
        signal.throwIfAborted();
        const label = wellName(tube);
        progress(done,total,label);
        const engine = new Compute();
        const hide = () => {
          if (/^[a-f0-9]{32}$/.test(engine.session)) void closeWell(engine.session,zh).catch(()=>{});
        };
        window.addEventListener("pagehide",hide);
        try {
          await readWell(snapshot, tube, engine, signal, zh, async (w,sample) => {
            plotUpdates()(w);
            const member = {sample, file:snapshot.name, groupPath:tube.group};
            const unit = {id:tube.id, name:label, members:[member]};
            const source = {...snapshot, library:{...snapshot.library!,sd:tube.id}};
            const report = await prepareReports(w,[{filename,units:[unit]}],
              {...options,level:"sample",breaks:"sample"},zh,signal,()=>{},source,{
                caption:[tube.well,"SD "+tube.id,tube.name,formatNumber(sample.events,0)+l(" events"," 个事件")].join("   ·   "),
                offset:pages.length,
                paint:(s,p,v)=>paintPlot(s,p,v,format),
                details:async sample_ids=>{
                  signal.throwIfAborted();
                  return engine.run("sample_details",{sample_ids});
                },
                statistics:async (sample_id, gate_id, percentiles, hpcv)=>{
                  signal.throwIfAborted();
                  return engine.run("population_statistics",{sample_id,gate_id,percentiles,hpcv});
                },
              });
            if (report.missing.length || !report.files[0]?.pages.length)
              throw Error(l("Missing plot. Check selection or turn off plots.", "缺少图，请核对选图或关闭图表。"));
            for (const page of report.files[0].pages) {
              bytes += page.bytes.length;
              if (bytes > 128 * 1024 * 1024)
                throw Error(l("Select fewer wells.", "请减少选择的孔数。"));
              pages.push(page);
            }
            preview.plots += report.plots;
          }, id => closeWell(id,zh));
        } catch (error) {
          signal.throwIfAborted();
          const reason = error instanceof Error ? error.message : "";
          const message = /capacity reached/i.test(reason)
            ? l("Analysis capacity reached. Retry later.", "计算服务忙，请稍后重试。")
            : /source or analysis has changed|could not verify this acquisition/i.test(reason)
            ? l("Check the original file and well.", "请核对原始文件和孔位。")
            : /sign-in has expired/i.test(reason)
            ? l("Sign in to retry.", "请登录后重试。")
            : /session closed|connection interrupted|failed to fetch/i.test(reason)
            ? l("Connection interrupted. Retry.", "连接中断，请重试。")
            : reason || l("Could not prepare report", "无法生成报告");
          throw Error(label+" · "+message);
        } finally {
          window.removeEventListener("pagehide",hide);
        }
        signal.throwIfAborted();
        progress(++done,total,label);
      }
      preview.files.push({filename,pages});
    }
    return preview;
  });
  pending = job.then(()=>{},()=>{});
  return job;
}
