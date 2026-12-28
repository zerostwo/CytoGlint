import type { Workspace } from "./types";
import { aliasIdentity } from "./channel-aliases.ts";
import { plannedIssue, archivePlatePlans, workListOrder, type BlankRow } from "./plate-plans.ts";
import { splitRows } from "./blank-planning.ts";
import { workLayoutFor, type WorkLayout } from "./work-list.ts";
import { presentationFor, serializePresentation, type Presentation } from "./project-presentation.ts";
import type { PreparedRemoval } from "./removal-transaction.ts";
import type { BranchRemoval } from "./branch-removal.ts";
import { archiveBook, readBook, type ScopeArchive } from "./scope-book.ts";
import { sampleOptionKey } from "./report-preferences.ts";
import { archiveReports, readReports, type ArchivedReports } from "./report-library.ts";
import type { archiveFits } from "./fit-archive.ts";
import type { AppliedOverlay } from "./overlay-workspace";

// Match ownership by ID, including a not-yet-created specimen under a group.
// An unplaced row at the file root may have the same name as a removed one.
export function branchBlanks(rows: BlankRow[], plan: BranchRemoval, before?: Workspace) {
  const nodes = new Set(plan.nodes);
  const kinds = new Map(before?.experiment_hierarchy?.nodes.map(n => [n.id, n.kind]));
  return rows.filter(row => {
    const owner = row.specimen_id ?? row.parent_id;
    // Imported reservations with an obsolete node kind display as orphans.
    // They must not be swept up in a later deletion using that node ID.
    return owner !== undefined && nodes.has(owner) &&
      (!before || kinds.get(owner) === (row.specimen_id ? "specimen" : "group"));
  });
}

type FitArchive = NonNullable<ReturnType<typeof archiveFits>>;
type OverlayRow = { sample: string; value: AppliedOverlay };

export function branchImpact(saved: Presentation | undefined, plan: BranchRemoval) {
  const gone = new Set(plan.ids);
  const keys = new Set([...plan.nodes, ...plan.ids.map(sampleOptionKey)]);
  const reports = new Set<string>();
  let layers = 0, blockedOverlay = false, links = 0, tables = 0;
  const fits = (saved?.fits as FitArchive | undefined)?.rows.filter(r => gone.has(r.input.sample_id)).length ?? 0;
  for (const {sample, value} of (saved?.overlays as OverlayRow[] | undefined) ?? []) {
    if (gone.has(sample)) continue;
    const kept = value.layers.filter(layer => !gone.has(JSON.parse(layer.id)[0]));
    layers += value.layers.length - kept.length;
    if (!kept.some(layer => layer.visible)) blockedOverlay = true;
  }
  for (const {id, layout} of (saved?.reports as ArchivedReports | undefined)?.items ?? []) {
    if (gone.has(id)) reports.add(sampleOptionKey(id));
    else if (gone.size) tables += layout.pages.flat().filter(item => item.kind === "table").length;
  }
  const scopes = saved?.scopeReports as ScopeArchive | undefined;
  for (const {key, options} of scopes?.rules ?? []) {
    if (keys.has(key)) reports.add(key);
    else links += options.selection?.plots?.filter(plot => gone.has(JSON.parse(plot)[0])).length ?? 0;
  }
  for (const {id, layout} of scopes?.manual?.items ?? []) {
    if (keys.has(id)) reports.add(id);
    else for (const item of layout.pages.flat()) {
      if (item.ownerId && gone.has(item.ownerId)) links++;
      else if (gone.size && item.kind === "table") tables++;
    }
  }
  return { reports: reports.size, fits, layers, links, tables, blockedOverlay };
}

// Recipes share a dictionary of source signatures. Unused signatures can
// invalidate the entire archive on restore, including fits on surviving tubes.
function retainedFits(saved: FitArchive, gone: Set<string>) {
  const rows = saved.rows.filter(row => !gone.has(row.input.sample_id));
  if (!rows.length) return;
  const refs = new Map<number, number>();
  for (const row of rows) {
    if (!refs.has(row.source)) refs.set(row.source, refs.size);
    row.source = refs.get(row.source)!;
  }
  return { ...saved, sources: Array.from(refs.keys(), i => saved.sources[i]), rows };
}

// This is a new, locally generated presentation, never unvalidated imported JSON.
// Keep the same bound identities for every surviving plot and refresh the channel
// alias binding after an event count changes. No stored fit result is reused.
export function removalPresentation(
  before: Workspace, prepared: PreparedRemoval, saved: Presentation | undefined,
  pending: BlankRow[], layout: WorkLayout, zh: boolean, branches?: BranchRemoval,
) {
  const { workspace: next, blanks, removed } = prepared;
  const gone = new Set(removed);
  const live = new Map(next.samples.map(s => [s.id,s]));
  const l = (en: string, cn: string) => zh ? cn : en;
  if (blanks.length) {
    const problem = plannedIssue(next, blanks, l, pending);
    if (problem) throw Error(problem);
  }
  const dropped = new Set(branches ? branchBlanks(pending, branches, before) : []);
  const rows = pending.filter(row => !dropped.has(row)).map(row => {
    if (!row.follow || !gone.has(row.follow.source)) return row;
    const {follow: _, ...other} = row;
    return other;
  });
  const anchors = new Map(layout.before);
  // Preserve the position of a surviving pending row whose insertion anchor
  // disappears. One reverse walk also handles runs of adjacent deleted tubes.
  const successors = new Map<string,string>();
  let successor: string | undefined;
  for (let i = before.samples.length - 1; i >= 0; i--) {
    const id = before.samples[i].id;
    if (live.has(id)) successor = id;
    else if (successor) successors.set(id, successor);
  }
  for (const [id, ref] of anchors) {
    const nextRef = successors.get(ref);
    if (nextRef) anchors.set(id, nextRef);
  }
  for (const [i,blank] of blanks.entries()) {
    const following = successors.get(removed[i]);
    if (following) anchors.set(blank.id, following);
    rows.push(blank);
  }
  const {plate,tree} = splitRows(rows);
  // Each section has a separate, versioned reader in restoreView.
  const data = structuredClone(saved ?? {}) as Record<string, any>;
  delete data.version;
  delete data.samples;
  const keep = (item: {sample: string}) => live.has(item.sample);
  if (data.channelAliases) {
    data.channelAliases.rows = data.channelAliases.rows
      .filter((r: {id:string}) => live.has(r.id))
      .map((r: {id:string}) => ({...r, identity: aliasIdentity(live.get(r.id)!)}));
    if (!data.channelAliases.rows.length) delete data.channelAliases;
  }
  for (const [section, entries] of [
    ["appearance","plots"],["gateStyles","gates"],["gateStyles","priorities"],
    ["plotStats","tables"],["fitViews","rows"]
  ]) if (data[section]) data[section][entries] = data[section][entries].filter(keep);
  for (const key of ["labels","volumes","overlays","eventWindows"]) if (data[key]) data[key] = data[key].filter(keep);
  const reportIssue = l("Unable to verify saved reports.", "无法核对已保存报告。");
  if (data.scopeReports && (gone.size || branches)) {
    // Read against the old roster before publishing against the new one.
    // archiveBook removes absent scopes, rebuilds shared pictures and marks
    // unavailable page items explicitly. Never retarget table bindings.
    const { docs, skipped } = readBook(before, data.scopeReports);
    if (skipped) throw Error(reportIssue);
    for (const { options } of docs.values()) {
      const selection = options.selection;
      if (selection?.plots)
        selection.plots = selection.plots.filter(key => !gone.has(JSON.parse(key)[0]));
    }
    data.scopeReports = archiveBook(next, docs);
  }
  if (gone.size) {
    if (data.reports?.pictures) {
      const { docs, skipped } = readReports(before, data.reports);
      if (skipped) throw Error(reportIssue);
      data.reports = archiveReports(next, docs);
    } else if (data.reports) {
      data.reports.items = data.reports.items.filter((r:{id:string}) => live.has(r.id));
      if (!data.reports.items.length) delete data.reports;
    }
    if (data.fits) data.fits = retainedFits(data.fits, gone);
    for (const row of data.overlays ?? []) {
      const layers = row.value.layers.filter((layer:{id:string}) => live.has(JSON.parse(layer.id)[0]));
      if (!layers.some((layer:{visible:boolean}) => layer.visible))
        throw Error(l("Show another overlay layer before removing this sample.", "请先在叠图中显示其他图层，再删除此样本。"));
      row.value.layers = layers;
    }
  }
  const result = presentationFor(next, {
    ...data,
    platePlans: plate.length ? archivePlatePlans(plate) : undefined,
    blankSamples: tree.length ? archivePlatePlans(tree) : undefined,
    workListOrder: tree.length ? workListOrder(rows) : undefined,
    workListLayout: workLayoutFor(next,rows,{before:anchors,numbers:layout.numbers}),
  });
  if (result) serializePresentation(result);
  return result;
}
