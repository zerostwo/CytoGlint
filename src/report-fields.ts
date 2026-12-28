import { annotationColumn, annotationCells, type FieldLabel } from "./annotation-fields.ts";
import { formatNumber } from "./display-number.ts";
import { tag, type SampleDetail } from "./sample-details.ts";
import type { Workspace, Sample } from "./types";
import type { Snapshot } from "./ncf-data";

export const scopeFields: FieldLabel[] = [
  ["reportTitle", "Report title", "报告标题"],
  ["experiment", "Experiment name", "实验名称"],
  ["sampleCount", "Sample count", "样本数"],
  ["signatureStamp", "Signature information", "签名信息"],
];
export const originalFields: FieldLabel[] = [
  ["file", "File name", "文件名"],
  ["notes", "Source notes", "原始备注"],
  ["specimenNo", "Specimen No.", "标本编号"],
  ["specimen", "Specimen name", "标本名称"],
  ["specimenInfo", "Specimen information", "标本信息"],
  ["operator", "Operator", "操作员"],
  ["runTime", "Run time", "采集时间"],
  ["cytometer", "Cytometer", "流式细胞仪"],
  ["acquisitionSoftware", "Acquisition software", "采集软件"],
  ["template", "Experiment template", "实验模板"],
  ["plateId", "Source plate ID", "原始孔板编号"],
  ["plateBarcode", "Plate barcode", "孔板条码"],
  ["plateDescription", "Plate description", "孔板描述"],
  ["sourceWell", "Source well", "原始孔位"],
];
const originalTokens = [...originalFields.map(([id]) => "{" + id + "}"), "{templateInfo}", "{plateInfo}"];
export const needsOriginal = (value: string) => originalTokens.some((token) => value.includes(token));

export type TextFields = Record<string, string | undefined>;

// Read the bounded source summary only. User fields, file fields, and
// internal tree IDs are separate even if their display names coincide.
export function sourceFields(w: Workspace, s: Sample, d: SampleDetail, snapshot?: Snapshot): TextFields {
  if (s.id !== d.sample_id || !w.samples.includes(s)) throw Error("invalid-scope");
  const read = (key: string) => tag(d, key)?.trim() || undefined;
  const unique = (...names: string[]) => {
    const matches = new Set(names.map(read).filter(Boolean));
    return matches.size === 1 ? [...matches][0] : undefined;
  };
  // A manually assigned plate or an analysis keyword must not silently
  // replace an instrument barcode, description, or original well.
  const plateField = (...aliases: string[]) => {
    const values = new Set(Object.entries(d.keywords ?? {})
      .filter(([key]) => aliases.includes(key.toUpperCase()))
      .map(([,value]) => value.trim()).filter(Boolean));
    return values.size === 1 ? [...values][0] : undefined;
  };
  const specimens = w.explicit_experiment_hierarchy
    ? w.experiment_hierarchy?.nodes.filter((n) => n.kind === "specimen" && n.sample_ids.includes(s.id))
    : undefined;
  const specimen = specimens?.length === 1 ? specimens[0].name : undefined;
  // A hosted NCF is bound by SD as well as the event count and well.
  const tubes = snapshot && w.active_id === s.id && w.samples.length === 1
    ? snapshot.samples.filter((a) => (!snapshot.library || snapshot.library.sd === a.id)
      && !!a.well && a.well === s.location?.well && s.events === a.events)
    : [];
  const tube = tubes.length === 1 ? tubes[0] : undefined;
  return {
    file: tube ? snapshot?.name : read("$FIL"),
    notes: d.notes || read("$COM"),
    specimenNo: unique("SPECIMEN_NO", "SPECIMEN NO", "SPECIMEN NO.", "SPECIMEN_NUMBER", "SPECIMEN NUMBER"),
    specimen: specimen || unique("SPECIMEN_NAME", "SPECIMEN NAME"),
    specimenInfo: unique("SPECIMEN_INFO", "SPECIMEN INFO", "SPECIMEN INFORMATION", "SPECIMEN_INFORMATION"),
    operator: read("$OP"),
    runTime: tube?.time || [read("$DATE"), read("$BTIM")].filter(Boolean).join(" "),
    cytometer: read("$CYT"),
    acquisitionSoftware: tube?.version ? "NovoExpress " + tube.version : unique("$ACQSOFT", "ACQSOFT"),
    plateId: plateField("$PLATEID", "PLATEID", "PLATE_ID", "PLATE ID"),
    plateBarcode: plateField("$PLATEBARCODE", "PLATEBARCODE", "PLATE_BARCODE", "PLATE BARCODE"),
    plateDescription: plateField("PLATE_DESCRIPTION", "PLATE DESCRIPTION", "PLATEDESCRIPTION"),
    sourceWell: tube?.well || plateField("$WELLID", "WELLID", "WELL_ID", "WELL ID"),
    template: plateField("EXPERIMENT_TEMPLATE", "EXPERIMENT TEMPLATE", "EXPERIMENT_TEMPLATE_NAME", "EXPERIMENT TEMPLATE NAME"),
  };
}

// Project plate labels are derived for presentation. Keep the location
// stable for NCF acquisition matching and report plot identities.
export function reportPlate(sample: Sample): string | undefined {
  const plate = sample.project_plate;
  if (!sample.location || !plate) return sample.location?.plate;
  const name = plate.name.trim();
  return name ? plate.id + " · " + name : String(plate.id);
}

export function resolveText(
  text: string, sample: Sample, page: number, total: number, original: TextFields = {}, zh = false,
) {
  const plate = reportPlate(sample);
  const values: TextFields = {
    ...original,
    ...annotationCells(sample),
    signatureInfo: original.signatureInfo || (zh ? "项目快照 · 无签名" : "Project snapshot · Unsigned"),
    signatureStamp: original.signatureStamp || (zh ? "无签名" : "Unsigned"),
    sample: sample.name,
    sampleId: sample.id,
    source: sample.sourceName || sample.name,
    plate,
    well: sample.location?.well,
    software: "CytoGlint",
    events: formatNumber(sample.events, 0),
    location: [plate, sample.location?.well].filter(Boolean).join(" · "),
    page: String(page + 1),
    pages: String(total),
  };
  if (text.includes("{templateInfo}"))
    values.templateInfo = (zh ? "实验模板" : "Experiment template") + " · " + (original.template || "—");
  if (text.includes("{plateInfo}")) {
    const origin = [original.plateId, original.sourceWell].filter(Boolean).join(" / ");
    const assignment = [plate, sample.location?.well].filter(Boolean).join(" / ");
    values.plateInfo = [
      (zh ? "原始孔板 / 孔位" : "Source plate / well") + " · " +
        [original.plateId || "—", original.sourceWell || "—"].join(" / "),
      assignment && assignment !== origin && (zh ? "项目位置" : "Project position") + " · " + assignment,
      (zh ? "条码" : "Barcode") + " · " + (original.plateBarcode || "—"),
      (zh ? "描述" : "Description") + " · " + (original.plateDescription || "—"),
    ].filter(Boolean).join("      ");
  }
  // Single pass, so text in user values never becomes a second token.
  // Bound expansion of repeated notes in an imported report.
  let remaining = 16_384;
  return text.replace(/\{([^{}]+)\}/g, (token, key: string) => {
    if (!Object.hasOwn(values, key) && !annotationColumn(key)
      && !originalTokens.includes(token)) return token;
    if (!remaining) return "";
    const value = values[key] || "—";
    const part = value.length > remaining ? value.slice(0, remaining) + "…" : value;
    remaining = Math.max(0, remaining - value.length);
    return part;
  });
}
