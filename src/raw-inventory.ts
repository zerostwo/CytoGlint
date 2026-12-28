import type {Entry, Source, Tube} from "./library";
import type {Workspace} from "./types";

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

// Keep unimported records visible, without duplicating any actual sample or
// relying on row order. Include appended FCS files in a mixed workspace.
export function acquisitionTree(list: RawInventory, workspace: Pick<Workspace,"samples"|"experiment_hierarchy">, query:string) {
  const needle=query.trim().toLowerCase();
  const matches=(text:string)=>text.toLowerCase().includes(needle);
  const tubes=new Map<string,Tube>();
  const pending:RawRecord[]=[];
  let sdWidth=3;
  for(const row of list.rows){
    sdWidth=Math.max(sdWidth,row.tube.id.length);
    if(row.sampleId)tubes.set(row.sampleId,row.tube);
    else if(matches("SD "+row.tube.id+" · "+recordName(list.file,row.tube)))pending.push(row);
  }
  const nodes=new Map(workspace.experiment_hierarchy?.nodes.map(n=>[n.id,n]));
  const samples=new Map<string,{sd?:string;name:string}>();
  const branches=new Set<string>();
  const inScope=new Set<string>();
  const paths=new Map<string,string[]>();
  if(needle)for(const node of nodes.values()){
    if(!node.sample_ids.length)continue;
    const path:string[]=[];
    for(let id:string|null|undefined=node.id;id && nodes.has(id) && !path.includes(id);id=nodes.get(id)?.parent_id)
      path.push(id);
    const hit=path.some(id=>matches(nodes.get(id)!.name));
    for(const id of node.sample_ids){
      paths.set(id,path);
      if(hit)inScope.add(id);
    }
  }
  for(const sample of workspace.samples){
    const tube=tubes.get(sample.id);
    const name=tube?recordName(list.file,tube,sample.name):sample.name;
    if(needle && !inScope.has(sample.id) && !matches(tube?"SD "+tube.id+" · "+name:name) &&
       !matches(sample.location?.well??""))continue;
    samples.set(sample.id,{sd:tube?.id,name});
    for(const id of paths.get(sample.id)??[])branches.add(id);
  }
  return {pending,samples,branches,filtering:!!needle,sdWidth:Math.min(8,sdWidth)};
}
