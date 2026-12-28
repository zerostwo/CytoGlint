import {useI18n} from './i18n';
import {backgroundOption,backgroundSelection} from './background-selection';
import type {BackgroundSelection} from './reference-types';
import type {Sample} from './types';

export default function BackgroundPopulationSelect({selection,sample,label,disabled,onChange}:{selection:BackgroundSelection;sample:Sample|undefined;label:string;disabled?:boolean;onChange:(selection:BackgroundSelection)=>void}) {
 const {t}=useI18n();
 return <select aria-label={label} disabled={disabled} value={backgroundOption(selection)} onChange={event=>onChange(backgroundSelection(selection.sample_id,event.target.value))}>
  <option value="">{t('ref.choose')}</option>
  <option value="control_main">{t('bg.automaticMain')}</option>
  {selection.mode!=='control_main'&&selection.gate_id&&!sample?.gates.some(gate=>gate.id===selection.gate_id)&&<option value={`gate:${selection.gate_id}`}>{t('ref.missingGate',{name:selection.gate_id})}</option>}
  {sample?.gates.map(gate=><option key={gate.id} value={`gate:${gate.id}`}>{gate.name}</option>)}
 </select>;
}
