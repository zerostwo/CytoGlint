import { delimited } from "./batch-data";
import {
  copyIncludesHeaders, isStatisticsCopy, StatisticsCopyHeader, statisticsCopyHint, statisticsCopyKeys,
} from "./statistics-copy";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUpDown, Check, ClipboardCopy, ChartColumn, ChevronDown, ChevronUp, GripVertical, RefreshCw, WandSparkles, X } from "lucide-react";
import { matrixIssue, type CompTarget } from "./smart-preview";
import type { Sample, Statistic } from "./types";
import { gainStar, gainTitle, measurementGain, postGainFactor } from "./gain-indicator";
import { formatNumber } from "./display-number";
import { analysisOptions } from "./analysis-options";
import type { PlotStatisticsState } from "./PlotStatistics";
import { comparisonParent, comparisonPercent, comparisonTable, comparisonKey, comparisonRequest, comparisonGroups, comparisonPairs, comparisonQuadrant, comparisonMeasure, compareValues, compareDraft, type ComparisonDraft, type TargetAxis, type ComparisonRow } from "./quick-comparison";
import type { Results } from "./PlotStatisticsData";
import type { QuickInput } from "./quick-compensation";

type Point = { left: number; top: number };
export type ComparisonChoice = {
  session: object;
  key: string;
  a: string;
  b: string;
  axis: TargetAxis;
  follow: boolean;
  both: boolean;
  position?: Point;
  compact?: boolean;
  compactPosition?: Point;
};
export type ComparisonReader = Pick<PlotStatisticsState, "read" | "revision">;
type Props = {
  session: object;
  stats: ComparisonReader;
  rows: ComparisonRow[];
  populations: ComparisonRow[];
  choice?: ComparisonChoice;
  change: (next: ComparisonChoice | undefined) => void;
  zh: boolean;
  hint: string;
  blocked: boolean;
  draft?: ComparisonDraft;
  settled?: QuickInput;
  cancelDrag?: () => void;
  adjust?: (target:CompTarget)=>void;
};

function bounded({ left, top }: Point, panel: HTMLElement) {
  return {
    left: Math.max(4, Math.min(left, window.innerWidth - panel.offsetWidth - 4)),
    top: Math.max(4, Math.min(top, window.innerHeight - panel.offsetHeight - 4)),
  };
}
function beside(tile: DOMRect, w: number, h: number): Point | undefined {
  if (tile.bottom + h + 10 <= window.innerHeight) return { left: tile.left, top: tile.bottom + 2 };
  if (tile.right + w + 10 <= window.innerWidth) return { left: tile.right + 6, top: tile.top };
  if (tile.left >= w + 10) return { left: tile.left - w - 6, top: tile.top };
  if (tile.top >= h + 10) return { left: tile.left, top: tile.top - h - 6 };
}
function move(panel: HTMLElement, point: Point) {
  const p = bounded(point, panel);
  panel.style.left = p.left + "px";
  panel.style.top = p.top + "px";
  return p;
}

export function CompensationDelta({ sample, target, before, after, zh, decimals }: {
  sample: Sample; target: number; before?: Statistic[]; after: Statistic[]; zh: boolean; decimals: number;
}) {
  const channel = sample.channels[target]?.name;
  const gain = postGainFactor(sample, target);
  const median = (stat?: Statistic) => {
    const value = stat?.available !== false && stat?.channel === channel ? stat?.median : null;
    return formatNumber(value, decimals) + gainStar(measurementGain(gain, value));
  };
  return <span className="comp-delta" title={gainTitle(gain, zh)}>
    {zh ? "全量预览" : "Preview"} · {channel}{gainStar(gain)} {zh ? "中位数" : "median"} {median(before?.[target])} → {median(after[target])} · n {formatNumber(before?.[0]?.count,0)} → {formatNumber(after[0]?.count,0)}
  </span>;
}

export default function QuickComparison({
  stats, session, rows, populations, choice, change, zh, hint, blocked, draft, settled, cancelDrag, adjust,
}: Props) {
  const { sample, plot } = rows[0];
  const { x, y } = plot.settings;
  const key = comparisonKey(rows[0]);
  const a = rows.find((r) => r.gate.id === choice?.a),
    b = rows.find((r) => r.gate.id === choice?.b);
  const open = !!choice && choice.key === key && choice.session === session && !!a && !!b && a.key !== b.key;
  const trigger = useRef<HTMLButtonElement>(null),
    panel = useRef<HTMLElement>(null);
  const [autoFold, setAutoFold] = useState(false);
  const expanded = useRef({ width: 0, height: 0 });
  const compact = choice?.compact ?? autoFold;
  const position = compact ? choice?.compactPosition : choice?.position;
  const drag = useRef<{ x: number; y: number; id: number } | null>(null);
  const [attempt, retry] = useState(0);
  const l = (en: string, cn: string) => (zh ? cn : en);
  const title = l("Compare two gates", "两门比较");
  const close = () => {
    change(undefined);
    trigger.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (choice && !open) change(undefined);
  }, [choice, open, change]);
  useLayoutEffect(() => {
    if (!open || !panel.current) {
      setAutoFold(false);
      return;
    }
    const tile = trigger.current?.closest(".plot-tile");
    if (!tile) return;
    const place = () => {
      const el = panel.current;
      if (!el || drag.current) return;
      const rect = tile.getBoundingClientRect();
      const fit = beside(rect, el.offsetWidth, el.offsetHeight);
      if (!compact) expanded.current = { width: el.offsetWidth, height: el.offsetHeight };
      // If the full panel would cover a rail on a narrow screen, start with
      // the live deltas below the plot. A manual fold or placement wins.
      if (choice?.compact === undefined && !position) {
        const full = expanded.current;
        const room = beside(rect, Math.min(full.width, window.innerWidth - 8), full.height);
        setAutoFold(!room && rect.width + full.width + 10 > window.innerWidth && rect.bottom + 72 <= window.innerHeight);
      }
      move(el, position ?? fit ?? { left: rect.left + 6, top: rect.top + 70 });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(tile);
    observer.observe(panel.current);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [open, position, compact, choice?.compact]);

  // Reading is opt-in. A new workspace, pair, or transient preview
  // invalidates the previous result *during render*, before effects run.
  const { read, revision } = stats;
  const groups = useMemo(() => open ? comparisonGroups(populations) : undefined, [open, populations]);
  const options = useMemo(() => groups && a && b ? comparisonPairs(groups, a, b) : [], [groups, a, b]);
  const selected = a && b ? options.find(group => group.rows.includes(a) && group.rows.includes(b)) : undefined;
  const full = choice?.both ? selected?.rows : undefined;
  const query = useMemo(
    () => (open && !blocked ? { rows: full?.filter(row => row.count) ?? [a, b], read } : undefined),
    [open, blocked, a, b, full, read, revision, attempt],
  );
  const [result, setResult] = useState<{
    query: typeof query;
    results?: Results;
  }>();
  useEffect(() => {
    if (!query) {
      setResult(undefined);
      return;
    }
    let current = true;
    void query
      .read(query.rows, comparisonRequest, () => current)
      .then((results) => {
        if (current) setResult({ query, results });
      })
      .catch(() => {
        if (current) setResult({ query });
      });
    return () => {
      current = false;
    };
  }, [query]);
  const ready = query && result?.query === query;
  const results = ready ? result?.results : undefined;
  const incomplete = a && b && results?.get(a.key)?.status === "ready" && results.get(b.key)?.status === "ready";
  const measurements = (axis: TargetAxis) => {
    const live = blocked && open && draft && settled ? compareDraft(a, b, axis, draft, settled) : undefined;
    const values = results && a && b ? compareValues(a, b, axis, results) : undefined;
    return {
      live,
      first: live ? live.first.values : values?.first,
      second: live ? live.second.values : values?.second,
      delta: live ? live.delta : values?.delta,
    };
  };
  const primary = choice?.axis ?? "y";
  const { live, first, second, delta } = measurements(primary);
  const other = choice?.both ? measurements(primary === "x" ? "y" : "x") : undefined;

  const withHeader = useContext(StatisticsCopyHeader);
  const table = useMemo(() => results && a && b
    ? comparisonTable(a, b, primary, !!choice?.both, full, results, zh)
    : undefined, [results, a, b, primary, choice?.both, full, zh]);
  const [feedback, setFeedback] = useState<{ manual?: string }>();
  const copyId = useRef(0);
  useLayoutEffect(() => {
    setFeedback(undefined);
    return () => { copyId.current++; };
  }, [table, withHeader]);
  useEffect(() => {
    if (!feedback || feedback.manual) return;
    const timer = window.setTimeout(() => setFeedback(undefined), 1500);
    return () => window.clearTimeout(timer);
  }, [feedback]);
  const copyLabel = l("Copy comparison table", "复制比较表");
  const copyHint = statisticsCopyHint(zh, withHeader);
  async function copy(event: React.KeyboardEvent | React.MouseEvent) {
    if (!table) return;
    const id = ++copyId.current;
    const { header, body } = table;
    const text = delimited(copyIncludesHeaders(withHeader, event) ? [header, ...body] : body, "\t");
    try {
      await navigator.clipboard.writeText(text);
      if (id === copyId.current) setFeedback({});
    } catch {
      if (id === copyId.current) setFeedback({ manual: text });
    }
  }

  const names = useMemo(() => {
    const count = new Map<string, number>();
    for (const { gate } of populations) count.set(gate.name, (count.get(gate.name) ?? 0) + 1);
    return count;
  }, [populations]);
  function gateName({ gate: { id, name } }: ComparisonRow) {
    if (!name) return id;
    return names.get(name) === 1 ? name : name + " · " + id;
  }
  const gateSelect = (which: "a" | "b", row: ComparisonRow) =>
    choice && (
      <label>
        {which.toUpperCase()}
        <select
          className={"qc-gate-" + which}
          aria-label={l("Gate ", "门 ") + which.toUpperCase()}
          title={gateName(row)}
          value={row.gate.id}
          onChange={(e) => change({ ...choice, [which]: e.target.value })}
        >
          {rows.map((r) => (
            <option
              key={r.key}
              value={r.gate.id}
              disabled={r.gate.id === (which === "a" ? choice.b : choice.a)}
            >
              {gateName(r)}
            </option>
          ))}
        </select>
      </label>
    );
  const positionKey = compact ? "compactPosition" : "position";
  const pairName = a && b ? gateName(a) + " − " + gateName(b) : "";
  const toggleLabel = compact ? l("Show comparison details", "展开比较详情") : l("Show differences only", "只显示差值");
  const identity = sample.name + " · " + plot.name;
  const digits = analysisOptions().decimals;
  const parentLabel = l("% Parent", "占父群 %");
  const snapshot = blocked ? live && draft?.workspace.samples.find(s => s.id === sample.id) : sample;
  const parent = a && comparisonParent(a, snapshot);
  const parentTitle = parent
    ? [parentLabel, parent.name ?? l("All events", "全部事件"), formatNumber(parent.total, 0)].join(" · ")
    : parentLabel;
  const volume = (row: ComparisonRow, preview?: number) => {
    const n = blocked ? preview : row.count;
    const value = comparisonPercent(n, parent?.total);
    return <>
      <td>{formatNumber(n, 0)}</td>
      <td className="qc-parent" data-parent-percent={value ?? ""} title={parentTitle}>
        {value == null ? "—" : formatNumber(value, 2) + "%"}
      </td>
    </>;
  };
  const gainOf = (axis: TargetAxis) => postGainFactor(sample, plot.settings[axis]);
  const channelLabel = (axis: TargetAxis) => sample.channels[plot.settings[axis]].name + gainStar(gainOf(axis));
  const previewLabel = live && l("Preview", "预览") + (draft?.input.source === x ? " X→Y " : " Y→X ") + formatNumber(live.percent, 2) + "%";
  const status = live && draft?.workspace.quick_comparison !== undefined ? (
    live.first.count === 0 || live.second.count === 0
      ? l("Empty gate", "空门")
      : l("Incomplete channel data", "通道数据不完整")
  ) : live ? (
    first || second
      ? l("Release to update remaining statistics", "松手后更新其余统计")
      : l("Release to update means and medians", "松手后更新均值和中位数")
  ) : blocked ? (
    l("Pending adjustment", "等待调整完成")
  ) : !ready ? (
    l("Calculating…", "计算中…")
  ) : incomplete ? (
    l("Incomplete channel data", "通道数据不完整")
  ) : (
    <button type="button" onClick={() => retry((n) => n + 1)}>
      <RefreshCw size={12} />
      {l("Full statistics unavailable · Retry", "全量统计不可用 · 重试")}
    </button>
  );
  const readings = (target?: typeof first, opposite?: typeof first) => {
    const values = primary === "x" ? [target, opposite] : [opposite, target];
    return (["mean", "median"] as const).map(metric => {
      const reading = (axis: TargetAxis) => {
        const value = values[axis === "x" ? 0 : 1]?.[metric];
        const mark = measurementGain(gainOf(axis), value);
        const title = gainTitle(mark, zh, sample.channels[plot.settings[axis]].name);
        const text = formatNumber(value, digits) + gainStar(mark);
        return choice?.both
          ? <span key={axis} className="qc-value" data-axis={axis} title={title}>{text}</span>
          : <td key={metric} title={title}>{text}</td>;
      };
      return choice?.both ? <td key={metric}>{reading("x")}{reading("y")}</td> : reading(primary);
    });
  };
  return (
    <>
      <button
        type="button"
        ref={trigger}
        className="quick-compare"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={title}
        title={title + "\n" + hint}
        disabled={!open && blocked}
        onClick={() => {
          if (open) return close();
          const group = comparisonQuadrant(populations, rows[0], rows[1]);
          change({ session, key, a: rows[0].gate.id, b: rows[1].gate.id, axis: "y", follow:true, both:!!group });
          requestAnimationFrame(() => (panel.current?.querySelector("select") ?? panel.current?.querySelector<HTMLButtonElement>(".qc-fold"))?.focus({ preventScroll: true }));
        }}
      >
        <ChartColumn size={12} />
      </button>
      {open &&
        createPortal(
          <section
            ref={panel}
            role="dialog"
            aria-label={title}
            className="quick-comparison"
            data-sample-id={sample.id}
            data-plot-id={plot.id}
            data-compact={compact || undefined}
            data-target={choice.axis}
            data-both={choice.both || undefined}
            data-preview-percent={live?.percent}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.defaultPrevented || e.nativeEvent.isComposing) return;
              if (isStatisticsCopy(e)) {
                e.preventDefault();
                if (!e.repeat) void copy(e);
              } else if (e.key === "Escape") {
                e.preventDefault();
                (cancelDrag ?? close)();
              }
            }}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <header>
              <div
                title={identity}
                onPointerDown={(e) => {
                  if (!panel.current || e.button !== 0 || !e.isPrimary) return;
                  const r = panel.current.getBoundingClientRect();
                  drag.current = { x: e.clientX - r.left, y: e.clientY - r.top, id: e.pointerId };
                  e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerMove={(e) => {
                  const d = drag.current;
                  if (panel.current && d?.id === e.pointerId)
                    move(panel.current, { left: e.clientX - d.x, top: e.clientY - d.y });
                }}
                onLostPointerCapture={(e) => {
                  if (drag.current?.id !== e.pointerId || !panel.current) return;
                  drag.current = null;
                  const { left, top } = panel.current.getBoundingClientRect();
                  change({ ...choice, [positionKey]: { left, top } });
                }}
              >
                <GripVertical size={13} />
                {compact ? <>
                  <strong>{primary.toUpperCase()}</strong>
                  <span title={channelLabel(primary)}>{channelLabel(primary)}</span>
                  <span className="qc-pair-name" title={pairName}>{pairName}</span>
                </> : <><strong>{title}</strong><span>{identity}</span></>}
              </div>
              <button type="button" className="qc-copy" disabled={!table}
                aria-label={copyLabel} aria-keyshortcuts={statisticsCopyKeys}
                title={feedback && !feedback.manual ? l("Copied", "已复制") : copyLabel + "\n" + copyHint.title}
                onClick={copy}>
                {feedback && !feedback.manual ? <Check size={14}/> : <ClipboardCopy size={13}/>}
              </button>
              <button type="button" className="qc-fold" aria-expanded={!compact}
                aria-label={toggleLabel} title={toggleLabel}
                onClick={() => change({ ...choice, compact: !compact })}>
                {compact ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
              </button>
              <button type="button" aria-label={l("Close", "关闭")} onClick={close}>
                <X size={14} />
              </button>
            </header>
            {compact ? (
              <div className="qc-differences" role="status" title={identity + " · " + pairName}>
                {delta ? <>
                  {previewLabel && <span>{previewLabel}</span>}
                  {(["mean", "median"] as const).map(metric => {
                    const gain = measurementGain(gainOf(primary), delta[metric]);
                    return <span key={metric} data-metric={metric} title={gainTitle(gain, zh, sample.channels[plot.settings[primary]].name)}>
                      Δ {metric === "mean" ? l("Mean", "均值") : l("Median", "中位数")}
                      <b>{formatNumber(delta[metric], digits) + gainStar(gain)}</b>
                    </span>;
                  })}
                </> : status}
              </div>
            ) : <>
            <div className="qc-target">
              <label>
                {l("Target", "目标")}
                <select
                  aria-label={l("Target axis", "目标轴")}
                  className="qc-axis"
                  value={choice.follow ? "auto" : choice.axis}
                  onChange={(e) => {
                    const follow = e.target.value === "auto";
                    change({ ...choice, follow, axis: follow ? choice.axis : e.target.value as TargetAxis });
                  }}
                >
                  <option value="auto">{l("Follow", "跟随")} · {choice.axis === "y" ? "X → Y" : "Y → X"} · {channelLabel(choice.axis)}</option>
                  <option value="y">X → Y · {channelLabel("y")}</option>
                  <option value="x">Y → X · {channelLabel("x")}</option>
                </select>
              </label>
              <button type="button" className="qc-both" aria-pressed={choice.both}
                aria-label={l("Show both axes", "同时显示双轴")}
                title={l("Show both axes · highlight target", "同时显示双轴，突出目标轴")}
                onClick={()=>change({...choice,both:!choice.both})}>X Y</button>
              <span
                title={l(
                  "Working channel before axis scaling. All events in each gate.",
                  "坐标变换前的工作通道值，统计各门内全部事件。",
                )}
              >
                {previewLabel ?? l("All gated events", "门内全量")}
              </span>
            </div>
            {options.length > 0 && <label className="qc-quadrants">
              {l("Quadrants", "象限")}
              <select
                aria-label={l("Quadrant pair", "象限门对")}
                value={selected ? JSON.stringify([choice.a, choice.b]) : ""}
                title={pairName}
                onChange={event => {
                  const value = event.target.value;
                  const pair = options.flatMap(group => group.pairs).find(item => item.value === value);
                  if (pair && !pair.disabled)
                    change({ ...choice, a: pair.first.gate.id, b: pair.second.gate.id });
                }}
              >
                <option value="" disabled>{l("Choose a pair", "选择两门")}</option>
                {options.map(({ id, rows, pairs }, index) => (
                  <optgroup key={id} label={l("Group ", "组 ") + (index + 1) + " · " + rows.map(gateName).join(" / ")}>
                    {pairs.map(({ value, first, second, arrow, disabled }) => (
                      <option key={value} value={value} disabled={disabled}>
                        {arrow}　{gateName(first)} − {gateName(second)}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>}
            <div className="qc-scroll">
            <table aria-live="polite">
              <thead>
                <tr>
                  <th>
                    <button
                      type="button"
                      title={l("Swap gates", "互换两门")}
                      aria-label={l("Swap gates", "互换两门")}
                      onClick={() => change({ ...choice, a: choice.b, b: choice.a })}
                    >
                      {l("Gate", "门")} <ArrowUpDown size={11} />
                    </button>
                  </th>
                  <th>{l("Events", "事件数")}</th>
                  <th title={parentTitle}>{parentLabel}</th>
                  <th>{l("Mean", "均值")}</th>
                  <th>{l("Median", "中位数")}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th>{gateSelect("a", a)}</th>
                  {volume(a, live?.first.count)}
                  {readings(first, other?.first)}
                </tr>
                <tr>
                  <th>{gateSelect("b", b)}</th>
                  {volume(b, live?.second.count)}
                  {readings(second, other?.second)}
                </tr>
                {full?.filter(r=>r!==a && r!==b).map(row =>
                  <tr key={row.key} className="qc-extra" data-gate={row.gate.id}
                    title={blocked ? l("Release to refresh means and medians", "松手后更新均值和中位数") : undefined}>
                    <th title={gateName(row)}>{gateName(row)}</th>
                    {volume(row, live?.sectors?.get(row.key))}
                    {readings(results && comparisonMeasure(row, primary, results),
                      results && comparisonMeasure(row, primary === "x" ? "y" : "x", results))}
                  </tr>
                )}
                <tr>
                  {delta ? (
                    <>
                      <th colSpan={3}>Δ · A − B</th>
                      {readings(delta, other?.delta)}
                    </>
                  ) : (
                    <td colSpan={5} className="qc-state" role="status">
                      {status}
                    </td>
                  )}
                </tr>
              </tbody>
            </table>
            </div>
            {adjust && !matrixIssue(sample) && <div className="qc-adjust">
              <WandSparkles size={13}/>{l("Adjust from negative gate", "以阴性门微调")}
              {[a,b].map((row,i)=>{
                const name = i===0 ? "A" : "B";
                const hint = l("Review gate ", "复核门 ") + name + " · " + gateName(row);
                return <button type="button" key={row.key} title={hint} aria-label={hint}
                  aria-haspopup="dialog" data-adjust-from={name} disabled={blocked || !ready || !delta || row.count < 200}
                  onClick={()=>adjust({sampleId:sample.id,plotId:plot.id,gateId:row.gate.id,
                    source:choice.axis==="y"?x:y, target:choice.axis==="y"?y:x})}>{name}</button>;
              })}
            </div>}
            </>}
          </section>,
          document.body,
        )}
      {table && feedback?.manual && createPortal(
        <dialog className="gm-copy" aria-label={copyLabel}
          onKeyDown={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}
          onClick={e => e.stopPropagation()} onCancel={() => setFeedback(undefined)}
          ref={el => {
            if (el && !el.open) {
              el.showModal();
              el.querySelector("textarea")?.select();
            }
          }}>
          <label>
            {l("Press Ctrl/⌘+C to copy the table", "按 Ctrl/⌘+C 复制比较表")}
            <textarea readOnly value={feedback.manual}/>
          </label>
          <button type="button" onClick={() => setFeedback(undefined)}>{l("Close", "关闭")}</button>
        </dialog>, document.body)}
    </>
  );
}
