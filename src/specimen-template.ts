import type { ExperimentNode, Workspace } from "./types";
import { descendantNodeIds, hierarchyPath } from "./experiment-hierarchy.ts";
import { pendingBranches } from "./sample-sequence.ts";
import { canDuplicateSample } from "./blank-sample.ts";
import { duplicateKeywords, fileSample, readDuplicateSources, reservedField } from "./blank-planning.ts";
import {
  maxTemplateBytes,
  parseTemplate,
  selectedTemplate,
  type AnalysisTemplate,
  type Mode,
  type TemplatePreview,
} from "./template-file.ts";
import { maxRows, type BlankRow } from "./plate-plans.ts";

export type SpecimenSlot = { name: string; template: AnalysisTemplate };
export type SpecimenClip = { name: string; source?: string; samples: SpecimenSlot[];
  // Clipboard-only binding. Portable v1 files contain analysis definitions only.
  bundle?: {stamp:string} | {error:string};
};
// The creation dialog may include pending rows with no analysis. Portable
// files and apply operations still require validated templates in every slot.
export type DraftSlot = {
  name: string; template?: AnalysisTemplate; keywords?: Record<string,string>;
  pending?: boolean; note?: string;
};
export type SpecimenDraft = {
  name: string; parent?: string | null; source?: string; samples: DraftSlot[];
};
export type SpecimenAction = {
  kind: "duplicate" | "export" | "load" | "paste" | "pasteAll" | "new";
  node?: string;
  sources?: string[];
  pendingIds?: string[];
  workInsert?: (added: BlankRow[]) => void;
  clip?: SpecimenClip;
  source?: string;
};
export type SpecimenTree = {
  session: object;
  canCopy: (id: string) => boolean;
  copy: (id: string) => Promise<SpecimenClip | undefined>;
  open: (action: SpecimenAction) => void;
};
export type SpecimenPlan = {
  rows: {
    sample_id: string;
    template: AnalysisTemplate;
    mode: Mode;
    keyword_names?: string[];
    rename_conflicts?: boolean;
  }[];
};
export type SpecimenPreview = {
  rows: (Omit<TemplatePreview, "targets"> & TemplatePreview["targets"][number])[];
};
const format = "flowforge-specimen-set";
const invalid = () => new Error("Invalid CytoGlint specimen template");
const bounded = (text: string) => {
  if (new TextEncoder().encode(text).length > maxTemplateBytes) throw Error("1.9 MB");
  return text;
};
function hasKeys(o: unknown, keys: string[]): o is Record<string, unknown> {
  return (
    !!o &&
    typeof o === "object" &&
    !Array.isArray(o) &&
    Object.keys(o).length === keys.length &&
    keys.every((k) => Object.hasOwn(o, k))
  );
}
const name = (s: unknown) => {
  if (typeof s !== "string" || !s.trim() || [...s].length > 512 || /[\x00-\x1f\x7f-\x9f]/.test(s))
    throw invalid();
  return s.trim();
};
export function parseSpecimens(text: string): SpecimenClip[] {
  const raw: unknown = JSON.parse(bounded(text).replace(/^\uFEFF/, ""));
  if (
    !hasKeys(raw, ["version", "format", "specimens"]) ||
    raw.format !== format ||
    raw.version !== 1 ||
    !Array.isArray(raw.specimens) ||
    !raw.specimens.length
  )
    throw invalid();
  let count = 0;
  return raw.specimens.map((s) => {
    if (!hasKeys(s, ["name", "samples"]) || !Array.isArray(s.samples) || !s.samples.length) throw invalid();
    return {
      name: name(s.name),
      samples: s.samples.map((slot) => {
        if (++count > 4096 || !hasKeys(slot, ["name", "template"]) || !hasKeysAtLeastFormat(slot.template))
          throw invalid();
        const template = parseTemplate(JSON.stringify(slot.template));
        if (!template.labels) throw invalid();
        return { name: name(slot.name), template };
      }),
    };
  });
}
function hasKeysAtLeastFormat(v: unknown) {
  return v && typeof v === "object" && "format" in v && v.format === "flowforge-analysis-template";
}
function filtered(template: AnalysisTemplate, include: boolean) {
  return include ? template : selectedTemplate(template, []);
}
export function serializeSpecimens(clips: SpecimenClip[], include: boolean) {
  const specimens = clips.map(({ name, samples }) => ({
    name,
    samples: samples.map(({ name, template }) => ({ name, template: filtered(template, include) })),
  }));
  const text = bounded(JSON.stringify({ format, version: 1, specimens }));
  parseSpecimens(text);
  return text;
}

export function specimenNodes(w: Workspace, node?: string, exclude?: string) {
  const h = w.experiment_hierarchy;
  if (!h) return [];
  const inside = node === undefined ? undefined : descendantNodeIds(h, node);
  return h.nodes.filter(
    (n) =>
      n.kind === "specimen" &&
      !n.control &&
      n.sample_ids.length > 0 &&
      n.id !== exclude &&
      (!inside || inside.has(n.id)),
  );
}

// Work list rows represent samples. Never silently add unchecked tubes
// or omit control rows when duplicating one or more entire specimens.
export function wholeSpecimens(w: Workspace, ids: readonly string[]) {
  const checked = new Set(ids);
  if (!ids.length || checked.size !== ids.length) return [];
  const result: string[] = [];
  for (const node of specimenNodes(w)) {
    if (!node.sample_ids.some(id => checked.has(id))) continue;
    for (const id of node.sample_ids) if (!checked.delete(id)) return [];
    result.push(node.id);
  }
  return checked.size ? [] : result;
}

export function replicateSpecimens<T extends SpecimenDraft>(clips: T[], copies: number, existing: number) {
  const count = clips.reduce((sum, item) => sum + item.samples.length, 0);
  if (!Number.isSafeInteger(copies) || copies < 1 || !count || copies * count + existing > maxRows)
    throw Error("Invalid replicate count");
  return Array.from({length: copies}, () => clips).flat();
}

// Read in tree order. A clipboard entry is a frozen analysis, never a pointer
// back to mutable source events. File export excludes the internal node ID.
export async function readSpecimens(
  w: Workspace,
  node: string | undefined,
  read: (sample: string, keys: string[]) => Promise<AnalysisTemplate>,
  sources?: readonly string[],
  duplicating = false,
) {
  const clips: SpecimenClip[] = [];
  const byId = new Map(w.samples.map((s) => [s.id, s]));
  let bytes = 0;
  const wanted = sources && new Set(sources);
  const nodes = specimenNodes(w, node).filter(n => !wanted || wanted.has(n.id));
  if (sources && (!sources.length || nodes.length !== sources.length)) throw invalid();
  for (const n of nodes) {
    const samples: SpecimenSlot[] = [];
    for (const id of n.sample_ids) {
      const s = byId.get(id);
      if (!s) throw invalid();
      const template = await read(id, Object.keys(duplicating ? duplicateKeywords(s).keywords : s.annotations?.keywords ?? {}));
      const row = { name: s.display_name ?? s.name, template };
      bytes += new TextEncoder().encode(JSON.stringify(row)).length;
      if (bytes > maxTemplateBytes) throw Error("1.9 MB");
      samples.push(row);
    }
    clips.push({ name: n.name, source: n.id, samples });
  }
  serializeSpecimens(clips, true);
  return clips;
}

// Work list filters can hide rows. Require the full membership of each
// pending specimen and reject orphaned or partial selections.
export function wholePendingSpecimens(w: Workspace, rows: BlankRow[], ids: string[]) {
  const selected = new Set(ids);
  if (!ids.length || selected.size !== ids.length) return [];
  const tree = w.experiment_hierarchy;
  const byOwner = pendingBranches(rows, tree);
  const owners: { name: string; parent: string | null; members: BlankRow[] }[] = [];
  const take = (members: BlankRow[], name: string, parent: string | null) => {
    if (members.length && members.every(row => selected.has(row.id))) {
      owners.push({name, parent, members});
      for (const row of members) selected.delete(row.id);
    }
  };
  for (const n of tree?.nodes ?? []) {
    if (n.kind === "specimen" && !n.control && !n.sample_ids.length)
      take(byOwner.existing.get(n.id) ?? [], n.name, n.parent_id ?? null);
  }
  for (const [parent, groups] of byOwner.virtual)
    for (const [name, members] of groups) if (name) take(members, name, parent);
  return selected.size ? [] : owners;
}

export function canDuplicateSpecimen(w: Workspace, rows: BlankRow[], node?: ExperimentNode) {
  if (!node || node.kind !== "specimen" || node.control) return false;
  if (!node.sample_ids.length) return rows.some(r => r.specimen_id === node.id);
  const samples = new Map(w.samples.map(s => [s.id, s]));
  return node.sample_ids.every(id => {
    const s = samples.get(id);
    return !!s && canDuplicateSample(s, w);
  });
}

export async function readSpecimenCopies(
  w: Workspace, rows: BlankRow[], action: SpecimenAction, read: (id: string) => Promise<AnalysisTemplate>,
): Promise<SpecimenDraft[]> {
  if (action.kind !== "duplicate" || w.ncf_ordinary_restoration || w.ncf_spectral_restoration ||
      [action.node, action.sources, action.pendingIds].filter(Boolean).length !== 1) throw invalid();
  const fromPending = (r: BlankRow): DraftSlot => {
    // Do not carry positions, source identities, callbacks or donor references.
    const fields = Object.entries(r.keywords ?? {}).filter(([key]) => !reservedField(key));
    return { name:r.name, pending:true,
      ...(r.note ? {note:r.note} : {}),
      ...(r.template ? {template:r.template} : {}),
      ...(fields.length ? {keywords:Object.fromEntries(fields)} : {}) };
  };
  if (action.pendingIds) {
    const owners = wholePendingSpecimens(w, rows, action.pendingIds);
    if (!owners.length) throw invalid();
    return owners.map(({name, parent, members}) => ({name, parent, samples:members.map(fromPending)}));
  }
  const ids = action.sources ?? [action.node!];
  const selected = new Set(ids);
  const nodes = w.experiment_hierarchy?.nodes.filter(n => selected.has(n.id)) ?? [];
  if (!ids.length || nodes.length !== ids.length || selected.size !== ids.length ||
      !nodes.every(n => canDuplicateSpecimen(w, rows, n))) throw invalid();
  const notes = new Map(w.samples.map(s => [s.id, s.annotations?.note]));
  const members = pendingBranches(rows, w.experiment_hierarchy).existing;
  const loaded = nodes.flatMap(n => n.sample_ids);
  const snapshots = loaded.length ? await readDuplicateSources(w, loaded, read) : [];
  let index = 0;
  return nodes.map(node => {
    const samples: DraftSlot[] = node.sample_ids.map(id => {
      const {name, template, keywords} = snapshots[index++];
      const note = notes.get(id);
      return {name, ...(template ? {template} : {}), ...(note ? {note} : {}),
        ...(Object.keys(keywords).length ? {keywords} : {})};
    });
    samples.push(...(members.get(node.id) ?? []).map(fromPending));
    return {name:node.name, parent:node.parent_id ?? null, samples};
  });
}

export const draftKeywords = (slot: DraftSlot) => slot.keywords ??
  (slot.template?.version === 3 ? slot.template.keywords : undefined);

export function specimenTargets(w: Workspace, nodes: ExperimentNode[], clip: SpecimenClip) {
  const byId = new Map(w.samples.map((s) => [s.id, s]));
  const seen = new Set<string>();
  return nodes.flatMap((n) => {
    const path = hierarchyPath(w.experiment_hierarchy!, n);
    return n.sample_ids.map((id, i) => {
      const s = byId.get(id);
      if (!s || seen.has(id) || n.control || n.id === clip.source) throw invalid();
      seen.add(id);
      return {
        id,
        path,
        name: s.display_name ?? s.name,
        index: n.sample_ids.length === clip.samples.length ? String(i) : "",
      };
    });
  });
}
export function specimenPlan(
  clip: SpecimenClip,
  targets: { id: string; index: string }[],
  mode: Mode,
  include: boolean,
  rename: boolean,
): SpecimenPlan {
  if (!targets.length || new Set(targets.map((t) => t.id)).size !== targets.length) throw invalid();
  return {
    rows: targets.map(({ id, index }) => {
      if (!/^(0|[1-9]\d*)$/.test(index) || !clip.samples[Number(index)]) throw invalid();
      const template = filtered(clip.samples[Number(index)].template, include);
      return {
        sample_id: id,
        template,
        mode,
        ...(template.version === 3
          ? { keyword_names: Object.keys(template.keywords), rename_conflicts: rename }
          : {}),
      };
    }),
  };
}

function available(raw: string, used: Set<string>, length: number, cursor: Map<string, number>) {
  const base = Array.from(raw.trim());
  for (let i = cursor.get(raw) ?? 1; ; i++) {
    const suffix = i === 1 ? "" : " " + i;
    const next =
      base
        .slice(0, length - suffix.length)
        .join("")
        .trimEnd() + suffix;
    const key = normalize(next);
    if (!used.has(key)) {
      cursor.set(raw, i + 1);
      used.add(key);
      return next;
    }
  }
}
const normalize = (name: string) => name.trim().normalize("NFC").toUpperCase();
export function specimenNames(
  w: Workspace,
  rows: BlankRow[],
  parent: string | undefined,
  clips: SpecimenDraft[],
) {
  const groups = new Map<string | undefined, {used:Set<string>; cursor:Map<string, number>}>();
  function group(key?: string) {
    if (!groups.has(key)) groups.set(key, {used:new Set(), cursor:new Map()});
    return groups.get(key)!;
  }
  for (const n of w.experiment_hierarchy?.nodes ?? []) group(n.parent_id ?? undefined).used.add(normalize(n.name));
  for (const r of rows) if (r.specimen_name) group(r.parent_id).used.add(normalize(r.specimen_name));
  return clips.map(c => {
    const {used, cursor} = group(c.parent === undefined ? parent : c.parent ?? undefined);
    return available(c.name.replace(/[\\/]/g, "-"), used, 32, cursor);
  });
}
export function specimenBlanks(
  clips: SpecimenDraft[],
  names: string[],
  parent: string | undefined,
  owner: string | undefined,
  include: boolean,
  ids: string[],
  includeNotes = false,
): BlankRow[] {
  let k = 0;
  if (!clips.length || clips.length !== names.length || (owner && clips.length !== 1)) throw invalid();
  // Replicates share an immutable analysis definition. Their pending row
  // identities and user fields are independent.
  const templates = new Map<AnalysisTemplate, ReturnType<typeof fileSample>>();
  const fields = (template: AnalysisTemplate) => {
    if (!templates.has(template)) templates.set(template, fileSample(template, include));
    const { template: analysis, keywords } = templates.get(template)!;
    return { template: analysis, ...(keywords ? {keywords: {...keywords}} : {}) };
  };
  const seen = new Set<string>();
  return clips.flatMap((clip, i) => {
    const label = names[i].trim();
    const destination = clip.parent === undefined ? parent : clip.parent ?? undefined;
    const key = JSON.stringify([destination, normalize(label)]);
    if (seen.has(key)) throw Error("Duplicate specimen name");
    seen.add(key);
    const used = new Set<string>();
    const cursor = new Map<string, number>();
    return clip.samples.map(({ name, template, note, keywords }) => ({
      id: ids[k++],
      name: available(name, used, 120, cursor),
      unplaced: true as const,
      ...(owner
        ? { specimen_id: owner }
        : { specimen_name: label, ...(destination ? { parent_id: destination } : {}) }),
      ...(template ? fields(template) : {}),
      ...(include && keywords ? {keywords:{...keywords}} : {}),
      ...(includeNotes && note ? {note} : {}),
    }));
  });
}
