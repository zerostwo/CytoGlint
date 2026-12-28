import { paintFitChart } from "./fit-chart-output.ts";
import type { PlotScene } from "./plot-paint.ts";
import { gainStar, gainTitle, postGainFactor } from "./gain-indicator.ts";
import { delimited } from "./batch-data.ts";
import { hasFit, type FitView } from "./fit-views.ts";
import type { PlotState, Sample } from "./types";
import { fitMetricLabel, fitMetricDigits, fitMetricValue, modelMetrics } from "./batch-fit-metrics.ts";
import { formatNumber } from "./display-number.ts";
import { reviewable } from "./fit-panel.ts";
import { checkedFit, sourceForFit, type FitResult } from "./fit-record.ts";
import { lineHeight } from "./fit-appearance.ts";
import { plotFont, textStyle, type PlotFormat } from "./plot-format.ts";
import { fitTitleLines } from "./fit-caption.ts";

export function metricHint(key: string, zh: boolean) {
  if (key === "rms")
    return zh
      ? "各分箱预测与观测之差的均方根，单位为事件数/箱。"
      : "Root mean square residual in events per bin.";
  if (key === "reduced_chi_square")
    return zh
      ? "各箱 (预测−观测)² / max(观测,1) 之和除以分箱数减自由参数数。"
      : "Sum of (predicted − observed)² / max(observed, 1) divided by bins minus free parameters.";
  if (key === "frequency_divided")
    return zh ? "估算前体中已分裂的百分比。" : "Percentage of estimated precursors that divided.";
  if (key === "sub_g1_count")
    return zh ? "拟合范围内严格低于 Sub-G1 界值的实测事件数。" : "Observed events in range below the Sub-G1 cutoff.";
  if (key === "super_g2_count")
    return zh ? "拟合范围内严格高于 Super-G2 界值的实测事件数。" : "Observed events in range above the Super-G2 cutoff.";
  if (key === "freq_sub_g1" || key === "freq_super_g2")
    return zh
      ? "以拟合范围内的实测事件为分母。界值被范围截断时留空。"
      : "Percentage of observed events in the fit range. Blank when the cutoff is clipped.";
  if (key === "sub_g1_limit" || key === "super_g2_limit") {
    const peak = key === "sub_g1_limit" ? "G1" : "G2";
    const sign = key === "sub_g1_limit" ? "−" : "+";
    return zh
      ? peak + " 均值 " + sign + " 设定倍数 × 该峰标准差。"
      : peak + " mean " + sign + " selected multiplier × peak SD.";
  }
  if (key === "freq_sync_s")
    return zh
      ? "同步 S 分量占拟合总量的百分比，已计入 S 期。"
      : "Synchronous S as a percentage of the fitted total, already included in S.";
  if (key.startsWith("freq_"))
    return zh
      ? "拟合区间内该分量曲线之和占全部分量曲线总和的百分比。"
      : "Percentage of the summed fitted components over the fitted range.";
  if (key.startsWith("mean_g"))
    return zh ? "对应代峰位置，按线性强度显示。" : "Peak position in linear intensity.";
  if (key === "ratio")
    return zh
      ? "相邻代峰位比的算术平均值。按线性强度计算，单峰时留空。"
      : "Arithmetic mean of adjacent peak ratios in linear intensity. Blank for a single peak.";
  if (key.startsWith("ratio_g"))
    return zh ? "本代峰位除以上一代峰位，均为线性强度。" : "Linear peak intensity divided by that of the preceding generation.";
  if (key === "sigma")
    return zh ? "各代共用的 log₁₀ 强度标准差。" : "Shared standard deviation of log₁₀ intensity.";
  if (key === "division_index")
    return zh ? "按全部估算前体计算的平均分裂次数。" : "Average divisions per estimated precursor.";
  if (key === "proliferation_index")
    return zh ? "按已分裂的估算前体计算的平均分裂次数。" : "Average divisions per divided precursor.";
  if (key === "expansion_index")
    return zh ? "拟合细胞总数除以估算前体总数。" : "Total fitted cells per estimated precursor.";
  if (key === "replication_index")
    return zh ? "拟合子代总数除以已分裂的估算前体数。" : "Fitted descendants per divided precursor.";
}

export function reportCells(data: FitResult, zh: boolean, gain?: number) {
  if (!reviewable(data)) return [];
  const keys =
    data.kind === "proliferation"
      ? modelMetrics.proliferation.filter((key) => {
          // Standard shares one ratio. Only Floating needs the individual
          // values in its readout. Both expose the optional table columns.
          if (key.startsWith("ratio_g"))
            return data.result?.model?.type === "floating" && fitMetricValue(data, key) != null;
          const index = /^(?:mean|freq)_g([0-9]+)$/.exec(key);
          return !index || Number(index[1]) < (data.metrics.generations ?? 0);
        })
      : modelMetrics.cycle.filter((key) => {
          if (key.includes("sync_s")) return data.kind === "djf" && data.result?.synchronous_s === true;
          // Older fit responses predate the measured tails. A clipped tail is
          // explicitly null and remains available for report field selection.
          if (key.endsWith("_count")) return !!data.result && Object.hasOwn(data.result, key);
          if (key.includes("sub_g1") || key.includes("super_g2")) return Object.hasOwn(data.metrics, key);
          return true;
        });
  return keys.map((key) => {
    const raw = fitMetricValue(data, key);
    const mark = Number.isFinite(raw) ? gain : undefined;
    const value = formatNumber(raw, fitMetricDigits(key)) + gainStar(mark);
    return { key, label: fitMetricLabel(key, zh, data.kind), value, raw, hint: gainTitle(mark, zh, metricHint(key, zh)) };
  });
}

export function fitModel(view: FitView, zh: boolean) {
  const q = view.record.input;
  if (q.kind !== "proliferation") return q.kind === "watson" ? "Watson" : q.synchronous_s ? (zh ? "DJF · 同步 S" : "DJF · Sync S") : "DJF";
  return q.model === "floating" ? (zh ? "浮动" : "Floating") : (zh ? "标准" : "Standard");
}

// A fit can replace a plot with different axes, gates and statistics. Never
// derive its table from the underlying plot or the selected gate in the dock.
export function fitClipboard(
  view: FitView, sample: Sample, plot: Pick<PlotState, "id" | "name">, channel: string, zh: boolean,
) {
  const { record } = view;
  const { input, result } = record;
  if (view.sample !== sample.id || view.plot !== plot.id || record.linkId !== view.link ||
      !channel || !hasFit(view) || !result) return;
  const source = sourceForFit(sample, input);
  if (!source || source.signature !== record.source.signature) return;
  try {
    checkedFit(input, result, source);
  } catch {
    return;
  }
  const population = input.gate_id ? source.population : zh ? "全部事件" : "All events";
  const model = fitModel(view, zh);
  const caption = [sample.display_name || sample.name, plot.name, population, channel, model];
  return fitReportTable(result, caption, zh, postGainFactor(sample, input.channel));
}

export function fitReportTable(result: FitResult, caption: string[], zh: boolean, gain?: number) {
  const headers = zh ? ["样本", "图", "群体", "通道", "模型", "指标", "值"]
    : ["Sample", "Plot", "Population", "Channel", "Model", "Metric", "Value"];
  const metrics = [
    { label: zh ? "群体事件数" : "Population events", raw: result.selected_events, value: formatNumber(result.selected_events, 0) },
    { label: zh ? "拟合范围内" : "In fit range", raw: result.included, value: formatNumber(result.included, 0) },
    ...reportCells(result, zh, gain),
  ];
  // Pair metrics to keep tall proliferation tables readable in a slide.
  const table: string[][] = [];
  for (let i = 0; i < metrics.length; i += 2) {
    const a = metrics[i], b = metrics[i + 1];
    table.push([a.label, a.value, b?.label ?? "", b?.value ?? ""]);
  }
  return {
    image: { caption, table, ncf: false },
    text(withHeader: boolean) {
      const rows = metrics.map(m => [...caption, m.label, m.raw]);
      return delimited(withHeader ? [headers, ...rows] : rows, "\t").slice(0, -2);
    },
  };
}

export function downloadBlob(blob: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

/** Vector text, ticks and paths are self-contained. Interactive editing handles never leave the app. */
export function fitReportScene(
  svg: SVGSVGElement,
  title: string,
  legend: { label: string; color: string }[],
  cells: ReturnType<typeof reportCells>,
  format: PlotFormat,
) {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.querySelectorAll("[data-fit-tools]").forEach((node) => node.remove());
  const width = clone.viewBox.baseVal.width,
    height = clone.viewBox.baseVal.height;
  const heading = textStyle(format, "title"), line = lineHeight(format) + 6;
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) throw Error("Fit output unavailable");
  const measure = (s: string) => ctx.measureText(s).width;
  ctx.font = plotFont(heading);
  const headings = fitTitleLines(title, width - 16, measure);
  const top = lineHeight(heading) * headings.length + 14;
  const bottom = height + top + 6;
  ctx.font = plotFont(format);
  const longest = Math.max(1, ...legend.map(item => measure(item.label) + 22));
  const columns = Math.max(1, ...cells.map(item => measure(item.label) + measure(item.value) + 24));
  const across = Math.max(1, Math.min(6, Math.floor((width - 16) / longest)));
  const groups = Math.max(1, Math.min(3, Math.floor((width - 12) / columns)));
  const rows = Math.ceil(legend.length / across);
  const total = bottom + (rows + Math.ceil(cells.length / groups)) * line + 12;
  const scene: PlotScene = {
    width, height: total,
    axisDescription: clone.querySelector("desc")?.textContent ?? undefined,
    list: [{ paint(ctx) {
      ctx.textBaseline = "middle";
      ctx.fillStyle = format.background;
      ctx.fillRect(0, 0, width, total);
      // The analysis heading identifies the sample, model and convergence.
      // Keep it even when the optional plot caption is turned off.
      ctx.fillStyle = heading.text;
      ctx.font = plotFont(heading);
      headings.forEach((text, i) => ctx.fillText(text, 8, 7 + lineHeight(heading) * (i + .5)));
      ctx.save();
      ctx.translate(0, top);
      paintFitChart(ctx, clone);
      ctx.restore();
      ctx.font = plotFont(format);
      const step = (width - 16) / across;
      legend.forEach((s, i) => {
        const x = 10 + (i % across) * step,
          y = bottom + (Math.floor(i / across) + .5) * line;
        ctx.fillStyle = s.color;
        ctx.fillRect(x, y - 5, 10, 10);
        ctx.fillStyle = format.text;
        ctx.fillText(s.label, x + 15, y);
      });
      const col = (width - 12) / groups;
      cells.forEach((cell, i) => {
        const x = 6 + (i % groups) * col,
          y = bottom + (rows + Math.floor(i / groups)) * line;
        ctx.fillStyle = format.text;
        ctx.globalAlpha = .06;
        ctx.fillRect(x, y, col - 2, line - 1);
        ctx.globalAlpha = 1;
        ctx.textAlign = "left";
        ctx.fillText(cell.label, x + 5, y + line * .5);
        ctx.textAlign = "right";
        ctx.fillText(cell.value, x + col - 9, y + line * .5);
      });
    } }],
  };
  return scene;
}
