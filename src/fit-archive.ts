import { checkedFit, sourceForFit, type FitInput, type FitResult, type StoredFit } from "./fit-record.ts";
import type { Workspace } from "./types";

const version = 1;
const limit = 1024;
const validString = (v: unknown, max = 256): v is string =>
  typeof v === "string" && !!v.trim() && v.length <= max;
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const integer = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
export function newFitLink() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, "0")).join(
    "",
  );
}

// Session identity is deliberately absent from the project. A downloaded
// single-well project may subsequently be opened as a regular workspace.
export type FitEntry = StoredFit & { session?: Worker; well?: string };
export function inFitSession(entry: FitEntry, session?: Worker, well?: string) {
  return entry.well === well && entry.session === session;
}

type Recipe = {
  id: string;
  linkId: string;
  groupId: string;
  name: string;
  input: FitInput;
  source: number;
  original: string;
  channel: string;
  label: string;
  population: string;
};

// Only model settings and population provenance are portable. Never serialize
// computed curves, metrics, responses or the worker. Duplicate fits commonly
// share the same large matrix and gate lineage.
export function archiveFits(records: readonly StoredFit[]) {
  if (!records.length) return;
  const refs = new Map<string, number>();
  const rows = records.map(({ id, groupId, linkId, name, input, source }): Recipe => {
    if (!refs.has(source.signature)) refs.set(source.signature, refs.size);
    return {
      id,
      groupId,
      linkId: linkId ?? newFitLink(),
      name,
      input: input.fixed ? { ...input, fixed: [...input.fixed] } : { ...input },
      source: refs.get(source.signature)!,
      original: source.original,
      channel: source.channel,
      label: source.label,
      population: source.population,
    };
  });
  return { version, sources: Array.from(refs.keys()), rows };
}

const cycle = ["g1_mean", "g2_mean", "g1_cv", "g2_cv", "g2_g1_ratio"];
const division = ["parent_mean", "ratio", "sigma"];
export function isInput(q: unknown): q is FitInput {
  if (
    !object(q) ||
    !validString(q.sample_id) ||
    !(q.gate_id === null || validString(q.gate_id)) ||
    !integer(q.channel, 0, 65535) ||
    !(q.kind === "watson" || q.kind === "djf" || q.kind === "proliferation")
  )
    return false;
  const fields = q.kind === "proliferation" ? division : cycle;
  for (const [key, value] of Object.entries(q)) {
    if (value === undefined || ["sample_id", "gate_id", "channel", "kind"].includes(key)) continue;
    if (key === "bins" && integer(value, 16, 512)) continue;
    if (key === "max_iterations" && integer(value, 1, 200)) continue;
    if (key === "synchronous_s" && q.kind === "djf" && typeof value === "boolean") continue;
    if (q.kind !== "proliferation" && typeof value === "number" && Number.isFinite(value)) {
      if (key === "tail_sd" && value >= 1 && value <= 6) continue;
      if (["g1_min", "g1_max", "g2_min", "g2_max"].includes(key)) continue;
    }
    if (key === "generations" && q.kind === "proliferation" && integer(value, 1, 16)) continue;
    if (
      key === "s_shape" &&
      q.kind === "djf" &&
      (value === "rectangle" || value === "polynomial" || value === "trapezoid")
    )
      continue;
    if (key === "model" && q.kind === "proliferation" && (value === "floating" || value === "standard"))
      continue;
    if (
      key === "fixed" &&
      Array.isArray(value) &&
      value.length <= fields.length &&
      value.length === new Set(value).size &&
      value.every((k) => fields.includes(k) && Number.isFinite(q[k]))
    )
      continue;
    if ((key === "min" || key === "max" || fields.includes(key)) && Number.isFinite(value)) continue;
    return false;
  }
  for (const prefix of ["g1_", "g2_"]) {
    const lo = q[prefix + "min"], hi = q[prefix + "max"];
    if (typeof lo === "number" && typeof hi === "number" && lo >= hi) return false;
  }
  return !(typeof q.min === "number" && typeof q.max === "number" && q.max <= q.min);
}
function validRecipe(raw: unknown, refs: unknown[]): raw is Recipe {
  if (!object(raw) || !integer(raw.source, 0, refs.length - 1)) return false;
  return (
    validString(raw.id) &&
    /^[1-9]\d{0,11}$/.test(raw.id) &&
    validString(raw.linkId) &&
    /^[0-9a-f]{32}$/.test(raw.linkId) &&
    validString(raw.groupId) &&
    validString(raw.name, 80) &&
    typeof raw.original === "string" &&
    typeof raw.channel === "string" &&
    typeof raw.label === "string" &&
    typeof raw.population === "string" &&
    typeof refs[raw.source] === "string" &&
    isInput(raw.input)
  );
}

export async function restoreFits(
  raw: unknown,
  workspace: Workspace,
  analyze: (input: FitInput) => Promise<FitResult>,
  active: () => boolean = () => true,
) {
  const records: StoredFit[] = [];
  if (raw === undefined) return { records, failed: 0 };
  if (!object(raw) || !Array.isArray(raw.rows)) return { records, failed: 1 };
  const { rows, sources } = raw;
  if (
    raw.version !== version ||
    !Array.isArray(sources) ||
    sources.length > rows.length ||
    rows.length > limit
  )
    return { records, failed: Math.max(1, rows.length) };
  const samples = new Map(workspace.samples.map((s) => [s.id, s]));
  // Reject *both* owners of an ambiguous link, ordinal or group member.
  const candidates = rows.filter((r): r is Recipe => validRecipe(r, sources));
  const keys = (r: Recipe) => [
    "id:" + r.id,
    "link:" + r.linkId,
    JSON.stringify([r.groupId, r.input.sample_id]),
  ];
  const seen = new Map<string, number>();
  for (const r of candidates) for (const key of keys(r)) seen.set(key, (seen.get(key) ?? 0) + 1);
  let failed = rows.length - candidates.length;
  for (const r of candidates) {
    if (!active()) return { records: [], failed: rows.length };
    const { id, linkId, groupId, name, input, population, channel, original, label } = r;
    const sample = samples.get(input.sample_id);
    if (
      !sample ||
      original !== (sample.sourceName ?? sample.name) ||
      keys(r).some((key) => seen.get(key) !== 1)
    ) {
      failed++;
      continue;
    }
    const src = sourceForFit(sample, input);
    const signature = sources[r.source];
    const row: StoredFit = {
      id,
      linkId,
      groupId,
      name,
      input,
      population,
      channel,
      sample: sample.name,
      source: { sample: sample.name, original, population, channel, label, count: null, signature },
      status: "stale",
    };
    // Keep a reviewable stale recipe, never pass its stored values to a report.
    if (src && signature === src.signature && src.channel === channel && src.label === label) {
      row.source = src;
      row.population = src.population;
      try {
        const result = checkedFit(input, await analyze(input), src);
        if (
          result.status === "ok" &&
          (!object(result.metrics) ||
            !Object.values(result.metrics).some(Number.isFinite) ||
            Object.values(result.metrics).some((n) => n !== null && !Number.isFinite(n)))
        )
          throw Error("Fit response does not match the population or histogram.");
        row.status = result.status;
        if (result.status === "ok") row.result = result;
      } catch (e) {
        row.status = "error";
        row.error = e instanceof Error ? e.message : String(e);
      }
    }
    if (row.status !== "ok") failed++;
    records.push(row);
  }
  return active() ? { records, failed } : { records: [], failed: rows.length };
}
