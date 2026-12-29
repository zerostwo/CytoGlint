import { canSetPlotPopulations, gateForRow, signature, type GateCopy } from "./gate-transfer.ts";
import { dependentGates } from "./population-table.ts";
import { isGeometricGate, type GeometricGate, type PlotState, type Sample, type Workspace } from "./types.ts";

export type NamedGateRow = {
  sample: Sample;
  plot?: PlotState;
  gate?: GeometricGate;
  action: "add" | "replace" | "skip";
  reason?: string;
  // Captured by value so in-place changes after review are detected.
  groupKey?: string;
};

// A sample may be a live control for another analysis, even when its own
// plots have no control flags. Mirror ordinary_target's reverse check.
function controls(workspace: Workspace) {
  const ids = new Set<string>();
  for (const node of workspace.experiment_hierarchy?.nodes ?? []) {
    if (node.control) for (const id of node.sample_ids) ids.add(id);
  }
  for (const s of workspace.samples) {
    const auto = s.auto_compensation?.input;
    for (const c of auto?.controls ?? []) ids.add(c.sample_id);
    if (auto?.universal_negative) ids.add(auto.universal_negative.sample_id);
    const ref = s.reference_spectra?.input;
    for (const c of [...ref?.controls ?? [], ...ref?.autofluorescence ?? []]) {
      ids.add(c.sample_id);
      if (c.negative) ids.add(c.negative.sample_id);
    }
    if (ref?.background) ids.add(ref.background.sample_id);
    if (ref?.active_unstained_sample_id) ids.add(ref.active_unstained_sample_id);
  }
  return ids;
}

function protectedItem(item: PlotState | GeometricGate) {
  return item.can_delete === false || item.can_rename === false;
}

// Local IDs differ between samples. A same-name lookup must also agree
// on the population path. Explicit plot drops use the chosen plot's parent.
function parentPath(sample: Sample, plot: PlotState, compare: boolean) {
  if (!plot.population_gate_id) return "";
  const gates = new Map(sample.gates.map(g => [g.id, g]));
  const blocked = dependentGates(sample.gates, plot.id);
  const required = new Set([plot.population_gate_id]);
  for (const id of required) {
    const g = gates.get(id);
    if (!g || g.available === false || blocked.has(id)) return;
    for (const ref of [g.parent_id, g.logic?.left_id, g.logic?.right_id]) if (ref) required.add(ref);
  }
  const seen = new Set<string>();
  const path: string[] = [];
  let id: string | null = plot.population_gate_id;
  while (id) {
    const gate = gates.get(id);
    if (!gate || seen.has(id)) return;
    if (compare && (!isGeometricGate(gate) || !gate.name.trim())) return;
    seen.add(id);
    path.push(gate.name);
    id = gate.parent_id;
  }
  return JSON.stringify(path);
}

function sameGeometry(a: GeometricGate, b: GeometricGate) {
  return a.polygon_rule === b.polygon_rule && JSON.stringify(a.shape) === JSON.stringify(b.shape);
}

function groupState(item: GateCopy) {
  return JSON.stringify([item.partition, item.partitionMembers]);
}

function writableMembers(sample: Sample, item: GateCopy) {
  const members = item.partitionMembers;
  return !!members && members.every(({ id, name }) => {
    const gate = sample.gates.find(g => g.id === id);
    return gate && isGeometricGate(gate) && !protectedItem(gate) &&
      name && name === name.trim() && new TextEncoder().encode(name).length <= 4096;
  });
}

export function namedGateRows(
  workspace: Workspace,
  item: GateCopy,
  ids: readonly string[],
  plotId: string | undefined,
  zh: boolean,
): NamedGateRow[] {
  const l = (en: string, cn: string) => zh ? cn : en;
  const referenced = controls(workspace);
  const protectedSample = (s: Sample) => !canSetPlotPopulations(s) || referenced.has(s.id);
  const samples = new Map(workspace.samples.map(s => [s.id, s]));
  const origin = item.source;
  const from = origin && samples.get(origin.sampleId);
  const original = from?.plots.find(p => p.id === origin?.plotId);
  const current = from?.gates.find(g => g.id === item.gate.id);
  const live = from && current && gateForRow(from, current);
  const compare = plotId === undefined;
  const parent = from && original && parentPath(from, original, compare);
  const groupNames = item.partitionMembers?.map(m => m.name);
  const sourceKey = groupState(item);
  const stale = !origin || !from || !original || !live || original.name !== origin.plotName ||
    !isGeometricGate(item.gate) || !item.gate.dynamic_axes || item.gate.owner_plot_id !== original.id ||
    live.gate.owner_plot_id !== original.id || live.gate.parent_id !== original.population_gate_id ||
    live.gate.parent_id !== item.gate.parent_id || live.gate.name !== item.gate.name ||
    groupState(live) !== sourceKey || !live.gate.name.trim() || live.axes !== item.axes || !sameGeometry(live.gate, item.gate);
  const plan = (sample: Sample): NamedGateRow => {
    const skip = (reason: string, plot?: PlotState, gate?: GeometricGate): NamedGateRow =>
      ({ sample, plot, gate, action: "skip", reason });
    if (stale || !origin.plotName?.trim())
      return skip(l("Source gate changed. Copy it again.", "来源门已变化，请重新复制。"));
    if (item.additional?.length)
      return skip(l("Copy a single gate or partition.", "请复制一个门或一组分区门。"));
    if (item.partition && (!groupNames || new Set(groupNames).size !== groupNames.length ||
        !writableMembers(from, live)))
      return skip(l("Protected or ambiguous source group", "来源门组受保护或名称不唯一"));
    if (protectedSample(from) || protectedItem(original) || protectedItem(live.gate))
      return skip(l("Protected source or control", "来源受保护或属于对照"));
    if (protectedSample(sample)) return skip(l("Protected sample or control", "样本受保护或属于对照"));
    const matches = sample.plots.filter(p => compare ? p.name === origin.plotName : p.id === plotId);
    if (!matches.length) return skip(compare ? l("No matching plot name", "没有同名图") : l("Plot not found", "未找到目标图"));
    if (matches.length !== 1) return skip(l("Ambiguous plot name", "同名图不唯一"));
    const plot = matches[0];
    if (sample.id === from.id && plot.id === original.id) return skip(l("Source plot", "来源图"), plot);
    if (protectedItem(plot)) return skip(l("Protected plot", "目标图受保护"), plot);
    // Only the X channel participates in a range mask. When the receiver
    // is a histogram, compare it with that same axis of a two-dimensional source.
    const axes = plot.kind === "histogram" && item.gate.shape.type === "range"
      ? signature({ ...original, kind: "histogram" }, from) : item.axes;
    if (!axes || signature(plot, sample) !== axes || (plot.kind === "histogram" && item.gate.shape.type !== "range"))
      return skip(l("Channels or scales differ", "通道或尺度不同"), plot);
    const targetParent = parentPath(sample, plot, compare);
    if (parent === undefined || targetParent === undefined || (compare && parent !== targetParent))
      return skip(l("Population differs or is unavailable", "父群不同或不可用"), plot);

    // Only the destination plot owns its gates. A same-name gate on a
    // different plot is never a replacement candidate.
    if (item.partition && groupNames) {
      if (!workspace.named_partitions)
        return skip(l("Update the analysis engine to paste groups", "更新计算引擎后可粘贴整组门"), plot);
      if (!plot.visible) return skip(l("Show the target plot first", "请先显示目标图"), plot);
      const names = new Set(groupNames);
      const hits = sample.gates.filter(g => names.has(g.name) && (!g.owner_plot_id || g.owner_plot_id === plot.id));
      const key = [sourceKey, plot.population_gate_id, targetParent];
      if (!hits.length) return { sample, plot, action: "add", groupKey: JSON.stringify(key) };

      // Match full groups, including the order of their regions. In particular,
      // never replace an unrelated single gate with one unbounded half.
      const peer = hits.find(g => g.name === item.gate.name);
      const existing = peer && gateForRow(sample, peer);
      if (hits.length !== names.size || new Set(hits.map(g => g.name)).size !== names.size ||
          !existing?.partition || existing.partition.kind !== item.partition.kind ||
          existing.axes !== axes || existing.gate.owner_plot_id !== plot.id ||
          !existing.partitionMembers?.every((m,i) => m.name === groupNames[i]))
        return skip(l("Incomplete or mismatched group", "同名门组不完整或分区不符"), plot);
      if (!writableMembers(sample, existing))
        return skip(l("Protected gate group", "目标门组受保护"), plot);
      if (sameGeometry(existing.gate, item.gate))
        return skip(l("Group is unchanged", "门组已相同"), plot, existing.gate);
      return { sample, plot, gate: existing.gate, action: "replace",
        groupKey: JSON.stringify([...key, groupState(existing)]) };
    }
    const named = sample.gates.filter(g => g.name === item.gate.name && (!g.owner_plot_id || g.owner_plot_id === plot.id));
    if (!named.length) return { sample, plot, action: "add" };
    if (named.length !== 1) return skip(l("Ambiguous gate name", "同名门不唯一"), plot);
    const gate = named[0];
    if (!isGeometricGate(gate) || gate.owner_plot_id !== plot.id || protectedItem(gate))
      return skip(l("Protected or non-geometric gate", "同名门受保护或不是几何门"), plot);
    if (gate.parent_id !== plot.population_gate_id)
      return skip(l("Gate parent does not match plot", "同名门的父群与图不符"), plot, gate);
    const existing = gateForRow(sample, gate);
    if (!existing || existing.partition || existing.axes !== axes ||
        (plot.kind === "histogram" && gate.shape.type !== "range"))
      return skip(l("Gate is unavailable or part of a partition", "同名门不可用或属于分区门"), plot, gate);
    if (gate.polygon_rule !== item.gate.polygon_rule)
      return skip(l("Polygon rules differ", "多边形判定规则不同"), plot, gate);
    if (sameGeometry(gate, item.gate)) return skip(l("Gate is unchanged", "门已相同"), plot, gate);
    return { sample, plot, gate, action: "replace" };
  };
  return [...new Set(ids)].flatMap(id => {
    const s = samples.get(id);
    return s ? [plan(s)] : [];
  });
}
