import type { ExperimentNode, PlotState, Sample, Workspace } from "./types";
import { descendantNodeIds, type TreeSelection } from "./experiment-hierarchy.ts";

export type TreeOperationResult = { workspace: Workspace; error?: string; restored?: boolean };
type VisibilityBridge = {
  setPlotVisible:(id:string, visible:boolean)=>Promise<Workspace>;
  initialize:()=>Promise<Workspace>;
};
type MoveBridge = {
  organizeSamples?:(input:{rows:{sample_id:string; specimen_id:string}[]})=>Promise<Workspace>;
  moveExperimentSample:(id:string, destination:string)=>Promise<Workspace>;
  undoCompensation:()=>Promise<Workspace>;
  initialize:()=>Promise<Workspace>;
};
const message = (error:unknown) => error instanceof Error ? error.message : String(error);

export function treeExpansion(workspace:Workspace, target:TreeSelection, sampleIds:string[], open:boolean) {
  const state:Record<string,boolean> = {};
  const hierarchy = workspace.experiment_hierarchy;
  if (hierarchy && (target.kind === 'node' || target.kind === 'root')) {
    const ids = target.kind === 'root' ? hierarchy.nodes.map(n=>n.id) : descendantNodeIds(hierarchy,target.id);
    for (const id of ids) state['node:'+id]=open;
  }
  for (const id of sampleIds) {
    for (const kind of ['sample','fits','logical','legacy']) state[kind+':'+id]=open;
  }
  return state;
}

// Resolve one same-kind selection in tree order. Selecting an ancestor
// together with a descendant must never export or edit a sample twice.
export function branchSamples(workspace:Workspace, ids:string[]) {
  const hierarchy=workspace.experiment_hierarchy;
  if(!hierarchy || !ids.length) return [];
  const nodes=new Map(hierarchy.nodes.map(n=>[n.id,n]));
  const kind=nodes.get(ids[0])?.kind;
  if(!kind || ids.some(id=>nodes.get(id)?.kind!==kind)) return [];
  const selected=new Set(ids), result=new Set<string>();
  for(const n of hierarchy.nodes){
    if(!n.sample_ids.length) continue;
    const seen=new Set<string>();
    let current:ExperimentNode|undefined=n;
    while(current && !seen.has(current.id)){
      if(selected.has(current.id)){
        for (const id of n.sample_ids) result.add(id);
        break;
      }
      seen.add(current.id);
      current=current.parent_id ? nodes.get(current.parent_id) : undefined;
    }
  }
  return [...result];
}

export function scopedSamples(workspace:Workspace, ids:string[]) {
  const index = new Map(workspace.samples.map(s=>[s.id,s]));
  return [...new Set(ids)].map(id=>index.get(id)).filter((s):s is Sample=>!!s);
}

// A click can activate a different sample asynchronously. Bind a draft to
// the clicked plot, and verify it again against the current workspace.
export type PlotNameTarget = { sampleId:string; plotId:string; original:string };
export function plotNameMatches(target:PlotNameTarget, sample:Sample, plot:PlotState) {
  return sample.id === target.sampleId && plot.id === target.plotId &&
    plot.name === target.original && plot.can_rename !== false;
}

export function plotNameEdit(original:string, value:string) {
  const name = value.trim();
  if (!name) return { issue:"blank" } as const;
  if (name === original || value === original) return { issue:"unchanged" } as const;
  if (name.length > 120) return { issue:"long" } as const;
  return { name } as const;
}

// Unlike visibility commands, deletion is always for one loaded sample,
// including its minimized plots. Never silently skip protected plots.
export function plotDeletionIssue(sample:Sample, markedIds:readonly string[]) {
  if (markedIds.length > 1) return "multiple";
  if (!sample.plots.length) return "empty";
  if (sample.plots.some(p => p.can_delete === false)) return "protected";
}

// Visibility is a per-plot window operation. The engine accepts IDs from every
// loaded sample, so activation and sample switching are never needed here.
export async function setTreePlots(
  before:Workspace, ids:string[], open:boolean, bridge:VisibilityBridge,
  items?: readonly import("./export-plots").PlotRef[],
): Promise<TreeOperationResult> {
  const samples=scopedSamples(before,ids);
  const requested = items && new Map(items.map(item=>[item.plotId,item.sampleId]));
  if (items && requested) {
    // Visibility writes use the plot ID alone. Validate ownership and reject
    // non-unique IDs before the first write, even across unselected samples.
    const wanted = new Set(ids);
    const remaining = new Set(requested.keys());
    if (!remaining.size || requested.size !== items.length) throw Error("Invalid plot selection");
    for (const sample of before.samples) for (const plot of sample.plots) {
      if (!requested.has(plot.id)) continue;
      if (!wanted.has(sample.id) || requested.get(plot.id)!==sample.id || !remaining.delete(plot.id))
        throw Error("Invalid plot selection");
    }
    if (remaining.size) throw Error("Invalid plot selection");
  }
  const inScope = (id:string)=>!requested || requested.has(id);
  const tasks=samples.flatMap(s=>{
    const changed=s.plots.filter(p=>inScope(p.id) && p.visible!==open).map(p=>p.id);
    if (!changed.length || !open) return changed;
    // set_plot_visible(true) promotes a plot within its sample. Leave the
    // original active plot in front if in scope. Never promote an unselected sibling.
    const front=s.plots.find(p=>inScope(p.id) && p.visible && p.id===s.active_plot_id)?.id ?? changed[0];
    return [...changed.filter(id=>id!==front),front];
  });
  if (!tasks.length) return {workspace:before};
  // A failed response may follow a successful write. Only recover in the
  // original sample/plot scope, and never touch a plot we did not request.
  const stale = new Error("Invalid plot visibility");
  const checked = (view:Workspace) => {
    if (view.active_id !== before.active_id) throw stale;
    const current = new Map(view.samples.map(s => [s.id,s]));
    for (const s of samples) {
      const actual = current.get(s.id);
      if (!actual || actual.events !== s.events || actual.location?.plate !== s.location?.plate ||
          actual.location?.well !== s.location?.well || actual.plots.length !== s.plots.length ||
          s.plots.some((p,i) => actual.plots[i]?.id !== p.id)) throw stale;
    }
    return view;
  };
  const attempted = new Set<string>();
  let next=before;
  try {
    for (const id of tasks) {
      attempted.add(id);
      next=checked(await bridge.setPlotVisible(id,open));
    }
    if (scopedSamples(next,ids).some(s => s.plots.some(p => inScope(p.id) && p.visible !== open)))
      throw Error("Invalid plot visibility");
    return {workspace:next};
  } catch (error) {
    if (error === stale) throw error;
    try {
      next=checked(await bridge.initialize());
      for (const sample of samples) {
        if (!sample.plots.some(p => attempted.has(p.id))) continue;
        const actual=next.samples.find(s=>s.id===sample.id)!;
        for (const [i,p] of sample.plots.entries()) {
          if (attempted.has(p.id) && actual.plots[i].visible !== p.visible)
            next=checked(await bridge.setPlotVisible(p.id,p.visible));
        }
        const current=next.samples.find(s=>s.id===sample.id)!;
        const front=sample.active_plot_id;
        if (front && current.active_plot_id!==front && current.plots.some(p=>p.id===front && p.visible))
          next=checked(await bridge.setPlotVisible(front,true));
      }
    } catch (recoveryError) {
      if (recoveryError === stale) throw recoveryError;
      next=checked(await bridge.initialize());
    }
    const restored=samples.every(s=>{
      const actual=next.samples.find(t=>t.id===s.id)!;
      return actual.active_plot_id===s.active_plot_id &&
        s.plots.every((p,i)=>actual.plots[i].visible===p.visible);
    });
    return {workspace:next,error:message(error),restored};
  }
}

export type MoveProblem = 'limit'|'unavailable'|'bound'|'empty';
export type MovePlan = { samples:Sample[]; destinations:ExperimentNode[]; problem?: MoveProblem };
export function planTreeMove(workspace:Workspace,ids:string[]):MovePlan {
  const hierarchy=workspace.experiment_hierarchy;
  const samples=scopedSamples(workspace,ids);
  const stop=(problem:MoveProblem):MovePlan=>({samples,destinations:[],problem});
  if (!hierarchy || !samples.length || samples.length!==new Set(ids).size) return stop('unavailable');
  // Older desktop builds record one undo per sample. A current worker writes
  // the entire selection in a single transaction, even for a full plate.
  if (workspace.can_undo_organization===undefined && samples.length>50) return stop('limit');
  const sources=new Set<string>();
  for (const s of samples) {
    const from=hierarchy.nodes.filter(n=>n.kind==='specimen' && n.sample_ids.includes(s.id));
    if (from.length!==1) return stop('unavailable');
    if (from[0].control || s.ordinary_source || s.ordinary_control || s.spectral_control ||
        s.compensation_control || s.compensation_source_id) return stop('bound');
    sources.add(from[0].id);
  }
  const destinations=hierarchy.nodes.filter(n=>n.kind==='specimen' && !n.control && !sources.has(n.id));
  return destinations.length ? {samples,destinations} : stop('empty');
}

// A hierarchy commit canonicalizes the node vector (specimens before groups).
// Compare membership by stable ID and preserve the order *within* each specimen.
function roster(workspace:Workspace, movingId?:string, destination?:string) {
  const nodes=workspace.experiment_hierarchy?.nodes.slice().sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  return JSON.stringify(nodes?.map(n=>[
    n.id,n.name,n.parent_id,n.kind,n.control,n.scope_enabled??false,
    movingId===undefined?n.sample_ids:n.id===destination?[...n.sample_ids,movingId]:n.sample_ids.filter(id=>id!==movingId),
  ]));
}

export async function moveTreeSamples(
  before:Workspace, ids:string[], destination:string, bridge:MoveBridge,
):Promise<TreeOperationResult> {
  const {samples,destinations}=planTreeMove(before,ids);
  if (!destinations.some(n=>n.id===destination)) throw Error('Invalid destination specimen');
  if (before.can_undo_organization!==undefined && bridge.organizeSamples) {
    const rows=samples.map(({id})=>({sample_id:id,specimen_id:destination}));
    const expected=structuredClone(before.experiment_hierarchy!);
    const moved=new Set(samples.map(({id})=>id));
    for (const node of expected.nodes) {
      if (node.id===destination) node.sample_ids.push(...moved);
      else node.sample_ids=node.sample_ids.filter(id=>!moved.has(id));
    }
    const signature=roster({...before,experiment_hierarchy:expected});
    try {
      const workspace=await bridge.organizeSamples({rows});
      if (workspace.active_id===before.active_id && roster(workspace)===signature) return {workspace};
      throw Error('Unexpected experiment hierarchy after move');
    } catch(error) {
      const workspace=await bridge.initialize();
      const matches=(sig:string)=>workspace.active_id===before.active_id && roster(workspace)===sig;
      if (matches(signature)) return {workspace};
      return {workspace,error:message(error),restored:matches(roster(before))};
    }
  }
  const signatures=[roster(before)];
  let next=before;
  try {
    for (const sample of samples) {
      signatures.push(roster(next,sample.id,destination));
      next=await bridge.moveExperimentSample(sample.id,destination);
      if (next.active_id!==before.active_id || roster(next)!==signatures.at(-1)) {
        throw Error('Unexpected experiment hierarchy after move');
      }
    }
    return {workspace:next};
  } catch (error) {
    // Never undo an unrelated operation. Match every intermediate roster in
    // reverse under the workspace lock, including a lost success response.
    try {
      next=await bridge.initialize();
      let i=signatures.indexOf(roster(next));
      while (i>0 && next.active_id===before.active_id && next.can_undo_compensation) {
        next=await bridge.undoCompensation();
        i--;
        if (roster(next)!==signatures[i]) {i=-1;break;}
      }
      return {workspace:next,error:message(error),restored:i===0 && next.active_id===before.active_id};
    } catch {
      return {workspace:await bridge.initialize(),error:message(error),restored:false};
    }
  }
}
