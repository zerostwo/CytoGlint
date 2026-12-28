import type { Channel, Sample, Workspace } from "./types";

export const MAX_ALIAS_LENGTH = 80;
type Values = ReadonlyMap<number, string>;
type Sheet = { readonly identity: string; readonly values: Values };
export type ChannelAliases = ReadonlyMap<string, Sheet>;
export type AliasIssue =
  "sample" | "target" | "missing" | "ambiguous" | "ineligible" | "invalid" | "conflict" | "stale";
type Cell = { sampleId: string; index: number; name: string };
export type AliasRow = Cell & { before: string; after: string; changed: boolean };
export type AliasError = Cell & { reason: AliasIssue };
export type AliasPlan = {
  readonly rows: readonly AliasRow[];
  readonly errors: readonly AliasError[];
  readonly sourceId: string;
  readonly targets: readonly string[];
  readonly edits: readonly [number, string][];
  readonly snapshot: string;
};

const empty: Values = new Map();
const key = (s: string) => s.normalize("NFKC").trim().toUpperCase();
function sameChannels(left: Channel[], right: Channel[]) {
  return (
    left.length === right.length &&
    left.every(
      ({ name, label, range }, i) =>
        name === right[i].name && label === right[i].label && range === right[i].range,
    )
  );
}
const vector = (channels: Channel[]) => channels.map((c) => [c.name, c.label ?? null, c.range ?? null]);

// Project and preview identity must never depend on mutable working labels,
// display names, plate position or the currently selected plot.
export function aliasIdentity(s: Sample): string {
  const original = s.original_channels ?? s.channels;
  const file = s.source_original_channels ?? original;
  return JSON.stringify([
    s.id,
    s.sourceName ?? s.name,
    s.events,
    vector(s.channels),
    sameChannels(original, s.channels) ? null : vector(original),
    sameChannels(file, original) ? null : vector(file),
  ]);
}

export function aliasValues(state: ChannelAliases, s: Sample): Values {
  const sheet = state.get(s.id);
  return sheet && sheet.identity === aliasIdentity(s) ? sheet.values : empty;
}

export function aliasLabel(state: ChannelAliases, s: Sample, index: number): string {
  return aliasValues(state, s).get(index) ?? s.channels[index]?.label ?? "";
}

function samples(w: Workspace) {
  const lookup = new Map<string, Sample | undefined>();
  for (const s of w.samples) lookup.set(s.id, lookup.has(s.id) ? undefined : s);
  return lookup;
}

// Match the complete acquisition name including pulse suffix. Folding detects
// ambiguity only: case, a marker label or a common prefix never creates a match.
function position(channels: Channel[], name: string): number {
  const needle = key(name);
  let match = -1;
  for (let i = 0; i < channels.length; i++) {
    const candidate = channels[i].name;
    if (key(candidate) !== needle) continue;
    if (match !== -1) return -2;
    match = i;
  }
  return channels[match]?.name === name ? match : -1;
}
function eligibility(s: Sample, i: number): AliasIssue | undefined {
  const name = s.channels[i]?.name;
  if (!Number.isInteger(i) || !name?.trim()) return "missing";
  const original = position(s.original_channels ?? s.channels, name);
  if (original === -2 || position(s.channels, name) === -2) return "ambiguous";
  if (original === -1 || s.unavailable_channels?.[i] != null) return "ineligible";
  if (
    /^(?:FSC|SSC|BSSC|VSSC|FS|SS|TIME|LIGHTLOSS|PRESSURE|WEIGHT|COUNT|CHANNELS|WIDTH|MFI|EVENT#?|EVENTWIDTH|REF-L\d*)(?:[-_\s]|$)|[-_\s](?:W|WIDTH)$/iu.test(
      name.trim(),
    )
  )
    return "ineligible";
}

export function canAlias(s: Sample, index: number) {
  return !eligibility(s, index);
}

function clean(value: string): string | undefined {
  if (typeof value !== "string" || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)) return;
  const trimmed = value.trim();
  return trimmed.length <= MAX_ALIAS_LENGTH ? trimmed : undefined;
}

// An acquired H/A pair may already have identical labels. Don't prevent
// unrelated edits or restoration to those labels. Only working overrides must
// be unique, including against every other physical parameter name.
function conflicts(s: Sample, values: Values) {
  const owners = new Map<string, number>();
  s.channels.forEach((c, i) => {
    for (const value of [c.name, values.get(i) ?? c.label]) {
      if (!value?.trim()) continue;
      const k = key(value);
      const owner = owners.get(k);
      owners.set(k, owner === undefined || owner === i ? i : -1);
    }
  });
  return [...values].filter(([i, value]) => owners.get(key(value)) !== i).map(([i]) => i);
}

function override(s: Sample, i: number, value: string) {
  const c = s.channels[i];
  return value && value !== (c.label || c.name) ? value : undefined;
}

// Empty strings restore each destination's own label. A channel omitted from
// the edit map is never overwritten, even when another sample has it.
export function planAliases(
  w: Workspace,
  state: ChannelAliases,
  sourceId: string,
  edits: Values,
  targets: readonly string[] = [],
): AliasPlan {
  const lookup = samples(w);
  const source = lookup.get(sourceId);
  const rows: AliasRow[] = [];
  const errors: AliasError[] = [];
  const seen = new Set<string>();
  const bindings: unknown[] = [];
  for (const sampleId of [sourceId, ...targets]) {
    const s = lookup.get(sampleId);
    const problem = (reason: AliasIssue, index = -1, name = "") =>
      errors.push({ sampleId, index, name, reason });
    if (seen.has(sampleId)) {
      problem("target");
      continue;
    }
    seen.add(sampleId);
    if (!s || !sampleId) {
      problem("sample");
      continue;
    }
    if (!source) continue;
    const sheet = state.get(sampleId);
    const identity = aliasIdentity(s);
    if (sheet && identity !== sheet.identity) {
      problem("stale");
      continue;
    }
    const values = new Map(sheet?.values);
    bindings.push([identity, [...values]]);
    for (const [from, input] of edits) {
      const name = source.channels[from]?.name ?? "";
      const index = s === source ? from : position(s.channels, name);
      if (index < 0) {
        problem(index === -2 ? "ambiguous" : "missing", -1, name);
        continue;
      }
      const issue = eligibility(s, index);
      if (issue) {
        problem(issue, index, name);
        continue;
      }
      const value = clean(input);
      if (value === undefined) {
        problem("invalid", index, name);
        continue;
      }
      const old = values.get(index);
      const next = override(s, index, value);
      const label = s.channels[index].label ?? "";
      rows.push({
        sampleId,
        index,
        name,
        before: old ?? label,
        after: next ?? label,
        changed: old !== next,
      });
      if (next === undefined) values.delete(index);
      else values.set(index, next);
    }
    for (const i of conflicts(s, values)) problem("conflict", i, s.channels[i].name);
  }
  // Adding another recipient to a selected specimen also invalidates its
  // earlier preview, even if the original sample objects didn't change.
  const scope = w.experiment_hierarchy?.nodes
    .filter((n) => n.sample_ids.some((id) => seen.has(id)))
    .map((n) => [n.id, n.parent_id, n.sample_ids]);
  return {
    sourceId,
    targets: [...targets],
    edits: [...edits],
    rows,
    errors,
    snapshot: JSON.stringify([bindings, scope]),
  };
}

export function applyAliases(w: Workspace, state: ChannelAliases, plan: AliasPlan): ChannelAliases {
  const edits = new Map(plan.edits);
  const check = planAliases(w, state, plan.sourceId, edits, plan.targets);
  if (plan.errors.length || check.errors.length || JSON.stringify(check) !== JSON.stringify(plan))
    throw Error("Invalid or expired channel alias preview");
  const byId = samples(w);
  const next = new Map(state);
  const changes = new Map<string, Map<number, string>>();
  for (const row of check.rows) {
    if (!row.changed) continue;
    const { sampleId, index, after } = row;
    const s = byId.get(sampleId)!;
    let values = changes.get(sampleId);
    if (!values) {
      values = new Map(state.get(sampleId)?.values);
      changes.set(sampleId, values);
    }
    if (override(s, index, after) === undefined) values.delete(index);
    else values.set(index, after);
  }
  for (const [id, values] of changes) {
    if (values.size) next.set(id, { identity: aliasIdentity(byId.get(id)!), values });
    else next.delete(id);
  }
  return changes.size ? next : state;
}

function validSheet(s: Sample, sheet: Sheet) {
  if (sheet.identity !== aliasIdentity(s) || !sheet.values.size || sheet.values.size > s.channels.length)
    return false;
  for (const [i, value] of sheet.values)
    if (!canAlias(s, i) || !value || value !== clean(value) || !override(s, i, value)) return false;
  return !conflicts(s, sheet.values).length;
}

// Reconcile when a live workspace is extended or replaced. Reuse the previous
// reference when possible so this can be called from a React state updater.
export function reconcileAliases(w: Workspace, state: ChannelAliases): ChannelAliases {
  if (!state.size) return state;
  const lookup = samples(w);
  const kept = new Map<string, Sheet>();
  for (const [id, sheet] of state) {
    const s = lookup.get(id);
    if (s && validSheet(s, sheet)) kept.set(id, sheet);
  }
  return kept.size === state.size ? state : kept;
}

// A collected tube's editable cytometer settings are its working aliases.
// No acquisition, event, serial number or detector label travels in this file.
export type CytometerTemplate = {
  format: "flowforge-cytometer-aliases";
  version: 1;
  parameters: [string, string][];
};
export const maxCytometerBytes = 1024 * 1024;

export function readCytometerTemplate(text: string): CytometerTemplate {
  if (new TextEncoder().encode(text).length > maxCytometerBytes) invalid();
  const data: unknown = JSON.parse(text);
  if (!record(data, ["format", "version", "parameters"]) ||
      data.format !== "flowforge-cytometer-aliases" || data.version !== 1 ||
      !Array.isArray(data.parameters) || !data.parameters.length || data.parameters.length > 1024) invalid();
  const names = new Set<string>();
  for (const pair of data.parameters) {
    if (!Array.isArray(pair) || pair.length !== 2) invalid();
    const [name, alias] = pair;
    if (typeof name !== "string" || !name.trim() || name.length > 512 || names.has(key(name)) ||
        /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(name) ||
        typeof alias !== "string" || clean(alias) !== alias) invalid();
    names.add(key(name));
  }
  return {format: data.format, version: data.version, parameters: data.parameters};
}

export function cytometerTemplate(s: Sample, state: ChannelAliases): CytometerTemplate {
  const sheet = state.get(s.id);
  if (sheet && !validSheet(s, sheet)) invalid();
  const parameters = s.channels.flatMap((c, i) =>
    canAlias(s, i) ? [[c.name, sheet?.values.get(i) ?? ""]] : []);
  return readCytometerTemplate(JSON.stringify({format:"flowforge-cytometer-aliases", version:1, parameters}));
}

// The first recipient anchors the existing indexed alias planner. Resolve
// every name again in every target, without interpreting marker labels.
export function planCytometer(w: Workspace, state: ChannelAliases, input: CytometerTemplate, ids: string[]) {
  const [id, ...others] = ids;
  const first = w.samples.find(s => s.id === id);
  if (!first) invalid();
  const edits = new Map<number,string>();
  const issues: AliasError[] = [];
  for (const [name,value] of readCytometerTemplate(JSON.stringify(input)).parameters) {
    const index = position(first.channels, name);
    if (index < 0) issues.push({sampleId:id, index:-1, name, reason:index === -2 ? "ambiguous" : "missing"});
    else edits.set(index, value);
  }
  const plan = planAliases(w, state, id, edits, others);
  return {...plan,errors:[...issues,...plan.errors]};
}

type AliasArchive = {
  version: 1;
  rows: { id: string; identity: string; values: [number, string][] }[];
};

export function saveAliases(w: Workspace, state: ChannelAliases): AliasArchive | undefined {
  if (!state.size) return;
  if (reconcileAliases(w, state) !== state) throw Error("Invalid or expired channel aliases");
  return {
    version: 1,
    rows: [...state].map(([id, sheet]) => ({ id, identity: sheet.identity, values: [...sheet.values] })),
  };
}

function invalid(): never {
  throw Error("Invalid saved channel aliases");
}
function record(value: unknown, keys: string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((k) => Object.hasOwn(value, k))
  );
}

// Check the whole section before publishing any rows. The enclosing project
// presentation also binds the complete workspace and enforces its byte limit.
export function restoreAliases(w: Workspace, raw: unknown): ChannelAliases {
  const result = new Map<string, Sheet>();
  if (raw === undefined) return result;
  if (
    !record(raw, ["version", "rows"]) ||
    raw.version !== 1 ||
    !Array.isArray(raw.rows) ||
    !raw.rows.length ||
    raw.rows.length > w.samples.length
  )
    invalid();
  const lookup = samples(w);
  for (const row of raw.rows) {
    if (
      !record(row, ["id", "identity", "values"]) ||
      typeof row.id !== "string" ||
      !row.id ||
      result.has(row.id) ||
      typeof row.identity !== "string"
    )
      invalid();
    const s = lookup.get(row.id);
    if (!s || !Array.isArray(row.values) || row.values.length > s.channels.length) invalid();
    const values = new Map<number, string>();
    for (const pair of row.values) {
      if (
        !Array.isArray(pair) ||
        pair.length !== 2 ||
        !Number.isInteger(pair[0]) ||
        typeof pair[1] !== "string" ||
        values.has(pair[0])
      )
        invalid();
      values.set(pair[0], pair[1]);
    }
    const sheet = { identity: row.identity, values };
    if (!validSheet(s, sheet)) invalid();
    result.set(s.id, sheet);
  }
  return result;
}
