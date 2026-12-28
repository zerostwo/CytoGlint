import { aggregateClip, aggregateClipMatches, compensationTargets, type AggregateClip, type CompensationAction } from "./compensation-tree.ts";
import { descendantNodeIds } from "./experiment-hierarchy.ts";
import { publishedGroups } from "./compensation-inheritance.ts";
import type { Workspace } from "./types";
import type { OrdinaryAggregateOpening } from "./ordinary-aggregate-draft";

// A multi-control specimen has no source sample. Bind both the node and
// the accepted, named matrix to the workspace where the menu was opened.
export type SpecimenLink = { workspace: Workspace; source: AggregateClip; request: string };
type Kind = "publish" | "unpublish" | "link";

export function specimenScope(w: Workspace, nodeId: string) {
  const h = w.explicit_experiment_hierarchy && w.experiment_hierarchy;
  if (!h) return;
  const node = h.nodes.find(n => n.id === nodeId);
  if (!node || node.control?.kind !== "ordinary_specimen") return;
  const id = node.control.specimen_id;
  const state = w.ordinary_specimens?.find(g => g.id === id && g.config.node_id === nodeId);
  if (!state?.donors.length || !state.aggregate?.parameters.length || state.published !== !!node.scope_enabled) return;
  if (node.parent_id && !h.nodes.some(n => n.id === node.parent_id && n.kind === "group")) return;
  const inside = node.parent_id ? descendantNodeIds(h, node.parent_id) : undefined;
  const members = h.nodes.filter(n => n.kind === "specimen" && !n.control && (!inside || inside.has(n.id)));
  const ids = compensationTargets(w, members.flatMap(n => n.sample_ids));
  const eligible = new Set(ids);
  const linked = w.samples.filter(s => s.ordinary_source?.specimen_id === id).map(s => s.id);
  if ((!state.published && linked.length) || linked.some(s => !eligible.has(s))) return;
  const attached = new Set(linked);
  const missing = ids.filter(s => !attached.has(s));
  // Publishing in the engine can supersede a peer. A tree shortcut must
  // never implicitly displace it or change recipients beyond this group.
  const overlap = h.nodes.some(n => n.id !== nodeId && n.scope_enabled && (
    !inside || !n.parent_id || inside.has(n.parent_id) || descendantNodeIds(h,n.parent_id).has(nodeId)
  ));
  return { node, id, ids, linked, missing, published: state.published, overlap };
}

export function specimenAction(w: Workspace, nodeId: string, kind: Kind, selected?: string[]): CompensationAction | undefined {
  const scope = specimenScope(w,nodeId);
  const source = aggregateClip(w,nodeId);
  if (!scope || !source || scope.published !== (kind !== "publish")) return;
  const {parameters,matrix} = source.aggregate;
  if (new Set(parameters).size !== parameters.length || !Array.isArray(matrix) || matrix.length !== parameters.length ||
    matrix.some((row,i) => !Array.isArray(row) || row.length !== parameters.length || row[i]!==1 || !row.every(Number.isFinite))) return;
  if (selected && kind !== "link") return;
  const ids = kind === "unpublish" ? scope.linked : selected ?? scope.missing;
  if (kind !== "unpublish") {
    const missing = new Set(scope.missing);
    const {forSample,samples} = publishedGroups(w);
    if (scope.overlap || (kind==="link" && !ids.length) || new Set(ids).size !== ids.length ||
      ids.some(id => {
        const s = samples.get(id);
        return !missing.has(id) || !s || s.compensation_source_id || s.ordinary_source || s.auto_compensation ||
          (kind === "link" && forSample(id)?.node.id !== nodeId);
      })) return;
  }
  return {kind, ids:[...ids], specimenLink:{workspace:w,source,request:JSON.stringify([kind,ids])}};
}

export function selectedSpecimenAction(w:Workspace, ids:string[]) {
  const node = ids.length && publishedGroups(w).forSample(ids[0])?.node;
  if (!node || node.control?.kind !== "ordinary_specimen") return;
  return specimenAction(w,node.id,"link",ids);
}

export function checkSpecimenAction(w: Workspace, action: CompensationAction, opening: OrdinaryAggregateOpening) {
  const binding = action.specimenLink;
  if (!binding || binding.workspace!==w || action.source || action.clip || action.kind==="paste" || action.kind==="unlink") return false;
  const {source}=binding;
  if (binding.request!==JSON.stringify([action.kind,action.ids])) return false;
  if (!opening.base || opening.specimen_id!==source.specimen || opening.link!==(action.kind!=="publish") ||
    (action.kind==="publish" && !opening.can_enable) || !aggregateClipMatches(w,source) ||
    JSON.stringify(source.aggregate)!==JSON.stringify(opening.model)) return false;
  const current=specimenAction(w,source.node,action.kind,action.kind==="link"?action.ids:undefined);
  return !!current && current.ids.length===action.ids.length && current.ids.every((id,i)=>action.ids[i]===id);
}
