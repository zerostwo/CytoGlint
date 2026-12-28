import type {Workspace,ExperimentHierarchy} from './types';
import type {SpectralSpecimenConfig,SpectralOrganization as Organization,SpectralOrganizationPreview} from './spectral-specimen-types';
import {hierarchyPath,specimenForSample} from './experiment-hierarchy';
import {useI18n} from './i18n';

export function referenceControlNode(workspace:Workspace,id?:string){return workspace.experiment_hierarchy?.nodes.find(n=>n.control?.kind==='spectral'&&n.control.specimen_id===id);}
export function suggestedControlIds(config:SpectralSpecimenConfig){return [...new Set([...config.members.filter(m=>m.own_sources.length>0).map(m=>m.sample_id),...(config.backgrounds??[]).map(b=>b.sample_id)])].filter(Boolean);}
export function releasedControlIds(workspace:Workspace,organization?:Organization){if(organization?.mode!=='bind'||!organization.node_id)return [];return workspace.experiment_hierarchy?.nodes.find(n=>n.id===organization.node_id)?.sample_ids.filter(id=>!organization.sample_ids.includes(id))??[];}
const path=(hierarchy:ExperimentHierarchy|undefined,id:string)=>{const node=hierarchy?.nodes.find(n=>n.id===id);return node&&hierarchy?hierarchyPath(hierarchy,node):id;};

export default function SpectralOrganization({workspace,config,id,value,disabled,onChange}:{workspace:Workspace;config:SpectralSpecimenConfig;id?:string;value?:Organization;disabled:boolean;onChange:(value:Organization|undefined)=>void}){
 const {t}=useI18n(),hierarchy=workspace.experiment_hierarchy,bound=referenceControlNode(workspace,id);
 const bind=value?.mode==='bind'?value:null,target=bind?.node_id?hierarchy?.nodes.find(n=>n.id===bind.node_id):undefined;
 const released=releasedControlIds(workspace,value),samples=workspace.samples;
 const otherConfiguration=(sampleId:string)=>{const membership=samples.find(s=>s.id===sampleId)?.spectral_control?.specimen_id;return !!membership&&membership!==id;};
 const editable=(sampleId:string)=>{const owner=hierarchy&&specimenForSample(hierarchy,sampleId);return !otherConfiguration(sampleId)&&(!owner?.control||owner.id===bind?.node_id);};
 const change=(patch:Partial<Extract<Organization,{mode:'bind'}>>)=>{if(bind)onChange({...bind,...patch});};
 const ordinary=hierarchy?.nodes.filter(n=>n.kind==='specimen'&&!n.control)??[];
 return <section className="spectral-organization" aria-label={t('organization.title')}>
  <h3>{t('organization.title')}</h3><p>{bound&&hierarchy?t('organization.bound',{path:hierarchyPath(hierarchy,bound)}):t('organization.unbound')}</p>
  <label className="form-field">{t('organization.action')}<select disabled={disabled} aria-label={t('organization.action')} value={value?.mode??'keep'} onChange={event=>{
   if(event.target.value==='keep')onChange(undefined);
   else if(event.target.value==='unbind')onChange({mode:'unbind'});
   else onChange({mode:'bind',node_id:bound?.id??null,parent_id:bound?.parent_id??null,name:bound?.name??config.name,sample_ids:bound?[...bound.sample_ids]:[],release_specimen_id:null});
  }}><option value="keep">{t('organization.keep')}</option><option value="bind">{t('organization.bind')}</option>{bound&&<option value="unbind">{t('organization.unbind')}</option>}</select></label>
  {value?.mode==='unbind'&&<p className="alert warning">{t('organization.unbindHelp')}</p>}
  {bind&&<>
   <p className="muted small">{t('organization.help')}</p>
   <label className="form-field">{t('organization.target')}<select disabled={disabled||!!bound} aria-label={t('organization.target')} value={bind.node_id??''} onChange={event=>{const selected=ordinary.find(n=>n.id===event.target.value);change({node_id:selected?.id??null,parent_id:selected?.parent_id??null,name:selected?.name??config.name,release_specimen_id:null});}}>{bound?<option value={bound.id}>{hierarchy?hierarchyPath(hierarchy,bound):bound.name}</option>:<><option value="">{t('organization.new')}</option>{ordinary.map(n=><option key={n.id} value={n.id}>{hierarchy?hierarchyPath(hierarchy,n):n.name}</option>)}</>}</select></label>
   {bound&&<p className="muted small">{t('organization.locked')}</p>}
   {!bind.node_id&&<label className="form-field">{t('organization.parent')}<select disabled={disabled} aria-label={t('organization.parent')} value={bind.parent_id??''} onChange={event=>change({parent_id:event.target.value||null})}><option value="">{hierarchy?.name??t('tree.root')}</option>{hierarchy?.nodes.filter(n=>n.kind==='group').map(n=><option key={n.id} value={n.id}>{hierarchyPath(hierarchy,n)}</option>)}</select></label>}
   <label className="form-field">{t('organization.name')}<input disabled={disabled} aria-label={t('organization.name')} value={bind.name} onChange={event=>change({name:event.target.value})}/></label>
   <h4>{t('organization.roster')}</h4><div className="specimen-actions"><button type="button" className="button" disabled={disabled} onClick={()=>change({sample_ids:suggestedControlIds(config).filter(sampleId=>samples.some(s=>s.id===sampleId)&&editable(sampleId))})}>{t('organization.suggestions')}</button><button type="button" className="button" disabled={disabled} onClick={()=>change({sample_ids:[]})}>{t('organization.clear')}</button></div>
   <div className="spectral-roster-list">{samples.map(sample=>{
    const member=config.members.find(m=>m.sample_id===sample.id),background=config.backgrounds?.some(b=>b.sample_id===sample.id),selected=bind.sample_ids.includes(sample.id),parent=hierarchy&&specimenForSample(hierarchy,sample.id);
    const roles=[];if(member?.own_sources.length)roles.push(t('organization.owner',{sources:member.own_sources.join(', ')}));if(background)roles.push(t('organization.background'));if(!roles.length)roles.push(t(member?'organization.recipient':'organization.other'));
    return <label key={sample.id}><input type="checkbox" aria-label={t('organization.select',{sample:sample.name})} disabled={disabled||(!editable(sample.id)&&!selected)} checked={selected} onChange={event=>change({sample_ids:event.target.checked?[...bind.sample_ids,sample.id]:bind.sample_ids.filter(id=>id!==sample.id)})}/><span><strong>{sample.name}</strong><small>{roles.join(' · ')}</small><small>{parent&&hierarchy?hierarchyPath(hierarchy,parent):'—'}{!editable(sample.id)&&` · ${t(otherConfiguration(sample.id)?'organization.diagnostic.9':'organization.conflict')}`}</small></span></label>;
   })}</div><p className="muted small">{t('organization.empty')}</p>
   {released.length>0&&<><p className="alert warning">{t('organization.releaseHelp',{samples:released.map(id=>samples.find(s=>s.id===id)?.name??id).join(', ')})}</p><label className="form-field">{t('organization.release')}<select disabled={disabled} aria-label={t('organization.release')} value={bind.release_specimen_id??''} onChange={event=>change({release_specimen_id:event.target.value||null})}><option value="">{t('organization.chooseRelease')}</option>{ordinary.filter(n=>n.id!==target?.id).map(n=><option key={n.id} value={n.id}>{hierarchy?hierarchyPath(hierarchy,n):n.name}</option>)}</select></label></>}
  </>}
 </section>;
}

export function SpectralOrganizationReview({workspace,report}:{workspace:Workspace;report:SpectralOrganizationPreview}){
 const {t}=useI18n(),node=report.hierarchy.nodes.find(n=>n.id===report.node_id);
 return <section className="specimen-review-summary" aria-label={t('organization.review')}><h3>{t('organization.review')}</h3>
 {report.unbound?<p>{t('organization.unbindHelp')}</p>:node?<><p>{t('organization.bound',{path:hierarchyPath(report.hierarchy,node)})}</p><h4>{t('organization.roster')}</h4><p>{node.sample_ids.map(id=>workspace.samples.find(s=>s.id===id)?.name??id).join(', ')||'—'}</p></>:<p>{t('organization.unbound')}</p>}
 <h4>{t('organization.moves')}</h4>{report.moves.length?<div className="matrix-table-scroll"><table className="specimen-table"><thead><tr><th>{t('specimen.sample')}</th><th>{t('organization.from')}</th><th>{t('organization.to')}</th></tr></thead><tbody>{report.moves.map(move=><tr key={move.sample_id}><th>{workspace.samples.find(s=>s.id===move.sample_id)?.name??move.sample_id}</th><td>{path(workspace.experiment_hierarchy,move.from_specimen_id)}</td><td>{path(report.hierarchy,move.to_specimen_id)}</td></tr>)}</tbody></table></div>:<p>{t('organization.noMoves')}</p>}
 <p className="muted small">{t('organization.atomic')}</p></section>;
}
