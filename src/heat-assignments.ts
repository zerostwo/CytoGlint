import type { BatchSource } from "./batch-data";
import type { HeatTubes } from "./heat-map";
import type { PlateType } from "./plate-view";
import type { Sample } from "./types";

export type HeatPlateChoice = {
  session: object;
  origin: string;
  plate: string;
  layout: PlateType;
  selected: [well: string, sampleId: string][];
};

// The settings file uses one-based tube numbers. Keep IDs only in the
// window, so renaming a label or moving a neighbour never redirects a choice.
// A shared well remains first-in-source-order until the user chooses a tube.
export function heatAssignments(
  source: BatchSource,
  session: object,
  live?: ReadonlyArray<Pick<Sample, "id" | "name" | "sourceName">>,
) {
  const plates = new Map<string, Map<string, string[]>>();
  const seen = new Set<string>(), repeated = new Set<string>();
  const roster = source.samples.map((sample, i) => {
    const { plate, well, id } = sample;
    if (seen.has(id)) repeated.add(id);
    seen.add(id);
    let wells = plates.get(plate);
    if (!wells) plates.set(plate, wells = new Map());
    const list = wells.get(well);
    if (list) list.push(id);
    else wells.set(well, [id]);
    // The workspace projects editable aliases over names. Immutable NCF
    // rows have a separate identity and must never borrow the live list.
    const original = !source.saved && live?.[i];
    return [id, original && original.id === id ? original.sourceName ?? original.name : sample.name];
  });
  const origin = JSON.stringify([source.saved, source.id, roster]);

  function remember(plate: string, layout: PlateType, tubes: HeatTubes): HeatPlateChoice {
    const selected: HeatPlateChoice["selected"] = [];
    for (const [well, position] of tubes) {
      const id = plates.get(plate)?.get(well)?.[position - 1];
      if (position >= 1 && id && !repeated.has(id)) selected.push([well, id]);
    }
    return { session, origin, plate, layout, selected };
  }

  function resolve(plate: string, choice?: HeatPlateChoice) {
    if (!choice || choice.session !== session || choice.origin !== origin || choice.plate !== plate)
      return;
    const tubes: HeatTubes = [];
    const moved: string[] = [];
    for (const [well, id] of choice.selected) {
      const members = plates.get(plate)?.get(well) ?? [];
      const index = members.indexOf(id);
      if (index < 0) moved.push(well);
      else if (members.length > 1) tubes.push([well, index + 1]);
    }
    return { layout: choice.layout, tubes, moved };
  }
  return { remember, resolve };
}
