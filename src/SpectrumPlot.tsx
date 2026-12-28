import { fitPlotTitle } from "./analysis-options";
import {useEffect,useMemo,useRef,useState} from 'react';
import {defaultFormat, plotFont, textStyle, type PlotFormat} from "./plot-format";
import {useI18n} from './i18n';
import {formatNumber} from './plot-math';
import {spectrumLabels} from './spectrum-labels';
import {spectrumPalette,spectrumCell,moveSpectrumEndpoint,spectrumMarkerEditable,spectrumMarkerVisibility,spectrumEmissionColumn} from './spectrum-plot';
import type {PlotData,SpectrumMarker} from './types';

type Drag={kind:'range';marker:SpectrumMarker;endpoint:0|1;range:[number,number];changed:boolean}|{kind:'emission';marker:SpectrumMarker;detector:number;changed:boolean};
export default function SpectrumPlot({data,disabled,onRange,onOpenGate,onEmission,exportSize,onMenu,titleText,format=defaultFormat}:{titleText?:string;format?:PlotFormat;onMenu?:(point:{x:number;y:number;trigger:HTMLElement;detector:number|null})=>void;exportSize?:{width:number;height:number};data:PlotData;disabled:boolean;onRange:(gateId:string,min:number,max:number)=>void;onOpenGate:(gateId:string)=>void;onEmission?:(detector:string)=>void}){
 const {t,diagnostic}=useI18n(),host=useRef<HTMLDivElement>(null),canvas=useRef<HTMLCanvasElement>(null),svg=useRef<SVGSVGElement>(null);
 const [size,setSize]=useState<{width:number;height:number}>(exportSize??{width:700,height:400}),[drag,setDrag]=useState<Drag|null>(null),[hover,setHover]=useState<[number,number]|null>(null);
 const [menu,setMenu]=useState<{detector:number;x:number;y:number}|null>(null);
 const dragging=useRef<Drag|null>(null),spectrum=data.spectrum;
 const title=textStyle(format,"title");
 const titleFont=plotFont(title);
 const heading=useMemo(()=>{
   if(!title.visible||!titleText||typeof document==="undefined")return titleText;
   const ctx=document.createElement("canvas").getContext("2d");
   if(!ctx)return titleText;
   ctx.font=titleFont;
   return fitPlotTitle(titleText,size.width-10,t=>ctx.measureText(t).width);
 },[titleFont,title.visible,titleText,size.width]);
 const intensity=t("spectrum.intensity");
 const left=Math.max(72,Math.min(Math.floor(size.width*.39),Math.ceil(textStyle(format,"yTicks").size*6+24)));
 const top=title.visible&&titleText?Math.max(24,Math.ceil(title.size*1.7)+6):24,right=18,bottom=90,width=Math.max(1,size.width-left-right),height=Math.max(1,size.height-top-bottom);
 const layout=useMemo(()=>spectrumLabels(format,spectrum,intensity,width,height,left,bottom),
   [format,spectrum,intensity,width,height,left,bottom]);
 const {x:xStyle,y:yStyle,titleX}=layout;
 const low=spectrum?.y_edges[0]??0,high=spectrum?.y_edges.at(-1)??1,n=spectrum?.detectors.length??0;
 const y=(value:number)=>top+height-(value-low)/(high-low||1)*height;
 const x=(index:number)=>left+(index+.5)*width/Math.max(1,n);
 disabled=disabled||data.available===false;
 useEffect(()=>{if(!host.current||exportSize)return;const observer=new ResizeObserver(([entry])=>setSize({width:Math.max(1,entry.contentRect.width),height:Math.max(1,entry.contentRect.height)}));observer.observe(host.current);return()=>observer.disconnect();},[]);
 useEffect(()=>{dragging.current=null;setDrag(null);setHover(null);setMenu(null);},[data,disabled]);
 useEffect(()=>{const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'){dragging.current=null;setDrag(null);setMenu(null);}};window.addEventListener('keydown',escape);return()=>window.removeEventListener('keydown',escape);},[]);
 useEffect(()=>{
  const node=canvas.current;if(!node)return;const dpr=window.devicePixelRatio||1;node.width=Math.round(size.width*dpr);node.height=Math.round(size.height*dpr);const ctx=node.getContext('2d');if(!ctx)return;ctx.scale(dpr,dpr);const colors=spectrumPalette(format);ctx.fillStyle=colors[0];ctx.fillRect(0,0,size.width,size.height);
  if(!spectrum||data.available===false||!n||high<=low)return;
  ctx.save();ctx.beginPath();ctx.rect(left,top,width,height);ctx.clip();
  for(let column=0;column<n;column++)for(let bin=0;bin<spectrum.y_edges.length-1;bin++){
   const color=spectrum.color_indices[column]?.[bin]??0;if(color<=0||!colors[color])continue;
   const y0=y(spectrum.y_edges[bin+1]),y1=y(spectrum.y_edges[bin]);ctx.fillStyle=colors[color];ctx.fillRect(left+column*width/n,y0,width/n+.2,y1-y0+.2);
  }
  ctx.restore();
 },[data,size,format,top,left,width,height]);
 const point=(event:React.PointerEvent<SVGElement>)=>{const box=svg.current!.getBoundingClientRect();return [(event.clientX-box.left)*size.width/box.width,(event.clientY-box.top)*size.height/box.height] as const;};
 const move=(event:React.PointerEvent<SVGElement>)=>{
  const [px,py]=point(event),value=low+(top+height-py)/height*(high-low),current=dragging.current;
  if(current?.kind==='emission'){const detector=spectrumEmissionColumn((px-left)/width,n);if(detector!==null){const next={...current,detector,changed:detector!==current.marker.detector_index};dragging.current=next;setDrag(next);}return;}
  if(current?.kind==='range'){const range=moveSpectrumEndpoint(current.marker.range!,current.endpoint,value,[low,high]);if(range){const next={...current,range,changed:range[current.endpoint]!==current.marker.range![current.endpoint]};dragging.current=next;setDrag(next);}return;}
  setHover(spectrumCell((px-left)/width*n,value,n,spectrum?.y_edges??[]));
 };
 const finish=()=>{const current=dragging.current;dragging.current=null;setDrag(null);if(!current?.changed||disabled)return;if(current.kind==='emission'){if(spectrum)onEmission?.(spectrum.detectors[current.detector]);}else onRange(current.marker.gate_id,...current.range);};
 const markers=spectrum?.markers??[];
 const tickStyle=(part:"xTicks"|"yTicks"|"yLabel"|"title")=>{
  const style=part==="xTicks"?xStyle:part==="yTicks"?yStyle:part==="yLabel"?layout.title:title;
  return {font:plotFont(style),fill:style.text,display:style.visible?undefined:"none"};
 };
 return <div className="spectrum-view"> {spectrum?.emission&&onEmission&&<div className="spectrum-emission-controls"><label>{t('spectrum.changeEmission')}<select aria-label={t('spectrum.changeEmission')} disabled={disabled} value={spectrum.emission.detector} onChange={event=>onEmission(event.target.value)}>{spectrum.detectors.map(name=><option key={name} value={name}>{name}</option>)}</select></label><span className="muted small">{t('spectrum.emissionScope',{count:spectrum.emission.control_count})}</span></div>}<div className="plot-canvas-host spectrum-canvas-host" ref={host} tabIndex={onMenu?0:undefined}
    onKeyDown={event=>{
      if(!onMenu || drag || (event.key!=="ContextMenu" && !(event.shiftKey && event.key==="F10")))return;
      event.preventDefault();
      event.stopPropagation();
      const rect=event.currentTarget.getBoundingClientRect();
      onMenu({x:rect.left+12,y:rect.top+15,trigger:event.currentTarget,detector:null});
    }}>
  {!exportSize&&<canvas ref={canvas} aria-hidden="true"/>}
  <svg ref={svg} viewBox={`0 0 ${size.width} ${size.height}`} role="group" aria-label={t('spectrum.heatmap')} className="spectrum-overlay" onPointerMove={move} onPointerUp={finish} onPointerCancel={()=>{dragging.current=null;setDrag(null);}} onPointerLeave={()=>{if(!dragging.current)setHover(null);}} onContextMenu={event=>{
   if(!onMenu && (disabled||!onEmission||!spectrum?.emission))return;
   event.preventDefault();
   if(dragging.current)return;
   const box=event.currentTarget.getBoundingClientRect(),px=(event.clientX-box.left)*size.width/box.width;
   const detector=spectrumEmissionColumn((px-left)/width,n);
   if(onMenu && host.current) {
     event.stopPropagation();
     onMenu({x:event.clientX,y:event.clientY,trigger:host.current,detector});
   } else if(detector!==null)setMenu({detector,x:Math.min(event.clientX-box.left,size.width-240),y:Math.min(event.clientY-box.top,size.height-60)});
  }}>
   <rect x={left} y={top} width={width} height={height} fill="none" stroke="none"/>
   {title.visible&&titleText&&<text x={size.width/2} y={top-7} textAnchor="middle" style={tickStyle("title")}>{heading}</text>}
   {format.grid&&spectrum&&<g className="spectrum-grid" pointerEvents="none">
     {spectrum.ticks.map(({value},i)=>value>low&&value<high&&
       <path key={i} d={`M${left},${y(value)}H${left+width}`} stroke={format.gridColor}/>)}
     {spectrum.detectors.slice(1).map((_,i)=>
       <path key={i} d={`M${left+(i+1)*width/n},${top}V${top+height}`} stroke={format.gridColor}/>)}
   </g>}
   {format.frame&&<>
    <path d={`M${left},${top}H${left+width}`} stroke={xStyle.text} strokeWidth={xStyle.weight??format.weight}/>
    <path d={`M${left+width},${top}V${top+height}`} stroke={yStyle.text} strokeWidth={yStyle.weight??format.weight}/>
   </>}
   <path d={`M${left},${top}V${top+height}`} stroke={yStyle.text} strokeWidth={yStyle.weight??format.weight}/>
   <path d={`M${left},${top+height}H${left+width}`} stroke={xStyle.text} strokeWidth={xStyle.weight??format.weight}/>
   {spectrum?.ticks.map((tick,index)=><g key={index}>
     <path d={`M${left-4},${y(tick.value)}H${left}`} stroke={yStyle.text} strokeWidth={yStyle.weight??format.weight}/>
     {layout.rows.has(index)&&<text style={tickStyle("yTicks")} x={left-8} y={y(tick.value)+yStyle.size*.46} textAnchor="end">{layout.labels[index]}</text>}
   </g>)}
   {spectrum?.detectors.map((name,index)=><g key={`${name}:${index}`} aria-label={name}>
     <path d={`M${x(index)},${top+height}v5`} stroke={xStyle.text} strokeWidth={xStyle.weight??format.weight}/>
     {layout.columns.has(index)&&<text style={tickStyle("xTicks")} transform={`translate(${x(index)+xStyle.size*.46},${top+height+9}) rotate(-90)`} textAnchor="end">{layout.columns.get(index)}</text>}
   </g>)}
   <text style={tickStyle("yLabel")} x={titleX} y={top+height/2} transform={`rotate(-90 ${titleX} ${top+height/2})`} textAnchor="middle">{intensity}</text>
   {markers.filter(marker=>spectrumMarkerEditable(marker,n)).map(marker=>{
    const range=drag?.kind==='range'&&drag.marker.gate_id===marker.gate_id?drag.range:marker.range!,color=marker.role==='negative'?'#184991':'#087f5b',center=x(drag?.kind==='emission'?drag.detector:marker.detector_index),half=Math.min(18,width/n*.38),visibleLow=Math.max(low,range[0]),visibleHigh=Math.min(high,range[1]);
    if(visibleLow>visibleHigh)return null;
    return <g key={`${marker.role}:${marker.gate_id}`}>{marker.role==='positive'&&onEmission&&spectrum?.emission&&<g role="slider" tabIndex={disabled?-1:0} aria-disabled={disabled} aria-label={t('spectrum.moveEmission')} aria-valuemin={0} aria-valuemax={n-1} aria-valuenow={drag?.kind==='emission'?drag.detector:marker.detector_index} aria-valuetext={spectrum.detectors[drag?.kind==='emission'?drag.detector:marker.detector_index]} className="spectrum-emission-handle" onKeyDown={event=>{if(disabled||!['ArrowLeft','ArrowRight'].includes(event.key))return;event.preventDefault();const next=marker.detector_index+(event.key==='ArrowLeft'?-1:1);if(next>=0&&next<n)onEmission(spectrum.detectors[next]);}} onPointerDown={event=>{if(disabled||event.button!==0)return;event.preventDefault();event.stopPropagation();event.currentTarget.setPointerCapture(event.pointerId);setMenu(null);const next:Drag={kind:'emission',marker,detector:marker.detector_index,changed:false};dragging.current=next;setDrag(next);}}><title>{t('spectrum.emissionHelp')}</title><rect x={center-9} y={y(visibleHigh)} width="18" height={Math.max(1,y(visibleLow)-y(visibleHigh))} fill="transparent"/></g>}<path d={`M${center},${y(visibleLow)}V${y(visibleHigh)}`} stroke="white" strokeWidth="5" pointerEvents="none"/><path d={`M${center},${y(visibleLow)}V${y(visibleHigh)}`} stroke={color} strokeWidth="2" pointerEvents="none"/>{([0,1] as const).map(endpoint=>range[endpoint]<low||range[endpoint]>high?null:<g key={endpoint} role="slider" tabIndex={disabled?-1:0} aria-disabled={disabled} aria-label={t('spectrum.endpoint',{role:t(`spectrum.${marker.role}`),edge:t(endpoint?'spectrum.upper':'spectrum.lower'),detector:spectrum!.detectors[marker.detector_index]})} aria-valuemin={low} aria-valuemax={high} aria-valuenow={range[endpoint]} onKeyDown={event=>{if(disabled||!['ArrowUp','ArrowDown'].includes(event.key))return;event.preventDefault();const value=range[endpoint]+(event.key==='ArrowUp'?1:-1)*(high-low)/(event.shiftKey?10:100),next=moveSpectrumEndpoint(range,endpoint,value,[low,high]);if(next)onRange(marker.gate_id,...next);}} onPointerDown={event=>{if(disabled||event.button!==0)return;event.preventDefault();event.stopPropagation();event.currentTarget.setPointerCapture(event.pointerId);const next:Drag={kind:'range',marker,endpoint,range:[...marker.range!] as [number,number],changed:false};dragging.current=next;setDrag(next);}} onDoubleClick={()=>!disabled&&onOpenGate(marker.gate_id)} className="spectrum-marker-handle"><title>{t('spectrum.markerHelp')}</title><rect x={center-half-6} y={y(range[endpoint])-8} width={half*2+12} height="16" fill="transparent"/><path d={`M${center-half},${y(range[endpoint])}H${center+half}`} stroke="white" strokeWidth="6"/><path d={`M${center-half},${y(range[endpoint])}H${center+half}`} stroke={color} strokeWidth="3"/></g>)}</g>;
   })}
  </svg>
  {hover&&spectrum&&!drag&&<output className="spectrum-tooltip">{spectrum.detectors[hover[0]]} · {t('spectrum.cellCount',{count:formatNumber(spectrum.counts[hover[0]]?.[hover[1]],0)})}</output>}
  {drag&&<div className="gate-drag-notice" role="status">{t(drag.kind==='emission'?'spectrum.emissionDragHint':'spectrum.dragHint')}</div>}
  {menu&&spectrum&&onEmission&&<div className="spectrum-emission-menu" role="menu" style={{left:Math.max(0,menu.x),top:Math.max(0,menu.y)}}><button role="menuitem" disabled={disabled||spectrum.detectors[menu.detector]===spectrum.emission?.detector} onClick={()=>{setMenu(null);onEmission(spectrum.detectors[menu.detector]);}}>{t('spectrum.useEmission',{detector:spectrum.detectors[menu.detector]})}</button><button role="menuitem" onClick={()=>setMenu(null)}>{t('plots.cancel')}</button></div>}
  {data.available===false&&<div className="plot-empty" role="status"><div><strong>{t('availability.unavailable')}</strong>{data.unavailable_reason&&<p>{diagnostic(data.unavailable_reason)}</p>}</div></div>}
  {!spectrum&&data.available!==false&&<div className="plot-empty">{t('plot.empty')}</div>}
 </div>
 {spectrum?.display_exclusions&&spectrum.excluded.some(n=>n>0)&&<details className="spectrum-exclusions"><summary>{t('spectrum.excludedSummary')}</summary><ul>{spectrum.display_exclusions.map((counts,index)=><li key={spectrum.detectors[index]}>{spectrum.detectors[index]}: {t('spectrum.excludedReasons',{nonfinite:counts.nonfinite_input,domain:counts.transform_domain,grid:counts.outside_grid,density:counts.outside_density})}</li>)}</ul></details>}

 {!!markers.length&&<div className="spectrum-marker-legend" aria-label={t('spectrum.markers')}>{markers.map(marker=>{const state=spectrumMarkerVisibility(marker,[low,high]);return <div key={`${marker.role}:${marker.gate_id}`}><button className="button compact" disabled={disabled} aria-label={t('spectrum.openGate',{role:t(`spectrum.${marker.role}`)})} onClick={()=>onOpenGate(marker.gate_id)}><span aria-hidden="true" style={{color:marker.role==='negative'?'#184991':'#087f5b'}}>●</span>{t(`spectrum.${marker.role}`)}</button><span>{t(`spectrum.markerState.${state}`)}</span>{!marker.available&&marker.unavailable_reason&&<small>{diagnostic(marker.unavailable_reason)}</small>}</div>;})}</div>}
 </div>;
}
