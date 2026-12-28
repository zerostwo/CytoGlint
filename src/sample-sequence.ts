import type { BlankRow } from "./plate-plans";
import type { Workspace, Sample } from "./types";
import { hierarchyPath } from "./experiment-hierarchy.ts";

export function pendingBranches(rows: BlankRow[], hierarchy: Workspace["experiment_hierarchy"]) {
  const existing = new Map<string, BlankRow[]>();
  const virtual = new Map<string | null, Map<string | null, BlankRow[]>>();
  const nodes = new Map(hierarchy?.nodes.map(n => [n.id, n]));
  for (const row of rows) {
    const node = row.specimen_id ? nodes.get(row.specimen_id) : undefined;
    if (node?.kind === "specimen" && !node.control) {
      if (!existing.has(node.id)) existing.set(node.id, []);
      existing.get(node.id)!.push(row);
      continue;
    }
    // A deleted specimen or group must not silently fall back to a namesake.
    const orphan = !!row.specimen_id || !row.specimen_name ||
      (!!row.parent_id && nodes.get(row.parent_id)?.kind !== "group");
    const parent = orphan ? null : row.parent_id ?? null;
    const name = orphan ? null : row.specimen_name!;
    if (!virtual.has(parent)) virtual.set(parent, new Map());
    const groups = virtual.get(parent)!;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(row);
  }
  return { existing, virtual };
}

type Step = {sample:Sample; path:string} | {empty:BlankRow};

// Keep keyboard navigation and the dropdown in displayed tree order, including
// newly sorted groups. Planned rows remain separate from the loaded sample list.
export function sampleSequence(w:Workspace, blanks:BlankRow[] = []) {
  const tree=w.experiment_hierarchy;
  const pending=pendingBranches(blanks, tree);
  const left=new Map(w.samples.map(s=>[s.id,s]));
  const seen=new Set<string>();
  const steps:Step[]=[];
  const children=new Map<string|null,NonNullable<typeof tree>["nodes"]>();
  for(const n of tree?.nodes??[]){
    if(!children.has(n.parent_id))children.set(n.parent_id,[]);
    children.get(n.parent_id)!.push(n);
  }
  function visit(parent:string|null){
    for(const n of children.get(parent)??[]) {
      if (seen.has(n.id)) continue;
      seen.add(n.id);
      for(const id of n.sample_ids) {
        const sample=left.get(id);
        if(!sample)continue;
        steps.push({sample,path:hierarchyPath(tree!,n)});
        left.delete(id);
      }
      for(const empty of pending.existing.get(n.id)??[]) steps.push({empty});
      visit(n.id);
    }
    for(const rows of pending.virtual.get(parent)?.values()??[]) {
      for(const empty of rows)steps.push({empty});
    }
  }
  if(tree)visit(null);
  for(const sample of left.values())steps.push({sample,path:""});
  const order=steps.filter((step):step is {sample:Sample; path:string}=>"sample" in step);
  const active=order.findIndex(({sample})=>sample.id===w.active_id);
  const next=active>=0?steps[steps.indexOf(order[active])+1]:undefined;
  const specimen=tree?.nodes.find(n=>n.kind==="specimen"&&!n.control&&n.sample_ids.includes(w.active_id??""));
  return {order,index:active,next,specimen};
}
