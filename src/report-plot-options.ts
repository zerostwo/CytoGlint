import type { Gate, Sample, Workspace } from "./types";

export type ReportPlotOptions = {
  gateName: boolean;
  gatePercent: boolean;
  title: boolean;
  sample: boolean;
  specimen: boolean;
  gating: boolean;
  hierarchy: boolean;
};

// These defaults seed a newly configured report. Undefined options retain
// the original plot's labels and the legacy caption, including event counts.
export const defaultReportPlotOptions: ReportPlotOptions = Object.freeze({
  gateName: true,
  gatePercent: true,
  title: true,
  sample: false,
  specimen: false,
  gating: true,
  hierarchy: false,
});

const keys = Object.keys(defaultReportPlotOptions) as (keyof ReportPlotOptions)[];

export function parseReportPlotOptions(input: unknown): ReportPlotOptions | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== keys.length)
    return;
  const source = input as Record<string, unknown>;
  const result = { ...defaultReportPlotOptions };
  for (const key of keys) {
    const value = source[key];
    if (!Object.hasOwn(source, key) || typeof value !== "boolean") return;
    result[key] = value;
  }
  return result;
}

export function reportPlotCaption(
  w: Workspace,
  sample: Sample,
  plotId: string,
  original: string,
  all: string,
  options: ReportPlotOptions,
): string {
  if (!options.title) return "";
  const parts = [original];
  if (options.specimen) {
    const owners = w.experiment_hierarchy?.nodes.filter(n => n.kind === "specimen" && n.sample_ids.includes(sample.id));
    if (owners?.length === 1 && owners[0].name) parts.push(owners[0].name);
  }
  if (options.sample) parts.push(sample.display_name || sample.name);
  if (options.gating || options.hierarchy) {
    // Follow the displayed population (including a fit's projected gate),
    // never the selected gate or the active sample. The path includes its leaf.
    let id = sample.plots.find(p => p.id === plotId)?.population_gate_id;
    const seen = new Set<string>();
    const path: string[] = [];
    while (id && !seen.has(id)) {
      seen.add(id);
      const gate: Gate | undefined = sample.gates.find(g => g.id === id);
      if (!gate) break;
      path.push(gate.name);
      if (!options.hierarchy) break;
      id = gate.parent_id;
    }
    if (id === null) path.push(all);
    if (path.length) parts.push(path.reverse().join(" › "));
  }
  return parts.filter(Boolean).join(" · ");
}
