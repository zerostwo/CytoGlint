import type { BatchSource, Label } from "./batch-data";
import { fitKey, fitSeries, fitStatus, type BatchFit, type FitMode, type matchFit } from "./batch-fits.ts";
import { modelMetrics } from "./batch-fit-metrics.ts";
import type { ViewIndex } from "./fit-views";
import type { Sample } from "./types";

// View labels are presentation only. An analysis can outlive its host or
// have more than one host, and two samples can reuse the same plot ID.
export function heatPlotNames(source: BatchSource, samples: readonly Sample[], views?: ViewIndex) {
  const result = new Map<BatchFit, string>();
  if (!views?.size || source.saved) return result;
  const owners = new Map(samples.map(s => [s.id, s.plots]));
  const linked = new Map<string, string | undefined>();
  for (const view of views.values()) {
    const { sample, plot, link, record } = view;
    if (!link || record.linkId !== link || record.input.sample_id !== sample) continue;
    const hosts = owners.get(sample);
    if (!hosts) continue;
    const host = hosts.find(p => p.id === plot);
    if (!host?.visible || !host.name) continue;
    const key = JSON.stringify([sample, link, record.id]);
    const ambiguous = linked.has(key) || hosts.some(p => p.id !== plot && p.name === host.name);
    linked.set(key, ambiguous ? undefined : host.name);
  }
  for (const sample of source.samples) {
    for (const fit of sample.fits ?? []) {
      const name = linked.get(JSON.stringify([sample.id, fit.linkId, fit.id]));
      if (name) result.set(fit, name);
    }
  }
  return result;
}

// Use the union of finite measurements on *selected tubes*. A later
// generation can exist on just one well. Stale and duplicate fits don't count.
export function heatFitSeries(
  source: BatchSource, mode: FitMode, l: Label, plots?: ReadonlyMap<BatchFit, string>,
) {
  const choices = fitSeries(source, mode, l).map(option => ({
    ...option, names: new Set<string | undefined>(), keys: new Set<string>(),
  }));
  const bySeries = new Map(choices.map(choice => [choice.id, choice]));
  for (const sample of source.samples) {
    const unique = new Map<string, BatchFit | undefined>();
    for (const fit of sample.fits ?? []) {
      if (fit.mode === mode) unique.set(fit.series, unique.has(fit.series) ? undefined : fit);
    }
    for (const [id, fit] of unique) {
      const option = bySeries.get(id);
      if (!option || !fit || fit.status !== "ok") continue;
      option.names.add(plots?.get(fit));
      for (const key of modelMetrics[mode]) {
        if (Number.isFinite(fit.values[fitKey(mode, key)])) option.keys.add(key);
      }
    }
  }
  return choices.map(({ names, keys, label, ...choice }) => {
    const plot = names.size === 1 ? [...names][0] : undefined;
    return {
      ...choice, plot, label: plot ? plot + " · " + label : label,
      ready: choice.ready && keys.size > 0, metrics: modelMetrics[mode].filter(k => keys.has(k)),
    };
  });
}

// Keep the fit validation state intact. A successful fit can still have no
// value for this particular generation, clipped tail, or derived expression.
export function heatMetricStatus(match: ReturnType<typeof matchFit>, value: number | null, formula: boolean) {
  if (match.status !== "ok" || Number.isFinite(value)) return match.status;
  return formula ? "formula_unavailable" : "metric_unavailable";
}

export function heatFitHint(match: ReturnType<typeof matchFit>, value: number | null, formula: boolean, l: Label) {
  switch (heatMetricStatus(match, value, formula)) {
    case "metric_unavailable": return l("Metric unavailable", "无此指标");
    case "formula_unavailable": return l("Formula unavailable", "公式无结果");
    default: return fitStatus(match.status, l);
  }
}
