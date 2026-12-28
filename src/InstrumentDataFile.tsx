import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FolderOpen, X } from "lucide-react";
import { Reader } from "./experiment-source";
import { plotUpdates } from "./plot-updates";
import { formatNumber } from "./display-number";
import { formatAxisTick } from "./axis-ticks";
import { compareQcFile } from "./qc-file";
import type { InstrumentReport } from "./instrument-qc";
import type { SampleDetail } from "./sample-details";
import type { PlotData, Workspace } from "./types";
import "./styles/InstrumentDataFile.css";

type Props = { report: InstrumentReport; l: (en: string, cn: string) => string; close: () => void };

export function InstrumentDataFile({ report, l, close, selected }: Props & { selected?: File }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [chosen, choose] = useState<File>();
  const file = selected ?? chosen;
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return createPortal(
    <dialog
      className="ff-preferences qc-reports iq-file"
      ref={dialog}
      aria-labelledby="iq-file-title"
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        close();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p") e.preventDefault();
      }}
    >
      <header>
        <FolderOpen size={15} />
        <strong id="iq-file-title">{l("Data file · Read only", "数据文件 · 只读")}</strong>
        <span />
        <button onClick={close} aria-label={l("Back to report", "返回报告")}>
          <X size={15} />
        </button>
      </header>
      <nav>
        {!selected && (
          <>
            <input
              ref={input}
              type="file"
              hidden
              accept=".fcs"
              onChange={(e) => {
                const f = e.currentTarget.files?.[0];
                e.currentTarget.value = "";
                if (f) choose(f);
              }}
            />
            <button onClick={() => input.current?.click()}>
              <FolderOpen size={13} />
              {file ? l("Change FCS", "更换 FCS") : l("Choose FCS", "选择 FCS")}
            </button>
          </>
        )}
        <b>
          {report.serial} · {report.tested}
        </b>
        <span title={report.source}>{report.source}</span>
      </nav>
      <div className="iq-file-body">
        {file ? (
          <FileView file={file} report={report} l={l} />
        ) : (
          <section className="qr-empty">
            {l(
              "Choose the local FCS for this report. Your project stays open.",
              "选择这份报告对应的本地 FCS。当前项目保持打开。",
            )}
          </section>
        )}
      </div>
    </dialog>,
    document.body,
  );
}

type View = {
  signal: AbortSignal;
  file: File;
  workspace: Workspace;
  check: ReturnType<typeof compareQcFile>;
  axes: (x: number, y: number) => Promise<Workspace>;
};
function FileView({ file, report, l }: Omit<Props, "close"> & { file: File }) {
  const [result, setResult] = useState<View>();
  const [failed, fail] = useState<File>();
  const [busy, wait] = useState(false);
  const view = result?.file === file ? result : undefined;
  useEffect(() => {
    const control = new AbortController();
    const { signal } = control;
    setResult(undefined);
    fail(undefined);
    wait(false);
    async function open() {
      const reader = new Reader(signal);
      const hydrate = plotUpdates();
      const bytes = await file.arrayBuffer();
      signal.throwIfAborted();
      const w = await reader.read<Workspace>("import_fcs", { name: file.name, bytes }, [bytes]);
      hydrate(w);
      const [detail] = await reader.read<SampleDetail[]>("sample_details", { sample_ids: [w.active_id] });
      if (!detail || detail.sample_id !== w.active_id || w.samples.length !== 1) throw Error();
      const check = compareQcFile(report, file.name, detail.keywords);
      async function axes(x: number, y: number) {
        const workspace = await reader.read<Workspace>("set_plot_axes", {
          plot_id: w.active_plot_id,
          settings: {
            ...w.settings,
            x,
            y,
            x_transform: { type: "linear" },
            y_transform: { type: "linear" },
          },
        });
        hydrate(workspace);
        return workspace;
      }
      const workspace =
        w.active_plot_id && w.samples[0].channels.length > 1 ? await axes(w.settings.x, w.settings.y) : w;
      if (!signal.aborted)
        setResult({
          file,
          signal,
          workspace: { ...workspace, warnings: [...new Set([...w.warnings, ...workspace.warnings])] },
          check,
          axes,
        });
    }
    open().catch(() => {
      if (!signal.aborted) {
        fail(file);
        control.abort();
      }
    });
    return () => control.abort();
  }, [file, report]);
  if (failed === file)
    return (
      <section className="qr-empty" role="alert">
        {l("Unable to read FCS", "无法读取 FCS")} · {file.name}
      </section>
    );
  if (!view)
    return (
      <section className="qr-empty" role="status">
        {l("Reading…", "正在读取…")} {file.name}
      </section>
    );
  const { workspace: w, check } = view;
  const sample = w.samples[0],
    settings = w.settings;
  const chart = w.plot_views.find((p) => p.id === w.active_plot_id)?.data;
  const selector = (axis: "x" | "y") => (
    <label>
      {axis.toUpperCase()}
      <select
        value={settings[axis]}
        disabled={busy}
        onChange={async (e) => {
          const next = { ...settings, [axis]: Number(e.target.value) };
          wait(true);
          try {
            const workspace = await view.axes(next.x, next.y);
            setResult((prev) =>
              prev === view
                ? {
                    ...view,
                    workspace: {
                      ...workspace,
                      warnings: [...new Set([...w.warnings, ...workspace.warnings])],
                    },
                  }
                : prev,
            );
          } catch {
            if (!view.signal.aborted) fail(file);
          } finally {
            if (!view.signal.aborted) wait(false);
          }
        }}
      >
        {sample.channels.map((c, i) => (
          <option key={i} value={i}>
            {c.name}
            {c.label && c.label !== c.name ? " · " + c.label : ""}
          </option>
        ))}
      </select>
    </label>
  );
  const pointCount = chart?.points.length ?? 0;
  return (
    <>
      <section className="iq-file-status" role="status" data-check={check.state}>
        <strong>
          {check.state === "same"
            ? l("Serial and time agree to the second", "序列号和时间一致（精确到秒）")
            : check.state === "different"
              ? l("Details differ · unlinked", "信息不符 · 未关联")
              : l("Insufficient metadata · unverified", "信息不足 · 未核实")}
        </strong>
        <span>
          {file.name}
          {check.state !== "same" && (
            <>
              {" "}
              · {check.serial || "—"} · {check.tested || "—"}
            </>
          )}
        </span>
        {check.original && check.original !== file.name && <span>$FIL · {check.original}</span>}
      </section>
      <section className="iq-file-grid">
        {chart && chart.available !== false && sample.channels.length > 1 && (
          <figure>
            <div>
              {selector("x")}
              {selector("y")}
            </div>
            <Scatter
              data={chart}
              label={sample.channels[settings.x].name + " × " + sample.channels[settings.y].name}
            />
            <figcaption>
              {l("Linear · preview", "线性 · 预览")} {formatNumber(pointCount, 0)} /{" "}
              {formatNumber(sample.events, 0)}
            </figcaption>
          </figure>
        )}
        <div className="iq-file-summary">
          <b>
            {l("All events", "全部事件")} · {formatNumber(sample.events, 0)}{" "}
            {sample.compensated && l("· Compensated", "· 已补偿")}
          </b>
          <div tabIndex={0}>
            <table>
              <thead>
                <tr>
                  {[
                    l("Channel", "通道"),
                    l("Valid", "有效数"),
                    l("Mean", "均值"),
                    l("Median", "中位数"),
                    l("Min", "最小"),
                    l("Max", "最大"),
                  ].map((k) => (
                    <th key={k}>{k}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {w.statistics.map((s, i) => (
                  <tr key={i}>
                    <th scope="row">{s.channel}</th>
                    {[s.valid_count, s.mean, s.median, s.min, s.max].map((n, j) => (
                      <td key={j} title={n == null ? "" : String(n)}>
                        {formatNumber(n, j ? 2 : 0)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {w.warnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </div>
      </section>
    </>
  );
}

function Scatter({ data, label }: { data: PlotData; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const ctx = ref.current!.getContext("2d")!;
    ctx.clearRect(0, 0, 600, 600);
    const [x0, x1, y0, y1] = data.bounds;
    if (!(x1 > x0 && y1 > y0)) return;
    ctx.fillStyle = "#2353b456";
    for (const [x, y] of data.points) {
      if (x >= x0 && x <= x1 && y >= y0 && y <= y1)
        ctx.fillRect((600 * (x - x0)) / (x1 - x0) - 1, (600 * (y1 - y)) / (y1 - y0) - 1, 3, 3);
    }
  }, [data]);
  const [xmin, xmax, ymin, ymax] = data.bounds;
  return (
    <div className="iq-file-plot">
      <div>
        <span>{formatAxisTick(ymax)}</span>
        <span>{formatAxisTick(ymin)}</span>
      </div>
      <canvas ref={ref} width={600} height={600} role="img" aria-label={label} />
      <div>
        <span>{formatAxisTick(xmin)}</span>
        <span>{formatAxisTick(xmax)}</span>
      </div>
    </div>
  );
}
