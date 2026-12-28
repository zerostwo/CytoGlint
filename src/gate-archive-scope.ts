import { hierarchyPath } from "./experiment-hierarchy.ts";
import { pendingBranches } from "./sample-sequence.ts";
import type { TemplateScope } from "./experiment-copy.ts";
import type { BlankRow } from "./plate-plans.ts";
import type { Workspace } from "./types.ts";

export interface GateArchiveScope {
  ids: string[];
  paths: Map<string, string>;
  planned: { id: string; name: string; path: string; well: string }[];
  title: string;
}

// A planned well is not a loaded sample. Keep separate namespaces even
// when the external IDs coincide, and never infer ownership by name.
export function gateArchiveScope(workspace: Workspace, selection: TemplateScope, rows: BlankRow[]): GateArchiveScope {
  const tree = workspace.experiment_hierarchy;
  const nodes = new Map(tree?.nodes.map(node => [node.id, node]));
  const paths = new Map<string, string>();
  const planned: GateArchiveScope["planned"] = [];
  const root = selection.kind === "root";
  const all = new Set(root ? workspace.samples.map(s => s.id) : selection.kind === "sample" ? selection.ids : []);
  const wanted = new Set(selection.kind === "node" ? selection.ids : []);
  const inside = (id: string | null) => {
    if (root) return true;
    const visited = new Set<string>();
    while (id && !visited.has(id)) {
      if (wanted.has(id)) return true;
      visited.add(id);
      id = nodes.get(id)?.parent_id ?? null;
    }
    return false;
  };
  function path(id: string | null) {
    const node = id && nodes.get(id);
    return node && tree ? hierarchyPath(tree, node) : "";
  }
  for (const node of nodes.values()) {
    if (selection.kind !== "sample" && !inside(node.id)) continue;
    const owner = path(node.id);
    for (const id of node.sample_ids) {
      if (selection.kind !== "sample") all.add(id);
      if (all.has(id)) paths.set(id, owner);
    }
  }
  if (selection.kind !== "sample") {
    const pending = pendingBranches(rows, tree);
    const add = (members: BlankRow[], owner: string) => {
      for (const row of members)
        planned.push({ id: row.id, name: row.name, path: owner, well: row.location?.well ?? "" });
    };
    for (const [id, members] of pending.existing) if (inside(id)) add(members, path(id));
    for (const [id, groups] of pending.virtual) if (inside(id))
      for (const [name, members] of groups) add(members, [path(id), name].filter(Boolean).join(" / "));
  }
  const title = root ? tree?.name ?? "" : [...wanted].map(path).join(" · ");
  return { ids: [...all], paths, planned, title };
}
