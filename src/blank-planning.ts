import type { Sample, Workspace } from "./types";
import { checkKey, maxKeys, maxValue } from "./sample-annotations.ts";
import { maxRows, type BlankRow } from "./plate-plans.ts";
import { maxTemplateBytes, parseTemplate, selectedTemplate, type AnalysisTemplate } from "./template-file.ts";
import { canDuplicateSample } from "./blank-sample.ts";
import type { ExportFields } from "./event-export";

// Additional field names read as original metadata by the table/report UI.
// The FCS writer already prefixes standard fields, but not these aliases.
const acquisitionAliases = new Set([
  "SPECIMEN_ID", "SPECIMEN ID", "SPECIMENID",
  "GROUP_NAME", "GROUP NAME", "GROUPNAME",
  "GROUP_ID", "GROUP ID", "GROUPID",
  "PLATE_BARCODE", "PLATE BARCODE", "PLATEBARCODE",
  "PLATE_DESCRIPTION", "PLATE DESCRIPTION", "PLATEDESCRIPTION",
]);
const sourceAlias = (key: string) => acquisitionAliases.has(key.trim().toUpperCase());

// FCS export accepts each optional keyword set as a whole. Do not suppress
// originals or unchanged working mirrors returned by a planned FCS import.
export function sourceKeywordConflicts(samples: readonly Sample[], fields: readonly ExportFields[]) {
  const originals = new Map(fields.map(f => [f.id, f.keywords]));
  let working: string | undefined, statistic: string | undefined;
  for (const s of samples) {
    const original = originals.get(s.id);
    const changed = (key: string, value?: string) =>
      sourceAlias(key) && !(original && Object.hasOwn(original, key) && original[key] === value);
    working ??= Object.entries(s.annotations?.keywords ?? {})
      .find(([key, value]) => value.trim() && changed(key, value))?.[0];
    statistic ??= Object.keys(s.annotations?.statistics ?? {})
      .find(key => changed(key, s.statistical_keywords?.[key]));
  }
  return { working, statistic };
}

// Match the metadata names reserved by event_export::reserved. Editing
// these as working fields could misrepresent original acquisition settings.
const reserved = new Set([
  "PAR",
  "TOT",
  "MODE",
  "DATATYPE",
  "BYTEORD",
  "BEGINANALYSIS",
  "ENDANALYSIS",
  "BEGINSTEXT",
  "ENDSTEXT",
  "NEXTDATA",
  "UNICODE",
  "COMP",
  "TIMESTEP",
  "CRC",
  "DATE",
  "BTIM",
  "ETIM",
  "FILE",
  "FIL",
  "FILENAME",
  "COM",
  "CYT",
  "CYTSN",
  "EXP",
  "INST",
  "OP",
  "PROJ",
  "SMNO",
  "SRC",
  "SYS",
  "TR",
  "VOL",
  "GUID",
  "ABRT",
  "LOST",
  "CELLS",
  "CSMODE",
  "CSVBITS",
  "GATE",
  "GATING",
  "LAST_MODIFIED",
  "LAST_MODIFIER",
  "PLATE",
  "PLATE ID",
  "PLATE_ID",
  "WELL",
  "WELL ID",
  "WELL_ID",
  "@BASELINEOFFSET",
  "OPTICAL_CONFIGURATION",
  "ABSOLUTE_COUNT_MODE",
  "SPECIMEN_NO",
  "SPECIMEN NO",
  "SPECIMEN NO.",
  "SPECIMEN_NUMBER",
  "SPECIMEN NUMBER",
  "SPECIMEN_NAME",
  "SPECIMEN NAME",
  "SPECIMEN_INFO",
  "SPECIMEN INFO",
  "SPECIMEN INFORMATION",
  "SPECIMEN_INFORMATION",
  "ACQSOFT",
  "EXPERIMENT_TEMPLATE",
  "EXPERIMENT TEMPLATE",
  "EXPERIMENT_TEMPLATE_NAME",
  "EXPERIMENT TEMPLATE NAME",
  "PLATEID",
  "PLATENAME",
  "WELLID",
  "ORIGINALITY",
  "SAMPLE_NOTES",
  "SAMPLE NOTES",
  "NOTES",
]);
export function reservedField(key: string) {
  const k = key.trim().toUpperCase();
  return (
    reserved.has(k) || acquisitionAliases.has(k) ||
    /^(?:[$#]|NC|DFC|FLOWFORGE|SPILL|SPECTRALMATRIX|COMPENSATIONMATRIX|UNMIXINGMATRIX|[PGR]\d)|BEGINDATA|ENDDATA|CHECKSUM/.test(
      k,
    )
  );
}

type Target = Pick<BlankRow, "specimen_id" | "specimen_name" | "parent_id">;
export function keywordMap(pairs: string[][]) {
  if (pairs.length > maxKeys) return;
  const keys: string[] = [];
  for (const [raw, value] of pairs) {
    const key = checkKey(raw, keys);
    if (!key || typeof value !== "string" || value.length > maxValue || value.includes("\0")) return;
    keys.push(key);
  }
  return Object.fromEntries(keys.map((key, i) => [key, pairs[i][1]])) as Record<string, string>;
}

const key = (s: string) => s.trim().normalize("NFC").toUpperCase();

function usedNames(w: Workspace, rows: BlankRow[], target: Target) {
  const top = w.experiment_hierarchy?.nodes.find((n) => n.id === target.specimen_id);
  const ids = new Set(top?.sample_ids);
  const known = new Set<string>();
  for (const s of w.samples) if (ids.has(s.id)) known.add(key(s.display_name ?? s.name));
  for (const r of rows) {
    if (
      target.specimen_id
        ? r.specimen_id === target.specimen_id
        : r.specimen_name === target.specimen_name && r.parent_id === target.parent_id
    )
      known.add(key(r.name));
  }
  return known;
}

// Preserve room for an increment even for very long, non-ASCII names.
export function proposedNames(
  w: Workspace,
  rows: BlankRow[],
  target: Target,
  prefix: string,
  count: number,
) {
  const known = usedNames(w, rows, target);
  const base = Array.from(prefix.trim()).slice(0, 110).join("");
  let n = 1;
  return Array.from({ length: count }, () => {
    while (known.has(key(base + " " + n))) n++;
    return base + " " + n++;
  });
}

// Duplicate in selection order, then repeat that same order for every copy.
// Check collisions after Unicode normalization and after shortening the name.
export function duplicateNames(
  w: Workspace, rows: BlankRow[], target: Target, sourceNames: string[], copies = 1,
) {
  if (!Number.isSafeInteger(copies) || copies < 1 || sourceNames.length * copies > maxRows)
    throw Error("Invalid replicate count");
  const known = usedNames(w, rows, target);
  const next = new Map<string, number>();
  const bases = sourceNames.map(name => Array.from(name.trim()).slice(0, 118));
  const result: string[] = [];
  for (let i = 0; i < copies; i++) {
    for (const base of bases) {
      const bucket = key(base.join(""));
      let n = next.get(bucket) ?? 1;
      let value: string;
      do {
        const suffix = " " + n++;
        value = base.slice(0, 120 - suffix.length).join("").trimEnd() + suffix;
      } while (known.has(key(value)));
      next.set(bucket, n);
      known.add(key(value));
      result.push(value);
    }
  }
  return result;
}

// Only ordinary editable fields can follow a template. Report bindings and
// cached statistic values refer to the original sample and are never copied.
export function duplicateKeywords(sample: Sample) {
  const statistics = new Set([
    ...Object.keys(sample.annotations?.statistics ?? {}),
    ...Object.keys(sample.statistical_keywords ?? {}),
  ].map(key));
  const entries = Object.entries(sample.annotations?.keywords ?? {});
  const allowed: string[] = [];
  const safe = entries.filter(([name, value]) => {
    if (reservedField(name) || statistics.has(key(name)) || checkKey(name, allowed) !== name ||
        allowed.length >= maxKeys || typeof value !== "string" || value.length > maxValue || value.includes("\0"))
      return false;
    allowed.push(name);
    return true;
  });
  return { keywords: Object.fromEntries(safe), excluded: entries.length - safe.length };
}

export type DuplicateSource = {
  name: string;
  origin: string;
  template?: AnalysisTemplate;
  keywords: Record<string, string>;
  excluded: number;
};

// Resolve the entire selection before exporting individual templates. Keep no
// source IDs or event-dependent settings in the resulting reservations.
export async function readDuplicateSources(
  workspace: Workspace,
  ids: string[],
  read: (id: string) => Promise<AnalysisTemplate>,
  cancelled: () => boolean = () => false,
  plateLabels?: ReadonlyMap<string,string>,
) {
  const byId = new Map(workspace.samples.map(s => [s.id, s]));
  const sources = ids.map(id => byId.get(id));
  if (byId.size !== workspace.samples.length || !ids.length || ids.length > maxRows || new Set(ids).size !== ids.length ||
      sources.some(s => !s || !canDuplicateSample(s, workspace)))
    throw Error("Templates require ordinary plots without live controls");
  const snapshots: DuplicateSource[] = [];
  const encoder = new TextEncoder();
  let bytes = 0;
  for (const sample of sources) {
    if (!sample || cancelled()) return [];
    const fields = duplicateKeywords(sample);
    const owner = workspace.experiment_hierarchy?.nodes.find(
      n => n.kind === "specimen" && n.sample_ids.includes(sample.id),
    );
    const name = sample.display_name ?? sample.name;
    const origin = [owner?.name, sample.location && (plateLabels?.get(sample.location.plate) ?? sample.location.plate), sample.location?.well, sample.id].filter(Boolean).join(" · ");
    let template: AnalysisTemplate | undefined;
    if (sample.plots.length) {
      const text = JSON.stringify(await read(sample.id));
      if (cancelled()) return [];
      bytes += encoder.encode(text).length;
      if (bytes > maxTemplateBytes) throw Error("Analysis settings exceed 1 MiB. Reduce the number of saved views or fits.");
      template = parseTemplate(text);
      if (!template.labels || template.version === 3 || template.plots.length !== sample.plots.length ||
          template.gates.length !== sample.gates.length)
        throw Error("Invalid analysis template");
    }
    snapshots.push({ name, origin, ...fields, ...(template ? { template } : {}) });
  }
  return snapshots;
}

// Replicas share their immutable analysis definition for archive deduplication.
// Each has independent editable keyword values and a new, stable reservation ID.
export function duplicateRows(
  sources: DuplicateSource[],
  dest: Target,
  names: string[],
  id: string,
  includeKeywords: boolean,
  // Notes stay local to their tube unless the user explicitly requests a copy.
  // Keep them out of clipboard and analysis template snapshots.
  sourceNotes?: readonly string[],
): BlankRow[] {
  if (sourceNotes && sourceNotes.length !== sources.length) throw Error("Invalid note count");
  if (!id || !sources.length || !names.length || names.length % sources.length || names.length > maxRows)
    throw Error("Invalid replicate count");
  return names.map((name, i) => {
    const source = sources[i % sources.length];
    const note = sourceNotes?.[i % sources.length];
    return {
      id: id + "-" + i,
      name: name.trim(),
      ...(dest.specimen_id ? { specimen_id: dest.specimen_id } :
        { specimen_name: dest.specimen_name, ...(dest.parent_id ? { parent_id: dest.parent_id } : {}) }),
      unplaced: true as const,
      ...(source.template ? { template: source.template } : {}),
      ...(note ? { note } : {}),
      ...(includeKeywords && Object.keys(source.keywords).length ? { keywords: { ...source.keywords } } : {}),
    };
  });
}

// File-level keyword fields become editable sample annotations. A template
// sent to the event engine carries only the analysis and optional gains.
export function fileSample(t: AnalysisTemplate, withKeys: boolean) {
  if (!t.labels) throw Error("Missing template labels");
  const template = selectedTemplate(t, []);
  if (!withKeys || t.version !== 3) return { template };
  // Preserve old templates and user values. Avoid collisions with explicit
  // USER_ names even when they occur later in the file or differ in case.
  const used = new Set(Object.keys(t.keywords).map(k => k.toUpperCase()));
  const keywords = Object.fromEntries(Object.entries(t.keywords).map(([key, value]): [string, string] => {
    if (!sourceAlias(key)) return [key, value];
    const base = "USER_" + key;
    let name = base;
    for (let n = 1; used.has(name.toUpperCase()); n++) name = base + "(" + n + ")";
    used.add(name.toUpperCase());
    return [name, value];
  }));
  return { template, keywords };
}

export function splitRows(rows: BlankRow[]) {
  return {
    plate: rows.filter((r) => !r.unplaced),
    tree: rows.filter((r) => r.unplaced === true),
  };
}

export function replaceRows(rows: BlankRow[], original: string | undefined, next: BlankRow[]) {
  if (!original) return [...rows, ...next];
  if (!rows.some((r) => r.id === original)) throw Error("Unknown blank sample");
  return rows.flatMap((r) => (r.id === original ? next : [r]));
}
