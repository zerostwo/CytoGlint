import type { ReportInsert } from "./report-insert";
import { reportView } from "./report-batch.ts";
import { scopeMembers } from "./scope-transfer.ts";
import { canCopyMatrix } from "./compensation-tree.ts";
import { hasSampleMatrix } from "./report-spillover.ts";
import type { Workspace } from "./types";

export type ReportTarget = { type: "sample" | "scope"; id: string };

// Use identity within the current workspace. Visible names are not unique.
export function reportDestinations(w: Workspace, item: ReportInsert): ReportTarget[] {
  const sources = w.samples.filter(s => s.id === item.sampleId);
  if (sources.length !== 1 || !item.sampleId || item.sampleId.startsWith("@unavailable:")) return [];
  const [s] = sources;
  if (item.kind === "matrix") {
    if (!canCopyMatrix(s) || !hasSampleMatrix(s)) return [];
  } else if (item.kind === "gates") {
    const seen = new Set<string>();
    let next = item.gateId;
    while (next) {
      const matches = s.gates.filter(g => g.id === next);
      if (matches.length !== 1 || matches[0].available === false || seen.has(next)) return [];
      seen.add(next);
      next = matches[0].parent_id ?? undefined;
    }
    if (!seen.size) return [];
  } else if ("plotId" in item) {
    const plots = s.plots.filter(p => p.id === item.plotId);
    if (plots.length !== 1 || !reportView(w, s, plots[0])) return [];
  } else return []; // Gain tables have no external tree handle.
  const keys = ["@file", ...(w.experiment_hierarchy?.nodes ?? [])
    .filter(n => n.kind === "specimen" && n.sample_ids.includes(s.id)).map(n => n.id)];
  return [{type:"sample", id:s.id}, ...keys.filter(k => scopeMembers(w,k).includes(s))
    .map(id => ({type:"scope" as const,id}))];
}
