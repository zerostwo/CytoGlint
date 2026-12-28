import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { ClipboardCopy, Columns3 } from "lucide-react";
import { GateMenu, type GateMenuPoint } from "./GateManagerMenu";
import { useI18n } from "./i18n";
import type { Sample, Statistic } from "./types";
import StatisticsRows, { type useStatisticsLayout } from "./StatisticsRows";
import { useStatisticsRange } from "./use-statistics-range";
import { bounds } from "./PlotStatisticsData";
import { signalLabel, sortedRows, statisticValue } from "./display-statistics";
import { delimited } from "./batch-data";
import { SelectionButtons } from "./HomeClipboard";
import {
  copyIncludesHeaders, isStatisticsCopy, StatisticsCopyHeader, statisticsCopyHint, statisticsCopyKeys,
} from "./statistics-copy";
import "./styles/PopulationGrid.css";

export default function PopulationGrid({
  layout, sample, scope, statistics, useNcf, disabled, notify,
}: {
  layout: ReturnType<typeof useStatisticsLayout>;
  sample?: Sample;
  scope?: string;
  statistics: Statistic[];
  useNcf: boolean;
  disabled: boolean;
  notify: (text: string) => void;
}) {
  const { t, locale } = useI18n();
  const zh = locale === "zh-CN";
  const { sort, fields, labels } = layout;
  const withHeader = useContext(StatisticsCopyHeader);
  const locked = disabled || !sample || !statistics.length;
  const token = useMemo(() => ({}), [sample, scope, statistics, fields.join(","), sort, useNcf, locale, locked]);
  const { grid, range, dragging, events, navigate } = useStatisticsRange(
    token, statistics.length, labels.length, locked, false, true,
  );
  const rect = range && bounds(range);
  const canCopy = !locked && !dragging;
  const [manual, show] = useState<string>();
  const [menu, open] = useState<GateMenuPoint>();
  const close = useCallback(() => open(undefined), []);
  const attempt = useRef(0);
  // A delayed clipboard rejection belongs only to the original cell range.
  useLayoutEffect(() => {
    show(undefined);
    close();
    return () => { attempt.current++; };
  }, [token, range, close]);

  const hint = statisticsCopyHint(zh, withHeader);
  const label = rect ? (zh ? "复制所选单元格" : "Copy selected cells") :
    (zh ? "复制群体统计" : "Copy population statistics");
  // Close the modal before restoring the grid. Its focus also owns Edit > Copy.
  const dismissManual = (event: React.SyntheticEvent<HTMLElement>) => {
    event.preventDefault();
    event.currentTarget.closest("dialog")?.close();
    show(undefined);
    grid.current?.focus({ preventScroll: true });
  };
  const copy = (event: KeyboardEvent | MouseEvent) => copyCells(copyIncludesHeaders(withHeader, event));
  const copyCells = async (headers: boolean) => {
    if (!canCopy) return;
    const id = ++attempt.current;
    const { top, bottom, left, right } = rect ??
      { top: 0, bottom: statistics.length - 1, left: 0, right: fields.length };
    // Preserve displayed order and method, with unrounded numeric cells.
    const rows = sortedRows(statistics, sort, useNcf).slice(top, bottom + 1).map(({ stat, i }) => [
      stat.channel + signalLabel(stat, sample?.channels[i]),
      ...fields.map(k => statisticValue(stat, k, useNcf)),
    ].slice(left, right + 1));
    if (headers) rows.unshift(labels.slice(left, right + 1));
    const text = delimited(rows, "\t");
    try {
      await navigator.clipboard.writeText(text);
      if (id === attempt.current) notify(zh ? "已复制群体统计" : "Population statistics copied");
    } catch {
      if (id === attempt.current) show(text);
    }
  };
  const cell = (r: number, c: number) => ({
    "data-r": r, "data-c": c,
    "data-end": (range?.end.r === r && range.end.c === c) || undefined,
    "aria-selected": !!rect && r >= rect.top && r <= rect.bottom && c >= rect.left && c <= rect.right,
  });

  return <>
    {!disabled && <SelectionButtons grid={grid} commands={{
      copy: { label, invoke: canCopy ? copy : undefined, hint: label + "\n" + hint.title },
      paste: { label: zh ? "粘贴" : "Paste", hint: zh ? "统计结果只读" : "Results are read-only" },
    }}/>}
    <div ref={grid} className="manager-table-scroll population-grid" tabIndex={locked ? -1 : 0}
      role="region" aria-label={t("app.statistics")} aria-keyshortcuts={statisticsCopyKeys + " Shift+F10"}
      data-selecting={dragging || undefined}
      onContextMenu={e => {
        if (!canCopy) return;
        e.preventDefault();
        e.stopPropagation();
        open({ x: e.clientX, y: e.clientY, trigger: e.currentTarget });
      }}
      onKeyDown={e => {
        if (e.altKey && !dragging) return;
        e.stopPropagation();
        if (e.defaultPrevented || e.nativeEvent.isComposing) return;
        if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
          e.preventDefault();
          if (!canCopy || e.repeat) return;
          const trigger = e.currentTarget;
          const view = trigger.getBoundingClientRect();
          const end = trigger.querySelector("td[data-end]")?.getBoundingClientRect();
          open({
            x: end ? Math.max(view.left, Math.min(view.right, end.left)) : view.left,
            y: end ? Math.max(view.top, Math.min(view.bottom, end.bottom)) : view.top,
            trigger,
          });
        } else if (isStatisticsCopy(e)) {
          e.preventDefault();
          if (!e.repeat) void copy(e);
        } else if (e.target === e.currentTarget || e.key !== " ") navigate(e);
      }}
      {...events}>
      <table className="statistics-table" role="grid" aria-label={t("app.statistics")} aria-multiselectable="true">
        <thead>{layout.headers(
          <button type="button" data-copy-table="population" disabled={!canCopy}
            aria-label={label} title={label + "\n" + hint.title} onClick={copy}>
            <ClipboardCopy size={13}/>
          </button>
        )}</thead>
        <tbody>
          <StatisticsRows sample={sample} channels={sample?.channels} statistics={statistics}
            sort={sort} fields={fields} useNcf={useNcf} cell={cell}/>
        </tbody>
      </table>
    </div>
    {menu && canCopy && <GateMenu point={menu} close={close} label={t("app.statistics")}>
      <div className="studio-items population-copy">
        <strong>{rect
          ? (zh ? "复制选区" : "Copy selection") + " · " + (rect.bottom - rect.top + 1) + " × " + (rect.right - rect.left + 1)
          : (zh ? "复制整表" : "Copy table")}</strong>
        {[true, false].map(headers =>
          <button key={String(headers)} type="button" role="menuitem" onClick={() => {
            close();
            menu.trigger.focus({ preventScroll: true });
            void copyCells(headers);
          }}>
            <span><ClipboardCopy size={13}/></span>
            <span>{headers ? (zh ? "含表头" : "With headers") : (zh ? "不含表头" : "Without headers")}</span>
            <kbd>{headers === withHeader ? "Ctrl/⌘+C" : "Shift+C"}</kbd>
          </button>
        )}
        <hr/>
        <button type="button" role="menuitem" aria-haspopup="dialog" onClick={() => {
          close();
          menu.trigger.focus({ preventScroll: true });
          layout.openColumns();
        }}>
          <span><Columns3 size={13}/></span>
          <span>{zh ? "统计列" : "Statistics columns"}</span>
        </button>
      </div>
    </GateMenu>}
    {manual && canCopy && <dialog className="gm-copy" aria-label={label}
      ref={el => {
        if (el && !el.open) {
          el.showModal();
          el.querySelector("textarea")?.select();
        }
      }}
      onCancel={dismissManual}>
      <label>
        {zh ? "按 Ctrl/⌘+C 复制单元格" : "Press Ctrl/⌘+C to copy the cells"}
        <textarea readOnly value={manual}/>
      </label>
      <button type="button" onClick={dismissManual}>{zh ? "关闭" : "Close"}</button>
    </dialog>}
  </>;
}
