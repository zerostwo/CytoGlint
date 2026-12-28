import { limitHint, rangeProblem } from "./axis-limits";
import NumberField from "./NumberField";
import {useState} from 'react';
import {useI18n} from './i18n';
import type {AxisRanges,PlotState} from './types';

export default function PlotAxisRanges({plot,bounds,disabled,onApply,profileNote}:{
  profileNote?:string;
  plot:PlotState; bounds?: (number|null)[]; disabled:boolean; onApply:(ranges:AxisRanges)=>void;
}) {
  const {t,locale}=useI18n();
  const [automatic,setAutomatic]=useState([!plot.axis_ranges?.x,!plot.axis_ranges?.y]);
  const [limits,setLimits]=useState(()=>['x','y'].map((axis,i)=>{
    const explicit=plot.axis_ranges?.[axis as 'x'|'y'];
    return [0,1].map(j=>String(explicit?.[j]??bounds?.[i*2+j]??''));
  }));
  const problem=limits.map((range,i)=>automatic[i] || (profileNote && i===1) ? undefined : rangeProblem(
    plot,i===0?'x':'y',range.map(value=>value.trim()?Number(value):NaN) as [number,number],
  )).find(Boolean);
  const valid=!problem;
  return <details className="plot-axis-ranges">
    <summary>{t('axisRanges.title')}</summary>
    <form onSubmit={event=>{event.preventDefault();if(valid&&!disabled)onApply({x:automatic[0]?null:limits[0].map(Number) as [number,number],y:profileNote?(plot.axis_ranges?.y??null):automatic[1]?null:limits[1].map(Number) as [number,number]});}}>
      <fieldset disabled={disabled}>
        <p className="muted small">{t('axisRanges.help')}</p>
        {(['X','Y'] as const).map((axis,i)=>profileNote&&i===1
          ? <p key={axis} className="muted small" data-profile-axis="y">{profileNote}</p>
          : <div key={axis} className="axis-range-row">
          <strong>{axis}</strong>
          <label><input type="checkbox" checked={automatic[i]} onChange={e=>setAutomatic(automatic.map((v,j)=>j===i?e.target.checked:v))}/>{t('axisRanges.auto',{axis})}</label>
          {[0,1].map(j=><label key={j}>{t(j===0?'axisRanges.minimum':'axisRanges.maximum')}
            <NumberField type="number" step="any" required={!automatic[i]} disabled={automatic[i]}
              aria-label={t(j===0?'axisRanges.minimumAxis':'axisRanges.maximumAxis',{axis})}
              peer={limits[i][1-j]} value={limits[i][j]} onChange={e=>setLimits(limits.map((row,k)=>k===i?row.map((v,l)=>l===j?e.target.value:v):row))}/>
          </label>)}
          <span className="muted small">{t(i===1&&plot.kind==='histogram'?'axisRanges.counts':'axisRanges.raw')}</span>
        </div>)}
        <button className="button" type="submit" disabled={!valid}>{t('axisRanges.apply')}</button>
        {!valid&&<span role="status">{limitHint(problem,locale==='zh-CN')}</span>}
      </fieldset>
    </form>
  </details>;
}
