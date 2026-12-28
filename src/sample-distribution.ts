import type { AnalysisTemplate, TemplatePlan, TemplatePreview } from "./template-file";
import type { ExperimentHierarchy, Sample } from "./types";
import { descendantNodeIds } from "./experiment-hierarchy.ts";

// A named scope is always resolved by tree ID. Even two specimens with
// identical names in different groups are independent destinations.
export function distributionTargets(samples: Sample[], source: string, tree?: ExperimentHierarchy, scope = "") {
  if (!scope) return samples.filter(s => s.id !== source);
  if (!tree) return [];
  const nodes = tree.nodes.filter(node => node.id === scope);
  if (nodes.length !== 1) return [];
  const inside = nodes[0].kind === "group" ? descendantNodeIds(tree, scope) : new Set([scope]);
  const ids = new Set(tree.nodes.filter(node => inside.has(node.id)).flatMap(node => node.sample_ids));
  return samples.filter(s => s.id !== source && ids.has(s.id));
}

// Use only the channels in the engine's exported template (including hidden
// dependencies). A display alias is never a mapping key.
export function distributionIssue(template: AnalysisTemplate, sample: Sample, zh: boolean) {
  const l = (en: string, cn: string) => (zh ? cn : en);
  if (sample.compensation_source_id || sample.ordinary_source || sample.ordinary_control ||
      sample.compensation_control || sample.control_gate_groups?.length || sample.spectral_control ||
      sample.auto_compensation || sample.reference_spectra || sample.plots.some(p => p.kind === "spectrum"))
    return l("Control or spectrum", "对照或光谱样本");
  for (const [i, name] of template.channels.entries()) {
    const matches = sample.channels.flatMap((c, j) => c.name === name ? [j] : []);
    if (matches.length !== 1 || sample.unavailable_channels?.[matches[0]])
      return name + " · " + l("Missing, ambiguous or unavailable", "缺失、重名或不可用");
    const source = template.labels?.[i], target = sample.channels[matches[0]].label;
    if (source === undefined || source !== target)
      return name + " · " + (source || "—") + " → " + (target || "—");
  }
}

// A failed or partial preview cannot authorize changes. Match the exact row
// order and before/after counts that the user will confirm.
export function matchesDistribution(
  plan: TemplatePlan, preview: TemplatePreview, source: Sample, byId: Map<string, Sample>,
) {
  if (!("template" in plan) || !plan.targets.length || new Set(plan.targets).size !== plan.targets.length ||
      plan.targets.includes(source.id) || plan.mode !== preview.mode || plan.mode === "match" ||
      preview.targets.length !== plan.targets.length || preview.plot_count !== source.plots.length ||
      preview.gate_count !== source.gates.length) return false;
  return preview.targets.every((row, i) => {
    const target = byId.get(plan.targets[i]);
    return target && row.sample_id === target.id && row.plots_before === target.plots.length &&
      row.gates_before === target.gates.length &&
      row.plots_after === preview.plot_count + (plan.mode === "append" ? row.plots_before : 0) &&
      row.gates_after === preview.gate_count + (plan.mode === "append" ? row.gates_before : 0) &&
      !row.label_mismatches.length && !row.keyword_changes?.length &&
      (!!plan.template.post_gain || !row.gain_changes?.length);
  });
}
