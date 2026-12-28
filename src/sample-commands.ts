import { recordName, type RawInventory, type RawRecord } from "./raw-inventory.ts";
import { sampleSequence } from "./sample-sequence.ts";
import { hierarchyPath } from "./experiment-hierarchy.ts";
import type { BlankRow } from "./plate-plans";
import type { Acquisition } from "./ncf-data";
import type { Workspace, Sample } from "./types";
import { plateCaption, type PlateInfo } from "./plate-identity.ts";

export type PlateIndex = ReadonlyMap<string, PlateInfo>;

export function platePosition(location: Sample["location"], plates?: PlateIndex) {
  const info = location && plates?.get(location.plate);
  if (!location || !info) return;
  return {info, short:info.id + " · " + location.well, full:plateCaption(info) + " · " + location.well};
}

export type PlateSource = {
  acquisitions: Acquisition[];
  activeId: string;
  label: (t: Acquisition) => string;
};

export interface SampleOption {
  id: string;
  label: string;
  group: string;
  original: string;
  count: number;
  channels?: (string|null)[];
  position?: ReturnType<typeof platePosition>;
  title?: string;
  specimenNumber?: string;
  blank?: boolean;
}

export function sampleOption(s: Sample, path: string, index: number, plates?: PlateIndex): SampleOption {
  const position = platePosition(s.location, plates);
  return {
    id: s.id,
    label: [position?.short ?? (s.location?.well || index + 1), s.name].join(" · "),
    group: [position ? position.info.name : s.location?.plate, path].filter(Boolean).join(" · "),
    original: s.sourceName ?? "", count: s.events,
    ...(s.projectSpecimenNo ? {specimenNumber:s.projectSpecimenNo} : {}),
    ...(s.channels?.length ? {channels:s.channels.flatMap(c=>[c.name,c.label])} : {}),
    ...(position ? {position, title:[position.full,s.name,path].filter(Boolean).join(" · ")} : {}),
  };
}

// Preserve work-list IDs and order even for unplaced, identically named blanks.
// Resolve the current tree path by ID only. A missing specimen must stay unbound.
export function blankChoices(w: Workspace, blanks: readonly BlankRow[], plates?: PlateIndex): SampleOption[] {
  const tree = w.experiment_hierarchy;
  const nodes = new Map(tree?.nodes.map(n=>[n.id,n]));
  return blanks.map((r,i)=>{
    const position = platePosition(r.location,plates);
    const node = nodes.get(r.specimen_id ?? r.parent_id ?? "");
    const path = [tree && node ? hierarchyPath(tree,node) : "", !r.specimen_id && r.specimen_name]
      .filter(Boolean).join(" / ");
    return {
      id:r.id, blank:true, original:r.name, count:0,
      label:[position?.short ?? (r.location?.well || i+1),r.name].join(" · "),
      group:[position?.info.name ?? r.location?.plate,path].filter(Boolean).join(" · "),
      ...(position ? {position,title:[position.full,r.name,path].filter(Boolean).join(" · ")} : {}),
    };
  });
}

// In raw NCF mode the arrows follow the source (loading on demand), while
// the picker switches between samples already in the workspace. In a restored
// NCF analysis both controls traverse the acquisition list, including unopened SDs.
export function sampleNavigationLabels(zh: boolean, plate: boolean, rawRecords = false) {
  if (plate) return {
    previous: zh ? "上一条采集记录" : "Previous acquisition",
    next: zh ? "下一条采集记录" : "Next acquisition",
    picker: zh ? "切换采集记录" : "Switch acquisition",
    countPrefix: "NCF ",
  };
  if (rawRecords) return {
    previous: zh ? "上一条原始记录" : "Previous raw record",
    next: zh ? "下一条原始记录" : "Next raw record",
    picker: zh ? "切换已载入样本" : "Switch loaded sample",
    countPrefix: zh ? "已载入 " : "Loaded ",
  };
  return {
    previous: zh ? "上一样本" : "Previous sample",
    next: zh ? "下一样本" : "Next sample",
    picker: zh ? "切换当前样本" : "Switch active sample",
    countPrefix: "",
  };
}

export function sampleCommands(workspace: Workspace, plate?: PlateSource, plateInfo?: PlateIndex, raw?: RawInventory) {
  if (plate) {
    const rows: SampleOption[] = plate.acquisitions.map(t => ({
      id: t.id, label: [t.well, plate.label(t)].filter(Boolean).join(" · "),
      group: [t.group, "SD " + t.id].filter(Boolean).join(" · "),
      original: t.name, count: t.events, channels: [...t.channels,...t.labels],
    }));
    return { rows, index: rows.findIndex(r => r.id === plate.activeId), specimen: undefined };
  }
  const { order, index, specimen } = sampleSequence(workspace);
  // The workspace order can differ from the NCF source order. Label only
  // one-to-one links verified by rawInventory, never a namesake or a row number.
  const records = new Map<string, RawRecord | undefined>();
  for (const row of raw?.rows ?? []) {
    if (!row.sampleId || row.unavailable) continue;
    records.set(row.sampleId, records.has(row.sampleId) ? undefined : row);
  }
  const rows = order.map(({sample, path}, i) => {
    const option = sampleOption(sample, path, i, plateInfo);
    const tube = records.get(sample.id)?.tube;
    if (!raw || !tube) return option;
    const label = ["SD " + tube.id, recordName(raw.file, tube, sample.name), option.position?.short ?? sample.location?.well]
      .filter(Boolean).join(" · ");
    return { ...option, label, original: sample.sourceName || sample.name };
  });
  return { rows, index, specimen: specimen?.id };
}

export function filterSamples<T extends SampleOption>(rows: T[], query: string) {
  const text = query.trim().toLowerCase();
  if (!text) return rows;
  // Keep numbered qualifiers together. "Plate 2" must not match Plate 1
  // because a well, sample ID or unrelated field also contains a 2.
  const words = text.match(/(?:^|(?<=\s))(?:sd|plate|板号?|孔板)\s*\d+(?=\s|$)|\S+/gu)!;
  const ids = new Set(rows.flatMap(row => row.position ? [String(row.position.info.id)] : []));
  const normalize = (s?: string|null) => (s ?? "").toLowerCase().replace(/\s+/g, " ");
  const qualifier = /^(?:plate|板号?|孔板) ?(\d+)$/u;
  return rows.filter(row => {
    const info = row.position?.info;
    const key = normalize(info?.plate);
    const fields = [row.label, row.group, row.original, row.blank ? "" : row.id, row.specimenNumber,
      ...(row.channels??[])].map(normalize);
    // Hidden numbered keys are aliases for a whole query, not extra digits
    // to match on an unrelated plate.
    if (key && !qualifier.test(key)) fields.push(key);
    return words.every(word => {
      const term = word.replace(/\s+/g, " ").replace(/^sd(\d+)$/, "sd $1");
      // A displayed plate number wins over an old key such as "Plate 2".
      // If no such number exists, the exact legacy key remains searchable.
      const plate = ids.size && qualifier.exec(term);
      if (plate) return ids.has(plate[1]) ? String(info?.id) === plate[1] :
        key === term || normalize(info?.name) === term;
      if (!/\d$/.test(term)) return fields.some(s=>s.includes(term));
      return fields.some(field => {
        for(let i=field.indexOf(term); i>=0; i=field.indexOf(term,i+1)){
          if (!/\d/.test(field[i+term.length] ?? "") && (!/^\d/.test(term) || !/[\p{L}\d]/u.test(field[i-1] ?? ""))) return true;
        }
        return false;
      });
    });
  });
}
