import type { ExperimentHierarchy, Sample, Workspace } from "./types";
import { isGeometricGate, isLogicalGate } from "./types.ts";
import { duplicateKeywords } from "./blank-planning.ts";
import { maxRows, plannedIssue, type BlankRow } from "./plate-plans.ts";
import { maxNote, noteChanges, savedNotes } from "./sample-annotations.ts";
import { parseTemplate, type AnalysisTemplate } from "./template-file.ts";

type Mode = "delete" | "clear";
type SerializedSample = Pick<Sample, "id" | "compensation_group"> & Partial<Sample> & {
  original: { name: string; column_bits: number[][]; metadata: Record<string, string> };
  legacy_working?: boolean;
  fcs_spectral_basis?: unknown;
  fcs_unmixed_basis?: unknown;
  declared_spectral_channels?: unknown[];
};
export type Project = {
  format: "flowforge-project";
  version: number;
  session: {
    active_id: string | null;
    samples: SerializedSample[];
    next_id: number;
    experiment_hierarchy?: ExperimentHierarchy;
    ordinary_specimens?: unknown[];
    spectral_specimens?: unknown[];
  };
};

const stale = (zh: boolean) => zh
  ? "样本或实验层级已变更，请重新选择。"
  : "Samples or experiment hierarchy changed. Select again.";
const protectedMessage = (zh: boolean) => zh
  ? "选中了对照、关联补偿或光谱样本。请先检查依赖。"
  : "A control, linked compensation or spectral sample is selected. Check its dependencies first.";
const readOnly = (zh: boolean) => zh ? "原始 NCF 只读。" : "Source NCF is read-only.";
const label = (zh: boolean) => (en: string, cn: string) => zh ? cn : en;

// Ordinary donor pools, spectral owners and negative controls are not always
// tagged as controls on the sample itself. Inspect live configurations, never
// audit logs, matrix labels, arbitrary event metadata or historical snapshots.
function usesSelection(value: unknown, ids: Set<string>, field = ""): boolean {
  if (typeof value === "string")
    return /(^|_)sample_id$|^(sample_order|explicit_empty_active_samples|qc_backgrounds)$/.test(field)
      && ids.has(value);
  if (Array.isArray(value)) return value.some(entry => usesSelection(entry, ids, field));
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, entry]) =>
    (["samples", "control_materials", "qc_sources", "qc_background_families", "recipients"].includes(field)
      && ids.has(key)) || usesSelection(entry, ids, key));
}

function dependencies(
  scope: {
    ordinary_specimens?: unknown[];
    spectral_specimens?: unknown[];
    samples: Partial<Sample>[];
    experiment_hierarchy?: ExperimentHierarchy;
  },
  ids: Set<string>,
) {
  if (usesSelection(scope.ordinary_specimens, ids) || usesSelection(scope.spectral_specimens, ids)) return true;
  if (scope.experiment_hierarchy?.nodes.some(n => n.control && (
    n.sample_ids.some(id => ids.has(id)) || (n.control.kind === "ordinary" && ids.has(n.control.source_id))
  ))) return true;
  return scope.samples.some(s =>
    (!!s.compensation_source_id && ids.has(s.compensation_source_id)) ||
    usesSelection(s.auto_compensation?.input, ids) ||
    usesSelection(s.reference_spectra?.input, ids) ||
    (!!s.id && ids.has(s.id) && (
      s.ordinary_control || s.ordinary_source || s.spectral_control || s.compensation_control ||
      s.compensation_source_id || s.auto_compensation || s.reference_spectra || s.control_gate_groups?.length ||
      s.fcs_detector_spectral || s.fcs_only_unmixed || s.plots?.some(p => p.kind === "spectrum") ||
      (s.compensation_state && s.compensation_state.method !== "compensation")
    )));
}

export function removalIssue(workspace: Workspace, ids: string[], mode: Mode, zh: boolean) {
  const targets = new Set(ids), l = label(zh);
  if (!ids.length || targets.size !== ids.length || (mode !== "delete" && mode !== "clear")) return stale(zh);
  if (workspace.ncf_ordinary_restoration || workspace.ncf_spectral_restoration) return readOnly(zh);
  const selected = workspace.samples.filter(s => targets.has(s.id));
  if (selected.length !== ids.length || selected.some(s => !s.events)) return stale(zh);
  if (dependencies(workspace, targets)) return protectedMessage(zh);
  if (mode === "clear") {
    if (ids.length > maxRows) return l("Up to 4,096 pending samples.", "最多可预排 4,096 管。");
    if (selected.some(s => (!s.plots.length && (s.gates.length || s.post_gain)) ||
        s.gates.some(g => !isGeometricGate(g) && !isLogicalGate(g))))
      return l("These plots or gates cannot be saved as a template.", "该图或门无法保留为预排模板。");
  }
}

// The worker receives its own newly exported session. Its original column
// arrays are immutable and shared by the candidate until import_project.
export function removalProjectIssue(
  value: unknown, workspace: Workspace | undefined, ids: string[], zh: boolean,
  allowEmptyBranch = false,
) {
  const p = value as Project, session = p?.session, targets = new Set(ids);
  if (p?.format !== "flowforge-project" || !Number.isSafeInteger(p.version) ||
      !Array.isArray(session?.samples) || !Number.isSafeInteger(session.next_id) || (!ids.length && !allowEmptyBranch) ||
      ids.length !== targets.size || new Set(session.samples.map(s => s.id)).size !== session.samples.length ||
      session.samples.filter(s => targets.has(s.id)).length !== targets.size) return stale(zh);
  if (workspace && (workspace.active_id !== session.active_id ||
      workspace.samples.length !== session.samples.length ||
      workspace.samples.some((s, i) => s.id !== session.samples[i].id))) return stale(zh);
  if (session.samples.some(s => Object.keys(s.original.metadata).some(k =>
      /^[$#]?FLOWFORGE_NCF_/i.test(k.trim())))) return readOnly(zh);
  if (dependencies(session, targets)) return protectedMessage(zh);
  for (const [index,s] of session.samples.entries()) {
    if (!targets.has(s.id)) continue;
    const current = workspace?.samples[index];
    if (current && ((current.sourceName ?? current.name) !== s.original.name ||
        (s.display_name ?? null) !== (current.display_name ?? null) ||
        !s.original.column_bits?.length || s.original.column_bits.some(c => c.length !== current.events)))
      return stale(zh);
    if (s.legacy_working || s.fcs_spectral_basis || s.fcs_unmixed_basis || s.declared_spectral_channels?.length ||
        Object.entries(s.original.metadata).some(([name,v]) => {
          const k = name.trim().toUpperCase().replace(/^[$#]/,"");
          return ["NCSPECTRA","NCSPECTRAINFO","SPECTRALMATRIX","UNMIXINGMATRIX"].includes(k) ||
            (k === "NCUNMIXMETHOD" && !["0","CompensationMatrix"].includes(v.trim()));
        })) return protectedMessage(zh);
  }
}

function reserve(
  s: Sample, owner: string, template: AnalysisTemplate | undefined, zh: boolean,
): BlankRow {
  const { keywords } = duplicateKeywords(s);
  const copy = template && parseTemplate(JSON.stringify(template));
  if (s.plots.length && (!copy?.labels || copy.version === 3 ||
      copy.plots.length !== s.plots.length || copy.gates.length !== s.gates.length ||
      copy.channels.some(name => !s.channels.some(c => c.name === name)) ||
      copy.plots.some((p,i) => p.name !== s.plots[i].name)))
    throw Error(stale(zh));
  const info = {
    id: crypto.randomUUID(),
    name: s.display_name ?? s.name,
    specimen_id: owner,
    ...(s.annotations?.note ? { note: s.annotations.note } : {}),
    ...(Object.keys(keywords).length ? { keywords } : {}),
    ...(copy ? { template: copy } : {}),
  };
  return s.location ? { ...info, location: { ...s.location } } : { ...info, unplaced: true };
}

export function removeSamples(
  value: unknown, workspace: Workspace, ids: string[], mode: Mode,
  templates: ReadonlyMap<string, AnalysisTemplate>, zh: boolean,
) {
  const error = removalIssue(workspace, ids, mode, zh) || removalProjectIssue(value, workspace, ids, zh);
  if (error) throw Error(error);
  const project = value as Project;
  const session = project.session, implicit = !session.experiment_hierarchy;
  const tree = session.experiment_hierarchy ?? workspace.experiment_hierarchy;
  if (!tree || workspace.explicit_experiment_hierarchy === implicit) throw Error(stale(zh));
  if (implicit && tree.nodes.some(n => n.control)) throw Error(protectedMessage(zh));
  const targets = new Set(ids);
  const owners = new Map(tree.nodes.flatMap(n => n.sample_ids.map(id => [id, n] as const)));
  if (owners.size !== session.samples.length || session.samples.some(s => !owners.has(s.id)))
    throw Error(stale(zh));
  const hierarchy = {
    ...tree,
    nodes: tree.nodes.map(n => ({ ...n, sample_ids: n.sample_ids.filter(id => !targets.has(id)) })),
  };
  // An implicit legacy tree is renumbered when a whole group disappears.
  // Materialize it once so saved specimen IDs and other reservations survive.
  const retained = <T extends { id: string; compensation_group: string }>(samples: T[]) =>
    samples.filter(s => !targets.has(s.id)).map(s => implicit
      ? { ...s, compensation_group: "scope:" + (owners.get(s.id)?.parent_id ?? "root") }
      : s);
  const samples = retained(workspace.samples);
  const previous = workspace.samples.findIndex(s => s.id === workspace.active_id);
  const active = samples.find(s => s.id === workspace.active_id) ??
    workspace.samples.slice(previous + 1).find(s => !targets.has(s.id)) ?? samples.at(-1);
  const active_id = active?.id ?? null;
  // Projection used for remapping only. Installation always uses the complete
  // fresh view returned by the engine, never plot data from the previous tube.
  const next: Workspace = {
    ...workspace, active_id, samples, experiment_hierarchy: hierarchy, explicit_experiment_hierarchy: true,
    plots: active?.plots ?? [], active_plot_id: active?.active_plot_id ?? null, gates: active?.gates ?? [],
    selected_gate: null, statistics: [], plot_views: [], plot: null,
  };
  const removed = [...ids], blanks: BlankRow[] = [];
  if (mode === "clear") {
    const byId = new Map(workspace.samples.map(s => [s.id,s]));
    for (const id of removed)
      blanks.push(reserve(byId.get(id)!, owners.get(id)!.id, templates.get(id), zh));
    const conflict = plannedIssue(next, blanks, label(zh));
    if (conflict) throw Error(conflict);
  }
  return {
    next, removed, blanks,
    project: {
      format: project.format,
      version: Math.max(15, project.version),
      session: { ...session, active_id, experiment_hierarchy: hierarchy, samples: retained(session.samples) },
    },
  };
}

type NotesEngine = {
  dispatch(command: string, payload: string): string;
  export_project(): string;
  import_project(text: string): string;
};

// Notes belong to the replacement sample, not its incoming FCS metadata.
// WASM slots reject unknown keys. Send only native slot fields and restore
// all carried notes in one checked command before publishing the new view.
export function withPlannedNotes(
  engine: NotesEngine, rows: BlankRow[], fill: (slots: BlankRow[]) => Workspace,
): Workspace {
  if (!rows?.some(r => r.note !== undefined)) return fill(rows);
  const slots = rows.map(({ note, ...slot }) => {
    if (note !== undefined && (typeof note !== "string" || note.length > maxNote || note.includes("\0")))
      throw Error("Invalid sample note");
    return slot;
  });
  const original = engine.export_project();
  const loaded = fill(slots); // Native batch validation is already transactional.
  try {
    const added = loaded.samples.slice(-rows.length);
    if (added.length !== rows.length ||
        added.some((s,i) => s.display_name !== rows[i].name))
      throw Error("Planned sample order changed");
    const subjects = added.map(sample => ({ sample }));
    const drafts = savedNotes(subjects);
    added.forEach((s,i) => {
      const note = rows[i].note;
      if (note) drafts.get(s.id)!.note = note;
    });
    const changes = noteChanges(subjects, drafts);
    if (!changes.length) return loaded;
    const updated = JSON.parse(engine.dispatch("set_sample_annotations", JSON.stringify({ changes })));
    // Keep the receipt for anyone reviewing inherited compensation.
    return { ...loaded, ...updated };
  } catch (error) {
    engine.import_project(original);
    throw error;
  }
}
