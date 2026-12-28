import { formatNumber } from "./display-number";
import {updatePairedAfControl} from './paired-spectral';
import {formatAvailableNumber} from './availability';
import {Plus,Trash2} from 'lucide-react';
import {useI18n} from './i18n';
import type {Sample} from './types';
import type {AutofluorescenceControl,AutofluorescenceReport} from './reference-types';

interface Props {
  paired?:boolean;
  onGenerateMain?:(index:number)=>void;
  controls:AutofluorescenceControl[];
  samples:Sample[];
  activeSample:string;
  onActiveSample:(id:string)=>void;
  onChange:(rows:AutofluorescenceControl[])=>void;
}
export default function AutofluorescenceControls({controls,samples,activeSample,onActiveSample,onChange,paired=false,onGenerateMain}:Props){
  const {t}=useI18n();
  const update=(index:number,patch:Partial<AutofluorescenceControl>)=>onChange(updatePairedAfControl(controls,index,patch,paired));
  const sampleOptions=(id:string)=><><option value="">{t('ref.choose')}</option>{id&&!samples.some(s=>s.id===id)&&<option value={id}>{t('ref.missingSample',{name:id})}</option>}{samples.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</>;
  const gates=(sampleId:string,id:string)=>{const all=samples.find(s=>s.id===sampleId)?.gates??[];return <><option value="">{t('ref.choose')}</option>{id&&!all.some(g=>g.id===id)&&<option value={id}>{t('ref.missingGate',{name:id})}</option>}{all.map(g=><option key={g.id} value={g.id}>{g.name} · {formatAvailableNumber(g.count,g.available,0)}</option>)}</>;};
  return <section aria-label={t('af.title')} className="reference-af-settings">
    <h3>{t('af.title')}</h3>
    <div className="reference-options"><label>{t('af.activeSample')}<select aria-label={t('af.activeSample')} value={activeSample} onChange={e=>onActiveSample(e.target.value)}>{sampleOptions(activeSample)}</select></label></div>
    <p className="muted small">{t('af.activeHelp')}</p>
    {controls.map((c,index)=>{const number=index+1;return <section className="reference-control" key={index} aria-label={t('af.row',{number})}>
      <div className="reference-control-heading"><label><input type="checkbox" aria-label={t('af.enabled',{number})} checked={c.enabled} onChange={e=>update(index,{enabled:e.target.checked})}/>{t('af.row',{number})}</label><button type="button" className="icon-button destructive" aria-label={t('af.remove',{number})} onClick={()=>onChange(controls.filter((_,i)=>i!==index))}><Trash2 size={16}/></button></div>
      <div className="reference-options">
        <label>{t('ref.source')}<input aria-label={t('af.name',{number})} value={c.source.name} onChange={e=>update(index,{source:{...c.source,name:e.target.value,label:e.target.value}})}/></label>
        <label>{t('ref.sharedSample')}<select aria-label={t('af.sample',{number})} value={c.sample_id} onChange={e=>{update(index,{sample_id:e.target.value,positive_gate_id:''});if(!activeSample)onActiveSample(e.target.value);}}>{sampleOptions(c.sample_id)}</select></label>
        <label>{t('ref.positiveGate')}<select aria-label={t('af.positive',{number})} value={c.positive_gate_id} onChange={e=>update(index,{positive_gate_id:e.target.value})}>{gates(c.sample_id,c.positive_gate_id)}</select></label>
      </div>
      {onGenerateMain&&<><button type="button" className="button" disabled={!samples.some(s=>s.id===c.sample_id)} aria-label={t('spectralGates.af',{number})} onClick={()=>onGenerateMain(index)}>{t('spectralGates.af',{number})}</button><p className="muted small">{t('spectralGates.afChoice')}</p></>}
      <div className="reference-options">
        <label>{t('af.optionalNegative')}<select aria-label={t('af.negativeSample',{number})} value={c.negative?.sample_id??''} onChange={e=>update(index,{negative:e.target.value?{sample_id:e.target.value,gate_id:''}:null})}><option value="">{t('af.noNegative')}</option>{c.negative&&!samples.some(s=>s.id===c.negative!.sample_id)&&<option value={c.negative.sample_id}>{t('ref.missingSample',{name:c.negative.sample_id})}</option>}{samples.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        {c.negative&&<label>{t('ref.negativeGate')}<select aria-label={t('af.negative',{number})} value={c.negative.gate_id} onChange={e=>update(index,{negative:{sample_id:c.negative!.sample_id,gate_id:e.target.value}})}>{gates(c.negative.sample_id,c.negative.gate_id)}</select></label>}
      </div>
      <p className="muted small">{t(!c.enabled?'af.disabled':c.sample_id===activeSample?'af.active':'af.inactive_unstained')}</p>
    </section>;})}
    <button className="button" type="button" onClick={()=>{let number=controls.length+1;while(controls.some(c=>c.source.name===`AF ${number}`))number++;onChange([...controls,{source:{name:`AF ${number}`,label:`AF ${number}`,range:262144},sample_id:activeSample,positive_gate_id:'',negative:null,enabled:true}]);}}><Plus size={16}/>{t('af.add')}</button>
    <p className="muted small">{t('af.help')}</p>
  </section>;
}

export function AutofluorescencePreview({rows,detectors}:{rows:AutofluorescenceReport[];detectors:string[]}){
  const {t}=useI18n();
  if(!rows.length)return null;
  return <section aria-label={t('af.preview')}><h3>{t('af.preview')}</h3><div className="matrix-table-scroll"><table className="auto-comp-counts"><thead><tr>{['ref.source','ref.positiveEvents','ref.negativeEvents','ref.normalization','af.status'].map(key=><th key={key}>{t(key)}</th>)}</tr></thead><tbody>{rows.map(row=><tr key={row.source.name}><th scope="row">{row.source.name}</th><td>{formatNumber(row.estimate?.positive_count,0)}</td><td>{formatNumber(row.estimate?.negative_count,0)}</td><td>{row.estimate?.normalize_detector==null?'—':detectors[row.estimate.normalize_detector]}</td><td>{t(`af.${row.reason??row.estimate?.rejection??'valid'}`)}</td></tr>)}</tbody></table></div></section>;
}
