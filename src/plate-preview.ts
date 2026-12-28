import type { AnalysisTemplate, TemplatePreview } from "./template-file";
import type { Workspace } from "./types";
import { pendingPlateIndex, type PlateMapping } from "./plate-template.ts";
import type { PlannedWell, PlatePlans } from "./plate-plans";
import type { SpecimenPlan, SpecimenPreview } from "./specimen-template";
import { ownerKey } from "./work-list.ts";
export type PlateSource = { sample_id: string; template: AnalysisTemplate };
export type PlatePlan = { sources: PlateSource[]; targets: string[] };
export type PlateRow = TemplatePreview["targets"][number] & {
  source_id: string;
  plot_count: number;
  gate_count: number;
  planned_gains?: { channel: string; before?: number; after?: number }[];
  planned_channels?: { channel: string; added: boolean }[];
};
export type PlatePreview = { rows: PlateRow[] };

export function platePayload(
  workspace: Workspace,
  sources: PlateSource[],
  sourceWells: PlateMapping[],
  targets: PlateMapping[],
  plans?: PlatePlans,
): PlatePlan {
  const pending = plans && pendingPlateIndex(workspace, plans);
  const byId = new Map(workspace.samples.map((s) => [s.id, s]));
  const ids = new Set<string>();
  function valid(well: PlateMapping) {
    const { sample_id, plate, well: id } = well;
    const row = well.planned;
    if (row && (row.id !== sample_id || pending?.(plate, id) !== row)) return false;
    const location = row?.location ?? byId.get(sample_id)?.location;
    if (
      !id ||
      !plate ||
      !sample_id ||
      ids.has(sample_id) ||
      location?.plate !== plate ||
      location.well !== id
    )
      return false;
    ids.add(sample_id);
    return true;
  }
  if (
    !sources.length ||
    !targets.length ||
    sources.length !== sourceWells.length ||
    !sourceWells.every(
      (w, i) =>
        sources[i].sample_id === w.sample_id &&
        valid(w) &&
        (!w.planned || w.planned.template === sources[i].template),
    ) ||
    targets.some((w) => !!w.planned !== !!targets[0].planned) ||
    !targets.every(valid)
  )
    throw Error("Plate selection changed");
  return { sources, targets: targets.map((t) => t.sample_id) };
}

// A result is eligible for confirmation only when all source and target identities,
// counts and their order match the snapshot shown in the plate manager.
export function checkedPlateRows(workspace: Workspace, plan: PlatePlan, preview: PlatePreview): PlateRow[] {
  const failure = () => Error("Plate preview does not match the selection");
  const rows = preview?.rows;
  if (
    !plan.targets.length ||
    !plan.sources.length ||
    !Array.isArray(rows) ||
    rows.length !== plan.targets.length
  )
    throw failure();
  const byId = new Map(workspace.samples.map((s) => [s.id, s]));
  return plan.targets.map((id, i) => {
    const row = rows[i],
      source = plan.sources[i % plan.sources.length],
      target = byId.get(id);
    if (
      !target ||
      row?.source_id !== source.sample_id ||
      row.sample_id !== id ||
      row.plot_count !== source.template.plots.length ||
      row.gate_count !== source.template.gates.length ||
      row.plots_after !== row.plot_count ||
      row.gates_after !== row.gate_count ||
      row.plots_before !== target.plots.length ||
      row.gates_before !== target.gates.length ||
      (row.keyword_changes !== undefined &&
        (!Array.isArray(row.keyword_changes) || row.keyword_changes.length > 0)) ||
      !Array.isArray(row.label_mismatches) ||
      row.label_mismatches.some(
        (v) =>
          !v ||
          typeof v.channel !== "string" ||
          typeof v.source_label !== "string" ||
          typeof v.target_label !== "string",
      ) ||
      (row.gain_changes !== undefined &&
        (!Array.isArray(row.gain_changes) ||
          row.gain_changes.some(
            (v) =>
              !v ||
              typeof v.channel !== "string" ||
              !Number.isFinite(v.before) ||
              !Number.isFinite(v.after),
          )))
    )
      throw failure();
    return row;
  });
}

// Compare the two template snapshots by channel name, never by position.
// An absent gain means no instruction at import, not a multiplier of 1.
export function plannedChanges(previous: AnalysisTemplate | undefined, next: AnalysisTemplate) {
  const prior = new Map(previous?.channels?.map((name, i) => [name, i]));
  const incoming = new Map(next.channels?.map((name, i) => [name, i]));
  const planned_gains: NonNullable<PlateRow["planned_gains"]> = [];
  const planned_channels: NonNullable<PlateRow["planned_channels"]> = [];
  const label_mismatches: PlateRow["label_mismatches"] = [];
  for (const channel of new Set([...prior.keys(), ...incoming.keys()])) {
    const a = prior.get(channel), b = incoming.get(channel);
    const before = a === undefined ? undefined : previous?.post_gain?.[a];
    const after = b === undefined ? undefined : next.post_gain?.[b];
    if (before !== after) planned_gains.push({ channel, before, after });
    if (a !== undefined && b !== undefined) {
      const source_label = next.labels?.[b] ?? "", target_label = previous?.labels?.[a] ?? "";
      if (source_label !== target_label) label_mismatches.push({ channel, source_label, target_label });
    } else if (previous) planned_channels.push({ channel, added: b !== undefined });
  }
  return { planned_gains, planned_channels, label_mismatches };
}

// Pending targets have no events or engine IDs. Prepare the complete next
// roster in its original order so the UI can validate, commit and undo once.
export function plannedReplacement(plans: PlatePlans, plan: PlatePlan, targets: PlateMapping[]) {
  const updates = new Map<PlannedWell, PlannedWell>();
  const owners = new Set<string>();
  if (!plan.sources.length || !targets.length || targets.length !== plan.targets.length)
    throw Error("Plate selection changed");
  const rows: PlateRow[] = targets.map((target, i) => {
    const row = target.planned;
    if (!row || row.id !== plan.targets[i] || updates.has(row)) throw Error("Plate selection changed");
    owners.add(ownerKey(row));
    const source = plan.sources[i % plan.sources.length];
    const template = source.template;
    if (!template.labels || template.version === 3 || template.keywords !== undefined)
      throw Error("Invalid plate template");
    updates.set(row, { ...row, template });
    return {
      sample_id: row.id,
      source_id: source.sample_id,
      plots_before: row.template?.plots.length ?? 0,
      gates_before: row.template?.gates.length ?? 0,
      plots_after: template.plots.length,
      gates_after: template.gates.length,
      plot_count: template.plots.length,
      gate_count: template.gates.length,
      ...plannedChanges(row.template, template),
    };
  });
  const next = plans.rows.map((row) => {
    const changed = updates.get(row);
    updates.delete(row);
    return changed ?? row;
  });
  if (updates.size || owners.size !== 1) throw Error("Plate selection changed");
  return { next, rows };
}

// Imported specimen templates already support one atomic replacement per
// ordered target. A pending source ID is never sent as a loaded sample ID.
export function importedPlatePlan(plan: PlatePlan): SpecimenPlan {
  return {
    rows: plan.targets.map((sample_id, i) => ({
      sample_id,
      mode: "replace",
      template: plan.sources[i % plan.sources.length].template,
    })),
  };
}
export function importedPlateRows(workspace: Workspace, plan: PlatePlan, preview: SpecimenPreview) {
  if (!Array.isArray(preview?.rows) || preview.rows.some((row) => row?.mode !== "replace"))
    throw Error("Plate preview does not match the selection");
  return checkedPlateRows(workspace, plan, {
    rows: preview.rows.map((row, i) => ({
      ...row,
      source_id: plan.sources[i % plan.sources.length].sample_id,
    })),
  });
}
