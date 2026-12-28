import type {Entry, Source, Tube} from "./library";

export type RawRecord = {tube:Tube; unavailable:boolean; sampleId?:string};
export type RawInventory = {
  file:Entry; rows:RawRecord[]; active?:RawRecord; loaded:number;
};

// Only a record from this exact revision, still present in the engine, is loaded.
// Names and row positions are neither stable nor unique in NCF files.
export function rawInventory(file:Entry, loaded:ReadonlyMap<string,string>, origins:Source[],
  workspace:{active_id?:string|null; samples:{id:string}[]}):RawInventory {
  const present=new Set(workspace.samples.map(s=>s.id));
  const sourceIds=new Set(origins.filter(o=>o.id===file.id && o.sha===file.digest).map(o=>o.sample));
  const counts=new Map<string,number>();
  for(const t of file.samples) counts.set(t.id,(counts.get(t.id)??0)+1);
  const rows=file.samples.map(tube=>{
    const id=loaded.get(file.id+"/"+tube.id);
    const unavailable=!!tube.error || !tube.id || counts.get(tube.id)!==1;
    const sampleId=!unavailable && id && present.has(id) && sourceIds.has(tube.id) ? id : undefined;
    return {tube,unavailable,sampleId};
  });
  return {file,rows,active:rows.find(row=>!!row.sampleId && row.sampleId===workspace.active_id),
    loaded:rows.filter(row=>row.sampleId).length};
}

export function adjacentRecord(list:RawInventory,step:number) {
  if(!list.active || Math.abs(step)!==1)return;
  for(let i=list.rows.indexOf(list.active)+step;list.rows[i];i+=step){
    if(!list.rows[i].unavailable)return list.rows[i].tube;
  }
}

export function recordName(file:Entry,tube:Tube,displayName?:string){
  const leaf=file.path.split("/").at(-1) || file.path;
  const suffix=" · SD "+tube.id+" · "+leaf;
  if(displayName && !displayName.endsWith(suffix))return displayName;
  return displayName?.slice(0,-suffix.length) || tube.name || leaf;
}

export function remainingRecords(list:RawInventory){
  return list.rows.filter(r=>!r.unavailable && !r.sampleId).map(r=>r.tube);
}
