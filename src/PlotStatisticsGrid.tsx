import { useStatisticsRange } from "./use-statistics-range";
import { SelectionButtons } from "./HomeClipboard";
import { gainStar, gainTitle, plotGain } from "./gain-indicator";
import { analysisOptions } from "./analysis-options.ts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Clipboard, Columns3, Download, RotateCw } from "lucide-react";
import { downloadStatistics } from "./bridge";
import type { PlotState, Sample, Workspace } from "./types";
import type { OverlayTable } from "./PlotStatisticsLayers";
import type { PlotStatisticsState } from "./PlotStatistics";
import PlotStatisticsMenu from "./PlotStatisticsMenu";
import {
  copyIncludesHeaders,
  isStatisticsCopy,
  statisticsCopyHint,
  statisticsCopyKeys,
} from "./statistics-copy";
import {
  bounds,
  columns,
  completeTable,
  displayCell,
  fieldsForPlot,
  gridRows,
  populations,
  requests,
  tableText,
  type Results,
  type Source,
} from "./PlotStatisticsData";

export default function PlotStatisticsGrid({
  state,
  sample,
  plot,
  disabled,
  overlay,
  sources,
  draft,
  base,
}: {
  state: PlotStatisticsState;
  sample: Sample;
  plot: PlotState;
  disabled: boolean;
  overlay: boolean;
  sources: Source[];
  draft?: Workspace;
  base?: OverlayTable;
}) {
  const { l, read } = state;
  const settings = state.fields(sample, plot, overlay);
  const fields = useMemo(() => fieldsForPlot(settings, plot), [settings, plot.kind]);
  const cols = columns(sources[0], fields, l);
  const zh = l("en", "zh") === "zh";
  const marked = cols.map((col) => sources.some((src) => plotGain(src, col.id)) || undefined);
  // The parent keys this component by the identities and order of the layers.
  // A new workspace revision invalidates every population, even at equal counts.
  const jobs = useMemo(() => populations(sources, base), [state.revision]);
  const options = useMemo(() => requests(fields), [fields]);
  const [retry, again] = useState(0);
  const token = useMemo(() => ({}), [jobs, read, options, disabled, retry]);
  const [response, settle] = useState<{ token: object; values: Results }>();
  const [manual, setManual] = useState<string>();
  const [notice, say] = useState("");
  const values = response?.token === token ? response.values : undefined;
  const projections = jobs.some((j) => !!j.projection);
  const needsRead = options.signals || projections;
  const pending = disabled || (needsRead && !values);
  // Do not issue committed population queries for a moving gate. Counts
  // use the draft tree. Only the active scope has full draft signal values.
  const displayJobs = draft
    ? populations(
        sources.map((src) => {
          const gates = draft.samples.find((s) => s.id === src.sample.id)?.gates;
          return gates ? { ...src, sample: { ...src.sample, gates } } : src;
        }),
      )
    : jobs;
  const displayed: Results = draft ? new Map() : (values ?? new Map());
  if (draft) {
    const owner = draft.samples.find((s) => s.id === draft.active_id);
    const active = owner?.plots.find((p) => p.id === draft.active_plot_id);
    const scope = active?.selected_gate_id ?? active?.population_gate_id ?? null;
    for (const row of displayJobs) {
      if (
        row.sample.id === draft.active_id &&
        (row.gate?.id ?? null) === scope &&
        draft.statistics.length &&
        draft.statistics.every((s) => s.count === row.count)
      )
        displayed.set(row.key, { status: "ready", statistics: draft.statistics });
      else if (!row.gate && values?.has(row.key)) displayed.set(row.key, values.get(row.key)!);
    }
  }
  const rows = disabled && !draft
    ? []
    : gridRows(displayJobs, cols, displayed, options, state.preferNcf, l, state.setting);
  const { grid, range, events, navigate, dragging } = useStatisticsRange(
    token,
    rows.length,
    cols.length,
    !!draft || disabled,
  );
  const [menu, open] = useState<{
    x: number; y: number; selection: typeof range; host?: Element | null; copyFirst: boolean;
  }>();
  const openAt = (x: number, y: number, copyFirst = true) =>
    open({ x, y, selection: range, host: grid.current?.closest(".ff-studio"), copyFirst });
  const rect = range && bounds(range);
  const canCopy = !dragging && !draft && !pending && completeTable(rows, overlay ? sources : undefined);
  const failed = rows.some((r) => r.status === "failed" || r.status === "stale");
  const unavailable = rows.some((r) => r.status === "unavailable");
  const ncf = rows.some((r) => r.ncf);
  const needsVolume = fields.includes("absolute") && jobs.some((j) => !state.setting?.(j.sample.id));
  // Clipboard permission can resolve after a newer copy, a selection change or a draft edit.
  const attempt = useRef(0);
  useLayoutEffect(() => {
    say("");
    setManual(undefined);
    return () => { attempt.current++; };
  }, [token, range, canCopy, zh, state.preferNcf, state.withHeader]);
  useEffect(() => {
    if (disabled || !needsRead) return;
    let live = true;
    void read(jobs, options, () => live).then((values) => {
      if (live && values) settle({ token, values });
    });
    return () => {
      live = false;
    };
  }, [token]);
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => say(""), 2600);
    return () => clearTimeout(id);
  }, [notice]);
  // Close the modal before restoring the grid. Its focus also owns Edit > Copy.
  const dismissManual = (event: React.SyntheticEvent<HTMLElement>) => {
    event.preventDefault();
    event.currentTarget.closest("dialog")?.close();
    setManual(undefined);
    grid.current?.focus({ preventScroll: true });
  };
  const copy = (event: React.MouseEvent | React.KeyboardEvent) =>
    copyCells(copyIncludesHeaders(state.withHeader, event));
  const copyCells = async (header: boolean) => {
    if (!canCopy) return;
    const id = ++attempt.current;
    const text = tableText(cols, rows, "\t", header, range);
    try {
      await navigator.clipboard.writeText(text);
      if (id === attempt.current) say(l("Copied", "已复制"));
    } catch {
      if (id === attempt.current) setManual(text);
    }
  };
  const shortcut = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.nativeEvent.isComposing) return;
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      e.preventDefault();
      if (disabled || dragging) return;
      const host = e.currentTarget;
      const box = host.getBoundingClientRect();
      const end = host.querySelector("td[data-end]")?.getBoundingClientRect();
      openAt(
        end ? Math.max(box.left, Math.min(box.right, end.left)) : box.left,
        end ? Math.max(box.top, Math.min(box.bottom, end.bottom)) : box.top,
      );
    } else if (isStatisticsCopy(e)) {
      e.preventDefault();
      if (!e.repeat) void copy(e);
    } else navigate(e);
  };
  const detail = [
    l(
      "Full events · Linear values after compensation, independent of zoom and subsampling.",
      "完整事件 · 补偿后线性值，不受缩放和抽样影响。",
    ),
    ncf
      ? l(
          "NCF 1.5.6 is inferred for supported statistics in marked rows. Other percentiles use linear interpolation.",
          "标注行的兼容指标采用推断的 NCF 1.5.6 规则，其余分位数采用线性插值。",
        )
      : l("Percentiles use linear interpolation.", "百分位采用线性插值。"),
    overlay
      ? l(
          "* Gate belongs to a different sample than the first layer. Plot gates use each layer’s own parent.",
          "* 门来自首层以外的样本。按各层自己的父群重算原图门。",
        )
      : "",
    projections && unavailable
      ? l(
          "Check channel and marker matches, scales, gate availability and parent population.",
          "请检查通道、标记及尺度是否匹配，以及门和父群是否可用。",
        )
      : "",
    options.hpcv ? l("HPCV · No resolved peak is shown as —.", "HPCV · 无有效峰时显示 —。") : "",
    marked.some(Boolean) ? l("Value* · Post gain", "数值* · 后增益") : "",
    l(
      "Drag cells · Click a header for its column · Shift+Space selects rows · Ctrl/⌘+A selects all",
      "拖动框选 · 点击表头选列 · Shift+空格选行 · Ctrl/⌘+A 全选",
    ),
  ]
    .filter(Boolean)
    .join("\n");
  const decimals = analysisOptions().decimals;
  const status = draft
    ? l("Preview · counts", "预览 · 计数")
    : disabled
      ? l("Waiting for changes…", "等待更新…")
      : pending
        ? l("Calculating…", "计算中…")
        : notice ||
          (failed
            ? l("Incomplete · retry", "部分失败 · 请重试")
            : needsVolume
              ? l("Set volume", "请设置体积")
              : unavailable
                ? l("Unavailable rows", "部分行不可用")
                : !rows.length
                  ? l("No gates", "暂无门")
                  : ncf
                    ? l("Full · NCF 1.5.6†", "全量 · NCF 1.5.6†")
                    : overlay
                      ? l("Full · Gate* Other sample", "全量 · 门* 其他样本")
                      : l("Full events", "完整事件"));
  const title = l("Plot statistics", "图下统计") + " · " + plot.name;
  return (
    <>
      <SelectionButtons
        grid={grid}
        commands={{
          copy: { label: l("Copy cells", "复制单元格"), invoke: canCopy ? copy : undefined },
          paste: { label: l("Paste", "粘贴"), hint: l("Results are read-only", "统计结果只读") },
        }}
      />
      <div className="ps-actions">
        {rect && (
          <output className="ps-range" title={l("Rows × columns", "行 × 列")}>
            {rect.bottom - rect.top + 1} × {rect.right - rect.left + 1}
          </output>
        )}
        <span role="status" title={detail}>
          {status}
        </span>
        {failed && (
          <button
            aria-label={l("Retry", "重试")}
            title={l("Retry", "重试")}
            onClick={() => again((x) => x + 1)}
          >
            <RotateCw size={12} />
          </button>
        )}
        <button
          aria-label={l("Plot statistics columns", "图下统计列")}
          title={l("Choose columns", "选择统计列")}
          disabled={disabled}
          onClick={(e) => {
            const b = e.currentTarget.getBoundingClientRect();
            openAt(b.left, b.bottom, false);
          }}
        >
          <Columns3 size={13} />
        </button>
        <button
          aria-label={l("Copy cells", "复制单元格")}
          data-copy-table="plot"
          title={statisticsCopyHint(zh, state.withHeader).title}
          disabled={!canCopy}
          onClick={copy}
        >
          <Clipboard size={12} />
        </button>
        <button
          aria-label={l("Plot statistics CSV", "图下统计 CSV")}
          title={l("Export entire table", "导出整张表")}
          disabled={!canCopy}
          onClick={() =>
            downloadStatistics(tableText(cols, rows, ","), sample.id, plot.id + (overlay ? "-layers" : ""))
          }
        >
          <Download size={12} />
          CSV
        </button>
      </div>
      <div
        ref={grid}
        tabIndex={0}
        className="ps-scroll"
        role="region"
        aria-label={title}
        aria-keyshortcuts={statisticsCopyKeys + " Shift+F10"}
        aria-busy={pending}
        data-selecting={dragging || undefined}
        onContextMenu={(e) => {
          e.preventDefault();
          if (!disabled && !dragging) {
            e.currentTarget.focus({ preventScroll: true });
            openAt(e.clientX, e.clientY);
          }
        }}
        onKeyDown={shortcut}
        {...events}
      >
        <table role="grid" aria-label={title} aria-multiselectable="true">
          <thead>
            <tr>
              {cols.map((c, j) => (
                <th
                  key={c.id}
                  scope="col"
                  data-c={j}
                  aria-selected={
                    !!rect &&
                    rect.top === 0 &&
                    rect.bottom === rows.length - 1 &&
                    j >= rect.left &&
                    j <= rect.right
                  }
                  title={
                    gainTitle(marked[j], zh, c.full) +
                    "\n" +
                    l("Click to select column · Shift extends", "点击选列 · Shift 连选")
                  }
                >
                  {c.title}
                  {gainStar(marked[j])}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {disabled && !draft &&
              jobs.map((_, i) => (
                <tr key={"busy" + i} aria-hidden="true">
                  <td colSpan={cols.length}>—</td>
                </tr>
              ))}
            {rows.map(({ population: r, status: rowStatus, ncf, cells }, i) => (
              <tr
                key={JSON.stringify([r.key, r.layer])}
                data-sample={r.sample.id}
                data-gate={r.gate?.id ?? ""}
                data-gate-owner={r.projection?.owner ?? (r.gate ? r.sample.id : undefined)}
                data-projected={r.projection ? true : undefined}
                data-status={rowStatus}
                data-layer={r.layer}
              >
                {cells.map((v, j) => {
                  const c = cols[j],
                    selected = !!rect && i >= rect.top && i <= rect.bottom && j >= rect.left && j <= rect.right;
                  const gain = v == null ? undefined : plotGain(r, c.id);
                  const display = displayCell(v, c, decimals);
                  const foreign = c.id === "gate" && r.other;
                  const why =
                    rowStatus === "failed" || rowStatus === "stale"
                      ? l("Calculation failed or expired.", "计算失败或过期。")
                      : l("Not available", "不可用");
                  return (
                    <td
                      key={c.id}
                      data-r={i}
                      data-c={j}
                      data-field={c.id}
                      aria-selected={selected}
                      data-end={(range?.end.r === i && range.end.c === j) || undefined}
                      title={
                        c.id === "gate" && r.projection && base
                          ? display +
                            " · " +
                            base.sample.name +
                            " → " +
                            r.sample.name +
                            " · " +
                            (r.projection.parent?.name ?? l("All events", "全部事件"))
                          : foreign
                            ? display + " · " + l("Gate from", "门来自") + " " + r.sample.name
                            : gainTitle(gain, zh, v == null ? why : display)
                      }
                    >
                      {c.id === "layer" && <i style={{ background: r.color }} />}
                      {c.id === "gate" && (foreign || ncf) ? (
                        <span className="ps-gate-label">
                          <span>{foreign ? (r.projection?.name || r.gate?.name || r.gate?.id) : display}</span>
                          {foreign && <strong> *</strong>}
                          {ncf && <sup title={detail}>†</sup>}
                        </span>
                      ) : display}
                      {gainStar(gain)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {manual !== undefined && canCopy && (
        <dialog
          className="gm-copy ps-manual"
          aria-label={l("Copy cells", "复制单元格")}
          ref={(node) => {
            if (node && !node.open) {
              node.showModal();
              node.querySelector("textarea")?.select();
            }
          }}
          onCancel={dismissManual}
        >
          <label>
            {l("Press Ctrl/⌘+C to copy the selected cells", "按 Ctrl/⌘+C 复制所选单元格")}
            <textarea readOnly value={manual} />
          </label>
          <button type="button" onClick={dismissManual}>
            {l("Close", "关闭")}
          </button>
        </dialog>
      )}
      {menu && (
        <PlotStatisticsMenu
          state={state}
          sample={sample}
          plot={plot}
          overlay={overlay}
          sources={sources}
          point={menu}
          selection={menu.selection}
          selectionExpired={menu.selection !== range}
          onCopy={
            canCopy && menu.selection === range
              ? (header) => {
                  open(undefined);
                  void copyCells(header);
                }
              : undefined
          }
          close={() => open(undefined)}
        />
      )}
    </>
  );
}
