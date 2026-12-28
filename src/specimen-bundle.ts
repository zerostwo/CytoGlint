import { bundlesPresentation, transferRules, checkBundleTargets, type SampleBundle } from "./sample-bundle.ts";
import { copyScopeReport, previewScopeReport, scopeMembers } from "./scope-transfer.ts";
import type { ScopeDoc } from "./scope-book";
import type { Presentation } from "./project-presentation";
import type { ChannelAliases } from "./channel-aliases";
import type { Workspace } from "./types";
import type { SpecimenClip } from "./specimen-template";

export type Pairing = { id:string; index:string };
export type SpecimenReview = {
  rows: { plots:number; gates:number; matrix:number; pages:number; events:number }[];
  specimens:number; pages?:number; fixed:boolean;
  commit:()=>Promise<Workspace>;
  cancel:()=>void;
};

function stale(zh:boolean):never {
  throw Error(zh?"标本、样本或报告已变更。请重新复制。":"Specimen, samples or reports changed. Copy again.");
}

export function readSpecimenBundle(w:Workspace, key:string, sample:(id:string)=>SampleBundle,
  scope:(key:string)=>ScopeDoc, zh:boolean) {
  const owner=w.experiment_hierarchy?.nodes.find(n=>n.id===key);
  const members=scopeMembers(w,key);
  if(!members.length||!owner||owner.control)stale(zh);
  const doc=scope(key);
  const manual=doc.manual && copyScopeReport(doc.manual,w,key,zh,doc.options.appearance);
  const samples=members.map(s=>sample(s.id));
  const stamp=JSON.stringify([owner.name,doc,members.map((s,i)=>[s.id,s.display_name,s.name,samples[i].stamp])]);
  return {key,members,samples,manual,options:doc.options,stamp};
}

type Source=ReturnType<typeof readSpecimenBundle>;
export function bindSpecimenBundle(clip:SpecimenClip, read:(key:string)=>Source):SpecimenClip {
  if(!clip.source)return clip;
  try {
    return {...clip,bundle:{stamp:read(clip.source).stamp}};
  } catch(e) {
    return {...clip,bundle:{error:e instanceof Error?e.message:String(e)}};
  }
}

// Determine every target specimen from the actual tree, never from tube labels.
// Incomplete groups must not receive an unrelated specimen-level document.
export function specimenAssignments(w:Workspace, clip:SpecimenClip, source:Source,
  pairs:Pairing[], aliases:ChannelAliases, zh:boolean) {
  if(!clip.bundle || !("stamp" in clip.bundle) || clip.bundle.stamp!==source.stamp ||
    clip.source!==source.key || source.samples.length!==clip.samples.length || !pairs.length)stale(zh);
  const assignments=new Map<string,SampleBundle>();
  const grouped=new Map<string,string[]>();
  const owners=new Map<string,Map<string,string>>();
  const donors=new Set(source.members.map(s=>s.id));
  for(const {id,index} of pairs){
    const bundle=source.samples[Number(index)];
    if(!bundle||!/^([1-9]\d*|0)$/.test(index)||assignments.has(id)||donors.has(id))stale(zh);
    assignments.set(id,bundle);
    if(!grouped.has(bundle.source))grouped.set(bundle.source,[]);
    grouped.get(bundle.source)!.push(id);
  }
  let found=0;
  for(const node of w.experiment_hierarchy?.nodes??[]){
    if(node.kind!=="specimen"||!node.sample_ids.some(id=>assignments.has(id)))continue;
    const members=scopeMembers(w,node.id);
    if(node.control||!members.length)stale(zh);
    const binding=new Map<string,string>();
    for(const s of members){
      const bundle=assignments.get(s.id);
      if(!bundle)stale(zh);
      // Repeated sources are legitimate for sample templates. A referenced
      // object in a manual specimen report must have exactly one destination.
      binding.set(bundle.source,binding.has(bundle.source)?"":s.id);
      found++;
    }
    owners.set(node.id,binding);
  }
  if(found!==assignments.size)stale(zh);
  const transfers=Array.from(grouped,([source,targets])=>{
    checkBundleTargets(w,assignments.get(targets[0])!,targets,aliases,zh);
    return {source,targets};
  });
  return {assignments,owners,transfers};
}

export function specimenPresentation(before:Workspace, after:Workspace, saved:Presentation|undefined,
  source:Source, plan:ReturnType<typeof specimenAssignments>, zh:boolean) {
  const replacements=new Map<string,ScopeDoc>();
  for(const [key,binding] of plan.owners){
    const manual=source.manual && previewScopeReport(source.manual,after,key,zh,binding).layout;
    const options=transferRules(source.options,source.members,after,binding,zh);
    replacements.set(key,{options,manual,pinned:true});
  }
  const dest=new Map(after.samples.map(s=>[s.id,s]));
  const rows=Array.from(plan.assignments,([id,bundle])=>{
    const sample=dest.get(id);
    if(!sample)stale(zh);
    return {plots:sample.plots.length,gates:sample.gates.length,events:sample.events,
      matrix:sample.compensation_state?.channels.length??0,pages:bundle.report.pages};
  });
  const presentation=bundlesPresentation(before,after,saved,plan.assignments,replacements,zh);
  return {presentation,rows,specimens:plan.owners.size,pages:source.manual?.pages,
    fixed:!!source.manual?.staticContent||source.samples.some(s=>s.report.staticContent)};
}
