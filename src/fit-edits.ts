import { applyMove, movePeak, resetInput, reviewable, type Peak, type Handle } from "./fit-panel.ts";
import { sourceForFit, checkedFit, type FitInput, type FitResult, type StoredFit } from "./fit-record.ts";
import type { Sample } from "./types";
import { hasFit, type FitView } from "./fit-views.ts";

export function peakLocked(input: FitInput, peak: Peak) {
  return peak.id !== "parent" && !!input.fixed?.includes("g2_g1_ratio") &&
    input.fixed.includes(peak.id === "g1" ? "g2_mean" : "g1_mean");
}

export function movedInput(view: FitView, peaks: Peak[], peak: Peak, handle: Handle, dx: number) {
  const { input, result } = view.record;
  if (!result || !hasFit(view) || !peaks.includes(peak) || !Number.isFinite(dx) || dx === 0 ||
      (handle === "mean" && peakLocked(input, peak))) return;
  const next = movePeak(peak, handle, dx, peaks, result);
  if (next.mean === peak.mean && next.sd === peak.sd) return;
  return applyMove(input, next, handle);
}

export function fitPopulation(view: FitView, sample: Sample, id: string | null) {
  if (view.sample !== sample.id || id === view.record.input.gate_id) return;
  // A different population needs fresh range estimates and peak constraints.
  const input = resetInput(view.record.input, { gate_id: id });
  if (sourceForFit(sample, input)) return input;
}

export function revisedFit(view: FitView, sample: Sample, input: FitInput, response: FitResult,
  fork?: { id: string; link: string }) {
  const prev = view.record;
  const source = sourceForFit(sample, input);
  if (!source || !hasFit(view) || !prev.linkId || view.link !== prev.linkId || view.sample !== sample.id ||
      prev.input.kind !== input.kind ||
      prev.source.signature !== sourceForFit(sample, prev.input)?.signature ||
      (!fork && (prev.input.gate_id !== input.gate_id || prev.input.channel !== input.channel)))
    throw Error("Invalid analysis channel or population");
  const result = checkedFit(input, response, source);
  if (!reviewable(result)) throw Error("Fit did not converge. Do not use these estimates for reporting.");
  // When the gate or a shared fit changes, only the edited tile follows
  // the new record. Other plots and their saved table references stay put.
  const updated: StoredFit = {
    ...prev, source, input, result, sample: source.sample, channel: source.channel,
    population: source.population, status: result.status, error: undefined,
    ...(fork ? {
      id: fork.id, linkId: fork.link, groupId: fork.link,
      name: prev.name.slice(0, 54) + " (" + fork.id + ")",
    } : {}),
  };
  return updated;
}
