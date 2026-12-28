import { duplicateKeywords, duplicateNames, reservedField } from "./blank-planning.ts";
import { maxRows, type BlankRow, type PlannedWell, type PlatePlans } from "./plate-plans.ts";
import { canDuplicateSample } from "./blank-sample.ts";
import type { PlateSource } from "./plate-preview";
import { pendingPlateIndex } from "./plate-template.ts";
import { validPlate, wellNames, type PlateLabel, type PlateType } from "./plate-view.ts";
import { plateInfos, editPlateInfo, type PlateInfo } from "./plate-identity.ts";
import type { Sample, Workspace } from "./types";

// Keep the physical key independent of the editable name and ID. Archived
// identities still reserve both their original key and number for undo.
export function newPlateDraft(source: PlateInfo, type: PlateType, keys: string[], saved: PlateInfo[]) {
  const taken = new Set([...keys, ...saved.map(r => r.plate)]);
  let plate: string, index = 2;
  do {
    plate = source.plate + " " + index;
    if (!validPlate(plate)) plate = "Plate " + index;
    index++;
  } while (taken.has(plate));
  const active = [...keys, plate];
  const { id } = plateInfos(active, saved).at(-1)!;
  return { plate, id, name: source.name, type: source.type ?? type, keys: active };
}

export function newPlateRecords(draft: ReturnType<typeof newPlateDraft>, saved: PlateInfo[],
  id: string, name: string, wells: string[], l: PlateLabel) {
  try {
    if (!/^\d+$/.test(id.trim())) throw Error("id");
    const record = { plate:draft.plate, id:Number(id), name:name.trim(), type:draft.type };
    return { records: editPlateInfo(draft.keys, saved, record, wells), reason:"" };
  } catch (e) {
    const messages: Record<string,string> = {
      id: l("Enter a positive whole number.", "板号须为正整数。"),
      duplicate: l("Plate ID already in use.", "该板号已被占用。"),
      name: l("Check plate name (160 bytes max).", "检查板名，最长 160 字节。"),
      wells: l("Selected wells are outside this plate type.", "所选孔位超出板型范围。"),
    };
    return { reason: messages[e instanceof Error ? e.message : ""] ?? l("Check plate information.", "请检查孔板信息。") };
  }
}

type Destination = Pick<BlankRow, "specimen_id" | "specimen_name" | "parent_id">;
type CopySource = Pick<PlannedWell, "id" | "name" | "keywords" | "template"> & {
  well: string;
  exportTemplate: boolean;
};
export type PlateCopies = {
  destination: Destination;
  separate: boolean;
  sources: CopySource[];
  free: string[];
  excluded: number;
};
type Review = { reason: string; copies?: PlateCopies };
const key = (s: string) => s.trim().normalize("NFC").toUpperCase();
const samePlacement = (a: Destination, b: Destination) =>
  a.specimen_id === b.specimen_id &&
  a.specimen_name === b.specimen_name &&
  a.parent_id === b.parent_id;

// The plate and tree share pending samples. Only one matching, unoccupied
// reservation may receive raw events, even when a well has multiple tubes.
export function plateEventTarget(
  samples: readonly Sample[],
  rows: readonly BlankRow[],
  plate: string,
  selection: readonly string[],
  reservations: ReadonlyMap<string, PlannedWell>,
) {
  if (selection.length !== 1) return;
  const well = selection[0];
  const target = reservations.get(well);
  if (!target || target.location.plate !== plate || target.location.well !== well) return;
  if (samples.some(s => s.id === target.id || (s.location?.plate === plate && s.location.well === well))) return;
  const matches = rows.filter(r =>
    r.id === target.id || (r.location?.plate === plate && r.location.well === well),
  );
  if (matches.length === 1 && matches[0].id === target.id &&
      matches[0].location?.plate === plate && matches[0].location.well === well) return matches[0];
}

// One displayed sample per selected well. Blank reservations participate in
// the specimen just as they do in the tree, including those on other plates.
export function reviewPlateCopies(
  w: Workspace,
  plans: Pick<PlatePlans, "rows" | "other" | "controlChannels">,
  plate: string,
  layout: string[],
  selected: string[],
  shown: Sample[],
  l: PlateLabel,
  physicalType?: PlateType,
): Review {
  if (!selected.length) return { reason: l("Select wells.", "请选择孔位。") };
  const existing = [...plans.rows, ...(plans.other ?? [])];
  if (existing.length + selected.length > maxRows)
    return { reason: l("Up to 4,096 pending samples.", "最多可预排 4,096 管。") };
  const reserved = new Set(plans.rows.flatMap(r => r.location.plate === plate ? [r.location.well] : []));
  const pending = selected.some(well => reserved.has(well)) ? pendingPlateIndex(w, plans) : undefined;
  const occupied = new Set(w.samples.flatMap(s => s.location?.plate === plate ? [s.location.well] : []));
  const displayed = new Map(shown.map(s => [s.location?.well, s]));
  const sources: CopySource[] = [];
  const origin = new Set(selected);
  const invalid = { reason: l("Check samples and specimens.", "请核对样本与标本。") };
  if (origin.size !== selected.length || layout.filter(well => origin.has(well)).length !== selected.length ||
      shown.some(s => s.location?.plate !== plate || !origin.has(s.location.well)) || displayed.size !== shown.length)
    return invalid;
  const samples = new Map(w.samples.map(s => [s.id, s]));
  if (samples.size !== w.samples.length) return invalid;
  const nodes = w.experiment_hierarchy?.nodes ?? [];
  let owner: Destination | undefined;
  let excluded = 0;
  for (const well of layout) {
    if (!origin.has(well)) continue;
    const sample = displayed.get(well);
    if (occupied.has(well) && reserved.has(well))
      return { reason: l("A planned well already contains data.", "预排孔已被样本占用。") };
    let position: Destination;
    if (sample) {
      const owners = nodes.filter(n => n.kind === "specimen" && n.sample_ids.includes(sample.id));
      if (samples.get(sample.id) !== sample || owners.length !== 1) return invalid;
      if (!canDuplicateSample(sample, w))
        return { reason: l("Controls, linked samples and unsupported analyses cannot be duplicated.",
          "对照、关联样本及不兼容分析无法创建副本。") };
      position = { specimen_id: owners[0].id };
      const fields = duplicateKeywords(sample);
      excluded += fields.excluded;
      sources.push({ id: sample.id, well, exportTemplate: !!sample.plots.length, name: sample.display_name ?? sample.name,
        keywords: fields.keywords });
    } else {
      if (!reserved.has(well))
        return { reason: l("Every selected well needs a sample.", "选中孔均须已有样本或预排。") };
      const row = pending?.(plate, well);
      if (!row) return { reason: l("Check planned wells and controls.", "请核对预排孔与对照。") };
      position = row.specimen_id ? { specimen_id: row.specimen_id }
        : { specimen_name: row.specimen_name, ...(row.parent_id ? { parent_id: row.parent_id } : {}) };
      const fields = Object.entries(row.keywords ?? {});
      const allowed = fields.filter(([k]) => !reservedField(k));
      excluded += fields.length - allowed.length;
      sources.push({ id: row.id, well, exportTemplate: false, name: row.name, template: row.template,
        keywords: Object.fromEntries(allowed) });
    }
    if (owner && !samePlacement(owner, position))
      return { reason: l("Select samples in one specimen.", "请选择同一标本下的样本。") };
    owner = position;
  }
  if (!owner || new Set(sources.map(s => s.id)).size !== sources.length) return invalid;
  const sourceSpecimen = owner;
  const specimen = nodes.find(n => n.id === sourceSpecimen.specimen_id && n.kind === "specimen");
  if (owner.specimen_id ? !specimen || specimen.control : !owner.specimen_name) return invalid;
  if (owner.parent_id && !nodes.some(n => n.id === sourceSpecimen.parent_id && n.kind === "group" && !n.control))
    return invalid;
  // Keep the visible ordering, but a larger grid preview must never offer
  // destinations outside the plate type stored with the project.
  const physical = physicalType && new Set(wellNames(physicalType));
  const free = layout.filter(well => (!physical || physical.has(well)) && !occupied.has(well) && !reserved.has(well));
  if (free.length < sources.length) return { reason: l("Not enough empty wells.", "本板空孔不足。") };
  const count = existing.filter(r => samePlacement(r, sourceSpecimen)).length + (specimen ? specimen.sample_ids.length : 0);
  const separate = count > 1 && sources.length === count;
  let destination = owner;
  if (separate) {
    const parent = (specimen ? specimen.parent_id : owner.parent_id) ?? undefined;
    const taken = new Set([
      ...nodes.filter(n => n.kind === "specimen" && (n.parent_id ?? undefined) === parent).map(n => key(n.name)),
      ...existing.filter(r => r.parent_id === parent && r.specimen_name).map(r => key(r.specimen_name!)),
    ]);
    const base = Array.from(specimen ? specimen.name : owner.specimen_name!);
    let next = "", index = 2;
    do {
      const suffix = " " + index++;
      next = base.slice(0, 32 - suffix.length).join("").trimEnd() + suffix;
    } while (taken.has(key(next)));
    destination = { specimen_name: next, ...(parent ? {parent_id: parent} : {}) };
  } else {
    const names = duplicateNames(w, existing, owner, sources.map(s => s.name));
    sources.forEach((s, i) => { s.name = names[i]; });
  }
  return { reason: "", copies: { destination, separate, sources, free, excluded } };
}

// Keep the plate clipboard intact. Only loaded analyses need an engine
// read. A preplanned source may already have a template, or none at all.
export async function capturePlateCopies(
  copies: PlateCopies, read: (ids: string[]) => Promise<PlateSource[]>,
): Promise<PlateCopies> {
  const ids = copies.sources.filter(s => s.exportTemplate).map(s => s.id);
  if (!ids.length) return copies;
  const values = await read(ids);
  if (values.length !== ids.length || values.some((v, i) => v.sample_id !== ids[i]))
    throw Error("Plate selection changed");
  let index = 0;
  return {
    ...copies,
    sources: copies.sources.map(s => s.exportTemplate ? { ...s, template: values[index++].template } : s),
  };
}
