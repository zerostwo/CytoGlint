import type { OverlayFill, OverlayHistogramFormat } from "./overlay-data";
import type { PlotFormat } from "./plot-format";

// The two persisted formats use different identifiers for the same choices.
export const histogramFills = [
  { plot: "none", overlay: "none", en: "No fill", zh: "不填充" },
  { plot: "tint", overlay: "tinted", en: "Tinted", zh: "浅色" },
  { plot: "solid", overlay: "filled", en: "Filled", zh: "实色" },
] as const satisfies readonly { plot: PlotFormat["fill"]; overlay: OverlayFill; en: string; zh: string }[];

export type HistogramAppearance = Pick<PlotFormat, "fill" | "smoothHistogram">;

// Inherit once. An existing overlay owns its own presentation, including
// explicit false values, even if the workspace defaults have since changed.
export function initialHistogramFormat(
  normalize: boolean,
  appearance?: HistogramAppearance,
  saved?: OverlayHistogramFormat,
): OverlayHistogramFormat {
  const fill = histogramFills.find(choice => choice.plot === appearance?.fill)?.overlay;
  return {
    normalize: saved?.normalize ?? normalize,
    style: saved?.style ?? "overlaid",
    smooth: saved?.smooth ?? appearance?.smoothHistogram ?? false,
    fill: saved?.fill ?? fill ?? "tinted",
  };
}
