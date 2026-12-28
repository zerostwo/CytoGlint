import type { Gate, PlotState } from "./types";
import { checkKey, maxKeys, maxValue } from "./sample-annotations.ts";
export type AnalysisTemplate = {
  format: "flowforge-analysis-template";
  channels: string[];
  labels?: string[];
  plots: PlotState[];
  gates: Gate[];
  active_plot_id: string | null;
} & (
  | { version: 1; post_gain?: never; keywords?: never }
  | { version: 2; post_gain: number[]; keywords?: never }
  | { version: 3; post_gain?: number[]; keywords: Record<string, string> }
);
export type Mode = "append" | "match" | "replace";
export type AnalysisMode = Mode | "plot";
export type TemplatePlan = ({ source_id: string; plot_id?: string } | { template: AnalysisTemplate }) & {
  targets: string[];
  mode: AnalysisMode;
  keyword_names?: string[];
  rename_conflicts?: boolean;
};
export type TemplatePreview = {
  mode: AnalysisMode;
  plot_count: number;
  gate_count: number;
  targets: {
    sample_id: string;
    plot_change?: {
      plot: string;
      target: string | null;
      updated: string[];
      removed: string[];
      downstream: string[];
    };
    plots_before: number;
    gates_before: number;
    plots_after: number;
    gates_after: number;
    keyword_changes?: { key: string; after: string | null }[];
    gain_changes?: { channel: string; before: number; after: number }[];
    label_mismatches: { channel: string; source_label: string; target_label: string }[];
  }[];
};
export type TemplateAction = {
  distribute?: boolean;
  group?: string;
  specimenId?: string;
  sampleTemplate?: () => void;
  source: string;
  switchTo?: string;
  plot?: string;
  targets?: string[];
  load?: boolean;
  localFile?: File;
  mode?: AnalysisMode;
  collection?: string[];
};
export const maxTemplateBytes = 1_900_000;
function validKeywords(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const entries = Object.entries(raw);
  if (!entries.length || entries.length > maxKeys) return false;
  const keys: string[] = [];
  for (const [key, value] of entries) {
    if (
      checkKey(key, keys) !== key ||
      typeof value !== "string" ||
      value.length > maxValue ||
      value.includes("\0")
    )
      return false;
    keys.push(key);
  }
  return true;
}

function asTemplate(raw: unknown): AnalysisTemplate {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("CytoGlint JSON");
  const v = raw as Record<string, unknown>;
  const strings = (a: unknown): a is string[] => Array.isArray(a) && a.every((s) => typeof s === "string");
  const nodes = (a: unknown): a is { id: string; name: string }[] =>
    Array.isArray(a) &&
    a.every((n) => n && typeof n.id === "string" && n.id && typeof n.name === "string") &&
    new Set(a.map((n) => n.id)).size === a.length;
  if (
    v.format !== "flowforge-analysis-template" ||
    (v.version !== 1 && v.version !== 2 && v.version !== 3) ||
    (v.version === 3 ? !validKeywords(v.keywords) : v.keywords !== undefined) ||
    Object.keys(v).some(
      (k) =>
        ![
          "format",
          "version",
          "channels",
          "labels",
          "post_gain",
          "keywords",
          "plots",
          "gates",
          "active_plot_id",
        ].includes(k),
    ) ||
    !strings(v.channels) ||
    !v.channels.length ||
    v.channels.some((c) => !c.trim()) ||
    new Set(v.channels).size !== v.channels.length ||
    (v.version === 1 && v.post_gain !== undefined) ||
    (v.version === 2 && v.post_gain === undefined) ||
    (v.post_gain !== undefined &&
      (!Array.isArray(v.post_gain) ||
        v.post_gain.length !== v.channels.length ||
        v.post_gain.some((g) => !Number.isFinite(g) || g <= 0) ||
        v.post_gain.every((g) => g === 1))) ||
    (v.labels !== undefined && (!strings(v.labels) || v.labels.length !== v.channels.length)) ||
    !nodes(v.plots) ||
    !v.plots.length ||
    !nodes(v.gates) ||
    (v.active_plot_id != null && !v.plots.some((p) => p.id === v.active_plot_id))
  )
    throw new Error("CytoGlint JSON");
  // The engine resolves channel mappings and validates the complete dependency graph per target.
  return v as AnalysisTemplate;
}

// A file can be previewed by a remote compute session. Drop unselected
// user data locally before sending either preview or apply commands.
export function selectedTemplate(entry: AnalysisTemplate, names: string[]): AnalysisTemplate {
  if (!names.length) {
    if (entry.version !== 3) return entry;
    const { keywords, post_gain, ...rest } = entry;
    return post_gain ? { ...rest, version: 2, post_gain } : { ...rest, version: 1 };
  }
  if (
    entry.version !== 3 ||
    new Set(names).size !== names.length ||
    names.some((name) => !Object.hasOwn(entry.keywords, name))
  )
    throw new Error("Invalid template keyword selection");
  return { ...entry, keywords: Object.fromEntries(names.map((name) => [name, entry.keywords[name]])) };
}

const setFormat = "flowforge-analysis-set";
const encoder = new TextEncoder();
export function parseTemplateFile(text: string): AnalysisTemplate[] {
  if (encoder.encode(text).length > maxTemplateBytes) throw new Error("1.9 MB");
  const v = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (v?.format !== setFormat) return [asTemplate(v)];
  if (
    v.version !== 1 ||
    Object.keys(v).some((k) => !["format", "version", "samples"].includes(k)) ||
    !Array.isArray(v.samples) ||
    !v.samples.length
  )
    throw new Error("CytoGlint JSON");
  return v.samples.map(asTemplate);
}

// Importing a set into one Analysis node starts with its first sample.
export function parseTemplate(text: string): AnalysisTemplate {
  return parseTemplateFile(text)[0];
}

// Export serially and bound the aggregate before reading the next sample.
// No automatic sample identifiers, file names, events, or compensation matrices.
export async function exportTemplateSet(
  ids: string[],
  read: (id: string) => Promise<AnalysisTemplate>,
): Promise<string> {
  if (!ids.length || new Set(ids).size !== ids.length) throw new Error("Invalid template selection");
  const samples: AnalysisTemplate[] = [];
  let bytes = 0;
  for (const id of ids) {
    const data = asTemplate(await read(id));
    bytes += encoder.encode(JSON.stringify(data)).length;
    if (bytes > maxTemplateBytes) throw new Error("1.9 MB");
    samples.push(data);
  }
  const text = JSON.stringify({ format: setFormat, version: 1, samples });
  if (encoder.encode(text).length > maxTemplateBytes) throw new Error("1.9 MB");
  return text;
}
