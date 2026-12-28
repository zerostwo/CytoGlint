import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Activity,
  FileDown,
  FileUp,
  FolderOpen,
  Pencil,
  Printer,
  Redo2,
  RotateCcw,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { useI18n } from "./i18n";
import { formatNumber } from "./display-number";
import type { Workspace } from "./types";
import type { useQcReports } from "./useQcReports";
import {
  filterQcHistory,
  importQcHistory,
  qcHistoryCsv,
  qcMatches,
  qcTrend,
  saveQcHistory,
  QC_MAX_ROWS,
  QC_NOTE_LIMIT,
  QC_TEXT_LIMIT,
  type QcEntry,
  type QcMetric,
} from "./qc-history";
import { InstrumentQcReports, ReportSource } from "./InstrumentQcReports";
import "./styles/QcReports.css";

type Props = {
  history: ReturnType<typeof useQcReports>;
  workspace: Workspace;
  replace: (rows: QcEntry[]) => void;
  onView: (entry: QcEntry, recheck: boolean) => Promise<boolean>;
  close: () => void;
};
type L = (en: string, cn: string) => string;
const n = (value: number) => formatNumber(value, 0);
const pct = (value: number) => formatNumber(value) + "%";
const when = (entry: QcEntry) => {
  const d = new Date(entry.createdAt);
  const pad = (v: number) => String(v).padStart(2, "0");
  return (
    d.getFullYear() +
    "-" +
    pad(d.getMonth() + 1) +
    "-" +
    pad(d.getDate()) +
    " " +
    pad(d.getHours()) +
    ":" +
    pad(d.getMinutes()) +
    ":" +
    pad(d.getSeconds())
  );
};
const info = (e: QcEntry) => ({ operator: e.operator, batch: e.batch, note: e.note });
function saveFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export default function QcReports(props: Props) {
  return props.history.instrumentOpen
    ? <InstrumentQcReports history={props.history} close={props.close} />
    : <SampleReports {...props} />;
}

function SampleReports({ history, workspace, replace, onView, close }: Props) {
  const { locale } = useI18n(),
    zh = locale === "zh-CN";
  const l: L = (en, cn) => (zh ? cn : en);
  const dialog = useRef<HTMLDialogElement>(null),
    file = useRef<HTMLInputElement>(null);
  const { rows, previous, next } = history;
  const [from, start] = useState(""),
    [to, end] = useState(""),
    [batch, lot] = useState("");
  const [query, search] = useState(""),
    [id, select] = useState<string>();
  const [error, fail] = useState(""),
    [message, say] = useState("");
  const [action, edit] = useState<"edit" | "delete">(),
    [busy, lock] = useState(false);
  const [trends, trend] = useState(false);
  const [draft, write] = useState({ operator: "", batch: "", note: "" });
  const filtered = useMemo(() => {
    if (from && to && from > to) return [];
    const term = query.trim().toLowerCase();
    return filterQcHistory(rows, {
      from: from || undefined,
      to: to || undefined,
      batch: batch || undefined,
    }).filter(
      (e) =>
        !term ||
        [e.operator, e.sourceName, e.sampleName, e.note, e.sampleId].some((s) =>
          s.toLowerCase().includes(term),
        ),
    );
  }, [rows, query, batch, from, to]);
  const current = filtered.find((e) => e.id === id) ?? filtered[0];
  const bound =
    current && !current.imported && workspace.samples.filter((s) => qcMatches(current, s)).length === 1;
  const batches = [...new Set(rows.map((e) => e.batch).filter(Boolean))].sort();
  const blocked = busy || !!action;
  const clear = () => {
    search("");
    start("");
    end("");
    lot("");
  };
  const reset = () => {
    fail("");
    say("");
  };
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  function dismiss() {
    if (busy) return;
    if (action) {
      edit(undefined);
      reset();
    } else close();
  }
  function change(value: QcEntry[], focus?: string) {
    reset();
    try {
      replace(value);
      edit(undefined);
      if (focus) select(focus);
      if (batch && !value.some((e) => e.batch === batch)) lot("");
      return true;
    } catch (e) {
      fail(
        String(e).includes("1 MiB")
          ? l(
              "Project settings exceed 1 MiB. Export and remove older reports.",
              "项目设置超过 1 MiB，请先导出并移除旧报告。",
            )
          : l("Check the report fields and size.", "请检查记录内容和大小。"),
      );
      return false;
    }
  }
  async function read(f: File) {
    reset();
    lock(true);
    try {
      if (f.size > 1024 * 1024) throw Error();
      const value = importQcHistory(JSON.parse(await f.text()), rows);
      const added = value.length - rows.length;
      if (!added) say(l("Already in history", "报告已存在"));
      else if (change(value, value[rows.length].id)) {
        clear();
        say(l("Imported ", "已导入 ") + added);
      }
    } catch {
      fail(
        l(
          "Use a valid QC history JSON up to 1 MiB. Conflicting reports are rejected.",
          "请导入不超过 1 MiB 的质控历史 JSON。冲突的记录无法导入。",
        ),
      );
    } finally {
      lock(false);
    }
  }
  async function jump(recheck: boolean) {
    reset();
    lock(true);
    try {
      if (!(await onView(current, recheck))) throw Error();
    } catch {
      fail(l("Source sample is no longer available.", "找不到对应的原样本。"));
    } finally {
      lock(false);
    }
  }
  function exportCsv(selection: QcEntry[]) {
    try {
      const data = qcHistoryCsv(selection, zh);
      saveFile(
        new Blob([data.startsWith("\uFEFF") ? "" : "\uFEFF", data], { type: "text/csv;charset=utf-8" }),
        selection.length === 1 ? "SmartQC-" + when(selection[0]).replace(/\D/g, "") + ".csv" : "SmartQC.csv",
      );
    } catch {
      fail(l("Too many different channels. Narrow the selection.", "通道种类过多，请缩小选择范围。"));
    }
  }
  const title = l("QC reports", "质控报告");
  const invalid = !!(from && to && from > to);
  return createPortal(
    <dialog
      className="ff-preferences qc-reports"
      data-source="smart"
      aria-labelledby="qr-title"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (!blocked && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p" && current) {
          e.preventDefault();
          window.print();
        }
      }}
    >
      <header>
        <Activity size={15} />
        <strong id="qr-title">{title}</strong>
        <ReportSource history={history} l={l} disabled={blocked}/><i />
        <button onClick={dismiss} disabled={busy} aria-label={l("Close", "关闭")}>
          <X size={15} />
        </button>
      </header>
      <fieldset className="qr-query" disabled={blocked}>
        <label>
          {l("From", "起始")}
          <input type="date" value={from} onChange={(e) => start(e.target.value)} />
        </label>
        <label>
          {l("To", "截止")}
          <input type="date" value={to} onChange={(e) => end(e.target.value)} />
        </label>
        <label>
          {l("Batch", "批次")}
          <select value={batch} onChange={(e) => lot(e.target.value)}>
            <option value="">{l("All", "全部")}</option>
            {batches.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </label>
        <input
          type="search"
          placeholder={l("Sample, operator or note", "样本、操作员或备注")}
          aria-label={l("Find report", "搜索报告")}
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <button
          title={l("Reset filters", "重置筛选")}
          aria-label={l("Reset filters", "重置筛选")}
          onClick={clear}
        >
          <RotateCcw size={13} />
        </button>
      </fieldset>
      <section className="qr-body">
        <aside>
          <b>
            {l("Report time", "报告时间")} · {n(filtered.length)} / {n(rows.length)}
          </b>
          <section
            role="listbox"
            aria-label={title}
            className="qr-list"
            onKeyDown={(e) => {
              if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key) || blocked) return;
              e.preventDefault();
              const i = filtered.indexOf(current);
              const j =
                e.key === "Home"
                  ? 0
                  : e.key === "End"
                    ? filtered.length - 1
                    : i + (e.key === "ArrowDown" ? 1 : -1);
              if (filtered[j]) {
                select(filtered[j].id);
                e.currentTarget.querySelectorAll("button")[j]?.focus();
              }
            }}
          >
            {filtered.map((e) => (
              <button
                key={e.id}
                role="option"
                aria-selected={e.id === current.id}
                disabled={blocked}
                tabIndex={e.id === current.id ? 0 : -1}
                onClick={() => {
                  select(e.id);
                  reset();
                }}
                title={[e.sourceName, e.batch, e.operator].filter(Boolean).join(" · ")}
              >
                <strong>{e.sampleName}</strong>
                <span>{pct((e.flagged * 100) / e.events)}</span>
                <small>
                  {when(e)}
                  {e.batch ? " · " + e.batch : ""}
                  {e.imported ? l(" · Imported", " · 导入") : ""}
                </small>
              </button>
            ))}
          </section>
        </aside>
        <main>
          {!current ? (
            <section className="qr-empty">
              {invalid
                ? l("Check the date range.", "请检查起止日期。")
                : rows.length
                  ? l("No matching reports.", "没有匹配的报告。")
                  : l(
                      "Run Sample QC (Alt+J) or import QC history.",
                      "运行样本质控（Alt+J）或导入质控历史。",
                    )}
            </section>
          ) : (
            <>
              <nav>
                <button aria-pressed={!trends} disabled={blocked} onClick={() => trend(false)}>
                  {l("Report", "报告")}
                </button>
                <button aria-pressed={trends} disabled={blocked} onClick={() => trend(true)}>
                  {l("Trend", "趋势")}
                </button>
                <i />
                <button
                  disabled={blocked}
                  onClick={() => {
                    write(info(current));
                    edit("edit");
                    reset();
                  }}
                >
                  <Pencil size={12} />
                  {l("Notes", "备注")}
                </button>
                <button disabled={blocked} onClick={() => exportCsv([current])}>
                  <FileDown size={13} />
                  CSV
                </button>
                <button disabled={blocked} onClick={() => window.print()}>
                  <Printer size={13} />
                  {l("Print", "打印")}
                </button>
                <button
                  disabled={blocked}
                  onClick={() => {
                    edit("delete");
                    reset();
                  }}
                  aria-label={l("Remove report", "移除报告")}
                >
                  <Trash2 size={13} />
                </button>
              </nav>
              <article>
                <section className="qr-heading">
                  <strong>{current.sampleName}</strong>
                  <span>
                    {when(current)} · {current.imported ? l("Imported", "导入") : l("Project", "项目")}
                  </span>
                </section>
                {action === "delete" ? (
                  <section className="qr-confirm">
                    {l("Remove this report from the project?", "从项目移除这条报告？")}
                    <button onClick={dismiss}>{l("Cancel", "取消")}</button>
                    <button className="qr-primary" onClick={() => change(rows.filter((e) => e !== current))}>
                      {l("Remove", "移除")}
                    </button>
                  </section>
                ) : action === "edit" ? (
                  <form
                    className="qr-edit"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const updated = {
                        ...current,
                        operator: draft.operator.trim(),
                        batch: draft.batch.trim(),
                        note: draft.note.trim(),
                      };
                      if (
                        change(
                          rows.map((entry) => (entry === current ? updated : entry)),
                          current.id,
                        )
                      )
                        clear();
                    }}
                  >
                    <label>
                      {l("Operator", "操作员")}
                      <input
                        autoFocus
                        value={draft.operator}
                        maxLength={QC_TEXT_LIMIT}
                        onChange={(e) => write({ ...draft, operator: e.target.value })}
                      />
                    </label>
                    <label>
                      {l("Batch", "批次")}
                      <input
                        value={draft.batch}
                        maxLength={QC_TEXT_LIMIT}
                        onChange={(e) => write({ ...draft, batch: e.target.value })}
                      />
                    </label>
                    <label>
                      {l("Notes", "备注")}
                      <textarea
                        value={draft.note}
                        maxLength={QC_NOTE_LIMIT}
                        rows={5}
                        onChange={(e) => write({ ...draft, note: e.target.value })}
                      />
                    </label>
                    <section>
                      <button type="button" onClick={dismiss}>
                        {l("Cancel", "取消")}
                      </button>
                      <button className="qr-primary">{l("Save", "保存")}</button>
                    </section>
                  </form>
                ) : (
                  <>
                    <section className="qr-meta">
                      {l("Operator", "操作员")} {current.operator || "—"} · {l("Batch", "批次")}{" "}
                      {current.batch || "—"}
                    </section>
                    {trends ? (
                      <Trend rows={filtered} current={current} l={l} pick={select} />
                    ) : (
                      <Summary entry={current} l={l} />
                    )}
                    {current.note && (
                      <section className="qr-note">
                        <b>{l("Notes", "备注")}</b> {current.note}
                      </section>
                    )}
                    <section className="qr-meta">
                      {current.method} · {current.sourceName} · {current.sampleId}
                    </section>
                  </>
                )}
              </article>
              <nav className="qr-open">
                <button disabled={!bound || blocked} onClick={() => void jump(false)}>
                  <FolderOpen size={13} />
                  {l("Open sample", "打开样本")}
                </button>
                <button disabled={!bound || blocked} onClick={() => void jump(true)}>
                  <Activity size={13} />
                  {l("Review with saved settings", "按原设置复查")}
                </button>
                {!bound && <span>{l("Summary only", "仅摘要")}</span>}
              </nav>
            </>
          )}
        </main>
      </section>
      {(error || message) && (
        <section className="qr-message" role={error ? "alert" : "status"}>
          {error || message}
        </section>
      )}
      <footer>
        <input
          type="file"
          accept=".json,application/json"
          ref={file}
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void read(f);
          }}
        />
        <button
          title={l("Import compact history from Export JSON", "从本页的导出 JSON 载入历史摘要")}
          disabled={blocked || rows.length >= QC_MAX_ROWS}
          onClick={() => file.current?.click()}
        >
          <FileUp size={13} />
          {l("Import JSON", "导入 JSON")}
        </button>
        <button
          disabled={blocked || !current}
          onClick={() => {
            const saved = saveQcHistory(filtered);
            saveFile(
              new Blob([JSON.stringify(saved)], { type: "application/json" }),
              "CytoGlint-QC-history.json",
            );
          }}
        >
          <FileDown size={13} />
          {l("Export JSON", "导出 JSON")}
        </button>
        <button disabled={blocked || !current} onClick={() => exportCsv(filtered)}>
          <FileDown size={13} />
          {l("Filtered CSV", "筛选结果 CSV")}
        </button>
        <i />
        <button disabled={blocked || (!previous && !next)} onClick={() => change((previous ?? next)!)}>
          {next ? <Redo2 size={13} /> : <Undo2 size={13} />}
          {next ? l("Redo", "重做") : l("Undo", "撤销")}
        </button>
        <button className="qr-primary" disabled={busy} onClick={dismiss}>
          {action ? l("Back", "返回") : l("Close", "关闭")}
        </button>
      </footer>
    </dialog>,
    document.body,
  );
}

function Summary({ entry: e, l }: { entry: QcEntry; l: L }) {
  const labels = [
    l("Nonfinite", "非有限值"),
    l("Detector limit", "检测器上限"),
    l("Signal drift", "信号不稳定"),
    l("Time / rate", "时间或速率"),
  ];
  const events = [l("All events", "全部事件"), l("Good", "良好"), l("Flagged", "标记")];
  const t = e.options.time;
  return (
    <>
      <section className="qr-totals">
        {[e.events, e.good, e.flagged].map((v, i) => (
          <span key={i}>
            {events[i]}
            <strong>{n(v)}</strong>
            {i > 0 && <small>{pct((v * 100) / e.events)}</small>}
          </span>
        ))}
      </section>
      <section className="qr-meta">
        {n(e.windows)} {l("windows", "个窗口")} · {n(e.options.window)} {l("events/window", "事件/窗")} ·{" "}
        {l("Threshold", "阈值")} {formatNumber(e.options.threshold)}
      </section>
      <table>
        <thead>
          <tr>
            <th>{l("Reason · may overlap", "原因 · 可重叠")}</th>
            <th>{l("Events", "事件")}</th>
            <th>%</th>
          </tr>
        </thead>
        <tbody>
          {e.reasons.map((v, i) => (
            <tr key={i}>
              <td>{labels[i]}</td>
              {i === 3 && t === null ? (
                <td colSpan={2}>{l("Not tested", "未检测")}</td>
              ) : (
                <>
                  <td>{n(v)}</td>
                  <td>{pct((v * 100) / e.events)}</td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      <table>
        <thead>
          <tr>
            <th>{l("Channel", "通道")}</th>
            <th>{l("Flagged windows", "异常窗口")}</th>
            <th>%</th>
          </tr>
        </thead>
        <tbody>
          {e.signals.map(({ index, flagged }) => {
            const c = e.channels[index];
            return (
              <tr key={index}>
                <td>
                  {c.name}
                  {c.label && c.label !== c.name ? " · " + c.label : ""}
                </td>
                <td>{n(flagged)}</td>
                <td>{pct((flagged * 100) / e.windows)}</td>
              </tr>
            );
          })}
          {t !== null && e.rateWindows !== null && (
            <tr>
              <td>
                {e.channels[t].name} · {l("Rate", "速率")}
              </td>
              <td>{n(e.rateWindows)}</td>
              <td>{pct((e.rateWindows * 100) / e.windows)}</td>
            </tr>
          )}
        </tbody>
      </table>
      {e.flagged / e.events > 0.25 && (
        <p className="qr-warn">
          {l("Over 25% flagged. Review windows and thresholds.", "标记超过 25%，请复核窗口和阈值。")}
        </p>
      )}
    </>
  );
}

function Trend({
  rows,
  current,
  l,
  pick,
}: {
  rows: QcEntry[];
  current: QcEntry;
  l: L;
  pick: (id: string) => void;
}) {
  const [selected, choose] = useState("flagged");
  const choices: [string, string, QcMetric][] = [
    ["flagged", l("Flagged events", "标记事件"), "flagged"],
    ["good", l("Good events", "良好事件"), "good"],
  ];
  if (current.rateWindows !== null)
    choices.push(["rate", l("Rate · flagged windows", "速率 · 异常窗口"), "rate"]);
  for (const s of current.signals) {
    const name = current.channels[s.index].name;
    if (current.channels.filter((c) => c.name === name).length !== 1) continue;
    choices.push(["ch-" + name, name + " · " + l("flagged windows", "异常窗口"), s.index]);
  }
  const [key, name, metric] = choices.find((o) => o[0] === selected) ?? choices[0];
  const { points, mean, sd } = useMemo(() => qcTrend(rows, current, metric), [rows, current, metric]);
  const count = points.length;
  const levels =
    mean === null ? [] : (sd ? [-3, -2, -1, 0, 1, 2, 3] : [0]).map((z) => ({ z, v: mean + z * (sd ?? 0) }));
  const values = points.map((p) => p.value);
  const lower = Math.min(...values, ...levels.map((p) => p.v)),
    upper = Math.max(...values, ...levels.map((p) => p.v));
  const padding = Math.max((upper - lower) * 0.1, upper === lower ? 1 : 0.01);
  const bottom = Math.max(0, lower - padding),
    top = Math.min(100, upper + padding);
  const y = (v: number) => 16 + (184 * (top - v)) / (top - bottom);
  const x = (i: number) => (count === 1 ? 278 : 65 + (420 * i) / (count - 1));
  const label = (i: number) => when(points[i].entry);
  return (
    <>
      <section className="qr-metric">
        <select
          aria-label={l("Trend metric", "趋势指标")}
          value={key}
          onChange={(e) => choose(e.target.value)}
        >
          {choices.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <b>{name} (%)</b>
        <span>
          n = {count} / {rows.length}
        </span>
        <span>
          {l("Mean", "均值")} {mean === null ? "—" : pct(mean)}
        </span>
        <span>SD {sd === null ? "—" : pct(sd)}</span>
      </section>
      {count > 0 ? (
        <svg
          viewBox="0 0 554 238"
          role="group"
          aria-label={l("Trend by report time", "按报告时间排序的趋势")}
          className="qr-trend"
        >
          <rect x="59" y="16" width="432" height="184" fill="#fff" stroke="#c4d3dd" />
          {[top, (top + bottom) / 2, bottom].map((v, i) => (
            <text key={i} x="55" y={y(v) + 4} textAnchor="end">
              {formatNumber(v, 3)}
            </text>
          ))}
          {levels.map(
            ({ z, v }) =>
              v >= bottom &&
              v <= top && (
                <g key={z} data-sd={z}>
                  <line
                    x1="59"
                    x2="491"
                    y1={y(v)}
                    y2={y(v)}
                    stroke={z === 0 ? "#12776e" : Math.abs(z) >= 2 ? "#c37e32" : "#a4b9cb"}
                    strokeDasharray={z ? "4 3" : undefined}
                  />
                  <text x="495" y={y(v) + 4}>
                    {z === 0 ? l("Mean", "均值") : (z > 0 ? "+" : "") + z + " SD"}
                  </text>
                </g>
              ),
          )}
          <polyline
            fill="none"
            stroke="#1865ae"
            strokeWidth="1.8"
            points={points.map(({ value }, i) => x(i) + "," + y(value)).join(" ")}
          />
          {points.map(({ entry, value }, i) => {
            const text = entry.sampleName + " · " + when(entry) + " · " + pct(value);
            return (
              <circle
                key={entry.id}
                cx={x(i)}
                cy={y(value)}
                r={entry === current ? 5.5 : 3.5}
                role="button"
                aria-label={text}
                aria-pressed={entry === current}
                tabIndex={0}
                fill={entry === current ? "#007765" : "#1865ae"}
                stroke="white"
                onClick={() => pick(entry.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    pick(entry.id);
                  }
                }}
              >
                <title>{text}</title>
              </circle>
            );
          })}
          <text x="59" y="219">
            {label(0)}
          </text>
          {count > 1 && (
            <text x="491" y="219" textAnchor="end">
              {label(count - 1)}
            </text>
          )}
        </svg>
      ) : (
        <p>{l("No matching measurements", "没有可比的测量结果")}</p>
      )}
      <section className="qr-meta">
        {l(
          "Same batch, channel settings, window and threshold. Observed mean and sample SD. Not an instrument QC result.",
          "同批次、通道设置、窗口与阈值。均值和样本标准差取自所选记录，不能用于判断仪器是否合格。",
        )}
      </section>
      <table className="qr-points">
        <thead>
          <tr>
            <th>{l("Report time", "报告时间")}</th>
            <th>{l("Sample", "样本")}</th>
            <th>%</th>
          </tr>
        </thead>
        <tbody>
          {points.map(({ entry, value }) => (
            <tr key={entry.id} aria-current={entry === current}>
              <td>
                <button onClick={() => pick(entry.id)}>{when(entry)}</button>
              </td>
              <td>{entry.sampleName}</td>
              <td>{pct(value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
