import type { Sample } from "./types";

export type FitKind = "histogram" | "watson" | "djf" | "proliferation";
export interface FitInput {
  kind: FitKind;
  sample_id: string;
  gate_id: string | null;
  channel: number;
  max_iterations?: number;
  bins?: number;
  min?: number;
  max?: number;
  log10?: boolean;
  g1_mean?: number;
  g2_mean?: number;
  g1_cv?: number;
  g2_cv?: number;
  g2_g1_ratio?: number;
  s_shape?: "rectangle" | "trapezoid" | "polynomial";
  synchronous_s?: boolean;
  tail_sd?: number;
  g1_min?: number;
  g1_max?: number;
  g2_min?: number;
  g2_max?: number;
  model?: "standard" | "floating";
  generations?: number;
  parent_mean?: number;
  ratio?: number;
  sigma?: number;
  fixed?: string[];
}
export interface FitResult {
  kind: FitKind;
  sample_id: string;
  gate_id: string | null;
  channel: number;
  channel_name: string;
  bins: number;
  min: number;
  max: number;
  x: number[];
  counts: number[];
  included: number;
  excluded: number;
  selected_events: number;
  bin_width: number;
  coordinate_space: string;
  parameter_units: Record<string, string>;
  result: Record<string, any> | null;
  initial: Record<string, number>;
  metrics: Record<string, number | null>;
  status: "ok" | "not_converged" | "invalid_fit";
}
export interface FitRecord {
  id: string;
  groupId?: string;
  /** Random identity retained across project reloads. A same-name recreation must get a new link. */
  linkId?: string;
  name: string;
  input: FitInput;
  result?: FitResult;
  status: FitResult["status"] | "stale" | "error";
  error?: string;
  sample: string;
  population: string;
  channel: string;
}

// Hash maps in restored projects can enumerate in a different order. Keep array order,
// including the detector axis, matrix rows and shape coordinates, significant.
function canonical(_key: string, value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

// Track every dependency of the selected population. Equal counts can represent
// different events. Purely visual edits or selecting another plot are immaterial.
export function sourceForFit(s: Sample | undefined, input: FitInput) {
  if (
    !s ||
    s.id !== input.sample_id ||
    !s.channels[input.channel] ||
    s.unavailable_channels?.[input.channel] != null
  )
    return;
  const gates = new Map(s.gates.map((g) => [g.id, g]));
  const closure: unknown[] = [],
    visited = new Set<string>(),
    pending = new Set<string>();
  function visit(id: string | null): boolean {
    if (id === null || visited.has(id)) return true;
    const g = gates.get(id);
    if (!g || pending.has(id) || g.available === false || g.count == null) return false;
    pending.add(id);
    if (!visit(g.parent_id) || (g.logic && (!visit(g.logic.left_id) || !visit(g.logic.right_id))))
      return false;
    const { name, can_delete, can_rename, percent_total, percent_parent, ...data } = g;
    closure.push(data);
    pending.delete(id);
    visited.add(id);
    return true;
  }
  if (!visit(input.gate_id)) return;
  const gate = input.gate_id === null ? undefined : gates.get(input.gate_id);
  const channel = s.channels[input.channel];
  return {
    sample: s.name,
    original: s.sourceName ?? s.name,
    population: gate?.name ?? "All events",
    channel: channel.name,
    label: channel.label,
    count: gate?.count ?? s.events,
    signature: JSON.stringify(
      [
        s.id,
        input.gate_id,
        input.channel,
        s.events,
        s.source_original_channels,
        s.original_channels,
        s.channels,
        s.compensated,
        s.compensation_source_id,
        s.effective_compensation_source_id,
        s.compensation_state,
        s.unavailable_channels,
        closure,
        // A different gain can change the fit or gate membership at equal counts.
        // Omit the identity vector to retain signatures in pre-gain projects.
        ...(s.post_gain?.some((gain) => gain !== 1) ? [s.post_gain] : []),
      ],
      canonical,
    ),
  };
}
export type FitSource = NonNullable<ReturnType<typeof sourceForFit>>;
// An archived, stale recipe has no current population count. Never synthesize zero.
type StoredSource = Omit<FitSource, "count"> & { count: number | null };
export type StoredFit = FitRecord & { groupId: string; source: StoredSource };

// Older records do not contain measured tail counts. They remain readable
// unless the user asked for an option that the previous model cannot fit.
export function cycleResultMatches(input: FitInput, fit: FitResult) {
  if (input.kind !== "watson" && input.kind !== "djf") return true;
  const model = fit.result;
  if (!model || input.kind !== fit.kind) return false;
  const sync = input.kind === "djf" && !!input.synchronous_s;
  if ((model.synchronous_s ?? false) !== sync ||
      (model.s_shape !== undefined && model.s_shape !== (input.s_shape ?? "rectangle")))
    return false;
  const { metrics, included } = fit;
  for (const peak of ["g1", "g2"] as const) {
    const lo = input[`${peak}_min`], hi = input[`${peak}_max`];
    const mean = metrics?.[peak + "_mean"];
    if (lo !== undefined && (mean == null || !Number.isFinite(mean) || mean < lo) ||
        hi !== undefined && (mean == null || !Number.isFinite(mean) || mean > hi)) return false;
  }
  if (sync) {
    const curve = model.sync_s_curve;
    if (!Array.isArray(curve) || curve.length !== fit.bins ||
        !curve.every((y: number) => Number.isFinite(y) && y >= 0) ||
        !Number.isFinite(metrics?.sync_s_mean) || !(Number(metrics?.sync_s_sd) > 0) ||
        !Number.isFinite(metrics?.sync_s_sd) || metrics?.freq_sync_s == null ||
        !Number.isFinite(metrics.freq_sync_s) || metrics.freq_s == null ||
        !Number.isFinite(metrics.freq_s) || metrics.freq_s > 100 || metrics.freq_s < 0 ||
        metrics.freq_sync_s < 0 || metrics.freq_sync_s > metrics.freq_s + 1e-8) return false;
  } else if (metrics?.freq_sync_s != null || model.sync_s_curve != null) return false;
  if (model.tail_sd === undefined) {
    return !sync && input.tail_sd === undefined &&
      metrics?.freq_sub_g1 == null && metrics?.freq_super_g2 == null;
  }
  if (model.tail_sd !== (input.tail_sd ?? 2) || !Number.isSafeInteger(included) || included <= 0)
    return false;
  for (const key of ["sub_g1", "super_g2"]) {
    const count = model[key + "_count"], fraction = metrics?.["freq_" + key];
    const limit = metrics?.[key + "_limit"];
    if (limit == null || !Number.isFinite(limit)) return false;
    if (limit <= fit.min || limit >= fit.max) {
      if (count !== null || fraction !== null) return false;
    } else if (!Number.isSafeInteger(count) || count < 0 || count > included ||
               fraction == null || !Number.isFinite(fraction) ||
               Math.abs(fraction - count / included * 100) > 1e-8) return false;
  }
  return true;
}
export function checkedFit(
  input: FitInput,
  result: FitResult,
  source: Pick<StoredSource, "channel" | "count">,
): FitResult {
  if (
    result.kind !== input.kind ||
    result.sample_id !== input.sample_id ||
    result.gate_id !== input.gate_id ||
    result.channel !== input.channel ||
    result.channel_name !== source.channel ||
    source.count == null ||
    result.selected_events !== source.count ||
    result.included + result.excluded !== source.count ||
    !Number.isSafeInteger(result.excluded) ||
    result.excluded < 0 ||
    result.bins !== (input.bins ?? 128) ||
    result.bins !== result.x.length ||
    result.counts.length !== result.bins ||
    !result.x.every(Number.isFinite) ||
    !Number.isFinite(result.min) ||
    !Number.isFinite(result.max) ||
    !(result.max > result.min) ||
    (input.min !== undefined && input.min !== result.min) ||
    (input.max !== undefined && input.max !== result.max) ||
    !result.counts.every((n) => Number.isSafeInteger(n) && n >= 0) ||
    result.counts.reduce((a, b) => a + b, 0) !== result.included ||
    !["ok", "not_converged", "invalid_fit"].includes(result.status) ||
    (result.status === "ok" &&
      input.kind !== "histogram" &&
      (result.result?.converged !== true ||
        !cycleResultMatches(input, result) ||
        (input.kind === "proliferation" && result.result.model?.type !== (input.model ?? "standard"))))
  )
    throw Error("Fit response does not match the population or histogram.");
  return result;
}
export function reviewFit(row: StoredFit, s: Sample | undefined): StoredFit {
  const source = sourceForFit(s, row.input);
  if (!source || row.source.signature !== source.signature)
    return { ...row, status: "stale", result: undefined, error: undefined };
  return { ...row, sample: source.sample, population: source.population };
}
function gatePath(s: Sample, id: string | null) {
  const parts: string[] = [],
    seen = new Set<string>();
  while (id !== null) {
    const g: Sample["gates"][number] | undefined = s.gates.find((x) => x.id === id);
    if (!g || seen.has(g.id)) return;
    seen.add(id);
    parts.unshift(g.name);
    id = g.parent_id;
  }
  return JSON.stringify(parts);
}

// Only transfer settings. All values are freshly calculated in the target.
export function mapFit(
  input: FitInput,
  from: Sample,
  to: Sample,
): { input: FitInput } | { reason: "channel" | "population" | "unavailable" } {
  if (!sourceForFit(from, input)) return { reason: "unavailable" };
  const channel = from.channels[input.channel];
  const indices = to.channels.flatMap((c, i) =>
    c.name === channel.name && c.label === channel.label ? [i] : [],
  );
  if (indices.length !== 1) return { reason: "channel" };
  let gate_id: string | null = null;
  if (input.gate_id !== null) {
    const path = gatePath(from, input.gate_id);
    const matches = to.gates.filter((g) => path && gatePath(to, g.id) === path);
    if (matches.length !== 1) return { reason: "population" };
    gate_id = matches[0].id;
  }
  const mapped = { ...input, sample_id: to.id, channel: indices[0], gate_id };
  if (!sourceForFit(to, mapped)) return { reason: "unavailable" };
  return { input: mapped };
}
