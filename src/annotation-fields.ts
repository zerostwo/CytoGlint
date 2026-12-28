import { formatNumber } from "./display-number.ts";
import type { Sample } from "./types";

export type FieldLabel = readonly [string, string, string];
type Owner = Pick<Sample, "annotations" | "statistical_keywords" | "projectSpecimenNo">;
export const projectNumberField = ["projectSpecimenNo", "Project specimen No.", "项目标本号"] as const;

// Escape only delimiters so that field tokens stay legible even in Chinese.
// These identifiers carry the field name, never the user's value.
const keywordId = (key: string, prefix = "keyword:") =>
  prefix + key.replaceAll("%", "%25").replaceAll("{", "%7B").replaceAll("}", "%7D");
export function annotationFields(samples: Owner[]): FieldLabel[] {
  const keys = new Set<string>();
  for (const sample of samples)
    for (const key of Object.keys(sample.annotations?.keywords ?? {})) keys.add(key);
  const stats = new Set(samples.flatMap((s) => Object.keys(s.annotations?.statistics ?? {})));
  return [
    ["workingNote", "Working note", "工作备注"],
    ...(samples.some(s => s.projectSpecimenNo) ? [projectNumberField] : []),
    ...Array.from(keys)
      .sort()
      .map((key) => [keywordId(key), "Keyword · " + key, "关键字 · " + key] as const),
    ...Array.from(stats)
      .sort()
      .map((key) => [keywordId(key, "statistic:"), "Statistic · " + key, "统计 · " + key] as const),
  ];
}
export function annotationCells(sample: Owner): Record<string, string> {
  const cells: Record<string, string> = {};
  if (sample.projectSpecimenNo) cells.projectSpecimenNo = sample.projectSpecimenNo;
  const a = sample.annotations;
  if (!a) return cells;
  if (a.note) cells.workingNote = a.note;
  for (const [key, value] of Object.entries(a.keywords)) cells[keywordId(key)] = value;
  for (const key of Object.keys(a.statistics ?? {})) {
    const value = sample.statistical_keywords?.[key];
    if (value?.trim() && Number.isFinite(Number(value)))
      cells[keywordId(key, "statistic:")] = formatNumber(Number(value), 4);
  }
  return cells;
}
export const annotationColumn = (id: string) =>
  id === "workingNote" || id === "projectSpecimenNo" || id.startsWith("keyword:") || id.startsWith("statistic:");
