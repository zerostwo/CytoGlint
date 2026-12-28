import { absoluteCount, type AbsoluteSetting } from "./absolute-count.ts";
import type { Sample, Workspace } from "./types";
import { tableKey, type TableLayout } from "./style-archive.ts";

export type AbsoluteDefaults = Pick<AbsoluteSetting, "dilution" | "unit">;
// Volume is independent of the user's display preferences. A missing volume
// must never be replaced by a copied value, a default, or a measured zero.
export type AbsoluteInput = AbsoluteSetting | (AbsoluteDefaults & { volume: null });
export type CountScope = "sample" | "specimen" | "all";
export type Visibility = "keep" | "show" | "hide";
export const nextVisibility = { keep: "show", show: "hide", hide: "keep" } as const;
export type CountDraft = { volume: string; dilution: string; unit: AbsoluteSetting["unit"] };

export function defaultInput({ dilution, unit }: AbsoluteDefaults): AbsoluteInput {
  return { volume: null, dilution, unit };
}

export function countDraft(input: AbsoluteInput): CountDraft {
  return {
    volume: input.volume === null ? "" : String(input.volume),
    dilution: String(input.dilution),
    unit: input.unit,
  };
}

const decimal = /^[+]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
// The stored multiplier is N for a 1:N dilution. Reject ambiguous ratios
// instead of treating either a numerator or an incomplete paste as a factor.
export function dilutionFactor(raw: string): number | undefined {
  const text = raw.trim().replace(/^1\s*[:：∶]\s*/, "");
  const n = Number(text);
  if (decimal.test(text) && Number.isFinite(n) && n >= 1) return n;
}

export function readAbsolute(events: number, row: CountDraft): AbsoluteInput | undefined {
  if (row.volume !== "" && !decimal.test(row.volume.trim())) return;
  const dilution = dilutionFactor(row.dilution), unit = row.unit;
  if (dilution === undefined || !["uL", "mL", "L"].includes(unit)) return;
  if (row.volume === "") return { volume: null, dilution, unit };
  const value = { volume: Number(row.volume), dilution, unit };
  if (absoluteCount(events, value) !== null) return value;
}

// Only unique membership in one specimen counts. Neither the specimen name
// nor the group, well or order can disambiguate missing/overlapping owners.
export function specimenSamples(workspace: Workspace, sampleId: string) {
  const members = new Map<string, string | null>();
  for (const node of workspace.experiment_hierarchy?.nodes ?? []) {
    if (node.kind !== "specimen") continue;
    for (const id of node.sample_ids) members.set(id, members.has(id) ? null : node.id);
  }
  const owner = members.get(sampleId);
  return owner && workspace.samples.some((s) => s.id === sampleId)
    ? workspace.samples.filter((s) => members.get(s.id) === owner)
    : [];
}

export function effectiveRow(row: CountDraft, source: CountDraft, linked: boolean) {
  return linked ? { ...source, volume: row.volume } : row;
}

export function absoluteLayouts(
  previous: Map<string, TableLayout>,
  samples: Sample[],
  defaults: string[],
  visibility: Visibility,
) {
  if (visibility === "keep") return previous;
  const next = new Map(previous);
  for (const sample of samples)
    for (const plot of sample.plots) {
      if (plot.kind === "spectrum") continue;
      for (const overlay of [false, true]) {
        const key = tableKey(sample.id, plot.id, overlay);
        const saved = previous.get(key);
        const fields = saved?.fields ?? defaults;
        if (fields.includes("absolute") === (visibility === "show")) continue;
        const replacement = fields.filter((field) => field !== "absolute");
        if (visibility === "show") replacement.splice(replacement.indexOf("count") + 1, 0, "absolute");
        if (!replacement.length) replacement.push("count");
        next.set(key, { open: saved?.open ?? false, fields: replacement });
      }
    }
  return next;
}
