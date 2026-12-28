import {belowZeroAnchor,belowZeroDrag,belowZeroSource,logicleScale,maxBelowZero,sourceLogicle} from './axis-preview.ts';
import {editedBiVariateAxisView,validBiVariateAxisView,type BiVariateAxisView} from './bivariate-compensation.ts';

type Pair=[number,number];
export type GridAxisGrip='low'|'high'|'pan'|'zoom'|'bi';
export interface GridAxis {
  name:string;
  view:BiVariateAxisView;
  // Screen positions are in transformed units. Preserve the untouched raw
  // endpoint exactly, including for an automatic range resolved by the engine.
  display:Pair;
  raw:Pair;
  channelRange:number;
  pixels:number;
}

export function gridBelowZero({view,display:[lo,hi],channelRange,pixels}:GridAxis){
  const {transform,logicle_setting}=view;
  if(transform.type!=='logicle'||!(hi>lo))return;
  const source=belowZeroSource(transform,logicle_setting);
  const range=source?.range??channelRange;
  if(!Number.isFinite(range)||range<=1)return;
  const value=belowZeroAnchor(transform,logicle_setting);
  const inset=Math.min(22,pixels/3),position=(logicleScale(transform).forward(value)-lo)/(hi-lo)*pixels;
  return {range,value,inset,approximate:!source,marker:Math.max(inset,Math.min(pixels-inset,position))};
}

// Numeric and pointer edits must agree, even for imported axes whose
// recorded instrument range differs from the current channel description.
export function setGridBelowZero(view:BiVariateAxisView,channelRange:number,value:number):BiVariateAxisView|undefined {
  if(view.transform.type!=='logicle'||!Number.isInteger(value)||value<0||value>maxBelowZero)return;
  const source=belowZeroSource(view.transform,view.logicle_setting);
  if(source?.below_zero===value)return view;
  const range=source?.range??channelRange;
  if(!Number.isFinite(range)||range<=1)return;
  const transform=sourceLogicle(range,value);
  const changed={...view,transform,logicle_setting:{transform,source:{range,below_zero:value}}};
  return validBiVariateAxisView(changed)?changed:undefined;
}

/** Same direction, exponential endpoint sensitivity and zoom limits as PlotAxes.
 * Only a validated preview may become a persisted parameter view. */
export function dragGridAxis(axis:GridAxis,grip:GridAxisGrip,distance:number):BiVariateAxisView|undefined {
  const {view,display:[lo,hi],raw,pixels}=axis,{transform}=view;
  if(!distance||!Number.isFinite(distance)||!(pixels>0&&hi>lo))return;
  const span=hi-lo,delta=distance/pixels;
  if(grip==='bi'){
    const bi=gridBelowZero(axis);
    if(!bi||transform.type!=='logicle')return;
    const inset=bi.inset*span/pixels;
    const value=belowZeroDrag(transform,bi.value,delta*span,[lo+inset,hi-inset]);
    if(!Number.isFinite(value)||value===bi.value)return;
    return setGridBelowZero(view,axis.channelRange,value);
  }
  const inverse=transform.type==='logicle'?logicleScale(transform).inverse
    :transform.type==='asinh'?(x:number)=>Math.sinh(x)*transform.cofactor
    :transform.type==='log10'?(x:number)=>10**x:(x:number)=>x;
  const size=span*(grip==='pan'?1:grip==='zoom'?Math.min(8,Math.max(1/8,Math.exp(-2*delta)))
    :Math.exp(Math.max(-3,Math.min(3,grip==='low'?delta:-delta))));
  const start=grip==='pan'?lo-delta*span:(lo+hi-size)/2;
  const range:Pair=grip==='low'?[inverse(hi-size),raw[1]]:grip==='high'?[raw[0],inverse(lo+size)]
    :[inverse(start),inverse(start+size)];
  const next=editedBiVariateAxisView(view,transform,range);
  return next!==view&&validBiVariateAxisView(next)?next:undefined;
}
