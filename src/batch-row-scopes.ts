import type { Row } from "./batch-data";
import type { ExperimentNode } from "./types";

// New samples can contribute multiple gate/channel rows. Conversely, more
// samples in an existing specimen only update its aggregate. Keep the export
// checkboxes independent and forget stale IDs when the last tube moves away.
export function liveRowFilters(
  rows: Row[], known: ReadonlySet<string>, specimen: boolean, auto: boolean,
  removed: ReadonlySet<string>, excluded: ReadonlySet<string>,
) {
  const hidden = new Set<string>(), unchecked = new Set<string>();
  for (const row of rows) {
    const owner = specimen ? row.sample.specimenId : row.sample.id;
    if (removed.has(row.id) || (!auto && owner && !known.has(owner))) hidden.add(row.id);
    if (excluded.has(row.id)) unchecked.add(row.id);
  }
  return { hidden, unchecked };
}

// Filter Rows (guide p. 279). Group only rows inside the chosen scope and
// search. All events has its own key even if a gate has that literal name.
export function gateRowGroups(rows: Row[], matches: { id: string }[]) {
  const visible = new Set(matches.map(r => r.id));
  const groups = new Map<string, { id: string; name: string; members: { id: string }[] }>();
  for (const row of rows) {
    if (!row.gate || !visible.has(row.id)) continue;
    const id = row.gate.id ? "#" + row.gate.name : "all";
    let entry = groups.get(id);
    if (!entry) {
      entry = { id, name: String(row.cells.gate), members: [] };
      groups.set(id, entry);
    }
    entry.members.push({ id: row.id });
  }
  return [...groups.values()];
}

type Scope = {
  id: string;
  name: string;
  kind: "group" | "specimen" | "sample";
  depth: number;
  rows: Set<string>;
};

// Use stable row/sample IDs, never the displayed tube or gate name. Summaries
// in the specimen table are indivisible, even with several tubes per specimen.
export function rowScopes(rows: Row[], nodes: ExperimentNode[], specimen: boolean) {
  const members = new Map<string, Scope>();
  for (const row of rows) {
    const sample = row.sample;
    const id = specimen ? row.cells.specimenId : sample.id;
    if (typeof id !== "string" || !id) continue;
    let item = members.get(id);
    if (!item) {
      item = {
        id: (specimen ? "node:" : "sample:") + id,
        name: specimen ? String(row.cells.group ?? id) : [sample.well, sample.name].filter(Boolean).join(" · "),
        kind: specimen ? "specimen" : "sample",
        depth: 0,
        rows: new Set(),
      };
      members.set(id, item);
    }
    item.rows.add(row.id);
  }
  const children = new Map<string | null, ExperimentNode[]>();
  for (const node of nodes) {
    const group = children.get(node.parent_id) ?? [];
    group.push(node);
    children.set(node.parent_id, group);
  }
  const seen = new Set<string>(), scopes: Scope[] = [];
  const take = (id: string, depth: number, rows: Set<string>) => {
    const leaf = members.get(id);
    if (!leaf) return;
    leaf.rows.forEach(row => rows.add(row));
    members.delete(id);
    scopes.push({ ...leaf, depth });
  };
  function visit(node: ExperimentNode, depth: number) {
    if (seen.has(node.id)) return;
    seen.add(node.id);
    const ids = new Set<string>();
    if (specimen && node.kind === "specimen") {
      take(node.id, depth, ids);
    } else {
      scopes.push({ id:"node:" + node.id, name:node.name, kind:node.kind, depth, rows:ids });
      for (const child of children.get(node.id) ?? [])
        visit(child, depth + 1)?.forEach(row => ids.add(row));
      if (!specimen) for (const id of node.sample_ids) take(id, depth + 1, ids);
      if (!ids.size) scopes.pop();
    }
    return ids;
  }
  for (const node of children.get(null) ?? []) visit(node, 0);
  // Unassigned tubes and partially available hierarchies remain selectable.
  for (const entry of members.values()) scopes.push(entry);
  return scopes;
}
