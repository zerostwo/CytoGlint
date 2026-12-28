import type { Sample } from "./types";
import type { ControlGateGroup, ControlGateInput, ControlGateProposal } from "./control-gate-types";

// A template, a sample role or a gate named "Positive" cannot identify the
// original detector, pulse family or inspection plots. Use engine provenance.
export function ordinaryPlotGroups(sample: Sample) {
  return (sample.control_gate_groups ?? []).filter(
    ({ id, input, positive_gate_id, negative_gate_id }) =>
      id &&
      input.sample_id === sample.id &&
      (input.purpose ?? "ordinary") === "ordinary" &&
      (input.spectral_profile?.kind ?? "generic") === "generic" &&
      input.source_parameter &&
      positive_gate_id &&
      negative_gate_id,
  );
}

export function preferredPlotGroup(sample: Sample, groups: ControlGateGroup[]) {
  return (
    groups.find((g) => sample.active_plot_id && g.plot_ids.includes(sample.active_plot_id)) ??
    groups.find((g) => g.manual_gate_ids.length > 0) ??
    groups[0]
  );
}

export function resetRequest(group: ControlGateGroup): ControlGateInput {
  return { ...group.input, regenerate_group_id: group.id };
}

const same = (a?: string[] | null, b?: string[] | null) =>
  (a?.length ?? 0) === (b?.length ?? 0) && (!a || a.every((value, i) => b?.[i] === value));

export function resetIssue(sample: Sample, group: ControlGateGroup, proposal: ControlGateProposal) {
  const { input, main, stain, input_events, parent_events, negative_events, positive_events } = proposal;
  const original = group.input;
  if (
    input.regenerate_group_id !== group.id ||
    input.sample_id !== sample.id ||
    input.source_parameter !== original.source_parameter ||
    proposal.resolved_source !== original.source_parameter ||
    (input.purpose ?? "ordinary") !== "ordinary" ||
    (input.spectral_profile?.kind ?? "generic") !== "generic" ||
    input.mode !== original.mode ||
    input.shared_negative !== original.shared_negative ||
    !same(input.inspection_parameters, original.inspection_parameters) ||
    !same(group.scatter_channels, proposal.scatter_channels) ||
    input_events !== sample.events ||
    parent_events > input_events ||
    [parent_events, negative_events, positive_events].some(
      (n) => !Number.isSafeInteger(n) || n < 0 || n > parent_events,
    )
  )
    return "mismatch";
  // The generator can fall back to the current manual geometry when fitting
  // fails. Applying that fallback as a "reset" would clear the manual flags.
  if (
    group.scatter_channels &&
    (main.status !== "fitted" ||
      !main.raw_vertices ||
      main.raw_vertices.length < 3 ||
      main.raw_vertices.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y)))
  )
    return "scatter";
  if (
    stain.status !== "fitted" ||
    [stain.negative, stain.positive].some(
      (r) => !r || !Number.isFinite(r[0]) || !Number.isFinite(r[1]) || r[0] >= r[1],
    )
  )
    return "stain";
}
