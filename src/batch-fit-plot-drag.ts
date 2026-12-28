import type { FitBinding } from "./fit-views";

// A plot is not a fit result. Keep template, report and reorder payloads intact.
// Resolve the live title and the record again at drop time.
export const fitPlotMime = "application/x-flow-batch-fit-plot";
export function markFitPlot(data: Pick<DataTransfer, "setData">, binding?: Pick<FitBinding, "sample" | "plot" | "link">) {
  if (binding) data.setData(fitPlotMime, JSON.stringify([binding.sample, binding.plot, binding.link]));
}
