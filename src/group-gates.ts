import type { AnalysisTemplate, TemplatePreview } from "./template-file";
import type { Acquisition } from "./ncf-data";
import { hierarchyPath } from "./experiment-hierarchy.ts";
import type { ExperimentHierarchy, Sample } from "./types";

export function groupTargets(wells: Acquisition[], group: string, source: string) {
  return wells.filter((t) => t.group === group && t.id !== source);
}

// Resolve the dragged sample's own specimen by ID. Require a complete,
// unambiguous set of real samples before proposing a batch transfer.
export function specimenGateAction(
  tree: ExperimentHierarchy | undefined, samples: Sample[], source: Sample, destination?: string,
) {
  if (!tree || !source.gates.length || !samples.includes(source)) return;
  const owners = tree.nodes.filter(n => n.kind === "specimen" && n.sample_ids.includes(source.id));
  const node = owners[0];
  if (owners.length !== 1 || node.control || (destination !== undefined && node.id !== destination)) return;
  const members = new Set(node.sample_ids);
  if (members.size < 2 || members.size !== node.sample_ids.length ||
      tree.nodes.some(n => n !== node && (n.id === node.id || n.sample_ids.some(id => members.has(id))))) return;
  const present = new Set(samples.map(s => s.id));
  if (present.size !== samples.length || node.sample_ids.some(id => !present.has(id))) return;
  return {
    source: source.id, specimenId: node.id, group: hierarchyPath(tree,node),
    targets: node.sample_ids.filter(id => id !== source.id),
  };
}

// The gate hierarchy and its owning plots move together. Never include
// annotations, a compensation matrix, or a sample-wide post gain change.
export function gateTemplate(t: AnalysisTemplate, zh: boolean): AnalysisTemplate {
  if (!t.gates.length) throw Error(zh ? "来源样本没有门" : "The source has no gates");
  return {
    format: t.format,
    version: 1,
    channels: t.channels,
    labels: t.labels,
    plots: t.plots,
    gates: t.gates,
    active_plot_id: t.active_plot_id,
  };
}
export function checkGatePreview(p: TemplatePreview, t: AnalysisTemplate, zh: boolean, target: Sample) {
  if (
    p.mode !== "replace" ||
    p.gate_count !== t.gates.length ||
    p.plot_count !== t.plots.length ||
    p.targets.length !== 1 ||
    p.targets[0].sample_id !== target.id ||
    p.targets[0].plots_before !== target.plots.length ||
    p.targets[0].gates_before !== target.gates.length ||
    p.targets[0].plots_after !== t.plots.length ||
    p.targets[0].gain_changes?.length ||
    p.targets[0].keyword_changes?.length ||
    p.targets[0].gates_after !== t.gates.length ||
    p.targets[0].label_mismatches.length
  )
    throw Error(zh ? "门或标记不匹配，未应用。" : "Gate or marker mismatch. No changes applied.");
}
