import type { Workspace } from "./types";
import type { Acquisition, Snapshot } from "./ncf-data";
import type { BlankRow } from "./plate-plans";
import type { OrganizationRow } from "./plate-view-work";
import { specimenNumbers, wellNames, type PlateType } from "./plate-view.ts";

export type PlateEntry = {
  name: string;
  specimen?: string;
  events: number | null;
  active: boolean;
  acquisition?: string;
};
export type Overview = {
  plates: Map<string, Map<string, PlateEntry[]>>;
  selected?: string;
  unmapped: number;
};
const slots = new Set(wellNames(384));

function collect() {
  const result: Overview = { plates: new Map(), unmapped: 0 };
  const add = (location: { plate: string; well: string } | null | undefined, row: PlateEntry) => {
    const well = location?.well?.trim().toUpperCase().replace(/^([A-P])0([1-9])$/, "$1$2");
    if (!location || !well || !slots.has(well)) {
      result.unmapped++;
      return;
    }
    const plate = location.plate;
    let cells = result.plates.get(plate);
    if (!cells) result.plates.set(plate, cells = new Map());
    if (row.active) result.selected = plate;
    const members = cells.get(well);
    if (members) members.push(row);
    else cells.set(well, [row]);
  };
  return { result, add };
}

export function experimentOverview(w: Workspace, plans: readonly BlankRow[], proposed: readonly OrganizationRow[] = []) {
  const { result, add } = collect();
  const nodes = w.experiment_hierarchy?.nodes ?? [];
  const names = new Map(nodes.filter(n => n.kind === "specimen").map(n => [n.id, n.name]));
  const owners = specimenNumbers(nodes);
  const changes = new Map(proposed.map(row => [row.sample_id, row]));
  for (const s of w.samples) {
    const draft = changes.get(s.id);
    const specimen = draft?.new_specimen ?? (draft?.specimen_id
      ? names.get(draft.specimen_id) : owners.get(s.id)?.node.name);
    add(draft?.location === undefined ? s.location : draft.location, {
      name: draft?.name ?? s.name, specimen, events: s.events, active: w.active_id === s.id,
    });
  }
  for (const p of plans) {
    add(p.location, {
      name: p.name, specimen: p.specimen_id ? names.get(p.specimen_id) : p.specimen_name,
      events: null, active: false,
    });
  }
  return result;
}

export function sourceOverview(source: Snapshot, active: string, sampleName: (s: Acquisition) => string) {
  const { result, add } = collect();
  for (const s of source.samples) {
    // A missing plate ID must never be merged with a named source plate.
    add({ plate: s.spec?.plate ?? "", well: s.well }, {
      name: sampleName(s), specimen: s.group, events: s.events,
      acquisition: s.id, active: s.id === active,
    });
  }
  return result;
}

export function overviewPage(data: Overview, preferred: string | undefined,
  layouts: ReadonlyMap<string, PlateType> | undefined, showAcquired: boolean) {
  const plate = preferred !== undefined && data.plates.has(preferred) ? preferred
    : data.selected ?? data.plates.keys().next().value ?? "";
  const cells = data.plates.get(plate) ?? new Map<string, PlateEntry[]>();
  let type = layouts?.get(plate) ?? 96;
  const valid = new Set(wellNames(type));
  // Smaller layouts in the editable panel may hide assignments. Show all of
  // them in this read-only view, even if the user filters out recorded tubes.
  const overflow = [...cells.keys()].some(w => !valid.has(w));
  if (overflow) {
    const small = new Set(wellNames(96));
    type = [...cells.keys()].every(w => small.has(w)) ? 96 : 384;
  }
  const visible = new Map<string, PlateEntry[]>();
  let count = 0, total = 0;
  for (const [well, rows] of cells) {
    total += rows.length;
    const group = showAcquired ? rows : rows.filter(row => !row.events);
    if (group.length) visible.set(well, group);
    count += group.length;
  }
  return { plate, type, visible, count, total };
}
