import { plateTypes, validPlate, wellNames, type PlateType } from "./plate-view.ts";

// plate is the original location key, including any leading zeroes. Editing
// the display number or label never changes a loaded or planned location.
export type PlateInfo = { plate: string; id: number; name: string; type?: PlateType };

// Use the same text throughout the selector, work list and plate printout.
// The editable number never substitutes for the location key on write.
export function plateCaption(info: PlateInfo) {
  return info.name ? info.id + " · " + info.name : String(info.id);
}

function plateText(value: unknown): value is string {
  return typeof value === "string" && value.trim() === value && validPlate(value);
}

function record(raw: unknown): PlateInfo {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
      Object.keys(raw).some(k => !["plate", "id", "name", "type"].includes(k))) throw Error("data");
  const { plate, id, name, type } = raw as PlateInfo;
  if (!plateText(plate)) throw Error("plate");
  if (!Number.isSafeInteger(id) || id < 1) throw Error("id");
  if (name !== "" && !plateText(name)) throw Error("name");
  if (type !== undefined && !plateTypes.includes(type)) throw Error("type");
  return type === undefined ? { plate, id, name } : { plate, id, name, type };
}

export function readPlateInfos(raw: unknown): PlateInfo[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw Error("data");
  const keys = new Set<string>(), numbers = new Set<number>();
  return Array.from(raw, value => {
    const info = record(value);
    if (keys.has(info.plate)) throw Error("data");
    if (numbers.has(info.id)) throw Error("duplicate");
    keys.add(info.plate);
    numbers.add(info.id);
    return info;
  });
}

function resolve(keys: string[], saved: PlateInfo[]) {
  const all = new Map(saved.map(info => [info.plate, info]));
  const taken = new Set(saved.map(info => info.id));
  const active = [...new Set(keys)];
  const assign = (plate: string, id: number) => {
    all.set(plate, { plate, id, name: plate === String(id) ? "" : plate });
    taken.add(id);
  };
  // Reserve exact numeric keys before aliases such as "01", and both
  // before automatic numbering. Inactive saved plates still own their IDs.
  const aliases: string[] = [];
  for (const plate of active) {
    if (!plateText(plate)) throw Error("plate");
    if (all.has(plate) || !/^\d+$/.test(plate)) continue;
    const id = Number(plate);
    if (!Number.isSafeInteger(id) || id < 1 || taken.has(id)) continue;
    if (String(id) === plate) assign(plate, id);
    else aliases.push(plate);
  }
  for (const plate of aliases) {
    const id = Number(plate);
    if (!taken.has(id)) assign(plate, id);
  }
  let free = 1;
  for (const plate of active) {
    if (all.has(plate)) continue;
    while (taken.has(free)) free++;
    assign(plate, free);
  }
  return active.map(plate => all.get(plate)!);
}

export function plateInfos(keys: string[], saved: PlateInfo[]): PlateInfo[] {
  return resolve(keys, readPlateInfos(saved));
}

export function editPlateInfo(keys: string[], saved: PlateInfo[], next: PlateInfo, occupied: string[]): PlateInfo[] {
  const updated = record(next);
  const prior = readPlateInfos(saved);
  const active = resolve(keys, prior);
  const current = active.find(info => info.plate === updated.plate);
  if (!current) throw Error("plate");
  if (updated.type === undefined && current.type !== undefined) updated.type = current.type;
  const wells = new Set(wellNames(updated.type ?? 384));
  if (occupied.some(well => !wells.has(well))) throw Error("wells");

  // Freeze even the default IDs on the first edit. Keep the records for
  // absent plates so undo can restore their labels and layouts.
  const all = new Map(prior.map(info => [info.plate, info]));
  for (const info of active) all.set(info.plate, info);
  for (const info of all.values()) {
    if (info.plate !== updated.plate && info.id === updated.id) throw Error("duplicate");
  }
  all.set(updated.plate, updated);
  return [...all.values()];
}
