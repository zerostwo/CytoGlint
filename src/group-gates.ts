import type { AnalysisTemplate, TemplatePreview } from "./template-file";
import type { Acquisition } from "./ncf-data";
import type { Sample } from "./types";

export function groupTargets(wells: Acquisition[], group: string, source: string) {
  return wells.filter((t) => t.group === group && t.id !== source);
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
