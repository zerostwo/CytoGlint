import type { Workspace } from "./types";
import { validPlannedMatrix, type PlannedMatrix } from "./planned-matrix.ts";
import type { PlateSource } from "./plate-preview";
import { validPlate, type Direction, type PlateLabel } from "./plate-view.ts";
import { parseTemplate, type AnalysisTemplate } from "./template-file.ts";

import { checkKey, maxKeys, maxNote, maxValue } from "./sample-annotations.ts";

// Analysis is frozen as a template. The optional source ID only proposes a
// later matrix/report review and must never apply either by itself.
export type NextSettings = { source: string; matrix: boolean; report: boolean; skipGroup: boolean };
type PlanRecord = {
  follow?: NextSettings;
  plannedMatrix?: PlannedMatrix;
  id: string;
  parent_id?: string;
  keywords?: Record<string, string>;
  note?: string;
  name: string;
  specimen_id?: string;
  specimen_name?: string;
  template?: AnalysisTemplate;
};
export type PlannedWell = PlanRecord & { location: { plate: string; well: string }; unplaced?: never };
export type UnplacedSample = PlanRecord & { unplaced: true; location?: never };
export type BlankRow = PlannedWell | UnplacedSample;
export type PlanAction = {
  kind: "new" | "names" | "paste" | "list" | "import" | "duplicate" | "replicate";
  batch?: boolean;
  withActive?: boolean;
  copies?: import("./plate-replication").PlateCopies;
  plate: string;
  wells: string[];
  direction: Direction;
  sources?: PlateSource[];
};
export type PlatePlans = {
  removeSelection?: (request: import("./plate-removal").PlateRemovalRequest) => void;
  undoRemoval?: () => void;
  identities?: {
    records: import("./plate-identity").PlateInfo[];
    save: (records: import("./plate-identity").PlateInfo[]) => void;
    create?: (records: import("./plate-identity").PlateInfo[], rows: PlannedWell[]) => void;
  };
  rows: PlannedWell[];
  controlChannels?:Map<string,string[]>;
  pendingId?: string;
  selectPending?: (id: string) => void;
  other?: UnplacedSample[];
  replace: (rows: PlannedWell[], filled?: PlannedWell[], next?: Workspace) => void;
  validate?: (rows: PlannedWell[]) => void;
};
const normalize = (name: string) => name.trim().normalize("NFC").toUpperCase();
const slot = (r: PlannedWell["location"]) => JSON.stringify([r.plate, r.well]);
const plain = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const text = (value: unknown, max: number): value is string =>
  typeof value === "string" &&
  !!value &&
  value.trim() === value &&
  [...value].length <= max &&
  !/[\x00-\x1f\x7f-\x9f]/.test(value);
function validKeywords(v: unknown) {
  if (v === undefined) return true;
  if (!plain(v) || Object.keys(v).length > maxKeys) return false;
  const keys: string[] = [];
  for (const [k, x] of Object.entries(v)) {
    if (checkKey(k, keys) !== k || typeof x !== "string" || x.length > maxValue || x.includes("\0"))
      return false;
    keys.push(k);
  }
  return true;
}
const validRow = (r: BlankRow) =>
  text(r.id, 128) &&
  text(r.name, 120) &&
  validKeywords(r.keywords) &&
  (r.plannedMatrix === undefined || (r.follow === undefined && validPlannedMatrix(r.plannedMatrix))) &&
  (r.note === undefined || (typeof r.note === "string" && r.note.length <= maxNote && !r.note.includes("\0"))) &&
  (r.follow === undefined ||
    (r.unplaced === true && plain(r.follow) &&
      Object.keys(r.follow).length === 4 &&
      text(r.follow.source,128) && typeof r.follow.matrix === "boolean" &&
      typeof r.follow.report === "boolean" && typeof r.follow.skipGroup === "boolean")) &&
  (r.parent_id === undefined || (!r.specimen_id && text(r.parent_id, 128))) &&
  (r.unplaced === true
    ? r.location === undefined
    : r.unplaced === undefined &&
      plain(r.location) &&
      text(r.location.plate, 160) &&
      validPlate(r.location.plate) &&
      typeof r.location.well === "string" &&
      /^[A-P](?:[1-9]|1\d|2[0-4])$/.test(r.location.well)) &&
  (r.specimen_id === undefined
    ? text(r.specimen_name, 32) && !/[\\/]/.test(r.specimen_name) && ![".", ".."].includes(r.specimen_name)
    : text(r.specimen_id, 128) && r.specimen_name === undefined);
const sampleKey = (r: BlankRow) =>
  JSON.stringify([
    r.specimen_id ?? null,
    r.parent_id ?? null,
    r.specimen_name ? normalize(r.specimen_name) : null,
    normalize(r.name),
  ]);
export const maxRows = 4096;

// A pending well is not an event dataset. Store only the placement, the name
// and a deduplicated analysis definition. Never archive a user's local files.
export function archivePlatePlans(rows: BlankRow[]) {
  if (!rows.length) return;
  const known = new Map<AnalysisTemplate, number>(),
    templates: AnalysisTemplate[] = [];
  const matrices: PlannedMatrix[] = [], stored = new Map<string,number>();
  const records = rows.map(({ template, plannedMatrix, ...slot }) => {
    let index: number | undefined;
    if (plannedMatrix) {
      if (!validPlannedMatrix(plannedMatrix)) throw Error("Invalid planned matrix");
      const key = JSON.stringify(plannedMatrix);
      index = stored.get(key);
      if (index === undefined) {
        index = matrices.length;
        stored.set(key,index);
        matrices.push(plannedMatrix);
      }
    }
    const rest = index === undefined ? slot : {...slot,matrixIndex:index};
    if (!template) return rest;
    if (!known.has(template)) {
      known.set(template, templates.length);
      templates.push(template);
    }
    return { ...rest, templateIndex: known.get(template) };
  });
  return { version: 1, templates, rows: records, ...(matrices.length ? { matrices } : {}) };
}
export function readPlatePlans(raw: unknown): PlannedWell[] {
  return readPlans(raw, false) as PlannedWell[];
}
export function readUnplaced(raw: unknown, existing: PlannedWell[] = []): UnplacedSample[] {
  return readPlans(raw, true, existing) as UnplacedSample[];
}
function readPlans(raw: unknown, unplaced: boolean, existing: PlannedWell[] = []): BlankRow[] {
  if (raw === undefined) return [];
  const bad = () => Error("Invalid planned wells");
  if (
    !plain(raw) ||
    raw.version !== 1 ||
    !Array.isArray(raw.rows) ||
    !raw.rows.length ||
    raw.rows.length + existing.length > maxRows ||
    !Array.isArray(raw.templates) ||
    raw.templates.length > raw.rows.length
  )
    throw bad();
  const matrices = raw.matrices === undefined ? [] : raw.matrices;
  if (!Array.isArray(matrices) || matrices.length > raw.rows.length || !matrices.every(validPlannedMatrix)) throw bad();
  const matrixRefs = new Set<number>();
  const templates = raw.templates.map((v) => {
    const t = parseTemplate(JSON.stringify(v));
    if (t.version === 3 || !t.labels) throw bad();
    return t;
  });
  const ids = new Set(existing.map((r) => r.id)),
    wells = new Set<string>(),
    names = new Set(existing.map(sampleKey)),
    used = new Set<number>();
  return raw.rows.map((r, i, records) => {
    if (
      !plain(r) ||
      (unplaced
        ? r.unplaced !== true || Object.hasOwn(r, "location")
        : Object.hasOwn(r, "unplaced") ||
          !plain(r.location) ||
          Object.keys(r.location).some((k) => k !== "well" && k !== "plate")) ||
      Object.keys(r).some(
        (k) =>
          ![
            "id",
            "name",
            "specimen_id",
            "specimen_name",
            "templateIndex",
            "matrixIndex",
            "follow",
            "parent_id",
            "location",
            "unplaced",
            "keywords",
            "note",
          ].includes(k),
      )
    )
      throw bad();
    const { templateIndex, matrixIndex, ...data } = r;
    const row = data as BlankRow;
    if (matrixIndex !== undefined) {
      if (typeof matrixIndex !== "number" || !Number.isInteger(matrixIndex) || !matrices[matrixIndex]) throw bad();
      matrixRefs.add(matrixIndex);
      row.plannedMatrix = matrices[matrixIndex];
    }
    if (i === records.length - 1 && matrixRefs.size !== matrices.length) throw bad();
    if (
      !validRow(row) ||
      ids.has(row.id) ||
      (row.location && wells.has(slot(row.location))) ||
      names.has(sampleKey(row))
    )
      throw bad();
    ids.add(row.id);
    if (row.location) wells.add(slot(row.location));
    names.add(sampleKey(row));
    if (templateIndex !== undefined) {
      if (
        typeof templateIndex !== "number" ||
        !Number.isInteger(templateIndex) ||
        !templates[templateIndex]
      )
        throw bad();
      row.template = templates[templateIndex];
      used.add(templateIndex);
    }
    if (i === records.length - 1 && used.size !== templates.length) throw bad();
    return row;
  });
}

export function planSpecimens(w: Workspace) {
  const nodes = w.experiment_hierarchy?.nodes ?? [];
  return nodes.filter((n) => n.kind === "specimen" && !n.control);
}
export function suggestedSpecimen(w: Workspace, existing: BlankRow[], prefix: string, parent?: string) {
  const names = new Set([
    ...(w.experiment_hierarchy?.nodes ?? [])
      .filter((n) => n.kind === "specimen" && (n.parent_id ?? undefined) === parent)
      .map((n) => normalize(n.name)),
    ...existing.filter((r) => r.parent_id === parent).map((r) => normalize(r.specimen_name ?? "")),
  ]);
  let candidate = prefix;
  for (let i = 2; names.has(normalize(candidate)); i++) candidate = prefix + " " + i;
  return candidate;
}
export function plannedIssue(
  workspace: Workspace,
  rows: BlankRow[],
  l: PlateLabel,
  prior: BlankRow[] = [],
  join = false,
) {
  if (!rows.length) return l("Select wells.", "请选择孔位。");
  if (prior.length + rows.length > maxRows)
    return l("Up to 4,096 pending wells.", "最多可预排 4,096 个孔。");
  const nodes = workspace.experiment_hierarchy?.nodes ?? [];
  const scope = (name: string, parent?: string | null) => JSON.stringify([parent ?? null, normalize(name)]);
  const roots = new Set(nodes.filter((n) => n.kind === "specimen").map((n) => scope(n.name, n.parent_id)));
  const parents = new Set(nodes.filter((n) => n.kind === "group" && !n.control).map((n) => n.id));
  const specimens = new Map(planSpecimens(workspace).map((n) => [n.id, n]));
  const taken = new Set(workspace.samples.flatMap((s) => (s.location ? [slot(s.location)] : [])));
  const ids = new Set(workspace.samples.map((s) => s.id));
  const names = new Set<string>();
  const samples = new Map(workspace.samples.map((s) => [s.id, s]));
  for (const node of specimens.values())
    for (const id of node.sample_ids) {
      const s = samples.get(id);
      if (s) names.add(JSON.stringify([node.id, null, null, normalize(s.display_name ?? s.name)]));
    }
  const newNames = new Map<string, string>();
  for (const r of prior) {
    if (r.specimen_name) {
      const key = scope(r.specimen_name, r.parent_id);
      if (join) newNames.set(key, r.specimen_name);
      else roots.add(key);
    }
    ids.add(r.id);
    names.add(sampleKey(r));
    if (r.location) taken.add(slot(r.location));
  }
  for (const r of rows) {
    const prefix = r.location ? r.location.well + " · " : "";
    if (!validRow(r))
      return (
        prefix +
        l(
          "Check plate, specimen (1–32) and sample (1–120) names.",
          "请核对板名、标本名（1–32 字符）和样本名（1–120 字符）。",
        )
      );
    if (r.location && taken.has(slot(r.location)))
      return prefix + l("Well already in use.", "孔位已占用。");
    if (ids.has(r.id)) return prefix + l("Sample identity already in use.", "样本标识已存在。");
    if (r.specimen_id && !specimens.has(r.specimen_id))
      return prefix + l("Specimen unavailable.", "标本不可用。");
    if (r.specimen_name) {
      if (r.parent_id && !parents.has(r.parent_id)) return prefix + l("Group unavailable.", "组不可用。");
      const key = scope(r.specimen_name, r.parent_id);
      if (roots.has(key) || (newNames.has(key) && newNames.get(key) !== r.specimen_name))
        return prefix + l("Specimen name in use.", "标本名已使用。");
      newNames.set(key, r.specimen_name);
    }
    if (names.has(sampleKey(r)))
      return prefix + l("Duplicate sample name in this specimen.", "标本内有同名样本。");
    names.add(sampleKey(r));
    ids.add(r.id);
    if (r.location) taken.add(slot(r.location));
  }
  return "";
}

// If the first import filled only part of a new specimen, bind any remaining
// placeholders to the stable ID that the engine assigned on this commit.
export function afterFilling<T extends BlankRow>(rows: T[], filled: BlankRow[], w: Workspace): T[] {
  const consumed = new Set(filled.map((r) => r.id));
  const key = (r: BlankRow) => JSON.stringify([r.parent_id ?? null, r.specimen_name]);
  const created = new Set(filled.filter((r) => r.specimen_name).map(key));
  const roots = planSpecimens(w);
  return rows
    .filter((r) => !consumed.has(r.id))
    .map((row) => {
      const { specimen_name, parent_id, ...rest } = row;
      if (specimen_name && created.has(key(row))) {
        const matches = roots.filter(
          (n) => n.name === specimen_name && (n.parent_id ?? undefined) === parent_id,
        );
        if (matches.length === 1) return { ...rest, specimen_id: matches[0].id } as T;
      }
      return row;
    });
}
export function reassignFile(map: Map<string, number>, id: string, next: number) {
  const prior = map.get(id);
  const owner = [...map].find(([, v]) => v === next)?.[0];
  const change = new Map(map);
  if (owner && owner !== id) {
    if (prior === undefined) change.delete(owner);
    else change.set(owner, prior);
  }
  if (next < 0) change.delete(id);
  else change.set(id, next);
  return change;
}

// Plate and unplaced definitions use separate template dictionaries for
// backwards compatibility. Record only the interleaving of those two lists.
export function workListOrder(rows: BlankRow[]) {
  const order = rows.map(r => r.location ? "P" : "U").join("");
  return order.includes("UP") ? order : undefined;
}
export function restoreWorkList(wells: PlannedWell[], free: UnplacedSample[], order: unknown): BlankRow[] {
  if (typeof order !== "string" || order.length !== wells.length + free.length ||
      /[^PU]/.test(order) || order.split("P").length !== wells.length + 1)
    return [...wells,...free];
  let p=0, u=0;
  return Array.from(order, c=>c==="P" ? wells[p++] : free[u++]);
}
export function mergeWorkList(before:BlankRow[], next:BlankRow[]) {
  const pending = new Map(next.map(r=>[r.id,r]));
  const kept = before.flatMap(row=>{
    const updated = pending.get(row.id);
    pending.delete(row.id);
    return updated ? [updated] : [];
  });
  return [...kept,...pending.values()];
}
