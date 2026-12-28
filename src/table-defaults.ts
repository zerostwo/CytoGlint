import { projectNumberField } from "./annotation-fields.ts";
import { validAliases, type Alias } from "./batch-extras.ts";
import { batchMetadataFields } from "./batch-metadata.ts";
import type { Column } from "./batch-data";

// Bind only fixed information columns. Never store sample values, project
// keywords, formulas or per-experiment names in browser-wide preferences.
//             key             EN                      ZH          usual  preset
export const infoColumns = [
  ["sample",     "Sample",            "样本",             true,  true],
  ["id",         "Sample ID",         "样本 ID",          false, false],
  [...projectNumberField, true, true],
  ["specimen",   "Specimen",          "标本",             true,  true],
  ["specimenId", "Specimen ID",       "标本 ID",          false, false],
  ["workingNote","Working note",      "工作备注",          false, false],
  ["plate",      "Plate",             "孔板",             true,  true],
  ["well",       "Well",              "孔位",             true,  true],
  ["gate",       "Gate",              "门",               true,  true],
  ["gateId",     "Gate ID",           "门 ID",            false, false],
  ["group",      "Group (NCF)",       "组（NCF）",         true,  false],
  ["sd",         "SD (NCF)",          "SD（NCF）",        true,  false],
  ...batchMetadataFields.map(([id, en, cn]) => {
    const usual = id === "specimenNo" || id === "time";
    return [id, en, cn, usual, usual] as const;
  }),
] as const;

type Key = (typeof infoColumns)[number][0];
export type TableDefaults = Partial<Record<Key, { name?: string; visible?: boolean }>>;
export const commonColumns = (value: TableDefaults) => Object.fromEntries(
  infoColumns.map(([key,,,, visible]) => [key, { ...value[key], visible }]),
) as TableDefaults;
const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const keys = new Set<string>(infoColumns.map(([key]) => key));

// A malformed stored object (including unknown column IDs) is not a partial
// preference. Reject it entirely rather than silently hiding valid columns.
export function cleanTableDefaults(raw: unknown): TableDefaults | undefined {
  if (!record(raw) || Object.keys(raw).some(key => !keys.has(key))) return;
  const result: TableDefaults = {};
  const aliases: Alias[] = [];
  for (const [id] of infoColumns) {
    if (!Object.hasOwn(raw, id)) continue;
    const field = raw[id];
    if (!record(field) || Object.keys(field).some(k => k !== "name" && k !== "visible")) return;
    if (field.visible !== undefined && typeof field.visible !== "boolean") return;
    if (field.name !== undefined && typeof field.name !== "string") return;
    if (field.name && /[\p{C}\p{Zl}\p{Zp}]/u.test(field.name)) return;
    const name = field.name?.trim().normalize("NFC");
    if (name && /^[=+\-@]/.test(name.normalize("NFKC"))) return;
    if (name) aliases.push({id, name});
    if (name || field.visible !== undefined)
      result[id] = { ...(name ? { name } : {}), ...(field.visible !== undefined ? { visible: field.visible } : {}) };
  }
  for (const i of [1, 2] as const) {
    const cols = infoColumns.map(([id, en, zh]) => ({id, name:(i === 1 ? en : zh).replace(/\s*[(（]NCF[)）]$/, "")}));
    if (!validAliases(aliases, cols)) return;
  }
  return result;
}

export function preferenceKey(id: string, saved: boolean) {
  if (id === "specimenTime") return "time";
  return !saved && id === "group" ? "specimen" : saved && id === "id" ? "sd" : id;
}

export function tableDefaults(columns: Column[], saved: boolean, defaults?: TableDefaults) {
  const aliases: Alias[] = [];
  const visible: string[] = [];
  for (const c of columns) {
    // The immutable NCF table historically shares internal IDs with two
    // different live fields. Do not apply a specimen alias to a source group.
    const key = preferenceKey(c.id, saved);
    const pref = keys.has(key) ? defaults?.[key as Key] : undefined;
    if (pref?.visible ?? !c.hidden) visible.push(c.id);
    if (pref?.name && pref.name !== c.name) aliases.push({ id:c.id, name:pref.name });
  }
  // A translated metric or project-specific field can also occupy a name.
  const valid: boolean = validAliases(aliases, columns);
  if (!valid)
    return { aliases: aliases.filter(alias => validAliases([alias], columns)), visible };
  return { aliases, visible };
}
