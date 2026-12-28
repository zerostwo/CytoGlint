import { aliasLabel, type ChannelAliases } from "./channel-aliases.ts";
import { presentationFor, serializePresentation, type Presentation } from "./project-presentation.ts";
import { archiveReports, readReports } from "./report-library.ts";
import { applyReport, automaticReport, copyReport, sampleTemplate, type ReportClip } from "./report-transfer.ts";
import type { ReportLayout } from "./report-layout.ts";
import type { ScopeOptions } from "./scope-layout.ts";
import { archiveBook, readBook, type ScopeBook } from "./scope-book.ts";
import { reportPlotLinks } from "./report-bindings.ts";
import { sampleOptionKey } from "./report-preferences.ts";
import type { Workspace, Sample } from "./types";

export type SampleBundle = {source:string; stamp:string; report:ReportClip; automatic:boolean; rules:ScopeOptions};
export type SampleBundleTools = {
  read:(id:string)=>SampleBundle;
  paste:(bundle:SampleBundle, targets:string[])=>void;
  fail:(error:unknown)=>void;
};

export function captureBundle(w:Workspace, id:string, layout:ReportLayout|undefined, rules:ScopeOptions,
  aliases:ChannelAliases, zh:boolean):SampleBundle {
  const s=w.samples.find(s=>s.id===id);
  if(!s) throw Error(zh?"请重新复制样本。":"Copy the sample again.");
  const report=copyReport(sampleTemplate(layout??automaticReport(s,w,rules),rules),s,zh);
  const stamp=JSON.stringify([s.channels.map((_,i)=>aliasLabel(aliases,s,i)),s.compensation_state,
    s.compensation_source_id,s.ordinary_source,s.post_gain,s.plots,s.gates.map(({count,...g})=>g),layout,rules]);
  return {source:id,stamp,report,automatic:layout===undefined,rules};
}

// Explicit plot choices in automatic reports are project-local. Resolve by
// plot signature and destination identity; never retain a source key.
export function transferRules(options:ScopeOptions, members:Sample[], after:Workspace,
  targetBySource:ReadonlyMap<string,string>,zh:boolean) {
  const selected=options.selection?.plots;
  if(!selected?.length)return options;
  const links=new Map<string,string>();
  for(const donor of members){
    const dest=after.samples.find(s=>s.id===targetBySource.get(donor.id));
    if(!dest)continue;
    const target=new Map(reportPlotLinks(dest).map(item=>[item.portable,item.key]));
    for(const link of reportPlotLinks(donor)){
      const to=target.get(link.portable);
      if(to)links.set(link.key,to);
    }
  }
  const plots=selected.map(key=>{
    const to=links.get(key);
    if(!to)throw Error(zh?"报告选图缺少唯一目标。":"A selected report plot has no unique destination.");
    return to;
  });
  return {...options,selection:{...options.selection,plots}};
}

export function checkBundleTargets(w:Workspace, bundle:SampleBundle, targets:string[],aliases:ChannelAliases,zh:boolean) {
  const lookup=new Map(w.samples.map(s=>[s.id,s])),src=lookup.get(bundle.source);
  if(!src||!targets.length||targets.includes(bundle.source)||new Set(targets).size!==targets.length)
    throw Error(zh?"请重新选择目标样本。":"Review the target samples.");
  const labels=(s:Sample)=>new Map(s.channels.map((c,i)=>[c.name,aliasLabel(aliases,s,i)]));
  const from=labels(src);
  for(const id of targets){
    const target=lookup.get(id);
    if(!target)throw Error(zh?"目标样本已变化。":"Target sample changed.");
    for(const [channel,label] of labels(target)){
      if(from.has(channel)&&from.get(channel)!==label)
        throw Error((zh?"通道别名不一致，请先核对采集设置":"Channel aliases differ. Review cytometer settings first")+
          " · "+(target.display_name||target.name)+" · "+channel+" · "+(from.get(channel)||channel)+" ≠ "+(label||channel));
    }
  }
}

// A complete paste installs new plot/gate identities. Check project-level links
// before swapping the engine, and rebuild the report book against the new IDs.
export function bundlePresentation(before:Workspace, after:Workspace, saved:Presentation|undefined,
  bundle:SampleBundle, targets:string[], zh:boolean) {
  return bundlesPresentation(before,after,saved,new Map(targets.map(id=>[id,bundle])),new Map(),zh);
}

export function bundlesPresentation(before:Workspace, after:Workspace, saved:Presentation|undefined,
  assignments:ReadonlyMap<string,SampleBundle>, replacements:ScopeBook, zh:boolean) {
  const targets=[...assignments.keys()];
  const affected=new Set(targets);
  const {docs,skipped}=readReports(before,saved?.reports);
  const scopes=readBook(before,saved?.scopeReports);
  const issue=zh?"无法核对报告引用。":"Unable to verify report references.";
  if(skipped||scopes.skipped)throw Error(issue);
  const {version,samples,...data}:Presentation=saved??{version:1,samples:[]};
  type Ref={sample:string};
  const rows=(value:unknown)=>(value??[]) as Ref[];
  const retained=(r:Ref)=>!affected.has(r.sample);
  const fits=data.fits as {rows:{input:{sample_id:string}}[]}|undefined;
  if(fits?.rows.some(row=>affected.has(row.input.sample_id)))
    throw Error(zh?"请先处理目标样本的拟合记录。":"Review fits on the target samples first.");
  const overlays=data.overlays as (Ref & {value:{layers:{id:string}[]}})[]|undefined;
  if(overlays?.some(row=>!retained(row)||row.value.layers.some(layer=>affected.has(JSON.parse(layer.id)[0]))))
    throw Error(zh?"请先检查关联的叠图。":"Review linked overlays first.");
  for(const [key,doc] of scopes.docs){
    if(replacements.has(key)||targets.some(id=>key===sampleOptionKey(id)))continue;
    if(doc.options.selection?.plots?.some(k=>affected.has(JSON.parse(k)[0])) ||
       doc.manual?.pages.flat().some(item=>item.ownerId&&affected.has(item.ownerId)))
      throw Error(zh?"请先检查文件或标本报告中的目标图。":"Review target plots in file or specimen reports first.");
  }
  const settings=new Map(replacements);
  const donors=new Map(before.samples.map(s=>[s.id,s]));
  for(const [id,bundle] of assignments){
    const donor=donors.get(bundle.source);
    if(!donor)throw Error(issue);
    const options=transferRules(bundle.rules,[donor],after,new Map([[donor.id,id]]),zh);
    settings.set(sampleOptionKey(id),{options,pinned:true});
  }
  if(settings.size){
    for(const [key,doc] of settings)scopes.docs.set(key,doc);
    data.scopeReports=archiveBook(after,scopes.docs);
    const check=readBook(after,data.scopeReports);
    if(check.skipped||[...settings.keys()].some(key=>!check.docs.has(key)))throw Error(issue);
  }
  // Keep unrelated settings, volumes, and the original samples' working labels.
  for(const [key,parts] of [["appearance",["plots"]],["gateStyles",["gates","priorities"]],
      ["plotStats",["tables"]],["fitViews",["rows"]]] as const){
    const settings=data[key] as Record<string,Ref[]>|undefined;
    if(!settings)continue;
    const clean={...settings};
    for(const part of parts)if(settings[part])clean[part]=settings[part].filter(retained);
    data[key]=clean;
  }
  if(data.labels)data.labels=rows(data.labels).filter(retained);
  if(data.eventWindows)data.eventWindows=rows(data.eventWindows).filter(retained);
  const byId=new Map(after.samples.map(s=>[s.id,s]));
  for(const [id,bundle] of assignments){
    const target=byId.get(id);
    if(!target)throw Error(issue);
    // Validate every link before committing the transaction. For an automatic
    // report the clip is a preview only. Its transferred rules above remain
    // live so later plot additions and removals update the destination report.
    const layout=applyReport(bundle.report,target,zh);
    if(bundle.automatic)docs.delete(id);
    else docs.set(id,layout);
  }
  data.reports=archiveReports(after,docs);
  const checked=readReports(after,data.reports);
  if(checked.skipped||checked.docs.size!==docs.size||[...docs.keys()].some(id=>!checked.docs.has(id)))throw Error(issue);
  const presentation=presentationFor(after,data);
  if(!presentation)throw Error(issue);
  serializePresentation(presentation);
  return presentation;
}
