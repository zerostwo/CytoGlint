import type { PlannedWell, PlatePlans } from "./plate-plans";
import type { PlateSource } from "./plate-preview";
import { ownerKey } from "./work-list.ts";
import type { PlateLabel } from "./plate-view";
import type { ExperimentNode, Sample, Workspace } from "./types";
import { isGeometricGate, isLogicalGate } from "./types.ts";

type PlateWorkspace = Pick<Workspace, "samples" | "experiment_hierarchy">;
export type PlateMapping = { sample_id: string; plate: string; well: string; planned?: PlannedWell };

// A pending row is an actual sample definition. Its ID and well must be
// unique across both rosters, even if a loaded tube hides it in the grid.
export function pendingPlateIndex(
  workspace: PlateWorkspace,
  plans: Pick<PlatePlans, "rows" | "other" | "controlChannels">,
) {
  const slot = (plate: string, well: string) => JSON.stringify([plate, well]);
  const ids = new Set(workspace.samples.map((s) => s.id));
  const collisions = new Set<string>();
  const locations = new Map<string, PlannedWell | null>();
  for (const s of workspace.samples)
    if (s.location) locations.set(slot(s.location.plate, s.location.well), null);
  const owners = new Map((workspace.experiment_hierarchy?.nodes ?? []).map((n) => [n.id, n]));
  for (const row of [...plans.rows, ...(plans.other ?? [])]) {
    if (ids.has(row.id)) collisions.add(row.id);
    ids.add(row.id);
    if (!row.location) continue;
    const key = slot(row.location.plate, row.location.well);
    const owner = owners.get(row.specimen_id ?? row.parent_id ?? "");
    const ordinary =
      !owner?.control &&
      !plans.controlChannels?.has(row.id) &&
      (row.specimen_id
        ? owner?.kind === "specimen"
        : !!row.specimen_name && (!row.parent_id || owner?.kind === "group"));
    locations.set(key, locations.has(key) || !ordinary ? null : row);
  }
  return (plate: string, well: string) => {
    const row = locations.get(slot(plate, well));
    return row?.id && !collisions.has(row.id) ? row : undefined;
  };
}

// Keep the layout order when only a subset of the frozen templates needs
// an engine read. Never create an empty slot by dropping an invalid source.
export async function readPlateSources(
  wells: PlateMapping[],
  read: (ids: string[]) => Promise<PlateSource[]>,
): Promise<PlateSource[]> {
  const loaded = wells.filter((w) => !w.planned);
  const values = loaded.length ? await read(loaded.map((w) => w.sample_id)) : [];
  if (!wells.length || (loaded.length && !matchesCopiedWells(loaded, values)))
    throw Error("Plate selection changed");
  let index = 0;
  return wells.map(({ sample_id, planned }) => {
    if (!planned) return values[index++];
    const template = planned.template;
    if (
      planned.id !== sample_id ||
      !template?.labels ||
      !template.plots.length ||
      template.version === 3 ||
      template.keywords !== undefined
    )
      throw Error("Invalid plate template");
    return { sample_id, template };
  });
}

// Loaded-to-loaded paste is checked by the engine. Paths involving a
// reservation must check the frozen source IDs and analyses themselves.
export async function verifyPlateSources(
  wells: PlateMapping[],
  copied: PlateSource[],
  read: (ids: string[]) => Promise<PlateSource[]>,
) {
  if (!matchesCopiedWells(wells, copied)) throw Error("Plate selection changed");
  const live = await readPlateSources(wells, read);
  if (live.some((s, i) => JSON.stringify(s.template) !== JSON.stringify(copied[i].template)))
    throw Error("Source analysis changed. Copy the templates again.");
}

// Plate layout order is independent of the order wells were clicked in.
export function orderedPlateSelection(
  layout: string[],
  selection: string[],
  shown: (well: string) => Sample | undefined,
) {
  const picked = new Set(selection);
  const selected = layout.filter((w) => picked.has(w));
  return { selected, representatives: selected.flatMap((w) => shown(w) ?? []) };
}

function ordinary(s: Sample, node: ExperimentNode) {
  // Mirror ordinary_target and supports_template for visible fields. The engine
  // also checks live references and all channel mappings during preview/apply.
  return !(
    node.control ||
    s.compensation_control ||
    s.compensation_source_id ||
    s.ordinary_source ||
    s.ordinary_control ||
    s.spectral_control ||
    s.auto_compensation ||
    s.reference_spectra ||
    s.control_gate_groups?.length ||
    s.plots.some((p) => p.kind === "spectrum") ||
    s.fcs_only_unmixed ||
    s.fcs_detector_spectral ||
    (s.compensation_state && s.compensation_state.method !== "compensation")
  );
}

// Reservations have no event data. Keep an ordered list of just the selected
// reservations for import, and never silently overwrite a mapping collision.
export function platePlanSelection(
  selected: string[],
  representatives: Sample[],
  reserved: ReadonlyMap<string, unknown>,
) {
  const occupied = new Set(representatives.map((s) => s.location?.well));
  const planned = selected.filter((w) => reserved.has(w));
  const conflict = planned.some((w) => occupied.has(w));
  return {
    free: selected.length > 0 && !planned.length && !representatives.length,
    planned,
    conflict,
  };
}

export function plateTemplateActions(
  workspace: PlateWorkspace,
  selected: string[],
  representatives: Sample[],
  copied: PlateMapping[],
  l: PlateLabel,
  plan?: ReturnType<typeof platePlanSelection>,
  scope?: { plate: string; plans: PlatePlans },
) {
  const wells: PlateMapping[] = [];
  const unavailable = (reason: string) => ({ wells, copyReason: reason, pasteReason: reason });
  if (!selected.length) return unavailable(l("Select wells.", "请选择孔位。"));
  const needSamples = l("Select wells with samples.", "请选择已有样本的孔。");
  if (!representatives.length && !plan) return unavailable(needSamples);

  const owners = new Map<string, ExperimentNode | null>();
  for (const node of workspace.experiment_hierarchy?.nodes ?? []) {
    if (node.kind !== "specimen") continue;
    for (const id of node.sample_ids) owners.set(id, owners.has(id) ? null : node);
  }
  const samples = new Map(workspace.samples.map((s) => [s.id, s]));
  const current = (row: PlateMapping) => {
    const s = samples.get(row.sample_id);
    return s?.location?.plate === row.plate && s.location.well === row.well ? s : undefined;
  };
  const seen = new Set<string>();
  const specimens = new Set<string>();
  for (const s of representatives) {
    const node = owners.get(s.id);
    if (!s.location || samples.get(s.id) !== s || seen.has(s.id) || !node?.id)
      return unavailable(l("Check the selected samples and specimens.", "请核对所选样本和标本。"));
    if (!ordinary(s, node))
      return unavailable(
        l("Controls, linked samples and spectrum plots are unsupported.", "不支持对照、关联样本及光谱图。"),
      );
    seen.add(s.id);
    specimens.add(ownerKey({ specimen_id: node.id }));
    wells.push({ sample_id: s.id, plate: s.location.plate, well: s.location.well });
  }
  if (plan?.planned.length && !scope) return unavailable(l("Check existing plans.", "请核对已有预排。"));
  const pending =
    scope && (plan?.planned.length || copied.some((w) => w.planned))
      ? pendingPlateIndex(workspace, scope.plans)
      : undefined;
  if (plan?.planned.length && scope) {
    const invalid = l("Check planned wells and controls.", "请核对预排孔与对照。");
    if (plan.conflict) return unavailable(invalid);
    for (const well of plan.planned) {
      const row = pending?.(scope.plate, well);
      if (!row || seen.has(row.id)) return unavailable(invalid);
      seen.add(row.id);
      specimens.add(ownerKey(row));
      wells.push({ sample_id: row.id, plate: scope.plate, well, planned: row });
    }
    const order = new Map(selected.map((well, i) => [well, i]));
    wells.sort((a, b) => order.get(a.well)! - order.get(b.well)!);
  }
  const copyReason = !wells.length
    ? needSamples
    : wells.some((w) => w.planned && !w.planned.template)
      ? l("Some planned wells have no template.", "部分预排孔没有模板。")
      : representatives.some(
            (s) =>
              !s.plots.length ||
              s.gates.some(
                (g) =>
                  !isLogicalGate(g) && !(isGeometricGate(g) && g.dynamic_axes !== false && g.owner_plot_id),
              ),
          )
        ? l("Select samples with transferable plots and gates.", "请选择图和门可复制的样本。")
        : "";
  const pasteReason = () => {
    if (plan?.planned.length && representatives.length)
      return l("Paste to loaded and planned wells separately.", "请分别粘贴到已有数据的孔和预排孔。");
    if (!plan?.free && wells.length !== selected.length)
      return l("Each target well needs a sample.", "每个目标孔都需要有样本。");
    if (!plan?.free && specimens.size !== 1)
      return l("Select targets in one specimen.", "请选择同一标本下的目标孔。");
    if (representatives.some((s) => s.gates.some((g) => "quality" in g)))
      return l("Samples with quality gates cannot be replaced.", "不能替换含质控门的样本分析。");
    if (!copied.length) return l("Copy templates first.", "请先复制模板。");
    for (const row of copied) {
      const sample = current(row);
      const owner = owners.get(row.sample_id);
      const valid = row.planned
        ? row.planned.id === row.sample_id && pending?.(row.plate, row.well) === row.planned
        : sample && owner && ordinary(sample, owner);
      if (!valid) return l("Source wells changed. Copy again.", "源孔已变化，请重新复制。");
      if (seen.has(row.sample_id))
        return l("Exclude copied samples from the targets.", "目标不能包含已复制的样本。");
    }
    return "";
  };
  return { wells, copyReason, pasteReason: pasteReason() };
}

export function matchesCopiedWells(wells: PlateMapping[], sources: { sample_id: string }[]) {
  return (
    !!wells.length &&
    sources.length === wells.length &&
    wells.every(({ sample_id }, i) => sources[i]?.sample_id === sample_id)
  );
}
