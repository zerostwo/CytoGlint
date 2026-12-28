import { sampleMatrixTable } from "./report-spillover";
import { reportPlotCaption, type ReportPlotOptions } from "./report-plot-options";
import { reportPlotKey } from "./report-bindings";
import { renderReportPlot } from "./plot-paint";
import { eventPercentLabel, formatNumber } from "./display-number";
import type { Sample, Workspace } from "./types";
import type { Source } from "./PlotStatisticsData";
import type { ItemKind } from "./report-layout";

export type PlotCapture = { key: string; url: string; label: string; reportCaption?: string; overlayLayers?: number; source: Source };
export type ReportSource = { sample: Sample; plots: PlotCapture[] };
export type ReportTable = { name: string; columns: string[]; rows: string[][]; raw?: string[][] };

// Bind the data and rendered tile by BOTH IDs. Populations and gate summaries
// come from their owner sample, never from the active plot's statistics array.
export function captureReports(w: Workspace, all: string, zh=false, options?: ReportPlotOptions, pendingOverlays?: HTMLElement[]): ReportSource[] {
  const tiles = Array.from(document.querySelectorAll<HTMLElement>(".plot-tile[data-plot-id]"));
  return w.samples.map((sample) => {
    const plots = w.plot_views.flatMap((v) => {
      if (v.sample_id !== sample.id || v.data.available === false) return [];
      const plot = sample.plots.find((p) => p.id === v.id);
      if (!plot || !plot.visible || plot.kind === "spectrum") return [];
      const gate = sample.gates.find((g) => g.id === plot.population_gate_id);
      if (plot.population_gate_id && (!gate || gate.available === false)) return [];
      const tile = tiles.find((t) => t.dataset.sampleId === sample.id && t.dataset.plotId === plot.id);
      if (!tile) return [];
      if (pendingOverlays && tile.dataset.reportUnavailable === "true" && tile.querySelector(".workspace-layer-tools")) {
        pendingOverlays.push(tile);
        return [];
      }
      const url = renderReportPlot(tile, options)?.toDataURL("image/png");
      if (!url) return [];
      const layers=tile.dataset.overlayLayers;
      return [
        {
          key: reportPlotKey(sample.id, plot.id),
          source: { sample, plot, view: v },
          url,
          ...(layers && { overlayLayers: Number(layers) }),
          ...(options && { reportCaption: reportPlotCaption(w, sample, plot.id, plot.name, all, options) }),
          label: [
            plot.name,
            ...(layers?[zh?layers+" 层 · 基准样本 "+sample.name:layers+" layers · Base sample "+sample.name]:[]),
            gate?.name ?? all,
            "n = " + formatNumber(gate ? gate.count : sample.events, 0),
          ].join(" · "),
        },
      ];
    });
    return { sample, plots };
  });
}

export function reportTable(sample: Sample, kind: ItemKind, zh: boolean): ReportTable | undefined {
  if (kind === "gates")
    return {
      name: zh ? "门统计" : "Gate statistics",
      columns: zh
        ? ["门", "父群", "事件数", "占父群", "占总数"]
        : ["Gate", "Parent", "Count", "% parent", "% total"],
      rows: sample.gates.map((g) => [
        g.name,
        g.parent_id
          ? (sample.gates.find((p) => p.id === g.parent_id)?.name ?? "—")
          : zh
            ? "所有事件"
            : "All events",
        ...(g.available === false
          ? ["—", "—", "—"]
          : [formatNumber(g.count, 0), eventPercentLabel(g.percent_parent), eventPercentLabel(g.percent_total)]),
      ]),
    };
  if (kind === "matrix") return sampleMatrixTable(sample,zh);
  const gain = sample.native_acquisition?.channel_gains;
  if (kind === "gains" && gain?.status === "decoded")
    return {
      name: zh ? "检测器增益" : "Detector gains",
      columns: zh ? ["检测器", "增益"] : ["Detector", "Gain"],
      rows: Object.entries(gain.value).map(([key, value]) => [key, formatNumber(value)]),
    };
}
