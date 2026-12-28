import type { ExperimentHierarchy, ExperimentNode, Workspace } from "./types";
import { removalIssue, removalProjectIssue, removeSamples, type Project } from "./sample-removal.ts";

export type BranchRemoval = {
  kind: ExperimentNode["kind"];
  roots: string[];
  nodes: string[];
  ids: string[];
  signature: string;
};

const changed = (zh: boolean) => Error(zh
  ? "样本或实验层级已变更，请重新选择。"
  : "Samples or experiment hierarchy changed. Select again.");

// Rust's project serialization and workspace view use different field orders.
function topology(tree: ExperimentHierarchy | undefined) {
  return tree && JSON.stringify([tree.name, tree.nodes.map(n => [
    n.id, n.parent_id, n.kind, n.name, n.sample_ids, !!n.scope_enabled,
    n.control?.kind, n.control?.kind === "ordinary" ? n.control.source_id : n.control?.specimen_id,
  ])]);
}

// Resolve the entire selection in hierarchy order, including empty branches.
// An ancestor and a selected descendant together count as one removal root.
export function planBranchRemoval(workspace: Workspace, roots: string[], zh: boolean): BranchRemoval {
  if (workspace.ncf_ordinary_restoration || workspace.ncf_spectral_restoration)
    throw Error(zh ? "原始 NCF 只读。" : "Source NCF is read-only.");
  const tree = workspace.experiment_hierarchy;
  if (!tree || !Array.isArray(roots) || !roots.length) throw changed(zh);
  const byId = new Map(tree.nodes.map(n => [n.id, n]));
  const kind = byId.get(roots[0])?.kind;
  const selected = new Set(roots);
  if (!kind || selected.size !== roots.length || byId.size !== tree.nodes.length ||
      roots.some(id => byId.get(id)?.kind !== kind)) throw changed(zh);
  const samples = new Map(workspace.samples.map(s => [s.id, s]));
  const assigned = new Set<string>();
  const top: string[] = [], nodes: string[] = [], ids: string[] = [];
  for (const node of tree.nodes) {
    if (!node.id || (node.kind !== "group" && node.kind !== "specimen") ||
        (node.kind === "group" && node.sample_ids.length)) throw changed(zh);
    for (const id of node.sample_ids) {
      if (!samples.has(id) || assigned.has(id)) throw changed(zh);
      assigned.add(id);
    }
    let covered = false;
    let parent = node.parent_id;
    let depth = 1;
    while (parent !== null) {
      const group = byId.get(parent);
      // The engine enforces ten levels. This also rejects disconnected cycles.
      if (group?.kind !== "group" || ++depth > 10) throw changed(zh);
      if (selected.has(parent)) covered = true;
      parent = group.parent_id;
    }
    const remove = covered || selected.has(node.id);
    if (node.control || node.scope_enabled) {
      if (remove)
        throw Error(zh ? "不能删除对照标本或包含它的组。" : "Cannot delete a control specimen or its group.");
      if (!workspace.explicit_experiment_hierarchy)
        throw Error(zh ? "含对照的旧版项目不支持此操作。" : "Unavailable in legacy projects with controls.");
    }
    if (!remove) continue;
    if (!covered) top.push(node.id);
    nodes.push(node.id);
    for (const id of node.sample_ids) ids.push(id);
  }
  if (assigned.size !== workspace.samples.length) throw changed(zh);
  if (ids.length) {
    const issue = removalIssue(workspace, ids, "delete", zh);
    if (issue) throw Error(issue);
  }
  const signature = JSON.stringify([
    !!workspace.explicit_experiment_hierarchy, topology(tree), ids.map(id => {
      const s = samples.get(id)!;
      return [id, s.sourceName ?? s.name, s.display_name, s.events, s.location?.plate, s.location?.well];
    }),
  ]);
  return { kind, roots: top, nodes, ids, signature };
}

export function branchRemovalIssue(workspace: Workspace, roots: string[], zh: boolean): string | undefined {
  try { planBranchRemoval(workspace, roots, zh); }
  catch (error) { return error instanceof Error ? error.message : changed(zh).message; }
}

function same(a: string[], b: string[]) {
  return Array.isArray(b) && a.length === b.length && a.every((id, i) => id === b[i]);
}

export function removeBranches(
  data: Project, workspace: Workspace, plan: BranchRemoval, ids: string[], zh: boolean,
) {
  // The worker independently recomputes the closure. Never trust node or
  // sample lists copied from an older preview.
  const current = planBranchRemoval(workspace, plan.roots, zh);
  if (current.kind !== plan.kind || current.signature !== plan.signature ||
      !same(current.roots, plan.roots) || !same(current.nodes, plan.nodes) ||
      !same(current.ids, plan.ids) || !same(current.ids, ids)) throw changed(zh);
  const original = data.session?.experiment_hierarchy;
  if (!!original !== !!workspace.explicit_experiment_hierarchy ||
      (original && topology(original) !== topology(workspace.experiment_hierarchy)) ||
      (!original && !ids.length)) throw changed(zh);
  // Deleting an empty specimen must still pass the project source check.
  if (!ids.length) {
    const issue = removalProjectIssue(data, workspace, ids, zh, true);
    if (issue) throw Error(issue);
  }
  const base = ids.length ? removeSamples(data, workspace, ids, "delete", new Map(), zh).project : data;
  const tree = base.session.experiment_hierarchy!;
  const gone = new Set(current.nodes);
  const hierarchy = { ...tree, nodes: tree.nodes.filter(n => !gone.has(n.id)) };
  const project = { ...base, session: { ...base.session, experiment_hierarchy: hierarchy } };
  return { project, removed: current.ids };
}

export function verifyBranchResult(project: Project, view: Workspace, zh: boolean) {
  const session = project.session;
  if (!view.explicit_experiment_hierarchy || view.active_id !== session.active_id ||
      topology(view.experiment_hierarchy) !== topology(session.experiment_hierarchy) ||
      view.samples.some((s,i) => s.compensation_group !== session.samples[i].compensation_group))
    throw changed(zh);
}
