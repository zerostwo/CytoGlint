import type { CompensationState, Sample, Workspace } from "./types";
import type { NamedOrdinaryMatrix } from "./ordinary-specimen-types";
import { descendantNodeIds, sampleIsSpectral } from "./experiment-hierarchy.ts";

export type CompensationClip = { source: string; model: CompensationState; channels: string[] };
// A specimen does not have a source tube. Keep its identity separate even if
// imported sample and hierarchy IDs happen to use the same string.
export type AggregateClip = {
  source?: never;
  specimen: string;
  node: string;
  name: string;
  roster: string;
  aggregate: NamedOrdinaryMatrix;
};
export type CompensationAction = {
  sourceSaved?: boolean;
  specimenLink?: import("./ordinary-tree-links").SpecimenLink;
  kind: "paste" | "link" | "unlink" | "publish" | "unpublish";
  ids: string[];
  source?: string;
  clip?: CompensationClip | AggregateClip;
};
export type CompensationTree = {
  session: object;
  canCopy: (source: string) => boolean;
  copy: (source: string) => Promise<CompensationClip | undefined>;
  open: (action: CompensationAction) => void;
  recover?: (plan: import("./auto-recovery").AutoRecovery) => void;
};
export type TransferMode = "copy" | "independent" | "link" | "unlink" | "publish" | "unpublish";
export type TransferInput = {
  mode: TransferMode;
  target_ids: string[];
  source_id?: string;
  expected_model?: CompensationState;
  specimen_id?: string;
  expected_aggregate?: NamedOrdinaryMatrix;
};
export type TransferChange = { row: string; column: string; before: number | null; after: number | null };
export type TransferRow = {
  sample_id: string;
  channels: { name: string; source: number; target: number | null }[];
  changes: TransferChange[];
  changed_cells: number;
  link_before: string | null;
  link_after: string | null;
  blocked: string | null;
};
export type TransferPreview = { base: string; rows: TransferRow[] };

function conventional(s: Sample) {
  return !s.fcs_detector_spectral && !sampleIsSpectral(s);
}
export function canCopyMatrix(s?: Sample): s is Sample & { compensation_state: CompensationState } {
  return (
    !!s &&
    conventional(s) &&
    s.compensation_state?.method === "compensation" &&
    s.compensation_copy?.can_copy !== false
  );
}
export function matrixClip(s?: Sample): CompensationClip | undefined {
  if (!canCopyMatrix(s)) return;
  return {
    source: s.id,
    model: structuredClone(s.compensation_state),
    channels: s.original_channels.map((c) => c.name),
  };
}
export function clipMatches(clip: CompensationClip, s?: Sample) {
  return (
    canCopyMatrix(s) &&
    s.id === clip.source &&
    s.original_channels.length === clip.channels.length &&
    s.original_channels.every((c, i) => clip.channels[i] === c.name) &&
    JSON.stringify(s.compensation_state) === JSON.stringify(clip.model)
  );
}
export function aggregateClip(w: Workspace, nodeId: string): AggregateClip | undefined {
  const node = w.experiment_hierarchy?.nodes.find(n => n.id === nodeId);
  const control = node?.control;
  if (!node || node.kind !== "specimen" || control?.kind !== "ordinary_specimen") return;
  const owner = w.ordinary_specimens?.find(s => s.id === control.specimen_id);
  if (!owner || owner.config.node_id !== nodeId || !owner.donors.length ||
      owner.config.controls.length !== owner.donors.length) return;
  const roster = new Set(node.sample_ids);
  const samples = new Map(w.samples.map(s => [s.id,s]));
  if (owner.config.universal_negative) {
    const id = owner.config.universal_negative.sample_id;
    if (!roster.delete(id) || !samples.has(id)) return;
  }
  for (const donor of owner.donors) {
    const s = samples.get(donor.sample_id);
    if (!roster.delete(donor.sample_id) || donor.specimen_id !== owner.id ||
        donor.status !== "valid" || donor.error || !canCopyMatrix(s) ||
        s.ordinary_control?.specimen_id !== owner.id || s.ordinary_control.parameter !== donor.parameter ||
        !owner.config.controls.some(c => c.sample_id === s.id && c.parameter === donor.parameter)) return;
  }
  if (roster.size || !owner.aggregate?.parameters.length) return;
  return {
    node: nodeId, specimen: owner.id, name: node.name,
    roster: JSON.stringify(owner.config),
    aggregate: structuredClone(owner.aggregate),
  };
}
export function aggregateClipMatches(w: Workspace, clip: AggregateClip) {
  const current = aggregateClip(w, clip.node);
  return !!current && current.specimen === clip.specimen && current.roster === clip.roster &&
    current.name === clip.name && JSON.stringify(current.aggregate) === JSON.stringify(clip.aggregate);
}
// Only filter out structural non-recipients. An ordinary sample missing even
// one detector must still reach preview and block the entire copy.
export function compensationTargets(w: Workspace, ids: string[], exclude?: string) {
  const controls = new Set(
    w.experiment_hierarchy?.nodes.filter((n) => n.control).flatMap((n) => n.sample_ids),
  );
  const byId = new Map(w.samples.map((s) => [s.id, s]));
  return [...new Set(ids)].filter((id) => {
    const s = byId.get(id);
    return (
      !!s &&
      id !== exclude &&
      !controls.has(id) &&
      !s.compensation_control &&
      !s.ordinary_control &&
      conventional(s)
    );
  });
}
export function copyFreezesFit(s: Sample | undefined, mode: TransferMode) {
  const plan = s?.auto_compensation;
  return !!plan && (mode === "copy" || mode === "independent") &&
    plan.input.controls.some((c) => !plan.manual_parameters.includes(c.parameter));
}

// A source dropdown is irrelevant when disconnecting the selected recipients.
export function sharingSelection(w: Workspace, ids: string[]) {
  const ordinary = new Set(compensationTargets(w, ids));
  const selected = new Set(ids);
  const linked = w.samples.filter((s) =>
    selected.has(s.id) && (s.compensation_source_id || s.ordinary_source)
  ).map((s) => s.id);
  return {
    allOrdinary: ids.length > 0 && ordinary.size === ids.length,
    mixed: ordinary.size > 0 && ordinary.size !== ids.length,
    linked,
  };
}

export function linkState(w: Workspace, ids: string[], source?: string) {
  const eligible = new Set(compensationTargets(w, ids, source));
  const total = eligible.size;
  const linked = w.samples.filter(
    (s) =>
      eligible.has(s.id) &&
      (source ? s.compensation_source_id === source : !!(s.compensation_source_id || s.ordinary_source)),
  ).length;
  return {
    linked,
    total,
    status: !linked ? ("none" as const) : linked === total ? ("all" as const) : ("partial" as const),
  };
}
export function controlScope(w: Workspace, source: string) {
  const s = w.samples.find((s) => s.id === source);
  if (!s?.compensation_control) return [];
  const h = w.experiment_hierarchy;
  if (!w.explicit_experiment_hierarchy)
    return compensationTargets(
      w,
      w.samples.filter((t) => t.compensation_group === s.compensation_group).map((t) => t.id),
      source,
    );
  const control = h?.nodes.find((n) => n.control?.kind === "ordinary" && n.control.source_id === source);
  if (!h || !control) return [];
  const inside = control.parent_id ? descendantNodeIds(h, control.parent_id) : undefined;
  return compensationTargets(
    w,
    h.nodes
      .filter((n) => n.kind === "specimen" && (!inside || inside.has(n.id)))
      .flatMap((n) => n.sample_ids),
    source,
  );
}
export function linkSource(w: Workspace, ids: string[]): string | undefined {
  if (!ids.length) return;
  const byId = new Map(w.samples.map((s) => [s.id, s]));
  const first = byId.get(ids[0]);
  if (!first) return;
  const source = w.explicit_experiment_hierarchy
    ? first.effective_compensation_source_id
    : w.samples.find((s) => s.compensation_control && s.compensation_group === first.compensation_group)
        ?.id;
  const control = source && byId.get(source);
  if (!control || !control.compensation_control || !conventional(control) || !control.compensation_state)
    return;
  const group = new Set(controlScope(w, control.id));
  if (
    ids.every(
      (id) =>
        group.has(id) &&
        (!w.explicit_experiment_hierarchy || byId.get(id)?.effective_compensation_source_id === source),
    )
  )
    return control.id;
}
export function transferInput(w: Workspace, a: CompensationAction, mode: TransferMode): TransferInput {
  if (a.specimenLink) throw Error("Compensation transfer changed. Preview again.");
  const scope = mode === "publish" || mode === "unpublish";
  const target_ids = scope ? [] : a.ids;
  if (!scope && (!a.ids.length || a.ids.length !== new Set(a.ids).size))
    throw Error("Select distinct target samples");
  if (a.clip && "aggregate" in a.clip) {
    if (mode !== "independent" || a.kind !== "paste" || a.source !== undefined ||
        !aggregateClipMatches(w,a.clip) || compensationTargets(w,target_ids).length !== target_ids.length)
      throw Error("Source compensation changed. Copy the matrix again.");
    return { mode, target_ids, specimen_id: a.clip.specimen, expected_aggregate: a.clip.aggregate };
  }
  if (mode === "unlink") return { mode, target_ids };
  const source_id = a.clip?.source ?? a.source;
  const source = w.samples.find((s) => s.id === source_id);
  if (
    !source ||
    !source.compensation_state ||
    !conventional(source) ||
    (a.clip && !clipMatches(a.clip, source))
  )
    throw Error("Compensation source changed. Copy the matrix again.");
  if ((mode === "copy" || mode === "independent") && source.compensation_copy?.can_copy === false)
    throw Error(source.compensation_copy.copy_error ?? "Source sample has no compensation model to copy");
  if (target_ids.includes(source.id)) throw Error("Select distinct target samples");
  return {
    mode,
    source_id: source.id,
    expected_model: a.clip?.model ?? source.compensation_state,
    target_ids,
  };
}
// Match target identities, not UI row positions. The engine determines the
// actual eligible members for a hierarchy publication.
export function checkedTransfer(input: TransferInput, preview: TransferPreview, w: Workspace) {
  const scope = input.mode === "publish" || input.mode === "unpublish";
  const known = new Set(w.samples.map((s) => s.id));
  const targets = new Set(input.target_ids);
  const ids = new Set(preview.rows.map((r) => r.sample_id));
  if (
    !preview.base ||
    ids.size !== preview.rows.length ||
    [...ids].some((id) => !known.has(id) || id === input.source_id) ||
    (!scope && (targets.size !== ids.size || [...ids].some((id) => !targets.has(id))))
  )
    throw Error("Unexpected compensation preview targets");
  if (input.expected_aggregate) {
    const {parameters} = input.expected_aggregate;
    const byId = new Map(w.samples.map(s => [s.id,s]));
    for (const row of preview.rows) {
      if (row.blocked) continue;
      const channels = byId.get(row.sample_id)!.original_channels;
      if (row.link_after !== null || row.channels.length !== parameters.length ||
          row.channels.some((c,i) => c.source !== i || c.name !== parameters[i] ||
            c.target === null || channels[c.target]?.name !== c.name))
        throw Error("Unexpected compensation preview targets");
    }
  }
  return preview;
}
