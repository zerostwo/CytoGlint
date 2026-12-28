import type { BiVariateAxis, BiVariateFamily } from './bivariate-compensation';
import { MAX_WINDOW_EVENTS, BIVARIATE_ZOOM_MIN, BIVARIATE_ZOOM_MAX } from './bivariate-settings.ts';
import type { Sample } from './types';
import { gridToken } from './bivariate-profile.ts';

type Pair = {x:number; y:number};
export type BivariateRegion = 'all' | 'lower' | 'upper' | 'diagonal';

// X is the row parameter, Y is the column. Native parameter indices need not be ordered.
export function fullGrid(axes: Pick<BiVariateAxis,'index'>[]) {
  return axes.flatMap(x=>axes.map(y=>({x:x.index,y:y.index})));
}
export function squarePage(axes:BiVariateAxis[],rowPage:number,columnPage:number,pageSize=3) {
  const pages=Math.max(1,Math.ceil(axes.length/pageSize));
  const page=(index:number)=>{
    const start=Math.max(0,Math.min(index,pages-1))*pageSize;
    return axes.slice(start,start+pageSize);
  };
  const rows=page(rowPage),columns=page(columnPage);
  return {rows,columns,pages,panels:rows.flatMap(x=>columns.map(y=>({x:x.index,y:y.index})))};
}
export function gridRegion(domain:Pair[],region:BivariateRegion) {
  if(region==='all')return domain;
  if(region==='diagonal')return domain.filter(({x,y})=>x===y);
  const order=new Map([...new Set(domain.map(pair=>pair.x))].map((index,i)=>[index,i]));
  return domain.filter(({x,y})=>region==='lower'?order.get(x)!>order.get(y)!:order.get(x)!<order.get(y)!);
}
export function toggleParameters(selected:number[],visible:Pick<BiVariateAxis,'index'>[],checked:boolean) {
  const next=new Set(selected);
  for(const {index} of visible)if(checked)next.add(index);else next.delete(index);
  return [...next];
}
// An untouched "all" follows the destination panel, including new detectors.
// An inherited subset stays filtered even if it covers a smaller intermediate
// panel completely. Never widen that subset on the next sample switch.
export function gridParameterFilter(axes:BiVariateAxis[], selected:number[], inherited=false) {
  if (inherited) return true;
  const included = new Set(selected);
  return axes.some(a => a.visible !== false && !included.has(a.index));
}
// A first visit can reuse parameter choices, never plot indices. Require a
// unique original channel name on both sides, irrespective of marker labels.
// An empty intersection is intentional: the user must choose new parameters.
export function matchedGridParameters(source:BiVariateAxis[], selected:number[], target:BiVariateAxis[]) {
  const byName = (axes:BiVariateAxis[]) => {
    const unique = new Map<string,BiVariateAxis|null>();
    for (const a of axes) unique.set(a.name, unique.has(a.name) ? null : a);
    return unique;
  };
  const from = byName(source), to = byName(target), picked = new Set(selected);
  return target.filter(a => {
    const b = from.get(a.name);
    return a.name.trim() && to.get(a.name) === a && a.visible !== false &&
      b && b.visible !== false && b.family === a.family && picked.has(b.index);
  }).map(a=>a.index);
}

export function filterParameters(axes:BiVariateAxis[],query:string) {
  const terms=query.toLowerCase().trim().split(/\s+/);
  return axes.filter(a=>{
    const label=(a.name+' '+a.label).toLowerCase();
    return terms.every(term=>label.includes(term));
  });
}

// The preview engine accepts up to 64 pairs per request. A single square
// page therefore fits eight parameters while retaining all N × N pairs.
export const OVERVIEW_PAGE_SIZE=8;

// Two pixel gaps, a 26px row heading and a 23px column heading. Use a
// single zoom on partial pages so changing pages cannot move shared axes.
export function fitGridZoom(width:number,height:number,count:number) {
  const n=Math.max(1,Math.min(count,OVERVIEW_PAGE_SIZE));
  const usable=Math.min((width-28)/n-6,(height-27)/n-23);
  return Math.max(BIVARIATE_ZOOM_MIN,Math.min(BIVARIATE_ZOOM_MAX,Math.floor(usable/4)/100));
}

export function eventWindow(total:number,limit:number,percent:number|null) {
  const requested=percent===null?limit:Math.ceil(total*Math.round(percent*100)/10000);
  return Math.min(total,requested);
}

export interface GridPreferences {
  selected:number[];current:number|null;family:BiVariateFamily;filtered?:true;pageStart?:[number,number];
  overlay:boolean;percent:number|null;maxEvents?:number;overviewZoom?:number|null;fitGrid?:true;
}
export {gridProfileKey} from './bivariate-profile.ts';
export function readGridPreferences(raw:string|null,axes:BiVariateAxis[]):GridPreferences|null {
  if(!raw)return null;
  try{
    const {selected,current,family,overlay,percent,maxEvents,overviewZoom,fitGrid,filtered,pageStart}=JSON.parse(raw);
    const indices=new Set(axes.map(a=>a.index));
    if(!Array.isArray(selected)||selected.some(i=>!indices.has(i))||new Set(selected).size!==selected.length||
       (current!==null&&!indices.has(current))||!axes.some(a=>a.family===family&&a.visible!==false)||
       typeof overlay!=='boolean'||(percent!==null&&(!Number.isFinite(percent)||percent<=0||percent>100)))return null;
    const validLimit=Number.isInteger(maxEvents)&&maxEvents>=0&&maxEvents<=MAX_WINDOW_EVENTS;
    const validZoom=Number.isFinite(overviewZoom)&&overviewZoom>=BIVARIATE_ZOOM_MIN&&overviewZoom<=BIVARIATE_ZOOM_MAX;
    const validPage=Array.isArray(pageStart)&&pageStart.length===2&&pageStart.every(i=>selected.includes(i));
    return {selected,current,family,overlay,percent,...(validPage?{pageStart:pageStart as [number,number]}:{}),...(filtered===true?{filtered:true as const}:{}),...(validLimit?{maxEvents}:{}),...(fitGrid===true?{fitGrid:true as const}:validZoom?{overviewZoom}:{})};
  }catch{return null;}
}

// Keep only an opaque reference to a population in the plot-only browser
// profile. A missing or changed population must not select another gate.
type GridGate = {id:string;name:string;available?:boolean};
export function gridGateToken(gate?:GridGate) {
  return gate ? gridToken([gate.id,gate.name]) : null;
}
export function readGridGate(raw:string|null,gates:GridGate[]):string|null|undefined {
  if (!raw) return;
  try {
    const token=JSON.parse(raw).gate;
    if (token===null) return null;
    if (typeof token!=='string') return;
    const matches=gates.filter(g=>g.available!==false && gridGateToken(g)===token);
    return matches.length===1?matches[0].id:null;
  } catch { return; }
}

// The plot grid may show a sample other than the active one. Never detach a
// linked receiver or turn off an automatic fit through a coefficient edit.
export function gridMatrixGuard(sample:Pick<Sample,'compensation_source_id'|'ordinary_source'|'ordinary_control'|'auto_compensation'>) {
  if (sample.compensation_source_id || sample.ordinary_source) return 'linked';
  if ((sample.ordinary_control && !sample.ordinary_control.manual) ||
      (sample.auto_compensation && !sample.auto_compensation.manual_parameters.length)) return 'automatic';
}

// An inverse is computed from all parameter axes, in engine matrix order.
// The grid sequence, current family and detector view do not define its axes.
export function gridMatrixLabels(draft:{matrix:number[][];axes:BiVariateAxis[]}) {
  return draft.matrix.map((_,i)=>draft.axes.find(a=>a.matrix_index===i)?.name??String(i+1));
}
