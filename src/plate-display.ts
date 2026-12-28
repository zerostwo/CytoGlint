import type { Workspace, Sample } from "./types";
import type { BlankRow } from "./plate-plans";
import { plateInfos, plateCaption, type PlateInfo } from "./plate-identity.ts";
import { validPlate, wellNames, type PlateType } from "./plate-view.ts";

// Use one ordering for automatic IDs, including numeric keys on pending plates.
// Unedited numbers are derived for display and are not written into the archive.
export function projectPlates(samples: Pick<Sample,"location">[], rows: Pick<BlankRow,"location">[], saved: PlateInfo[]) {
  const keys = new Set<string>();
  for (const {location} of [...samples,...rows]) {
    const key = location?.plate;
    if (key && key === key.trim() && validPlate(key)) keys.add(key);
  }
  const records = plateInfos([...keys], saved);
  return {
    records,
    byKey: new Map(records.map(row=>[row.plate,row])),
    labels: new Map(records.map(row=>[row.plate,plateCaption(row)])),
  };
}

// A grid preview may expose extra cells. A saved physical format always
// wins for writes, even for an inactive plate retained for undo.
export function plateWriteLayouts(previews: ReadonlyMap<string, PlateType>, saved: PlateInfo[] = []) {
  const map = new Map(previews);
  for (const row of saved) if (row.type) map.set(row.plate,row.type);
  return map;
}

// This view is only handed to the report renderer. Keep engine coordinates and
// instrument-supplied PLATEID, barcode, description, and well fields intact.
export function withReportPlates(w: Workspace, records: PlateInfo[]): Workspace {
  if (!records.length) return w;
  const byKey = new Map(records.map(row=>[row.plate,row]));
  return {...w, samples:w.samples.map(s=>{
    const row = s.location && byKey.get(s.location.plate);
    return row ? {...s, project_plate:{id:row.id,name:row.name}} : s;
  })};
}

// A stale layout must never hide a well after import. Only discard that type,
// not the plate number or the saved identities awaiting an organization undo.
export function reconcilePlateTypes(records: PlateInfo[], samples: Pick<Sample,"location">[],
  rows: Pick<BlankRow,"location">[]): PlateInfo[] {
  const types = new Map(records.filter(r=>r.type).map(r=>[r.plate,r.type!]));
  if (!types.size) return records;
  const invalid = new Set<string>();
  const wells = new Map<PlateType,Set<string>>();
  for (const {location} of [...samples,...rows]) {
    if (!location) continue;
    const type = types.get(location.plate);
    if (!type) continue;
    if (!wells.has(type)) wells.set(type,new Set(wellNames(type)));
    if (!wells.get(type)!.has(location.well)) invalid.add(location.plate);
  }
  return !invalid.size ? records : records.map(info=>invalid.has(info.plate)
    ? {plate:info.plate,id:info.id,name:info.name} : info);
}
