import type {ExperimentHierarchy, ExperimentNode, Sample, Workspace} from './types';
export type TreeSelection = {kind:'root'} | {kind:'node';id:string} | {kind:'sample';id:string} | {kind:'other';id:string};
export function specimenForSample(hierarchy:ExperimentHierarchy,id:string){return hierarchy.nodes.find(n=>n.kind==='specimen'&&n.sample_ids.includes(id));}
export function descendantNodeIds(hierarchy:ExperimentHierarchy,id:string):Set<string>{
 const ids=new Set([id]);let changed=true;
 while(changed){changed=false;for(const node of hierarchy.nodes)if(node.parent_id&&ids.has(node.parent_id)&&!ids.has(node.id)){ids.add(node.id);changed=true;}}
 return ids;
}
export function canRemoveContainer(hierarchy:ExperimentHierarchy,node:ExperimentNode){const ids=descendantNodeIds(hierarchy,node.id);return !hierarchy.nodes.some(n=>ids.has(n.id)&&(n.sample_ids.length>0||!!n.control));}
export function sampleDestinations(hierarchy:ExperimentHierarchy,sampleId:string){const current=specimenForSample(hierarchy,sampleId);return hierarchy.nodes.filter(n=>n.kind==='specimen'&&(current?.control?n.id===current.id:!n.control));}
export function nodeDestinations(hierarchy:ExperimentHierarchy,nodeId?:string){const excluded=nodeId?descendantNodeIds(hierarchy,nodeId):new Set<string>();return hierarchy.nodes.filter(n=>n.kind==='group'&&!excluded.has(n.id));}
export function hierarchyPath(hierarchy:ExperimentHierarchy,node:ExperimentNode){const names=[node.name],seen=new Set([node.id]);let parent=node.parent_id;while(parent&&!seen.has(parent)){seen.add(parent);const item=hierarchy.nodes.find(n=>n.id===parent);if(!item)break;names.unshift(item.name);parent=item.parent_id;}return names.join(' / ');}
export function sampleIsSpectral(sample:Sample){return sample.fcs_only_unmixed===true||!!sample.reference_spectra||!!sample.spectral_control||!!(sample.compensation_state&&sample.compensation_state.method!=='compensation');}

export function targetsHaveCompensationSource(workspace:Workspace,sourceId:string,targets:string[]){return !workspace.explicit_experiment_hierarchy||targets.every(id=>workspace.samples.find(s=>s.id===id)?.effective_compensation_source_id===sourceId);}
