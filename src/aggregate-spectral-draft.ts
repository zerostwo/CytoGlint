import type {Workspace} from './types';
import type {AggregateSpectralDraftView,AggregateSpectralOperation,SpectralSpecimenConfig} from './spectral-specimen-types';
import {matchingLibrarySources} from './spectral-specimen-selectors';
import {selectionKey,type SpectralSelection} from './spectral-library-types';
import {residualFamily} from './residual-edit';
import {matrixToPercent,percentToMatrix} from './quick-compensation';

export function aggregateSourceGroups(config:SpectralSpecimenConfig) {
 const groups=new Map<string,{name:string;source_names:string[]}>();
 for(const source of config.sources){
  const name=config.paired?source.source_name.replace(/-[HA]$/,''):source.source_name;
  const key=JSON.stringify([source.role,name]);
  const group=groups.get(key)??{name,source_names:[]};group.source_names.push(source.source_name);groups.set(key,group);
 }
 return [...groups.values()];
}
export function aggregateSourceChoices(config:SpectralSpecimenConfig,names:string[],workspace:Workspace):{key:string;title:string;selection:SpectralSelection}[] {
 const controls=config.members.filter(member=>names.every(name=>member.own_sources.includes(name))).flatMap(member=>{
  const sample=workspace.samples.find(value=>value.id===member.sample_id);
  return sample?[{key:`control:${member.sample_id}`,title:sample.name,selection:{kind:'control' as const,sample_id:member.sample_id}}]:[];
 });
 const libraries=(config.local_library??[]).filter(item=>names.every(name=>matchingLibrarySources(config,name).some(value=>value.setup_id===item.setup_id))).map(item=>({key:`library:${item.setup_id}`,title:item.entry.title,selection:{kind:'library' as const,setup_id:item.setup_id}}));
 const owner=names.length>0&&names.every(name=>config.sources.find(source=>source.source_name===name)?.role==='dye'&&config.saved_baseline?.model.source_channels?.some(channel=>channel.name===name))
  ?[{key:'owner_baseline',title:'Saved specimen reference',selection:{kind:'owner_baseline' as const}}]:[];
 return [...owner,...controls,...libraries];
}
export function aggregateSelectedOrigin(config:SpectralSpecimenConfig,names:string[]):string {
 const choices=new Set(names.map(name=>selectionKey(config.sources.find(source=>source.source_name===name)?.selection)));
 return choices.size===1?[...choices][0]:'';
}
export function aggregateSourceEditable(view:AggregateSpectralDraftView,name:string):boolean {
 return view.editable_sources.includes(name)&&view.config.sources.find(source=>source.source_name===name)?.selection.kind==='control';
}
export function aggregateFullSource(view:AggregateSpectralDraftView,name:string):boolean {
 return aggregateSourceEditable(view,name)&&!!view.full_residual_sources?.includes(name);
}
export function aggregateCellEditable(view:AggregateSpectralDraftView,source:number,target:number):boolean {
 return source!==target&&aggregateSourceEditable(view,view.source_names[source])&&(!view.config.paired||residualFamily(view.source_names[source])===residualFamily(view.source_names[target])||aggregateFullSource(view,view.source_names[source]));
}
export function aggregatePercentRows(cells:string[][],names:string[],paired:boolean,view?:AggregateSpectralDraftView):number[][]|null {
 const rows=cells.map(row=>row.map(value=>value.trim()===''?NaN:Number(value)));
 const baseline=view?matrixToPercent(view.matrix):undefined;
 if(rows.length!==names.length||rows.some((row,i)=>row.length!==names.length||row.some((value,j)=>{
  if(!Number.isFinite(value))return true;
  if(view){
   // Imported coefficients can exceed slider limits or have nonunit diagonal.
   // Unchanged cells retain their exact accepted values; edits use ownership.
   if(value===baseline?.[i]?.[j])return false;
   return !aggregateCellEditable(view,i,j)||value< -99||value>99;
  }
  return (i===j?value!==100:value< -99||value>99)||(paired&&residualFamily(names[i])!==residualFamily(names[j])&&value!==0);
 })))return null;
 return rows;
}
export function aggregateMatrixFromPercent(rows:number[][],view:AggregateSpectralDraftView):number[][] {
 const baseline=matrixToPercent(view.matrix),matrix=percentToMatrix(rows);
 return matrix.map((row,target)=>row.map((value,source)=>rows[source][target]===baseline[source][target]?view.matrix[target][source]:value));
}
export function appendAggregateOperation(operations:AggregateSpectralOperation[],next:AggregateSpectralOperation):AggregateSpectralOperation[] {
 const last=operations.at(-1);
 return last?.kind==='residual'&&next.kind==='residual'&&JSON.stringify(last.source_names)===JSON.stringify(next.source_names)?[...operations.slice(0,-1),next]:[...operations,next];
}
