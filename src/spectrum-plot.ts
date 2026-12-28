import { densityRamp, type PlotFormat } from "./plot-format.ts";
import type {SpectrumConfig,SpectrumMarker,Channel} from './types';

export function spectrumDetectors(channels:Channel[],family:SpectrumConfig['family']):string[]{
 const suffix=family==='height'?'-H':'-A',names=channels.map(c=>c.name);
 return names.filter((name,index)=>name.toUpperCase().endsWith(suffix)&&! /^(FSC|SSC|TIME)/.test(name.toUpperCase())&&names.indexOf(name)===index&&names.lastIndexOf(name)===index);
}
export function moveSpectrumDetector(names:string[],index:number,delta:number):string[]{
 const next=[...names],to=index+delta;
 if(index<0||to<0||index>=next.length||to>=next.length)return next;
 [next[index],next[to]]=[next[to],next[index]];return next;
}
/** Cell colors come from the engine's palette indices, never re-normalized in the UI. */
export function spectrumColor(index:number):string {
 if(!Number.isFinite(index)||index<=0)return '#ffffff';
 const level=Math.max(1,Math.min(50,Math.round(index)));
 return `hsl(${240-(level-1)*240/49},90%,50%)`;
}
/** Same 50 ordered engine levels in the canvas and exported vector scene.
 * A palette edit never rescales, smooths, or recomputes detector bins. */
export function spectrumPalette(format: PlotFormat) {
  const ramp = format.gradient === "spectral" ? null : densityRamp(format);
  return Array.from({length: 51}, (_, index) => index === 0 ? format.background :
    ramp ? ramp[Math.round((index - 1) * 255 / 49)] : spectrumColor(index));
}
export function spectrumCell(x:number,y:number,detectors:number,edges:number[]):[number,number]|null {
 if(!Number.isFinite(x)||!Number.isFinite(y)||x<0||x>=detectors||edges.length<2||y<edges[0]||y>edges.at(-1)!)return null;
 let low=0,high=edges.length-1;
 while(low+1<high){const middle=Math.floor((low+high)/2);if(y<edges[middle])high=middle;else low=middle;}
 return [Math.floor(x),Math.min(low,edges.length-2)];
}
/** Crossing endpoints are disallowed; viewport clipping never changes the other endpoint. */
export function moveSpectrumEndpoint(range:[number,number],endpoint:0|1,value:number,bounds:[number,number]):[number,number]|null {
 if(!Number.isFinite(value)||bounds.some(v=>!Number.isFinite(v))||bounds[0]>=bounds[1])return null;
 const next:[number,number]=[...range];next[endpoint]=Math.max(bounds[0],Math.min(bounds[1],value));
 return next.every(Number.isFinite)&&next[0]<next[1]?next:null;
}
export function spectrumMarkerEditable(marker:SpectrumMarker,detectors:number):boolean {
 return marker.available&&marker.range!==null&&marker.range.every(Number.isFinite)&&marker.range[0]<marker.range[1]&&Number.isInteger(marker.detector_index)&&marker.detector_index>=0&&marker.detector_index<detectors;
}

export function spectrumMarkerVisibility(marker:SpectrumMarker,bounds:[number,number]):'unavailable'|'outside'|'clipped'|'visible'{
 if(!marker.available||!marker.range||!marker.range.every(Number.isFinite))return 'unavailable';
 if(marker.range[1]<bounds[0]||marker.range[0]>bounds[1])return 'outside';
 if(marker.range[0]<bounds[0]||marker.range[1]>bounds[1])return 'clipped';
 return 'visible';
}

/** A horizontal drag selects a detector column; it never changes intensity. */
export function spectrumEmissionColumn(fraction:number,detectors:number):number|null {
 if(!Number.isFinite(fraction)||fraction<0||fraction>=1||!Number.isInteger(detectors)||detectors<1)return null;
 return Math.floor(fraction*detectors);
}
