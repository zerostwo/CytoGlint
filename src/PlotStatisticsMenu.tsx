import { useDisplayChannels } from "./AliasContext";
import { gainStar, gainTitle, postGainFactor } from "./gain-indicator";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Clipboard, Minus, X } from "lucide-react";
import type { PlotState, Sample } from "./types";
import type { PlotStatisticsState } from "./PlotStatistics";
import { layerGains, statisticsTargets } from "./PlotStatisticsScope";
import { copyHeaderLabel, copyIncludesHeaders, isStatisticsCopy, statisticsCopyHint } from "./statistics-copy";
import {
  axes,
  basicMetrics,
  bounds,
  type Selection,
  type Source,
  channelMetrics,
  fieldsForPlot,
  initialFields,
  metricName,
  preset,
  parsePercentiles,
  rankName,
  ranks,
  requests,
  statisticCheckState,
  statisticRowAxes,
  switchStatisticAxis,
} from "./PlotStatisticsData";

export default function PlotStatisticsMenu({
  state,
  sample,
  plot,
  overlay,
  sources,
  point,
  onCopy,
  selection,
  selectionExpired,
  close,
}: {
  state: PlotStatisticsState;
  sample: Sample;
  plot: PlotState;
  overlay: boolean;
  sources: Source[];
  selection?: Selection;
  selectionExpired: boolean;
  onCopy?: (header: boolean) => void;
  point: { x: number; y: number; host?: Element | null; copyFirst: boolean };
  close: () => void;
}) {
  const { l } = state;
  const area = selection && bounds(selection);
  const size = area && (area.bottom - area.top + 1) + " × " + (area.right - area.left + 1);
  const scope = area ? l("Copy selection", "复制选区") + " · " + size : l("Copy table", "复制整表");
  const zh = l("en", "zh") === "zh";
  const channels = useDisplayChannels(sample);
  const dialog = useRef<HTMLDialogElement>(null);
  const [rank, setRank] = useState("");
  const [notice, say] = useState("");
  const [revert, setRevert] = useState<{ run: () => void }>();
  // Old histogram layouts can contain Y entries from a 2D preference.
  // Only visible choices can be edited, propagated or promoted to a default.
  const fields = fieldsForPlot(state.fields(sample, plot, overlay), plot);
  const targets = statisticsTargets(sample);
  const histograms = targets.filter((p) => p.kind === "histogram").length;
  const onlyY = fields.every((id) => id.startsWith("y."));
  const histogramHint = onlyY ? l("Y only · Histograms use Count", "仅 Y 轴 · 直方图显示事件数") : "";
  const total = targets.length + l(targets.length === 1 ? " plot" : " plots", " 张图");
  const targetInfo = sample.name + " · " + total +
    (histograms ? " · " + histograms + l(histograms === 1 ? " histogram" : " histograms", " 张直方图") : "");
  const hidden = state.hidden(sample, plot, overlay) ?? {};
  const matchesDefault = fields.length === state.defaults.length && fields.every((f) => state.defaults.includes(f));
  const visibleAxes = plot.kind === "histogram" ? axes.slice(0, 1) : axes;
  const targetsForRow = statisticRowAxes(fields, plot.kind);
  const axisLabel = targetsForRow.join(" + ").toUpperCase();
  const extra = Array.from(new Set([...preset, ...ranks(fields)])).sort((a, b) => a - b);
  const limit = l("At most 16 additional percentiles.", "最多可选 16 个额外百分位。");
  const save = (next: string[], stash = hidden) => {
    if (requests(next).percentiles.length > 16) {
      say(limit);
      return false;
    }
    if (!next.length || (plot.kind === "histogram" && next.every((id) => id.startsWith("y.")))) {
      say(l("Keep at least one visible statistic.", "至少保留一项可见统计量。"));
      return false;
    }
    const keep = { ...stash };
    for (const axis of axes) {
      if (next.some((f) => f.startsWith(axis + "."))) delete keep[axis];
    }
    setRevert(undefined);
    state.setFields(sample, plot, overlay, next, keep);
    say("");
    return true;
  };
  const checkbox = (id: string, label: string) => {
    const checked = fields.includes(id);
    return (
      <input
        type="checkbox"
        checked={checked}
        aria-label={label}
        onChange={() => save(checked ? fields.filter((f) => f !== id) : Array.from(new Set([...fields, id])))}
      />
    );
  };
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    const preferred = point.copyFirst && node.querySelector<HTMLButtonElement>("[data-default-copy]:enabled");
    (preferred || node.querySelector<HTMLInputElement>(".ps-measures input"))?.focus({ preventScroll: true });
    const reposition = () => {
      node.style.left = Math.max(4, Math.min(point.x, window.innerWidth - node.offsetWidth - 5)) + "px";
      node.style.top = Math.max(4, Math.min(point.y, window.innerHeight - node.offsetHeight - 5)) + "px";
    };
    reposition();
    const observer = new ResizeObserver(reposition);
    observer.observe(node);
    window.addEventListener("resize", reposition);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", reposition);
      node.close();
    };
  }, [point]);
  const title = l("Plot statistics columns", "图下统计列");
  const rankLabel = l("Percentile", "百分位");
  function add(text = rank) {
    const values = parsePercentiles(text);
    if (!values) {
      say(l("Enter percentiles from 0 to 100.", "请输入 0 至 100 的百分位。"));
      return;
    }
    const targets = values.flatMap((n) => targetsForRow.map((ax) => ax + "." + rankName(n)));
    if (save([...new Set([...fields, ...targets])])) setRank("");
  }
  const toggle = (targets: string[]) => {
    const all = statisticCheckState(fields, targets) === true;
    save(all ? fields.filter((id) => !targets.includes(id)) : [...new Set([...fields, ...targets])]);
  };
  const group = (name: string, keys: string[]) => (
    <section aria-label={name}>
      <div className="ps-axis-choice">
        <strong>{name}</strong>
        {visibleAxes.map((axis) => {
          const targets = keys.map((k) => axis + "." + k);
          const label = axis.toUpperCase() + " · " + name;
          return (
            <button
              type="button"
              key={axis}
              aria-label={label}
              title={label + " · " + l("Select or clear column", "选中或清除整列")}
              aria-pressed={statisticCheckState(fields, targets)}
              onClick={() => toggle(targets)}
            >
              {axis.toUpperCase()}
            </button>
          );
        })}
      </div>
      {keys.map((k) => {
        const metric = metricName(k, l);
        const targets = targetsForRow.map((axis) => axis + "." + k);
        const checked = statisticCheckState(fields, targets);
        return (
          <div key={k} className="ps-axis-choice">
            <button
              type="button"
              className="ps-metric"
              title={metric + " · " + axisLabel}
              aria-pressed={checked}
              onClick={() => toggle(targets)}
            >
              {checked === "mixed" ? <Minus size={11} aria-hidden /> : <Check size={11} aria-hidden />}
              <span>{metric}</span>
            </button>
            {visibleAxes.map((axis) => {
              const title = axis.toUpperCase() + " " + metric;
              return (
                <label key={axis} title={title}>
                  {checkbox(axis + "." + k, title)}
                </label>
              );
            })}
          </div>
        );
      })}
    </section>
  );
  return createPortal(
    <dialog
      ref={dialog}
      className="ps-menu"
      aria-label={title}
      onKeyDown={(e) => {
        if (e.defaultPrevented || e.nativeEvent.isComposing || !onCopy) return;
        const target = e.target as HTMLElement;
        if (target.closest(".ps-rank input")) return;
        if (isStatisticsCopy(e)) {
          e.preventDefault();
          if (!e.repeat) onCopy(copyIncludesHeaders(state.withHeader, e));
        } else if (target.closest(".ps-copy-now button") && !e.altKey && !e.ctrlKey && !e.metaKey &&
                   ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
          e.preventDefault();
          e.currentTarget.querySelector<HTMLButtonElement>(".ps-copy-now button:enabled:not(:focus)")?.focus();
        }
      }}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onPointerDown={(e) => {
        if (e.target === dialog.current) {
          const b = e.currentTarget.getBoundingClientRect();
          if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) close();
        }
      }}
    >
      <header>
        <strong>{title}</strong>
        <button onClick={close} aria-label={l("Close", "关闭")}>
          <X size={14} />
        </button>
      </header>
      <div className="ps-copy-now" role="group" aria-label={scope}>
        {selectionExpired ? (
          <span role="status">{l("Table changed. Reselect cells to copy.", "统计表已更新，请重新选择单元格。")}</span>
        ) : (
          <>
            <strong title={scope}>
              <Clipboard size={12} aria-hidden />
              <span>{scope}</span>
              <b>{size ?? l("All", "整表")}</b>
            </strong>
            {[true, false].map((include) => {
              const preferred = include === state.withHeader;
              return (
                <button
                  key={String(include)}
                  data-default-copy={preferred || undefined}
                  disabled={!onCopy}
                  aria-keyshortcuts={preferred ? "Control+C Meta+C" : "Shift+C"}
                  title={preferred ? "Ctrl/⌘+C" : "Shift+C"}
                  onClick={() => onCopy?.(include)}
                >
                  {include ? l("With headers", "含表头") : l("Without headers", "不含表头")}
                  <kbd aria-hidden>{preferred ? "Ctrl+C" : "Shift+C"}</kbd>
                </button>
              );
            })}
          </>
        )}
      </div>
      <div className="ps-measures">
        {(Object.keys(basicMetrics) as (keyof typeof basicMetrics)[]).map((k) => {
          const label = l(basicMetrics[k][0], basicMetrics[k][1]);
          return (
            <label key={k}>
              {checkbox(k, label)}
              {label}
            </label>
          );
        })}
        {state.openSetting && !overlay && (
          <button
            onClick={() => {
              close();
              state.openSetting?.(sample.id);
            }}
          >
            {l("Abs. count…", "绝对计数…")}
          </button>
        )}
      </div>
      <div className="ps-channel-names">
        {visibleAxes.map((axis) => {
          const index = plot.settings[axis],
            ch = channels[index],
            gain = overlay ? undefined : postGainFactor(sample, index);
          const gains = overlay ? layerGains(sources, axis, zh) : [];
          const gainDetail = gains.join(", ") || gainTitle(gain, zh);
          const text = [ch?.name, ch?.label !== ch?.name && ch?.label].filter(Boolean).join(" · ");
          return (
            <label key={axis} title={overlay ? [text, ...gains].join("\n") : gainTitle(gain, zh, text)}>
              <input
                type="checkbox"
                checked={fields.some((f) => f.startsWith(axis + "."))}
                aria-label={axis.toUpperCase() + l(" axis statistics", " 轴统计")}
                aria-description={gainDetail}
                onChange={() => {
                  const next = switchStatisticAxis(fields, hidden, axis);
                  save(next.fields, next.hidden);
                }}
              />
              <b>{axis.toUpperCase()} · {text}</b>
              {gainDetail && <strong aria-hidden="true">{gainStar(true)}</strong>}
            </label>
          );
        })}
      </div>
      <div className="ps-choices">
        {group(l("Parameter", "参数"), Object.keys(channelMetrics))}
        {group(rankLabel, extra.map(rankName))}
      </div>
      <div className="ps-rank">
        <label>
          {rankLabel}
          <input
            type="number"
            min="0"
            max="100"
            step="any"
            aria-label={rankLabel}
            value={rank}
            title={l("Paste one or more percentiles, e.g. 10, 50, 90", "可粘贴多个百分位，例如 10, 50, 90")}
            onPaste={(e) => {
              const text = e.clipboardData.getData("text").trim();
              if (/[\s,，;；]/u.test(text)) {
                e.preventDefault();
                add(text);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                add();
              }
            }}
            onChange={(e) => setRank(e.target.value)}
          />
        </label>
        <button disabled={!rank} title={rankLabel + " · " + axisLabel} onClick={() => add()}>
          {l("Add", "添加")}
        </button>
        <button
          title={l("Factory columns for this plot", "当前图恢复出厂列")}
          onClick={() => save(fieldsForPlot(initialFields, plot), {})}
        >
          {l("Reset", "重置")}
        </button>
      </div>
      {fields.some((id) => id.endsWith(".hpcv")) && (
        <small>
          {l(
            "HPCV uses 256 linear bins. Unresolved peaks stay blank.",
            "HPCV 采用 256 个等宽线性箱，无法确定半高宽时留空。",
          )}
        </small>
      )}
      <label className="ps-copy-choice" title={statisticsCopyHint(zh, state.withHeader).title}>
        <input
          type="checkbox"
          checked={state.withHeader}
          onChange={(e) => state.setWithHeader(e.target.checked)}
        />
        {copyHeaderLabel(zh)}
      </label>
      {(notice || histogramHint || revert) && (
        <div className="ps-result">
          <small role="status">{[notice, histogramHint].filter(Boolean).join(" · ")}</small>
          {revert && (
            <button
              title={l("Undo Apply to all", "撤销应用到全部")}
              onClick={() => {
                revert.run();
                setRevert(undefined);
                say(l("Sample columns restored", "已恢复样本各图的列"));
              }}
            >
              {l("Undo", "撤销")}
            </button>
          )}
        </div>
      )}
      <footer>
        <button
          title={l("Use new plot defaults on this plot", "当前图使用新图默认列")}
          onClick={() => {
            if (save(fieldsForPlot(state.defaults, plot), {}) &&
                plot.kind === "histogram" && state.defaults.every((id) => id.startsWith("y."))) {
              say(l("Y only. Showing Count for this histogram.", "默认列仅含 Y 轴，直方图显示事件数。"));
            }
          }}
        >
          {l("Use default", "使用默认")}
        </button>
        <button
          aria-pressed={matchesDefault}
          title={l("Use these columns for new plots", "将这些列设为新图默认值")}
          onClick={() => {
            setRevert(undefined);
            state.setDefault(fields);
            say(l("New plot default", "已设为新图默认值"));
          }}
        >
          {matchesDefault && <Check aria-hidden size={12} />}
          {l("Set as default", "设为默认")}
        </button>
        <button
          title={l("All plots of this sample", "此样本的全部图") + " · " + targetInfo}
          onClick={() => {
            const undo = state.applyAll(sample, fields, plot, overlay);
            if (undo) setRevert({ run: undo });
            say(l("Applied to ", "已应用到 ") + total);
          }}
        >
          {l("Apply to all", "应用到全部")}
        </button>
        <button onClick={close}>{l("Done", "完成")}</button>
      </footer>
    </dialog>,
    // Retain the workspace theme. showModal still places this in the top layer.
    point.host ?? document.body,
  );
}
