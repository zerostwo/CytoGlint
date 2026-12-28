import {gateForCopy, type GateCopy} from "./gate-transfer.ts";
import type {PlotState, Sample, Workspace} from "./types.ts";

export function copySelection(plot:PlotState, sample:Sample, ids:readonly string[]):GateCopy|undefined {
  if(!ids.length || new Set(ids).size!==ids.length)return;
  const items:GateCopy[]=[];
  const groups=new Set<string>();
  for(const id of ids){
    const item=gateForCopy({...plot, selected_gate_id:id},sample);
    if(!item || item.gate.parent_id!==plot.population_gate_id)return;
    if(item.partition){
      // gateForCopy proves the full sibling set and the split geometry.
      const group=id.replace(/\d+$/,"");
      if(groups.has(group))continue;
      groups.add(group);
    }
    items.push(item);
  }
  const [first,...rest]=items;
  return rest.length?{...first,additional:rest}:first;
}

export function gateCount(item:GateCopy) {
  return [item,...item.additional??[]].reduce((count,g)=>
    count+(g.partition?.kind==="quadrant"?4:g.partition?2:1),0);
}

export class IncompletePaste extends Error {
  readonly current:Workspace;
  readonly completed:number;
  readonly total:number;
  constructor(current:Workspace, completed:number,total:number,cause:unknown) {
    super(cause instanceof Error?cause.message:String(cause));
    this.current=current;
    this.completed=completed;
    this.total=total;
  }
}

// Each engine edit retains its own history entry. If an edit fails, present
// the last acknowledged state and never run later edits against a stale view.
export async function pasteSelection(clip:GateCopy, add:(item:GateCopy)=>Promise<Workspace>) {
  const items=[clip,...clip.additional??[]];
  if(!clip.axes || items.some(item=>item.axes!==clip.axes))throw new Error("Incompatible gate axes");
  let current:Workspace|undefined;
  for(let i=0;i<items.length;i++){
    try { current=await add(items[i]); }
    catch(error){
      if(current)throw new IncompletePaste(current,i,items.length,error);
      throw error;
    }
  }
  return current!;
}
