import {useMemo,useState} from 'react';
import {X} from 'lucide-react';
import type {Workspace} from './types';
import {branchRemovalIssue} from './branch-removal';
import {useI18n} from './i18n';
import * as bridge from './bridge';
import {canRemoveContainer,hierarchyPath,nodeDestinations,sampleDestinations,specimenForSample,type TreeSelection} from './experiment-hierarchy';

export default function ExperimentOrganization({workspace,selection,busy,error,onRun,onClose,onOrdinarySetup,onRemoveBranches}:{
 onRemoveBranches?: ((roots:string[])=>void) | null;
 workspace:Workspace;selection:TreeSelection;busy:boolean;error:string;onRun:(action:()=>Promise<Workspace>)=>Promise<boolean>;onClose:()=>void;onOrdinarySetup?:(nodeId:string)=>void}){
 const {t,diagnostic,locale}=useI18n(), hierarchy=workspace.experiment_hierarchy!;
 const node=selection.kind==='node'?hierarchy.nodes.find(n=>n.id===selection.id):undefined;
 const sample=selection.kind==='sample'?workspace.samples.find(s=>s.id===selection.id):undefined;
 const current=sample?specimenForSample(hierarchy,sample.id):undefined;
 const name=node?.name??sample?.name??hierarchy.name;
 const parent=sample?current?.id??'':node?.parent_id??'';
 const [action,setAction]=useState<'create'|'rename'|'move'|'delete'>(sample?'move':'create');
 const [draftName,setName]=useState('');
 const [kind,setKind]=useState<'group'|'specimen'>('specimen');
 const [destination,setDestination]=useState(sample?parent:node?.kind==='group'?node.id:node?.parent_id??'');
 const [position,setPosition]=useState('');
 const targets=sample?sampleDestinations(hierarchy,sample.id):nodeDestinations(hierarchy,action==='move'?node?.id:undefined);
 const siblings=sample?(hierarchy.nodes.find(n=>n.id===destination)?.sample_ids??[]).filter(id=>id!==sample.id).map(id=>({id,name:workspace.samples.find(s=>s.id===id)?.name??id})):hierarchy.nodes.filter(n=>n.parent_id===(destination||null)&&(action!=='move'||n.id!==node?.id));
 const currentSiblings=sample?(current?.sample_ids??[]):hierarchy.nodes.filter(n=>n.parent_id===(node?.parent_id??null)).map(n=>n.id);
 const currentIndex=currentSiblings.indexOf(sample?.id??node?.id??'');
 const positionChoices=node?siblings.filter(n=>'kind' in n&&n.kind===node.kind):siblings;
 const canReorder=(delta:number)=>{const adjacent=currentSiblings[currentIndex+delta];return !!adjacent&&(!!sample||hierarchy.nodes.find(n=>n.id===adjacent)?.kind===node?.kind);};
 const validDestination=sample?targets.some(n=>n.id===destination):destination===''||targets.some(n=>n.id===destination);
 // Native clients without staged project support retain the empty-only action.
 // Hosted sessions pass null to disable it when preview is unavailable.
 const nativeDelete=onRemoveBranches===undefined;
 const canReview=!!onRemoveBranches;
 const issue=useMemo(()=>node&&canReview?branchRemovalIssue(workspace,[node.id],locale==='zh-CN'):undefined,
  [workspace,node,locale,canReview]);
 const removable=!!node && (nativeDelete ? canRemoveContainer(hierarchy,node) : !!onRemoveBranches && !issue);
 const execute=async()=>{
  let ok=false;
  if(action==='create')ok=await onRun(()=>bridge.createExperimentNode({parent_id:destination||null,kind,name:draftName.trim()}));
  if(action==='rename')ok=await onRun(()=>bridge.renameExperimentNode(node?.id??null,draftName.trim()));
  if(action==='move'){
   const index=position?siblings.findIndex(n=>n.id===position):undefined;
   if(sample)ok=await onRun(()=>bridge.moveExperimentSample(sample.id,destination,index));
   else if(node)ok=await onRun(()=>bridge.moveExperimentNode(node.id,destination||null,index));
  }
  if(action==='delete'&&node&&removable){
   if(onRemoveBranches){
    onClose();
    onRemoveBranches([node.id]);
    return;
   }
   ok=await onRun(()=>bridge.removeExperimentNode(node.id));
  }
  if(ok)onClose();
 };
 const reorder=async(delta:number)=>{const index=currentIndex+delta;const ok=await onRun(()=>sample?bridge.moveExperimentSample(sample.id,current!.id,index):bridge.moveExperimentNode(node!.id,node!.parent_id,index));if(ok)onClose();};
 return <div className="modal-backdrop"><section className="modal experiment-organization-modal" role="dialog" aria-modal="true" aria-labelledby="organization-title">
  <div className="modal-heading"><h2 id="organization-title">{t('tree.organizeTitle')}</h2><div className="modal-heading-actions"><button className="icon-button" disabled={busy} onClick={onClose} aria-label={t('tree.close')}><X size={18}/></button></div></div>
  <p>{t('tree.selected',{name})}</p>
  {node?.kind==='specimen'&&(!node.control||node.control.kind==='ordinary_specimen')&&onOrdinarySetup&&<button className="button" disabled={busy} aria-label={t('ordinarySpecimen.openNamed',{name:node.name})} onClick={()=>onOrdinarySetup(node.id)}>{t(node.control?'ordinarySpecimen.manage':'ordinarySpecimen.setup')}</button>}
  <div className="organization-order"><button className="button" disabled={busy||!workspace.can_undo_compensation} onClick={()=>void onRun(bridge.undoCompensation)}>{t('tree.undo')}</button><button className="button" disabled={busy||!workspace.can_redo_compensation} onClick={()=>void onRun(bridge.redoCompensation)}>{t('tree.redo')}</button></div>
  <p className="muted">{t('tree.historyHelp')}</p>
  <fieldset disabled={busy} className="organization-fields">
   <label>{t('tree.operation')}<select aria-label={t('tree.operation')} value={action} onChange={event=>{const next=event.target.value as typeof action;setAction(next);setName(next==='rename'?name:'');setPosition('');setDestination(next==='create'&&node?.kind==='group'?node.id:parent);}}>
    {!sample&&<option value="create">{t('tree.create')}</option>}{!sample&&<option value="rename">{t('tree.rename')}</option>}{(node||sample)&&<option value="move">{t('tree.move')}</option>}{node&&onRemoveBranches!==null&&<option value="delete" disabled={!removable}>{t(nativeDelete?'tree.delete':node.kind==='group'?'tree.deleteGroup':'tree.deleteSpecimen')}</option>}
   </select></label>
   {action==='create'&&<label>{t('tree.kind')}<select aria-label={t('tree.kind')} value={kind} onChange={event=>setKind(event.target.value as typeof kind)}><option value="specimen">{t('tree.specimen')}</option><option value="group">{t('tree.group')}</option></select></label>}
   {(action==='create'||action==='rename')&&<label>{t('tree.name')}<input aria-label={t('tree.name')} value={draftName} onChange={event=>setName(event.target.value)}/></label>}
   {(action==='create'||action==='move')&&<label>{t('tree.destination')}<select aria-label={t('tree.destination')} value={destination} onChange={event=>{setDestination(event.target.value);setPosition('');}}>{!sample&&<option value="">{hierarchy.name} · {t('tree.root')}</option>}{targets.map(n=><option key={n.id} value={n.id}>{hierarchyPath(hierarchy,n)}</option>)}</select></label>}
   {action==='move'&&<><label>{t('tree.position')}<select aria-label={t('tree.position')} value={position} onChange={event=>setPosition(event.target.value)}><option value="">{t('tree.last')}</option>{positionChoices.map(n=><option key={n.id} value={n.id}>{t('tree.before',{name:n.name})}</option>)}</select></label><div className="organization-order"><button className="button" disabled={!canReorder(-1)} onClick={()=>void reorder(-1)}>{t('tree.up')}</button><button className="button" disabled={!canReorder(1)} onClick={()=>void reorder(1)}>{t('tree.down')}</button></div>{node&&<p className="muted">{t('tree.orderHelp')}</p>}<p className="muted">{t('tree.moveHelp')}</p>{sample&&<p className="muted">{t('tree.controlMoveHelp')}</p>}</>}
   {node&&nativeDelete&&<p className="muted">{t('tree.deleteHelp')}</p>}
   {action==='delete'&&nativeDelete&&<p className="inline-warning">{t('tree.deleteConfirm')}</p>}
   {issue&&<p className="muted">{issue}</p>}
  </fieldset>
  {error&&<div className="inline-error" role="alert">{diagnostic(error)}</div>}
  <div className="modal-footer"><button className="button" disabled={busy} onClick={onClose}>{t('tree.close')}</button><button className={`button ${action==='delete'?'danger':'primary'}`} disabled={busy||((action==='create'||action==='rename')&&!draftName.trim())||((action==='create'||action==='move')&&!validDestination)||(action==='delete'&&!removable)} onClick={()=>void execute()}>{t(action==='delete'&&onRemoveBranches?'tree.reviewDeletion':'tree.apply')}</button></div>
 </section></div>;
}
