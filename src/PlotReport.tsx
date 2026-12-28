import { printableReport } from "./ReportFields";
import SingleReportPDF from "./SingleReportPDF";
import { useReportPrint } from "./useReportPrint";
import { FitSummary } from "./FitView";
import ReportPlotExport from "./ReportPlotExport";
import type { ReportPlotExport as ExportPlots } from "./report-plot-list";
import type { StoredFit } from "./fit-record";
import type { PlotStatisticsState } from "./PlotStatistics";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ArrowRight, ChartScatter, FileImage, Files, PanelsTopLeft, Printer, X } from "lucide-react";
import { formatNumber } from "./display-number";
import { useI18n } from "./i18n";
import StatisticsRows from "./StatisticsRows";
import type { Gate, Sample, Workspace, PlotState } from "./types";
import OverlayPlot from "./OverlayPlot";
import ReportEditor from "./ReportEditor";
import { reportTargets } from "./report-preferences";
import { reportPlate } from "./report-fields";
function locationName(s: Parameters<typeof reportPlate>[0]) {
  return [reportPlate(s), s.location?.well].filter(Boolean).join(" · ");
}

import { capturePlot } from "./plot-paint";
export { capturePlot };

type ReportProps = {
  formatFor?: (id: string) => import("./plot-format").PlotFormat;
  copyBorder?: boolean;
  fitView?: import("./fit-views").FitView;
  optionLibrary?: ReturnType<typeof import("./ScopeTools").useScopeTools>;
  reportTools?: import("./ReportTools").ReportTools;
  pendingInsert?: import("./report-insert").ReportInsert;
  onInsertHandled?: () => void;
  startLayout?: boolean;
  printLayout?: boolean;
  pdfLayout?: boolean;
  pdfReady?: boolean;
  onExportPlots?: ExportPlots;
  tables?: import("./ReportTables").ReportTablesOptions;
  onBatch?: (request: import("./BatchReports").BatchRequest) => void;
  onApplyOverlay?: (settings: import("./overlay-workspace").AppliedOverlay) => void;
  editing?: boolean;
  onEditPlot?: (sampleId: string, plotId: string) => void;
  image: string;
  fitRecords?: readonly StoredFit[];
  plotStats?: PlotStatisticsState;
  workspace: Workspace;
  useNcf?: boolean;
  overlays?: boolean;
  overlaySamples?: string[];
  overlayScope?: string;
  sample: Sample;
  plot?: PlotState;
  scope?: Gate;
  close: () => void;
};

export default function PlotReport(props: ReportProps) {
  // Keep the editor in place while the main workspace is interactive. Its
  // document, history and scroll position stay attached to the original owner.
  const owner = useRef(props.sample.id);
  const parked = useRef(props);
  const paused = !!props.editing || props.sample.id !== owner.current;
  const {
    image,
    fitView,
    formatFor,
    copyBorder,
    fitRecords,
    plotStats,
    workspace: w,
    useNcf,
    overlays,
    overlaySamples,
    overlayScope,
    sample: s,
    plot: p,
    scope,
    close,
    onEditPlot,
  } = paused ? parked.current : props;
  useLayoutEffect(() => {
    if (!paused) parked.current = props;
  }, [paused, props]);
  const { t, locale } = useI18n(),
    zh = locale === "zh-CN";
  const [blocked, block] = useState(false);
  const [overlayBusy, blockOverlay] = useState(false);
  const [editor, edit] = useState<boolean | undefined>(props.startLayout || undefined);
  const dialog = useRef<HTMLDialogElement>(null);
  const [attached, attach] = useState(false);
  const all = t("app.allEvents");
  const [title, setTitle] = useState(s.name);
  // Read the layer count from the same owner tile as the captured bitmap.
  // Applying a draft while the report stays open must not relabel that bitmap.
  const layerCount = useMemo(
    () =>
      Array.from(document.querySelectorAll<HTMLElement>(".plot-tile")).find(
        (tile) => tile.dataset.sampleId === s.id && tile.dataset.plotId === p?.id,
      )?.dataset.overlayLayers,
    [s.id, p?.id, image],
  );
  const overlayNote = (count: string) =>
    zh
      ? "叠加 " + count + " 层 · 统计仅对应基准样本 " + s.name
      : count +
        (count === "1" ? " overlay layer" : " overlay layers") +
        " · Statistics for base sample " +
        s.name +
        " only";
  const tablePlots = w.plot_views.filter(
    (v) => v.sample_id === s.id && v.id !== p?.id && v.data.available !== false,
  );
  const others = useMemo(() => {
    if (!attached || paused || editor) return [];
    return tablePlots.flatMap((v) => {
      const plot = s.plots.find((x) => x.id === v.id);
      const tile = Array.from(document.querySelectorAll<HTMLElement>(".plot-tile")).find(
        (t) => t.dataset.plotId === v.id && t.dataset.sampleId === s.id,
      );
      if (!tile || !plot || !plot.visible || plot.kind === "spectrum") return [];
      const url = capturePlot(tile);
      if (!url) return [];
      const parent = s.gates.find((g) => g.id === plot.population_gate_id);
      if (plot.population_gate_id && (!parent || parent.available === false)) return [];
      return [
        {
          id: plot.id,
          name: plot.name,
          image: url,
          layers: tile.dataset.overlayLayers,
          population: parent?.name ?? all,
          total: parent ? parent.count : s.events,
        },
      ];
    });
  }, [w, s, p?.id, all, attached, editor, paused]);
  const scroll = useRef(0);
  useLayoutEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (paused) {
      scroll.current = d.scrollTop;
      d.close();
    } else {
      d.showModal();
      d.scrollTop = scroll.current;
    }
  }, [paused]);
  useReportPrint(dialog,!!editor&&!paused);
  const printed = useRef(false);
  useLayoutEffect(() => {
    if (!props.printLayout || printed.current || !editor || paused || blocked) return;
    let cancelled = false;
    const print = async () => {
      const d = dialog.current;
      if (!d) return;
      await document.fonts.ready;
      await Promise.all(Array.from(d.querySelectorAll<HTMLImageElement>(".report-paper img"),img => img.decode().catch(() => {})));
      if (cancelled || printed.current || !printableReport(d)) return;
      printed.current = true;
      window.print();
    };
    const frame = requestAnimationFrame(() => void print());
    return () => { cancelled = true; cancelAnimationFrame(frame); };
  }, [props.printLayout, editor, paused, blocked]);
  const parent = s.gates.find((g) => g.id === scope?.parent_id);
  const view = w.plot_views.find((v) => v.sample_id === s.id && v.id === p?.id)?.data;
  const editable = (id: string) =>
    onEditPlot && !overlays
      ? {
          title: zh ? "双击编辑原图" : "Double-click to edit source plot",
          onDoubleClick: () => onEditPlot(s.id, id),
        }
      : {};
  const plotTab = zh ? "当前图与统计" : "Plot and statistics";
  const layoutTab = zh ? "报告编排" : "Report layout";
  const printLabel = editor ? (zh ? "打印" : "Print") : (zh ? "打印 / 另存 PDF" : "Print / Save PDF");
  const closeLabel = zh ? "关闭" : "Close";
  const includeLabel = zh ? "附同管可见图" : "Include visible plots from this sample";
  const targets = useMemo(() => editor && props.reportTools && !overlays && !paused
    ? reportTargets(w, s.id) : undefined, [w, s.id, editor, !!props.reportTools, overlays, paused]);
  const changing = props.pdfReady === false || !!props.pendingInsert;
  const navigate = (id?: string) => {
    if (changing || !targets || !id || id === s.id || !props.reportTools ||
        !targets.options.some(item => item.id === id) ||
        dialog.current?.querySelector("[data-pdf-render]")) return;
    // The report library records each accepted edit. Close this editor before
    // activating the new sample so its canvases, history and IDs mount afresh.
    close();
    props.reportTools.open(id);
  };
  const previous = zh ? "上一样本报告" : "Previous sample report";
  const next = zh ? "下一样本报告" : "Next sample report";
  return createPortal(
    <dialog
      className={paused ? "report-paused" : "ff-report sample-report"}
      aria-label={(editor ? layoutTab : plotTab) + " · " + s.name}
      data-editor={editor}
      ref={dialog}
      onCancel={close}
    >
      <header className="report-actions report-titlebar">
        <div role="group" aria-label={zh ? "报告视图" : "Report view"} className="report-tabs">
          <button disabled={!p || !image || !view} aria-pressed={!editor} onClick={() => editor && edit(false)}>
            <ChartScatter size={14} aria-hidden/>{plotTab}
          </button>
          <button className="report-layout-tab" aria-pressed={!!editor} onClick={() => edit(true)}>
            <PanelsTopLeft size={14} aria-hidden/>{layoutTab}
          </button>
        </div>
        {targets ? (
          <div className="report-sample-nav" role="group" aria-label={zh ? "样本报告" : "Sample reports"}>
            <button type="button" aria-label={previous} title={previous}
              disabled={changing || !targets.index} onClick={() => navigate(targets.options[targets.index-1]?.id)}>
              <ArrowLeft size={14} aria-hidden/>
            </button>
            <select aria-label={zh ? "选择报告" : "Select report"} disabled={changing}
              value={s.id} title={targets.options[targets.index].label}
              onChange={e => navigate(e.target.value)}>
              {targets.options.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
            <button type="button" aria-label={next} title={next}
              disabled={changing || targets.index === targets.options.length-1}
              onClick={() => navigate(targets.options[targets.index+1]?.id)}>
              <ArrowRight size={14} aria-hidden/>
            </button>
          </div>
        ) : <strong title={s.name}>{s.name}</strong>}
        {!editor && tablePlots.length > 0 && !document.querySelector(".tile-zoom") && (
          <label title={includeLabel}>
            <input type="checkbox" aria-label={includeLabel} checked={attached} onChange={(e) => attach(e.target.checked)} />
            {zh ? "附同管图" : "Include other plots"}
          </label>
        )}
        {props.onBatch && (
          <button
            className="report-batch-open"
            disabled={!!overlays && overlayBusy}
            aria-haspopup="dialog"
            title={
              zh
                ? "按样本、标本、组或实验自动生成报告，分别打印或合并为 PDF"
                : "Generate automatic reports by sample, specimen, group or file. Print or merge PDFs."
            }
            onClick={() => props.onBatch?.({ level: "sample", ids: [s.id] })}
          >
            <Files size={14} aria-hidden/>{zh ? "批量打印…" : "Batch print…"}
          </button>
        )}
        <SingleReportPDF hidden={!editor} dialog={dialog} zh={zh} name={s.display_name || s.name}
          requested={!!props.pdfLayout} ready={!paused && (props.pdfReady ?? true)} blocked={blocked} />
        <button className="report-print" disabled={editor ? blocked || changing : overlayBusy}
          aria-label={printLabel} title={printLabel} onClick={() => {
            if (!editor || (dialog.current && printableReport(dialog.current))) window.print();
          }}>
          <Printer size={14} aria-hidden/>{editor ? printLabel : zh ? "打印 / PDF" : "Print / PDF"}
        </button>
        <button className="report-close" title={closeLabel} aria-label={closeLabel} onClick={close}>
          <X size={15} aria-hidden/>
        </button>
      </header>
      {editor !== undefined && (
        <div hidden={!editor}>
          <ReportEditor
            pendingInsert={props.pendingInsert}
            onInsertHandled={props.onInsertHandled}
            optionLibrary={props.optionLibrary}
            reportTools={props.reportTools}
            onExportPlots={props.onExportPlots}
            tables={props.tables}
            plotStats={plotStats}
            fitRecords={fitRecords}
            onBlocked={block}
            workspace={w}
            sample={s}
            paused={paused}
            onEditPlot={onEditPlot}
            enabled={editor && !paused}
          />
        </div>
      )}
      {!paused && p && image && view && (
        <div hidden={editor} className="report-quick-view">
          <div className="report-actions editor-tools report-quick-tools">
            <label>
              {zh ? "报告标题" : "Report title"}
              <input maxLength={180} value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            {!overlays && p.kind !== "spectrum" && (
              <ReportPlotExport workspace={w} session={props.tables?.session} zh={zh}
                origin="quick" ownerIds={[s.id]} enabled={!paused && !overlayBusy}
                items={[p, ...others].map(plot => ({ sampleId: s.id, plotId: plot.id }))}
                onExportPlots={props.onExportPlots} />
            )}
            <a download={s.id + "-" + p.id + ".png"} href={image}>
              <FileImage size={14} aria-hidden/>{zh ? "下载图 PNG" : "Plot PNG"}
            </a>
          </div>
          <h2>{title.trim() || s.name}</h2>
          {window.__ncf && (
            <p>
              {zh ? "只读 NCF" : "Read-only NCF"} · {window.__ncf.name} ·{" "}
              {zh
                ? "CytoGlint 按记录的事件重新计算，排除已筛除事件。结果可能与 NovoExpress 保存值不同。"
                : "CytoGlint recalculates recorded events, excluding filtered events. Saved NovoExpress counts can differ."}
            </p>
          )}
          {title.trim() !== s.name && <strong>{s.name}</strong>}
          <p>
            {locationName(s) ? locationName(s) + " · " : ""}
            {s.id} · {formatNumber(s.events, 0)} {t("app.events")} ·{" "}
            {s.compensation_state?.method ??
              (s.compensated ? (zh ? "已补偿" : "Compensated") : zh ? "当前数据层" : "Current layer")}
          </p>
          <figure data-overlay-layers={layerCount}>
            <img src={image} alt={p.name} {...editable(p.id)} />
            <figcaption>
              {layerCount && (
                <>
                  {overlayNote(layerCount)}
                  <br />
                </>
              )}
              {p.name} · {s.gates.find((g) => g.id === p.population_gate_id)?.name ?? all} ·{" "}
              {view.histogram
                ? (zh ? "箱内事件 " : "Binned ") +
                  formatNumber(view.histogram.included, 0) +
                  " / " +
                  formatNumber(view.population_total ?? view.total, 0)
                : (zh ? "绘图预览 " : "Drawing preview ") +
                  formatNumber(view.shown, 0) +
                  " / " +
                  formatNumber(view.population_total ?? view.total, 0)}
            </figcaption>
          </figure>
          {fitView ? <FitSummary view={fitView} sample={s}/> : <>
          {(p.kind === "histogram" || p.kind === "scatter") && (
            <OverlayPlot
              formatFor={formatFor}
              copyBorder={copyBorder}
              onApplyOverlay={props.onApplyOverlay}
              key={s.id + "-" + p.id}
              workspace={w}
              plotStats={plotStats}
              sample={s}
              plot={p}
              overlays={overlays}
              overlaySamples={overlaySamples}
              overlayScope={overlayScope}
              onBlocked={blockOverlay}
            />
          )}
          <h3>
            {t("app.statistics")} ·{" "}
            {(layerCount || overlays) && (zh ? "基准样本 " : "Base sample ") + s.name + " · "}
            {useNcf && "NCF 1.5.6 (inferred) · "}
            {scope?.name ?? all} ·{" "}
            {scope ? formatNumber(scope.count, 0) : formatNumber(s.events, 0)}
            {scope &&
              " / " +
                (parent ? formatNumber(parent.count, 0) : formatNumber(s.events, 0)) +
                " (" +
                (parent?.name ?? all) +
                ")"}
          </h3>
          <div className="report-statistics-scroll" role="region" tabIndex={0} aria-label={t("app.statistics")}>
            <table className="report-statistics">
              <thead>
                <tr>
                  {[
                    t("app.channels"),
                    t("app.validEvents"),
                    t("app.median"),
                    t("app.mean"),
                    t("app.sd"),
                    t("app.cv"),
                  ].map((k) => (
                    <th key={k}>{k}</th>
                  ))}
                  <th>P05</th>
                  <th>P95</th>
                </tr>
              </thead>
              <tbody>
                <StatisticsRows sample={s} useNcf={useNcf} statistics={w.statistics} channels={s.channels} />
              </tbody>
            </table>
          </div>
          </>}
          {others.length > 0 && (
            <section className="report-others">
              <h3>
                {zh
                  ? "同管其他可见图 · 上表仅对应主图统计群体"
                  : "Other visible plots · Table above applies only to the primary scope"}
              </h3>
              {others.map((q, i) => (
                <figure key={i} data-overlay-layers={q.layers}>
                  <img src={q.image} alt={q.name} {...editable(q.id)} />
                  <figcaption>
                    {q.layers && (
                      <>
                        {overlayNote(q.layers)}
                        <br />
                      </>
                    )}
                    {q.name} · {q.population} · n = {formatNumber(q.total, 0)}
                  </figcaption>
                </figure>
              ))}
            </section>
          )}
          <p>
            CytoGlint ·{" "}
            {zh
              ? "统计基于完整群体。图中显示点数可能受预览上限限制。"
              : "Full population statistics. Displayed points may be sampled."}
          </p>
        </div>
      )}
    </dialog>,
    document.body,
  );
}
