import { useLayoutEffect, useRef, useState } from "react";
import { Clipboard, X } from "lucide-react";
import { useI18n } from "./i18n";
import { formatNumber } from "./display-number";
import { matrixToPercent } from "./quick-compensation";
import { matrixClipboardTSV } from "./matrix-clipboard";
import { bounds } from "./PlotStatisticsData";
import { useStatisticsRange } from "./use-statistics-range";
import type { AutoCompensationReport } from "./auto-compensation-types";

type Props = {
  report: AutoCompensationReport;
  disabled?: boolean;
  onReview?: (source?: string) => void;
};

export function AutoSpilloverTable({ report, disabled = false, onReview }: Props) {
  const { t, locale } = useI18n();
  const zh = locale === "zh-CN";
  const labels = report.channels;
  const count = labels.length;
  // Both screen and clipboard have sources down the left. The engine
  // stores receivers down the left, so transpose exactly once.
  const values = matrixToPercent(report.matrix);
  const valid =
    count > 0 &&
    report.matrix.length === count &&
    report.matrix.every((row) => row.length === count && row.every((v) => Number.isFinite(v * 100)));
  const locked = disabled || !valid;
  const { grid, range, events, navigate, dragging } = useStatisticsRange(
    report,
    count,
    count,
    locked,
    true,
  );
  const fit =
    labels.every((label) => /^[a-zA-Z0-9-]{1,6}$/.test(label)) &&
    values.every((row) => row.every((value) => formatNumber(value).length <= 5));
  // Fit an integer number of complete channels beside the frozen source.
  // Variable-width (long) detector names retain natural widths.
  useLayoutEffect(() => {
    const host = grid.current;
    if (!host || !count || !fit) return;
    const size = () => {
      const sourceWidth = host.clientWidth <= 420 ? 76 : 114;
      const width = host.clientWidth - sourceWidth;
      const visible = Math.min(count, Math.max(1, Math.floor(width / 55)));
      host.style.setProperty("--ac-source", sourceWidth + "px");
      host.style.setProperty("--ac-width", sourceWidth + (width / visible) * count + "px");
    };
    const observer = new ResizeObserver(size);
    size();
    observer.observe(host);
    return () => {
      observer.disconnect();
      host.style.removeProperty("--ac-source");
      host.style.removeProperty("--ac-width");
    };
  }, [grid, count, fit]);
  const area = range && bounds(range);
  const end = range?.end;
  const source = area && area.top === area.bottom ? labels[area.top] : undefined;
  const pair = (r: number, c: number) =>
    labels[r] + " → " + labels[c] + " · " + formatNumber(values[r]?.[c]) + "%";
  const summary =
    area && end
      ? area.top === area.bottom && area.left === area.right
        ? pair(end.r, end.c)
        : area.bottom - area.top + 1 + " × " + (area.right - area.left + 1)
      : count + " × " + count;
  const [feedback, setFeedback] = useState<{ manual?: string }>();
  const generation = useRef(0);
  useLayoutEffect(() => {
    setFeedback(undefined);
    return () => {
      generation.current++;
    };
  }, [report, locked, range]);
  const copy = async () => {
    if (locked || dragging) return;
    const id = ++generation.current;
    const text = matrixClipboardTSV(
      { labels, values: values.map((row) => row.map(String)) },
      area ? { row: area.top, column: area.left, endRow: area.bottom, endColumn: area.right } : undefined,
    );
    try {
      await navigator.clipboard.writeText(text);
      if (id === generation.current) setFeedback({});
    } catch {
      if (id === generation.current) setFeedback({ manual: text });
    }
  };
  const title = onReview ? t("autoComp.result") : zh ? "溢出矩阵" : "Spillover matrix";
  const hint =
    t("autoComp.review") + " " + (onReview ? t("autoComp.previewOnly") : zh ? "仅预览" : "Preview only");
  const copyLabel = range ? (zh ? "复制选区" : "Copy selection") : t("signal.copyMatrix");
  return (
    <div className="ac-spill">
      <div className="ac-toolbar ac-result-header">
        <h3 title={hint}>{title}</h3>
        <span role="status" title={summary}>
          {feedback && !feedback.manual && (zh ? "已复制 · " : "Copied · ")}
          {summary}
        </span>
        <button
          type="button"
          className="button compact"
          data-copy-spill=""
          disabled={locked || dragging}
          title={copyLabel + " · Ctrl/⌘+C"}
          onClick={() => void copy()}
        >
          <Clipboard size={12} />
          {copyLabel}
        </button>
        {onReview && (
          <button
            type="button"
            className="button compact"
            disabled={locked || dragging}
            data-review-source={source ?? ""}
            title={source}
            onClick={() => onReview(source)}
          >
            {zh ? "核对对照" : "Review controls"}
          </button>
        )}
      </div>
      {feedback?.manual && !locked && (
        <div className="ac-spill-text">
          <label>
            {zh ? "按 Ctrl/⌘+C 复制" : "Press Ctrl/⌘+C to copy"}
            <textarea
              aria-label={t("signal.clipboardText")}
              rows={3}
              value={feedback.manual}
              readOnly
              ref={(node) => {
                node?.select();
              }}
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                e.stopPropagation();
                e.preventDefault();
                setFeedback(undefined);
                grid.current?.focus();
              }}
            />
          </label>
          <button
            type="button"
            className="button compact"
            aria-label={t("signal.clipboardClose")}
            onClick={() => {
              setFeedback(undefined);
              grid.current?.focus();
            }}
          >
            <X size={13} />
          </button>
        </div>
      )}
      <div
        ref={grid}
        className="matrix-table-scroll ac-spill-grid"
        role="region"
        tabIndex={0}
        aria-label={title}
        aria-keyshortcuts="Control+C Meta+C Control+A Meta+A"
        onKeyDown={(e) => {
          if (e.defaultPrevented || e.nativeEvent.isComposing || e.altKey || locked) return;
          if (e.key === "Escape" && !range && !dragging) return;
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
            e.preventDefault();
            void copy();
          } else navigate(e);
          if (e.defaultPrevented) e.stopPropagation();
        }}
        {...events}
      >
        <table
          className="matrix-table"
          data-fit={fit || undefined}
          aria-label={hint}
          role="grid"
          aria-readonly
          aria-multiselectable
        >
          <thead>
            <tr>
              <th title={hint} aria-label={t("signal.matrixCorner")}>
                <span>{t("signal.matrixCorner")}</span>
                <span>{zh ? "来源 / 接收" : "From / To"}</span>
              </th>
              {labels.map((target, c) => (
                <th
                  key={target}
                  scope="col"
                  title={target}
                  data-c={c}
                  data-active={(!!area && c >= area.left && c <= area.right) || undefined}
                >
                  {target}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {labels.map((name, r) => (
              <tr key={name}>
                <th
                  scope="row"
                  title={name}
                  data-c={0}
                  data-r={r}
                  data-active={(!!area && r >= area.top && r <= area.bottom) || undefined}
                >
                  {name}
                </th>
                {labels.map((target, c) => {
                  const selected =
                    !!area && r >= area.top && r <= area.bottom && c >= area.left && c <= area.right;
                  const value = values[r]?.[c];
                  return (
                    <td
                      key={target}
                      data-r={r}
                      data-c={c}
                      data-main={r === c || undefined}
                      aria-selected={selected}
                      data-end={(end?.r === r && end.c === c) || undefined}
                      title={pair(r, c)}
                    >
                      <output aria-label={t("signal.cellPercent", { source: name, target })}>
                        {Number.isFinite(value) ? formatNumber(value) + "%" : "—"}
                      </output>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
