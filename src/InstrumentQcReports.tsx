import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Activity, FileDown, FileUp, MessageSquare, Pencil, Printer, RotateCcw, Trash2, X } from "lucide-react";
import { useI18n } from "./i18n";
import { formatNumber } from "./display-number";
import type { useQcReports } from "./useQcReports";
import { useInstrumentData } from "./InstrumentData";
import {
  channelKey,
  instrumentCsv,
  instrumentCsvName,
  instrumentHeader,
  instrumentQuery,
  instrumentSeries,
  instrumentStats,
  trendEndpoints,
  trendPrecision,
  MAX_QC_BYTES,
  mergeInstrumentRuns,
  readInstrumentCsv,
  REVIEW_LIMIT,
  runKey,
  type InstrumentReport,
  type BeadReading,
} from "./instrument-qc";
import "./styles/QcReports.css";
import "./styles/InstrumentQcReports.css";

type Label = (en: string, cn: string) => string;
type History = ReturnType<typeof useQcReports>;

export function ReportSource({ history, l, disabled }: { history: History; l: Label; disabled: boolean }) {
  return (
    <select
      className="qr-source"
      value={history.instrumentOpen ? "instrument" : "smart"}
      disabled={disabled}
      aria-label={l("Report source", "报告来源")}
      onChange={(e) => (e.target.value === "instrument" ? history.showInstrument() : history.show(true))}
    >
      <option value="smart">{l("SmartQC · Samples", "SmartQC · 样本")}</option>
      <option value="instrument">{l("Instrument QC", "仪器质控")}</option>
    </select>
  );
}
const blankQuery = { from: "", to: "", lot: "", serial: "", query: "" };
function download(body: string, name: string) {
  const url = URL.createObjectURL(new Blob([body], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name + ".csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
const n = (v: number | null) => formatNumber(v, v !== null && Number.isInteger(v) ? 0 : 2);
const cv = (v: number | null) => (v === null ? "—" : formatNumber(v) + "%");
function status(value: string, l: Label) {
  const kind = /^(pass(ed)?|通过|合格)$/i.test(value)
    ? "passed"
    : /^(failed|fail|未通过|不合格)$/i.test(value)
      ? "failed"
      : "other";
  return (
    <span className="iq-status" data-result={kind}>
      {value || l("Unknown", "未知")}
    </span>
  );
}
function readError(cause: unknown, l: Label) {
  const reason = cause instanceof Error ? cause.message : "";
  switch (reason) {
    case "empty":
      return l(
        "The file is empty. Choose a CSV or TSV with a header and QC data.",
        "文件为空。请选择包含表头和质控数据的 CSV 或 TSV 文件。",
      );
    case "no-data":
      return l(
        "Header found, but no QC data. Add at least one channel row below the header, then import again.",
        "已识别表头，但没有质控数据。请在表头下填写至少一行通道数据后再导入。",
      );
    case "columns":
      return l(
        "Required fields are missing. Check test date, instrument serial number, lot ID, parameter, CV and MFI.",
        "缺少必填字段。请核对测试日期、仪器序列号、批号、通道、CV 和 MFI。",
      );
    case "date":
      return l("Invalid test date. Use YYYY-MM-DD HH:MM:SS.", "测试日期无效。请用 YYYY-MM-DD HH:MM:SS。");
    case "number":
      return l("Check measurement values and separators.", "请核对数值和分隔符。");
    case "conflict":
      return l("Conflicting run or repeated channel. No changes.", "记录冲突或通道重复，未导入。");
    case "header":
      return l(
        "Check date, serial, lot and channel headings against the CSV template.",
        "请按 CSV 模板核对日期、仪器序列号、批号和通道表头。",
      );
    case "size":
      return l(
        "Limit 4 MiB, 800 reports and 12,000 channels per session.",
        "本次会话上限 4 MiB、800 份报告和 12,000 条通道记录。",
      );
    default:
      return l("Check CSV structure and encoding.", "请检查 CSV 结构和编码。");
  }
}
export function InstrumentQcReports({ history, close, standalone }: {
  history: History; close: () => void; standalone?: boolean;
}) {
  const { locale } = useI18n();
  const l: Label = (en, cn) => (locale === "zh-CN" ? cn : en);
  const dialog = useRef<HTMLDialogElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const content = useRef<HTMLElement>(null);
  const rows = history.instruments;
  const [filter, setFilter] = useState(blankQuery);
  const [selected, pick] = useState("");
  const [channel, choose] = useState("");
  const [trend, showTrend] = useState(false);
  const [messageOpen, showMessage] = useState(false);
  const [mode, setMode] = useState<"edit" | "remove" | "busy">();
  const [note, write] = useState("");
  const [error, fail] = useState("");
  const [notice, say] = useState("");
  const busy = mode === "busy";
  const filtered = useMemo(() => instrumentQuery(rows, filter), [rows, filter]);
  const current = filtered.find((r) => runKey(r) === selected) ?? filtered[0];
  const invalid = filter.from && filter.to && filter.from > filter.to;
  const labels = (k: "lot" | "serial") => [...new Set(rows.map((r) => r[k]))].sort();
  const reset = () => {
    fail("");
    say("");
  };
  const data = useInstrumentData(current, history, !!mode, l, fail, reset);
  const blocked = !!mode || data.blocked;
  const filterBy = (next: Partial<typeof filter>) => {
    setFilter({ ...filter, ...next });
    reset();
  };
  const select = (r: InstrumentReport) => {
    pick(runKey(r));
    reset();
  };
  function dismiss() {
    if (busy) return;
    if (data.blocked) return data.cancel();
    if (mode) {
      setMode(undefined);
      reset();
    } else close();
  }
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  useLayoutEffect(() => {
    showMessage(false);
    if (current)
      dialog.current?.querySelector(".qr-list [aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [current]);
  useLayoutEffect(() => {
    content.current?.scrollTo(0, 0);
  }, [mode, trend, current, data.blocked]);
  function annotate() {
    if (!current) return;
    const replacement = { ...current, review: note.trim() };
    const next = rows.map((r) => (r === current ? replacement : r));
    try {
      if (/[\p{Cc}\p{Cf}\p{Cs}]/u.test(note.replace(/[\r\n\t]/g, ""))) throw Error();
      instrumentCsv(next); // The entire session must still round trip after this edit.
    } catch (e) {
      fail(readError(e, l));
      return;
    }
    history.setInstruments(next);
    setMode(undefined);
    if (!instrumentQuery([replacement], filter).length) setFilter(blankQuery);
    select(replacement);
  }
  async function read(list: File[]) {
    if (!list.length || blocked) return;
    reset();
    setMode("busy");
    let source = "";
    try {
      if (list.length > 800 || list.reduce((n, f) => n + f.size, 0) > MAX_QC_BYTES) throw Error("size");
      let imported: InstrumentReport[] = [];
      for (const f of list) {
        source = f.name;
        const buf = new Uint8Array(await f.arrayBuffer());
        const encoding =
          buf[0] === 0xff && buf[1] === 0xfe
            ? "utf-16le"
            : buf[0] === 0xfe && buf[1] === 0xff
              ? "utf-16be"
              : "utf-8";
        const records = readInstrumentCsv(new TextDecoder(encoding, { fatal: true }).decode(buf), source);
        imported = mergeInstrumentRuns(imported, records);
      }
      const next = mergeInstrumentRuns(rows, imported);
      instrumentCsv(next); // The entire session must still round trip after this edit.
      if (!dialog.current) return;
      history.setInstruments(next);
      setFilter(blankQuery);
      pick(runKey(imported[0]));
      showTrend(false);
      say(
        next.length === rows.length
          ? l("Already imported", "记录已存在")
          : l("Added ", "新增 ") + (next.length - rows.length),
      );
    } catch (e) {
      fail((source ? source + " · " : "") + readError(e, l));
    } finally {
      setMode(undefined);
    }
  }
  const downloadCsv = (records: InstrumentReport[]) =>
    download(
      instrumentCsv(records),
      records.length === 1 ? instrumentCsvName(records[0].tested) : "Instrument-QC",
    );
  const title = standalone ? l("Instrument QC reports", "仪器质控报告") : l("QC reports", "质控报告");
  return createPortal(
    <dialog
      className="ff-preferences qc-reports iq-review"
      data-source="instrument"
      aria-labelledby="iq-title"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p") {
          e.preventDefault();
          if (current && !blocked) window.print();
        }
      }}
    >
      <header>
        <Activity size={15} />
        <strong id="iq-title">{title}</strong>
        {!standalone && <ReportSource history={history} l={l} disabled={blocked} />}
        <i />
        <span className="iq-paper">{l("Instrument QC · imported CSV", "仪器质控 · 导入 CSV")} · {trend ? "Levey–Jennings" : l("Test report", "测试报告")}</span>
        <button onClick={dismiss} disabled={busy} aria-label={l("Close", "关闭")}>
          <X size={15} />
        </button>
      </header>
      <fieldset className="qr-query" disabled={blocked}>
        {(["from", "to"] as const).map((k) => (
          <label key={k}>
            {k === "from" ? l("From", "起始") : l("To", "截止")}
            <input type="date" value={filter[k]} onChange={(e) => filterBy({ [k]: e.target.value })} />
          </label>
        ))}
        {(["serial", "lot"] as const).map((k) => (
          <label key={k}>
            {k === "lot" ? l("Lot ID", "批号") : l("Instrument", "仪器")}
            <select value={filter[k]} onChange={(e) => filterBy({ [k]: e.target.value })} title={filter[k]}>
              <option value="">{l("All", "全部")}</option>
              {labels(k).map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
        ))}
        <input
          type="search"
          placeholder={l("Find report", "搜索报告")}
          aria-label={l("Find report", "搜索报告")}
          value={filter.query}
          onChange={(e) => filterBy({ query: e.target.value })}
        />
        <button
          onClick={() => filterBy(blankQuery)}
          aria-label={l("Reset filters", "重置筛选")}
          title={l("Reset filters", "重置筛选")}
        >
          <RotateCcw size={13} />
        </button>
      </fieldset>
      <section className="qr-body">
        <aside>
          <b>
            {l("Test date", "测试日期")} · {filtered.length} / {rows.length}
          </b>
          <section
            role="listbox"
            aria-label={l("Instrument reports", "仪器报告")}
            className="qr-list"
            onKeyDown={(e) => {
              if (!current || blocked || !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
              e.preventDefault();
              const i =
                e.key === "Home"
                  ? 0
                  : e.key === "End"
                    ? filtered.length - 1
                    : filtered.indexOf(current) + (e.key === "ArrowDown" ? 1 : -1);
              if (filtered[i]) {
                select(filtered[i]);
                e.currentTarget.querySelectorAll("button")[i]?.focus();
              }
            }}
          >
            {filtered.map((r) => (
              <button
                key={runKey(r)}
                role="option"
                aria-selected={current === r}
                tabIndex={current === r ? 0 : -1}
                disabled={blocked}
                onClick={() => select(r)}
                title={[r.tested, r.serial, r.lot, r.source].join(" · ")}
              >
                <strong>{r.tested}</strong>
                {status(r.result, l)}
                <small>
                  {r.serial} · {r.lot}
                </small>
              </button>
            ))}
          </section>
        </aside>
        <main>
          {!current ? (
            <section className="qr-empty">
              {invalid ? (
                l("Check the date range.", "请检查起止日期。")
              ) : rows.length ? (
                l("No matching reports.", "没有匹配的报告。")
              ) : (
                <>
                  <strong>{l("Instrument QC · CSV", "仪器质控 · CSV")}</strong>
                  <p>
                    {l(
                      "One row per channel. Use test date, serial, lot ID, parameter, CV (%) and MFI.",
                      "每通道一行，填写测试日期、仪器序列号、批号、通道、CV (%) 和 MFI。",
                    )}
                  </p>
                  <p>
                    {l(
                      "Use YYYY-MM-DD HH:MM:SS. Import one or more reports for trends.",
                      "日期用 YYYY-MM-DD HH:MM:SS。可批量导入并查看趋势。",
                    )}
                  </p>
                </>
              )}
            </section>
          ) : (
            <>
              <nav>
                <button disabled={blocked} aria-pressed={!trend} onClick={() => showTrend(false)}>
                  {l("Test report", "测试报告")}
                </button>
                <button disabled={blocked} aria-pressed={trend} onClick={() => showTrend(true)}>
                  Levey–Jennings
                </button>
                <i />
                {current.message && (
                  <button className="iq-message-toggle" disabled={blocked} aria-expanded={messageOpen}
                    aria-controls="iq-source-message" aria-label={l("Message", "消息")}
                    title={l("View imported message", "查看导入的消息")}
                    onClick={() => {
                      showMessage(!messageOpen);
                      if (!messageOpen) content.current?.scrollTo(0, 0);
                    }}>
                    <MessageSquare size={13}/><span>{l("Message", "消息")}</span>
                  </button>
                )}
                <button
                  disabled={blocked}
                  onClick={() => {
                    reset();
                    write(current.review);
                    setMode("edit");
                  }}
                >
                  <Pencil size={12} />
                  {l("Notes", "备注")}
                </button>
                <button disabled={blocked} title={l("Export selected report", "导出选中报告") + " · " + current.tested}
                  onClick={() => downloadCsv([current])}>
                  <FileDown size={13} />
                  CSV
                </button>
                {data.tools}
                <button disabled={blocked} onClick={() => window.print()}>
                  <Printer size={13} />
                  {l("Print", "打印")}
                </button>
                <button
                  disabled={blocked}
                  onClick={() => {
                    reset();
                    setMode("remove");
                  }}
                  aria-label={l("Remove report", "移除报告")}
                >
                  <Trash2 size={13} />
                </button>
              </nav>
              <article ref={content}>
                <section className="qr-heading">
                  <strong>{current.tested}</strong>
                  {l("Reported result", "原报告结果")} {status(current.result, l)}
                </section>
                {current.message && (
                  <section id="iq-source-message" className="qr-note iq-source-message" hidden={!messageOpen || blocked}>
                    <b>{l("Imported message", "导入的消息")}</b> {current.message}
                  </section>
                )}
                <section className="iq-meta">
                  <span>
                    {l("Serial", "仪器序列号")} <b>{current.serial}</b>
                  </span>
                  <span>
                    {l("QC particles lot ID", "质控微球批号")} <b>{current.lot}</b>
                  </span>
                  <span>
                    {l("Operator", "操作员")} <b>{current.operator || "—"}</b>
                  </span>
                  <span>
                    {l("Model", "型号")} <b>{current.model || "—"}</b>
                  </span>
                  <span>
                    {l("Software", "软件版本")} <b>{current.software || "—"}</b>
                  </span>
                  <span>
                    {l("Optics", "光学配置")} <b>{current.optics || "—"}</b>
                  </span>
                </section>
                {current.dataFile && <section className="qr-meta iq-data-reported">
                  {l("Reported data file", "报告所列数据文件")} · {current.dataFile}
                </section>}
                {data.blocked ? data.panel : mode === "edit" ? (
                  <form
                    className="qr-edit"
                    onSubmit={(e) => {
                      e.preventDefault();
                      annotate();
                    }}
                  >
                    <label>
                      {l("Review notes", "复核备注")}
                      <textarea
                        autoFocus
                        maxLength={REVIEW_LIMIT}
                        rows={5}
                        value={note}
                        onChange={(e) => write(e.target.value)}
                      />
                    </label>
                    <section>
                      <button type="button" onClick={dismiss}>
                        {l("Cancel", "取消")}
                      </button>
                      <button className="qr-primary">{l("Save", "保存")}</button>
                    </section>
                  </form>
                ) : mode === "remove" ? (
                  <section className="qr-confirm">
                    {l("Remove this report from this session?", "从本次会话移除这份报告？")}
                    <button onClick={dismiss}>{l("Cancel", "取消")}</button>
                    <button
                      className="qr-primary"
                      onClick={() => {
                        history.setInstruments(rows.filter((r) => r !== current));
                        setMode(undefined);
                        setFilter(blankQuery);
                        pick("");
                      }}
                    >
                      {l("Remove", "移除")}
                    </button>
                  </section>
                ) : trend ? (
                  <InstrumentTrend
                    current={current}
                    rows={filtered}
                    channel={channel}
                    choose={choose}
                    pick={select}
                    l={l}
                    disabled={busy}
                  />
                ) : (
                  <InstrumentTable
                    report={current}
                    l={l}
                    choose={(item) => {
                      if (!blocked) {
                        choose(channelKey(item));
                        showTrend(true);
                      }
                    }}
                  />
                )}
                {current.notes && (
                  <section className="qr-note">
                    <b>{l("Source notes", "原始备注")}</b> {current.notes}
                  </section>
                )}
                {current.review && mode !== "edit" && (
                  <section className="qr-note">
                    <b>{l("Review notes", "复核备注")}</b> {current.review}
                  </section>
                )}
                <section className="qr-meta">
                  {l("Report source", "报告来源")} · {current.source}
                </section>
              </article>
              {data.association}
            </>
          )}
        </main>
      </section>
      {(error || notice || busy) && (
        <section className="qr-message" role={error ? "alert" : "status"}>
          {error || (busy ? l("Reading…", "正在读取…") : notice)}
        </section>
      )}
      <footer>
        <input
          type="file"
          ref={files}
          hidden
          multiple
          accept=".csv,.tsv,text/csv"
          onChange={(e) => {
            const fs = Array.from(e.target.files ?? []);
            e.target.value = "";
            void read(fs);
          }}
        />
        <button className="qr-primary" disabled={blocked} onClick={() => files.current?.click()}>
          <FileUp size={13} />
          {l("Import CSV", "导入 CSV")}
        </button>
        <button disabled={blocked} onClick={() => download(instrumentHeader(), "Instrument-QC-template")}>
          {l("CSV template", "CSV 模板")}
        </button>
        <button disabled={blocked || !current} onClick={() => downloadCsv(filtered)}>
          <FileDown size={13} />
          {l("Filtered CSV", "筛选结果 CSV")}
        </button>
        <i />
        <small
          title={l(
            "Export CSV before leaving. No instrument connection or project save.",
            "离开前请导出 CSV。不会连接仪器或写入项目。",
          )}
        >
          {l("Session only", "仅本次会话")}
        </small>
        <button disabled={busy} onClick={dismiss}>
          {blocked ? l("Back", "返回") : l("Close", "关闭")}
        </button>
      </footer>
    </dialog>,
    document.body,
  );
}

function InstrumentTable({
  report,
  l,
  choose,
}: {
  report: InstrumentReport;
  l: Label;
  choose: (item: BeadReading) => void;
}) {
  const extra = [
    ["target", l("MFI target", "MFI 目标值")],
    ["difference", l("Target difference", "目标差异")],
    ["electronic", l("Electronic noise", "电子噪声")],
    ["optical", l("Optical noise", "光学噪声")],
  ] as const;
  const fields = extra.filter(([k]) => report.readings.some((r) => r[k]));
  return (
    <>
      <section className="iq-table">
        <table>
          <thead>
            <tr>
              <th>{l("Laser", "激光")}</th>
              <th>{l("Parameter", "参数")}</th>
              <th>{l("Gain", "增益")}</th>
              <th>CV</th>
              <th>{l("Linearity", "线性度")}</th>
              <th>MFI</th>
              {fields.map(([k, v]) => (
                <th key={k}>{v}</th>
              ))}
              <th>{l("Result", "结果")}</th>
            </tr>
          </thead>
          <tbody>
            {report.readings.map((r) => (
              <tr key={channelKey(r)}>
                <td>{r.laser || "—"}</td>
                <td>
                  <button className="iq-link" title="Levey–Jennings" onClick={() => choose(r)}>
                    {r.channel}
                  </button>
                </td>
                <td>{n(r.gain)}</td>
                <td>{cv(r.cv)}</td>
                <td title={r.linearity?.toString()}>{formatNumber(r.linearity, 4)}</td>
                <td title={r.mfi?.toString()}>{n(r.mfi)}</td>
                {fields.map(([k]) => (
                  <td key={k}>{r[k] || "—"}</td>
                ))}
                <td>{status(r.status, l)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="qr-meta">
        {l("QC particles", "质控微球数")} · {n(report.particles)}
      </section>
    </>
  );
}

type Series = ReturnType<typeof instrumentSeries>;
type TrendProps = {
  current: InstrumentReport;
  rows: InstrumentReport[];
  channel: string;
  choose: (value: string) => void;
  pick: (run: InstrumentReport) => void;
  l: Label;
  disabled: boolean;
};
function InstrumentTrend({ current, rows, channel, choose, pick, l, disabled }: TrendProps) {
  const selected = current.readings.find((c) => channelKey(c) === channel) ?? current.readings[0];
  const series = useMemo(() => instrumentSeries(rows, current, selected), [rows, current, selected]);
  const digits = useMemo(() => ({
    cv: trendPrecision(series.map(p => p.item?.cv)),
    mfi: trendPrecision(series.map(p => p.item?.mfi)),
  }), [series]);
  const name = (c: BeadReading) => [c.channel, c.laser].filter(Boolean).join(" · ");
  const jump = (r: InstrumentReport) => {
    if (!disabled) {
      choose(channelKey(selected));
      pick(r);
    }
  };
  return (
    <>
      <div className="qr-metric">
        <select
          aria-label={l("Channel", "通道")}
          value={channelKey(selected)}
          disabled={disabled}
          onChange={(e) => choose(e.target.value)}
        >
          {current.readings.map((c) => (
            <option key={channelKey(c)} value={channelKey(c)}>
              {name(c)}
            </option>
          ))}
        </select>
        <b>{name(selected)}</b>
        <span>
          {l("Gain", "增益")} {n(selected.gain)} · {l("Reports", "报告")} {series.length}/{rows.length}
        </span>
      </div>
      <section className="iq-charts">
        {(["cv", "mfi"] as const).map((metric) => (
          <Chart key={metric} metric={metric} precision={digits[metric]} current={current} points={series} pick={jump} l={l} />
        ))}
      </section>
      <section className="qr-meta">
        {l(
          "Same instrument, lot and optics. Gaps mark missing values or gain changes. Observed mean and sample SD only.",
          "同仪器、批号、光学配置。缺值或增益变化处断开。均值和样本标准差仅作描述。",
        )}
      </section>
      <div className="iq-series">
        <table className="qr-points">
          <thead>
            <tr>
              <th>{l("Test time", "测试时间")}</th>
              <th>CV</th>
              <th>MFI</th>
              <th>{l("Result", "结果")}</th>
            </tr>
          </thead>
          <tbody>
            {series.map(({ run, item }) => (
              <tr key={runKey(run)} aria-current={run === current}>
                <td>
                  {item ? (
                    <button disabled={disabled} onClick={() => jump(run)}>
                      {run.tested}
                    </button>
                  ) : (
                    run.tested
                  )}
                </td>
                <td title={item?.cv?.toString()}>{item?.cv == null ? "—" : formatNumber(item.cv, digits.cv) + "%"}</td>
                <td title={item?.mfi?.toString()}>{formatNumber(item?.mfi, digits.mfi)}</td>
                <td>{item ? status(item.status, l) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Chart({
  current,
  points,
  metric,
  precision,
  pick,
  l,
}: {
  current: InstrumentReport;
  points: Series;
  metric: "cv" | "mfi";
  precision: number;
  pick: (r: InstrumentReport) => void;
  l: Label;
}) {
  const readings = points.map((p) => p.item?.[metric]);
  const { n: count, mean, sd } = instrumentStats(readings);
  const label = metric === "cv" ? "CV (%)" : "MFI";
  if (mean === null)
    return (
      <section>
        <b>{label}</b>
        <p>{l("No measurements", "无测量值")}</p>
      </section>
    );
  const vs = readings.filter((v): v is number => v != null);
  const levels = (sd ? [-3, -2, -1, 0, 1, 2, 3] : [0]).map((z) => ({ z, value: mean + z * (sd ?? 0) }));
  const min = Math.min(...vs, ...levels.map((p) => p.value)),
    max = Math.max(...vs, ...levels.map((p) => p.value));
  const pad = max === min ? Math.abs(max) * 0.1 || 1 : (max - min) * 0.09;
  const lo = metric === "cv" ? Math.max(0, min - pad) : min - pad,
    hi = max + pad;
  const y = (v: number) => 12 + (111 * (hi - v)) / (hi - lo);
  const times = points.map(({ run }) =>
    Date.parse(run.tested.slice(0, 10) + "T" + (run.tested.slice(11) || "00:00:00") + "Z"),
  );
  const duration = times[times.length - 1] - times[0];
  const x = (i: number) => (duration === 0 ? 162 : 65 + (194 * (times[i] - times[0])) / duration);
  const ticks = [hi, (hi + lo) / 2, lo];
  const decimals = trendPrecision(ticks, metric === "cv" ? 3 : 2);
  const fmt = (v: number) => formatNumber(v, decimals);
  const left = Math.max(0, ...ticks.map(v => 6 * fmt(v).length - 52));
  const [start, end] = trendEndpoints(points[0].run.tested, points[points.length - 1].run.tested);
  return (
    <section data-plot={metric}>
      <b>
        {label} · n = {count}
      </b>
      <svg viewBox={[-left, 0, 313 + left, 147].join(" ")} role="group" aria-label={label}>
        <rect x="59" y="12" width="206" height="111" stroke="#b0c7da" fill="white" />
        {ticks.map((v, i) => (
          <text key={i} x="55" y={y(v) + 3} textAnchor="end">
            {fmt(v)}
          </text>
        ))}
        {levels.map(
          ({ z, value }) =>
            value >= lo &&
            value <= hi && (
              <g data-sd={z} key={z}>
                <line
                  x1="59"
                  x2="265"
                  y1={y(value)}
                  y2={y(value)}
                  stroke={z === 0 ? "#00776d" : "#a4b9cb"}
                  strokeDasharray={z ? "3 2" : undefined}
                />
                {(!z || Math.abs(y(mean + (sd ?? 0)) - y(mean)) >= 10) && (
                  <text x="269" y={y(value) + 3}>
                    {z ? (z > 0 ? "+" : "") + z + " SD" : l("Mean", "均值")}
                  </text>
                )}
              </g>
            ),
        )}
        {readings.map((v, i) => {
          const prev = readings[i - 1];
          return (
            prev != null &&
            v != null && (
              <line
                key={i}
                className="iq-segment"
                x1={x(i - 1)}
                y1={y(prev)}
                x2={x(i)}
                y2={y(v)}
                stroke="#1560a6"
                strokeWidth="1.5"
              />
            )
          );
        })}
        {points.map(({ run }, i) => {
          const v = readings[i];
          if (v == null) return null;
          const text = run.tested + " · " + formatNumber(v, precision) + (metric === "cv" ? "%" : "");
          return (
            <circle
              key={runKey(run)}
              cx={x(i)}
              cy={y(v)}
              r={run === current ? 4.8 : 3}
              role="button"
              aria-pressed={run === current}
              tabIndex={0}
              aria-label={text}
              onClick={() => pick(run)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  pick(run);
                }
              }}
              fill={run === current ? "#00776d" : "#1560a6"}
              stroke="white"
            >
              <title>{text}</title>
            </circle>
          );
        })}
        <text x="59" y="139">
          {points.length > 1 ? start : points[0].run.tested}
        </text>
        {points.length > 1 && (
          <text x="265" y="139" textAnchor="end">
            {end}
          </text>
        )}
      </svg>
      <small>
        {l("Mean", "均值")} {formatNumber(mean, Math.max(decimals, precision))} · SD {sd === null ? "—" : fmt(sd)}
      </small>
    </section>
  );
}
