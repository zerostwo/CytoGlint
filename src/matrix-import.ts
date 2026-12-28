import { bindPlannedMatrix, plannedModel, type MatrixBinding } from "./planned-matrix.ts";
import type { BlankRow } from "./plate-plans";
import type { SampleDetail } from "./sample-details";
import { withPlannedNotes } from "./sample-removal.ts";
import type { Workspace } from "./types";

export type MatrixImport = {
  files:File[]; planned:(BlankRow & {control_parameters?:string[]})[];
  skip_inheritance?:boolean; parent_id:null; paths:string[][];
};
type Engine = {
  dispatch(command:string,payload:string):string;
  export_project():string;
  import_project(text:string):string;
  stage_fcs(name:string, data:Uint8Array):void;
  clear_staged():void;
  finish_organized(plan:string):string;
  free():void;
};
type Preview = {
  token:string;
  engine:Engine;
  current:Engine;
  view:Workspace;
  slots:MatrixImport;
  matches:(MatrixBinding | null)[];
};
const stale = () => Error("Matrix review changed. Check the FCS files again.");
function dispatch<T = Workspace>(e:Engine, command:string, input:unknown = {}):T {
  return JSON.parse(e.dispatch(command,JSON.stringify(input)));
}
function finish(engine:Engine, slots:MatrixImport) {
  const {files,planned:rows,...plan} = slots;
  const clean = rows.map(({plannedMatrix,follow,...slot}) => slot);
  const result = withPlannedNotes(engine,clean,planned =>
    JSON.parse(engine.finish_organized(JSON.stringify({...plan,planned}))));
  const imported = result.samples.slice(-rows.length);
  if (imported.length !== rows.length || imported.some((s,i) => s.display_name !== rows[i].name))
    throw stale();
  return result;
}
function inspect(engine:Engine, slots:MatrixImport, view:Workspace) {
  const targets = view.samples.slice(-slots.planned.length);
  const matches:(MatrixBinding|null)[] = [];
  for (let i=0; i<targets.length; i+=24) {
    const batch = targets.slice(i,i+24);
    const records = dispatch<SampleDetail[]>(engine,"sample_details",{sample_ids:batch.map(s=>s.id)});
    const byId = new Map(records.map(d=>[d.sample_id,d]));
    if (byId.size !== batch.length || records.length !== batch.length) throw stale();
    for (const [j,target] of batch.entries()) {
      const row = slots.planned[i+j];
      if (!row.plannedMatrix) {matches.push(null);continue;}
      const detail = byId.get(target.id);
      if (!detail) throw stale();
      matches.push(row.control_parameters ? {unavailable:"protected"} :
        bindPlannedMatrix(row.plannedMatrix,target,detail));
    }
  }
  return matches;
}
function apply(e:Engine, slots:MatrixImport, view:Workspace, matches:Preview["matches"], accepted:Set<string>) {
  const targets = view.samples.slice(-slots.planned.length);
  let next = view;
  for (const [i,slot] of slots.planned.entries()) {
    if (!accepted.has(slot.id)) continue;
    const binding = matches[i];
    if (!binding || binding.unavailable || !slot.plannedMatrix) throw stale();
    const id = targets[i].id;
    if (next.active_id !== id) next = dispatch(e,"select_sample",{id});
    if (next.active_id !== id) throw stale();
    const model = plannedModel(slot.plannedMatrix,binding);
    next = dispatch(e,"compensate",model);
    const actual = next.samples.find(s=>s.id===id)?.compensation_state;
    if (!actual || actual.method !== model.method ||
        JSON.stringify(actual.channels) !== JSON.stringify(model.channels) ||
        JSON.stringify(actual.matrix) !== JSON.stringify(model.matrix)) throw stale();
  }
  if (next.active_id !== view.active_id) next = dispatch(e,"select_sample",{id:view.active_id});
  return {...view,...next};
}

// Two analyzers stage exactly the same bytes. Only the isolated analyzer
// finishes during preview. The real one keeps its edits and compensation
// history, and receives the identical commands only after a successful trial.
export class MatrixImportReview {
  private pending?:Preview;
  discard(token?:string) {
    const p=this.pending;
    if (p && (token === undefined || token === p.token)) {
      this.pending=undefined;
      p.current.clear_staged();
      p.engine.free();
    }
  }
  prepare(current:Engine, create:()=>Engine, token:string, slots:MatrixImport, bytes:(file:File)=>Uint8Array) {
    if (!token || this.pending || !slots.planned.some(s=>s.plannedMatrix) ||
        slots.files.length !== slots.planned.length ||
        new Set(slots.planned.map(r=>r.id)).size !== slots.planned.length) throw stale();
    const engine=create();
    try {
      const old = dispatch(current,"view");
      const clone:Workspace = JSON.parse(engine.import_project(current.export_project()));
      if (old.active_id !== clone.active_id || old.samples.length !== clone.samples.length ||
          old.samples.some((s,i)=>s.id !== clone.samples[i].id || s.events !== clone.samples[i].events)) throw stale();
      if (old.emission_axis_preferences)
        dispatch(engine,"set_emission_axis_preferences",old.emission_axis_preferences);
      for (const file of slots.files) {
        const data = bytes(file);
        engine.stage_fcs(file.name,data);
        current.stage_fcs(file.name,data);
      }
      const view = finish(engine,slots);
      const matches = inspect(engine,slots,view);
      this.pending = {token,engine,current,slots,view,matches};
      return matches;
    } catch(error) {
      current.clear_staged();
      engine.free();
      throw error;
    }
  }
  commit(current:Engine, token:string, ids:string[]) {
    const p=this.pending;
    if (!p || p.token!==token || p.current!==current) throw stale();
    try {
      const {engine,slots,view,matches} = p;
      const accepted = new Set(ids);
      if (accepted.size!==ids.length || slots.planned.filter(r=>accepted.has(r.id)).length!==ids.length) throw stale();
      apply(engine,slots,view,matches,accepted);
      const original = current.export_project();
      let loaded=false;
      try {
        const real=finish(current,slots);
        loaded=true;
        if (JSON.stringify(inspect(current,slots,real)) !== JSON.stringify(matches) ||
            real.samples.length!==view.samples.length || real.samples.some((s,i)=>
              s.events!==view.samples[i].events || s.id!==view.samples[i].id)) throw stale();
        return apply(current,slots,real,matches,accepted);
      } catch (error) {
        // The native batch and planned notes roll themselves back on failure.
        if (loaded) current.import_project(original);
        throw error;
      }
    } finally {
      this.discard(token);
    }
  }
}
