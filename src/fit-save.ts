import { newFitLink } from "./fit-archive.ts";
import { reviewable } from "./fit-panel.ts";
import { checkedFit, sourceForFit, type FitInput, type FitResult, type StoredFit } from "./fit-record.ts";
import type { Sample } from "./types";

// One editing session may visit several populations and models. Only an
// explicit save on the same source and model may overwrite its earlier fit.
export function fitKey(q: FitInput) {
  return JSON.stringify([q.sample_id, q.gate_id, q.channel, q.kind, q.model ?? "standard"]);
}

export function acceptedFit(
  sample: Sample | undefined,
  input: FitInput,
  result: FitResult,
  previous: StoredFit | undefined,
  nextId: () => string,
): StoredFit {
  const source = sourceForFit(sample, input);
  if (!source || (previous && fitKey(input) !== fitKey(previous.input)))
    throw Error("Invalid analysis channel or population");
  if (!reviewable(checkedFit(input, result, source)))
    throw Error("Fit did not converge. Do not use these estimates for reporting.");
  const linkId = previous?.linkId ?? newFitLink();
  const id = previous?.id ?? nextId();
  const kind = { histogram: "Histogram", watson: "Watson", djf: "DJF", proliferation: "Prolif." }[input.kind];
  return {
    id,
    linkId,
    groupId: previous?.groupId ?? linkId,
    name: previous?.name ?? kind + " " + id,
    input, result, source,
    sample: source.sample,
    population: source.population,
    channel: source.channel,
    status: result.status,
  };
}
