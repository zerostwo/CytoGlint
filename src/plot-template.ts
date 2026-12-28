import type { TemplatePlan, TemplatePreview } from "./template-file";

type View = {
  id: string;
  plots: readonly { id: string; name: string; kind: string }[];
  gates: readonly { name: string; owner_plot_id?: string | null }[];
};

// Verify identity, not just the number of plots. A replacement can have
// exactly the same before/after counts as the previous selection.
export function matchesPlotPreview(plan: TemplatePlan, data: TemplatePreview, samples: readonly View[]) {
  if (plan.mode !== "plot" || data.mode !== plan.mode || !("source_id" in plan) || !plan.plot_id ||
      !plan.targets.length || plan.targets.includes(plan.source_id) || new Set(plan.targets).size !== plan.targets.length ||
      !Array.isArray(data.targets) || data.targets.length !== plan.targets.length ||
      !Number.isInteger(data.plot_count) || data.plot_count < 1 ||
      !Number.isInteger(data.gate_count) || data.gate_count < 0) return false;
  const byId = new Map(samples.map(s => [s.id, s]));
  const source = byId.get(plan.source_id);
  const plot = source?.plots.find(p => p.id === plan.plot_id);
  if (!plot || !source || plot.kind === "spectrum") return false;
  const incoming = new Set(source.gates.filter(g => g.owner_plot_id === plot.id).map(g => g.name));
  const names = (v: unknown): v is string[] => Array.isArray(v) && v.every(n => typeof n === "string" && n.length);
  return plan.targets.every((id,i) => {
    const row = data.targets[i];
    const change = row?.plot_change;
    const sample = byId.get(id);
    if (!sample || row?.sample_id !== id || !change || change.plot !== plot.name ||
        !names(change.updated) || !names(change.removed) || !names(change.downstream) ||
        row.gain_changes?.length || row.keyword_changes?.length || !Array.isArray(row.label_mismatches) ||
        row.plots_before !== sample.plots.length || row.gates_before !== sample.gates.length) return false;
    const found = sample.plots.filter(p => p.name === plot.name);
    if (found.length > 1 || change.target !== (found[0]?.id ?? null)) return false;
    const local = change.target ? sample.gates.filter(g => g.owner_plot_id === change.target) : [];
    const expected = (list: string[], updated: boolean) => {
      const entries = local.filter(g => incoming.has(g.name) === updated);
      const unique = new Set(list);
      return entries.length === list.length && unique.size === list.length && entries.every(g => unique.has(g.name));
    };
    const added = row.plots_after - row.plots_before + found.length;
    const newGates = row.gates_after - row.gates_before + local.length;
    return expected(change.updated,true) && expected(change.removed,false) &&
      change.downstream.every(n => sample.plots.some(p => p.id !== change.target && p.name === n)) &&
      Number.isInteger(added) && added >= 1 && added <= data.plot_count &&
      Number.isInteger(newGates) && newGates >= incoming.size && newGates <= data.gate_count;
  });
}

export function plotProblem(message: string, zh: boolean) {
  if (/unknown variant .plot.|invalid template mode/i.test(message))
    return zh ? "计算服务不支持按图名粘贴，未修改样本。" : "This engine does not support plot paste by name. Samples unchanged.";
  if (!zh) return;
  const blocked = /(Plot|Gate) (.+) still needs a gate that would be removed/.exec(message);
  const sample = /^([^:\s]+): /.exec(message)?.[1];
  const where = sample ? sample + " · " : "";
  if (blocked) return where + (blocked[1] === "Plot" ? "图" : "门") + "「" + blocked[2] + "」仍引用待移除的门，请先调整引用。";
  for (const [prefix, caption] of [
    ["Ambiguous template name ", "来源图重名"], ["Ambiguous target name ", "目标图重名"],
    ["Ambiguous template gate ", "来源图内门重名"], ["Ambiguous target gate ", "目标图内门重名"],
    ["Mismatched gate role ", "同名门类型或分区不一致"], ["Different supporting population ", "父群体不一致"]
  ]) {
    if (message.includes(prefix)) return where + caption + " · " + message.split(prefix).pop();
  }
}
