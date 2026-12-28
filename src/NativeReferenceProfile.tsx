import { formatAxisTick } from "./axis-ticks";
import { formatNumber } from "./display-number";
import {useState} from 'react';
import {useI18n} from './i18n';
import type {NativeReferenceView,NativeReferenceOverlay,NativeReferenceOverlayGroup} from './spectral-specimen-types';

type Family='height'|'area';
const suffix=(family:Family)=>family==='height'?'-H':'-A';
const colors=['#2563eb','#b45309','#7c3aed','#059669','#be123c','#0891b2'];

/** The backend has already selected and adapted the reference. These are
 * display coefficients, not archived raw spectra. Only display scaling occurs here. */
export function nativeReferenceDisplay(reference:NativeReferenceView,family:Family){
  if(!reference.available)return {available:false as const,reason:reference.reason};
  const {source_names:sources,detector_names:detectors,matrix}=reference;
  if(reference.value_kind!=='display_coefficients'||reference.display_scale!==100||reference.force_positive!==true||
    new Set(sources).size!==sources.length||new Set(detectors).size!==detectors.length||
    matrix.length!==detectors.length||matrix.some(row=>row.length!==sources.length||row.some(value=>!Number.isFinite(value)||value<0||!Number.isFinite(value*reference.display_scale))))
    return {available:false as const,reason:'nativeSources.referenceInvalid'};
  const sourceIndices=sources.flatMap((name,index)=>name.endsWith(suffix(family))?[index]:[]);
  const detectorIndices=detectors.flatMap((name,index)=>name.endsWith(suffix(family))?[index]:[]);
  return {available:true as const,sources:sourceIndices.map(index=>sources[index]),detectors:detectorIndices.map(index=>detectors[index]),
    rows:sourceIndices.map(source=>detectorIndices.map(detector=>matrix[detector][source]*reference.display_scale))};
}


export interface ReferenceVisibility {enabled:boolean;dyes:Record<string,{parent:boolean;primary:boolean;extras:string[];old_primary:string|null}>}
type AvailableOverlay=Extract<NativeReferenceOverlay,{available:true}>;
export function nativeReferenceOverlay(reference:NativeReferenceView):NativeReferenceOverlay|undefined{
  if(!reference.available||!reference.overlay)return undefined;
  const overlay=reference.overlay;
  if(!overlay.available)return overlay;
  if(new Set(overlay.detector_names).size!==overlay.detector_names.length||new Set(overlay.groups.map(group=>group.source_name)).size!==overlay.groups.length||overlay.groups.some(group=>
    !reference.source_names.includes(group.source_name)||new Set(group.candidates.map(candidate=>candidate.id)).size!==group.candidates.length||
    (group.primary_candidate_id!==null&&!group.candidates.some(candidate=>candidate.id===group.primary_candidate_id&&candidate.is_primary))||
    group.candidates.some(candidate=>candidate.available&&(candidate.values.length!==candidate.detector_names.length||new Set(candidate.detector_names).size!==candidate.detector_names.length||candidate.detector_names.some(name=>!overlay.detector_names.includes(name))||candidate.values.some(value=>!Number.isFinite(value)||value<0||!Number.isFinite(value*100))))))
    return {available:false,reason:'nativeSources.overlayInvalid'};
  return overlay;
}
const primaryKey=(group:NativeReferenceOverlayGroup)=>group.candidates.find(candidate=>candidate.id===group.primary_candidate_id)?.source_key??null;
/** A refresh remembers only old extras, then initializes the new primary alias
 * from the parent dye visibility. H/A share source identities, not pulse IDs. */
export const referenceOverlayAxis=(overlay:AvailableOverlay,family:Family)=>overlay.detector_names.filter(name=>name.endsWith(suffix(family)));
export function referenceVisibilityGroups(overlay:AvailableOverlay,family:Family,sourceNames:string[]=overlay.groups.map(group=>group.source_name)):NativeReferenceOverlayGroup[]{
  return sourceNames.filter(name=>name.endsWith(suffix(family))).map(source_name=>overlay.groups.find(group=>group.source_name===source_name)??{source_name,dye:source_name.slice(0,-2),family,primary_candidate_id:null,candidates:[]});
}
export function reconcileReferenceVisibility(previous:ReferenceVisibility,overlay:AvailableOverlay|undefined,family:Family,sourceNames?:string[]):ReferenceVisibility{
  if(!overlay?.groups.length)return {enabled:false,dyes:{}};
  const dyes={...previous.dyes};
  for(const group of referenceVisibilityGroups(overlay,family,sourceNames)){
    const dye=group.dye;
    const old=Object.hasOwn(dyes,dye)?dyes[dye]:undefined,parent=old?.parent??true,key=primaryKey(group);
    const available=new Set(group.candidates.filter(candidate=>candidate.available&&!candidate.is_primary).map(candidate=>candidate.source_key));
    const extras=previous.enabled?(old?.extras??[]).filter(value=>value!==old?.old_primary&&available.has(value)):[];
    Object.defineProperty(dyes,dye,{value:{parent,primary:parent,extras,old_primary:key},enumerable:true,configurable:true,writable:true});
  }
  return {enabled:previous.enabled,dyes};
}
export function toggleReferenceComparison(state:ReferenceVisibility,enabled:boolean):ReferenceVisibility{
  return {enabled,dyes:Object.fromEntries(Object.entries(state.dyes).map(([dye,value])=>[dye,{...value,primary:value.parent,extras:[]}]))};
}
export function toggleReferenceDye(state:ReferenceVisibility,dye:string,checked:boolean):ReferenceVisibility{
  const value=Object.hasOwn(state.dyes,dye)?state.dyes[dye]:undefined;if(!value)return state;
  return {...state,dyes:{...state.dyes,[dye]:{...value,parent:checked,primary:checked,extras:checked?value.extras:[]}}};
}
export function toggleReferenceCandidate(state:ReferenceVisibility,group:NativeReferenceOverlayGroup,id:string,checked:boolean):ReferenceVisibility{
  const candidate=group.candidates.find(value=>value.id===id),value=state.dyes[group.dye];
  if(!candidate?.available||!value)return state;
  const primary=candidate.is_primary?checked:value.primary;
  const extras=candidate.is_primary?value.extras:checked?[...new Set([...value.extras,candidate.source_key])]:value.extras.filter(key=>key!==candidate.source_key);
  return {...state,dyes:{...state.dyes,[group.dye]:{...value,primary,extras,parent:primary||extras.length>0}}};
}
/** Missing detector evidence has no point, never a fabricated zero. */
export function alignReferenceValues(axis:string[],detectors:string[],values:number[]):(number|null)[]{
  const byName=new Map(detectors.map((name,index)=>[name,values[index]]));
  return axis.map(name=>byName.has(name)?byName.get(name)!*100:null);
}
export function referenceCurveSegments(values:(number|null)[]):{index:number;value:number}[][]{
  // Native line construction adds only retained detector points to one series.
  // Preserve their axis positions without inserting zero or break points.
  const points=values.flatMap((value,index)=>value===null?[]:[{index,value}]);
  return points.length?[points]:[];
}

/** A candidate's own detector mask can retain a pulse absent from the primary. */
export function nativeReferenceFamilies(reference:NativeReferenceView):Family[]{
  if(!reference.available)return [];
  const overlay=nativeReferenceOverlay(reference);
  return (['height','area'] as const).filter(family=>reference.source_names.some(name=>name.endsWith(suffix(family)))&&(
    reference.detector_names.some(name=>name.endsWith(suffix(family)))||
    (overlay?.available&&referenceOverlayAxis(overlay,family).length>0&&overlay.groups.some(group=>group.family===family&&group.candidates.some(candidate=>candidate.available&&candidate.detector_names.some(name=>name.endsWith(suffix(family))))))));
}
export function nativeReferencePlotDomain(reference:NativeReferenceView,family:Family,compare:boolean){
  const view=nativeReferenceDisplay(reference,family),overlay=nativeReferenceOverlay(reference);
  const axis=compare&&overlay?.available?referenceOverlayAxis(overlay,family):view.available?view.detectors:[];
  return {view,axis,chartAvailable:view.available&&view.sources.length>0&&axis.length>0,tableAvailable:view.available&&view.sources.length>0&&view.detectors.length>0};
}

export default function NativeReferenceProfile({reference,pending=false}:{reference:NativeReferenceView;pending?:boolean}){
  const {t,diagnostic}=useI18n();
  const [requestedFamily,setFamily]=useState<Family>('height');
  const families=nativeReferenceFamilies(reference);
  const family=families.includes(requestedFamily)?requestedFamily:families[0]??requestedFamily;
  const view=nativeReferenceDisplay(reference,family);
  const overlay=nativeReferenceOverlay(reference),availableOverlay=overlay?.available?overlay:undefined;
  const [display,setDisplay]=useState<{reference:NativeReferenceView;family:Family;visibility:ReferenceVisibility}>(()=>({reference,family,visibility:reconcileReferenceVisibility({enabled:false,dyes:{}},availableOverlay,family,reference.available?reference.source_names:[])}));
  let visibility=display.visibility;
  if(display.reference!==reference||display.family!==family){
    visibility=reconcileReferenceVisibility(visibility,availableOverlay,family,reference.available?reference.source_names:[]);
    setDisplay({reference,family,visibility});
  }
  const update=(next:ReferenceVisibility)=>setDisplay({reference,family,visibility:next});
  const groups=availableOverlay&&reference.available?referenceVisibilityGroups(availableOverlay,family,reference.source_names):[];
  const compare=visibility.enabled&&!!availableOverlay?.groups.length;
  const {axis,chartAvailable,tableAvailable}=nativeReferencePlotDomain(reference,family,compare);
  type Series={id:string;kind:'primary'|'alternate';label:string;values:(number|null)[];color:string;dash?:string};
  const series:Series[]=[];
  if(view.available&&reference.available)view.sources.forEach((source,index)=>{
    const group=groups.find(value=>value.source_name===source),dye=group?.dye??source.slice(0,-2),state=visibility.dyes[dye];
    const color=colors[index%colors.length],primary=group?.candidates.find(candidate=>candidate.id===group.primary_candidate_id);
    if(!compare){
      if(state?.parent!==false)series.push({id:source,kind:'primary',label:source,values:view.rows[index],color});
      return;
    }
    if(group){
      for(const [candidateIndex,candidate] of group.candidates.entries()){
        if(!candidate.available||!(candidate.is_primary?state?.primary:state?.extras.includes(candidate.source_key)))continue;
        series.push({id:candidate.id,kind:candidate.is_primary?'primary':'alternate',label:t('nativeSources.overlaySeries',{source,label:candidate.label}),values:alignReferenceValues(axis,candidate.detector_names,candidate.values),color:candidate.is_primary?color:colors[(index+candidateIndex+1)%colors.length],dash:candidate.is_primary?undefined:['6 4','2 3','10 3 2 3'][candidateIndex%3]});
      }
    }
    if(!primary&&state?.parent!==false){
      const sourceIndex=reference.source_names.indexOf(source);
      series.push({id:source,kind:'primary',label:source,values:alignReferenceValues(axis,reference.detector_names,reference.matrix.map(row=>row[sourceIndex])),color});
    }
  });
  const width=700,height=240,left=50,right=20,top=24,bottom=65;
  const high=series.reduce((maximum,row)=>row.values.reduce<number>((value,cell)=>Math.max(value,cell??0),maximum),1);
  const x=(index:number)=>left+index*(width-left-right)/Math.max(1,axis.length-1);
  const y=(value:number)=>height-bottom-value/high*(height-top-bottom);

  return <section aria-label={t('nativeSources.referenceRegion')} aria-busy={pending}>
    {pending&&<p role="status">{t('nativeSources.referenceUpdating')}</p>}
    {reference.available&&<>
      <p><span>{t('nativeSources.referenceMethod')}: </span><output aria-label={t('nativeSources.referenceMethod')}>{t(reference.method==='ls'?'signal.methodLs':reference.method==='wls'?'signal.methodWls':reference.method==='wls_event'?'signal.methodEventWls':reference.method)}</output></p>
      <p data-reference-basis={reference.basis}>{t(`nativeSources.referenceBasis.${reference.basis}`)}</p>
      <p className="muted small">{t('nativeSources.referenceHelp')}</p>
      <div role="tablist" aria-label={t('nativeSources.referenceFamily')}>{families.map(value=><button key={value} type="button" role="tab" className={family===value?"button compact primary":"button compact"} aria-label={t(value==='height'?'nativeSources.referenceHeight':'nativeSources.referenceArea')} aria-selected={family===value} onPointerDown={event=>event.preventDefault()} onClick={()=>setFamily(value)}>{t(value==='height'?'nativeSources.height':'nativeSources.area')}</button>)}</div>
      {view.available&&!!availableOverlay?.groups.length&&<div onPointerDown={event=>event.preventDefault()}>
        <label><input type="checkbox" checked={compare} onChange={event=>update(toggleReferenceComparison(visibility,event.target.checked))}/>{t('nativeSources.overlayCompare')}</label>
        <p className="muted small">{t('nativeSources.overlayHelp')}</p>
        <div role="group" aria-label={t('nativeSources.overlayDyes')}>
          <button type="button" className="button compact" onPointerDown={event=>event.preventDefault()} onClick={()=>update(groups.reduce((state,group)=>toggleReferenceDye(state,group.dye,true),visibility))}>{t('nativeSources.overlayShowAll')}</button>
          <button type="button" className="button compact" onPointerDown={event=>event.preventDefault()} onClick={()=>update(groups.reduce((state,group)=>toggleReferenceDye(state,group.dye,false),visibility))}>{t('nativeSources.overlayHideAll')}</button>
          {groups.map(group=><fieldset key={group.source_name} style={{marginBlock:8}}><legend><label><input type="checkbox" checked={visibility.dyes[group.dye]?.parent??true} aria-label={t('nativeSources.overlayDye',{dye:group.dye})} onChange={event=>update(toggleReferenceDye(visibility,group.dye,event.target.checked))}/>{group.dye}</label></legend>
            {compare&&group.candidates.map(candidate=><label key={candidate.id} style={{display:'block'}}><input type="checkbox" data-reference-candidate-id={candidate.id} aria-label={t('nativeSources.overlayShow',{source:group.source_name,label:candidate.label})} disabled={!candidate.available} checked={candidate.available&&(candidate.is_primary?visibility.dyes[group.dye]?.primary??true:visibility.dyes[group.dye]?.extras.includes(candidate.source_key)??false)} onChange={event=>update(toggleReferenceCandidate(visibility,group,candidate.id,event.target.checked))}/>{candidate.label} — {t(candidate.is_primary?'nativeSources.overlayPrimary':'nativeSources.overlayAlternate')}{!candidate.available&&<>: {diagnostic(candidate.reason)}</>}</label>)}
          </fieldset>)}
        </div>
      </div>}
      {overlay&&!overlay.available&&<p className="muted small" role="status">{t('nativeSources.overlayUnavailable')}: {diagnostic(t(overlay.reason))}</p>}
    </>}
    {!view.available?<p className="alert warning" role="status">{t('nativeSources.referenceUnavailable')}: {diagnostic(t(view.reason))}</p>:
      <>
        {!tableAvailable&&<p>{t('nativeSources.referenceTable')}: {t('nativeSources.referenceEmpty')}</p>}
        {chartAvailable&&<><svg role="img" aria-label={t('nativeSources.referenceCurve')} viewBox={`0 0 ${width} ${height}`} style={{display:'block',width:'100%',maxHeight:270}}>
          <title>{t('nativeSources.referenceCurve')}</title>
          <path d={`M${left} ${top}V${height-bottom}H${width-right}`} fill="none" stroke="#94a3b8"/>
          <text x={left-7} y={top+4} textAnchor="end" fontSize="11">{formatAxisTick(high,3)}%</text>
          <text x={left-7} y={height-bottom} textAnchor="end" fontSize="11">0%</text>
          {series.map(row=><g key={row.id} data-reference-series-id={row.id} data-reference-series-kind={row.kind}><title>{row.label}</title>{referenceCurveSegments(row.values).map((segment,index)=><polyline key={index} fill="none" stroke={row.color} strokeWidth="2" strokeDasharray={row.dash} points={segment.map(point=>`${x(point.index)},${y(point.value)}`).join(' ')}/>)}{row.values.map((value,column)=>value===null?null:<circle key={column} cx={x(column)} cy={y(value)} r="2.5" fill={row.kind==='alternate'?'white':row.color} stroke={row.color}/>)}</g>)}
          {axis.map((name,index)=><text key={name} x={x(index)} y={height-bottom+16} fontSize="10" textAnchor="end" transform={`rotate(-30 ${x(index)} ${height-bottom+16})`}>{name}</text>)}
        </svg>
        <div className="library-legend">{series.map(row=><span key={row.id} style={{color:row.color}}>{row.label}{compare&&<> — {t(row.kind==='primary'?'nativeSources.overlayPrimary':'nativeSources.overlayAlternate')}</>}</span>)}</div></>}
        {tableAvailable&&<div className="matrix-table-scroll"><table className="specimen-table" aria-label={t('nativeSources.referenceTable')}><thead><tr><th>{t('nativeSources.source')}</th>{view.detectors.map(detector=><th scope="col" key={detector}>{detector}</th>)}</tr></thead><tbody>{view.sources.map((source,row)=><tr key={source}><th scope="row">{source}</th>{view.detectors.map((detector,column)=><td key={detector}><output aria-label={t('nativeSources.referenceCell',{source,detector})}>{formatNumber(view.rows[row][column])}</output></td>)}</tr>)}</tbody></table></div>}
      </>}
  </section>;
}
