import { histogramFills } from "./histogram-format";
import type { PlotState } from "./types";
import type { PlotFormat } from "./plot-format";
import { useI18n } from "./i18n";
import OverlayHistogramControls, { type OverlayHistogramProps } from "./OverlayHistogramControls";

export type PlotDisplayOptions = {
  appearance: PlotFormat;
  changeAppearance: (patch: Partial<PlotFormat>) => void;
  togglePseudocolor: () => void;
  contour: (change: Pick<PlotState, "contour_percent" | "show_outliers">) => void;
  overlayHistogram?: OverlayHistogramProps;
  recent?: () => void;
  limited: boolean;
};

// The plot tab and context menu share one set of values and mutations.
// Overlay options belong to the applied layers instead of the base plot.
export default function PlotDisplayControls({
  plot, options, disabled, close,
}: {
  plot: PlotState;
  options: PlotDisplayOptions;
  disabled?: boolean;
  close?: () => void;
}) {
  const { locale, t } = useI18n();
  const zh = locale === "zh-CN";
  const { appearance, changeAppearance, togglePseudocolor, contour, overlayHistogram } = options;
  const apply = (fn: () => void) => {
    if (disabled) return;
    close?.();
    fn();
  };
  const toggle = (label: string, pressed: boolean, change: () => void) => (
    <button type="button" title={label} disabled={disabled} aria-pressed={pressed}
      onClick={() => apply(change)}>{label}</button>
  );
  if (plot.kind === "histogram" && overlayHistogram) return (
    <div className="plot-menu-overlay-histogram" role="group" aria-label={zh ? "叠加直方图" : "Histogram overlay"}>
      <OverlayHistogramControls zh={zh} {...overlayHistogram} disabled={disabled || overlayHistogram.disabled}/>
    </div>
  );
  const smooth = zh ? "平滑" : "Smooth";
  if (plot.kind === "histogram") return (
    <div className="plot-kind-actions">
      {toggle(smooth, appearance.smoothHistogram, () => changeAppearance({smoothHistogram: !appearance.smoothHistogram}))}
      <select aria-label={zh ? "填充" : "Fill"} value={appearance.fill} disabled={disabled}
        onChange={e => {
          const fill = e.target.value as PlotFormat["fill"];
          apply(() => changeAppearance({fill}));
        }}>
        {histogramFills.map(choice => (
          <option key={choice.plot} value={choice.plot}>{zh ? choice.zh : choice.en}</option>
        ))}
      </select>
    </div>
  );
  if (plot.kind === "spectrum") return (
    <div className="plot-kind-actions">
      {toggle(zh ? "伪彩" : "Pseudocolor", appearance.gradient !== "gray", togglePseudocolor)}
      {toggle(zh ? "显示网格" : "Grid", appearance.grid, () => changeAppearance({grid: !appearance.grid}))}
    </div>
  );
  if (!options.recent) return null;
  if (plot.kind === "density") return (
    <div className="plot-kind-actions">
      {toggle(smooth, appearance.smoothDensity, () => changeAppearance({smoothDensity: !appearance.smoothDensity}))}
      {toggle(zh ? "伪彩" : "Pseudocolor", appearance.gradient !== "gray", togglePseudocolor)}
    </div>
  );
  if (plot.kind === "contour") return (
    <div className="plot-kind-actions">
      <select aria-label={t("plots.contourPercent")} title={t("plots.contourPercent")}
        value={plot.contour_percent ?? 10} disabled={disabled}
        onChange={e => {
          const contour_percent = Number(e.target.value) as 2 | 5 | 10;
          apply(() => contour({contour_percent}));
        }}>
        {[2, 5, 10].map(n => <option value={n} key={n}>{n}%</option>)}
      </select>
      {toggle(zh ? "离群点" : "Outliers", plot.show_outliers ?? true,
        () => contour({show_outliers: !(plot.show_outliers ?? true)}))}
    </div>
  );
  return null;
}
