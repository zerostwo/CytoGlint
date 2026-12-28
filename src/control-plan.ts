import type { Workspace } from "./types";
import type { BlankRow } from "./plate-plans";
import { plannedIssue, reassignFile } from "./plate-plans.ts";
import { controlGateMatch, fileMatches, missingChannels, pulseOf } from "./auto-control-import.ts";
import { fluorescenceEligibility } from "./quick-compensation.ts";
import type { AutoCompensationInput, AutoGatePreview } from "./auto-compensation-types";
import type { OrdinarySpecimenView } from "./ordinary-specimen-types";

export type ControlPlanInput = {
  parent_id:string|null;
  name:string;
  pulse:"A"|"H";
  statistic:"mean"|"median";
  unstained:boolean;
  link:boolean;
  controls:{parameter:string; name:string}[];
};
// Only seed a fresh draft for the same source. Do not infer pairings from
// labels, manual additions, ambiguous detectors or previously loaded controls.
export type PlanChannel = {parameter:string; name:string; selected:boolean; label?:string; custom?:boolean; loaded?:boolean};
export function pairedPlanChannels(previous:PlanChannel[], next:PlanChannel[]):PlanChannel[] {
  const unique=(rows:PlanChannel[])=>{
    const map=new Map<string,PlanChannel|null>();
    for(const row of rows){
      const stem=/^(.+)[_ -](?:a|area|h|height)$/i.exec(row.parameter)?.[1];
      if(stem)map.set(stem,map.has(stem)||row.custom||row.loaded?null:row);
    }
    return map;
  };
  const from=unique(previous);
  const pairs=new Map<PlanChannel,PlanChannel>();
  for(const [stem,channel] of unique(next)){
    const old=from.get(stem);
    if(channel && old?.selected)pairs.set(channel,old);
  }
  return next.map(row=>{
    const old=pairs.get(row);
    return old?{...row,selected:true,name:old.name===old.parameter?row.name:old.name}:row;
  });
}
export type ControlSlot = {id:string; name:string; parameter:string|null; sample_id?:string};
export type ControlPlan = Pick<ControlPlanInput,"pulse"|"statistic"|"link"> & {
  node_id:string;
  slots:ControlSlot[];
};
export type PlanRequest = {node_id:string; input:AutoCompensationInput; link:boolean};
export type PlanPreview = {base:string; gates:AutoGatePreview; state:OrdinarySpecimenView; recipients:string[]};

const fold=(s:string)=>s.normalize("NFC").toUpperCase();
const field=(s:unknown,n:number):s is string=>typeof s==="string"&&!!s&&s===s.trim()&&
  [...s].length<=n&&!/[\x00-\x1f\x7f-\x9f]/.test(s);
function validPanel(plan:ControlPlan){
  if(!field(plan.node_id,128)||!["A","H"].includes(plan.pulse)||!["median","mean"].includes(plan.statistic)||
    typeof plan.link!=="boolean"||!Array.isArray(plan.slots)||plan.slots.length>4096)return false;
  const labels=new Set<string>(), keys=new Set<string>();
  for(const [i,s] of plan.slots.entries()){
    if(!s||!field(s.name,120)||!field(s.id,128)||labels.has(fold(s.name)))return false;
    labels.add(fold(s.name));
    if(s.parameter===null){ if(i!==0)return false;continue; }
    if(!field(s.parameter,256)||keys.has(fold(s.parameter))||
       fluorescenceEligibility({name:s.parameter} as import("./types").Channel)==="excluded"||
       pulseOf(s.parameter)!==(plan.pulse==="A"?"area":"height"))return false;
    keys.add(fold(s.parameter));
  }
  return keys.size>=2;
}

export function makePlan(draft:ControlPlanInput,node_id:string,uid:()=>string=()=>crypto.randomUUID()){
  const slots:ControlSlot[]=[
    ...(draft.unstained?[{parameter:null,name:"Unstained"}]:[]),
    ...draft.controls
  ].map(({parameter,name})=>({id:uid(),parameter,name}));
  const plan:ControlPlan={node_id,slots,statistic:draft.statistic,pulse:draft.pulse,link:draft.link};
  const pending:BlankRow[]=slots.map(({id,name})=>({id,name,unplaced:true,specimen_id:node_id}));
  return {plan,pending};
}

// Keep the IDs of retained controls. Plate positions, keywords, templates and
// file picks belong to a particular blank, never to its index in the panel.
export function planSlotNames(plan:ControlPlan, w:Workspace, rows:BlankRow[]) {
  const blanks=new Map(rows.filter(r=>r.specimen_id===plan.node_id).map(r=>[r.id,r.name]));
  const loaded=new Map(w.samples.map(s=>[s.id,s.display_name??s.name]));
  return plan.slots.map(s=>({...s,name:(s.sample_id?loaded.get(s.sample_id):blanks.get(s.id))??s.name}));
}

export function reviseControlPlan(w:Workspace, rows:BlankRow[], plan:ControlPlan,
    draft:ControlPlanInput, zh:boolean, uid:()=>string=()=>crypto.randomUUID()){
  const l=(en:string,cn:string)=>zh?cn:en;
  const stale=l("Control tubes changed. Check the specimen.","对照管已变动，请核对标本。");
  const owner=w.experiment_hierarchy?.nodes.find(n=>n.id===plan.node_id);
  if(!owner||owner.kind!=="specimen"||owner.control||owner.parent_id!==draft.parent_id||owner.name!==draft.name||
      !validPanel(plan))throw Error(stale);
  const originals=planSlotNames(plan,w,rows);
  const byChannel=new Map(originals.map(s=>[s.parameter,s]));
  const loaded=originals.filter(s=>s.sample_id);
  const pending=new Set(originals.filter(s=>!s.sample_id).map(s=>s.id));
  const current=rows.filter(r=>r.specimen_id===plan.node_id);
  if(loaded.length!==owner.sample_ids.length||current.length!==pending.size||
      new Set(loaded.map(s=>s.sample_id)).size!==loaded.length||
      current.some(r=>!pending.has(r.id))||new Set(current.map(r=>r.id)).size!==current.length)throw Error(stale);
  const {plan:next}=makePlan(draft,owner.id,uid);
  const wanted=new Map(next.slots.map(s=>[s.parameter,s.name]));
  const parameters=draft.controls.map(c=>c.parameter);
  const samples=new Map(w.samples.map(s=>[s.id,s]));
  for(const s of loaded){
    const tube=samples.get(s.sample_id!);
    if(!tube||!owner.sample_ids.includes(tube.id))throw Error(stale);
    if(plan.pulse!==draft.pulse||wanted.get(s.parameter)!==s.name)
      throw Error(l("Loaded control roles and names are fixed.","已载入的对照管不能更改角色和名称。"));
    const missing=missingChannels(tube,parameters);
    const unavailable=tube.original_channels.filter((_,i)=>tube.unavailable_channels?.[i]).map(c=>c.name);
    const bad=missing[0]??parameters.find(p=>unavailable.includes(p));
    if(bad)throw Error(l("Check channel","请核对通道")+" · "+s.name+" · "+bad);
  }
  if(!validPanel(next))throw Error(l("Choose at least two distinct channels of one pulse type and unique tube names.",
    "至少选两个同类型的不同荧光通道，每管名称须唯一。"));
  next.slots=next.slots.map(s=>{
    const previous=byChannel.get(s.parameter);
    return previous?{...previous,name:s.name}:s;
  });
  const kept=new Map(next.slots.filter(s=>!s.sample_id).map(s=>[s.id,s.name]));
  const removed=current.filter(r=>!kept.has(r.id));
  const revised=rows.flatMap(r=>{
    if(!pending.has(r.id))return [r];
    const name=kept.get(r.id);
    return !name?[]:[name===r.name?r:{...r,name}];
  });
  for(const [id,name] of kept)if(!pending.has(id))revised.push({id,name,unplaced:true,specimen_id:owner.id});
  const changed=revised.filter(r=>r.specimen_id===owner.id);
  if(changed.length){
    const issue=plannedIssue(w,changed,l,revised.filter(r=>r.specimen_id!==owner.id));
    if(issue)throw Error(issue);
  }
  return {plan:next,rows:revised,removed};
}

export function planIssue(w:Workspace,rows:BlankRow[],draft:ControlPlanInput,zh:boolean):string|undefined{
  const l=(en:string,cn:string)=>zh?cn:en;
  let i=0;
  const {plan,pending}=makePlan(draft,"new-specimen",()=>"control-plan-"+(++i));
  if(!validPanel(plan))return l("Choose at least two distinct fluorescence channels with matching pulse and unique tube names.",
    "至少选两个同类型的不同荧光通道，每管名称须唯一。");
  if(!field(draft.name,32)||/[\\/]/.test(draft.name)||[".",".."].includes(draft.name))
    return l("Check the specimen name (1–32 characters).","请检查标本名称（1–32 字符）。");
  if(w.experiment_hierarchy?.nodes.some(n=>n.parent_id===draft.parent_id&&fold(n.name)===fold(draft.name)))
    return l("Name already in use.","同组已有此名称。");
  return plannedIssue(w,pending.map(({id,name})=>({id,name,unplaced:true,specimen_name:draft.name,
    parent_id:draft.parent_id??undefined})),l,rows)||undefined;
}

// Pending row IDs and loaded sample IDs have different namespaces. Bind them
// only after a successful import, by the exact committed rows, never by name.
export function filledPlans(plans:ControlPlan[],before:Workspace,filled:BlankRow[],after:Workspace){
  const old=new Set(before.samples.map(s=>s.id));
  const added=after.samples.filter(s=>!old.has(s.id));
  if(added.length!==filled.length)return plans;
  const consumed=new Map(filled.map((r,i)=>[r.id,{r,s:added[i]}]));
  return plans.map(plan=>({...plan,slots:plan.slots.map(slot=>{
    const match=consumed.get(slot.id);
    if(!match||slot.sample_id||match.r.specimen_id!==plan.node_id||
       (match.s.display_name??match.s.name)!==match.r.name||
       !after.experiment_hierarchy?.nodes.find(n=>n.id===plan.node_id)?.sample_ids.includes(match.s.id))return slot;
    return {...slot,name:match.r.name,sample_id:match.s.id};
  })}));
}

export function activePlans(plans:ControlPlan[],w:Workspace){
  const open=new Set(w.experiment_hierarchy?.nodes.filter(n=>n.kind==="specimen"&&!n.control).map(n=>n.id));
  return plans.filter(p=>open.has(p.node_id));
}
export function saveControlPlans(plans:ControlPlan[],w:Workspace){
  const list=activePlans(plans,w);
  return list.length?{version:1,plans:list}:undefined;
}
export function readControlPlans(raw:unknown,w:Workspace):ControlPlan[]{
  if(raw===undefined)return [];
  const invalid=()=>Error("Invalid compensation plans");
  const data=raw as {version:number;plans:ControlPlan[]};
  if(!data||data.version!==1||!Array.isArray(data.plans)||!data.plans.length||
    data.plans.length!==(activePlans(data.plans.filter(Boolean),w)).length)throw invalid();
  const nodes=new Set<string>(),ids=new Set<string>();
  return data.plans.map(p=>{
    if(!validPanel(p)||nodes.has(p.node_id))throw invalid();
    nodes.add(p.node_id);
    const slots=p.slots.map(({name,id,parameter,sample_id})=>{
      if(ids.has(id))throw invalid();
      ids.add(id);
      if(sample_id!==undefined){
        if(!field(sample_id,128)||ids.has(sample_id))throw invalid();
        ids.add(sample_id);
      }
      return {name,id,parameter,...(sample_id?{sample_id}:{})};
    });
    return {node_id:p.node_id,pulse:p.pulse,link:p.link,statistic:p.statistic,slots};
  });
}

// A filename is only a suggestion. Duplicate, negative/FMO or ambiguous
// names stay unassigned, and the user reviews each choice before importing.
export function matchPlanFiles(slots:ControlSlot[],files:{name:string}[]){
  const stains=slots.flatMap(s=>s.parameter?[s.parameter]:[]);
  const candidates=files.map(f=>{
    const stem=f.name.replace(/\.fcs$/i,"");
    const negative=/(?:^|[\s_-])(?:unstained|unstain)(?=$|[\s_-])|未染/i.test(stem);
    const hits=fileMatches(f.name,stains);
    if(negative && !fileMatches(stem.replace(/unstained|unstain|未染/ig,""),stains).length)return [null];
    return hits;
  });
  let selection=new Map<string,number>();
  for(const s of slots){
    if(s.sample_id)continue;
    const matches=candidates.flatMap((a,i)=>a.length===1&&a[0]===s.parameter?[i]:[]);
    if(matches.length===1)selection=reassignFile(selection,s.id,matches[0]);
  }
  return selection;
}

export function controlPlanRequest(plan:ControlPlan,w:Workspace,rows:BlankRow[]):PlanRequest|undefined{
  const node=w.experiment_hierarchy?.nodes.find(n=>n.id===plan.node_id);
  const parameters=plan.slots.flatMap(r=>r.parameter?[r.parameter]:[]);
  if(!node||node.kind!=="specimen"||node.control||!validPanel(plan)||node.sample_ids.length!==plan.slots.length||
     new Set(plan.slots.map(s=>s.sample_id)).size!==plan.slots.length||
     rows.some(r=>r.specimen_id===node.id))return;
  for(const {sample_id} of plan.slots){
    const s=w.samples.find(x=>x.id===sample_id);
    if(!s||!node.sample_ids.includes(s.id)||s.ordinary_control||s.ordinary_source||s.compensation_control||
      s.spectral_control||s.compensation_source_id||s.auto_compensation||s.fcs_only_unmixed||s.fcs_detector_spectral||
      !s.events||missingChannels(s,parameters).length)return;
  }
  const negative=plan.slots.find(s=>s.parameter===null);
  const shared=negative?{sample_id:negative.sample_id!,gate_id:""}:null;
  const controls=plan.slots.flatMap(s=>{
    if(!s.parameter)return [];
    const donor=w.samples.find(x=>x.id===s.sample_id)!;
    const found=controlGateMatch(donor,s.parameter,w.samples,shared);
    return [{parameter:s.parameter,sample_id:donor.id,statistic:plan.statistic,
      ...("pair" in found?found.pair:{positive_gate_id:"",negative_gate_id:null})}];
  });
  return {node_id:node.id,link:plan.link,input:{controls,universal_negative:shared,target_sample_id:controls[0].sample_id}};
}
