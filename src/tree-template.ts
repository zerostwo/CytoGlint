import type { Sample, Workspace } from "./types";
import { isGeometricGate, isLogicalGate } from "./types";
import { descendantNodeIds } from "./experiment-hierarchy";
import type { TreeSelection } from "./experiment-hierarchy";

export function treeSampleIds(workspace: Workspace, target: TreeSelection, selected: string[]) {
  if (target.kind === "sample") return selected.includes(target.id) ? selected : [target.id];
  if (target.kind === "root") return workspace.samples.map((s) => s.id);
  const hierarchy = workspace.experiment_hierarchy;
  if (target.kind !== "node" || !hierarchy) return [];
  const inside = descendantNodeIds(hierarchy, target.id);
  return hierarchy.nodes.filter((n) => inside.has(n.id)).flatMap((n) => n.sample_ids);
}

export function selectTreeSamples(
  order: string[],
  current: string[],
  id: string,
  anchor: string | undefined,
  shift: boolean,
  toggle: boolean,
) {
  const start = anchor ? order.indexOf(anchor) : -1,
    end = order.indexOf(id);
  if (shift && start >= 0 && end >= 0) {
    const range = order.slice(Math.min(start, end), Math.max(start, end) + 1);
    return toggle ? [...new Set([...current, ...range])] : range;
  }
  if (toggle) return current.includes(id) ? current.filter((x) => x !== id) : [...current, id];
  return [id];
}

function ordinary(s: Sample) {
  return (
    !s.control_gate_groups?.length &&
    !s.spectral_control &&
    !s.ordinary_control &&
    !s.compensation_control &&
    !s.auto_compensation &&
    !s.reference_spectra &&
    !s.plots.some((p) => p.kind === "spectrum")
  );
}

export function templateEligible(s: Sample) {
  return (
    ordinary(s) &&
    !!s.plots.length &&
    s.gates.every(
      (gate) =>
        isLogicalGate(gate) || (isGeometricGate(gate) && gate.dynamic_axes !== false && !!gate.owner_plot_id),
    )
  );
}

// Mirrors apply_template's name matching. Rust rechecks every target atomically.
// Do not silently skip an incompatible sample in a user-selected batch.
export function incompatibleTarget(source: Sample, target: Sample, zh: boolean): string | undefined {
  if (source.id === target.id || !ordinary(target)) return zh ? "不可用的目标样本" : "Unsupported target";
  const indices = new Set<number>();
  source.post_gain?.forEach((gain, i) => {
    if (gain !== 1) indices.add(i);
  });
  source.plots.forEach((p) => {
    indices.add(p.settings.x);
    indices.add(p.settings.y);
    Object.keys(p.logicle_settings ?? {}).forEach((i) => indices.add(Number(i)));
  });
  source.gates.filter(isGeometricGate).forEach((g) => {
    indices.add(g.x);
    indices.add(g.y);
  });
  for (const index of indices) {
    const name = source.channels[index]?.name;
    const matches = target.channels.flatMap((c, i) => (c.name === name ? [i] : []));
    const i = matches[0];
    if (
      !name ||
      source.channels.filter((c) => c.name === name).length !== 1 ||
      matches.length !== 1 ||
      target.unavailable_channels?.[i] ||
      (i >= target.original_channels.length &&
        target.native_parameter_visibility &&
        !target.native_parameter_visibility[name]?.available)
    )
      return (
        (zh ? "通道缺失、重名或不可用" : "Missing, ambiguous or unavailable channel") +
        " · " +
        (name ?? index)
      );
  }
}
