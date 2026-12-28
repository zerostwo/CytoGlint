import { gainStar, gainTitle, plotGain, postGainFactor } from "./gain-indicator";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { type PlotStatisticsState } from "./PlotStatistics";
import {
  channelMetrics,
  basicMetrics,
  layoutFields,
  preset,
  rankName,
  ranks,
  type HiddenStatistics,
  columns,
  fieldsForPlot,
  gridRows,
  displayCell,
  populations,
  requests,
  type Results,
} from "./PlotStatisticsData";
import type { PlotCapture, ReportTable } from "./report-assets";
import type { ReportItem } from "./report-layout";
import { formatNumber } from "./display-number";
import { analysisOptions } from "./analysis-options";
import { reportCells } from "./fit-report";
import { curves, defaultDisplay } from "./fit-panel";
import FitChart from "./FitChart";
import type { ReportFit } from "./report-analysis";
import { reportFitAppearance, type FitFormats } from "./fit-appearance";

export const FitReportStyle = createContext<FitFormats | null>(null);

export function ReportMissing({ zh }: { zh: boolean }) {
  return (
    <div className="report-missing" data-report-blocked="unavailable">
      {zh ? "无匹配数据，请更换或移除" : "No matching data. Replace or remove."}
    </div>
  );
}
export function ReportGrid({ item: r, table, zh }: { item: ReportItem; table: ReportTable; zh: boolean }) {
  const rows = table.rows.slice(r.start, r.start + r.limit);
  if (!rows.length || !table.columns.length) return <ReportMissing zh={zh} />;
  const size = Math.max(
    6,
    Math.min(r.size, ((r.h - 5) / (rows.length + 2)) * 0.61, r.w / (table.columns.length * 6.7)),
  );
  if ((rows.length + 2) * 6 * 1.35 > r.h)
    return (
      <div data-report-blocked="overflow" className="report-missing">
        {zh ? "请增高表格或减少行数" : "Increase table height or reduce the row count."}
      </div>
    );
  return (
    <div className="report-data" style={{ fontSize: size }}>
      <b title={table.name}>{table.name}</b>
      <table>
        <thead>
          <tr>
            {table.columns.map((name, i) => (
              <th key={i} title={name}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((v, j) => (
                <td title={table.raw?.[i + r.start]?.[j] ?? v} key={j}>
                  {v}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function reportFields(p: PlotCapture, state: PlotStatisticsState, selected?: string[]) {
  const { sample, plot } = p.source;
  return fieldsForPlot(selected ? layoutFields(selected) : state.fields(sample, plot), plot);
}
export function plotColumns(
  p: PlotCapture, state: PlotStatisticsState, selected?: string[], more = false, hidden: HiddenStatistics = {},
) {
  const src = p.source;
  const fields = reportFields(p, state, selected);
  // Offer the same custom percentile rows on both axes, including the hidden
  // ones. Only the visible selection goes into the calculation below.
  const offered = more
    ? [...preset, ...ranks([...fields, ...state.fields(src.sample, src.plot), ...(hidden.x ?? []), ...(hidden.y ?? [])])]
    : [];
  const extras = more
    ? [
        ...Object.keys(basicMetrics),
        ...["x", "y"].flatMap((axis) =>
          [...Object.keys(channelMetrics), ...offered.map(rankName)].map((k) => axis + "." + k),
        ),
      ]
    : [];
  return columns(src, [...fields, ...extras], state.l).filter(
    (c) => more || !selected || selected.includes(c.id),
  );
}

export function ReportPlotStats({
  item: r,
  plot: p,
  state,
  zh,
}: {
  item: ReportItem;
  plot: PlotCapture;
  state: PlotStatisticsState;
  zh: boolean;
}) {
  const { sample, plot } = p.source;
  const fields = reportFields(p, state, r.columns);
  const signature = JSON.stringify(fields);
  const query = useMemo(
    () => ({ rows: populations([p.source]), opts: requests(fields) }),
    [state.revision, p, signature],
  );
  const [loaded, store] = useState<{ query: typeof query; results?: Results }>();
  useEffect(() => {
    let current = true;
    state
      .read(query.rows, query.opts, () => current)
      .then((results) => {
        if (current) store({ query, results });
      })
      .catch(() => {
        if (current) store({ query });
      });
    return () => {
      current = false;
    };
  }, [query, state.read]);
  const cols = plotColumns(p, state, r.columns);
  if (r.columns && r.columns.includes("absolute") !== r.columns.includes("unit"))
    return <ReportMissing zh={zh} />;
  if (loaded?.query !== query)
    return (
      <div className="report-data" data-report-blocked="pending">
        {zh ? "正在计算图下统计…" : "Computing plot statistics…"}
      </div>
    );
  if (!loaded.results || !cols.length || (r.columns && r.columns.length !== cols.length))
    return <ReportMissing zh={zh} />;
  const rows = gridRows(
    query.rows,
    cols,
    loaded.results,
    query.opts,
    state.preferNcf,
    state.l,
    state.setting,
  );
  if (rows.some((row) => ["missing", "failed", "stale"].includes(row.status)))
    return (
      <div className="report-missing" data-report-blocked="failed">
        {zh ? "未取得当前统计，请刷新" : "Current statistics unavailable. Refresh to retry."}
      </div>
    );
  const decimals = analysisOptions().decimals;
  const axes = (["x", "y"] as const)
    .filter((axis) => cols.some((c) => c.id.startsWith(axis + ".")))
    .map((axis) => axis.toUpperCase() + " " + sample.channels[plot.settings[axis]]?.name +
      gainStar(postGainFactor(sample, plot.settings[axis])));
  const source = rows.some((row) => row.ncf) ? (zh ? "† NCF 1.5.6 推断" : "† NCF 1.5.6 inferred") : "";
  const table = {
    name: [sample.name, plot.name, ...axes, source].filter(Boolean).join(" · "),
    columns: cols.map((c) => c.title + gainStar(plotGain(p.source, c.id))),
    raw: rows.map((row) => row.cells.map((v) => String(v ?? ""))),
    rows: rows.map((row) =>
      row.cells.map((v, j) =>
        v == null
          ? "—"
          : typeof v === "number"
            ? displayCell(v, cols[j], decimals) +
              gainStar(plotGain(row.population, cols[j].id))
            : v + (row.ncf && cols[j].id === "gate" ? " †" : ""),
      ),
    ),
  };
  return <ReportGrid table={table} item={r} zh={zh} />;
}

export function ReportFitChart({ fit, item, zh }: { fit: ReportFit; item: ReportItem; zh: boolean }) {
  const svg = useRef<SVGSVGElement>(null);
  const style = reportFitAppearance(useContext(FitReportStyle), fit.record);
  const cells = reportCells(fit.result, zh, fit.gain).filter((c) => !item.columns || item.columns.includes(c.key));
  if (!cells.length || (item.columns && item.columns.length !== cells.length))
    return <ReportMissing zh={zh} />;
  const display = style?.display ?? defaultDisplay;
  const series = curves(fit.result, display, zh);
  const groups = item.w > 500 ? 3 : 2;
  const size = Math.min(
    item.size,
    Math.max(7, Math.floor((item.h * 0.52) / Math.ceil(cells.length / groups) / 1.5)),
  );
  const n = [fit.result.included, fit.result.selected_events].map((n) => formatNumber(n, 0)).join(" / ");
  const title = [fit.record.sample, fit.label, n].join(" · ");
  return (
    <div className="report-fit" style={{ fontSize: size }}>
      <b title={title}>{title}</b>
      <FitChart
        svg={svg}
        input={fit.record.input}
        result={fit.result}
        display={display}
        format={style?.format}
        series={series}
        channel={fit.record.channel + gainStar(fit.gain)}
        status={zh ? "拟合收敛" : "Converged"}
        disabled
        onEdit={() => {}}
      />
      <div className="report-curves">
        {series.filter(c => c.id === "total" ? display.sum : display.components).map((c) => (
          <span key={c.id} style={{ color: c.color }}>
            {c.label}
          </span>
        ))}
      </div>
      <div
        className="report-model-values"
        style={{ gridTemplateColumns: "repeat(" + groups + ",minmax(0,1fr))" }}
      >
        {cells.map((c) => (
          <div key={c.key} data-metric={c.key} title={c.hint ?? c.label}>
            <span>{c.label}</span>
            <b title={gainTitle(c.raw == null ? undefined : fit.gain, zh, String(c.raw ?? ""))}>{c.value}</b>
          </div>
        ))}
      </div>
    </div>
  );
}
