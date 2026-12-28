import type { Acquisition, Snapshot } from "./ncf-data";
import type { Sample } from "./types";
import { wellNames } from "./plate-view.ts";
import type { ViewLink } from "./BatchTree";

const wells = new Set(wellNames(384));

// An unnamed link requests a new view. In an NCF the initial source must be
// the saved acquisition set, never a mixture of that set and the loaded well.
export function newAnalysisView(type: ViewLink["type"], snapshot?: Pick<Snapshot, "samples"> | null) {
  return { type, saved: !!snapshot };
}

export function hasMappedWells(
  samples: ReadonlyArray<Pick<Sample, "location">>,
  snapshot?: { samples: ReadonlyArray<Pick<Acquisition, "well" | "spec">> } | null,
) {
  return snapshot
    ? snapshot.samples.some(({ spec, well }) => !!spec.plate?.trim() && wells.has(well))
    : samples.some(({ location }) => !!location?.plate?.trim() && wells.has(location.well));
}
