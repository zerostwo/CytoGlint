import type {Acquisition, Snapshot} from "./ncf-data";
import type {Edit, Entry, Tube} from "./library";
import type {Workspace} from "./types";
import {rawInventory, remainingRecords} from "./raw-inventory.ts";

export type SpecimenRecord = Pick<Tube,"id"|"sc"> & {groupId?:string;group?:string};
export type NcfExperiment = {
  file: Entry;
  tube: Tube;
  edits: Edit[];
  reason?: string;
  specimens?: SpecimenRecord[];
  review?: Snapshot;
  server?: boolean;
  selectedOnly?: boolean;
};

// A display label is not a specimen ID. Preserve distinct groups even if the
// instrument repeats a name, or normalizing a folder character causes a tie.
function component(value:string) {
  const name=value.replace(/[\/\\\p{Cc}]/gu," ").trim();
  return name==="." || name===".." ? "" : name;
}

export function experimentPlan(source:NcfExperiment, zh:boolean) {
  const {file, tube, review}=source;
  const inventory=rawInventory(file,new Map(),[],{samples:[]});
  const rows=remainingRecords(inventory);
  const start=rows.findIndex(t=>t.id===tube.id);
  const invalid=()=>Error(zh?"NCF 采集记录与源文件不符，请重新打开。":"NCF inventory mismatch. Reopen the file.");
  if (start<0 || (review && (review.sha!==file.digest || review.samples.length!==rows.length))) throw invalid();
  const saved=new Map(review?.samples.map(row=>[row.id,row]));
  const groups=new Map((source.specimens??[]).map(row=>[row.id,row]));
  const edits=new Map(source.edits.filter(e=>e.id===file.id).map(e=>[e.sample,e.data]));
  const names=new Map<string,string>();
  const used=new Set<string>();
  const records=rows.map(row=>{
    const analysis=saved.get(row.id);
    if(!row.sc || !/^\d+$/.test(row.id) || (review && (!analysis || analysis.sc!==row.sc ||
      analysis.events!==row.events || !analysis.spec))) throw invalid();
    const meta=analysis??groups.get(row.id);
    if(meta && meta.sc!==row.sc) throw invalid();
    const id=meta?.groupId;
    const group=meta?.group?.trim() || (!id && (edits.get(row.id)?.group || edits.get("file")?.group));
    const key=id ? "id:"+id : group ? "name:"+group : "";
    let name=names.get(key);
    if(!name){
      const base=component(group||"") || (id ? (zh?"标本 ":"Specimen ")+id : zh?"未分组":"Ungrouped");
      name=base;
      for(let suffix=2;used.has(name.toLowerCase());suffix++) name=base+" ("+suffix+")";
      names.set(key,name);
      used.add(name.toLowerCase());
    }
    return {row,analysis,name};
  });
  if (source.selectedOnly && !review) {
    const selected=records[start];
    return {start:0,records:[selected],paths:[[selected.name]],groups:new Map(records.map(r=>[r.row.id,r.name]))};
  }
  return {start,records,paths:records.map(r=>[r.name])};
}

export type NcfRecord = {row:Tube;analysis?:Acquisition};
export type RawDestination = {group:string;specimen_id?:string};

// Group labels from the full plan are unique, even for duplicate instrument
// names. Bind each to its actual specimen ID after the engine accepts a row.
// Recovered projects without this mapping start a separate unassigned group.
export function rawDestinations(groups?:ReadonlyMap<string,string>) {
  const assigned=new Map<string,string>();
  return {
    target(sd:string,zh:boolean):RawDestination {
      const group=groups?.get(sd);
      return {group:group ?? (zh?"未分组":"Ungrouped"),specimen_id:assigned.get(group ?? "")};
    },
    bind(sd:string,id:string,view:Pick<Workspace,"experiment_hierarchy">) {
      const node=view.experiment_hierarchy?.nodes.find(n=>n.kind==="specimen" && n.sample_ids.includes(id));
      if(node)assigned.set(groups?.get(sd) ?? "",node.id);
    },
  };
}
