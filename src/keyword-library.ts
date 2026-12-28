import { checkKey, maxKeys, maxValue } from "./sample-annotations.ts";
import type { LocalNotes, Subject } from "./sample-details";

export const libraryKey = "flowforge.keyword-library.v1";
export type Definition = { name: string; description: string };
export type SourceField = { name: string; values: Map<string, string | null> };
export type Addition = { name: string; source?: SourceField };

export class KeywordError extends Error {
  constructor(
    issue: "name" | "duplicate" | "full" | "value" | "scope" | "ambiguous" | "storage" | "changed",
    field = "",
  ) {
    super(issue);
    this.field = field;
  }
  readonly field: string;
}

export function define(name: string, description: string, prefix = ""): Definition {
  const clean = name.trim();
  const key = prefix + clean;
  if (!clean || /^[@#](?:$|[$@#])/.test(key) || !["", "@", "#"].includes(prefix) || checkKey(key, []) !== key)
    throw new KeywordError("name", key);
  if (description.length > maxValue || description.includes("\0")) throw new KeywordError("value", key);
  return { name: key, description: description.trim() };
}

// Only explicit definitions are persisted. Never serialize sample values, working
// notes or arbitrary properties passed by a caller.
function definitions(items: Definition[]): Definition[] {
  const seen = new Set<string>();
  return items.map(({ name, description }) => {
    const item = define(name, description);
    const id = item.name.toUpperCase();
    if (seen.has(id)) throw new KeywordError("duplicate", item.name);
    seen.add(id);
    return item;
  });
}

export function encodeLibrary(items: Definition[]): string {
  return JSON.stringify(definitions(items));
}

export function decodeLibrary(raw: string | null): Definition[] {
  if (raw === null) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return definitions(parsed);
  } catch {
    /* Keep malformed local data untouched. */
  }
  throw new KeywordError("storage");
}

// FCS keyword names compare case-insensitively. If a single sample has two
// spellings, mark the value ambiguous instead of taking the first one.
export function sourceFields(subjects: Subject[]): SourceField[] {
  const fields = new Map<string, SourceField>();
  for (const { sample, record } of subjects) {
    for (const [name, value] of Object.entries(record.keywords)) {
      const id = name.toUpperCase();
      let field = fields.get(id);
      if (!field) {
        field = { name, values: new Map() };
        fields.set(id, field);
      }
      field.values.set(sample.id, field.values.has(sample.id) ? null : value);
    }
  }
  return [...fields.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function defaultAlias(name: string) {
  return name.startsWith("$") ? "FCS_" + name.slice(1) : name;
}

// Reading a source field creates an editable working copy. Reserve all the
// literal source names before numbering a collision, including fields on other
// pages. Never rename a user's explicit alias or mutate a source value.
export function readAliases(
  fields: SourceField[],
  draft: Map<string, LocalNotes>,
  subjects: Subject[],
) {
  const names = new Set<string>();
  for (const { sample } of subjects) {
    const row = draft.get(sample.id);
    for (const key of [...Object.keys(row?.keywords ?? {}), ...Object.keys(row?.statistics ?? {})])
      names.add(key.toUpperCase());
  }
  const reserved = new Set(fields.map(f => defaultAlias(f.name).trim().toUpperCase()));
  const result = new Map<string, string>();
  // A literal user field "FCS_OP" keeps priority over the $OP working copy.
  const ordered = [...fields].sort((a,b) => Number(a.name.startsWith("$")) - Number(b.name.startsWith("$")));
  for (const field of ordered) {
    const base = defaultAlias(field.name).trim();
    let alias = base;
    if (names.has(base.toUpperCase()) && checkKey(base, [])) {
      for (let n = 1; ; n++) {
        const candidate = base + "(" + n + ")";
        if (candidate.length > 80) break; // require an explicit shorter name
        if (!names.has(candidate.toUpperCase()) && !reserved.has(candidate.toUpperCase())) {
          alias = candidate;
          break;
        }
      }
    }
    names.add(alias.toUpperCase());
    result.set(field.name, alias);
  }
  return result;
}

export function addKeywords(
  draft: Map<string, LocalNotes>,
  subjects: Subject[],
  additions: Addition[],
): Map<string, LocalNotes> {
  const seen = new Set<string>();
  const fields = additions.map(({ name, source }) => {
    const key = define(name, "").name;
    if (seen.has(key.toUpperCase())) throw new KeywordError("duplicate", key);
    seen.add(key.toUpperCase());
    return { name: key, source };
  });
  if (
    !subjects.length ||
    !fields.length ||
    new Set(subjects.map((s) => s.sample.id)).size !== subjects.length
  )
    throw new KeywordError("scope");
  const next = new Map(draft);
  for (const { sample, record } of subjects) {
    const row = draft.get(sample.id);
    if (sample.id !== record.sample_id || !row) throw new KeywordError("scope");
    const keywords = { ...row.keywords };
    const existing = new Set(
      [...Object.keys(keywords), ...Object.keys(row.statistics ?? {})].map((k) => k.toUpperCase()),
    );
    for (const { name, source } of fields) {
      if (existing.has(name.toUpperCase())) throw new KeywordError("duplicate", name);
      const value = source?.values.get(sample.id);
      if (value === null) throw new KeywordError("ambiguous", source!.name);
      if (value !== undefined && (value.length > maxValue || value.includes("\0")))
        throw new KeywordError("value", name);
      keywords[name] = value ?? "";
    }
    if (Object.keys(keywords).length + Object.keys(row.statistics ?? {}).length > maxKeys)
      throw new KeywordError("full");
    next.set(sample.id, { ...row, keywords });
  }
  return next;
}
