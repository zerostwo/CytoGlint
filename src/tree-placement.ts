import type { Workspace, ExperimentNode, ExperimentHierarchy } from "./types";
import { specimenForSample, type TreeSelection } from "./experiment-hierarchy.ts";
import { planTreeMove, type TreeOperationResult } from "./tree-operations.ts";
import type { BlankRow } from "./plate-plans";

export type Item = Extract<TreeSelection, { kind: "node" | "sample" }>;
export type Position = { item: Item; parent: string | null; index: number };
export type Edge = "before" | "after";
const sameLabel = (a: string, b: string) =>
  a.trim().normalize("NFC").toUpperCase() === b.trim().normalize("NFC").toUpperCase();
export function labelIssue(
  h: ExperimentHierarchy,
  kind: ExperimentNode["kind"],
  parent: string | null,
  value: string,
  editing?: ExperimentNode,
  planned: BlankRow[] = [],
) {
  const name = value.trim();
  if (!name || (editing?.parent_id === parent && editing?.name === name)) return "empty";
  if (
    /[\u0000-\u001f\u007f-\u009f]/.test(name) ||
    ([...(editing?.name ?? "")].length <= 32 && [...name].length > 32)
  )
    return "invalid";
  if (
    h.nodes.some(
      (n) => n.id !== editing?.id && n.kind === kind && n.parent_id === parent && sameLabel(n.name, name),
    )
  )
    return "duplicate";
  if (
    kind === "specimen" &&
    planned.some(
      (r) =>
        !r.specimen_id &&
        (r.parent_id ?? null) === parent &&
        r.specimen_name &&
        sameLabel(r.specimen_name, name),
    )
  )
    return "pending";
}
export function labelMessage(issue: ReturnType<typeof labelIssue>, zh: boolean) {
  if (issue === "invalid")
    return zh ? "名称限 1–32 个字符，不能包含控制字符。" : "Use 1–32 characters without control characters.";
  if (issue === "duplicate") return zh ? "此位置已存在同名节点。" : "This name is already in use here.";
  if (issue === "pending")
    return zh ? "此名称已用于待导入标本。" : "A pending specimen already uses this name.";
}
// A new group consumes one extra level before its contained specimen.
export function fitsSpecimen(h: ExperimentHierarchy, parent: string | null, createGroup = false) {
  let depth = createGroup ? 2 : 1;
  while (parent !== null) {
    const n = h.nodes.find((n) => n.id === parent && n.kind === "group");
    if (!n || ++depth > 10) return false;
    parent = n.parent_id;
  }
  return true;
}
export function commonParent(h: ExperimentHierarchy, ids: string[]) {
  const parents = new Set(ids.map((id) => specimenForSample(h, id)?.parent_id ?? null));
  return parents.size === 1 ? [...parents][0] : null;
}
function siblings(h: ExperimentHierarchy, item: Item) {
  if (item.kind === "sample") {
    const n = specimenForSample(h, item.id);
    return n && { ids: n.sample_ids, offset: 0, parent: n.id };
  }
  const n = h.nodes.find((s) => s.id === item.id);
  if (!n) return;
  const group = h.nodes.filter((s) => s.parent_id === n.parent_id);
  // The worker takes absolute sibling indices, with specimens before groups.
  return {
    ids: group.filter((s) => s.kind === n.kind).map((s) => s.id),
    offset: n.kind === "group" ? group.filter((s) => s.kind === "specimen").length : 0,
    parent: n.parent_id,
  };
}
export function adjacent(h: ExperimentHierarchy, item: Item, step: -1 | 1): Position | undefined {
  const group = siblings(h, item);
  if (!group) return;
  const i = group.ids.indexOf(item.id);
  if (i < 0 || !group.ids[i + step]) return;
  return { item, parent: group.parent, index: i + step + group.offset };
}
export function insertion(h: ExperimentHierarchy, item: Item, to: Item, edge: Edge): Position | undefined {
  if (item.kind !== to.kind || item.id === to.id) return;
  const group = siblings(h, item);
  if (!group) return;
  const from = group.ids.indexOf(item.id),
    at = group.ids.indexOf(to.id);
  if (from < 0 || at < 0) return;
  const index = at + Number(edge === "after") - Number(from < at);
  if (index === from) return;
  return { item, parent: group.parent, index: index + group.offset };
}
// Dragging to an edge in a different parent inserts beside the target. The
// destination index counts specimens before groups, just like move_node. A
// pending specimen consumes a level even before it appears in the engine.
export function branchInsertion(
  h: ExperimentHierarchy, item: Item, to: Item, edge: Edge, planned: BlankRow[],
): Position | undefined {
  if (item.kind !== "node" || to.kind !== "node") return;
  const nodes = new Map(h.nodes.map(n => [n.id, n]));
  const source = nodes.get(item.id), target = nodes.get(to.id);
  if (!source || !target || source.kind !== target.kind || source.parent_id === target.parent_id) return;
  const parent = target.parent_id;
  if (labelIssue(h, source.kind, parent, source.name, source, planned)) return;
  let depth = 0;
  for (let id = parent; id !== null;) {
    const node = nodes.get(id);
    if (!node || node.kind !== "group" || id === source.id || ++depth >= 10) return;
    id = node.parent_id;
  }
  const pending = new Set(planned.map(row => row.parent_id).filter(Boolean));
  const moved = new Set([source.id]);
  let level = [source];
  while (level.length) {
    ++depth;
    if (depth > 10 || level.some(n => n.control || n.scope_enabled || (depth === 10 && pending.has(n.id)))) return;
    level = h.nodes.filter(n => n.parent_id !== null && moved.has(n.parent_id) && !moved.has(n.id));
    for (const n of level) moved.add(n.id);
  }
  const group = siblings(h, to);
  if (!group) return;
  const index = group.ids.indexOf(to.id);
  if (index < 0) return;
  return { item, parent, index: index + Number(edge === "after") + group.offset };
}

export function treeEdge(y: number, height: number): Edge | undefined {
  const boundary = Math.min(7, height * 0.27);
  return y >= 0 && y < boundary ? "before" : y <= height && y > height - boundary ? "after" : undefined;
}
type ReadBridge = { initialize: () => Promise<Workspace> };
type SampleBridge = ReadBridge & {
  organizeSamples: (input: {
    rows: { sample_id: string; new_specimen: string }[];
    parent_id: string | null;
  }) => Promise<Workspace>;
};
type GroupBridge = ReadBridge & {
  createExperimentNode: (input: {
    kind: "group";
    name: string;
    parent_id: string | null;
  }) => Promise<Workspace>;
  moveExperimentNode: (id: string, parent: string | null) => Promise<Workspace>;
  openMainCompensationDraft: (id: string) => Promise<{ base: string }>;
  undoCompensation: () => Promise<Workspace>;
};
function added(
  before: ExperimentHierarchy,
  after: ExperimentHierarchy | undefined,
  kind: ExperimentNode["kind"],
  parent: string | null,
  name: string,
) {
  if (!after || after.nodes.length !== before.nodes.length + 1) return;
  const ids = new Set(before.nodes.map((n) => n.id));
  const node = after.nodes.find((n) => !ids.has(n.id));
  if (node?.kind === kind && !node.control && node.parent_id === parent && node.name === name) return node;
}
function sameMembership(a: ExperimentHierarchy, b: ExperimentHierarchy) {
  const map = new Map(a.nodes.map((n) => [n.id, n]));
  return (
    a.name === b.name &&
    a.nodes.length === b.nodes.length &&
    b.nodes.every((n) => {
      const m = map.get(n.id);
      return (
        m &&
        m.name === n.name &&
        m.kind === n.kind &&
        n.parent_id === m.parent_id &&
        !!n.scope_enabled === !!m.scope_enabled &&
        JSON.stringify(n.control) === JSON.stringify(m.control) &&
        JSON.stringify(n.sample_ids) === JSON.stringify(m.sample_ids)
      );
    })
  );
}
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
export type PlacementResult = TreeOperationResult & { created?: string };
export async function newSpecimen(
  w: Workspace,
  ids: string[],
  parent: string | null,
  name: string,
  bridge: SampleBridge,
): Promise<PlacementResult> {
  const h = w.experiment_hierarchy,
    plan = planTreeMove(w, ids);
  if (
    !h ||
    w.can_undo_organization === undefined ||
    (plan.problem && plan.problem !== "empty") ||
    new Set(ids).size !== ids.length ||
    !fitsSpecimen(h, parent) ||
    labelIssue(h, "specimen", parent, name)
  )
    throw Error("Invalid new specimen destination");
  const matches = (v: Workspace) => {
    const n = added(h, v.experiment_hierarchy, "specimen", parent, name);
    if (!n || v.active_id !== w.active_id || !v.experiment_hierarchy) return;
    const set = new Set(ids);
    const nodes = h.nodes.map((m) => ({ ...m, sample_ids: m.sample_ids.filter((id) => !set.has(id)) }));
    nodes.push({ ...n, sample_ids: ids });
    return sameMembership({ ...h, nodes }, v.experiment_hierarchy) ? n.id : undefined;
  };
  try {
    const workspace = await bridge.organizeSamples({
      parent_id: parent,
      rows: ids.map((sample_id) => ({ sample_id, new_specimen: name })),
    });
    const created = matches(workspace);
    if (created) return { workspace, created };
    throw Error("Unexpected specimen after move");
  } catch (error) {
    const workspace = await bridge.initialize(),
      created = matches(workspace);
    return created
      ? { workspace, created }
      : {
          workspace,
          error: message(error),
          restored: !!workspace.experiment_hierarchy && sameMembership(h, workspace.experiment_hierarchy),
        };
  }
}
export function canGroup(w: Workspace, node: ExperimentNode) {
  return (
    node.kind === "specimen" &&
    !node.control &&
    (!node.sample_ids.length || ["empty", undefined].includes(planTreeMove(w, node.sample_ids).problem))
  );
}
// Group creation and specimen movement have distinct engine commands. A lost
// reply may mean a successful move. Undo only a verified, still-empty creation.
export async function newGroup(
  w: Workspace,
  id: string,
  parent: string | null,
  name: string,
  bridge: GroupBridge,
): Promise<PlacementResult> {
  const h = w.experiment_hierarchy,
    src = h?.nodes.find((n) => n.id === id);
  if (
    !h ||
    !src ||
    !w.active_id ||
    !canGroup(w, src) ||
    labelIssue(h, "group", parent, name) ||
    !fitsSpecimen(h, parent, true)
  )
    throw Error("Invalid new group destination");
  let group: ExperimentNode | undefined, token: string | undefined;
  const matches = (v: Workspace, moved: boolean) => {
    if (!group || !v.experiment_hierarchy || v.active_id !== w.active_id) return false;
    const nodes = h.nodes.map((n) => (moved && n.id === id ? { ...n, parent_id: group!.id } : n));
    return sameMembership({ ...h, nodes: [...nodes, group] }, v.experiment_hierarchy);
  };
  try {
    // Check availability before any mutation (older projects may lack a reproducible model).
    await bridge.openMainCompensationDraft(w.active_id);
    const next = await bridge.createExperimentNode({ kind: "group", parent_id: parent, name });
    group = added(h, next.experiment_hierarchy, "group", parent, name);
    if (!group || !matches(next, false)) throw Error("Unexpected group after creation");
    token = (await bridge.openMainCompensationDraft(w.active_id)).base;
    const workspace = await bridge.moveExperimentNode(id, group.id);
    if (!matches(workspace, true)) throw Error("Unexpected specimen after move");
    return { workspace, created: group.id };
  } catch (error) {
    let workspace = await bridge.initialize();
    if (group && matches(workspace, true)) return { workspace, created: group.id };
    if (token && workspace.can_undo_compensation && matches(workspace, false)) {
      try {
        if ((await bridge.openMainCompensationDraft(w.active_id)).base === token)
          workspace = await bridge.undoCompensation();
      } catch {
        workspace = await bridge.initialize();
      }
    }
    return {
      workspace,
      error: message(error),
      restored: !!workspace.experiment_hierarchy && sameMembership(h, workspace.experiment_hierarchy),
    };
  }
}
