import { gainStar, gainTitle, plotGain } from "./gain-indicator";
import { useState } from "react";
import { Download } from "lucide-react";
import { formatNumber } from "./display-number";
import { analysisOptions } from "./analysis-options";
import { delimited, type Cell } from "./batch-data";
import type { OverlayGate, GateSummary, ProjectionChoice } from "./overlay-query";

export default function OverlayGateTable({
  gates,
  rows,
  results,
  zh,
  histogram,
}: {
  gates: OverlayGate[];
  rows: { choice: ProjectionChoice; color: string }[];
  results: Map<string, GateSummary[]>;
  zh: boolean;
  histogram: boolean;
}) {
  const [metric, setMetric] = useState("mean");
  const metrics: Record<string, string> = {
    mean: zh ? "均值" : "Mean",
    median: zh ? "中位数" : "Median",
    sd: zh ? "标准差" : "SD",
    cv: "CV %",
    hpcv: "HPCV %",
    geometric_mean: zh ? "几何均值" : "Geo. mean",
    p05: "P05",
    p95: "P95",
  };
  const statistic = (s: GateSummary["x"] | null) => {
    if (!s) return null;
    const value = s[metric as keyof typeof s];
    return typeof value === "number" ? value * (metric === "cv" ? 100 : 1) : null;
  };
  const columns = zh
    ? ["#", "样本", "父群", "叠加门", "父群事件", "门内事件", "占父群 %", "占总群 %"]
    : ["#", "Sample", "Parent", "Overlay gate", "Parent N", "Count", "% parent", "% all"];
  const axes = histogram ? (["x"] as const) : (["x", "y"] as const);
  const headers = [...columns, ...axes.map((axis) => axis.toUpperCase() + " " + metrics[metric])];
  const digits = analysisOptions().decimals;
  const metricDigits = metric === "mean" || metric === "median" ? digits : metric === "hpcv" ? 3 : 2;
  const rowsByGate = gates.flatMap(({ name }, i) =>
    rows.map(({ choice, color }, j) => {
      const { sample, plot } = choice;
      const value = results.get(choice.id)![i];
      const other = sample.id !== rows[0].choice.sample.id;
      const parent = (choice.gate ?? (zh ? "全部事件" : "All events")) + (other ? " *" : "");
      const values: Cell[] = [
        j + 1,
        [sample.location?.well, sample.name].filter(Boolean).join(" · "),
        parent,
        name,
        choice.parentCount,
        value.count,
        value.percent_parent,
        value.percent_total,
        ...axes.map((axis) => statistic(value[axis])),
      ];
      const metadata = [
        sample.id,
        choice.gateId,
        ...axes.flatMap((a) => {
          const channel = sample.channels[plot.settings[a]];
          return [
            channel.name,
            channel.label,
            JSON.stringify(plot.settings[a === "x" ? "x_transform" : "y_transform"]),
          ];
        }),
        JSON.stringify(value.shape),
      ];
      const gains = axes.map((axis) => plotGain(choice, axis + "."));
      return { values, metadata, color, gains };
    }),
  );
  const marked = axes.map((_, i) => rowsByGate.some((r) => r.gains[i]) || undefined);
  const save = () => {
    const extra = axes.flatMap((axis) =>
      [...Object.keys(metrics), "valid_count"].filter((m) => m !== metric).map((key) => ({ axis, key })),
    );
    const sourceHeaders = axes.flatMap((a) => [
      a.toUpperCase() + (zh ? " 通道" : " channel"),
      a.toUpperCase() + (zh ? " 标记" : " marker"),
      a.toUpperCase() + (zh ? " 变换" : " transform"),
    ]);
    const csv = delimited(
      [
        [
          ...headers,
          zh ? "样本 ID" : "Sample ID",
          zh ? "父群 ID" : "Parent ID",
          ...sourceHeaders,
          zh ? "门形状（变换后）" : "Gate shape (transformed)",
          ...extra.map(
            ({ axis, key }) => axis.toUpperCase() + " " + (metrics[key] ?? (zh ? "有效数" : "Valid N")),
          ),
        ],
        ...rowsByGate.map(({ values, metadata }, i) => {
          const source = rows[i % rows.length].choice;
          const value = results.get(source.id)![Math.floor(i / rows.length)];
          const more = extra.map(({ axis, key }) => {
            const s = value[axis]!;
            const v = s[key as keyof typeof s];
            return typeof v === "number" ? v * (key === "cv" ? 100 : 1) : null;
          });
          return [...values, ...metadata, ...more];
        }),
      ],
      ",",
    );
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    link.download = "overlay-gates.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  };
  return (
    <section className="overlay-gate-table">
      <div className="report-actions">
        <b>{zh ? "叠加门 · 全量统计" : "Overlay gates · Full counts"}</b>
        <select
          aria-label={zh ? "叠加门统计量" : "Overlay gate metric"}
          title={metric === "hpcv"
            ? zh ? "半峰变异系数 · 无有效峰时显示 —" : "Half-peak CV · — when no peak is resolved"
            : undefined}
          value={metric}
          onChange={(e) => setMetric(e.target.value)}
        >
          {Object.entries(metrics).map(([key, title]) => (
            <option key={key} value={key}>
              {title}
            </option>
          ))}
        </select>
        <small>{marked.some(Boolean)
          ? zh ? "门* 其他样本 · 数值* 后增益" : "Gate* Other sample · Value* Post gain"
          : zh ? "* 其他样本" : "* Other sample"}</small>
        <button onClick={save} aria-label={zh ? "导出叠加门统计" : "Export overlay gate statistics"}>
          <Download size={13} /> CSV
        </button>
      </div>
      <div>
        <table>
          <thead>
            <tr>
              {headers.map((h, i) => (
                <th key={i} title={gainTitle(marked[i - columns.length], zh)}>{h}{gainStar(marked[i - columns.length])}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rowsByGate.map(({ values, color, metadata, gains }, i) => (
              <tr key={i}>
                {values.map((v, j) => (
                  <td
                    key={j}
                    style={j === 0 ? { borderLeft: "4px solid " + color } : undefined}
                    title={gainTitle(v == null ? undefined : gains[j - columns.length], zh,
                      String(j === 1 ? metadata[0] : j === 2 ? (metadata[1] ?? "") : (v ?? "")))}
                  >
                    {typeof v === "number"
                      ? formatNumber(v, j < 6 ? 0 : j < 8 ? 2 : metricDigits)
                      : (v ?? "—")}
                    {v != null && gainStar(gains[j - columns.length])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
