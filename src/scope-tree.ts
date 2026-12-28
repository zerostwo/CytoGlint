import type { ExperimentHierarchy } from "./types.ts";

export const fileScope = "@file";

// Only the order is shared. The payload stays in its owning project and
// report editor. Allocate at the start, including failed and async copies.
let copyOrder = 0;
export function nextTreeCopy() {
  return ++copyOrder;
}

export type ReportCopy = { report: "sample" | "specimen"; order: number };
export function newReportCopy(previous: number, sample = 0, specimen = 0): ReportCopy | undefined {
  const order = Math.max(sample, specimen);
  if (order <= previous || sample === specimen) return;
  return { report: sample > specimen ? "sample" : "specimen", order };
}

// A key identifies a real specimen node, never a specimen name or a sample.
// The experiment file can have its own layout but is not a paste destination.
export type ScopeTools = {
  has: (key: string) => boolean;
  canPaste: boolean;
  source?: string;
  copyOrder?: number;
  canUndo: boolean;
  canRedo: boolean;
  open: (key: string, print?: boolean | "pdf", insert?: import("./report-insert").ReportInsert) => void;
  copy: (key: string) => void;
  paste: (keys: string[], sourceKey?: string) => void;
  importFile: (keys: string[]) => void;
  exportFile: (key: string) => void;
  reset: (keys: string[]) => void;
  undo: () => void;
  redo: () => void;
};

// Assemble drop targets once per hierarchy. Include loaded control specimens,
// exclude virtual/pending specimens and keep the tree's display order.
export function scopeTargets(hierarchy: ExperimentHierarchy | null | undefined, samples: ReadonlyMap<string, unknown>) {
  const branches = new Map<string | null, ExperimentHierarchy["nodes"]>();
  for (const node of hierarchy?.nodes ?? []) {
    const siblings = branches.get(node.parent_id) ?? [];
    siblings.push(node);
    branches.set(node.parent_id, siblings);
  }
  const targets = new Map<string | null, string[]>();
  function visit(id: string | null) {
    const ids: string[] = [];
    targets.set(id, ids);
    for (const node of branches.get(id) ?? []) {
      if (targets.has(node.id) || node.id === fileScope) continue;
      if (node.kind === "group") ids.push(...visit(node.id));
      else if (node.sample_ids.length && node.sample_ids.every(s => samples.has(s))) {
        targets.set(node.id, [node.id]);
        ids.push(node.id);
      }
    }
    return ids;
  }
  visit(null);
  return targets;
}
