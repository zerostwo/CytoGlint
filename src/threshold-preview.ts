import {gainAxis} from "./peak-gain.ts";
import type {PlotData,PlotState} from "./types";

export type AxisMode="x"|"y"|"xy";
export type ThresholdPoint={x:number;y:number};
export function previewable(plot:PlotState,data:PlotData) {
  const [x0,x1,y0,y1]=data.bounds;
  return plot.kind!=="spectrum" && data.available!==false && data.bounds.every(Number.isFinite) &&
    x1>x0 && (plot.kind==="histogram"||y1>y0);
}

// Positions live in normalized plot space. The preview never creates an event mask
// or applies an acquisition setting. Keep raw values separate from rounded labels.
export function thresholdProjection(plot:PlotState,data:PlotData) {
  const [x0,x1,y0,y1]=data.bounds, s=plot.settings;
  const x=gainAxis(s.x_transform,x0,x1,1);
  const y=plot.kind==="histogram"?null:gainAxis(s.y_transform,y0,y1,1);
  return (point:ThresholdPoint,mode:AxisMode)=>{
    const raw = {x:mode==="y"?undefined:x.raw(point.x),y:mode==="x"?undefined:y?.raw(point.y)};
    const values = [raw.x,raw.y].filter((v):v is number=>v!==undefined);
    const ok = values.length===mode.length && values.every(v=>Number.isFinite(v)&&v>=10&&v<=500000000);
    return {raw,ok};
  };
}
export const unit=(n:number)=>Math.max(0,Math.min(n,1));
export function thresholdCursor(x:number,y:number,box:{left:number;top:number;width:number;height:number}) {
  return {x:unit((x-box.left)/box.width),y:unit(1-(y-box.top)/box.height)};
}
