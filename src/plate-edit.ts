import { planBranchRemoval } from "./branch-removal.ts";
import type { BlankRow, PlannedWell } from "./plate-plans";
import { canonicalWell, defaultType, validPlate, wells96, type PlateType } from "./plate-view.ts";
import type { Sample, Workspace } from "./types";

export type RenameLayout = {
  workspace: Workspace;
  reservations: PlannedWell[];
  layouts: ReadonlyMap<string, PlateType>;
  labels?: ReadonlyMap<string, string>;
};

// A caption is never a location key. Two plates may share a display name.
export function platePosition(location: Sample["location"], labels?: ReadonlyMap<string, string>) {
  if (!location) return "";
  return [labels?.get(location.plate) ?? location.plate, location.well].filter(Boolean).join(" · ");
}

type LocationCheck = {
  location?: NonNullable<Sample["location"]>;
  issue?: "plate" | "well" | "reserved";
  shared?: number;
};

// Name-only edits must remain possible when a smaller display layout hides
// the current well. Never send a redundant manual location to the engine.
export function checkSampleLocation(
  { workspace, reservations, layouts }: RenameLayout,
  sample: Sample,
  plateInput: string,
  wellInput: string,
): LocationCheck {
  const plate = plateInput.trim();
  const well = canonicalWell(wellInput, 384);
  if (!sample.location && !plate && !wellInput.trim()) return {};
  if (sample.location && sample.location.plate === plate && sample.location.well === well) return {};
  if (!validPlate(plateInput)) return { issue: "plate" };
  const reserved = reservations.filter(r => r.location.plate === plate);
  const known = reserved.length > 0 || workspace.samples.some(s => s.location?.plate === plate);
  const type = layouts.get(plate) ??
    (!known || reserved.some(r => !wells96.includes(r.location.well))
      ? 384 : defaultType(workspace.samples, plate));
  if (!well || !canonicalWell(well, type)) return { issue: "well" };
  const atWell = (r: Pick<Sample, "location">) => r.location?.plate === plate && r.location.well === well;
  if (reserved.some(atWell)) return { issue: "reserved" };
  const shared = workspace.samples.filter(s => s.id !== sample.id && atWell(s)).length;
  return { location: { plate, well }, shared };
}

// Select specimen owners by the visible sample of each well. A hidden tube
// only participates when it belongs to one of those same specimens.
export function plateSpecimens(
  workspace: Workspace,
  plate: string,
  wells: string[],
  displayed: Sample[],
  pending: BlankRow[],
  zh: boolean,
) {
  const problem = zh ? "请重新选择已有标本的孔位。" : "Select wells with assigned specimens.";
  const remaining = new Set(wells);
  const owners = new Map<string, string>();
  const roots = new Set<string>();
  if (!plate || wells.length < 2 || wells.length !== remaining.size) return { issue: problem };
  for (const n of workspace.experiment_hierarchy?.nodes ?? [])
    if (n.kind === "specimen") for (const id of n.sample_ids) owners.set(id, n.id);
  const members = new Set(workspace.samples);
  for (const s of displayed) {
    const owner = owners.get(s.id);
    if (!members.has(s) || !owner || s.location?.plate !== plate || !remaining.delete(s.location.well))
      return { issue: problem };
    roots.add(owner);
  }
  if (workspace.samples.some(s => s.location?.plate === plate && remaining.has(s.location.well)))
    return { issue: problem };
  for (const r of pending) {
    if (r.location?.plate !== plate || !wells.includes(r.location.well)) continue;
    if (!r.specimen_id || !remaining.delete(r.location.well)) return { issue: problem };
    roots.add(r.specimen_id);
  }
  if (remaining.size) return { issue: problem };
  try {
    const plan = planBranchRemoval(workspace, [...roots], zh);
    if (plan.kind !== "specimen") return { issue: problem };
    const total = plan.ids.length + pending.filter(r => r.specimen_id && roots.has(r.specimen_id)).length;
    return { roots: plan.roots, total };
  } catch (error) {
    return { issue: error instanceof Error ? error.message : problem };
  }
}
