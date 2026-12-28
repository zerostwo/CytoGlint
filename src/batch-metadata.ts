import { sourceFields } from "./report-fields.ts";
import { bindSubjects, type SampleDetail } from "./sample-details.ts";
import type { Snapshot } from "./ncf-data";
import type { Sample, Workspace } from "./types";

// These labels are shared with the table preferences. Keep sample, id, group,
// specimenId, plate and well bound to their historical workspace meanings.
export const batchMetadataFields = [
  ["specimenNo", "Specimen No.", "标本编号"],
  ["caseNumber", "Case number", "病例号"],
  ["sourceSpecimenId", "Source specimen ID", "原始标本 ID"],
  ["sourceSampleId", "Source sample ID", "原始样本 ID"],
  ["sourceGroup", "Group name", "组名"],
  ["groupId", "Source group ID", "原始组 ID"],
  ["operator", "Operator", "操作员"],
  ["time", "Run time", "采集时间"],
  ["plateId", "Source plate ID", "原始孔板编号"],
  ["sourceWell", "Source well", "原始孔位"],
  ["plateBarcode", "Plate barcode", "孔板条码"],
  ["plateDescription", "Plate description", "孔板描述"],
  ["notes", "Source notes", "原始备注"],
] as const;

export type BatchMetadata = Partial<Record<(typeof batchMetadataFields)[number][0], string>>;
export type BatchMetadataInput = {
  details?: readonly SampleDetail[];
  snapshot?: Snapshot;
  metadata?: ReadonlyMap<Sample, BatchMetadata>;
};

const text = (v: unknown) => typeof v === "string" ? v.trim() || undefined : undefined;

// An NCF plate assignment is an original only when it belongs to the bound
// acquisition. SD/SC and the specimen tree IDs are not source sample/group IDs.
function boundTube(w: Workspace, s: Sample, snapshot?: Snapshot) {
  if (!snapshot || !Array.isArray(snapshot.samples) || w.samples.length !== 1 ||
      s.manual_location || w.active_id !== s.id || !text(s.location?.well)) return;
  const candidates = snapshot.samples.filter(t => t && text(t.id) &&
    (!snapshot.library || (text(snapshot.library.sd) && t.id === snapshot.library.sd)) &&
    t.well === s.location?.well && t.events === s.events);
  if (candidates.length === 1 && snapshot.samples.filter(t => t?.id === candidates[0].id).length === 1)
    return candidates[0];
}

// Collapse equivalent FCS spellings only when their nonempty values agree.
// Do not use a working keyword, statistical keyword, or projected node name.
function readSource(w: Workspace, sample: Sample, record: SampleDetail, snapshot?: Snapshot): BatchMetadata {
  const values = new Map<string, Set<string>>();
  for (const [name, value] of Object.entries(record.keywords)) {
    const key = name.toUpperCase(), v = text(value);
    if (!v) continue;
    const set = values.get(key) ?? new Set<string>();
    set.add(v);
    values.set(key, set);
  }
  const unique = (...keys: string[]) => {
    const all = new Set(keys.flatMap(key => [...(values.get(key) ?? [])]));
    return all.size === 1 ? [...all][0] : undefined;
  };
  // Preserve all plate and well aliases for sourceFields to compare. Its
  // exact-case lookup of other keys must not mask e.g. an $OP/$op conflict.
  const fields = sourceFields(w, sample, record);
  const conflicted = (key: string) => (values.get(key)?.size ?? 0) > 1;
  const specimenConflict = [...values.keys()].some(key =>
    /^SPECIMEN[ _](?:NO\.?|NUMBER)$/.test(key) && conflicted(key));
  const tube = boundTube(w, sample, snapshot);
  return {
    specimenNo: specimenConflict ? undefined : fields.specimenNo,
    // Case numbers have no interchangeable specimen or patient identifier.
    // Accept explicit source labels only and keep leading zeros as written.
    caseNumber: unique("CASE NUMBER", "CASE_NUMBER", "CASENUMBER", "CASE NO.", "CASE NO", "CASE_NO.", "CASE_NO"),
    sourceSpecimenId: unique("SPECIMEN_ID", "SPECIMEN ID", "SPECIMENID"),
    sourceSampleId: unique("$SMNO"),
    sourceGroup: text(tube?.group) ?? unique("GROUP_NAME", "GROUP NAME", "GROUPNAME"),
    groupId: unique("GROUP_ID", "GROUP ID", "GROUPID"),
    operator: conflicted("$OP") ? undefined : fields.operator,
    time: text(tube?.time) ?? (conflicted("$DATE") || conflicted("$BTIM") ? undefined : text(fields.runTime)),
    plateId: fields.plateId,
    sourceWell: text(tube?.well) ?? fields.sourceWell,
    plateBarcode: fields.plateBarcode,
    plateDescription: fields.plateDescription,
    notes: text(record.notes) ?? (conflicted("$COM") ? undefined : text(fields.notes)),
  };
}

export function batchMetadata(w?: Workspace, input?: BatchMetadataInput, requested?: string[]) {
  const result = new Map<Sample, BatchMetadata>();
  if (!w || !input || !Array.isArray(w.samples)) return result;
  const { details, snapshot } = input;
  if (details?.length && new Set(w.samples.map(s => s.id)).size === w.samples.length) {
    try {
      const ids = requested ?? w.samples.map(s => s.id);
      for (const { sample, record } of bindSubjects(w, ids, [...details]))
        result.set(sample, readSource(w, sample, record, snapshot));
    } catch {
      // A partial or malformed response cannot be joined to neighboring rows.
      result.clear();
    }
  }
  // Explicitly failed/partial summary requests must still trigger the retry UI.
  if (details === undefined && !requested && w.samples.length === 1 && boundTube(w, w.samples[0], snapshot)) {
    const sample = w.samples[0];
    result.set(sample, readSource(w, sample, { sample_id: sample.id, keywords: {} }, snapshot));
  }
  return result;
}
