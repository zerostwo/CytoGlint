import { useEffect, useRef, useState } from "react";
import { ArrowRightLeft, Download, History, Save, RotateCw, X } from "lucide-react";
import { formatEventShare, formatFieldValue, formatNumber } from "./display-number";
import { formatAvailableNumber } from "./availability";
import NumberField from "./NumberField";
import { useI18n } from "./i18n";
import * as bridge from "./bridge";
import type { Sample, Workspace } from "./types";
import { compDefaults, compIssue, matrixIssue, qcDefaults, qcIssue } from "./smart-preview";
import { qcReasonAt, type QcReasonReport } from "./smart-qc-export";
import "./styles/SmartAnalysis.css";
import { makeQcEntry, QC_TEXT_LIMIT, type QcEntry } from "./qc-history";

import { sampleLots } from "./sample-lots";
import { qcParticles } from "./reagent-lots";
import QcChannels from "./QcChannels";
import { residualScene } from "./review-scene";
import { ResidualChart, type ReviewStyle } from "./ReviewChart";
import QcTimeline from "./QcTimeline";
import type { WindowSummary } from "./qc-windows";
import type { CompTarget } from "./smart-preview";

export interface SmartReport {
  preview_token: string;
  sample_id: string;
  method: string;
  warnings: string[];
  events?: number;
  good?: number;
  flagged?: number;
  reason_counts?: number[];
  windows?: WindowSummary[];
  reason_ranges?: [number, number, number][];
  preview?: [number, number, number][];
  input_basis?: string;
  baseline?: number;
  suggested?: number;
  anchor_events?: number;
  training_events?: number;
  validation_events?: number;
  conditional_bootstrap_interval?: number[] | null;
  heldout_residual_before?: number;
  heldout_residual_after?: number;
  condition_inf?: number;
  applicable?: boolean;
  bound_hit?: boolean;
}
interface Props {
  reviewStyle: ReviewStyle;
  kind: "qc" | "comp";
  sample: Sample;
  busy: boolean;
  onClose: () => void;
  onRun: (action: () => Promise<Workspace | void>, message?: string) => Promise<boolean>;
  initialTarget?: CompTarget;
  initialQc?: {options:import("./smart-preview").QcOptions; batch:string};
  records?: readonly QcEntry[];
  onHistory?: () => void;
  prepareRecord?: (item:QcEntry) => () => void;
  onMatrix?: () => void;
  onAutoCompensation?: () => void;
}
const count = (n?: number) => formatNumber(n, 0);
const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
function useLabels() {
  const { locale } = useI18n();
  return (en: string, zh: string) => (locale === "zh-CN" ? zh : en);
}

export default function SmartAnalysis({
  reviewStyle,
  kind,
  sample,
  busy,
  onClose,
  onRun,
  onMatrix,
  onHistory,
  initialQc,
  initialTarget,
  records,
  prepareRecord,
  onAutoCompensation,
}: Props) {
  const l = useLabels();
  const { diagnostic } = useI18n();
  const isQc = kind === "qc";
  const names = isQc ? (sample.source_original_channels ?? sample.original_channels) : sample.original_channels;
  const [operator, setOperator] = useState(""), [batch, setBatch] = useState(initialQc?.batch ?? "");
  const [autoSave, setAutoSave] = useState(true);
  const [recorded, setRecorded] = useState<{receipt:string; id:string}>();
  const label = (index: number) => {
    const channel = names[index];
    if (!channel) return "—";
    return channel.label && channel.label !== channel.name
      ? channel.name + " · " + channel.label
      : channel.name;
  };
  const [qc, setQc] = useState(() => initialQc?.options ?? qcDefaults(sample));
  const [comp, setComp] = useState(() => compDefaults(sample, initialTarget));
  const [result, setResult] = useState<{ key: string; report?: SmartReport; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  const [applying, setApplying] = useState(false);
  const [exportError, setExportError] = useState("");
  const started = useRef(false);
  const failure = isQc ? qcIssue(sample, qc) : compIssue(sample, comp);
  const matrixError = !isQc && matrixIssue(sample);
  const matrix = sample.compensation_state;
  const input = isQc ? qc : comp;
  // Only a preview for this exact sample, task, and draft can be applied.
  const key = failure ? "" : JSON.stringify([sample.id, kind, input, attempt]);
  const current = key && result?.key === key ? result : undefined;
  const report = current?.report;
  const pending = !!key && !current;
  const locked = busy || applying;
  const ready = !!report && (isQc ? sample.gates.length <= 4094 : report.applicable === true);
  const qcReport: QcReasonReport | undefined =
    isQc && report?.events && report.reason_ranges
      ? { events: report.events, reason_ranges: report.reason_ranges }
      : undefined;

  // Scheduling the initial preview after mount also avoids double dispatch in StrictMode.
  // Batch rapid edits and disregard late results on either a draft change or a close.
  useEffect(() => {
    setResult(undefined);
    setExportError("");
    if (!key) return;
    let active = true;
    const timer = window.setTimeout(
      async () => {
        started.current = true;
        try {
          const next = await bridge.smartPreview(kind, input);
          if (!active) return;
          if (
            !next.preview_token ||
            next.sample_id !== sample.id ||
            (isQc &&
              (next.events !== sample.events || (next.good ?? -1) + (next.flagged ?? -1) !== sample.events))
          ) {
            setResult({ key, error: isQc ? "smart.diagnostic16" : "smart.diagnostic17" });
            return;
          }
          setResult({ key, report: next });
        } catch (cause) {
          if (active) setResult({ key, error: message(cause) });
        }
      },
      started.current ? 400 : 0,
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [key]);

  const metadata = {operator:operator.trim(), batch:batch.trim()};
  const receipt = JSON.stringify([key,metadata]);
  const saved = recorded?.receipt === receipt && !!records?.some(item=>item.id===recorded.id);
  const prepare = () => {
    if (!isQc || !prepareRecord || !report || saved) return;
    const entry = makeQcEntry(sample, report, qc, {
      id:crypto.randomUUID(), createdAt:new Date().toISOString(), ...metadata, note:"",
    });
    const commit=prepareRecord(entry);
    return () => {
      commit();
      setRecorded({receipt,id:entry.id});
      setExportError("");
    };
  };
  const noteFailure=(cause:unknown)=>setExportError(message(cause).includes("1 MiB")
    ? l("Project settings exceed 1 MiB. Export and remove older reports first.","项目设置超过 1 MiB，请先导出并移除旧报告。")
    : l("Report could not be recorded. Check the fields and history size.","报告未保存，请检查输入和记录数量。"));
  const apply = async () => {
    if (!ready || !report || locked) return;
    let commit:(()=>void)|undefined;
    try { if (autoSave) commit=prepare(); }
    catch(cause) { noteFailure(cause); return; }
    setApplying(true);
    let reason = "";
    try {
      const ok = await onRun(async () => {
        try {
          // The engine recomputes and compares the token. A full window report
          // can exceed the hosted request limit and is only needed for export.
          return await bridge.smartApply(kind, input, { preview_token: report.preview_token });
        } catch (cause) {
          reason = message(cause);
          throw cause;
        }
      });
      if (ok) { commit?.(); onClose(); }
      else setResult({ key, error: reason || (isQc ? "smart.diagnostic16" : "smart.diagnostic17") });
    } catch (cause) {
      setResult({ key, error: message(cause) });
    } finally {
      setApplying(false);
    }
  };
  const pair = (source: number, target: number) =>
    setComp({ ...comp, source, target, confirmed_negative: false });
  const number = (v: string) => (v.trim() ? Number(v) : NaN);
  const field = (n: number) => (Number.isFinite(n) ? n : "");
  const lots = isQc ? sampleLots(sample) : [];
  const matrixLinks = !isQc && !sample.fcs_only_unmixed && (
    <div className="smart-links">
      {onMatrix && (
        <button type="button" className="button" disabled={locked} onClick={onMatrix}>
          {l("Matrix settings", "矩阵设置")}
        </button>
      )}
      {onAutoCompensation && (
        <button type="button" className="button" disabled={locked} onClick={onAutoCompensation}>
          {l("Calculate from controls", "用对照计算矩阵")}
        </button>
      )}
    </div>
  );
  return (
    <div className="modal-backdrop">
      <section
        className="modal smart-dialog ff-smart"
        role="dialog"
        aria-modal="true"
        aria-labelledby="smart-title"
      >
        <header className="modal-heading">
          <h2 id="smart-title">
            {isQc
              ? l("SmartQC · Acquisition stability", "SmartQC · 采集稳定性")
              : l("SmartComp · Adjust one coefficient", "SmartComp · 调整单个补偿系数")}
          </h2>
          <span title={sample.name}>
            {sample.name} · {count(sample.events)} {l("events", "个事件")}
          </span>
          {isQc && onHistory && <button type="button" className="button smart-history" onClick={onHistory}
            disabled={locked}><History size={13}/>{l("Reports","质控报告")}</button>}
          <button
            type="button"
            className="icon-button"
            aria-label={l("Close", "关闭")}
            disabled={locked}
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </header>
        {isQc ? (
          <>
            <details className="smart-settings">
              <summary>
                {l("Settings", "设置")} · {qc.channels.length} {l("channels", "个通道")} · {count(qc.window)}{" "}
                {l("events/window", "事件/窗")} · {l("Threshold", "阈值")} {formatNumber(qc.threshold)}
              </summary>
              <fieldset disabled={locked}>
                <div className="smart-fields">
                  <label>
                    {l("Time channel", "时间通道")}
                    <select
                      value={qc.time ?? ""}
                      onChange={(e) => {
                        const time = e.target.value === "" ? null : Number(e.target.value);
                        setQc({ ...qc, time, channels: qc.channels.filter((i) => i !== time) });
                      }}
                    >
                      <option value="">{l("None", "无")}</option>
                      {names.map((c, i) => (
                        <option key={i} value={i}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {l("Events per window", "每窗事件数")}
                    <NumberField
                      aria-label={l("Events per window", "每窗事件数")}
                      precision={0}
                      min={50}
                      max={100000}
                      value={field(qc.window)}
                      onChange={(e) => setQc({ ...qc, window: number(e.target.value) })}
                    />
                  </label>
                  <label>
                    {l("Threshold", "偏差阈值")}
                    <NumberField
                      aria-label={l("QC threshold", "质控阈值")}
                      min={3}
                      max={20}
                      step="any"
                      value={field(qc.threshold)}
                      onChange={(e) => setQc({ ...qc, threshold: number(e.target.value) })}
                    />
                  </label>
                </div>
                <QcChannels sample={sample} value={qc}
                  change={channels=>setQc({...qc,channels})} reset={()=>setQc(qcDefaults(sample))}/>
              </fieldset>
            </details>
            {qc.time === null && (
              <p className="muted">
                {l("No time channel selected. Rate checks skipped.", "未选择时间通道，已跳过速率检查。")}
              </p>
            )}
          </>
        ) : (
          !matrixError &&
          matrix && (
            <>
              <fieldset disabled={locked}>
                <div className="smart-pair">
                  <label>
                    {l("Source", "来源通道")}
                    <select
                      aria-label={l("SmartComp source", "来源通道")}
                      value={comp.source}
                      onChange={(e) => pair(Number(e.target.value), comp.target)}
                    >
                      {matrix.channels.map((i) => (
                        <option key={i} value={i}>
                          {label(i)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="button"
                    aria-label={l("Swap detectors", "交换检测器")}
                    onClick={() => pair(comp.target, comp.source)}
                  >
                    <ArrowRightLeft size={14} />
                  </button>
                  <label>
                    {l("Target", "目标通道")}
                    <select
                      aria-label={l("SmartComp target", "目标通道")}
                      value={comp.target}
                      onChange={(e) => pair(comp.source, Number(e.target.value))}
                    >
                      {matrix.channels.map((i) => (
                        <option key={i} value={i}>
                          {label(i)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <label className="smart-anchor">
                  {l("Target-negative gate", "目标阴性门")}
                  <select
                    aria-label={l("Negative anchor", "目标阴性门")}
                    value={comp.anchor_gate_id}
                    onChange={(e) =>
                      setComp({ ...comp, anchor_gate_id: e.target.value, confirmed_negative: false })
                    }
                  >
                    <option value="">{l("Select a gate", "选择门")}</option>
                    {sample.gates.map((g) => (
                      <option key={g.id} value={g.id} disabled={g.available === false}>
                        {g.name} ({formatAvailableNumber(g.count, g.available, 0)})
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={comp.confirmed_negative}
                    disabled={!comp.confirmed_negative && failure !== "smart.confirmNegative"}
                    onChange={(e) => setComp({ ...comp, confirmed_negative: e.target.checked })}
                  />
                  <span>
                    {l("I have independent evidence this gate is negative for ", "我有独立依据确认此门对 ")}
                    <strong>{label(comp.target)}</strong>
                    {l(".", " 呈阴性。")}
                  </span>
                </label>
                <details className="smart-settings">
                  <summary>{l("Adjustment limits", "调整范围")}</summary>
                  <div className="smart-fields">
                    <label>
                      {l("Maximum change (ratio)", "调整上限（比值）")}
                      <NumberField
                        aria-label={l("Maximum change", "调整上限")}
                        min={0.0001}
                        max={0.5}
                        step="any"
                        value={field(comp.max_change)}
                        onChange={(e) => setComp({ ...comp, max_change: number(e.target.value) })}
                      />
                    </label>
                    <label>
                      {l("Baseline penalty", "基线惩罚系数")}
                      <NumberField
                        aria-label={l("Baseline penalty", "基线惩罚系数")}
                        min={0}
                        max={1}
                        step="any"
                        value={field(comp.ridge)}
                        onChange={(e) => setComp({ ...comp, ridge: number(e.target.value) })}
                      />
                    </label>
                  </div>
                </details>
              </fieldset>
            </>
          )
        )}
        {failure && (
          <p
            role={failure === "smart.confirmNegative" || failure === "smart.diagnostic11" ? "status" : "alert"}
          >
            {diagnostic(failure)}
          </p>
        )}
        {pending && (
          <div role="status" className="smart-pending">
            <progress />
            {l("Calculating preview…", "正在计算预览…")}
          </div>
        )}
        {isQc && report && prepareRecord && <div className="qc-record" data-saved={saved}>
          <label>{l("Operator","操作员")}<input maxLength={QC_TEXT_LIMIT} value={operator} disabled={locked}
            onChange={e=>setOperator(e.target.value)} /></label>
          <label>{l("Batch","批次")}<input maxLength={QC_TEXT_LIMIT} value={batch} disabled={locked}
            onChange={e=>setBatch(e.target.value)} /></label>
          {!!lots.length && <select className="smart-use-lot" value="" disabled={locked}
            title={l("Use a recorded lot ID as the batch label","用样本上记录的试剂批号填写批次")}
            aria-label={l("Use sample lot as batch","按样本批号填写批次")}
            onChange={e=>setBatch(lots[Number(e.target.value)].id)}>
            <option disabled value="">{l("Use lot","选批号")}</option>
            {lots.map((lot,i)=><option key={i} value={i}>{lot.type===qcParticles?l("QC particles","质控微球"):lot.type} · {lot.id}{lot.expires && " · "+lot.expires}</option>)}
          </select>}
          <label><input type="checkbox" checked={autoSave} disabled={locked||saved}
            onChange={e=>setAutoSave(e.target.checked)} />{l("Record on apply","应用时记录")}</label>
          <button type="button" className="button" data-record-qc="" disabled={locked||saved}
            title={l("Keep a summary with the project without creating populations","将摘要保留在项目中，不创建群体")}
            onClick={()=>{try{prepare()?.();}catch(cause){noteFailure(cause);}}}>
            <Save size={13}/>{saved?l("Recorded","已记录"):l("Record only","仅记录")}
          </button>
        </div>}
        {current?.error && <p role="alert">{diagnostic(current.error)}</p>}
        {report &&
          (isQc ? (
            <QcResult style={reviewStyle} report={report} qcReport={qcReport} sample={sample} />
          ) : (
            <CompResult report={report} style={reviewStyle} sample={sample.name}
              source={label(comp.source)} target={label(comp.target)}
              gate={sample.gates.find(g=>g.id===comp.anchor_gate_id)?.name ?? ""}/>
          ))}
        {isQc && sample.gates.length > 4094 && <p role="alert">{diagnostic("smart.diagnostic19")}</p>}
        {exportError && <p role="alert">{exportError}</p>}
        <details className="smart-details">
          <summary>{l("Method & limitations", "方法与限制")}</summary>
          {report && (
            <p>
              {report.method} ·{" "}
              {report.input_basis === "fcs_import_basis"
                ? l("FCS import basis", "FCS 导入基准")
                : l("Original events", "原始事件")}{" "}
              · {sample.id}
            </p>
          )}
          <p>
            {isQc
              ? l(
                  "Signals are checked in acquisition order. Population shifts can mimic drift. Flags do not classify debris or doublets.",
                  "按采集顺序检查信号。群体比例变化可能类似采集漂移，标记不能用于判别碎片或双细胞。",
                )
              : l(
                  "Low intensity alone cannot establish negativity. The fit holds all other coefficients fixed. A limit of 0.05 allows a change of five percentage points.",
                  "仅凭低信号不能判定阴性。拟合时固定其他系数。调整上限 0.05 对应 5 个百分点。",
                )}
          </p>
          {report?.warnings.map((w, i) => (
            <p key={i}>{diagnostic(w)}</p>
          ))}
          <p>
            {isQc
              ? l(
                  "Both populations are saved in the project. Choose them in the population selector for statistics and FCS export. Use Undo edit to reverse.",
                  "两个群体随项目保存。选择群体可查看统计并导出 FCS，使用「撤销编辑」可恢复。",
                )
              : l(
                  "Use Compensation undo to restore the previous matrix.",
                  "使用「撤销补偿」可恢复之前的矩阵。",
                )}
          </p>
        </details>
        {matrixLinks}
        {isQc && report && (
          <p className="muted">
            {l(
              "Creates Good and Flagged populations and displays Good on the active plot. All events are retained.",
              "创建良好和标记群体，当前图切换至良好群体。保留全部原始事件。",
            )}
          </p>
        )}
        <footer className="modal-footer">
          {report && (
            <button
              type="button"
              className="button"
              disabled={locked}
              onClick={() => bridge.downloadSmartReport(report)}
              title={l("Report and provenance", "报告与来源记录")}
            >
              <Download size={13} />
              {isQc?l("Full JSON","明细 JSON"):"JSON"}
            </button>
          )}
          {qcReport && (
            <button
              type="button"
              className="button"
              disabled={locked}
              onClick={() =>
                void bridge.downloadQcEvents(qcReport).catch((err) => setExportError(diagnostic(message(err))))
              }
            >
              <Download size={13} />
              {l("Event CSV", "事件 CSV")}
            </button>
          )}
          {current?.error && (
            <button type="button" className="button" disabled={locked} onClick={() => setAttempt((n) => n + 1)}>
              <RotateCw size={13} />
              {l("Retry", "重试")}
            </button>
          )}
          <span className="smart-spacer" />
          <button type="button" className="button" disabled={locked} onClick={onClose}>
            {l("Cancel", "取消")}
          </button>
          <button
            type="button"
            className="button primary"
            disabled={locked || !ready}
            onClick={() => void apply()}
          >
            {applying
              ? l("Applying…", "正在应用…")
              : isQc
                ? l("Create populations", "创建群体")
                : l("Apply adjustment", "应用调整")}
          </button>
        </footer>
      </section>
    </div>
  );
}

function QcResult({
  style, report,
  qcReport,
  sample,
}: {
  report: SmartReport;
  style: ReviewStyle;
  qcReport?: QcReasonReport;
  sample: Sample;
}) {
  const l = useLabels();
  const reasonDetails = useRef<HTMLDetailsElement>(null);
  const [event, setEvent] = useState("1");
  const labels = [
    l("Nonfinite signal / time", "非有限信号或时间"),
    l("Detector limit", "检测器上限"),
    l("Unstable signal", "信号不稳定"),
    l("Time / rate", "时间或速率"),
  ];
  const share = (n: number) => formatEventShare(n, sample.events);
  return (
    <section className="smart-report">
      <div className="smart-summary" role="status">
        <span>
          {l("Good", "良好")} <b>{count(report.good)}</b> · {share(report.good!)}
        </span>
        <span>
          {l("Flagged", "标记")} <b>{count(report.flagged)}</b> · {share(report.flagged!)}
        </span>
      </div>
      {(report.flagged ?? 0) / sample.events > 0.25 && (
        <p role="alert">
          {l("Over 25% flagged. Review the windows and threshold.", "标记超过 25%，请复核窗口和阈值。")}
        </p>
      )}
      {!!report.windows?.length && <QcTimeline style={style} windows={report.windows} sample={sample}
        reasons={qcReport?.reason_ranges}
        inspect={qcReport ? ordinal=>{
          setEvent(String(ordinal));
          const details=reasonDetails.current;
          if(!details)return;
          details.open=true;
          requestAnimationFrame(()=>details.querySelector<HTMLInputElement>("input")?.focus());
        } : undefined}/>}
      <details ref={reasonDetails}>
        <summary>{l("Flag reasons & event lookup", "标记原因与事件查询")}</summary>
        <div className="smart-counts">
          {report.reason_counts?.map((n, i) => (
            <span key={i}>
              {labels[i]} <b>{count(n)}</b>
            </span>
          ))}
        </div>
        <p className="muted">
          {l(
            "Reasons may overlap. Event numbers start at 1 in the viewer and 0 in the CSV.",
            "原因可重叠。界面事件从 1 编号，CSV 从 0 编号。",
          )}
        </p>
        {qcReport && <EventLookup qc={qcReport} labels={labels} event={event} setEvent={setEvent} />}
      </details>
    </section>
  );
}

function EventLookup({ qc, labels, event, setEvent }: {
  qc: QcReasonReport; labels: string[]; event:string; setEvent:(value:string)=>void;
}) {
  const l = useLabels();
  const number = Number(event);
  const reason =
    Number.isSafeInteger(number) && number >= 1 && number <= qc.events ? qcReasonAt(qc, number - 1) : null;
  return (
    <div className="smart-fields">
      <label>
        {l("Event", "事件")}
        <NumberField
          precision={0}
          aria-label={l("QC event number", "事件编号")}
          min={1}
          max={qc.events}
          value={event}
          onChange={(e) => setEvent(e.target.value)}
        />
      </label>
      <output>
        {reason === null
          ? l("Enter a valid event number.", "请输入有效的事件编号。")
          : reason === 0
            ? l("No QC flags", "无质控标记")
            : labels.filter((_, i) => reason & (1 << i)).join(" · ")}
      </output>
    </div>
  );
}

function CompResult({ report, style, sample, source, target, gate }: {
  report: SmartReport; style: ReviewStyle; sample:string; source:string; target:string; gate:string;
}) {
  const l = useLabels();
  const points = report.preview ?? [];
  const pair = [String(report.baseline! * 100), String(report.suggested! * 100)];
  return (
    <div className="smart-report">
      <div className="smart-summary" role="status">
        <span>
          {l("Spillover", "溢出比例")}{" "}
          <b>
            {formatFieldValue(pair[0], pair[1])}% → {formatFieldValue(pair[1], pair[0])}%
          </b>
        </span>
        <span>
          {l("Anchor events", "阴性群体事件")} <b>{count(report.anchor_events)}</b>
        </span>
      </div>
      {!report.applicable && (
        <p role="alert">
          {report.bound_hit
            ? l("Adjustment limit reached. No change available.", "已达到调整上限，无法应用。")
            : l(
                "Unstable estimate or insufficient validation improvement. No change available.",
                "估计不稳定或验证集改善不足，无法应用。",
              )}
        </p>
      )}
      {!!points.length && <ResidualChart style={style} name={sample + " - SmartComp - " + source + " - " + target}
        scene={residualScene(style.format, points,
          [sample, gate, source + " → " + target,
            report.applicable ? l("Preview", "预览") : l("Preview only · unavailable", "仅预览 · 无法应用"),
            "n = " + count(points.length)].join(" · "),
          [l("Before","调整前")+" · "+formatFieldValue(pair[0],pair[1])+"%",
           l("Suggested","建议结果")+" · "+formatFieldValue(pair[1],pair[0])+"%"],
          source, l("Residual", "残差"))}
        caption={l("Residual vs source · ","残差与来源信号 · ")+count(points.length)+l(" preview events"," 个预览事件")}/>}
      <details>
        <summary>
          {l("Validation", "验证结果")} · {count(report.validation_events)} {l("held-out events", "个留出事件")}
        </summary>
        <table>
          <tbody>
            <tr>
              <th>{l("Training events", "训练事件")}</th>
              <td>{count(report.training_events)}</td>
            </tr>
            <tr>
              <th>{l("Conditional bootstrap interval (ratio)", "条件自助抽样区间（比值）")}</th>
              <td>
                {report.conditional_bootstrap_interval?.map((v) => formatNumber(v, 4)).join(" – ") ?? "—"}
              </td>
            </tr>
            <tr>
              <th>{l("Held-out residual slope", "留出事件残差斜率")}</th>
              <td>
                {formatNumber(report.heldout_residual_before, 4)} →{" "}
                {formatNumber(report.heldout_residual_after, 4)}
              </td>
            </tr>
            <tr>
              <th>{l("Matrix condition number", "矩阵条件数")}</th>
              <td>{formatNumber(report.condition_inf)}</td>
            </tr>
          </tbody>
        </table>
      </details>
    </div>
  );
}
